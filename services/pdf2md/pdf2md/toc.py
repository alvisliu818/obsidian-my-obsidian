"""PDF outline, heading and page-range helpers."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class TocEntry:
	level: int
	title: str
	page: int  # 1-based page number


@dataclass(frozen=True)
class ChapterRange:
	title: str
	start_page: int  # 0-based, inclusive
	end_page: int  # 0-based, inclusive
	level: int = 0


_HEADING_NOISE = re.compile(
	r"^(?:Part|Chapter)\s+[IVXLC\d]+(?:\s*[：:.-]\s*|\s+)?",
	re.IGNORECASE,
)
_NUMBER_PREFIX = re.compile(r"^\s*\d+(?:\.\d+)*[.)]?\s*")
_SPACE = re.compile(r"\s+")


def normalize_title(value: str) -> str:
	"""Normalize a heading/TOC title for matching.

	The PDF outline often says ``I 基础`` while the page says ``Part I 基础``;
	both become ``i基础``.  Numbering is stripped so ``1.1 Foo`` and ``Foo``
	match when a PDF uses different numbering styles.
	"""
	value = re.sub(r"<[^>]+>", "", value or "")
	value = value.replace("**", "").replace("__", "").replace("`", "")
	value = _HEADING_NOISE.sub("", value)
	value = re.sub(r"^[IVXLC]+\s+", "", value, flags=re.I)
	value = _NUMBER_PREFIX.sub("", value)
	value = value.replace("：", ":").replace("（", "(").replace("）", ")")
	value = _SPACE.sub("", value)
	return value.casefold()


def read_toc(document) -> list[TocEntry]:
	entries: list[TocEntry] = []
	for row in document.get_toc(simple=True) or []:
		if len(row) < 3:
			continue
		level, title, page = row[0], str(row[1]).strip(), int(row[2] or 0)
		if title and page > 0:
			entries.append(TocEntry(level=max(1, min(6, level)), title=title, page=page))
	return entries


def toc_level_map(entries: Iterable[TocEntry]) -> dict[str, int]:
	"""Map normalized title -> outline level (shallowest wins)."""
	out: dict[str, int] = {}
	for entry in entries:
		key = normalize_title(entry.title)
		if not key:
			continue
		old = out.get(key)
		if old is None or entry.level < old:
			out[key] = entry.level
	return out


def parse_page_selection(value: str | None, page_count: int) -> list[int]:
	"""Parse ``"1-5,8,12-"`` into sorted 0-based page numbers.

	Out-of-range pages are rejected instead of silently clamped; a caller that
	passes a page range should know it is wrong.
	"""
	if page_count <= 0:
		return []
	if value is None or not str(value).strip():
		return list(range(page_count))

	result: set[int] = set()
	for token in str(value).split(","):
		token = token.strip()
		if not token:
			continue
		m = re.fullmatch(r"(\d+)\s*(?:-\s*(\d*))?", token)
		if not m:
			raise ValueError(f"页码范围无效：{token}")
		start = int(m.group(1))
		end = int(m.group(2)) if m.group(2) else (page_count if "-" in token else start)
		if start < 1 or end < start or end > page_count:
			raise ValueError(f"页码超出范围：{token}（PDF 共 {page_count} 页）")
		result.update(range(start - 1, end))
	return sorted(result)


def split_chapters(
	entries: Iterable[TocEntry],
	pages: list[int],
	*,
	level: int = 2,
) -> list[ChapterRange]:
	"""Split selected pages at TOC entries of ``level``.

	If the outline has no entry at that level, level 1 is used.  Pages before
	the first boundary become a ``前置内容`` chapter.  A level-2 entry on the same
	page as its level-1 parent is preferred so a Part cover page does not become
	the chapter title.
	"""
	if not pages:
		return []
	selected = set(pages)
	entries = [e for e in entries if e.page > 0]
	if not entries:
		return [ChapterRange("全文", pages[0], pages[-1], 0)]

	candidates = [e for e in entries if e.level == level and (e.page - 1) in selected]
	if not candidates:
		candidates = [e for e in entries if e.level == 1 and (e.page - 1) in selected]
	if not candidates:
		return [ChapterRange("全文", pages[0], pages[-1], 0)]

	# Deduplicate same start page; the shallowest/first outline entry names it.
	by_page: dict[int, TocEntry] = {}
	for entry in sorted(candidates, key=lambda e: (e.page, e.level)):
		by_page.setdefault(entry.page - 1, entry)

	starts = sorted(by_page)
	chapters: list[ChapterRange] = []
	first_start = starts[0]
	if pages[0] < first_start:
		chapters.append(ChapterRange("前置内容", pages[0], first_start - 1, 0))

	for index, start in enumerate(starts):
		end = starts[index + 1] - 1 if index + 1 < len(starts) else pages[-1]
		chosen = [p for p in pages if start <= p <= end]
		if not chosen:
			continue
		title = by_page[start].title.strip() or f"第 {start + 1} 页"
		chapters.append(ChapterRange(title, chosen[0], chosen[-1], by_page[start].level))
	return chapters or [ChapterRange("全文", pages[0], pages[-1], 0)]
