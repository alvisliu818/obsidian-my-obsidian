"""Local HTTP service for Obsidian plugins.

Endpoints::

    GET  /health
    POST /convert   JSON: {"path": "...", "outDir": "...", "title": "..."}
    POST /convert   multipart/form-data: file, outDir, title, renderSlides
    POST /convert   application/octet-stream + X-Filename / X-Out-Dir

The service binds to 127.0.0.1 by default.  It is intentionally small and
dependency-free; the actual conversion code is reusable without the server.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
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


class ApiError(Exception):
	def __init__(self, status: int, message: str):
		super().__init__(message)
		self.status = status
		self.message = message


def _bool(value, default: bool = True) -> bool:
	if value is None:
		return default
	if isinstance(value, bool):
		return value
	return str(value).strip().lower() not in ("0", "false", "no", "off", "")


def _powerpoint_available() -> bool:
	if platform.system() != "Windows":
		return False
	return bool(shutil.which("POWERPNT.EXE") or Path(r"C:\Program Files\Microsoft Office\root\Office16\POWERPNT.EXE").exists())


class Word2MdServer(ThreadingHTTPServer):
	daemon_threads = True
	allow_reuse_address = True

	def __init__(self, address, handler, *, out_dir: Path | None, max_upload_mb: int = 100):
		super().__init__(address, handler)
		self.out_dir = out_dir
		self.max_upload_bytes = max(1, max_upload_mb) * 1024 * 1024


class Handler(BaseHTTPRequestHandler):
	server_version = f"word2md/{__version__}"
	protocol_version = "HTTP/1.1"

	def log_message(self, fmt: str, *args):
		# Keep the console useful without dumping full request bodies.
		print(f"[word2md] {self.address_string()} {fmt % args}", flush=True)

	def _cors(self) -> None:
		self.send_header("Access-Control-Allow-Origin", "*")
		self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Filename, X-Out-Dir")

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
		except ValueError:
			raise ApiError(HTTPStatus.BAD_REQUEST, "Content-Length 无效")
		if length <= 0:
			raise ApiError(HTTPStatus.BAD_REQUEST, "请求体为空")
		if length > self.server.max_upload_bytes:
			raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "请求体超过大小限制")
		return self.rfile.read(length)

	def _default_out(self, source_name: str) -> Path:
		base = self.server.out_dir or Path(tempfile.gettempdir()) / "word2md-out"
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
			disp = part.get("Content-Disposition", "")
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
					"service": "word2md",
					"version": __version__,
					"platform": platform.system(),
					"powerpoint": _powerpoint_available(),
					"defaultOutDir": str(self.server.out_dir) if self.server.out_dir else None,
				},
			)
			return
		if path == "/":
			self._send_json(
				HTTPStatus.OK,
				{"ok": True, "service": "word2md", "endpoints": ["/health", "/convert"]},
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
			result = convert_file(
				source,
				out,
				title=data.get("title"),
				render_slides=_bool(data.get("renderSlides", data.get("render_slides")), True),
			)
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
			result = convert_bytes(
				payload,
				filename,
				out,
				title=fields.get("title") or None,
				render_slides=_bool(fields.get("renderSlides", fields.get("render_slides")), True),
			)
			self._send_json(HTTPStatus.OK, result.to_dict())
			return

		if ctype in ("application/octet-stream", "application/zip", "binary/octet-stream"):
			filename = Path(self.headers.get("X-Filename", "upload.docx")).name
			out = self._resolve_out(self.headers.get("X-Out-Dir"), filename)
			result = convert_bytes(
				body,
				filename,
				out,
				title=self.headers.get("X-Title") or None,
				render_slides=_bool(self.headers.get("X-Render-Slides"), True),
			)
			self._send_json(HTTPStatus.OK, result.to_dict())
			return

		raise ApiError(
			HTTPStatus.UNSUPPORTED_MEDIA_TYPE,
			"请使用 application/json、multipart/form-data 或 application/octet-stream",
		)


def serve(host: str = "127.0.0.1", port: int = 8765, out_dir: Path | None = None, max_upload_mb: int = 100) -> int:
	server = Word2MdServer(
		(host, port),
		Handler,
		out_dir=Path(out_dir).resolve() if out_dir else None,
		max_upload_mb=max_upload_mb,
	)
	print(f"[word2md] listening on http://{host}:{port}", flush=True)
	print(f"[word2md] health: http://{host}:{port}/health", flush=True)
	try:
		server.serve_forever()
	except KeyboardInterrupt:
		print("\n[word2md] stopping", flush=True)
	finally:
		server.server_close()
	return 0


if __name__ == "__main__":
	raise SystemExit(serve())
