"""Command line interface: convert one file, or run the local HTTP service."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .converter import convert_file
from .server import serve


def _convert(args: argparse.Namespace) -> int:
	try:
		result = convert_file(
			args.input,
			args.output,
			title=args.title,
			render_slides=not args.no_slides,
		)
	except Exception as exc:
		print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
		return 1
	print(json.dumps(result.to_dict(), ensure_ascii=False, indent=2))
	return 0


def build_parser() -> argparse.ArgumentParser:
	parser = argparse.ArgumentParser(prog="word2md", description="Word/PPT -> Markdown for Obsidian")
	sub = parser.add_subparsers(dest="command", required=True)

	conv = sub.add_parser("convert", help="convert a .docx/.pptx file")
	conv.add_argument("input", type=Path)
	conv.add_argument("-o", "--output", type=Path, default=None, help="output root (default: <name>-word2md)")
	conv.add_argument("--title", default=None, help="override the document title")
	conv.add_argument("--no-slides", action="store_true", help="do not render PPT slides to PNG")
	conv.set_defaults(func=_convert)

	srv = sub.add_parser("serve", help="start the local HTTP service")
	srv.add_argument("--host", default="127.0.0.1")
	srv.add_argument("--port", type=int, default=8765)
	srv.add_argument("--out-dir", type=Path, default=None, help="default output root for uploads")
	srv.add_argument("--max-upload-mb", type=int, default=100)
	srv.set_defaults(func=lambda a: serve(a.host, a.port, a.out_dir, a.max_upload_mb))

	return parser


def main(argv: list[str] | None = None) -> int:
	parser = build_parser()
	args = parser.parse_args(argv)
	return int(args.func(args) or 0)


if __name__ == "__main__":
	raise SystemExit(main())
