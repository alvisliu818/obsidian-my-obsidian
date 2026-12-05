"""PPTX -> slide images + quoted text.

PowerPoint's own renderer is used when available (Windows + PowerPoint COM).
The slide is exported as a full page PNG; every text shape, table cell and
speaker note is emitted below the image in a blockquote so nothing is lost when
the slide is reduced to a picture.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from io import BytesIO
from pathlib import Path

import xml.etree.ElementTree as ET

from .assets import AssetManager, safe_stem
from .model import Block, ImageRef, ParsedDocument

P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
DC = "http://purl.org/dc/elements/1.1/"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"


def q(ns: str, tag: str) -> str:
	return f"{{{ns}}}{tag}"


def local(tag: str) -> str:
	return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _text(el: ET.Element | None) -> str:
	if el is None:
		return ""
	return "".join(t.text or "" for t in el.iter() if local(t.tag) == "t")


class PptxError(RuntimeError):
	pass


class _PptxPackage:
	def __init__(self, data: bytes):
		self.z = zipfile.ZipFile(BytesIO(data))
		self.presentation = ET.fromstring(self.z.read("ppt/presentation.xml"))
		self.rels = self._rels("ppt/_rels/presentation.xml.rels")

	def _xml(self, part: str) -> ET.Element | None:
		if part not in self.z.namelist():
			return None
		try:
			return ET.fromstring(self.z.read(part))
		except ET.ParseError:
			return None

	def _rels(self, part: str) -> dict[str, tuple[str, str]]:
		root = self._xml(part)
		out: dict[str, tuple[str, str]] = {}
		if root is None:
			return out
		for rel in root.findall(q(PR, "Relationship")):
			out[rel.get("Id", "")] = (rel.get("Target", ""), rel.get("Type", ""))
		return out

	def core_title(self) -> str:
		root = self._xml("docProps/core.xml")
		if root is None:
			return ""
		el = root.find(q(DC, "title"))
		return (el.text or "").strip() if el is not None else ""

	def slide_parts(self) -> list[str]:
		ids = self.presentation.find(q(P, "sldIdLst"))
		if ids is None:
			return []
		parts = []
		for sid in ids.findall(q(P, "sldId")):
			rid = sid.get(q(R, "id"), "")
			target, _ = self.rels.get(rid, ("", ""))
			if not target:
				continue
			if target.startswith("/"):
				part = target.lstrip("/")
			else:
				part = "ppt/" + target.replace("\\", "/")
			part = os.path.normpath(part).replace("\\", "/")
			parts.append(part)
		return parts

	def slide_rels(self, slide_part: str) -> dict[str, tuple[str, str]]:
		base = Path(slide_part)
		rels_part = f"{base.parent.as_posix()}/_rels/{base.name}.rels"
		return self._rels(rels_part)

	def notes_text(self, slide_part: str) -> list[str]:
		rels = self.slide_rels(slide_part)
		notes_part = ""
		for target, typ in rels.values():
			if typ.endswith("/notesSlide"):
				notes_part = os.path.normpath(os.path.join("ppt/slides", target)).replace("\\", "/")
				break
		if not notes_part:
			return []
		root = self._xml(notes_part)
		if root is None:
			return []
		lines: list[str] = []
		for sp in root.findall(f".//{q(P, 'sp')}"):
			ph = sp.find(f"{q(P, 'nvSpPr')}/{q(P, 'nvPr')}/{q(P, 'ph')}")
			if ph is not None and ph.get("type") in ("sldNum", "dt", "ftr"):
				continue
			lines.extend(_text_lines(sp))
		return lines

	def chart_text(self, slide_part: str, chart_frame: ET.Element) -> list[str]:
		chart = chart_frame.find(f".//{q(C, 'chart')}")
		if chart is None:
			return []
		rid = chart.get(q(R, "id"), "")
		if not rid:
			return []
		target, typ = self.slide_rels(slide_part).get(rid, ("", ""))
		if not typ.endswith("/chart"):
			return []
		part = os.path.normpath(os.path.join("ppt/slides", target)).replace("\\", "/")
		root = self._xml(part)
		if root is None:
			return []
		title = _text(root.find(f".//{q(C, 'title')}")).strip()
		lines = []
		if title:
			lines.append(f"[图表] {title}")
		for ser in root.findall(f".//{q(C, 'ser')}"):
			name = _text(ser.find(f"{q(C, 'tx')}//{q(C, 'v')}")).strip()
			cats = [
				(v.text or "").strip()
				for v in ser.findall(f"{q(C, 'cat')}//{q(C, 'v')}")
				if (v.text or "").strip()
			]
			vals = [
				(v.text or "").strip()
				for v in ser.findall(f"{q(C, 'val')}//{q(C, 'v')}")
				if (v.text or "").strip()
			]
			if name or cats or vals:
				lines.append(f"{name or '系列'}：{', '.join(cats)}；值：{', '.join(vals)}")
		return lines


def _text_lines(shape: ET.Element) -> list[str]:
	"""Text lines from a p:sp / txBody-bearing shape, preserving paragraph levels."""
	body = shape.find(f".//{q(P, 'txBody')}")
	if body is None:
		body = shape.find(f".//{q(A, 'txBody')}")
	if body is None:
		return []
	lines: list[str] = []
	for p in body.findall(q(A, "p")):
		text = "".join(t.text or "" for t in p.iter() if local(t.tag) == "t").strip()
		if not text:
			continue
		ppr = p.find(q(A, "pPr"))
		lvl = 0
		if ppr is not None:
			try:
				lvl = int(ppr.get("lvl", "0"))
			except ValueError:
				lvl = 0
		lines.append("  " * max(0, lvl) + text)
	return lines


def _walk_shapes(container: ET.Element, slide_part: str, pkg: _PptxPackage, out: list[str]) -> None:
	for child in list(container):
		name = local(child.tag)
		if name == "sp":
			out.extend(_text_lines(child))
		elif name == "grpSp":
			_walk_shapes(child, slide_part, pkg, out)
		elif name == "graphicFrame":
			tbl = child.find(f".//{q(A, 'tbl')}")
			if tbl is not None:
				for tr in tbl.findall(q(A, "tr")):
					cells = []
					for tc in tr.findall(q(A, "tc")):
						cell = " / ".join(_text_lines(tc))
						cells.append(cell)
					if any(cells):
						out.append(" | ".join(cells))
			else:
				out.extend(pkg.chart_text(slide_part, child))
		elif name in ("cxnSp", "pic", "contentPart"):
			continue


def extract_slide_text(pkg: _PptxPackage, slide_part: str) -> list[str]:
	root = pkg._xml(slide_part)
	if root is None:
		return []
	sp_tree = root.find(q(P, "cSld") + "/" + q(P, "spTree"))
	out: list[str] = []
	if sp_tree is not None:
		_walk_shapes(sp_tree, slide_part, pkg, out)
	notes = pkg.notes_text(slide_part)
	if notes:
		out.append("备注：")
		out.extend(notes)
	# Remove exact duplicate adjacent lines (common with placeholders).
	cleaned: list[str] = []
	for line in out:
		if cleaned and line == cleaned[-1]:
			continue
		cleaned.append(line)
	return cleaned


def _render_script() -> Path:
	return Path(__file__).with_name("render_pptx.ps1")


def render_slides(pptx_path: Path, out_dir: Path, width: int = 1600) -> list[Path]:
	"""Export every slide as a full-page PNG using PowerPoint COM.

	The script uses ``Presentations.Open(..., WithWindow=false)`` and only quits
	PowerPoint if this call started it, so it does not close a user's open deck.
	"""
	script = _render_script()
	if not script.exists():
		raise PptxError("缺少 render_pptx.ps1")
	pwsh = shutil.which("pwsh") or shutil.which("powershell")
	if not pwsh:
		raise PptxError("找不到 PowerShell，无法调用 PowerPoint 渲染 PPT")
	out_dir.mkdir(parents=True, exist_ok=True)
	cmd = [
		pwsh,
		"-NoProfile",
		"-ExecutionPolicy",
		"Bypass",
		"-File",
		str(script),
		"-InputPath",
		str(pptx_path),
		"-OutDir",
		str(out_dir),
		"-Width",
		str(width),
	]
	creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
	try:
		proc = subprocess.run(
			cmd,
			capture_output=True,
			text=True,
			timeout=240,
			creationflags=creationflags,
		)
	except subprocess.TimeoutExpired as exc:
		raise PptxError("PowerPoint 导出超时") from exc
	if proc.returncode != 0:
		msg = (proc.stderr or proc.stdout or "").strip()
		raise PptxError(f"PowerPoint 导出失败：{msg[-800:]}")
	files = [p for p in out_dir.iterdir() if p.suffix.lower() in (".png", ".jpg", ".jpeg")]
	if not files:
		raise PptxError("PowerPoint 没有生成幻灯片图片")

	def number(p: Path) -> int:
		m = re.search(r"(\d+)", p.stem)
		return int(m.group(1)) if m else 0

	return sorted(files, key=number)


def parse_pptx(
	data: bytes,
	assets: AssetManager,
	*,
	source_name: str,
	namespace: str = "",
	render_images: bool = True,
	width: int = 1600,
) -> ParsedDocument:
	pkg = _PptxPackage(data)
	title = pkg.core_title() or Path(source_name).stem or "幻灯片"
	slides = pkg.slide_parts()
	if not slides:
		raise PptxError("PPTX 中没有找到幻灯片")

	images = []
	if render_images:
		with tempfile.TemporaryDirectory(prefix="word2md-ppt-") as tmp:
			ppt_path = Path(tmp) / (safe_stem(Path(source_name).stem, "deck") + ".pptx")
			ppt_path.write_bytes(data)
			rendered = render_slides(ppt_path, Path(tmp) / "png", width=width)
			for idx, image_path in enumerate(rendered, start=1):
				asset = assets.save_bytes(
					image_path.read_bytes(),
					f"slide-{idx:02d}{image_path.suffix.lower()}",
					category="slides/" + safe_stem(title, "deck"),
					namespace=namespace,
				)
				images.append(asset)

	blocks: list[Block] = [Block("heading", text=title, level=0)]
	for idx, slide_part in enumerate(slides, start=1):
		lines = extract_slide_text(pkg, slide_part)
		image_ref = None
		if idx <= len(images):
			asset = images[idx - 1]
			image_ref = ImageRef(path=asset.rel_from_pages, alt=f"第 {idx} 页")
		blocks.append(
			Block(
				"slide",
				slide_no=idx,
				image=image_ref,
				quote=lines or ["（本页无文字）"],
			)
		)
	return ParsedDocument(title=title, blocks=blocks, source_name=source_name)


def parse_pptx_file(
	path: Path,
	assets: AssetManager,
	*,
	namespace: str = "",
	render_images: bool = True,
) -> ParsedDocument:
	return parse_pptx(
		path.read_bytes(),
		assets,
		source_name=path.name,
		namespace=namespace,
		render_images=render_images,
	)
