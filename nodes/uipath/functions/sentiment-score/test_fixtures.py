import json
from pathlib import Path

from main import ScoreIn, score

FIXTURES = ("negative-ticket", "neutral-statement", "positive-review", "by-sentence")


def check_fixture(name: str) -> None:
    path = Path(__file__).with_name("fixtures") / f"{name}.json"
    fixture = json.loads(path.read_text(encoding="utf-8"))
    actual = score(ScoreIn.model_validate(fixture["input"])).model_dump()
    assert actual == fixture["output"], name


if __name__ == "__main__":
    for fixture_name in FIXTURES:
        check_fixture(fixture_name)
