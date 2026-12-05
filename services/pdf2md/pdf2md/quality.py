"""Find regions whose Markdown extraction is likely unreliable.

PDF text extraction is lossy: tables get split into loose cells, monospaced
code loses indentation and line breaks, formulas come out as stray glyphs.
The converter never throws that text away.  Instead it keeps the extracted
text verbatim and attaches a cropped image of the original region next to it,
so a reader can check the source without opening the PDF.

Detection works on page geometry (font flags, line starts, character mix)
rather than on the produced Markdown, because the Markdown is what is already
distorted.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass

# PyMuPDF span flag bits.
_FLAG_SUPERSCRIPT = 1
_FLAG_MONOSPACED = 8

_MATH_CHARS = set(
	"=≈≠≤≥∑∏∫√∞∂∇±×÷→←↔⇒∈∉⊂⊃∪∩"
	"αβγδεζηθικλμνξοπρστυφχψω"
	"ΓΔΘΛΞΠΣΦΨΩ"
)
# Glyphs that usually mean a font was substituted during extraction.
_BAD_GLYPHS = {"\ufffd", "∼", "�"}

_KIND_LABELS = {
	"table": "表格",
	"code": "代码块",
	"formula": "公式",
	"glyph": "符号乱码",
}

_KIND_REASONS = {
	"table": "表格被按单元格拆散，Markdown 行列可能错位",
	"code": "等宽字体代码在提取时被压平，缩进与换行可能丢失",
	"formula": "公式以文本符号输出，没有转成 LaTeX",
	"glyph": "存在疑似字体替换或乱码字符",
}

_MAX_PER_PAGE = 3


@dataclass(frozen=True)
class SuspectRegion:
	"""One page region whose extracted text deserves a screenshot."""

	page_no: int  # 0-based
	rect: tuple[float, float, float, float]  # PDF points: x0, y0, x1, y1
	kind: str
	anchor: str  # plain text used to place the crop after its paragraph
	image: str = ""  # root-relative asset path, filled in after rendering

	@property
	def label(self) -> str:
		return _KIND_LABELS.get(self.kind, "可疑区域")

	@property
	def reason(self) -> str:
		return _KIND_REASONS.get(self.kind, "该区域提取质量可能不可靠")

	def to_dict(self) -> dict:
		return {
			"page": self.page_no + 1,
			"kind": self.kind,
			"reason": self.reason,
			"rect": [round(v, 1) for v in self.rect],
			"image": self.image or None,
		}


@dataclass(frozen=True)
class _Line:
	text: str
	x0: float
	y0: float
	x1: float
	y1: float
	spans: int
	mono: int
	super_chars: int
	supers: int  # number of runs flagged superscript (formula exponent hint)

	@property
	def chars(self) -> int:
		return len(self.text.strip())


def _cluster_starts(values: list[float], tolerance: float = 9.0) -> list[float]:
	"""Group near-equal left edges into column anchors."""
	centers: list[float] = []
	for value in sorted(values):
		if centers and value - centers[-1] <= tolerance:
			continue
		centers.append(value)
	return centers


def _columns_used(starts: list[float], anchors: list[float], tolerance: float = 9.0) -> Counter:
	return Counter(min(anchors, key=lambda a: abs(a - start)) for start in starts)


def _lines_of(block: dict) -> list[_Line]:
	lines: list[_Line] = []
	for line in block.get("lines", []) or []:
		spans = line.get("spans", []) or []
		text = "".join(str(span.get("text") or "") for span in spans)
		if not text.strip():
			continue
		mono = super_chars = supers = 0
		visible_spans = 0
		for span in spans:
			raw = str(span.get("text") or "")
			flags = int(span.get("flags") or 0)
			if raw.strip():
				visible_spans += 1
			if flags & _FLAG_MONOSPACED:
				mono += len(raw.strip())
			if flags & _FLAG_SUPERSCRIPT:
				supers += 1
				super_chars += len(raw.strip())
		bbox = line.get("bbox") or (0, 0, 0, 0)
		lines.append(
			_Line(
				text=text,
				x0=float(bbox[0]),
				y0=float(bbox[1]),
				x1=float(bbox[2]),
				y1=float(bbox[3]),
				spans=visible_spans,
				mono=mono,
				super_chars=super_chars,
				supers=supers,
			)
		)
	return lines


def _is_table(lines: list[_Line]) -> bool:
	if len(lines) < 3:
		return False
	anchors = _cluster_starts([line.x0 for line in lines])
	if len(anchors) < 3:
		return False
	used = _columns_used([line.x0 for line in lines], anchors)
	if sum(1 for count in used.values() if count >= 2) < 3:
		return False
	# Real tables repeat a few column anchors; prose blocks do not.
	spans = sum(line.spans for line in lines)
	multi = sum(1 for line in lines if line.spans >= 2)
	if spans >= len(lines) * 1.8 and multi >= max(3, len(lines) // 3):
		return True
	# Cells drawn one by one: every cell is its own single-span line, so the
	# row count is a multiple of the column count.
	return multi == 0 and len(lines) >= 2.5 * len(anchors) and len(lines) >= 6


def _is_code(lines: list[_Line]) -> bool:
	chars = sum(line.chars for line in lines)
	mono = sum(line.mono for line in lines)
	if chars < 20 or len(lines) < 2:
		return False
	return mono / max(1, chars) >= 0.5


def _is_formula(lines: list[_Line]) -> bool:
	text = "".join(line.text for line in lines)
	chars = sum(line.chars for line in lines)
	if chars < 6:
		return False
	math = sum(1 for char in text if char in _MATH_CHARS)
	if math >= 5:
		return True
	super_chars = sum(line.super_chars for line in lines)
	return super_chars >= 6 and super_chars / max(1, chars) >= 0.15


def _is_glyph_noise(lines: list[_Line]) -> bool:
	text = "".join(line.text for line in lines)
	bad = sum(1 for char in text if char in _BAD_GLYPHS)
	return bad >= 3


def _anchor_text(lines: list[_Line], markdown_text: str) -> str:
	"""Pick a readable run of the block to look up in the Markdown page."""
	pool = [line.text.strip() for line in lines if len(line.text.strip()) >= 4]
	if not pool:
		pool = [line.text.strip() for line in lines if line.text.strip()]
	for candidate in pool[:6]:
		# Prefer a fragment that actually survived extraction.
		key = re.sub(r"\s+", "", candidate)
		if key and key[:8] in re.sub(r"\s+", "", markdown_text):
			return candidate
	return pool[0] if pool else ""


def _shared_anchors(left: list[_Line], right: list[_Line]) -> int:
	left_anchors = _cluster_starts([line.x0 for line in left])
	right_anchors = _cluster_starts([line.x0 for line in right])
	return sum(1 for anchor in left_anchors if any(abs(anchor - other) <= 9.0 for other in right_anchors))


def _table_runs(entries: list[tuple[int, list[_Line]]]) -> list[tuple[list[int], list[_Line]]]:
	"""Group row-per-block tables.

	Many generators emit one text block per table row, which hides the column
	structure from any single-block check; consecutive blocks whose line starts
	line up are the table.
	"""
	runs: list[tuple[list[int], list[_Line]]] = []
	current: list[tuple[int, list[_Line]]] = []

	def flush() -> None:
		if len(current) >= 3:
			lines = [line for _, row in current for line in row]
			if _is_table(lines):
				runs.append(([index for index, _ in current], lines))
		current.clear()

	for entry in entries:
		if not current:
			current.append(entry)
			continue
		previous = current[-1][1]
		lines = entry[1]
		gap = min(line.y0 for line in lines) - max(line.y1 for line in previous)
		if gap <= 20 and _shared_anchors(previous, lines) >= 3:
			current.append(entry)
			continue
		flush()
		current.append(entry)
	flush()
	return runs


def _block_rect(lines: list[_Line], page_rect: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
	pad = 3.0
	x0 = min(line.x0 for line in lines) - pad
	y0 = min(line.y0 for line in lines) - pad
	x1 = max(line.x1 for line in lines) + pad
	y1 = max(line.y1 for line in lines) + pad
	return (
		max(page_rect[0], x0),
		max(page_rect[1], y0),
		min(page_rect[2], x1),
		min(page_rect[3], y1),
	)


def _merge_adjacent(regions: list[SuspectRegion]) -> list[SuspectRegion]:
	"""Join neighbouring blocks of the same kind into one crop.

	A LaTeX listing usually arrives as several consecutive blocks; one crop of
	the whole listing reads better than three striped pictures.
	"""
	out: list[SuspectRegion] = []
	for region in regions:
		if out:
			last = out[-1]
			gap = region.rect[1] - last.rect[3]
			width = min(last.rect[2] - last.rect[0], region.rect[2] - region.rect[0])
			overlap = min(last.rect[2], region.rect[2]) - max(last.rect[0], region.rect[0])
			if last.kind == region.kind and gap <= 14 and overlap > 0.3 * max(1.0, width):
				out[-1] = SuspectRegion(
					page_no=last.page_no,
					rect=(
						min(last.rect[0], region.rect[0]),
						last.rect[1],
						max(last.rect[2], region.rect[2]),
						max(last.rect[3], region.rect[3]),
					),
					kind=last.kind,
					anchor=last.anchor,
				)
				continue
		out.append(region)
	return out


def detect_regions(page, markdown_text: str, *, max_regions: int = _MAX_PER_PAGE) -> list[SuspectRegion]:
	"""Return at most ``max_regions`` suspect regions on one page."""
	try:
		blocks = page.get_text("dict").get("blocks", []) or []
		page_rect = tuple(float(v) for v in page.rect)
	except Exception:
		return []

	candidates: list[tuple[int, SuspectRegion]] = []
	text_entries: list[tuple[int, list[_Line]]] = []
	for index, block in enumerate(blocks):
		if block.get("type") != 0:
			continue
		lines = _lines_of(block)
		if lines:
			text_entries.append((index, lines))

	covered: set[int] = set()
	for run_indices, run_lines in _table_runs(text_entries):
		covered.update(run_indices)
		anchor = _anchor_text(run_lines, markdown_text)
		rect = _block_rect(run_lines, page_rect)
		if not anchor or rect[2] - rect[0] < 24 or rect[3] - rect[1] < 8:
			continue
		candidates.append(
			(
				3 * len(run_lines),
				SuspectRegion(page_no=-1, rect=rect, kind="table", anchor=anchor),
			)
		)

	for index, lines in text_entries:
		if index in covered:
			continue
		kind = ""
		score = 0
		if _is_table(lines):
			kind, score = "table", 3 * len(lines)
		elif _is_code(lines):
			kind, score = "code", 2 * sum(line.chars for line in lines)
		elif _is_formula(lines):
			kind, score = "formula", sum(line.chars for line in lines)
		elif _is_glyph_noise(lines):
			kind, score = "glyph", sum(line.chars for line in lines)

		if not kind:
			continue
		anchor = _anchor_text(lines, markdown_text)
		if not anchor:
			continue
		rect = _block_rect(lines, page_rect)
		if rect[2] - rect[0] < 24 or rect[3] - rect[1] < 8:
			continue
		candidates.append(
			(
				score,
				SuspectRegion(
					page_no=-1,  # filled by the caller
					rect=rect,
					kind=kind,
					anchor=anchor,
				),
			)
		)

	if not candidates:
		return []
	candidates.sort(key=lambda item: item[0], reverse=True)
	selected = candidates[:max_regions]
	# Keep document order so crops follow the reading order of the page.
	selected.sort(key=lambda item: (item[1].rect[1], item[1].rect[0]))
	merged = _merge_adjacent([region for _, region in selected])
	return merged[:max_regions]


def with_page_no(region: SuspectRegion, page_no: int) -> SuspectRegion:
	return SuspectRegion(page_no=page_no, rect=region.rect, kind=region.kind, anchor=region.anchor, image=region.image)
