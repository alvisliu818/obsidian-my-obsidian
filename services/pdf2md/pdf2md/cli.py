"""Command line interface: convert one PDF, or run the local HTTP service."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .converter import convert_file
from .options import Pdf2MdOptions
from .server import serve


def _convert(args: argparse.Namespace) -> int:
	try:
		result = convert_file(
			args.input,
			args.output,
			options=Pdf2MdOptions(
				title=args.title,
				pages=args.pages,
				split=args.split,
				image_mode=args.image_mode,
				layout=not args.no_layout,
				ocr=args.ocr,
				chapter_level=args.chapter_level,
				page_markers=not args.no_page_markers,
				keep_frontmatter=not args.no_frontmatter,
				suspect_shots=not args.no_suspect_shots,
			),
		)
	except Exception as exc:
		print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
		return 1
	print(json.dumps(result.to_dict(), ensure_ascii=False, indent=2))
	return 0


def build_parser() -> argparse.ArgumentParser:
	parser = argparse.ArgumentParser(prog="pdf2md", description="PDF -> Markdown for Obsidian")
	sub = parser.add_subparsers(dest="command", required=True)

	conv = sub.add_parser("convert", help="convert a PDF file")
	conv.add_argument("input", type=Path)
	conv.add_argument("-o", "--output", type=Path, default=None, help="output root (default: <name>-pdf2md)")
	conv.add_argument("--title", default=None, help="override the document title")
	conv.add_argument("--pages", default=None, help="1-based pages, e.g. 1-20,25")
	conv.add_argument(
		"--split",
		choices=["auto", "none", "chapter"],
		default="auto",
		help="auto: split when the outline has chapters; none: one note; chapter: force chapter notes",
	)
	conv.add_argument(
		"--image-mode",
		choices=["extract", "page", "none"],
		default="extract",
		help="extract figures, render full pages, or skip images",
	)
	conv.add_argument("--chapter-level", type=int, default=2, choices=[1, 2, 3, 4])
	conv.add_argument("--no-layout", action="store_true", help="use the legacy fast extraction engine")
	conv.add_argument("--ocr", action="store_true", help="enable OCR when the OCR backend is installed")
	conv.add_argument("--no-page-markers", action="store_true", help="do not emit <!-- pdf-page: N -->")
	conv.add_argument("--no-frontmatter", action="store_true", help="do not emit YAML frontmatter")
	conv.add_argument(
		"--no-suspect-shots",
		action="store_true",
		help="do not keep crops of tables/code/formulas that extracted poorly",
	)
	conv.set_defaults(func=_convert)

	srv = sub.add_parser("serve", help="start the local HTTP service")
	srv.add_argument("--host", default="127.0.0.1")
	srv.add_argument("--port", type=int, default=8766)
	srv.add_argument("--out-dir", type=Path, default=None, help="default output root for uploads")
	srv.add_argument("--max-upload-mb", type=int, default=200)
	srv.set_defaults(func=lambda a: serve(a.host, a.port, a.out_dir, a.max_upload_mb))

	return parser


def main(argv: list[str] | None = None) -> int:
	parser = build_parser()
	args = parser.parse_args(argv)
	return int(args.func(args) or 0)


if __name__ == "__main__":
	raise SystemExit(main())
