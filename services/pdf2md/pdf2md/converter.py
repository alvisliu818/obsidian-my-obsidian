"""PDF conversion orchestration and the reusable public API."""

from __future__ import annotations

import json
import re
import tempfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

import pymupdf

from .assets import AssetStore, safe_stem
from .markdown import (
	clean_page_markdown,
	insert_after_anchors,
	promote_toc_headings,
	remove_repeated_lines,
)
from .options import Pdf2MdOptions
from .quality import SuspectRegion, detect_regions, with_page_no
from .toc import ChapterRange, normalize_title, parse_page_selection, read_toc, split_chapters, toc_level_map

try:  # Keep the error readable when the optional engine was not installed.
	import pymupdf4llm
except ImportError:  # pragma: no cover - exercised only in a broken install
	pymupdf4llm = None  # type: ignore[assignment]


@dataclass
class DocumentOutput:
	title: str
	path: str
	kind: str
	page_start: int | None = None
	page_end: int | None = None

	def to_dict(self) -> dict:
		return {
			"title": self.title,
			"path": self.path,
			"kind": self.kind,
			"pageStart": self.page_start + 1 if self.page_start is not None else None,
			"pageEnd": self.page_end + 1 if self.page_end is not None else None,
		}


@dataclass
class ConversionResult:
	source: str
	title: str
	root: str
	index: str | None
	documents: list[DocumentOutput] = field(default_factory=list)
	assets: list[dict] = field(default_factory=list)
	suspects: list[dict] = field(default_factory=list)
	warnings: list[str] = field(default_factory=list)
	stats: dict = field(default_factory=dict)

	def to_dict(self) -> dict:
		return {
			"ok": True,
			"service": "pdf2md",
			"source": self.source,
			"title": self.title,
			"root": self.root,
			"index": self.index,
			"documents": [doc.to_dict() for doc in self.documents],
			"assets": self.assets,
			"suspects": self.suspects,
			"warnings": self.warnings,
			"stats": self.stats,
		}


@dataclass
class _PageData:
	page_no: int  # 0-based
	text: str
	page_image: str = ""  # root-relative asset path
	suspects: list[SuspectRegion] = field(default_factory=list)


def _pymupdf4llm_required() -> None:
	if pymupdf4llm is None:
		raise RuntimeError("缺少 pymupdf4llm。请执行 `pip install -e services/pdf2md` 或 `uv sync`")


def _call_markdown_engine(
	document: pymupdf.Document,
	pages: list[int],
	image_dir: Path | None,
	options: Pdf2MdOptions,
	warnings: list[str],
) -> list[dict]:
	"""Call PyMuPDF4LLM, with a legacy fallback if the layout model fails."""
	_pymupdf4llm_required()
	kwargs = {
		"pages": pages,
		"page_chunks": True,
		"write_images": image_dir is not None,
		"image_path": str(image_dir or ""),
		"header": False,
		"footer": False,
		"show_progress": False,
		"use_ocr": options.ocr,
		"use_layout": options.layout,
	}
	try:
		return pymupdf4llm.to_markdown(document, **kwargs)
	except Exception as exc:  # layout model / OCR backend can be unavailable
		if not options.layout:
			raise
		warnings.append(f"layout 引擎失败，已回退到基础解析：{exc}")
		kwargs["use_layout"] = False
		try:
			return pymupdf4llm.to_markdown(document, **kwargs)
		except Exception as fallback_exc:
			raise RuntimeError(f"PDF 解析失败：{fallback_exc}") from fallback_exc


def _pick_title(document: pymupdf.Document, filename: str, requested: str | None) -> str:
	if requested and requested.strip():
		return requested.strip()
	metadata_title = str((document.metadata or {}).get("title") or "").strip()
	if metadata_title and metadata_title.lower() not in {"untitled", "unknown", "无标题"}:
		return metadata_title

	# Cover pages usually have one or two lines at the largest font size.
	try:
		spans: list[tuple[float, str]] = []
		for block in document[0].get_text("dict").get("blocks", []):
			for line in block.get("lines", []):
				for span in line.get("spans", []):
					text = str(span.get("text") or "").strip()
					if text:
						spans.append((float(span.get("size") or 0), text))
		if spans:
			largest = max(size for size, _ in spans)
			lines = [text for size, text in spans if size >= largest - 0.1]
			candidate = " ".join(lines)
			candidate = re.sub(r"\s+", " ", candidate).strip()
			if 2 <= len(candidate) <= 120:
				return candidate
	except Exception:
		pass

	stem = Path(filename).stem
	stem = re.sub(r"\s*\([^)]*z-library[^)]*\)\s*$", "", stem, flags=re.I).strip()
	return stem or "PDF 文档"


def _image_name(original: Path, counter: int) -> str:
	"""Turn PyMuPDF4LLM's long PDF-name image into a stable page name."""
	match = re.search(r"-(\d{4})-(\d{1,3})(?:\.[^.]+)?$", original.stem)
	if match:
		return f"page-{int(match.group(1)):04d}-{int(match.group(2)):02d}{original.suffix.lower() or '.png'}"
	return f"image-{counter:04d}{original.suffix.lower() or '.png'}"


def _save_extracted_images(
	temp_dir: Path | None,
	store: AssetStore,
) -> dict[str, str]:
	"""Move PyMuPDF4LLM images into assets and return basename -> root path."""
	if temp_dir is None or not temp_dir.exists():
		return {}
	image_map: dict[str, str] = {}
	files = sorted(p for p in temp_dir.rglob("*") if p.is_file())
	for index, source in enumerate(files, start=1):
		try:
			record = store.add_file(source, category="images", name=_image_name(source, index))
			image_map[source.name] = record.path
		except OSError:
			continue
	return image_map


def _render_page_image(document: pymupdf.Document, page_no: int, store: AssetStore) -> str:
	page = document[page_no]
	pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
	record = store.add_bytes(
		pix.tobytes("png"),
		f"page-{page_no + 1:04d}.png",
		category="pages",
	)
	return record.path


def _render_region_image(
	document: pymupdf.Document,
	region: SuspectRegion,
	store: AssetStore,
	counter: int,
) -> SuspectRegion:
	"""Crop the suspect region at a readable resolution.

	The extracted text is never replaced by this image; the crop is an
	appendix so the reader can verify what the PDF actually looked like.
	"""
	page = document[region.page_no]
	rect = pymupdf.Rect(region.rect) & page.rect
	if rect.is_empty:
		return region
	page_area = max(1.0, page.rect.width * page.rect.height)
	# A "region" that covers most of the page is simply the page; do not
	# produce a second, nearly identical large PNG.
	whole = (rect.width * rect.height) / page_area >= 0.7
	if whole:
		pix = page.get_pixmap(matrix=pymupdf.Matrix(2, 2), alpha=False)
		name = f"page-{region.page_no + 1:04d}.png"
		category = "pages"
	else:
		pix = page.get_pixmap(matrix=pymupdf.Matrix(3, 3), clip=rect, alpha=False)
		name = f"page-{region.page_no + 1:04d}-{region.kind}-{counter:02d}.png"
		category = "regions"
	record = store.add_bytes(pix.tobytes("png"), name, category=category)
	return SuspectRegion(
		page_no=region.page_no,
		rect=region.rect,
		kind=region.kind,
		anchor=region.anchor,
		image=record.path,
	)


def _suspect_block(region: SuspectRegion, prefix: str, page_label: str) -> str:
	"""Callout that keeps the raw text and points at the screenshot."""
	return (
		f"> [!note] 识别存疑 · {region.label}\n"
		f"> {region.reason}。上方文字按提取原样保留，未做修正；下面是该区域的原页截图，可对照核对。\n"
		f"\n"
		f"![{page_label} · {region.label}]({prefix}{region.image})"
	)


def _strip_heading(text: str, title: str) -> str:
	target = normalize_title(title)
	lines = text.splitlines()
	for index, line in enumerate(lines):
		match = re.match(r"^#{1,6}\s+(.*?)\s*$", line)
		if match and normalize_title(match.group(1)) == target:
			del lines[index]
			break
	return "\n".join(lines).strip()


def _frontmatter(fields: dict[str, object], enabled: bool = True) -> str:
	if not enabled:
		return ""
	lines = ["---"]
	for key, value in fields.items():
		if value is None or value == "":
			continue
		if isinstance(value, (int, float)):
			lines.append(f"{key}: {value}")
		else:
			escaped = str(value).replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ")
			lines.append(f'{key}: "{escaped}"')
	lines.append("---")
	return "\n".join(lines)


class _Writer:
	def __init__(
		self,
		root: Path,
		level_map: dict[str, int],
		image_map: dict[str, str],
		toc_by_page: dict[int, list[tuple[int, str]]],
	):
		self.root = root
		self.level_map = level_map
		self.image_map = image_map
		self.toc_by_page = toc_by_page
		self.used_stems: set[str] = set()

	def _unique_stem(self, wanted: str) -> str:
		base = safe_stem(wanted, "note", 80)
		candidate = base
		n = 2
		while candidate.casefold() in self.used_stems:
			candidate = f"{base}-{n}"
			n += 1
		self.used_stems.add(candidate.casefold())
		return candidate

	def write_single(
		self,
		*,
		title: str,
		source_name: str,
		pages: list[_PageData],
		page_count: int,
		selected_pages: list[int],
		options: Pdf2MdOptions,
	) -> DocumentOutput:
		body = self._render_pages(pages, prefix="", options=options)
		body = _strip_heading(body, title)
		body = f"# {title}\n\n{body}".strip()
		front = _frontmatter(
			{
				"title": title,
				"source": source_name,
				"pdf_pages": page_count,
				"pages": _page_label(selected_pages),
				"converted_by": "pdf2md",
			},
			options.keep_frontmatter,
		)
		content = f"{front}\n\n{body}" if front else body
		stem = self._unique_stem(title)
		path = self.root / f"{stem}.md"
		path.write_text(content.rstrip() + "\n", encoding="utf-8")
		return DocumentOutput(
			title=title,
			path=path.relative_to(self.root).as_posix(),
			kind="document",
			page_start=selected_pages[0],
			page_end=selected_pages[-1],
		)

	def write_chapters(
		self,
		*,
		title: str,
		source_name: str,
		pages: list[_PageData],
		page_count: int,
		selected_pages: list[int],
		chapters: list[ChapterRange],
		options: Pdf2MdOptions,
		ancestor_titles: set[str] | None = None,
		suspects: list[SuspectRegion] | None = None,
	) -> tuple[DocumentOutput, list[DocumentOutput]]:
		chapters_dir = self.root / "chapters"
		chapters_dir.mkdir(parents=True, exist_ok=True)
		outputs: list[DocumentOutput] = []
		ancestors = ancestor_titles or set()
		for index, chapter in enumerate(chapters):
			chapter_pages = [p for p in pages if chapter.start_page <= p.page_no <= chapter.end_page]
			if not chapter_pages:
				continue
			chapter_title = chapter.title.strip() or f"第 {chapter.start_page + 1} 页"
			stem = self._unique_stem(f"{index:02d}-{chapter_title}")
			body = self._render_pages(
				chapter_pages,
				prefix="../",
				options=options,
				exclude_titles=ancestors | {chapter_title},
			)
			body = _strip_heading(body, chapter_title)
			body = f"# {chapter_title}\n\n{body}".strip()
			front = _frontmatter(
				{
					"title": chapter_title,
					"source": source_name,
					"pdf_pages": page_count,
					"pages": _page_label([p.page_no for p in chapter_pages]),
					"chapter": index,
					"converted_by": "pdf2md",
				},
				options.keep_frontmatter,
			)
			content = f"{front}\n\n{body}" if front else body
			path = chapters_dir / f"{stem}.md"
			path.write_text(content.rstrip() + "\n", encoding="utf-8")
			outputs.append(
				DocumentOutput(
					title=chapter_title,
					path=path.relative_to(self.root).as_posix(),
					kind="chapter",
					page_start=chapter_pages[0].page_no,
					page_end=chapter_pages[-1].page_no,
				)
			)

		index_front = _frontmatter(
			{
				"title": title,
				"source": source_name,
				"pdf_pages": page_count,
				"pages": _page_label(selected_pages),
				"converted_by": "pdf2md",
			},
			options.keep_frontmatter,
		)
		index_lines = [
			*([index_front, ""] if index_front else []),
			f"# {title}",
			"",
			f"> 由 `pdf2md` 从 `{source_name}` 转换；共 {len(selected_pages)} 页，拆分为 {len(outputs)} 个章节笔记。",
			"",
			"## 目录",
			"",
		]
		for doc in outputs:
			index_lines.append(f"- [{doc.title}]({doc.path})")

		if suspects:
			index_lines.extend(["", "## 识别存疑", "", "这些页面的局部提取不可靠：正文保留原文，并附了原页截图。", ""])
			by_page: dict[int, list[str]] = {}
			for region in suspects:
				by_page.setdefault(region.page_no + 1, []).append(region.label)
			for page_no in sorted(by_page):
				labels = by_page[page_no]
				counts = "、".join(f"{label} ×{labels.count(label)}" for label in dict.fromkeys(labels))
				index_lines.append(f"- 第 {page_no} 页：{counts}")
		index_path = self.root / "index.md"
		index_path.write_text("\n".join(index_lines).rstrip() + "\n", encoding="utf-8")
		index_doc = DocumentOutput(
			title=title,
			path=index_path.relative_to(self.root).as_posix(),
			kind="index",
			page_start=selected_pages[0],
			page_end=selected_pages[-1],
		)
		return index_doc, outputs

	def _render_pages(
		self,
		pages: list[_PageData],
		*,
		prefix: str,
		options: Pdf2MdOptions,
		exclude_titles: set[str] | None = None,
	) -> str:
		blocks: list[str] = []
		for page in pages:
			raw = promote_toc_headings(page.text, self.toc_by_page.get(page.page_no, []))
			text = clean_page_markdown(
				raw,
				level_map=self.level_map,
				image_map=self.image_map,
				image_prefix=prefix,
				remove_images=options.image_mode == "none",
				exclude_titles=exclude_titles,
			)
			if page.suspects:
				items = [
					(region.anchor, _suspect_block(region, prefix, f"第 {page.page_no + 1} 页"))
					for region in page.suspects
					if region.image
				]
				text = insert_after_anchors(text, items)
			if page.page_image:
				text = f"{text}\n\n![第 {page.page_no + 1} 页]({prefix}{page.page_image})".strip()
			if options.page_markers:
				text = f"<!-- pdf-page: {page.page_no + 1} -->\n{text}"
			if text.strip():
				blocks.append(text.strip())
		return "\n\n".join(blocks).strip()


def _page_label(pages: list[int]) -> str:
	"""Compact 1-based page label, e.g. ``1-5,8``."""
	if not pages:
		return ""
	values = sorted(set(pages))
	parts: list[str] = []
	start = prev = values[0]
	for value in values[1:]:
		if value == prev + 1:
			prev = value
			continue
		parts.append(str(start + 1) if start == prev else f"{start + 1}-{prev + 1}")
		start = prev = value
	parts.append(str(start + 1) if start == prev else f"{start + 1}-{prev + 1}")
	return ",".join(parts)


def convert_bytes(
	data: bytes,
	filename: str,
	out_dir: str | Path,
	*,
	options: Pdf2MdOptions | None = None,
) -> ConversionResult:
	"""Convert PDF bytes into Markdown files under ``out_dir``."""
	options = options or Pdf2MdOptions()
	options.validate()
	_pymupdf4llm_required()
	if not filename.lower().endswith(".pdf"):
		raise ValueError("只支持 .pdf 文件")
	if not data:
		raise ValueError("PDF 内容为空")

	root = Path(out_dir).resolve()
	root.mkdir(parents=True, exist_ok=True)
	source_name = Path(filename).name
	document = pymupdf.open(stream=data, filetype="pdf")
	warnings: list[str] = []
	try:
		if document.needs_pass:
			raise ValueError("PDF 已加密，请先解除密码保护")
		if document.page_count <= 0:
			raise ValueError("PDF 没有页面")
		pages = parse_page_selection(options.pages, document.page_count)
		if not pages:
			raise ValueError("没有可转换的页面")
		toc = read_toc(document)
		levels = toc_level_map(toc)
		title = _pick_title(document, filename, options.title)
		toc_by_page: dict[int, list[tuple[int, str]]] = {}
		for entry in toc:
			toc_by_page.setdefault(entry.page - 1, []).append((entry.level, entry.title))

		with tempfile.TemporaryDirectory(prefix=".pdf2md-", dir=root) as temp_name:
			temp_dir = Path(temp_name)
			image_dir = temp_dir if options.image_mode == "extract" else None
			chunks = _call_markdown_engine(document, pages, image_dir, options, warnings)
			by_page: dict[int, str] = {}
			for index, chunk in enumerate(chunks):
				metadata = chunk.get("metadata") if isinstance(chunk, dict) else None
				page_number = int((metadata or {}).get("page_number") or pages[index] + 1)
				by_page[page_number - 1] = str(chunk.get("text") or "")
			page_texts = [by_page.get(page, "") for page in pages]
			page_texts = remove_repeated_lines(page_texts)

			store = AssetStore(root, title)
			image_map = _save_extracted_images(image_dir, store)
			page_data: list[_PageData] = []
			for page, text in zip(pages, page_texts):
				page_image = ""
				should_render_page = options.image_mode == "page" or (
					options.image_mode == "extract" and len(text.strip()) < 20
				)
				if should_render_page:
					page_image = _render_page_image(document, page, store)
					image_map[Path(page_image).name] = page_image
					if options.image_mode == "extract" and len(text.strip()) < 20:
						warnings.append(f"第 {page + 1} 页没有可提取文本，已保存整页图片")

				# Keep unreliable text, but attach a crop of the original region.
				regions: list[SuspectRegion] = []
				if options.suspect_shots and options.image_mode != "none" and text.strip():
					regions = [with_page_no(r, page) for r in detect_regions(document[page], text)]
					regions = [_render_region_image(document, r, store, i + 1) for i, r in enumerate(regions)]
				page_data.append(_PageData(page, text, page_image, regions))

			suspects = [region for page in page_data for region in page.suspects]
			writer = _Writer(root, levels, image_map, toc_by_page)
			index_doc: DocumentOutput
			documents: list[DocumentOutput]
			chapter_ranges = split_chapters(toc, pages, level=options.chapter_level)
			use_chapters = options.split == "chapter" or (
				options.split == "auto" and len(chapter_ranges) > 1
			)
			if use_chapters:
				ancestor_titles = {normalize_title(title)}
				ancestor_titles.update(
					normalize_title(entry.title)
					for entry in toc
					if entry.level < options.chapter_level
				)
				index_doc, documents = writer.write_chapters(
					title=title,
					source_name=source_name,
					pages=page_data,
					page_count=document.page_count,
					selected_pages=pages,
					chapters=chapter_ranges,
					options=options,
					ancestor_titles=ancestor_titles,
					suspects=suspects,
				)
				documents = [index_doc, *documents]
			else:
				index_doc = writer.write_single(
					title=title,
					source_name=source_name,
					pages=page_data,
					page_count=document.page_count,
					selected_pages=pages,
					options=options,
				)
				documents = [index_doc]

			if suspects:
				warnings.append(
					f"{len(suspects)} 处识别存疑区域已保留原文并附原页截图"
				)
			stats = {
				"pageCount": document.page_count,
				"selectedPages": len(pages),
				"documents": len(documents),
				"images": sum(1 for record in store.records if record.kind == "images"),
				"pageImages": sum(1 for record in store.records if record.kind == "pages"),
				"regions": len(suspects),
				"characters": sum(len(page.text) for page in page_data),
			}
			manifest = {
				"generator": "pdf2md",
				"version": "0.1.0",
				"createdAt": datetime.now(timezone.utc).isoformat(),
				"source": source_name,
				"title": title,
				"index": index_doc.path,
				"documents": [doc.to_dict() for doc in documents],
				"assets": [record.to_dict() for record in store.records],
				"suspects": [region.to_dict() for region in suspects],
				"warnings": warnings,
				"stats": stats,
			}
			(root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
			return ConversionResult(
				source=source_name,
				title=title,
				root=str(root),
				index=index_doc.path,
				documents=documents,
				assets=[record.to_dict() for record in store.records],
				suspects=[region.to_dict() for region in suspects],
				warnings=warnings,
				stats=stats,
			)
	finally:
		document.close()


def convert_file(
	path: str | Path,
	out_dir: str | Path | None = None,
	*,
	options: Pdf2MdOptions | None = None,
) -> ConversionResult:
	"""Convert a PDF on disk.  The source file is never modified."""
	source = Path(path).resolve()
	if not source.is_file():
		raise FileNotFoundError(str(source))
	if out_dir is None:
		out_dir = source.parent / f"{source.stem}-pdf2md"
	return convert_bytes(source.read_bytes(), source.name, out_dir, options=options)
