"""word2md — reusable Word/PPT to Markdown conversion for Obsidian.

Public API::

    from word2md import convert_file, convert_bytes

    result = convert_file("report.docx", "out")
    print(result.pages[0].document_path)
"""

from .converter import ConversionResult, PageOutput, convert_bytes, convert_file

__all__ = ["ConversionResult", "PageOutput", "convert_bytes", "convert_file"]
__version__ = "0.1.0"
