import base64
import io
import json
from pathlib import Path

from pypdf import PdfReader

from main import PdfIn, pdf

FIXTURES = ("info", "extract-text-page-range", "select-pages", "merge", "rotate")


def page_contents(encoded_pdf: str) -> list[tuple[str, int]]:
    reader = PdfReader(io.BytesIO(base64.b64decode(encoded_pdf, validate=True)))
    return [(page.extract_text(), page.rotation) for page in reader.pages]


def check_fixture(name: str) -> None:
    path = Path(__file__).with_name("fixtures") / f"{name}.json"
    fixture = json.loads(path.read_text(encoding="utf-8"))
    expected = fixture["output"]
    actual = pdf(PdfIn.model_validate(fixture["input"])).model_dump()
    expected_file = expected.pop("file")
    actual_file = actual.pop("file")
    assert actual == expected, name
    if expected_file:
        assert page_contents(actual_file) == page_contents(expected_file), name
    else:
        assert actual_file == "", name


if __name__ == "__main__":
    for fixture_name in FIXTURES:
        check_fixture(fixture_name)
