"""Reusable PDF -> Markdown conversion for Obsidian.

The package has two layers:

* :func:`convert_file` / :func:`convert_bytes` are the pure library API.
* :mod:`pdf2md.server` exposes the same API over a small local HTTP service.

The converter keeps the PDF source untouched and writes a Markdown note (or
chapter notes), extracted images and a machine-readable manifest into ``out_dir``.
"""

from __future__ import annotations

from .converter import ConversionResult, convert_bytes, convert_file
from .options import Pdf2MdOptions

__version__ = "0.1.0"
__all__ = [
	"ConversionResult",
	"Pdf2MdOptions",
	"convert_bytes",
	"convert_file",
	"__version__",
]
