import json
from pathlib import Path

from main import MAX_MARKDOWN_CHARS, ConvertIn, convert


def test_fixtures_match():
    for path in sorted(Path(__file__).parent.glob("fixtures/*.json")):
        if path.name.endswith(".fault.json"):
            continue
        case = json.loads(path.read_text())
        assert convert(ConvertIn(**case["input"])).model_dump() == case["output"], path.name


def test_drops_data_and_vbscript_links():
    html = convert(ConvertIn(markdown="[a](data:text/html,x) [b](vbscript:x)")).html
    assert "href" not in html


def test_keeps_https_links():
    html = convert(ConvertIn(markdown="[docs](https://example.com)")).html
    assert html == '<p><a href="https://example.com">docs</a></p>\n'


def test_empty_markdown_gives_empty_html():
    assert convert(ConvertIn(markdown="")).html == ""


def test_rejects_markdown_over_the_cap():
    try:
        convert(ConvertIn(markdown="a" * (MAX_MARKDOWN_CHARS + 1)))
    except ValueError as error:
        assert "Split it first" in str(error)
    else:
        raise AssertionError("expected ValueError")


if __name__ == "__main__":
    test_fixtures_match()
    test_drops_data_and_vbscript_links()
    test_keeps_https_links()
    test_empty_markdown_gives_empty_html()
    test_rejects_markdown_over_the_cap()
    print("ok")
