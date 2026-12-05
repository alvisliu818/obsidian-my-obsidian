import io
import unittest
import zipfile
from pathlib import Path

from word2md.assets import AssetManager
from word2md.converter import convert_bytes
from word2md.docx import parse_docx

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def build_docx() -> bytes:
	content_types = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>"""
	root_rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""
	styles = f"""<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="{W}">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="文档主标题"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="代码"/></w:style>
<w:style w:type="paragraph" w:styleId="Param"><w:name w:val="参数列表"/></w:style>
</w:styles>"""
	document = f"""<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="{W}" xmlns:m="{M}" xmlns:r="{R}">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>测试文档</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>概述</w:t></w:r></w:p>
<w:p><w:r><w:t>这是正文，不应该成为标题。</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Param"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>参数项</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Code"/><w:shd w:val="clear" w:color="auto" w:fill="ECECEC"/></w:pPr><w:r><w:t>import torch</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Code"/><w:shd w:val="clear" w:color="auto" w:fill="ECECEC"/></w:pPr><w:r><w:t>a = torch.tensor([1])</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>Kernel</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>公式</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Add</w:t></w:r></w:p></w:tc><w:tc><w:p><m:oMath><m:r><m:t>C=A+B</m:t></m:r></m:oMath></w:p></w:tc></w:tr>
</w:tbl>
</w:body>
</w:document>"""
	rels = """<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"""
	buf = io.BytesIO()
	with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
		z.writestr("[Content_Types].xml", content_types)
		z.writestr("_rels/.rels", root_rels)
		z.writestr("word/styles.xml", styles)
		z.writestr("word/document.xml", document)
		z.writestr("word/_rels/document.xml.rels", rels)
	return buf.getvalue()


class DocxTests(unittest.TestCase):
	def setUp(self):
		self.data = build_docx()

	def test_title_heading_and_false_heading(self):
		from tempfile import TemporaryDirectory
		with TemporaryDirectory() as tmp:
			assets = AssetManager(Path(tmp), "fixture")
			doc = parse_docx(self.data, assets, source_name="fixture.docx")
		self.assertEqual(doc.title, "测试文档")
		headings = [b.text for b in doc.blocks if b.kind == "heading"]
		self.assertEqual(headings, ["测试文档", "概述"])
		self.assertNotIn("参数项", headings)
		self.assertTrue(any(b.kind == "paragraph" and "参数项" in b.text for b in doc.blocks))

	def test_code_language_and_formula(self):
		from tempfile import TemporaryDirectory
		with TemporaryDirectory() as tmp:
			assets = AssetManager(Path(tmp), "fixture")
			doc = parse_docx(self.data, assets, source_name="fixture.docx")
		code = [b for b in doc.blocks if b.kind == "code"]
		self.assertEqual(len(code), 1)
		self.assertEqual(code[0].lang, "python")
		self.assertIn("import torch", code[0].code)
		table = next(b for b in doc.blocks if b.kind == "table")
		self.assertIn("$C=A+B$", table.table.rows[1][1])

	def test_converter_writes_pages_and_manifest(self):
		from tempfile import TemporaryDirectory
		with TemporaryDirectory() as tmp:
			result = convert_bytes(self.data, "fixture.docx", tmp)
			self.assertEqual(result.title, "测试文档")
			self.assertEqual(len(result.pages), 1)
			self.assertFalse(result.pages[0].document_path.startswith("pages/"))
			self.assertTrue(result.pages[0].outline_path.startswith("pages/"))
			doc_path = Path(tmp) / result.pages[0].document_path
			outline_path = Path(tmp) / result.pages[0].outline_path
			self.assertTrue(doc_path.is_file())
			self.assertTrue(outline_path.is_file())
			self.assertTrue((Path(tmp) / "manifest.json").is_file())
			text = doc_path.read_text(encoding="utf-8")
			self.assertIn("# 测试文档", text)
			self.assertIn("## 概述", text)
			self.assertIn("```python", text)


if __name__ == "__main__":
	unittest.main()
