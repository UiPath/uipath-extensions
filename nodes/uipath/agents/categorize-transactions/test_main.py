import asyncio
import json
from typing import Any

import pytest
from pydantic import ValidationError

import main

CATEGORIES = [
    {"id": "6400", "name": "Meals", "hint": "restaurants and coffee"},
    {"id": "6520", "name": "Ground Transport"},
    {"id": "6100", "name": "Software Subscriptions"},
]
CSV = "id,date,description,amount\nt1,2026-11-01,SQ *BLUE BOTTLE COFFEE,-4.50\nt2,2026-11-02,UBER *TRIP,-23.40"


def reply(*rows, logprobs=None):
    return main.Reply("\n".join(rows), logprobs or [])


class Calls(list):
    """Recorded model calls, plus (is call A, seed) per call in seeds."""

    def __init__(self):
        super().__init__()
        self.seeds = []


def script(monkeypatch, primary, *checks):
    """Call A returns primary; the check passes return checks in order. Records each call."""
    calls = Calls()
    seeds = calls.seeds
    queue = list(checks)

    async def ask(messages, temperature, with_logprobs, seed):
        calls.append((messages, temperature, with_logprobs))
        seeds.append((with_logprobs, seed))
        if with_logprobs:
            return primary.pop(0) if isinstance(primary, list) else primary
        item = queue.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    monkeypatch.setattr(main, "ask_model", ask)
    return calls


async def invoke(state: Any) -> Any:
    """Send a plain dict, as Flow does; the graph validates it into GraphInput."""
    return await main.graph.ainvoke(state)


async def run(**state):
    state.setdefault("transactions", CSV)
    state.setdefault("categories", CATEGORIES)
    state.setdefault("min_margin", 0)
    state.setdefault("check_passes", 2)
    out = main.GraphOutput.model_validate(await invoke(state))
    rows = json.loads(out.json_result)
    assert out.line_count == len(rows)
    assert out.review_count == sum(row["needs_review"] for row in rows)
    return rows


AGREE = reply("1|Meals", "2|Ground Transport")


async def test_lines_agreed_by_every_pass_are_not_flagged(monkeypatch):
    calls = script(
        monkeypatch,
        reply("1|Meals|coffee shop", "2|Ground Transport|ride"),
        AGREE,
        AGREE,
    )
    rows = await run()
    assert rows == [
        {
            "id": "t1",
            "category_id": "6400",
            "category": "Meals",
            "source": "model",
            "needs_review": False,
            "signals": [],
            "margin": None,
            "reason": "coffee shop",
        },
        {
            "id": "t2",
            "category_id": "6520",
            "category": "Ground Transport",
            "source": "model",
            "needs_review": False,
            "signals": [],
            "margin": None,
            "reason": "ride",
        },
    ]
    temperatures = sorted(temperature for _, temperature, _ in calls)
    assert temperatures == [0.0, main.CHECK_TEMPERATURE, main.CHECK_TEMPERATURE]


async def test_a_check_that_disagrees_flags_only_that_line(monkeypatch):
    script(
        monkeypatch,
        reply("1|Meals|x", "2|Ground Transport|y"),
        AGREE,
        reply("1|Meals", "2|Meals"),
    )
    rows = await run()
    assert [row["signals"] for row in rows] == [[], [main.SIGNAL_DISAGREE]]
    assert rows[1]["category_id"] == "6520"


async def test_name_is_snapped_ignoring_case_and_spaces(monkeypatch):
    script(monkeypatch, reply("1| meals |x", "2|ground   transport|y"), AGREE, AGREE)
    rows = await run()
    assert [row["category_id"] for row in rows] == ["6400", "6520"]


@pytest.mark.parametrize("answer", ["1|Meal|x", "1|Travel|x", "1||x"])
async def test_a_name_outside_the_list_is_null_and_flagged(monkeypatch, answer):
    script(monkeypatch, reply(answer, "2|Ground Transport|y"), AGREE, AGREE)
    rows = await run()
    assert rows[0]["category_id"] is None and rows[0]["category"] is None
    assert rows[0]["signals"] == [main.SIGNAL_INVALID]


async def test_a_line_missing_from_call_a_is_flagged(monkeypatch):
    script(monkeypatch, reply("2|Ground Transport|y"), AGREE, AGREE)
    rows = await run()
    assert rows[0]["signals"] == [main.SIGNAL_INVALID]
    assert rows[1]["signals"] == []


async def test_out_of_range_and_repeated_numbers_are_ignored(monkeypatch):
    script(
        monkeypatch,
        reply(
            "1|Meals|x",
            "1|Software Subscriptions|dup",
            "9|Meals|z",
            "2|Ground Transport|y",
        ),
        AGREE,
        AGREE,
    )
    rows = await run()
    assert [row["category_id"] for row in rows] == ["6400", "6520"]


async def test_a_reply_with_no_row_is_retried_without_feeding_it_back(monkeypatch):
    calls = script(
        monkeypatch,
        [reply("SECRET nonsense"), reply("1|Meals|x", "2|Ground Transport|y")],
        AGREE,
        AGREE,
    )
    rows = await run()
    assert rows[0]["category_id"] == "6400"
    primary_calls = [messages for messages, _, logprobs in calls if logprobs]
    assert len(primary_calls) == 2
    assert "SECRET" not in "".join(m.content for m in primary_calls[1])


async def test_call_a_gives_up_after_the_attempt_limit(monkeypatch):
    script(monkeypatch, [reply("no"), reply("no")], AGREE, AGREE)
    with pytest.raises(ValueError, match="no usable answer"):
        await run()


async def test_a_failing_check_flags_lines_but_never_fails_the_job(monkeypatch):
    script(
        monkeypatch,
        reply("1|Meals|x", "2|Ground Transport|y"),
        AGREE,
        RuntimeError("gateway down"),
    )
    rows = await run()
    assert [row["signals"] for row in rows] == [[main.SIGNAL_UNAVAILABLE]] * 2
    assert [row["category_id"] for row in rows] == ["6400", "6520"]


async def test_a_check_past_the_deadline_flags_lines(monkeypatch):
    async def ask(_messages, _temperature, with_logprobs, _seed):
        if not with_logprobs:
            await asyncio.sleep(10)
        return reply("1|Meals|x", "2|Ground Transport|y")

    monkeypatch.setattr(main, "ask_model", ask)
    monkeypatch.setattr(main, "MODEL_TIMEOUT_SECONDS", 0.05)
    rows = await run()
    assert [row["signals"] for row in rows] == [[main.SIGNAL_UNAVAILABLE]] * 2


async def test_a_check_missing_a_line_flags_that_line(monkeypatch):
    script(
        monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"), AGREE, reply("1|Meals")
    )
    rows = await run()
    assert [row["signals"] for row in rows] == [[], [main.SIGNAL_UNAVAILABLE]]


async def test_zero_check_passes_makes_one_call(monkeypatch):
    calls = script(monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"))
    rows = await run(check_passes=0)
    assert len(calls) == 1
    assert all(row["signals"] == [] for row in rows)


async def test_by_default_one_model_call_and_no_check_pass(monkeypatch):
    calls = script(monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"))
    out = await invoke({"transactions": CSV, "categories": CATEGORIES, "min_margin": 0})
    assert len(calls) == 1
    assert main.GraphInput.model_fields["check_passes"].default == 0
    assert json.loads(out["json_result"])[0]["signals"] == []


async def test_check_passes_see_the_same_accounts_in_the_same_order(monkeypatch):
    calls = script(
        monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"), AGREE, AGREE
    )
    await run()
    sent = [json.loads(messages[1].content)["accounts"] for messages, _, _ in calls]
    assert sent[0] == sent[1] == sent[2]
    assert [messages[0].content for messages, _, _ in calls].count(
        main.SYSTEM_CHECK
    ) == 2


def logprob_reply(text, gaps):
    """Tokens of one character each; a character listed in gaps has that gap to its runner-up."""
    tokens = []
    for char in text:
        gap = gaps.get(char, 20.0)
        tokens.append(
            {
                "token": char,
                "logprob": 0.0,
                "top_logprobs": [
                    {"token": char, "logprob": 0.0},
                    {"token": "?", "logprob": -gap},
                ],
            }
        )
    return main.Reply(text, tokens)


async def test_margin_is_the_smallest_gap_over_the_account_name(monkeypatch):
    # "M" sits in the name of line 1 and in the reason of line 2; only the name counts.
    primary = logprob_reply(
        "1|Meals|x\n2|Ground Transport|My", {"e": 1.5, "y": 0.1, "M": 9.0}
    )
    script(monkeypatch, primary, AGREE, AGREE)
    rows = await run(min_margin=2.0)
    assert rows[0]["margin"] == 1.5
    assert rows[0]["signals"] == [main.SIGNAL_LOW_MARGIN]
    assert rows[1]["margin"] == 20.0
    assert rows[1]["signals"] == []


async def test_margin_check_is_off_at_zero(monkeypatch):
    script(
        monkeypatch,
        logprob_reply("1|Meals|x\n2|Ground Transport|y", {"e": 0.1}),
        AGREE,
        AGREE,
    )
    rows = await run(min_margin=0)
    assert rows[0]["signals"] == []


async def test_missing_logprobs_flag_low_margin_when_the_check_is_on(monkeypatch):
    script(monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"), AGREE, AGREE)
    rows = await run(min_margin=1.0)
    assert all(
        row["signals"] == [main.SIGNAL_LOW_MARGIN] and row["margin"] is None
        for row in rows
    )


def test_tokens_that_do_not_spell_the_text_give_no_margin():
    bad = main.Reply("1|Meals|x", [{"token": "2|", "top_logprobs": []}])
    picks = main.parse_pass(bad, 1, [main.Category(**c) for c in CATEGORIES]).picks
    assert picks[1].margin is None and picks[1].index == 0


@pytest.mark.parametrize("amount", ["", "five", "NaN", "Infinity"])
def test_invalid_amount_is_rejected_before_payee_classification(amount):
    with pytest.raises(ValueError, match='transactions line "t1" has an invalid amount'):
        main.GraphInput.model_validate(
            state_with(
                transactions=f"id,description,amount\nt1,UBER,{amount}",
                payee_rules=[{"match": "uber", "category_id": "6520"}],
            )
        )


async def test_payee_rule_sets_the_account_and_flags_a_model_mismatch(monkeypatch):
    script(monkeypatch, reply("1|Meals|x", "2|Meals|y"), AGREE, AGREE)
    rules = [
        {"match": "uber", "category_id": "6520"},
        {"match": "blue bottle", "category_id": "6400"},
    ]
    rows = await run(payee_rules=rules)
    assert rows[0]["source"] == "rule" and rows[0]["signals"] == []
    assert rows[0]["reason"] == 'payee rule "blue bottle"'
    assert rows[1]["category_id"] == "6520" and rows[1]["source"] == "rule"
    assert rows[1]["signals"] == [main.SIGNAL_RULE_MISMATCH]


async def test_first_matching_rule_wins(monkeypatch):
    script(monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"), AGREE, AGREE)
    rules = [
        {"match": "uber trip", "category_id": "6520"},
        {"match": "uber", "category_id": "6100"},
    ]
    rows = await run(payee_rules=rules)
    assert rows[1]["category_id"] == "6520"


@pytest.mark.parametrize(
    ("description", "expected"),
    [
        ("SQ *BLUE BOTTLE COFFEE OAKLAND CA", "blue bottle coffee oakland ca"),
        ("TST* NOPA #1234 SAN FRANCISCO", "nopa san francisco"),
        ("POS PURCHASE WEWORK #9821", "wework"),
        ("APPLE.COM/BILL 866-712-7753", "apple com bill"),
        ("7-ELEVEN 23451", "eleven"),
        ("CAFÉ NERO #12 LONDON", "cafe nero london"),
        ("Bäckerei Müller GmbH", "backerei muller gmbh"),
        ("ＳＴＡＲＢＵＣＫＳ", "starbucks"),
        ("星巴克 上海 0021", "星巴克 上海"),
        ("Café_Rouge", "cafe rouge"),
    ],
)
def test_normalize_strips_prefixes_numbers_and_punctuation(description, expected):
    assert main.normalize(description) == expected


@pytest.mark.parametrize(
    ("match", "description", "hit"),
    [
        ("WeWork", "WEWORK #9821 NEW YORK NY", True),
        ("blue bottle", "SQ *BLUE BOTTLE COFFEE", True),
        ("uber", "UBER *EATS PENDING", True),
        ("art", "SMART FINAL #12", False),
        ("stripe transfer", "STRIPE FEE INV-2026-11", False),
        ("cafe nero", "SQ *CAFÉ NERO #12 LONDON", True),
        ("Café Nero", "CAFE NERO 0042", True),
        ("星巴克", "星巴克 上海 0021", True),
        ("Яндекс Такси", "ЯНДЕКС ТАКСИ МОСКВА", True),
        ("Shell", "SHELL12345", True),
        ("Nopa San Francisco", "TST* NOPA #1234 SAN FRANCISCO", True),
        ("3M", "3M COMPANY", True),
        ("3M", "H&M STORE 22", False),
        ("7-Eleven", "7-ELEVEN 23451", True),
        ("7-Eleven", "ELEVEN MADISON PARK", False),
        ("Card Factory", "POS CARD FACTORY 0123", True),
        ("Card Factory", "THE OLD FACTORY PUB", False),
        ("Card Factory London", "CARD FACTORY 0123 LONDON", True),
        ("3M Supplies", "DEBIT 3M CARD SUPPLIES", True),
        ("WeWork #9821", "WEWORK 9821 NEW YORK", True),
        ("WeWork #9821", "WEWORK #77", False),
        ("星巴克 12", "星巴克 0012 上海", False),
        ("星巴克 12", "星巴克 123", False),
        ("星巴克 12", "星巴克 12 上海", True),
        ("Card Factory", "CARD PURCHASE FACTORY OUTLET", False),
        ("Pos Malaysia", "POS DEBIT MALAYSIA AIRLINES", False),
        ("3M", "GARAGE 3 1200 M ST WASHINGTON", False),
        ("3M Supplies", "3M #3 SUPPLIES", True),
        ("Studio 54", "STUDIO 12 54 MAIN ST", False),
        ("Studio 54", "STUDIO 54 MAIN ST", True),
        ("Nopa San Francisco", "NOPA MARKET SAN FRANCISCO", False),
        # Known limits: the words alone cannot tell these payees apart.
        ("Card Factory", "DEBIT CARD FACTORY OUTLET", True),
        ("3M", "GARAGE 3 M ST WASHINGTON", True),
    ],
)
def test_rules_match_whole_words(match, description, hit):
    rule = main.PayeeRule(match=match, category_id="x")
    assert (main.rule_for(description, [rule]) is rule) is hit


async def test_extra_columns_reach_the_model_and_ids_stay_out(monkeypatch):
    calls = script(monkeypatch, reply("1|Meals|x"), reply("1|Meals"), reply("1|Meals"))
    rows = await run(
        transactions='id,description,amount,memo\nabc-1,"CAFÉ, ROME",-3,"client: Acme"'
    )
    sent = json.loads(calls[0][0][1].content)
    assert sent["transactions"] == [
        {
            "number": 1,
            "description": "CAFÉ, ROME",
            "amount": "-3",
            "memo": "client: Acme",
        }
    ]
    assert "CAFÉ" in calls[0][0][1].content
    assert calls[0][0][0].content == main.SYSTEM_PRIMARY
    assert rows[0]["id"] == "abc-1"


def state_with(**overrides):
    return {"transactions": CSV, "categories": CATEGORIES, **overrides}


@pytest.mark.parametrize(
    "state",
    [
        state_with(transactions="   "),
        state_with(transactions="id,description\nt1,x"),
        state_with(transactions="id,description,amount"),
        state_with(transactions="id,description,amount\nt1,x,1\nt1,y,2"),
        state_with(transactions="id,description,amount\n,x,1"),
        state_with(transactions="id,description,amount\nt1,,1"),
        state_with(transactions="id,description,amount\nt1,x"),
        state_with(transactions="id,id,description,amount\nt1,t2,x,1"),
        state_with(
            transactions="id,description,amount\n"
            + "\n".join(f"t{n},x,1" for n in range(main.MAX_LINES + 1))
        ),
        state_with(transactions='id,description,amount\nt1,"unclosed,1'),
        state_with(categories=CATEGORIES[:1]),
        state_with(categories=[*CATEGORIES, {"id": "6400", "name": "Other"}]),
        state_with(categories=[*CATEGORIES, {"id": "9", "name": "MEALS"}]),
        state_with(categories=[*CATEGORIES, {"id": "9", "name": "A|B"}]),
        state_with(categories=[*CATEGORIES, {"id": "9", "name": "   "}]),
        state_with(payee_rules=[{"match": "uber", "category_id": "9999"}]),
        state_with(payee_rules=[{"match": "#123", "category_id": "6400"}]),
        state_with(check_passes=3),
        state_with(min_margin=-1),
        state_with(
            transactions="id,description,amount\n"
            + "\n".join(f"t{n},{'x' * 120},1" for n in range(90))
        ),
    ],
)
async def test_invalid_input_is_rejected_before_any_model_call(monkeypatch, state):
    calls = script(monkeypatch, reply())
    with pytest.raises(ValidationError):
        await invoke(state)
    assert calls == []


def test_fifty_lines_and_fifty_accounts_fit_the_input_cap():
    rows = "\n".join(
        f"t{n:03d},2026-11-03,AMZN Mktp US*2K4LL9 AMZN.COM/BILLWA,-23.47"
        for n in range(50)
    )
    categories = [
        {"id": f"{6000 + n}", "name": f"Expense account {n}"} for n in range(50)
    ]
    state = main.GraphInput.model_validate(
        {
            "transactions": "id,date,description,amount\n" + rows,
            "categories": categories,
        }
    )
    assert len(state.model_dump_json()) <= main.MAX_INPUT_CHARS


async def test_ask_model_pins_the_model_seed_and_logprobs(monkeypatch):
    seen = {}

    class Fake:
        def __init__(self, **kwargs):
            seen.update(kwargs)

        async def ainvoke(self, _messages):
            class Out:
                content = "1|Meals|x"

                def __init__(self):
                    self.response_metadata = {
                        "logprobs": {
                            "content": [{"token": "1|Meals|x", "top_logprobs": []}]
                        }
                    }

            return Out()

    monkeypatch.setattr(main, "UiPathAzureChatOpenAI", Fake)
    got = await main.ask_model([], 0.0, True, main.SEED)
    assert seen["model"] == "gpt-4.1-mini-2025-04-14"
    assert (
        seen["seed"] == main.SEED
        and seen["max_completion_tokens"] == main.MAX_REPLY_TOKENS
        and seen["temperature"] == 0.0
    )
    assert seen["logprobs"] is True and seen["top_logprobs"] == main.TOP_LOGPROBS
    assert got.text == "1|Meals|x" and len(got.logprobs) == 1
    seen.clear()
    got = await main.ask_model([], 1.0, False, main.SEED + 2)
    assert "logprobs" not in seen and got.logprobs == []


async def test_model_call_has_a_deadline(monkeypatch):
    class Slow:
        def __init__(self, **kwargs):
            pass

        async def ainvoke(self, _messages):
            await asyncio.sleep(10)

    monkeypatch.setattr(main, "UiPathAzureChatOpenAI", Slow)
    monkeypatch.setattr(main, "MODEL_TIMEOUT_SECONDS", 0.01)
    with pytest.raises(asyncio.TimeoutError):
        await main.ask_model([], 0.0, True, main.SEED)


async def test_an_accented_payee_rule_applies_end_to_end(monkeypatch):
    script(
        monkeypatch, reply("1|Ground Transport|x"), reply("1|Meals"), reply("1|Meals")
    )
    rows = await run(
        transactions="id,description,amount\nt1,SQ *CAFÉ NERO #12 LONDON,-3.20",
        payee_rules=[{"match": "Café Nero", "category_id": "6400"}],
    )
    assert rows[0]["category_id"] == "6400" and rows[0]["source"] == "rule"
    assert rows[0]["signals"] == [main.SIGNAL_RULE_MISMATCH]


async def test_a_byte_order_mark_does_not_hide_the_header(monkeypatch):
    script(monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"), AGREE, AGREE)
    rows = await run(transactions="﻿" + CSV)
    assert [row["id"] for row in rows] == ["t1", "t2"]


@pytest.mark.parametrize(
    ("text", "line"),
    [
        ("id,description,amount\n\n\nt1,x,1\nt2,y", 5),
        ("\n\nid,description,amount\nt1,x,1\n,y,2", 5),
        ('id,description,amount\nt1,"two\nlines",1\n\nt2,y', 5),
    ],
)
def test_errors_name_the_line_the_caller_sees(text, line):
    with pytest.raises(ValueError, match=f"line {line} "):
        main.parse_transactions(text)


async def test_each_pass_sends_its_own_seed(monkeypatch):
    calls = script(
        monkeypatch, reply("1|Meals|x", "2|Ground Transport|y"), AGREE, AGREE
    )
    await run()
    primary = [seed for is_a, seed in calls.seeds if is_a]
    checks = [seed for is_a, seed in calls.seeds if not is_a]
    assert primary == [main.SEED]
    assert sorted(checks) == [main.SEED + 1, main.SEED + 2]


async def test_a_retried_call_keeps_its_seed(monkeypatch):
    calls = script(
        monkeypatch,
        [reply("no"), reply("1|Meals|x", "2|Ground Transport|y")],
        AGREE,
        AGREE,
    )
    await run()
    assert [seed for is_a, seed in calls.seeds if is_a] == [main.SEED, main.SEED]


@pytest.mark.parametrize(
    ("match", "description", "hit"),
    [
        ("星巴克", "星巴克咖啡 上海 0021", True),
        ("星巴克咖啡", "上海星巴克咖啡店", True),
        ("瑞幸", "星巴克咖啡 上海", False),
        ("スターバックス", "スターバックスコーヒー 渋谷店", True),
        ("ｽﾀｰﾊﾞｯｸｽ", "スターバックスコーヒー", True),
        ("스타벅스", "스타벅스코리아 강남점", True),
        ("이마트", "스타벅스코리아", False),
        ("art", "SMART FINAL", False),
    ],
)
def test_unspaced_scripts_match_inside_words_others_only_whole_words(
    match, description, hit
):
    rule = main.PayeeRule(match=match, category_id="x")
    assert (main.rule_for(description, [rule]) is rule) is hit


@pytest.mark.parametrize(
    ("match", "description", "hit"),
    [
        ("カス", "東京ガス 0012", False),
        ("ガス", "東京ガス 0012", True),
        ("ｶﾞｽ", "東京ガス 0012", True),
        ("ｽﾀｰﾊﾞｯｸｽ", "スターバックス 渋谷店", True),
        ("パン", "バンダイ", False),
        ("가", "각 상점", False),
        ("각", "각 상점", True),
        ("CAFÉ NERO", "cafe nero 12", True),
        ("cafe nero", "SQ *CAFÉ NERO #12", True),
    ],
)
def test_voicing_marks_and_hangul_syllables_stay_distinct(match, description, hit):
    rule = main.PayeeRule(match=match, category_id="x")
    assert (main.rule_for(description, [rule]) is rule) is hit


def test_a_column_named_number_is_rejected():
    with pytest.raises(ValueError, match='column named "number"'):
        main.parse_transactions(
            "id,description,amount,number\nt1,UBER,-3,999\nt2,CAFE,-4,1"
        )


@pytest.mark.parametrize(
    "text",
    [
        'id,description,amount\nt1,1,"UNCLOSED\nt2,2,x\nt3,3,y',
        'id,amount,description\nt1,1,"UNCLOSED\nt2,2,x\nt3,3,y',
    ],
)
def test_an_unclosed_quote_is_an_error_not_swallowed_rows(text):
    with pytest.raises(ValueError, match="not valid CSV"):
        main.parse_transactions(text)


def test_margin_counts_the_token_that_ends_a_shorter_name():
    # "Travel" then "|" (gap 0.1 to " Expenses"): the choice to stop the name was close.
    tokens = [("1", 20.0), ("|", 20.0), ("Travel", 20.0), ("|", 0.1), ("trip", 20.0)]
    reply_ = main.Reply(
        "1|Travel|trip",
        [
            {
                "token": t,
                "logprob": 0.0,
                "top_logprobs": [
                    {"token": t, "logprob": 0.0},
                    {"token": "?", "logprob": -g},
                ],
            }
            for t, g in tokens
        ],
    )
    categories = [
        main.Category(id="1", name="Travel"),
        main.Category(id="2", name="Travel Expenses"),
    ]
    assert main.parse_pass(reply_, 1, categories).picks[1].margin == 0.1


def test_a_full_width_card_prefix_is_stripped():
    assert main.normalize("ＳＱ ＊WEWORK") == main.normalize("SQ *WEWORK") == "wework"
