import re

from pydantic import BaseModel, Field
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

# VADER's negation scan is quadratic: repeated "not good" takes about 0.6 s at this cap and 13 s at 100,000.
MAX_TEXT_CHARS = 20_000
MAX_SENTENCES = 2_000
# VADER's own thresholds for the compound score.
POSITIVE_AT = 0.05
NEGATIVE_AT = -0.05
SENTENCE_END = re.compile(r"(?<=[.!?])\s+|(?<=[!?])(?=[A-Z])")
TITLE = re.compile(r"\b(?:Mr|Mrs|Ms|Dr|Prof)\.$")
# Treat a lowercase continuation as part of a dotted abbreviation or name suffix.
CONTINUATION = re.compile(r"\b(?:(?:Sr|Jr)\.|(?:[A-Za-z]{1,2}\.){2})$", re.IGNORECASE)
# TITLE and CONTINUATION match at most 6 characters, and \b reads one more.
MAX_ENDING_CHARS = 7


def _sentence_parts(text: str) -> list[str]:
    parts: list[str] = []
    start = 0
    for boundary in SENTENCE_END.finditer(text):
        part = text[start:boundary.start()].strip()
        ending = part[-MAX_ENDING_CHARS:]
        if not part or TITLE.search(ending):
            continue
        next_start = boundary.end()
        if text[next_start:next_start + 1].islower() and CONTINUATION.search(ending):
            continue
        parts.append(part)
        start = boundary.end()
    tail = text[start:].strip()
    if tail:
        parts.append(tail)
    return parts

_analyzer = SentimentIntensityAnalyzer()


class ScoreIn(BaseModel):
    text: str = Field(description="The English text to score, up to 20,000 characters.")
    bySentence: bool = Field(
        default=False, description="Also score each sentence of the text on its own."
    )


class SentenceScore(BaseModel):
    text: str = Field(description="The sentence.")
    label: str = Field(description="positive, negative or neutral.")
    compound: float = Field(description="The score of the sentence, from -1 to 1.")


class ScoreOut(BaseModel):
    label: str = Field(description="positive, negative or neutral.")
    compound: float = Field(description="The overall score, from -1 (most negative) to 1 (most positive).")
    positive: float = Field(description="The share of the text that is positive, from 0 to 1.")
    neutral: float = Field(description="The share of the text that is neutral, from 0 to 1.")
    negative: float = Field(description="The share of the text that is negative, from 0 to 1.")
    sentences: list[SentenceScore] = Field(
        default=[], description="One entry per sentence, when bySentence is true."
    )


def _label(compound: float) -> str:
    if compound >= POSITIVE_AT:
        return "positive"
    if compound <= NEGATIVE_AT:
        return "negative"
    return "neutral"


def score(input: ScoreIn) -> ScoreOut:
    text = input.text
    if not text.strip():
        raise ValueError("text is empty. Send the text to score.")
    if len(text) > MAX_TEXT_CHARS:
        raise ValueError(
            f"text has {len(text)} characters, more than {MAX_TEXT_CHARS}. Split it first."
        )
    scores = _analyzer.polarity_scores(text)
    sentences: list[SentenceScore] = []
    if input.bySentence:
        parts = _sentence_parts(text)
        if len(parts) > MAX_SENTENCES:
            raise ValueError(
                f"text has {len(parts)} sentences, more than {MAX_SENTENCES}. Split it first."
            )
        for part in parts:
            compound = _analyzer.polarity_scores(part)["compound"]
            sentences.append(SentenceScore(text=part, label=_label(compound), compound=compound))
    return ScoreOut(
        label=_label(scores["compound"]),
        compound=scores["compound"],
        positive=scores["pos"],
        neutral=scores["neu"],
        negative=scores["neg"],
        sentences=sentences,
    )
