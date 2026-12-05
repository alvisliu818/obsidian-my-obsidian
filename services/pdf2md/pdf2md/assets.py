"""Stable output layout for extracted PDF assets."""

from __future__ import annotations

import hashlib
import os
import re
from dataclasses import dataclass
from pathlib import Path

_ILLEGAL = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def safe_stem(value: str, fallback: str = "document", max_len: int = 90) -> str:
	value = _ILLEGAL.sub("_", value or "").strip().strip(".")
	value = re.sub(r"\s+", " ", value)
	if not value:
		value = fallback
	return value[:max_len].rstrip(" .") or fallback


def split_ext(name: str) -> tuple[str, str]:
	path = Path(name)
	ext = path.suffix.lower()
	if ext and len(ext) <= 12:
		return path.stem, ext
	return path.name, ""


@dataclass(frozen=True)
class AssetRecord:
	"""One file written under ``<root>/assets``."""

	path: str
	size: int
	kind: str
	abs_path: Path

	def to_dict(self) -> dict:
		return {"path": self.path, "size": self.size, "kind": self.kind}


class AssetStore:
	"""Write images under ``assets/<source-slug>/{images,pages}``.

	Files are content-addressed in memory: extracting the same image on multiple
	pages reuses one file.  Names remain human-readable for Obsidian's file
	explorer.
	"""

	def __init__(self, root: Path, root_name: str):
		self.root = root
		self.slug = safe_stem(root_name, "document")
		self.assets_dir = root / "assets" / self.slug
		self.records: list[AssetRecord] = []
		self._by_digest: dict[str, AssetRecord] = {}

	def _target_dir(self, category: str) -> Path:
		target = self.assets_dir / (category or "files")
		target.mkdir(parents=True, exist_ok=True)
		return target

	def add_bytes(
		self,
		data: bytes,
		name: str,
		*,
		category: str = "images",
		max_stem: int = 70,
	) -> AssetRecord:
		stem, ext = split_ext(name)
		stem = safe_stem(stem, "asset", max_stem)
		ext = ext or ".bin"
		digest = hashlib.sha1(data).hexdigest()
		key = digest + "|" + ext
		if key in self._by_digest:
			return self._by_digest[key]

		target_dir = self._target_dir(category)
		target = target_dir / (stem + ext)
		n = 2
		while target.exists():
			if target.read_bytes() == data:
				record = self._record(target, category, len(data))
				self._by_digest[key] = record
				return record
			target = target_dir / f"{stem}-{n}{ext}"
			n += 1

		target.write_bytes(data)
		record = self._record(target, category, len(data))
		self._by_digest[key] = record
		return record

	def add_file(
		self,
		source: Path,
		*,
		category: str = "images",
		name: str | None = None,
		max_stem: int = 70,
	) -> AssetRecord:
		return self.add_bytes(
			source.read_bytes(),
			name or source.name,
			category=category,
			max_stem=max_stem,
		)

	def _record(self, path: Path, kind: str, size: int) -> AssetRecord:
		record = AssetRecord(
			path=path.relative_to(self.root).as_posix(),
			size=size,
			kind=kind,
			abs_path=path,
		)
		self.records.append(record)
		return record

	def rel_from(self, abs_path: Path, doc_path: Path) -> str:
		"""Return a POSIX relative link from a Markdown note to an asset."""
		return os.path.relpath(abs_path, start=doc_path.parent).replace("\\", "/")
