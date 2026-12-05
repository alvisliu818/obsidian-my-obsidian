"""Conversion options shared by the library, CLI and HTTP service."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

SplitMode = Literal["auto", "none", "chapter"]
ImageMode = Literal["extract", "page", "none"]

_SPLIT_MODES = {"auto", "none", "chapter"}
_IMAGE_MODES = {"extract", "page", "none"}


@dataclass(frozen=True)
class Pdf2MdOptions:
	"""Options for one PDF conversion.

	``pages`` accepts a 1-based string such as ``"1-5,8,12-14"``.  ``None`` means
	the whole document.

	``split="auto"`` writes chapter notes when the PDF has two or more level-2
	TOC entries; otherwise it writes one note.  Use ``"none"`` or ``"chapter"``
	to force either shape.
	"""

	title: str | None = None
	pages: str | None = None
	split: SplitMode = "auto"
	image_mode: ImageMode = "extract"
	layout: bool = True
	ocr: bool = False
	chapter_level: int = 2
	page_markers: bool = True
	keep_frontmatter: bool = True
	# Keep unreliable text as-is and attach a crop of the original region.
	suspect_shots: bool = True

	def validate(self) -> None:
		if self.split not in _SPLIT_MODES:
			raise ValueError(f"split 必须是 {sorted(_SPLIT_MODES)} 之一")
		if self.image_mode not in _IMAGE_MODES:
			raise ValueError(f"image_mode 必须是 {sorted(_IMAGE_MODES)} 之一")
		if self.chapter_level < 1 or self.chapter_level > 4:
			raise ValueError("chapter_level 必须在 1 到 4 之间")
