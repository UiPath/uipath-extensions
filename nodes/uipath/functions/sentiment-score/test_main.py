from time import perf_counter

from main import MAX_TEXT_CHARS, ScoreIn, _sentence_parts, score


if __name__ == "__main__":
    out = score(ScoreIn(text="Dr. Smith liked it!That surprised us.", bySentence=True))
    assert [item.text for item in out.sentences] == ["Dr. Smith liked it!", "That surprised us."]

    for first, second in [
        ("The grade is A.", "I hate this."),
        ("I chose option a.", "It was awful."),
        ("It took 20 ms.", "I hated it."),
        ("The Ph.D. student did well.", "She passed."),
        ("I spoke with Smith Jr.", "He agreed."),
        ("Smith Sr. was happy to help.", "She thanked him."),
        ("I live in the U.S.", "It is great."),
        ("I love the U.S.", "Congress is terrible."),
        ("I live on Main St.", "I hate the traffic."),
    ]:
        out = score(ScoreIn(text=f"{first} {second}", bySentence=True))
        assert [item.text for item in out.sentences] == [first, second]

    dotted = "a." * 800 + " "
    dotted += "b.c. d " * ((MAX_TEXT_CHARS - len(dotted)) // 7)
    for text in (dotted, "Mr. " * (MAX_TEXT_CHARS // 4)):
        started = perf_counter()
        _sentence_parts(text)
        assert perf_counter() - started < 0.2, text[:20]
