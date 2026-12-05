import unittest
import xml.etree.ElementTree as ET

from word2md.omml import omml_to_latex

M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def parse(inner: str) -> ET.Element:
	return ET.fromstring(f'<m:oMath xmlns:m="{M}" xmlns:w="{W}">{inner}</m:oMath>')


class OmmlTests(unittest.TestCase):
	def test_fraction_and_subscript(self):
		el = parse(
			"<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num>"
			"<m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>"
		)
		self.assertEqual(omml_to_latex(el), r"\frac{a}{b}")

	def test_run_text_is_kept(self):
		el = parse("<m:r><m:t>C=A+B</m:t></m:r>")
		self.assertIn("C=A+B", omml_to_latex(el))


if __name__ == "__main__":
	unittest.main()
