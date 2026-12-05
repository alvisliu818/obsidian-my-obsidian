"""Output layout: pages/ + assets/, with stable relative links."""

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


@dataclass
class SavedAsset:
	abs_path: Path
	rel_from_pages: str
	rel_from_root: str
	name: str
	size: int


class AssetManager:
	def __init__(self, output_root: Path, root_name: str):
		self.output_root = output_root
		self.pages_dir = output_root / "pages"
		self.assets_dir = output_root / "assets"
		self.root_slug = safe_stem(root_name, "document")
		self.pages_dir.mkdir(parents=True, exist_ok=True)
		self.assets_dir.mkdir(parents=True, exist_ok=True)
		self.records: list[SavedAsset] = []
		self._by_hash: dict[str, SavedAsset] = {}

	def rel_from_pages(self, path: Path) -> str:
		return os.path.relpath(path, self.pages_dir).replace("\\", "/")

	def save_bytes(
		self,
		data: bytes,
		original_name: str,
		*,
		category: str = "images",
		namespace: str = "",
	) -> SavedAsset:
		stem, ext = split_ext(original_name)
		stem = safe_stem(stem, "asset", 70)
		ext = ext or ".bin"
		digest = hashlib.sha1(data).hexdigest()
		key = digest + "|" + ext
		if key in self._by_hash:
			return self._by_hash[key]

		parts = [self.root_slug]
		if namespace:
			parts.extend(p for p in namespace.replace("\\", "/").split("/") if p)
		if category:
			parts.append(category)
		target_dir = self.assets_dir.joinpath(*parts)
		target_dir.mkdir(parents=True, exist_ok=True)

		target = target_dir / (stem + ext)
		n = 2
		while target.exists():
			if target.read_bytes() == data:
				asset = SavedAsset(
					abs_path=target,
					rel_from_pages=self.rel_from_pages(target),
					rel_from_root=target.relative_to(self.output_root).as_posix(),
					name=target.name,
					size=len(data),
				)
				self._by_hash[key] = asset
				if all(r.abs_path != asset.abs_path for r in self.records):
					self.records.append(asset)
				return asset
			target = target_dir / f"{stem}-{n}{ext}"
			n += 1

		target.write_bytes(data)
		asset = SavedAsset(
			abs_path=target,
			rel_from_pages=self.rel_from_pages(target),
			rel_from_root=target.relative_to(self.output_root).as_posix(),
			name=target.name,
			size=len(data),
		)
		self._by_hash[key] = asset
		self.records.append(asset)
		return asset

	def save_file(
		self,
		source: Path,
		*,
		category: str = "embeds",
		namespace: str = "",
		name: str | None = None,
	) -> SavedAsset:
		return self.save_bytes(source.read_bytes(), name or source.name, category=category, namespace=namespace)
