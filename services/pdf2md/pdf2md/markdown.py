"""Markdown repair for PyMuPDF4LLM output.

PDF extraction is heuristic.  This module does only the repairs that are safe
and useful for Obsidian notes:

* use the PDF outline to correct heading levels and drop ``Chapter 1`` labels;
* remove running headers/footers that survived extraction;
* turn highlighted code runs (``<mark>``) into fenced code blocks;
* remove the blockquote wrapper PyMuPDF4LLM adds around code listings;
* reflow CJK line breaks and strip spaces between CJK characters.
"""

from __future__ import annotations

import math
import re
from collections import Counter

_HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*$")
_MARK = re.compile(r"<mark>(.*?)</mark>", re.S | re.I)
_IMAGE = re.compile(r"(!\[[^\]]*\]\()([^)]+)(\))")
_BLOCK_START = re.compile(
	r"^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>\s|!\[|```|~~~|<|<!--)"
)
_CJK = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")
_FENCE = re.compile(r"^\s*(```|~~~)")


def _is_fence(line: str) -> bool:
	return bool(_FENCE.match(line))


def strip_inline(value: str) -> str:
	value = re.sub(r"<[^>]+>", "", value or "")
	value = value.replace("**", "").replace("__", "").replace("`", "")
	value = re.sub(r"\\([\\`*_{}\[\]()#+\-.!])", r"\1", value)
	return re.sub(r"\s+", " ", value).strip()


def _title_key(value: str) -> str:
	value = strip_inline(value)
	value = re.sub(r"^(?:Part|Chapter)\s+[IVXLC\d]+(?:\s*[：:.-]\s*|\s+)?", "", value, flags=re.I)
	value = re.sub(r"^[IVXLC]+\s+", "", value, flags=re.I)
	value = re.sub(r"^\s*\d+(?:\.\d+)*[.)]?\s*", "", value)
	value = value.replace("：", ":").replace("（", "(").replace("）", ")")
	value = re.sub(r"\s+", "", value)
	return value.casefold()


def promote_toc_headings(text: str, entries: list[tuple[int, str]]) -> str:
	"""Promote plain lines that match a TOC heading into Markdown headings.

	PyMuPDF4LLM does not always recognize a heading when the PDF uses a
	customized LaTeX class.  The embedded outline is a stronger signal.
	"""
	if not entries:
		return text
	lines = text.splitlines()
	for level, title in entries:
		target = _title_key(title)
		if not target:
			continue
		in_fence = False
		for index, line in enumerate(lines):
			if _is_fence(line):
				in_fence = not in_fence
				continue
			if in_fence or _HEADING.match(line):
				continue
			if _title_key(line) == target:
				lines[index] = "#" * max(1, min(6, level)) + " " + strip_inline(line)
				break
	return "\n".join(lines)


def normalize_headings(text: str, level_map: dict[str, int] | None = None) -> str:
	"""Correct heading levels using the PDF outline."""
	levels = level_map or {}
	lines: list[str] = []
	in_fence = False
	for line in text.splitlines():
		if _is_fence(line):
			in_fence = not in_fence
			lines.append(line)
			continue
		if in_fence:
			lines.append(line)
			continue
		match = _HEADING.match(line)
		if not match:
			lines.append(line)
			continue
		title = strip_inline(match.group(2))
		if not title:
			continue
		# "Chapter 1" is a layout label, not a useful note heading.
		if re.fullmatch(r"(?:Chapter|Part)\s+[IVXLC\d]+", title, flags=re.I):
			continue
		level = levels.get(_title_key(title))
		out_level = level if level else len(match.group(1))
		lines.append("#" * max(1, min(6, out_level)) + " " + title)
	return "\n".join(lines)


def remove_repeated_lines(page_texts: list[str]) -> list[str]:
	"""Drop short running headers/footers repeated on many pages.

	Only plain lines qualify.  Headings, list items, tables, images and code
	fences are never removed.
	"""
	if len(page_texts) < 3:
		return page_texts
	counts: Counter[str] = Counter()
	for text in page_texts:
		for line in text.splitlines():
			value = line.strip()
			if value and len(value) <= 100 and not _BLOCK_START.match(value):
				counts[value] += 1
	threshold = max(3, math.ceil(len(page_texts) * 0.4))
	repeated = {line for line, count in counts.items() if count >= threshold}
	out: list[str] = []
	for text in page_texts:
		kept: list[str] = []
		for line in text.splitlines():
			value = line.strip()
			if value in repeated or re.fullmatch(r"\d{1,4}", value):
				continue
			kept.append(line)
		out.append("\n".join(kept))
	return out


def _dequote_fenced_code(text: str) -> str:
	lines = text.splitlines()
	out: list[str] = []
	in_fence = False
	for line in lines:
		if re.match(r"^\s*>\s*```", line):
			in_fence = not in_fence
			out.append(re.sub(r"^\s*>\s?", "", line))
		elif in_fence and re.match(r"^\s*>\s?", line):
			out.append(re.sub(r"^\s*>\s?", "", line, count=1))
		else:
			out.append(line)
	return "\n".join(out)


def _mark_runs_to_code(text: str) -> str:
	"""Convert highlighted code runs to fenced ``text`` code blocks."""
	lines = text.splitlines()
	out: list[str] = []
	i = 0
	while i < len(lines):
		line = lines[i]
		if "<mark>" not in line.lower():
			out.append(line)
			i += 1
			continue

		block: list[str] = []
		while i < len(lines):
			current = lines[i]
			has_mark = "<mark>" in current.lower()
			if not has_mark and not (block and not current.strip()):
				break
			raw = re.sub(r"^\s*>\s?", "", current).strip()
			parts = [part.strip() for part in _MARK.findall(raw)]
			if parts:
				code = " ".join(parts)
				code = code.replace("**", "").replace("`", "")
				code = re.sub(r"\s+", " ", code).strip()
				if code:
					block.append(code)
			elif raw and block:
				block.append(raw)
			i += 1

		if block:
			out.extend(["```text", *block, "```"])
		else:
			i += 1
	return "\n".join(out)


def _is_cjk_char(char: str) -> bool:
	return bool(char and _CJK.match(char))


def _anchor_key(value: str) -> str:
	"""Squash Markdown syntax and whitespace so a PDF line can find its note line."""
	value = re.sub(r"<[^>]+>", "", value or "")
	value = value.replace("**", "").replace("__", "").replace("`", "").replace("*", "")
	value = value.replace("|", "").replace("\\", "")
	return re.sub(r"\s+", "", value).casefold()


def _fence_flags(lines: list[str]) -> list[bool]:
	"""True for every line that is inside a fenced block (fence lines included)."""
	flags: list[bool] = []
	in_fence = False
	for line in lines:
		if _is_fence(line):
			flags.append(True)
			in_fence = not in_fence
			continue
		flags.append(in_fence)
	return flags


def _locate(lines: list[str], flags: list[bool], key: str, start: int) -> int:
	if not key or len(key) < 4:
		return -1
	for index in range(start, len(lines)):
		if flags[index]:
			continue
		line_key = _anchor_key(lines[index])
		if len(line_key) >= 4 and (key in line_key or line_key in key):
			return index
	return -1


def _paragraph_end(lines: list[str], index: int) -> int:
	end = max(0, index)
	while end + 1 < len(lines) and lines[end + 1].strip() and not _is_fence(lines[end + 1]):
		end += 1
	return end


def insert_after_anchor(text: str, anchor: str, block: str) -> str:
	"""Insert ``block`` after the paragraph whose line matches ``anchor``.

	Anything inside a fenced code block is never split: the insertion lands
	after the closing fence.  When the anchor is not present, the block is
	appended at the end, so the screenshot is never dropped.
	"""
	return insert_after_anchors(text, [(anchor, block)])


def insert_after_anchors(text: str, items: list[tuple[str, str]]) -> str:
	"""Insert several blocks after their anchor paragraphs, in the given order.

	Blocks that resolve to the same paragraph stay in their original order,
	which matters when one page yields several suspect regions.
	"""
	if not items:
		return text
	lines = text.splitlines()
	flags = _fence_flags(lines)
	groups: dict[int, list[str]] = {}
	tail: list[str] = []
	last_end = 0
	for anchor, block in items:
		block = block.strip()
		if not block:
			continue
		match = _locate(lines, flags, _anchor_key(anchor), last_end)
		if match < 0:
			tail.append(block)
			continue
		end = _paragraph_end(lines, match)
		end = max(end, last_end)
		last_end = end
		groups.setdefault(end, []).append(block)

	out: list[str] = []
	skip_blank = False
	for index, line in enumerate(lines):
		if skip_blank and not line.strip():
			continue
		skip_blank = False
		out.append(line)
		extra = groups.get(index)
		if not extra:
			continue
		if out and out[-1].strip():
			out.append("")
		for block_index, block in enumerate(extra):
			if block_index:
				out.append("")
			out.extend(block.splitlines())
		# The paragraph's own blank lines would double the separator.
		skip_blank = True
	if tail:
		if out and out[-1].strip():
			out.append("")
		for block_index, block in enumerate(tail):
			if block_index:
				out.append("")
			out.extend(block.splitlines())
	return "\n".join(out).strip()


def _join_cjk_lines(text: str) -> str:
	lines = text.splitlines()
	out: list[str] = []
	in_fence = False
	for line in lines:
		if _is_fence(line):
			in_fence = not in_fence
			out.append(line)
			continue
		if in_fence:
			out.append(line)
			continue
		if (
			out
			and line.strip()
			and out[-1].strip()
			and not _BLOCK_START.match(out[-1].strip())
			and not _BLOCK_START.match(line.strip())
			and _is_cjk_char(out[-1].rstrip()[-1])
			and _is_cjk_char(line.lstrip()[0])
		):
			out[-1] = out[-1].rstrip() + line.lstrip()
		else:
			out.append(line)
	return "\n".join(out)


def _clean_cjk_spaces(text: str) -> str:
	lines: list[str] = []
	in_fence = False
	for line in text.splitlines():
		if _is_fence(line):
			in_fence = not in_fence
			lines.append(line)
			continue
		lines.append(line if in_fence else re.sub(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", "", line))
	return "\n".join(lines)


def rewrite_images(text: str, image_map: dict[str, str], prefix: str) -> str:
	"""Rewrite PyMuPDF4LLM image paths to output-root-relative links.

	``prefix`` is what a note needs before ``assets/...`` (``""`` for a note at
	the output root, ``"../"`` for a note under ``chapters/``).
	"""

	def replace(match: re.Match[str]) -> str:
		alt, raw, close = match.group(1), match.group(2), match.group(3)
		name = raw.rsplit("/", 1)[-1].split("?", 1)[0]
		target = image_map.get(name)
		if target is None:
			return match.group(0)
		return f"{alt}{prefix}{target}{close}"

	return _IMAGE.sub(replace, text)


def strip_images(text: str) -> str:
	return _IMAGE.sub("", text)


def clean_page_markdown(
	text: str,
	*,
	level_map: dict[str, int] | None = None,
	image_map: dict[str, str] | None = None,
	image_prefix: str = "",
	remove_images: bool = False,
	exclude_titles: set[str] | None = None,
) -> str:
	text = text.replace("\r\n", "\n").replace("\r", "\n")
	text = _dequote_fenced_code(text)
	text = _mark_runs_to_code(text)
	if exclude_titles:
		lines: list[str] = []
		in_fence = False
		for line in text.splitlines():
			if _is_fence(line):
				in_fence = not in_fence
				lines.append(line)
				continue
			match = _HEADING.match(line)
			if not in_fence and match and _title_key(match.group(2)) in exclude_titles:
				continue
			lines.append(line)
		text = "\n".join(lines)
	text = normalize_headings(text, level_map)
	text = _join_cjk_lines(text)
	text = _clean_cjk_spaces(text)
	if remove_images:
		text = strip_images(text)
	elif image_map:
		text = rewrite_images(text, image_map, image_prefix)
	text = re.sub(r"\n{4,}", "\n\n\n", text)
	return text.strip()
