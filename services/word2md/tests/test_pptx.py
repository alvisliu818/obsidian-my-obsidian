import io
import unittest
import zipfile
from tempfile import TemporaryDirectory
from pathlib import Path

from word2md.assets import AssetManager
from word2md.model import render_document
from word2md.pptx import parse_pptx

P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"


def build_pptx() -> bytes:
	content_types = """<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
<Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>
</Types>"""
	root_rels = f"""<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="{PR}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>"""
	presentation = f"""<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="{P}" xmlns:r="{R}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>"""
	pres_rels = f"""<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="{PR}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>"""
	slide = f"""<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="{P}" xmlns:a="{A}" xmlns:r="{R}"><p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>幻灯片标题</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>第一行</a:t></a:r></a:p><a:p><a:r><a:t>第二行</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>"""
	slide_rels = f"""<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="{PR}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>"""
	notes = f"""<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="{P}" xmlns:a="{A}"><p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:spPr/>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>备注内容</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:notes>"""
	buf = io.BytesIO()
	with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
		z.writestr("[Content_Types].xml", content_types)
		z.writestr("_rels/.rels", root_rels)
		z.writestr("ppt/presentation.xml", presentation)
		z.writestr("ppt/_rels/presentation.xml.rels", pres_rels)
		z.writestr("ppt/slides/slide1.xml", slide)
		z.writestr("ppt/slides/_rels/slide1.xml.rels", slide_rels)
		z.writestr("ppt/notesSlides/notesSlide1.xml", notes)
	return buf.getvalue()


class PptxTests(unittest.TestCase):
	def test_text_table_notes_and_text_fallback(self):
		data = build_pptx()
		with TemporaryDirectory() as tmp:
			assets = AssetManager(Path(tmp), "deck")
			doc = parse_pptx(data, assets, source_name="deck.pptx", render_images=False)
		self.assertEqual(doc.title, "deck")
		self.assertEqual(len(doc.blocks), 2)  # title heading + slide
		slide = doc.blocks[1]
		self.assertIsNone(slide.image)
		self.assertEqual(slide.quote[:3], ["幻灯片标题", "第一行", "第二行"])
		self.assertIn("备注：", slide.quote)
		self.assertIn("备注内容", slide.quote)
		rendered = render_document(doc)
		self.assertIn("> 幻灯片标题", rendered)
		self.assertIn("> 备注内容", rendered)


if __name__ == "__main__":
	unittest.main()
