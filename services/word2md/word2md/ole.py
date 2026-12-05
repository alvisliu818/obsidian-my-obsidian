"""Small OLE/CFB reader used for embedded Office objects.

DOCX/PPTX store some embedded objects as ``word/embeddings/oleObject1.bin``;
the actual package is usually the ``Package`` stream inside that compound file.
We only need to read named streams, so this is a compact read-only CFB parser.
"""

from __future__ import annotations

import struct


CFB_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
ENDOFCHAIN = 0xFFFFFFFE
FREESECT = 0xFFFFFFFF


def _u16(data: bytes, off: int) -> int:
	return struct.unpack_from("<H", data, off)[0]


def _u32(data: bytes, off: int) -> int:
	return struct.unpack_from("<I", data, off)[0]


def _u64(data: bytes, off: int) -> int:
	return struct.unpack_from("<Q", data, off)[0]


class _Cfb:
	def __init__(self, data: bytes):
		self.data = data
		self.sector_size = 1 << _u16(data, 0x1E)
		self.mini_sector_size = 1 << _u16(data, 0x20)
		self.num_fat = _u32(data, 0x2C)
		self.first_dir = _u32(data, 0x30)
		self.mini_cutoff = _u32(data, 0x38)
		self.first_minifat = _u32(data, 0x3C)
		self.num_minifat = _u32(data, 0x40)
		self.first_difat = _u32(data, 0x44)
		self.num_difat = _u32(data, 0x48)

		difat = list(struct.unpack_from("<109I", data, 0x4C))
		sid = self.first_difat
		for _ in range(self.num_difat):
			if sid in (ENDOFCHAIN, FREESECT) or not self._valid_sector(sid):
				break
			block = self._sector(sid)
			values = list(struct.unpack_from("<" + "I" * (self.sector_size // 4), block, 0))
			difat.extend(values[:-1])
			sid = values[-1]

		self.fat: list[int] = []
		for fat_sid in difat[: self.num_fat]:
			if fat_sid in (ENDOFCHAIN, FREESECT) or not self._valid_sector(fat_sid):
				continue
			block = self._sector(fat_sid)
			self.fat.extend(struct.unpack_from("<" + "I" * (len(block) // 4), block, 0))

		self.entries = self._read_directory()
		self.root = next((e for e in self.entries if e["type"] == 5), None)
		self.mini_stream = b""
		if self.root and self.root["size"] and self.root["start"] not in (ENDOFCHAIN, FREESECT):
			self.mini_stream = self._read_chain(self.root["start"], self.root["size"], mini=False)
		self.mini_fat = self._read_mini_fat()

	def _valid_sector(self, sid: int) -> bool:
		return sid != FREESECT and 512 + (sid + 1) * self.sector_size <= len(self.data) + self.sector_size

	def _sector(self, sid: int) -> bytes:
		start = 512 + sid * self.sector_size
		return self.data[start : start + self.sector_size]

	def _read_chain(self, start: int, size: int, *, mini: bool) -> bytes:
		out = bytearray()
		sid = start
		seen = set()
		while sid not in (ENDOFCHAIN, FREESECT) and sid not in seen:
			seen.add(sid)
			if mini:
				start_off = sid * self.mini_sector_size
				out.extend(self.mini_stream[start_off : start_off + self.mini_sector_size])
				sid = self.mini_fat[sid] if sid < len(self.mini_fat) else ENDOFCHAIN
			else:
				if not self._valid_sector(sid) or sid >= len(self.fat):
					break
				out.extend(self._sector(sid))
				sid = self.fat[sid]
			if size and len(out) >= size:
				break
		return bytes(out[:size]) if size else bytes(out)

	def _read_directory(self) -> list[dict]:
		raw = self._read_chain(self.first_dir, 0, mini=False)
		entries = []
		for off in range(0, len(raw) - 127, 128):
			name_len = _u16(raw, off + 64)
			typ = raw[off + 66]
			if typ == 0:
				continue
			name_raw = raw[off : off + max(0, min(64, name_len - 2))]
			name = name_raw.decode("utf-16le", "ignore").rstrip("\x00")
			start = _u32(raw, off + 116)
			size = _u32(raw, off + 120)
			entries.append({"name": name, "type": typ, "start": start, "size": size})
		return entries

	def _read_mini_fat(self) -> list[int]:
		if self.first_minifat in (ENDOFCHAIN, FREESECT):
			return []
		raw = self._read_chain(self.first_minifat, self.num_minifat * self.sector_size, mini=False)
		return list(struct.unpack_from("<" + "I" * (len(raw) // 4), raw, 0))

	def read_stream(self, name: str) -> bytes | None:
		wanted = name.casefold()
		for entry in self.entries:
			if entry["type"] != 2:
				continue
			if entry["name"].casefold() == wanted:
				mini = entry["size"] < self.mini_cutoff
				return self._read_chain(entry["start"], entry["size"], mini=mini)
		return None

	def stream_names(self) -> list[str]:
		return [e["name"] for e in self.entries if e["type"] == 2]


def extract_ole_package(data: bytes) -> tuple[bytes, str] | None:
	"""Return (package_bytes, extension) from a CFB/OLE blob, if present."""
	if data[:4] == b"PK\x03\x04":
		return data, ""
	if not data.startswith(CFB_MAGIC):
		return None
	try:
		cfb = _Cfb(data)
	except Exception:
		return None
	candidates = ["Package", "CONTENTS", "\x01Ole10Native"]
	for name in candidates:
		try:
			stream = cfb.read_stream(name)
		except Exception:
			stream = None
		if not stream:
			continue
		if stream[:4] == b"PK\x03\x04":
			return stream, ""
		# Some embedded packages are stored with a small header before the ZIP.
		pos = stream.find(b"PK\x03\x04")
		if pos >= 0:
			return stream[pos:], ""
		if name == "\x01Ole10Native":
			# OLE10Native: total size (4), label (null), source (null),
			# temp path (null), data size (4), data.
			try:
				off = 4
				for _ in range(3):
					end = stream.index(b"\x00", off)
					off = end + 1
				n = _u32(stream, off)
				off += 4
				payload = stream[off : off + n]
				if payload[:4] == b"PK\x03\x04" or payload.find(b"PK\x03\x04") >= 0:
					pos = payload.find(b"PK\x03\x04")
					return payload[pos:], ""
			except Exception:
				pass
	return None
