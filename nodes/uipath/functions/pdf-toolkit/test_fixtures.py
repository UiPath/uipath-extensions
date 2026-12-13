import base64
import io
import json
import unittest
from pathlib import Path

from pypdf import PdfReader

from main import PdfIn, pdf


def page_contents(encoded_pdf: str) -> list[tuple[str, int]]:
    reader = PdfReader(io.BytesIO(base64.b64decode(encoded_pdf, validate=True)))
    return [(page.extract_text(), page.rotation) for page in reader.pages]


class PdfFixtures(unittest.TestCase):
    def check_fixture(self, name: str) -> None:
        fixtures = Path(__file__).with_name("fixtures")
        fixture = json.loads((fixtures / f"{name}.json").read_text(encoding="utf-8"))
        expected = fixture["output"]
        actual = pdf(PdfIn.model_validate(fixture["input"])).model_dump()
        expected_file = expected.pop("file")
        actual_file = actual.pop("file")
        self.assertEqual(actual, expected)
        if expected_file:
            self.assertEqual(page_contents(actual_file), page_contents(expected_file))
        else:
            self.assertEqual(actual_file, "")

    def test_info(self) -> None:
        self.check_fixture("info")

    def test_extract_text_page_range(self) -> None:
        self.check_fixture("extract-text-page-range")

    def test_select_pages(self) -> None:
        self.check_fixture("select-pages")

    def test_merge(self) -> None:
        self.check_fixture("merge")

    def test_rotate(self) -> None:
        self.check_fixture("rotate")


if __name__ == "__main__":
    unittest.main()
