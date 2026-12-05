"""Conversion orchestration and the reusable public API."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from .assets import AssetManager, safe_stem
from .docx import parse_docx
from .model import Block, ParsedDocument, render_document, render_tine
from .pptx import parse_pptx


@dataclass
class PageOutput:
	title: str
	stem: str
	document_path: str
	outline_path: str
	kind: str  # document, slides, embedded
	embedded: bool = False


@dataclass
class ConversionResult:
	source: str
	title: str
	root: str
	pages: list[PageOutput] = field(default_factory=list)
	assets: list[dict] = field(default_factory=list)
	warnings: list[str] = field(default_factory=list)

	def to_dict(self) -> dict:
		return {
			"ok": True,
			"source": self.source,
			"title": self.title,
			"root": self.root,
			"pages": [
				{
					"title": p.title,
					"kind": p.kind,
					"embedded": p.embedded,
					"document": p.document_path,
					"outline": p.outline_path,
				}
				for p in self.pages
			],
			"assets": self.assets,
			"warnings": self.warnings,
		}


def _set_title(doc: ParsedDocument, title: str) -> None:
	title = title.strip()
	if not title:
		return
	doc.title = title
	for block in doc.blocks:
		if block.kind == "heading" and block.level == 0:
			block.text = title
			return
	doc.blocks.insert(0, Block("heading", text=title, level=0))


class _PageWriter:
	def __init__(self, root: Path):
		self.root = root
		self.pages_dir = root / "pages"
		self.pages_dir.mkdir(parents=True, exist_ok=True)
		self.used: set[str] = set()
		self.outputs: list[PageOutput] = []

	def unique_stem(self, title: str, *, embedded: bool) -> str:
		base = safe_stem(title, "未命名文档")
		if base not in self.used:
			return base
		suffix = "（嵌入）" if embedded else "（文档）"
		candidate = base + suffix
		n = 2
		while candidate in self.used:
			candidate = f"{base}{suffix}{n}"
			n += 1
		return candidate

	def write(self, doc: ParsedDocument, *, kind: str, embedded: bool = False) -> PageOutput:
		stem = self.unique_stem(doc.title, embedded=embedded)
		self.used.add(stem)
		# Document pages live at the output root; only Tine outline pages live
		# under pages/.  This keeps the normal Markdown easy to open/open in
		# Obsidian while retaining a separate outliner page.
		doc_path = self.root / f"{stem}.md"
		outline_path = self.pages_dir / f"{stem}（Tine 大纲）.md"
		doc_path.write_text(render_document(doc), encoding="utf-8")
		outline_path.write_text(render_tine(doc), encoding="utf-8")
		out = PageOutput(
			title=doc.title,
			stem=stem,
			document_path=doc_path.relative_to(self.root).as_posix(),
			outline_path=outline_path.relative_to(self.root).as_posix(),
			kind=kind,
			embedded=embedded,
		)
		self.outputs.append(out)
		return out


def _walk_embedded(doc: ParsedDocument):
	for block in doc.blocks:
		if block.kind == "embed" and block.embed and block.embed.document is not None:
			yield block.embed
			yield from _walk_embedded(block.embed.document)


def convert_bytes(
	data: bytes,
	filename: str,
	out_dir: str | Path,
	*,
	title: str | None = None,
	render_slides: bool = True,
) -> ConversionResult:
	source = Path(filename)
	suffix = source.suffix.lower()
	if suffix not in (".docx", ".docm", ".pptx", ".pptm"):
		raise ValueError("只支持 .docx/.docm/.pptx/.pptm；旧版 .doc/.ppt 请先另存为新格式")
	root = Path(out_dir).resolve()
	root.mkdir(parents=True, exist_ok=True)
	assets = AssetManager(root, source.stem)
	warnings: list[str] = []

	def embedded_parser(payload: bytes, name: str, ext: str, namespace: str, depth: int) -> ParsedDocument | None:
		if depth > 4:
			warnings.append(f"{name}：嵌入层级超过 4 层，已跳过转换")
			return None
		try:
			if ext in (".docx", ".docm"):
				return parse_docx(
					payload,
					assets,
					source_name=name,
					depth=depth,
					namespace=namespace,
					embedded_parser=embedded_parser,
				)
			if ext in (".pptx", ".pptm"):
				return parse_pptx(
					payload,
					assets,
					source_name=name,
					namespace=namespace,
					render_images=render_slides,
				)
		except Exception as exc:
			warnings.append(f"{name}：嵌入内容转换失败（{exc}）")
		return None

	if suffix in (".docx", ".docm"):
		doc = parse_docx(
			data,
			assets,
			source_name=source.name,
			depth=0,
			namespace="",
			embedded_parser=embedded_parser,
		)
		kind = "document"
	elif suffix in (".pptx", ".pptm"):
		doc = parse_pptx(
			data,
			assets,
			source_name=source.name,
			namespace="",
			render_images=render_slides,
		)
		kind = "slides"
	else:
		raise ValueError("不支持的格式")

	if title:
		_set_title(doc, title)
	warnings.extend(doc.warnings)

	writer = _PageWriter(root)
	writer.write(doc, kind=kind, embedded=False)

	# Embedded documents are written after the parent so the parent keeps the
	# clean page name even when an embedded document has the same title.
	for embed in _walk_embedded(doc):
		if embed.document is None:
			continue
		writer.write(embed.document, kind="embedded", embedded=True)

	manifest = {
		"generator": "word2md",
		"version": "0.1.0",
		"source": source.name,
		"title": doc.title,
		"pages": [
			{
				"title": p.title,
				"kind": p.kind,
				"embedded": p.embedded,
				"document": p.document_path,
				"outline": p.outline_path,
			}
			for p in writer.outputs
		],
		"assets": [
			{"path": a.rel_from_root, "size": a.size}
			for a in assets.records
		],
		"warnings": warnings,
	}
	(root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

	result = ConversionResult(
		source=str(source),
		title=doc.title,
		root=str(root),
		pages=writer.outputs,
		assets=[{"path": a.rel_from_root, "size": a.size} for a in assets.records],
		warnings=warnings,
	)
	return result


def convert_file(
	path: str | Path,
	out_dir: str | Path | None = None,
	*,
	title: str | None = None,
	render_slides: bool = True,
) -> ConversionResult:
	source = Path(path).resolve()
	if not source.is_file():
		raise FileNotFoundError(str(source))
	if out_dir is None:
		out_dir = source.parent / f"{source.stem}-word2md"
	return convert_bytes(
		source.read_bytes(),
		source.name,
		out_dir,
		title=title,
		render_slides=render_slides,
	)
