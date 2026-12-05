"""Markdown model and renderers for word2md.

The converter keeps a small block model instead of rendering straight to one
Markdown dialect.  That lets the same parse feed both a normal document page and
a Tine/Logseq-style outliner page.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal


@dataclass
class ImageRef:
	path: str
	alt: str = "图片"


@dataclass
class TableData:
	rows: list[list[str]]
	header: bool = True


@dataclass
class EmbedData:
	"""An embedded object extracted from the source package."""

	title: str
	original_path: str = ""
	original_name: str = ""
	document: Any = None
	extracted_path: str = ""
	warning: str = ""


@dataclass
class Block:
	kind: Literal[
		"heading",
		"paragraph",
		"code",
		"table",
		"image",
		"math",
		"slide",
		"embed",
		"list_item",
		"raw",
	]
	text: str = ""
	level: int = 0
	code: str = ""
	lang: str = ""
	table: TableData | None = None
	image: ImageRef | None = None
	quote: list[str] = field(default_factory=list)
	slide_no: int = 0
	embed: EmbedData | None = None
	ordered: bool = False
	marker: str = ""
	list_level: int = 0


@dataclass
class ParsedDocument:
	title: str
	blocks: list[Block] = field(default_factory=list)
	warnings: list[str] = field(default_factory=list)
	source_name: str = ""
	# True when a real title paragraph/style existed (as opposed to filename fallback).
	has_title_style: bool = False


def _heading_prefix(level: int) -> str:
	return "#" * max(1, min(6, level))


def _indent(n: int) -> str:
	return "  " * max(0, n)


def _quote_lines(lines: list[str], prefix: str = "> ") -> list[str]:
	if not lines:
		lines = ["（本页无文字）"]
	out = []
	for line in lines:
		if line == "":
			out.append(prefix.rstrip())
		else:
			out.append(prefix + line)
	return out


def _table_markdown(table: TableData) -> list[str]:
	if not table.rows:
		return []
	width = max(len(r) for r in table.rows)
	rows = [list(r) + [""] * (width - len(r)) for r in table.rows]

	def cell(value: str) -> str:
		return value.replace("|", "\\|").replace("\n", "<br>")

	lines = ["| " + " | ".join(cell(v) for v in rows[0]) + " |"]
	lines.append("| " + " | ".join("---" for _ in range(width)) + " |")
	for row in rows[1:]:
		lines.append("| " + " | ".join(cell(v) for v in row) + " |")
	return lines


def _append_text_lines(out: list[str], text: str) -> None:
	# Paragraph text may contain intentional line breaks from w:br.
	for line in text.split("\n"):
		if line.strip():
			out.append(line.rstrip())


def _base_heading_level(doc: ParsedDocument) -> int:
	levels = [b.level for b in doc.blocks if b.kind == "heading" and b.level > 0]
	return min(levels) if levels else 1


def _document_link(path: str) -> str:
	"""Asset links in document pages are relative to the output root.

	Parsers store links relative to ``pages/`` (for Tine pages).  The document
	page now lives at the output root, so strip the one ``../`` segment.
	"""
	if path.startswith("../assets/"):
		return path[3:]
	return path


def render_document(
	doc: ParsedDocument,
	*,
	include_title: bool = True,
	heading_offset: int = 0,
) -> str:
	"""Render a normal, document-shaped Markdown page."""
	out: list[str] = []
	current_heading = 0
	prev_kind = ""

	def emit(lines: list[str], *, blank: bool = True) -> None:
		nonlocal prev_kind
		if blank and out and out[-1] != "":
			out.append("")
		out.extend(lines)

	for block in doc.blocks:
		if block.kind == "heading":
			if block.level == 0:
				if include_title:
					emit([_heading_prefix(1) + " " + block.text])
				current_heading = 0
			else:
				level = max(1, min(6, block.level + heading_offset))
				emit([_heading_prefix(level) + " " + block.text])
				current_heading = level
			prev_kind = block.kind
			continue
		if block.kind == "paragraph":
			lines: list[str] = []
			_append_text_lines(lines, block.text)
			if lines:
				emit(lines)
			prev_kind = block.kind
			continue
		if block.kind == "list_item":
			indent = "  " * max(0, block.list_level)
			marker = block.marker if block.ordered and block.marker else "-"
			line = f"{indent}{marker} {block.text}"
			if prev_kind == "list_item":
				emit([line], blank=False)
			else:
				emit([line])
			prev_kind = block.kind
			continue
		if block.kind == "code":
			lang = block.lang or "text"
			lines = [f"```{lang}", *block.code.splitlines(), "```"]
			emit(lines)
			prev_kind = block.kind
			continue
		if block.kind == "table" and block.table:
			lines = _table_markdown(block.table)
			if lines:
				emit(lines)
			prev_kind = block.kind
			continue
		if block.kind == "image" and block.image:
			emit([f"![{block.image.alt}]({_document_link(block.image.path)})"])
			prev_kind = block.kind
			continue
		if block.kind == "math":
			lines = ["$$", *block.text.splitlines(), "$$"]
			emit(lines)
			prev_kind = block.kind
			continue
		if block.kind == "slide":
			lines: list[str] = []
			if block.image:
				lines.extend([f"![第 {block.slide_no} 页]({_document_link(block.image.path)})", ""])
			else:
				lines.extend([f"**第 {block.slide_no} 页**", ""])
			lines.extend(_quote_lines(block.quote))
			emit(lines)
			prev_kind = block.kind
			continue
		if block.kind == "embed" and block.embed:
			embed = block.embed
			level = max(1, min(6, current_heading + 1))
			embed_title = (embed.document.title if embed.document is not None else "") or embed.title
			lines = [_heading_prefix(level) + f" 嵌入文档：{embed_title}"]
			if embed.original_path:
				lines.append(f"> 原始文件：[{embed.original_name or embed.title}]({_document_link(embed.original_path)})")
			if embed.extracted_path:
				lines.append(f"> 提取文件：[{embed.original_name or embed.title}]({_document_link(embed.extracted_path)})")
			if embed.warning:
				lines.append(f"> 转换提示：{embed.warning}")
			lines.append("")
			if embed.document is not None:
				base = _base_heading_level(embed.document)
				offset = current_heading + 2 - base
				lines.append(
					render_document(
						embed.document,
						include_title=False,
						heading_offset=offset,
					).rstrip()
				)
			emit(lines)
			prev_kind = block.kind
			continue
		if block.kind == "raw" and block.text:
			emit([block.text.rstrip()])
			prev_kind = block.kind
			continue

	# Collapse more than one blank line, and keep a single trailing newline.
	cleaned: list[str] = []
	for line in out:
		if line == "" and cleaned and cleaned[-1] == "":
			continue
		cleaned.append(line)
	while cleaned and cleaned[-1] == "":
		cleaned.pop()
	return "\n".join(cleaned) + "\n"


def render_tine(
	doc: ParsedDocument,
	*,
	include_title: bool = True,
	heading_offset: int = 0,
) -> str:
	"""Render a Tine/Logseq-compatible outliner page.

	Everything lives under bullets.  Headings become the bullet hierarchy;
	paragraphs, images, tables and code blocks become child bullets of the
	current heading.  The optional ``title::`` property keeps the original
	title even if the page file is renamed.
	"""
	lines: list[str] = []
	if include_title:
		lines.append(f"title:: {doc.title}")

	# Word's "一级标题" is stored at level 2 when the document has a separate
	# title paragraph; other documents may start at level 1.  Normalize by the
	# smallest real heading level so the first real heading is a root bullet.
	positive_levels = [b.level for b in doc.blocks if b.kind == "heading" and b.level > 0]
	base_heading_level = min(positive_levels) if positive_levels else 1
	current_outline = -1
	root_started = False

	def push_bullet(indent: int, text: str) -> None:
		nonlocal root_started
		root_started = True
		parts = text.split("\n")
		lines.append(_indent(indent) + "- " + parts[0])
		for part in parts[1:]:
			lines.append(_indent(indent + 1) + part)

	for block in doc.blocks:
		if block.kind == "heading":
			if block.level == 0:
				# The title is represented by title::, not a duplicate bullet.
				if include_title:
					current_outline = -1
				else:
					current_outline = max(0, -1 + heading_offset)
				continue
			level = max(1, min(6, block.level + heading_offset))
			current_outline = max(0, level - base_heading_level)
			push_bullet(current_outline, block.text)
			continue

		child = max(0, current_outline + 1) if root_started else max(0, current_outline + 1)
		if block.kind == "paragraph":
			push_bullet(child, block.text)
			continue
		if block.kind == "list_item":
			text = block.text
			if block.ordered and block.marker:
				text = f"{block.marker} {text}"
			push_bullet(child + max(0, block.list_level), text)
			continue
		if block.kind == "code":
			lang = block.lang or "text"
			lines.append(_indent(child) + f"- ```{lang}")
			for code_line in block.code.splitlines():
				lines.append(_indent(child + 1) + code_line)
			lines.append(_indent(child + 1) + "```")
			continue
		if block.kind == "table" and block.table:
			table = _table_markdown(block.table)
			if table:
				lines.append(_indent(child) + "- " + table[0])
				for row in table[1:]:
					lines.append(_indent(child + 1) + row)
			continue
		if block.kind == "image" and block.image:
			push_bullet(child, f"![{block.image.alt}]({block.image.path})")
			continue
		if block.kind == "math":
			lines.append(_indent(child) + "- $$")
			for math_line in block.text.splitlines():
				lines.append(_indent(child + 1) + math_line)
			lines.append(_indent(child + 1) + "$$")
			continue
		if block.kind == "slide":
			if block.image:
				push_bullet(child, f"![第 {block.slide_no} 页]({block.image.path})")
			else:
				push_bullet(child, f"**第 {block.slide_no} 页**")
			quote = _quote_lines(block.quote, prefix="> ")
			push_bullet(child, quote[0])
			for line in quote[1:]:
				lines.append(_indent(child + 1) + line)
			continue
		if block.kind == "embed" and block.embed:
			embed = block.embed
			embed_title = (embed.document.title if embed.document is not None else "") or embed.title
			push_bullet(child, f"嵌入文档：{embed_title}")
			if embed.original_path:
				push_bullet(child + 1, f"原始文件：[{embed.original_name or embed.title}]({embed.original_path})")
			if embed.extracted_path:
				push_bullet(child + 1, f"提取文件：[{embed.original_name or embed.title}]({embed.extracted_path})")
			if embed.warning:
				push_bullet(child + 1, f"转换提示：{embed.warning}")
			if embed.document is not None:
				inner = render_tine(embed.document, include_title=False).rstrip()
				for line in inner.splitlines():
					lines.append(_indent(child + 1) + line)
			continue
		if block.kind == "raw" and block.text:
			for line in block.text.splitlines():
				lines.append(_indent(child) + line)

	cleaned: list[str] = []
	for line in lines:
		if line == "" and cleaned and cleaned[-1] == "":
			continue
		cleaned.append(line)
	while cleaned and cleaned[-1] == "":
		cleaned.pop()
	return "\n".join(cleaned) + "\n"
