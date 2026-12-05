"""DOCX -> block model.

The parser is intentionally conservative about headings: only explicit Word
heading/title styles become Markdown headings.  Bold body text, coloured text
and paragraph shading never create a heading.  That avoids the common
"every bold parameter name is a heading" failure.
"""

from __future__ import annotations

import posixpath
import re
import zipfile
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Callable

import xml.etree.ElementTree as ET

from .assets import AssetManager, safe_stem
from .model import Block, EmbedData, ImageRef, ParsedDocument, TableData
from .ole import extract_ole_package
from .omml import omml_to_latex

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
V = "urn:schemas-microsoft-com:vml"
O = "urn:schemas-microsoft-com:office:office"
C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
DC = "http://purl.org/dc/elements/1.1/"


def q(ns: str, tag: str) -> str:
	return f"{{{ns}}}{tag}"


def local(tag: str) -> str:
	return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _text(el: ET.Element | None) -> str:
	if el is None:
		return ""
	return "".join(t.text or "" for t in el.iter() if local(t.tag) == "t")


def _on_off(el: ET.Element | None) -> bool:
	if el is None:
		return False
	value = el.get(q(W, "val"))
	return value is None or value.lower() not in ("0", "false", "off", "none")


_MONO_FONTS = {
	"consolas",
	"courier",
	"courier new",
	"cascadia code",
	"cascadia mono",
	"source code pro",
	"fira code",
	"monaco",
	"menlo",
	"sfmono-regular",
	"lucida console",
	"dejavu sans mono",
	"jetbrains mono",
}


def is_mono_font(name: str) -> bool:
	return (name or "").strip().lower() in _MONO_FONTS


@dataclass
class StyleInfo:
	style_id: str = ""
	name: str = ""
	heading_level: int | None = None
	is_title: bool = False
	is_subtitle: bool = False
	is_code: bool = False
	is_param: bool = False
	skip: bool = False
	based_on: str = ""


class StyleBook:
	def __init__(self, styles_root: ET.Element | None):
		self.styles: dict[str, StyleInfo] = {}
		self.default_id = ""
		if styles_root is None:
			return
		for st in styles_root.findall(q(W, "style")):
			sid = st.get(q(W, "styleId"), "")
			typ = st.get(q(W, "type"), "")
			if typ != "paragraph":
				continue
			name_el = st.find(q(W, "name"))
			name = name_el.get(q(W, "val"), "") if name_el is not None else sid
			based = st.find(q(W, "basedOn"))
			based_id = based.get(q(W, "val"), "") if based is not None else ""
			info = self._classify(sid, name)
			info.based_on = based_id
			self.styles[sid] = info
			if st.get(q(W, "default")) in ("1", "true"):
				self.default_id = sid
		if not self.default_id:
			for sid, info in self.styles.items():
				if info.name.lower() == "normal":
					self.default_id = sid
					break

	@staticmethod
	def _classify(sid: str, name: str) -> StyleInfo:
		info = StyleInfo(style_id=sid, name=name)
		low = name.strip().lower()
		if low.startswith("toc") or "table of contents" in low:
			info.skip = True
			return info
		if "文档主标题" in name or "主标题" in name or low in ("title", "标题"):
			info.heading_level = 0
			info.is_title = True
			return info
		if "次标题" in name or "副标题" in name or low == "subtitle":
			info.is_subtitle = True
			return info
		if any(x in low for x in ("代码", "code", "preformatted", "html pre", "源码")):
			info.is_code = True
			return info
		if "参数列表" in name and "子列表" not in name:
			info.is_param = True
			return info

		# Explicit heading styles only.
		m = re.search(r"heading\s*([1-9])", low)
		if m:
			info.heading_level = int(m.group(1))
			return info
		m = re.search(r"标题\s*([1-9])", name)
		if m:
			info.heading_level = int(m.group(1))
			return info
		cn = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
		m = re.search(r"([一二三四五六七八九])级标题", name)
		if m:
			info.heading_level = cn[m.group(1)]
			return info
		if "半括号标题" in name:
			info.heading_level = 5
			return info
		if "圆括号标题" in name:
			info.heading_level = 6
			return info
		return info

	def get(self, style_id: str) -> StyleInfo:
		if style_id in self.styles:
			return self.styles[style_id]
		# Follow basedOn once; enough for the usual Normal -> body chain.
		seen = set()
		current = style_id
		while current and current not in seen:
			seen.add(current)
			info = self.styles.get(current)
			if info is None:
				break
			if info.based_on and info.based_on in self.styles:
				parent = self.styles[info.based_on]
				if parent.heading_level is not None:
					return parent
				if parent.is_code:
					return parent
			return info
		return StyleInfo(style_id=style_id, name=style_id)

	def default(self) -> StyleInfo:
		return self.styles.get(self.default_id, StyleInfo(style_id=self.default_id, name="Normal"))


class NumberingBook:
	def __init__(self, root: ET.Element | None):
		self.num_to_abstract: dict[str, str] = {}
		self.abstract_levels: dict[str, dict[str, dict[str, str]]] = {}
		if root is None:
			return
		for num in root.findall(q(W, "num")):
			nid = num.get(q(W, "numId"), "")
			abs_el = num.find(q(W, "abstractNumId"))
			if abs_el is not None:
				self.num_to_abstract[nid] = abs_el.get(q(W, "val"), "")
		for abstract in root.findall(q(W, "abstractNum")):
			aid = abstract.get(q(W, "abstractNumId"), "")
			levels: dict[str, dict[str, str]] = {}
			for lvl in abstract.findall(q(W, "lvl")):
				ilvl = lvl.get(q(W, "ilvl"), "0")
				fmt_el = lvl.find(q(W, "numFmt"))
				text_el = lvl.find(q(W, "lvlText"))
				start_el = lvl.find(q(W, "start"))
				levels[ilvl] = {
					"fmt": fmt_el.get(q(W, "val"), "bullet") if fmt_el is not None else "bullet",
					"text": text_el.get(q(W, "val"), "") if text_el is not None else "",
					"start": start_el.get(q(W, "val"), "1") if start_el is not None else "1",
				}
			self.abstract_levels[aid] = levels

	def level(self, num_id: str, ilvl: int) -> dict[str, str]:
		aid = self.num_to_abstract.get(num_id, "")
		return self.abstract_levels.get(aid, {}).get(str(ilvl), {"fmt": "bullet", "text": "", "start": "1"})


@dataclass
class Segment:
	kind: str  # text, image, embed, math
	text: str = ""
	image: ImageRef | None = None
	embed: EmbedData | None = None
	display: bool = False


class _InlineBuilder:
	def __init__(self):
		self.parts: list[str] = []
		self.segments: list[Segment] = []

	def add(self, text: str) -> None:
		if text:
			self.parts.append(text)

	def flush(self) -> None:
		if self.parts:
			text = "".join(self.parts).strip()
			if text:
				self.segments.append(Segment("text", text=text))
			self.parts = []

	def image(self, image: ImageRef) -> None:
		self.flush()
		self.segments.append(Segment("image", image=image))

	def embed(self, embed: EmbedData) -> None:
		self.flush()
		self.segments.append(Segment("embed", embed=embed))

	def math(self, latex: str, display: bool = False) -> None:
		self.flush()
		self.segments.append(Segment("math", text=latex, display=display))


class DocxPackage:
	def __init__(self, data: bytes, filename: str = "document.docx"):
		self.data = data
		self.filename = filename
		self.z = zipfile.ZipFile(BytesIO(data))
		self.document = self._xml("word/document.xml")
		self.styles = StyleBook(self._xml("word/styles.xml"))
		self.numbering = NumberingBook(self._xml("word/numbering.xml"))
		self.rels = self._rels("word/_rels/document.xml.rels")
		self.core_title = self._core_title()

	def _xml(self, part: str) -> ET.Element | None:
		if part not in self.z.namelist():
			return None
		try:
			return ET.fromstring(self.z.read(part))
		except ET.ParseError:
			return None

	def _rels(self, part: str) -> dict[str, tuple[str, bool]]:
		root = self._xml(part)
		out: dict[str, tuple[str, bool]] = {}
		if root is None:
			return out
		for rel in root.findall("{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"):
			rid = rel.get("Id", "")
			target = rel.get("Target", "")
			external = rel.get("TargetMode", "") == "External"
			out[rid] = (target, external)
		return out

	def _core_title(self) -> str:
		root = self._xml("docProps/core.xml")
		if root is None:
			return ""
		el = root.find(q(DC, "title"))
		return (el.text or "").strip() if el is not None else ""

	def read(self, part: str) -> bytes | None:
		if part in self.z.namelist():
			return self.z.read(part)
		return None

	def resolve_rid(self, rid: str) -> tuple[str, bytes] | None:
		rel = self.rels.get(rid)
		if not rel or rel[1]:
			return None
		target = rel[0]
		if target.startswith("/"):
			part = target.lstrip("/")
		else:
			part = posixpath.normpath(posixpath.join("word", target))
		data = self.read(part)
		if data is None:
			return None
		return part, data

	def part_name(self, rid: str) -> str:
		rel = self.rels.get(rid)
		if not rel or rel[1]:
			return ""
		target = rel[0]
		if target.startswith("/"):
			return target.lstrip("/")
		return posixpath.normpath(posixpath.join("word", target))


EmbeddedParser = Callable[[bytes, str, str, str, int], ParsedDocument | None]


class DocxParser:
	def __init__(
		self,
		package: DocxPackage,
		assets: AssetManager,
		*,
		source_name: str,
		depth: int = 0,
		namespace: str = "",
		embedded_parser: EmbeddedParser | None = None,
	):
		self.pkg = package
		self.assets = assets
		self.source_name = source_name
		self.depth = depth
		self.namespace = namespace
		self.embedded_parser = embedded_parser
		self.blocks: list[Block] = []
		self.warnings: list[str] = []
		self.code_lines: list[str] = []
		self.title_text = ""
		self.title_block: Block | None = None
		self.has_title_style = False
		self._embed_index = 0
		self._num_counters: dict[tuple[str, int], int] = {}
		self._footnotes: dict[str, str] = {}

	def parse(self) -> ParsedDocument:
		body = self.pkg.document.find(q(W, "body")) if self.pkg.document is not None else None
		if body is None:
			raise ValueError("不是有效的 DOCX：缺少 word/document.xml/body")
		for child in list(body):
			name = local(child.tag)
			if name == "p":
				self._parse_paragraph(child)
			elif name == "tbl":
				self._flush_code()
				self._parse_table(child)
			elif name == "sdt":
				content = child.find(q(W, "sdtContent"))
				if content is not None:
					for sub in list(content):
						if local(sub.tag) == "p":
							self._parse_paragraph(sub)
						elif local(sub.tag) == "tbl":
							self._flush_code()
							self._parse_table(sub)
			elif name == "altChunk":
				self._parse_alt_chunk(child)
			elif name in ("sectPr", "bookmarkStart", "bookmarkEnd"):
				continue
		self._flush_code()

		title = self.title_text.strip()
		title_inserted = False
		if not title:
			title = self.pkg.core_title or Path(self.source_name).stem or "未命名文档"
			if not self.title_block:
				self.blocks.insert(0, Block("heading", text=title, level=0))
				title_inserted = True
		else:
			# Determine title offset: sections under a document title become H2+.
			pass
		if self.title_block is not None or title_inserted:
			for block in self.blocks:
				if block.kind == "heading" and block.level and block.level > 0:
					block.level = min(6, block.level + 1)
		return ParsedDocument(
			title=title,
			blocks=self.blocks,
			warnings=self.warnings,
			source_name=self.source_name,
			has_title_style=self.has_title_style,
		)

	# ------------------------------------------------------------------ styles
	def _style_of(self, p: ET.Element) -> StyleInfo:
		ppr = p.find(q(W, "pPr"))
		style_id = ""
		if ppr is not None:
			ps = ppr.find(q(W, "pStyle"))
			if ps is not None:
				style_id = ps.get(q(W, "val"), "")
		return self.pkg.styles.get(style_id) if style_id else self.pkg.styles.default()

	def _parse_paragraph(self, p: ET.Element) -> None:
		style = self._style_of(p)
		if style.skip:
			return
		if style.is_code or self._is_code_paragraph(p):
			self.code_lines.append(self._code_text(p))
			return
		self._flush_code()

		if style.is_title and not self.title_block:
			text = self._inline_text(p).strip()
			if text:
				block = Block("heading", text=text, level=0)
				self.blocks.append(block)
				self.title_block = block
				self.title_text = text
				self.has_title_style = True
			return
		if style.heading_level is not None and style.heading_level > 0:
			text = self._inline_text(p).strip()
			if text:
				self.blocks.append(Block("heading", text=text, level=style.heading_level))
			return

		num_pr = p.find(f"{q(W, 'pPr')}/{q(W, 'numPr')}")
		if num_pr is not None:
			text = self._inline_text(p).strip()
			if not text:
				return
			level_el = num_pr.find(q(W, "ilvl"))
			num_el = num_pr.find(q(W, "numId"))
			ilvl = int(level_el.get(q(W, "val"), "0")) if level_el is not None else 0
			num_id = num_el.get(q(W, "val"), "0") if num_el is not None else "0"
			marker, ordered = self._marker(num_id, ilvl)
			self.blocks.append(
				Block(
					"list_item",
					text=text,
					ordered=ordered,
					marker=marker,
					list_level=ilvl,
				)
			)
			return

		segments = self._inline_segments(p)
		self._segments_to_blocks(segments, style)

	def _marker(self, num_id: str, ilvl: int) -> tuple[str, bool]:
		lev = self.pkg.numbering.level(num_id, ilvl)
		fmt = lev.get("fmt", "bullet")
		if fmt in ("bullet", "none"):
			return "-", False
		key = (num_id, ilvl)
		start = int(lev.get("start", "1") or "1")
		n = self._num_counters.get(key, start)
		self._num_counters[key] = n + 1
		# Reset children when a new level-0 item starts.
		for k in list(self._num_counters):
			if k[0] == num_id and k[1] > ilvl:
				del self._num_counters[k]
		if fmt == "decimal":
			marker = f"{n}."
		elif fmt == "lowerLetter":
			marker = f"{chr(ord('a') + (n - 1) % 26)}."
		elif fmt == "upperLetter":
			marker = f"{chr(ord('A') + (n - 1) % 26)}."
		elif fmt == "lowerRoman":
			marker = f"{self._roman(n).lower()}."
		elif fmt == "upperRoman":
			marker = f"{self._roman(n)}."
		else:
			marker = f"{n}."
		template = lev.get("text", "")
		if template:
			marker = re.sub(r"%\d", str(n), template)
			if not marker.endswith((".", "、", ")", "）")):
				marker += "."
		return marker, True

	@staticmethod
	def _roman(n: int) -> str:
		vals = [(1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")]
		out = ""
		for v, s in vals:
			while n >= v:
				out += s
				n -= v
		return out or "I"

	# ------------------------------------------------------------------ code
	def _is_code_paragraph(self, p: ET.Element) -> bool:
		text = _text(p)
		ppr = p.find(q(W, "pPr"))
		shd = ppr.find(q(W, "shd")) if ppr is not None else None
		fill = (shd.get(q(W, "fill"), "") if shd is not None else "").lower()
		has_shading = fill not in ("", "auto", "ffffff")
		if not text.strip():
			# Blank shaded paragraphs inside a code block are intentional blank
			# lines, not paragraph breaks.
			return has_shading and bool(self.code_lines)
		runs = p.findall(f".//{q(W, 'r')}")
		fonts = []
		for r in runs:
			rpr = r.find(q(W, "rPr"))
			rf = rpr.find(q(W, "rFonts")) if rpr is not None else None
			if rf is not None:
				fonts.append(rf.get(q(W, "ascii")) or rf.get(q(W, "hAnsi")) or rf.get(q(W, "eastAsia")) or "")
		if not fonts:
			return False
		mono = sum(1 for f in fonts if is_mono_font(f))
		if mono < max(1, int(len(fonts) * 0.7)):
			return False
		# A mono paragraph is code when it is shaded or contains code-ish syntax.
		codeish = bool(re.search(r"[{};=<>#]|import |def |class |SELECT |console\.|^\s*\$", text, re.I | re.M))
		return has_shading or codeish

	def _code_text(self, p: ET.Element) -> str:
		parts: list[str] = []
		for node in p.iter():
			name = local(node.tag)
			if name == "t" and node.text:
				parts.append(node.text)
			elif name == "tab":
				parts.append("\t")
			elif name == "br":
				parts.append("\n")
			elif name == "noBreakHyphen":
				parts.append("-")
		return "".join(parts).rstrip("\n")

	def _flush_code(self) -> None:
		if not self.code_lines:
			return
		lines = self.code_lines
		self.code_lines = []
		while lines and not lines[-1].strip():
			lines.pop()
		if not any(line.strip() for line in lines):
			return
		code = "\n".join(lines)
		self.blocks.append(Block("code", code=code, lang=detect_language(code)))

	# ------------------------------------------------------------------ inline
	def _inline_segments(self, p: ET.Element) -> list[Segment]:
		builder = _InlineBuilder()
		self._walk_inline(p, builder, for_table=False)
		builder.flush()
		return builder.segments

	def _inline_text(self, p: ET.Element) -> str:
		builder = _InlineBuilder()
		self._walk_inline(p, builder, for_table=False)
		builder.flush()
		return normalize_inline_markdown(
			"".join(
				s.text if s.kind == "text" else (f"${s.text}$" if s.kind == "math" else "")
				for s in builder.segments
			)
		)

	def _table_cell_text(self, p: ET.Element) -> str:
		builder = _InlineBuilder()
		self._walk_inline(p, builder, for_table=True)
		builder.flush()
		parts = []
		for s in builder.segments:
			if s.kind == "text":
				parts.append(s.text)
			elif s.kind == "math":
				parts.append(f"${s.text}$")
			elif s.kind == "image" and s.image:
				parts.append(f"![{s.image.alt}]({s.image.path})")
			elif s.kind == "embed" and s.embed:
				parts.append(f"[嵌入对象：{s.embed.title}]")
		return normalize_inline_markdown(" ".join(parts).strip())

	def _walk_inline(self, el: ET.Element, builder: _InlineBuilder, *, for_table: bool) -> None:
		for child in list(el):
			name = local(child.tag)
			if name in ("pPr", "rPr", "sectPr", "proofErr", "bookmarkStart", "bookmarkEnd", "commentReference"):
				continue
			if name == "r":
				self._walk_run(child, builder)
			elif name == "hyperlink":
				rid = child.get(q(R, "id"), "")
				url = ""
				if rid:
					rel = self.pkg.rels.get(rid)
					if rel and rel[1]:
						url = rel[0]
				sub = _InlineBuilder()
				self._walk_inline(child, sub, for_table=for_table)
				sub.flush()
				label = "".join(s.text for s in sub.segments if s.kind == "text")
				if label and url:
					builder.add(f"[{label}]({url})")
				elif label:
					builder.add(label)
				for s in sub.segments:
					if s.kind == "image":
						builder.image(s.image)  # type: ignore[arg-type]
					elif s.kind == "embed":
						builder.embed(s.embed)  # type: ignore[arg-type]
					elif s.kind == "math":
						builder.math(s.text, s.display)
			elif name in ("sdt", "smartTag", "customXml", "ins", "moveTo"):
				target = child.find(q(W, "sdtContent")) if name == "sdt" else child
				if target is not None:
					self._walk_inline(target, builder, for_table=for_table)
			elif name in ("del", "moveFrom"):
				continue
			elif name == "fldSimple":
				instr = child.get(q(W, "instr"), "")
				sub = _InlineBuilder()
				self._walk_inline(child, sub, for_table=for_table)
				sub.flush()
				label = "".join(s.text for s in sub.segments if s.kind == "text")
				m = re.search(r'HYPERLINK\s+"([^"]+)"', instr, re.I)
				if m and label:
					builder.add(f"[{label}]({m.group(1)})")
				elif label:
					builder.add(label)
			elif name == "oMathPara":
				text = self._math_text(child)
				if text:
					builder.math(text, display=not for_table)
			elif name == "oMath":
				text = self._math_text(child)
				if text:
					builder.math(text, display=False)
			elif name == "drawing":
				self._append_drawing(child, builder)
			elif name == "pict":
				self._append_pict(child, builder)
			elif name == "object":
				self._append_object(child, builder)
			elif name == "footnoteReference":
				fid = child.get(q(W, "id"), "")
				builder.add(f"[^fn{fid}]")
			elif name == "endnoteReference":
				fid = child.get(q(W, "id"), "")
				builder.add(f"[^en{fid}]")
			elif name == "br":
				builder.add("\n")
			elif name == "tab":
				builder.add("\t")
			elif name == "noBreakHyphen":
				builder.add("-")
			elif name == "softHyphen":
				continue
			elif name == "sym":
				code = child.get(q(W, "char"), "")
				try:
					builder.add(chr(int(code, 16)))
				except Exception:
					pass
			elif name in ("instrText", "delText", "lastRenderedPageBreak"):
				continue
			else:
				# Unknown wrapper (mc:AlternateContent, w:txbxContent, ...):
				# keep its visible children.
				self._walk_inline(child, builder, for_table=for_table)

	def _walk_run(self, run: ET.Element, builder: _InlineBuilder) -> None:
		props = _RunProps(run)
		for child in list(run):
			name = local(child.tag)
			if name == "rPr":
				continue
			if name == "t":
				builder.add(props.format(child.text or ""))
			elif name == "br":
				builder.add("\n")
			elif name == "tab":
				builder.add("\t")
			elif name == "drawing":
				self._append_drawing(child, builder)
			elif name == "pict":
				self._append_pict(child, builder)
			elif name == "object":
				self._append_object(child, builder)
			elif name == "noBreakHyphen":
				builder.add("-")
			elif name == "softHyphen":
				continue
			elif name == "lastRenderedPageBreak":
				continue
			elif name == "footnoteReference":
				builder.add(f"[^fn{child.get(q(W, 'id'), '')}]")
			elif name == "instrText":
				continue

	def _math_text(self, el: ET.Element) -> str:
		try:
			return omml_to_latex(el)
		except Exception:
			return _text(el)

	def _segments_to_blocks(self, segments: list[Segment], style: StyleInfo) -> None:
		text_buf: list[str] = []

		def flush() -> None:
			if not text_buf:
				return
			text = normalize_inline_markdown("".join(text_buf).strip())
			text_buf.clear()
			if not text:
				return
			if style.is_param and "**" not in text:
				text = "**" + text + "**"
			if style.is_param:
				# A closing bracket may be outside the last bold run in Word.
				text = re.sub(r"\*\*([^*\n]+?)\*\*([）】])$", r"**\1\2**", text)
			if style.is_subtitle and not (text.startswith("*") and text.endswith("*")):
				text = "*" + text + "*"
			text = escape_heading_start(text)
			self.blocks.append(Block("paragraph", text=text))

		for seg in segments:
			if seg.kind == "text":
				text_buf.append(seg.text)
			elif seg.kind == "math":
				if seg.display:
					flush()
					self.blocks.append(Block("math", text=seg.text))
				else:
					text_buf.append(f"${seg.text}$")
			elif seg.kind == "image" and seg.image:
				flush()
				self.blocks.append(Block("image", image=seg.image))
			elif seg.kind == "embed" and seg.embed:
				flush()
				self.blocks.append(Block("embed", embed=seg.embed))
		flush()

	# ------------------------------------------------------------------ images
	def _append_drawing(self, el: ET.Element, builder: _InlineBuilder) -> None:
		blips = el.findall(f".//{q(A, 'blip')}")
		added = False
		for i, blip in enumerate(blips):
			rid = blip.get(q(R, "embed"), "")
			if not rid:
				continue
			image = self._image_from_rid(rid, self._doc_pr_alt(el) or f"图片 {i + 1}")
			if image:
				builder.image(image)
				added = True
		ole = el.find(f".//{q(O, 'OLEObject')}")
		if ole is not None:
			embed = self._embed_from_ole(ole)
			if embed:
				builder.embed(embed)
				added = True
		if not added:
			# Charts / SmartArt / text boxes: keep any visible text.
			if el.find(f".//{q(C, 'chart')}") is not None:
				builder.add("[图表]")
			else:
				text = "".join(t.text or "" for t in el.iter() if local(t.tag) == "t").strip()
				if text:
					builder.add(text)

	def _append_pict(self, el: ET.Element, builder: _InlineBuilder) -> None:
		image_data = el.find(f".//{q(V, 'imagedata')}")
		if image_data is not None:
			rid = image_data.get(q(R, "id"), "")
			if rid:
				shape = el.find(f".//{q(V, 'shape')}")
				alt = ""
				if shape is not None:
					alt = shape.get("alt", "") or shape.get("title", "")
				image = self._image_from_rid(rid, alt or "图片")
				if image:
					builder.image(image)
					return
		text = "".join(t.text or "" for t in el.iter() if local(t.tag) == "t").strip()
		if text:
			builder.add(text)

	def _append_object(self, el: ET.Element, builder: _InlineBuilder) -> None:
		preview = el.find(f".//{q(V, 'imagedata')}")
		if preview is not None:
			rid = preview.get(q(R, "id"), "")
			if rid:
				image = self._image_from_rid(rid, "嵌入对象预览")
				if image:
					builder.image(image)
		ole = el.find(f".//{q(O, 'OLEObject')}")
		if ole is not None:
			embed = self._embed_from_ole(ole)
			if embed:
				builder.embed(embed)
		elif not preview:
			text = "".join(t.text or "" for t in el.iter() if local(t.tag) == "t").strip()
			if text:
				builder.add(text)

	def _doc_pr_alt(self, el: ET.Element) -> str:
		doc_pr = el.find(f".//{q(WP, 'docPr')}")
		if doc_pr is None:
			return ""
		return doc_pr.get("descr", "") or doc_pr.get("name", "")

	def _image_from_rid(self, rid: str, alt: str) -> ImageRef | None:
		resolved = self.pkg.resolve_rid(rid)
		if not resolved:
			return None
		part, data = resolved
		ext = Path(part).suffix or ".png"
		asset = self.assets.save_bytes(data, Path(part).name, category="images", namespace=self.namespace)
		return ImageRef(path=asset.rel_from_pages, alt=alt or Path(part).stem)

	# ------------------------------------------------------------------ embeds
	def _embed_from_ole(self, ole: ET.Element) -> EmbedData | None:
		rid = ole.get(q(R, "id"), "")
		if not rid:
			return None
		resolved = self.pkg.resolve_rid(rid)
		if not resolved:
			return None
		part, data = resolved
		prog = ole.get(q(O, "ProgID"), "")
		display = ole.get(q(O, "ShapeID"), "") or Path(part).stem
		return self._make_embed(data, Path(part).name, prog, display)

	def _make_embed(self, data: bytes, target_name: str, prog_id: str, display: str) -> EmbedData:
		self._embed_index += 1
		stem = safe_stem(Path(display).stem, f"embed-{self._embed_index}", 60)
		namespace = (self.namespace + "/" if self.namespace else "") + f"embeds/{stem}-{self._embed_index}"
		original = self.assets.save_bytes(data, target_name, category="embeds", namespace=namespace)
		title = Path(display).stem or Path(target_name).stem

		actual_data = data
		actual_ext = Path(target_name).suffix.lower()
		actual_name = target_name
		if actual_ext in ("", ".bin", ".dat") or actual_data[:4] not in (b"PK\x03\x04",):
			extracted = extract_ole_package(data)
			if extracted:
				actual_data, _ = extracted
				actual_ext = detect_office_ext(actual_data)
				actual_name = stem + actual_ext

		extracted_asset = None
		if actual_ext in (".docx", ".docm", ".pptx", ".pptm", ".xlsx", ".xlsm"):
			extracted_asset = self.assets.save_bytes(
				actual_data, actual_name, category="embeds", namespace=namespace
			)

		info = EmbedData(
			title=title,
			original_path=original.rel_from_pages,
			original_name=Path(target_name).name,
			extracted_path=extracted_asset.rel_from_pages if extracted_asset else "",
		)
		actual_ext = detect_office_ext(actual_data) if actual_ext in ("", ".bin", ".dat") else actual_ext
		if actual_ext in (".docx", ".docm", ".pptx", ".pptm") and self.embedded_parser and self.depth < 4:
			try:
				info.document = self.embedded_parser(
					actual_data, actual_name, actual_ext, namespace, self.depth + 1
				)
			except Exception as exc:  # keep the extracted file even if parsing fails
				info.warning = f"嵌入文档转换失败：{exc}"
		elif actual_ext:
			info.warning = "已提取原始文件，但该格式暂未转换为 Markdown。"
		return info

	def _parse_alt_chunk(self, el: ET.Element) -> None:
		rid = el.get(q(R, "id"), "")
		resolved = self.pkg.resolve_rid(rid) if rid else None
		if not resolved:
			return
		part, data = resolved
		text = data.decode("utf-8", "ignore")
		# Strip tags very conservatively; altChunk is normally an HTML fragment.
		text = re.sub(r"<script[\s\S]*?</script>", "", text, flags=re.I)
		text = re.sub(r"<style[\s\S]*?</style>", "", text, flags=re.I)
		text = re.sub(r"<[^>]+>", " ", text)
		text = re.sub(r"\s+", " ", text).strip()
		if text:
			self.blocks.append(Block("paragraph", text=escape_heading_start(text)))

	def _parse_table(self, tbl: ET.Element) -> None:
		rows: list[list[str]] = []
		for tr in tbl.findall(q(W, "tr")):
			row: list[str] = []
			for tc in tr.findall(q(W, "tc")):
				paras = tc.findall(q(W, "p"))
				cell = "<br>".join(self._table_cell_text(p) for p in paras).strip()
				row.append(cell)
				span_el = tc.find(f"{q(W, 'tcPr')}/{q(W, 'gridSpan')}")
				if span_el is not None:
					try:
						row.extend([""] * (int(span_el.get(q(W, "val"), "1")) - 1))
					except ValueError:
						pass
			if row:
				rows.append(row)
		if not rows:
			return
		self.blocks.append(Block("table", table=TableData(rows=rows, header=True)))


class _RunProps:
	def __init__(self, run: ET.Element):
		self.rpr = run.find(q(W, "rPr"))
		self.bold = False
		self.italic = False
		self.strike = False
		self.underline = False
		self.sup = False
		self.sub = False
		self.code = False
		if self.rpr is None:
			return
		self.bold = _on_off(self.rpr.find(q(W, "b")))
		self.italic = _on_off(self.rpr.find(q(W, "i")))
		self.strike = _on_off(self.rpr.find(q(W, "strike")))
		u = self.rpr.find(q(W, "u"))
		self.underline = u is not None and u.get(q(W, "val"), "single") not in ("none", "0", "false")
		va = self.rpr.find(q(W, "vertAlign"))
		val = va.get(q(W, "val"), "") if va is not None else ""
		self.sup = val == "superscript"
		self.sub = val == "subscript"
		rf = self.rpr.find(q(W, "rFonts"))
		if rf is not None:
			self.code = any(is_mono_font(rf.get(q(W, n), "")) for n in ("ascii", "hAnsi", "cs"))
		style = self.rpr.find(q(W, "rStyle"))
		if style is not None and "code" in style.get(q(W, "val"), "").lower():
			self.code = True

	def format(self, text: str) -> str:
		if not text:
			return ""
		lead = text[: len(text) - len(text.lstrip())]
		trail = text[len(text.rstrip()) :]
		core = text.strip()
		if not core:
			return text
		# Do not turn a bold punctuation-only run into "**。**".
		if not any(ch.isalnum() or "\u4e00" <= ch <= "\u9fff" for ch in core):
			return text
		core = escape_markdown_text(core)
		if self.code:
			ticks = "`" if "`" not in core else "``"
			return f"{lead}{ticks}{core}{ticks}{trail}"
		if self.strike:
			core = f"~~{core}~~"
		if self.bold and self.italic:
			core = f"***{core}***"
		elif self.bold:
			core = f"**{core}**"
		elif self.italic:
			core = f"*{core}*"
		if self.underline:
			core = f"<u>{core}</u>"
		if self.sup:
			core = f"<sup>{core}</sup>"
		elif self.sub:
			core = f"<sub>{core}</sub>"
		return f"{lead}{core}{trail}"


def escape_markdown_text(text: str) -> str:
	text = text.replace("\\", "\\\\")
	for ch in ("`", "*", "<", ">"):
		text = text.replace(ch, "\\" + ch)
	# Underscore inside words is often a real underscore (GPU_Die); escaping
	# keeps Markdown from interpreting pairs as emphasis.
	text = text.replace("_", "\\_")
	return text


def normalize_inline_markdown(text: str) -> str:
	"""Merge run-level formatting artifacts such as ``**A****B**``.

	Word stores bold across several runs while Markdown stores it around a
	span, so adjacent run wrappers produce ``****``.  Merge only adjacent bold
	spans separated by whitespace; leave other emphasis untouched.
	"""
	text = text.replace("****", "")
	# Merge adjacent bold spans, including a single punctuation/bracket between
	# them. Word commonly splits "HBM" and "（High Bandwidth Memory...）" into
	# separate bold runs.
	pattern = re.compile(r"\*\*([^*\n]+?)\*\*([（(【\[：:，,。.、；;\s]+)\*\*([^*\n]+?)\*\*")
	spaced = re.compile(r"\*\*([^*\n]+?)\*\*\s+\*\*([^*\n]+?)\*\*")
	for _ in range(8):
		new = pattern.sub(r"**\1\2\3**", text)
		new = spaced.sub(r"**\1 \2**", new)
		if new == text:
			break
		text = new
	return text


def escape_heading_start(text: str) -> str:
	# A body paragraph that happens to start with "# " must not become a heading.
	return re.sub(r"^(\s*)#(?=\s|#|$)", r"\1\\#", text)


def detect_language(code: str) -> str:
	s = code.strip()
	low = s.lower()
	if not s:
		return "text"
	if s.startswith("{") or s.startswith("["):
		try:
			import json

			json.loads(s)
			return "json"
		except Exception:
			pass
	if re.search(r"^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE|ALTER\s+TABLE)\b", s, re.I):
		return "sql"
	if re.search(r"^\s*(#include|int\s+main\s*\(|std::|template\s*<)", s):
		return "cpp"
	if re.search(r"^\s*package\s+main\b|^\s*func\s+\w+\s*\(", s):
		return "go"
	if re.search(r"^\s*(public\s+class|import\s+java\.|System\.out\.)", s):
		return "java"
	if re.search(r"^\s*(const|let|var)\s+\w+\s*=|=>|console\.log|function\s+\w+\s*\(", s):
		return "typescript" if re.search(r"\b(interface|type)\s+\w+", s) else "javascript"
	if re.search(r"^\s*(import\s+\w+|from\s+\w+\s+import|def\s+\w+\s*\(|print\(|torch\.|numpy\.|np\.)", s, re.M):
		return "python"
	if re.search(r"^\s*(#!/bin/(ba)?sh|\$\s|pip\s|conda\s|npm\s|npx\s|git\s|nvidia-smi|apt\s|docker\s)", s, re.M):
		return "bash"
	if re.search(r"^\s*<(!doctype|html|div|table|svg)\b", s, re.I):
		return "html"
	if re.search(r"^\s*[A-Za-z_][\w.-]*:\s+\S", s, re.M) and "\n" in s:
		return "yaml"
	return "text"


def detect_office_ext(data: bytes) -> str:
	if data[:4] != b"PK\x03\x04":
		return ""
	try:
		with zipfile.ZipFile(BytesIO(data)) as z:
			names = set(z.namelist())
			if "word/document.xml" in names:
				return ".docx"
			if "ppt/presentation.xml" in names:
				return ".pptx"
			if "xl/workbook.xml" in names:
				return ".xlsx"
	except Exception:
		return ""
	return ""


def parse_docx(
	data: bytes,
	assets: AssetManager,
	*,
	source_name: str,
	depth: int = 0,
	namespace: str = "",
	embedded_parser: EmbeddedParser | None = None,
) -> ParsedDocument:
	pkg = DocxPackage(data, source_name)
	parser = DocxParser(
		pkg,
		assets,
		source_name=source_name,
		depth=depth,
		namespace=namespace,
		embedded_parser=embedded_parser,
	)
	return parser.parse()
