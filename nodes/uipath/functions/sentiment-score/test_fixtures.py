import json
import unittest
from pathlib import Path

from main import ScoreIn, score


class SentimentFixtures(unittest.TestCase):
    def check_fixture(self, name: str) -> None:
        fixtures = Path(__file__).with_name("fixtures")
        fixture = json.loads((fixtures / f"{name}.json").read_text(encoding="utf-8"))
        actual = score(ScoreIn.model_validate(fixture["input"])).model_dump()
        self.assertEqual(actual, fixture["output"])

    def test_negative_ticket(self) -> None:
        self.check_fixture("negative-ticket")

    def test_neutral_statement(self) -> None:
        self.check_fixture("neutral-statement")

    def test_positive_review(self) -> None:
        self.check_fixture("positive-review")

    def test_by_sentence(self) -> None:
        self.check_fixture("by-sentence")


if __name__ == "__main__":
    unittest.main()
