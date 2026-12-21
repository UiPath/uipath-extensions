import json
from pathlib import Path

from main import ScoreIn, _label, score

FIXTURES = ("negative-ticket", "neutral-statement", "positive-review", "by-sentence")


def check_fixture(name: str) -> None:
    path = Path(__file__).with_name("fixtures") / f"{name}.json"
    fixture = json.loads(path.read_text(encoding="utf-8"))
    actual = score(ScoreIn.model_validate(fixture["input"])).model_dump()
    assert actual == fixture["output"], name


def check_rejected(text: str, reason: str) -> None:
    try:
        score(ScoreIn(text=text))
    except ValueError as error:
        assert reason in str(error), error
    else:
        raise AssertionError(f"expected rejection for {reason}")


if __name__ == "__main__":
    for fixture_name in FIXTURES:
        check_fixture(fixture_name)
    assert _label(-0.05) == "negative"
    assert _label(-0.0499) == "neutral"
    assert _label(0.0499) == "neutral"
    assert _label(0.05) == "positive"
    check_rejected("  ", "text is empty")
    check_rejected("x" * 20_001, "more than 20000")
