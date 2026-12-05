import unittest

from word2md.model import Block, ImageRef, ParsedDocument, TableData, render_document, render_tine


def sample() -> ParsedDocument:
	return ParsedDocument(
		title="示例",
		blocks=[
			Block("heading", text="示例", level=0),
			Block("heading", text="第一章", level=2),
			Block("paragraph", text="正文"),
			Block("list_item", text="条目", ordered=True, marker="1."),
			Block("code", code="print(1)\n", lang="python"),
			Block("heading", text="小节", level=3),
			Block("table", table=TableData(rows=[["A", "B"], ["1", "|"]])),
			Block("image", image=ImageRef(path="../assets/x/image.png", alt="图")),
			Block("slide", slide_no=1, image=ImageRef(path="../assets/x/slide.png", alt="第 1 页"), quote=["标题", "正文"]),
		],
	)


class RenderTests(unittest.TestCase):
	def test_document_has_blank_lines_and_heading_depth(self):
		text = render_document(sample())
		self.assertIn("# 示例\n\n## 第一章", text)
		self.assertIn("\n\n正文\n\n", text)
		self.assertIn("```python\nprint(1)\n```", text)
		self.assertIn("| A | B |", text)
		self.assertIn("| 1 | \\| |", text)
		self.assertIn("![图](assets/x/image.png)", text)
		self.assertNotIn("![图](../assets/x/image.png)", text)

	def test_tine_nests_under_real_headings(self):
		text = render_tine(sample())
		lines = text.splitlines()
		self.assertEqual(lines[0], "title:: 示例")
		self.assertIn("- 第一章", lines)
		self.assertIn("  - 正文", lines)
		self.assertIn("  - 1. 条目", lines)
		self.assertIn("  - 小节", lines)
		self.assertIn("    - ![图](../assets/x/image.png)", lines)

	def test_slide_without_image_keeps_text(self):
		doc = ParsedDocument(title="PPT", blocks=[Block("slide", slide_no=1, quote=["只有文字"])])
		self.assertIn("> 只有文字", render_document(doc))
		self.assertIn("> 只有文字", render_tine(doc))


if __name__ == "__main__":
	unittest.main()
