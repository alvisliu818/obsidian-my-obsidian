from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

import pymupdf

from pdf2md import Pdf2MdOptions, convert_bytes, convert_file
from pdf2md.markdown import insert_after_anchors, normalize_headings, promote_toc_headings
from pdf2md.server import Handler, Pdf2MdServer
from pdf2md.toc import normalize_title, parse_page_selection


def make_text_pdf(path: Path) -> Path:
	doc = pymupdf.open()
	page = doc.new_page()
	page.insert_text((72, 80), "PDF2MD Demo", fontsize=24)
	page.insert_text((72, 130), "1 Introduction", fontsize=16)
	page.insert_text((72, 160), "Hello world. This is a PDF conversion test.", fontsize=11)
	page.insert_text((72, 210), "1.1 Details", fontsize=14)
	page.insert_text((72, 240), "A paragraph on page one.", fontsize=11)
	page2 = doc.new_page()
	page2.insert_text((72, 80), "2 Second Chapter", fontsize=16)
	page2.insert_text((72, 110), "Content on page two.", fontsize=11)
	doc.set_toc(
		[
			[1, "PDF2MD Demo", 1],
			[2, "1 Introduction", 1],
			[3, "1.1 Details", 1],
			[2, "2 Second Chapter", 2],
		]
	)
	doc.save(path)
	doc.close()
	return path


def make_image_pdf(path: Path) -> Path:
	image = path.with_suffix(".png")
	pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 120, 80), 0)
	pix.set_rect(pix.irect, (210, 80, 80))
	pix.save(image)
	doc = pymupdf.open()
	page = doc.new_page()
	page.insert_text((72, 70), "Image Demo", fontsize=24)
	page.insert_text((72, 110), "1 Figure", fontsize=16)
	page.insert_image(pymupdf.Rect(72, 140, 312, 240), filename=str(image))
	page.insert_text((72, 270), "Caption below figure.", fontsize=11)
	doc.set_toc([[1, "Image Demo", 1], [2, "1 Figure", 1]])
	doc.save(path)
	doc.close()
	return path


def make_blank_page_pdf(path: Path) -> Path:
	doc = pymupdf.open()
	page = doc.new_page()
	page.insert_text((72, 80), "Blank Page Demo", fontsize=24)
	doc.new_page()
	doc.set_toc([[1, "Blank Page Demo", 1], [2, "Second Chapter", 2]])
	doc.save(path)
	doc.close()
	return path


def make_table_pdf(path: Path) -> Path:
	"""A page whose table is drawn cell by cell, the usual reason extraction fails."""
	doc = pymupdf.open()
	page = doc.new_page()
	page.insert_text((72, 70), "Table Demo", fontsize=24)
	page.insert_text((72, 110), "1 Numbers", fontsize=16)
	page.insert_text((72, 140), "Before the table.", fontsize=11)
	columns = (72, 200, 330, 460)
	rows = [
		("Metric", "Q1", "Q2", "Q3"),
		("Revenue", "12.4", "13.1", "14.9"),
		("Cost", "8.2", "8.0", "8.6"),
		("Margin", "33.9%", "38.9%", "42.3%"),
		("Headcount", "120", "131", "140"),
	]
	for row_index, row in enumerate(rows):
		y = 175 + row_index * 18
		for column_index, cell in enumerate(row):
			page.insert_text((columns[column_index], y), cell, fontsize=10)
	page.insert_text((72, 300), "After the table the prose continues.", fontsize=11)
	doc.set_toc([[1, "Table Demo", 1], [2, "1 Numbers", 1]])
	doc.save(path)
	doc.close()
	return path


class TocTests(unittest.TestCase):
	def test_page_selection(self):
		self.assertEqual(parse_page_selection(None, 5), [0, 1, 2, 3, 4])
		self.assertEqual(parse_page_selection("1-3,5", 5), [0, 1, 2, 4])
		self.assertEqual(parse_page_selection("2-", 4), [1, 2, 3])
		with self.assertRaises(ValueError):
			parse_page_selection("4-2", 5)
		with self.assertRaises(ValueError):
			parse_page_selection("6", 5)

	def test_normalize_title(self):
		self.assertEqual(normalize_title("Part I 基础"), normalize_title("I 基础"))
		self.assertEqual(normalize_title("1.1 LLM 原理"), normalize_title("LLM 原理"))

	def test_promote_and_headings(self):
		levels = {"introduction": 2, "details": 3}
		text = promote_toc_headings("1 Introduction\n\n1.1 Details", [(2, "1 Introduction"), (3, "1.1 Details")])
		self.assertIn("## 1 Introduction", text)
		self.assertIn("### 1.1 Details", text)
		self.assertIn("## 1 Introduction", normalize_headings("## 1 Introduction", levels))
		code = "```\n1 Introduction\n```"
		self.assertEqual(promote_toc_headings(code, [(2, "1 Introduction")]), code)


class ConverterTests(unittest.TestCase):
	def setUp(self):
		self.temp = tempfile.TemporaryDirectory()
		self.root = Path(self.temp.name)
		self.pdf = make_text_pdf(self.root / "demo.pdf")

	def tearDown(self):
		self.temp.cleanup()

	def test_single_document(self):
		result = convert_file(
			self.pdf,
			self.root / "out",
			options=Pdf2MdOptions(split="none", layout=False, page_markers=False),
		)
		self.assertEqual(result.source, "demo.pdf")
		self.assertEqual(result.title, "PDF2MD Demo")
		self.assertEqual(len(result.documents), 1)
		document = self.root / "out" / result.documents[0].path
		self.assertTrue(document.is_file())
		text = document.read_text(encoding="utf-8")
		self.assertIn("# PDF2MD Demo", text)
		self.assertIn("Hello world", text)
		manifest = json.loads((self.root / "out" / "manifest.json").read_text(encoding="utf-8"))
		self.assertEqual(manifest["index"], result.index)
		self.assertTrue(manifest["index"])

	def test_auto_chapters(self):
		result = convert_file(
			self.pdf,
			self.root / "chapters",
			options=Pdf2MdOptions(split="chapter", layout=False, page_markers=True),
		)
		self.assertEqual(result.index, "index.md")
		self.assertGreaterEqual(len(result.documents), 3)
		index = (self.root / "chapters" / "index.md").read_text(encoding="utf-8")
		self.assertIn("## 目录", index)
		chapter_paths = [d.path for d in result.documents if d.kind == "chapter"]
		self.assertGreaterEqual(len(chapter_paths), 2)
		for path in chapter_paths:
			body = (self.root / "chapters" / path).read_text(encoding="utf-8")
			self.assertNotIn("# PDF2MD Demo", body)
			self.assertRegex(body, r"<!-- pdf-page: \d+ -->")

	def test_convert_bytes(self):
		data = self.pdf.read_bytes()
		result = convert_bytes(
			data,
			"upload.pdf",
			self.root / "bytes",
			options=Pdf2MdOptions(split="none", layout=False),
		)
		self.assertTrue((self.root / "bytes" / result.documents[0].path).is_file())

	def test_no_frontmatter(self):
		result = convert_file(
			self.pdf,
			self.root / "plain",
			options=Pdf2MdOptions(split="none", layout=False, keep_frontmatter=False),
		)
		body = (self.root / "plain" / result.documents[0].path).read_text(encoding="utf-8")
		self.assertFalse(body.startswith("---"))
		self.assertTrue(body.startswith("# PDF2MD Demo"))

	def test_chapter_page_image_link(self):
		pdf = make_blank_page_pdf(self.root / "blank.pdf")
		result = convert_file(
			pdf,
			self.root / "blank-out",
			options=Pdf2MdOptions(split="chapter", layout=False),
		)
		chapter = next(doc for doc in result.documents if doc.kind == "chapter" and doc.page_start == 1)
		body = (self.root / "blank-out" / chapter.path).read_text(encoding="utf-8")
		self.assertIn("](../assets/", body)

	def test_anchor_insert_keeps_order(self):
		text = "# T\n\nintro line\n\n| a | b |\n| c | d |\n\nAfter\n"
		items = [("intro line", "> [!note] one\n\n![x](1.png)"), ("intro line", "> [!note] two\n\n![x](2.png)")]
		out = insert_after_anchors(text, items)
		self.assertLess(out.index("one"), out.index("two"))
		self.assertIn("| a | b |", out)

	def test_anchor_never_breaks_fence(self):
		text = "```\ncode line alpha\nmore code\n```\n\ntail\n"
		out = insert_after_anchors(text, [("more code", "BLOCK")])
		self.assertLess(out.index("```\n\ntail"), out.index("BLOCK"))

	def test_suspect_region(self):
		pdf = make_table_pdf(self.root / "table.pdf")
		result = convert_file(
			pdf,
			self.root / "table-out",
			options=Pdf2MdOptions(split="none", layout=False),
		)
		self.assertGreaterEqual(result.stats["regions"], 1)
		kinds = {item["kind"] for item in result.suspects}
		self.assertIn("table", kinds)
		body = (self.root / "table-out" / result.documents[0].path).read_text(encoding="utf-8")
		self.assertIn("> [!note] 识别存疑 · 表格", body)
		self.assertIn("Before the table.", body)
		self.assertIn("Revenue", body)
		crop = self.root / "table-out" / result.suspects[0]["image"]
		self.assertTrue(crop.is_file())
		self.assertIn("regions/", result.suspects[0]["image"])

	def test_suspect_shots_off(self):
		pdf = make_table_pdf(self.root / "table-off.pdf")
		result = convert_file(
			pdf,
			self.root / "table-off-out",
			options=Pdf2MdOptions(split="none", layout=False, suspect_shots=False),
		)
		self.assertEqual(result.stats["regions"], 0)
		self.assertEqual(result.suspects, [])
		body = (self.root / "table-off-out" / result.documents[0].path).read_text(encoding="utf-8")
		self.assertNotIn("识别存疑", body)
		self.assertIn("Revenue", body)

	def test_image_asset(self):
		pdf = make_image_pdf(self.root / "image.pdf")
		result = convert_file(
			pdf,
			self.root / "image-out",
			options=Pdf2MdOptions(split="none", layout=False),
		)
		self.assertTrue(any(asset["kind"] == "images" for asset in result.assets))
		body = (self.root / "image-out" / result.documents[0].path).read_text(encoding="utf-8")
		self.assertIn("![](", body)
		self.assertIn("/images/", body)


class ServerTests(unittest.TestCase):
	def setUp(self):
		self.temp = tempfile.TemporaryDirectory()
		self.root = Path(self.temp.name)
		self.pdf = make_text_pdf(self.root / "server.pdf")
		self.server = Pdf2MdServer(
			("127.0.0.1", 0),
			Handler,
			out_dir=self.root / "out",
			max_upload_mb=20,
		)
		self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
		self.thread.start()
		self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

	def tearDown(self):
		self.server.shutdown()
		self.server.server_close()
		self.thread.join(timeout=2)
		self.temp.cleanup()

	def test_health_and_json(self):
		with urllib.request.urlopen(f"{self.base}/health", timeout=5) as response:
			health = json.loads(response.read())
		self.assertTrue(health["ok"])
		self.assertEqual(health["service"], "pdf2md")

		payload = json.dumps(
			{
				"path": str(self.pdf),
				"outDir": str(self.root / "json-out"),
				"pages": "1",
				"split": "none",
				"layout": False,
			}
		).encode("utf-8")
		request = urllib.request.Request(
			f"{self.base}/convert",
			data=payload,
			headers={"Content-Type": "application/json"},
			method="POST",
		)
		with urllib.request.urlopen(request, timeout=30) as response:
			result = json.loads(response.read())
		self.assertTrue(result["ok"])
		self.assertEqual(result["stats"]["selectedPages"], 1)
		self.assertTrue((Path(result["root"]) / result["documents"][0]["path"]).is_file())

	def test_binary_upload(self):
		data = self.pdf.read_bytes()
		request = urllib.request.Request(
			f"{self.base}/convert",
			data=data,
			headers={
				"Content-Type": "application/pdf",
				"X-Filename": "binary.pdf",
				"X-Out-Dir": str(self.root / "binary-out"),
				"X-Split": "none",
				"X-Layout": "false",
			},
			method="POST",
		)
		with urllib.request.urlopen(request, timeout=30) as response:
			result = json.loads(response.read())
		self.assertTrue(result["ok"])
		self.assertEqual(result["source"], "binary.pdf")


if __name__ == "__main__":
	unittest.main()
