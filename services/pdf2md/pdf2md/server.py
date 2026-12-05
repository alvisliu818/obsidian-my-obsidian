"""Local HTTP service for Obsidian plugins.

Endpoints::

    GET  /health
    GET  /
    POST /convert   JSON: {"path": "...", "outDir": "...", "title": "..."}
    POST /convert   multipart/form-data: file, outDir, title, pages, ...
    POST /convert   application/octet-stream + X-Filename / X-Out-Dir

The service binds to 127.0.0.1 by default.  It is intentionally small; the
conversion API in :mod:`pdf2md.converter` is reusable without the server.
"""

from __future__ import annotations

import json
import os
import platform
import tempfile
from email import policy
from email.parser import BytesParser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from . import __version__
from .assets import safe_stem
from .converter import convert_bytes, convert_file
from .options import Pdf2MdOptions


class ApiError(Exception):
	def __init__(self, status: int, message: str):
		super().__init__(message)
		self.status = status
		self.message = message


def _bool(value, default: bool = False) -> bool:
	if value is None:
		return default
	if isinstance(value, bool):
		return value
	return str(value).strip().lower() not in ("0", "false", "no", "off", "")


def _str(value) -> str | None:
	if value is None:
		return None
	value = str(value).strip()
	return value or None


def _pymupdf_available() -> bool:
	try:
		import pymupdf  # noqa: F401

		return True
	except Exception:
		return False


def _pymupdf4llm_available() -> bool:
	try:
		import pymupdf4llm  # noqa: F401

		return True
	except Exception:
		return False


class Pdf2MdServer(ThreadingHTTPServer):
	daemon_threads = True
	allow_reuse_address = True

	def __init__(self, address, handler, *, out_dir: Path | None, max_upload_mb: int = 200):
		super().__init__(address, handler)
		self.out_dir = out_dir
		self.max_upload_bytes = max(1, max_upload_mb) * 1024 * 1024


class Handler(BaseHTTPRequestHandler):
	server_version = f"pdf2md/{__version__}"
	protocol_version = "HTTP/1.1"

	def log_message(self, fmt: str, *args):
		print(f"[pdf2md] {self.address_string()} {fmt % args}", flush=True)

	def _cors(self) -> None:
		self.send_header("Access-Control-Allow-Origin", "*")
		self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		self.send_header(
			"Access-Control-Allow-Headers",
			"Content-Type, X-Filename, X-Out-Dir, X-Title, X-Pages, X-Split, X-Image-Mode, X-Layout, X-Ocr, X-Suspect-Shots",
		)

	def _send_json(self, status: int, payload: dict) -> None:
		body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
		self.send_response(status)
		self.send_header("Content-Type", "application/json; charset=utf-8")
		self.send_header("Content-Length", str(len(body)))
		self._cors()
		self.end_headers()
		self.wfile.write(body)

	def _read_body(self) -> bytes:
		try:
			length = int(self.headers.get("Content-Length", "0"))
		except ValueError as exc:
			raise ApiError(HTTPStatus.BAD_REQUEST, "Content-Length 无效") from exc
		if length <= 0:
			raise ApiError(HTTPStatus.BAD_REQUEST, "请求体为空")
		if length > self.server.max_upload_bytes:
			raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "请求体超过大小限制")
		return self.rfile.read(length)

	def _default_out(self, source_name: str) -> Path:
		base = self.server.out_dir or Path(tempfile.gettempdir()) / "pdf2md-out"
		return base / safe_stem(Path(source_name).stem, "document")

	def _resolve_out(self, raw: str | None, source_name: str) -> Path:
		if raw:
			out = Path(os.path.expanduser(raw))
			if not out.is_absolute():
				out = (self.server.out_dir or Path.cwd()) / out
			return out.resolve()
		return self._default_out(source_name).resolve()

	def _multipart(self, body: bytes, content_type: str) -> tuple[dict, list[tuple[str, bytes]]]:
		raw = (
			b"Content-Type: "
			+ content_type.encode("latin-1", "replace")
			+ b"\r\nMIME-Version: 1.0\r\n\r\n"
			+ body
		)
		msg = BytesParser(policy=policy.default).parsebytes(raw)
		if not msg.is_multipart():
			raise ApiError(HTTPStatus.BAD_REQUEST, "multipart 请求格式无效")
		fields: dict[str, str] = {}
		files: list[tuple[str, bytes]] = []
		for part in msg.iter_parts():
			name = part.get_param("name", header="content-disposition") or ""
			filename = part.get_filename()
			payload = part.get_payload(decode=True) or b""
			if filename is not None:
				files.append((filename, payload))
			elif name:
				fields[name] = payload.decode("utf-8", "replace").strip()
		return fields, files

	def do_OPTIONS(self):
		self.send_response(HTTPStatus.NO_CONTENT)
		self._cors()
		self.send_header("Content-Length", "0")
		self.end_headers()

	def do_GET(self):
		path = urlparse(self.path).path
		if path == "/health":
			self._send_json(
				HTTPStatus.OK,
				{
					"ok": True,
					"service": "pdf2md",
					"version": __version__,
					"platform": platform.system(),
					"pymupdf": _pymupdf_available(),
					"pymupdf4llm": _pymupdf4llm_available(),
					"defaultOutDir": str(self.server.out_dir) if self.server.out_dir else None,
				},
			)
			return
		if path == "/":
			self._send_json(
				HTTPStatus.OK,
				{"ok": True, "service": "pdf2md", "endpoints": ["/health", "/convert"]},
			)
			return
		self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})

	def do_POST(self):
		path = urlparse(self.path).path
		if path != "/convert":
			self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "not found"})
			return
		try:
			self._handle_convert()
		except ApiError as exc:
			self._send_json(exc.status, {"ok": False, "error": exc.message})
		except Exception as exc:
			self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

	def _options(
		self,
		*,
		title: str | None,
		pages: str | None,
		split: str | None,
		image_mode: str | None,
		ocr: bool,
		layout: bool = True,
		suspect_shots: bool = True,
	) -> Pdf2MdOptions:
		options = Pdf2MdOptions(
			title=title,
			pages=pages,
			split=(split or "auto"),  # type: ignore[arg-type]
			image_mode=(image_mode or "extract"),  # type: ignore[arg-type]
			ocr=ocr,
			layout=layout,
			suspect_shots=suspect_shots,
		)
		options.validate()
		return options

	def _handle_convert(self) -> None:
		body = self._read_body()
		ctype = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
		if ctype == "application/json":
			try:
				data = json.loads(body.decode("utf-8"))
			except json.JSONDecodeError as exc:
				raise ApiError(HTTPStatus.BAD_REQUEST, f"JSON 无效：{exc}") from exc
			if not isinstance(data, dict):
				raise ApiError(HTTPStatus.BAD_REQUEST, "JSON 必须是对象")
			raw_path = data.get("path") or data.get("file")
			if not raw_path:
				raise ApiError(HTTPStatus.BAD_REQUEST, "缺少 path")
			source = Path(os.path.expanduser(str(raw_path)))
			if not source.is_absolute():
				source = source.resolve()
			if not source.is_file():
				raise ApiError(HTTPStatus.BAD_REQUEST, f"文件不存在：{source}")
			out = self._resolve_out(data.get("outDir") or data.get("out_dir"), source.name)
			options = self._options(
				title=_str(data.get("title")),
				pages=_str(data.get("pages")),
				split=_str(data.get("split")),
				image_mode=_str(data.get("imageMode") or data.get("image_mode")),
				ocr=_bool(data.get("ocr"), False),
				layout=_bool(data.get("layout"), True),
				suspect_shots=_bool(
					data["suspectShots"] if "suspectShots" in data else data.get("suspect_shots"),
					True,
				),
			)
			result = convert_file(source, out, options=options)
			self._send_json(HTTPStatus.OK, result.to_dict())
			return

		if ctype == "multipart/form-data":
			fields, files = self._multipart(body, self.headers.get("Content-Type", ""))
			if not files:
				raise ApiError(HTTPStatus.BAD_REQUEST, "缺少上传文件")
			filename, payload = files[0]
			filename = Path(filename).name
			if not filename:
				raise ApiError(HTTPStatus.BAD_REQUEST, "文件名无效")
			out = self._resolve_out(fields.get("outDir") or fields.get("out_dir"), filename)
			options = self._options(
				title=fields.get("title") or None,
				pages=fields.get("pages") or None,
				split=fields.get("split") or None,
				image_mode=fields.get("imageMode") or fields.get("image_mode") or None,
				ocr=_bool(fields.get("ocr"), False),
				layout=_bool(fields.get("layout"), True),
				suspect_shots=_bool(
					fields.get("suspectShots") if "suspectShots" in fields else fields.get("suspect_shots"),
					True,
				),
			)
			result = convert_bytes(payload, filename, out, options=options)
			self._send_json(HTTPStatus.OK, result.to_dict())
			return

		if ctype in ("application/octet-stream", "application/pdf", "application/zip", "binary/octet-stream"):
			filename = Path(self.headers.get("X-Filename", "upload.pdf")).name
			out = self._resolve_out(self.headers.get("X-Out-Dir"), filename)
			options = self._options(
				title=self.headers.get("X-Title") or None,
				pages=self.headers.get("X-Pages") or None,
				split=self.headers.get("X-Split") or None,
				image_mode=self.headers.get("X-Image-Mode") or None,
				ocr=_bool(self.headers.get("X-Ocr"), False),
				layout=_bool(self.headers.get("X-Layout"), True),
				suspect_shots=_bool(self.headers.get("X-Suspect-Shots"), True),
			)
			result = convert_bytes(body, filename, out, options=options)
			self._send_json(HTTPStatus.OK, result.to_dict())
			return

		raise ApiError(
			HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
			"请使用 application/json、multipart/form-data 或 application/octet-stream",
		)


def serve(
	host: str = "127.0.0.1",
	port: int = 8766,
	out_dir: Path | None = None,
	max_upload_mb: int = 200,
) -> int:
	server = Pdf2MdServer(
		(host, port),
		Handler,
		out_dir=Path(out_dir).resolve() if out_dir else None,
		max_upload_mb=max_upload_mb,
	)
	print(f"[pdf2md] listening on http://{host}:{port}", flush=True)
	print(f"[pdf2md] health: http://{host}:{port}/health", flush=True)
	try:
		server.serve_forever()
	except KeyboardInterrupt:
		print("\n[pdf2md] stopping", flush=True)
	finally:
		server.server_close()
	return 0


if __name__ == "__main__":
	raise SystemExit(serve())
