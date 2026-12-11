import asyncio
import json
import math

import main
import pytest
from pydantic import ValidationError


def reply(scores, confidence=0.9):
    return json.dumps(
        {
            "criteria": [
                {"name": name, "score": score, "rationale": f"why {name}"}
                for name, score in scores.items()
            ],
            "confidence": confidence,
        }
    )


def script(monkeypatch, *answers):
    """Make the model return the given answers in order, and record each call."""
    calls = []
    queue = list(answers)

    async def ask(messages, temperature):
        calls.append((messages, temperature))
        return queue.pop(0)

    monkeypatch.setattr(main, "ask_model", ask)
    return calls


def crit(name, **fields):
    return {"name": name, "description": f"{name} quality", **fields}


async def run(**state):
    state.setdefault("text", "A short text")
    state.setdefault("threshold", 0.5)
    out = await main.graph.ainvoke(state)
    return main.GraphOutput.model_validate(out).model_dump()


async def test_single_sample_scores_and_passes_the_threshold(monkeypatch):
    script(monkeypatch, reply({"accuracy": 4}, confidence=0.8))
    out = await run(rubric=[crit("accuracy")], threshold=0.75)
    assert out == {
        "criteria": [
            {
                "name": "accuracy",
                "score": 4.0,
                "normalized_score": 0.75,
                "rationale": "why accuracy",
            }
        ],
        "overall_score": 0.75,
        "confidence": 0.8,
        "confidence_basis": "self_reported",
        "verdict": "pass",
    }


async def test_verdict_is_only_pass_or_fail(monkeypatch):
    assert set(main.GraphOutput.model_fields["verdict"].annotation.__args__) == {"pass", "fail"}
    assert main.GraphInput.model_fields["threshold"].is_required()


async def test_overall_is_the_weighted_mean_of_normalized_scores(monkeypatch):
    script(monkeypatch, reply({"a": 5, "b": 1}))
    out = await run(rubric=[crit("a", weight=3), crit("b", weight=1)])
    assert out["overall_score"] == 0.75


async def test_each_criterion_uses_its_own_scale(monkeypatch):
    script(monkeypatch, reply({"a": 5, "b": 0}))
    out = await run(
        rubric=[
            crit("a", scale={"min": 0, "max": 10}),
            crit("b", scale={"min": -1, "max": 1}),
        ]
    )
    assert [c["normalized_score"] for c in out["criteria"]] == [0.5, 0.5]
    assert out["overall_score"] == 0.5


@pytest.mark.parametrize(
    ("threshold", "verdict"), [(0.75, "pass"), (0.7, "pass"), (0.8, "fail")]
)
async def test_threshold_decides_pass_or_fail(monkeypatch, threshold, verdict):
    script(monkeypatch, reply({"accuracy": 4}))
    out = await run(rubric=[crit("accuracy")], threshold=threshold)
    assert out["verdict"] == verdict


async def test_name_is_matched_after_trimming_whitespace(monkeypatch):
    script(
        monkeypatch,
        json.dumps(
            {
                "criteria": [{"name": "  accuracy ", "score": 3, "rationale": "ok"}],
                "confidence": 1,
            }
        ),
    )
    out = await run(rubric=[crit("accuracy")])
    assert out["criteria"][0]["name"] == "accuracy"


async def test_fenced_json_reply_is_accepted(monkeypatch):
    script(monkeypatch, "```json\n" + reply({"accuracy": 3}) + "\n```")
    out = await run(rubric=[crit("accuracy")])
    assert out["criteria"][0]["score"] == 3.0


@pytest.mark.parametrize("bad_name", [[], {}, ["accuracy"], {"a": 1}, 7, None, True])
async def test_non_string_name_is_retried_not_raised(monkeypatch, bad_name):
    bad = json.dumps(
        {
            "criteria": [{"name": bad_name, "score": 3, "rationale": "ok"}],
            "confidence": 0.5,
        }
    )
    calls = script(monkeypatch, bad, reply({"accuracy": 2}))
    out = await run(rubric=[crit("accuracy")])
    assert len(calls) == 2
    assert out["criteria"][0]["score"] == 2.0
    assert "must be a string" in calls[1][0][-1].content


@pytest.mark.parametrize("field", ["score", "confidence"])
async def test_integer_past_the_float_range_is_retried_not_raised(monkeypatch, field):
    huge = "9" * 400
    bad = (
        '{"criteria": [{"name": "accuracy", "score": '
        + (huge if field == "score" else "3")
        + ', "rationale": "ok"}], "confidence": '
        + (huge if field == "confidence" else "0.5")
        + "}"
    )
    calls = script(monkeypatch, bad, reply({"accuracy": 2}))
    out = await run(rubric=[crit("accuracy")])
    assert len(calls) == 2
    assert out["criteria"][0]["score"] == 2.0


@pytest.mark.parametrize(
    "answer",
    [
        "not json",
        "[]",
        '{"criteria": "x", "confidence": 1}',
        '{"criteria": [1], "confidence": 1}',
        reply({"other": 3}),
        reply({"accuracy": 9}),
        reply({"accuracy": 3}, confidence=1.5),
        '{"criteria": [{"name": "accuracy", "score": NaN, "rationale": "ok"}], "confidence": 1}',
        '{"criteria": [{"name": "accuracy", "score": 1e999, "rationale": "ok"}], "confidence": 1}',
        '{"criteria": [{"name": "accuracy", "score": true, "rationale": "ok"}], "confidence": 1}',
        '{"criteria": [{"name": "accuracy", "score": 3, "rationale": " "}], "confidence": 1}',
        '{"criteria": [], "confidence": 1}',
    ],
)
async def test_malformed_reply_is_retried(monkeypatch, answer):
    calls = script(monkeypatch, answer, reply({"accuracy": 3}))
    out = await run(rubric=[crit("accuracy")])
    assert len(calls) == 2
    assert out["criteria"][0]["score"] == 3.0


@pytest.mark.parametrize(
    "answer",
    [
        '{"criteria": [], "confidence": ' + "9" * 5000 + "}",
        "[" * 100_000,
    ],
)
async def test_reply_json_cannot_parse_is_retried_not_raised(monkeypatch, answer):
    calls = script(monkeypatch, answer, reply({"accuracy": 3}))
    out = await run(rubric=[crit("accuracy")])
    assert len(calls) == 2
    assert out["criteria"][0]["score"] == 3.0


async def test_nan_constant_keeps_its_own_message(monkeypatch):
    bad = '{"criteria": [{"name": "accuracy", "score": NaN, "rationale": "ok"}], "confidence": 1}'
    calls = script(monkeypatch, bad, reply({"accuracy": 3}))
    await run(rubric=[crit("accuracy")])
    assert "NaN" in calls[1][0][-1].content


async def test_duplicate_criterion_in_reply_is_retried(monkeypatch):
    twice = json.dumps(
        {
            "criteria": [
                {"name": "accuracy", "score": 3, "rationale": "a"},
                {"name": "accuracy", "score": 4, "rationale": "b"},
            ],
            "confidence": 1,
        }
    )
    calls = script(monkeypatch, twice, reply({"accuracy": 3}))
    await run(rubric=[crit("accuracy")])
    assert len(calls) == 2


async def test_gives_up_after_the_attempt_limit(monkeypatch):
    calls = script(monkeypatch, *["not json"] * main.MAX_ATTEMPTS)
    with pytest.raises(ValueError, match="no valid verdict"):
        await run(rubric=[crit("accuracy")])
    assert len(calls) == main.MAX_ATTEMPTS


async def test_retry_never_feeds_the_bad_reply_back(monkeypatch):
    calls = script(monkeypatch, "SECRET-BAD-REPLY", reply({"accuracy": 3}))
    await run(rubric=[crit("accuracy")])
    assert "SECRET-BAD-REPLY" not in "".join(m.content for m in calls[1][0])


async def test_rationale_is_trimmed_and_capped(monkeypatch):
    long = "x" * (main.MAX_RATIONALE_CHARS + 50)
    script(
        monkeypatch,
        json.dumps(
            {
                "criteria": [
                    {"name": "accuracy", "score": 3, "rationale": f" {long} "}
                ],
                "confidence": 1,
            }
        ),
    )
    out = await run(rubric=[crit("accuracy")])
    assert out["criteria"][0]["rationale"] == "x" * main.MAX_RATIONALE_CHARS


async def test_single_sample_runs_at_temperature_zero(monkeypatch):
    calls = script(monkeypatch, reply({"accuracy": 3}))
    await run(rubric=[crit("accuracy")])
    assert [temperature for _, temperature in calls] == [0.0]


async def test_samples_are_averaged_and_agreement_is_the_confidence(monkeypatch):
    calls = script(
        monkeypatch,
        reply({"accuracy": 1}, confidence=1),
        reply({"accuracy": 5}, confidence=1),
    )
    out = await run(rubric=[crit("accuracy")], samples=2)
    assert {temperature for _, temperature in calls} == {main.SAMPLE_TEMPERATURE}
    assert out["criteria"][0]["score"] == 3.0
    assert out["confidence_basis"] == "agreement"
    assert out["confidence"] == 0.0


async def test_identical_samples_agree_fully(monkeypatch):
    script(monkeypatch, reply({"accuracy": 4}, 0.1), reply({"accuracy": 4}, 0.2))
    out = await run(rubric=[crit("accuracy")], samples=2)
    assert out["confidence"] == 1.0


async def test_rationale_comes_from_the_sample_nearest_the_mean(monkeypatch):
    first = json.dumps(
        {
            "criteria": [{"name": "accuracy", "score": 1, "rationale": "far"}],
            "confidence": 1,
        }
    )
    second = json.dumps(
        {
            "criteria": [{"name": "accuracy", "score": 3, "rationale": "near"}],
            "confidence": 1,
        }
    )
    third = json.dumps(
        {
            "criteria": [{"name": "accuracy", "score": 3, "rationale": "tie"}],
            "confidence": 1,
        }
    )
    script(monkeypatch, first, second, third)
    out = await run(rubric=[crit("accuracy")], samples=3)
    assert out["criteria"][0]["rationale"] == "near"


async def test_one_failing_sample_cancels_the_others(monkeypatch):
    cancelled = []
    started = []

    async def ask(_messages, _temperature):
        started.append(True)
        if len(started) == 1:
            raise RuntimeError("boom")
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    monkeypatch.setattr(main, "ask_model", ask)
    with pytest.raises(RuntimeError, match="boom"):
        await run(rubric=[crit("accuracy")], samples=3)
    await asyncio.sleep(0)
    assert len(cancelled) == 2


async def test_model_call_has_a_deadline(monkeypatch):
    class Slow:
        def __init__(self, **kwargs):
            pass

        async def ainvoke(self, _messages):
            await asyncio.sleep(10)

    monkeypatch.setattr(main, "UiPathAzureChatOpenAI", Slow)
    monkeypatch.setattr(main, "MODEL_TIMEOUT_SECONDS", 0.01)
    with pytest.raises(asyncio.TimeoutError):
        await run(rubric=[crit("accuracy")])


async def test_ask_model_returns_the_reply_text(monkeypatch):
    class Fake:
        def __init__(self, **kwargs):
            assert kwargs["temperature"] == 0.3
            assert kwargs["max_tokens"] == main.MAX_REPLY_TOKENS

        async def ainvoke(self, _messages):
            class Reply:
                content = "hello"

            return Reply()

    monkeypatch.setattr(main, "UiPathAzureChatOpenAI", Fake)
    assert await main.ask_model([], 0.3) == "hello"


async def test_small_scale_score_stays_inside_the_scale(monkeypatch):
    script(monkeypatch, reply({"accuracy": 0.000015}))
    out = await run(rubric=[crit("accuracy", scale={"min": 0.00001, "max": 0.00002})])
    result = out["criteria"][0]
    assert 0.00001 <= result["score"] <= 0.00002
    assert result["score"] == pytest.approx(0.000015, rel=1e-9)
    assert result["normalized_score"] == 0.5


async def test_score_keeps_the_precision_of_a_narrow_offset_scale(monkeypatch):
    script(monkeypatch, reply({"accuracy": 1.00001}))
    out = await run(rubric=[crit("accuracy", scale={"min": 1.00001, "max": 1.00002})])
    assert out["criteria"][0]["score"] == 1.00001
    assert out["criteria"][0]["normalized_score"] == 0.0


async def test_mean_never_leaves_the_scale_through_float_noise(monkeypatch):
    third = 0.1
    script(monkeypatch, *[reply({"accuracy": third})] * 3)
    out = await run(
        rubric=[crit("accuracy", scale={"min": third, "max": third + 0.1})], samples=3
    )
    score = out["criteria"][0]["score"]
    assert third <= score <= third + 0.1


async def test_huge_weights_do_not_collapse_the_shares(monkeypatch):
    script(monkeypatch, reply({"a": 5, "b": 5}))
    out = await run(rubric=[crit("a", weight=1e308), crit("b", weight=1e308)])
    assert out["overall_score"] == 1.0


async def test_huge_weight_still_outweighs_a_small_one(monkeypatch):
    script(monkeypatch, reply({"a": 5, "b": 1}))
    out = await run(rubric=[crit("a", weight=1e308), crit("b", weight=1)])
    assert out["overall_score"] == 1.0


async def test_huge_scores_average_without_overflow(monkeypatch):
    scale = {"min": 0, "max": 1.7e308}
    script(monkeypatch, reply({"a": 1.7e308}), reply({"a": 1.7e308}))
    out = await run(rubric=[crit("a", scale=scale)], samples=2)
    result = out["criteria"][0]
    assert math.isfinite(result["score"])
    assert result["score"] == 1.7e308
    assert out["overall_score"] == 1.0
    assert out["confidence"] == 1.0


async def test_scale_as_wide_as_the_float_range(monkeypatch):
    scale = {"min": -1.7e308, "max": 1.7e308}
    script(monkeypatch, reply({"a": 0}, 0.4), reply({"a": 1.7e308}, 0.4))
    out = await run(rubric=[crit("a", scale=scale)], samples=2)
    result = out["criteria"][0]
    assert math.isfinite(result["score"])
    assert result["normalized_score"] == 0.75
    assert out["overall_score"] == 0.75
    assert out["confidence"] == 0.5


async def test_scale_of_adjacent_subnormal_floats(monkeypatch):
    low, high = 1.5e-323, 2e-323
    script(monkeypatch, reply({"a": low}), reply({"a": high}))
    out = await run(rubric=[crit("a", scale={"min": low, "max": high})], samples=2)
    assert low <= out["criteria"][0]["score"] <= high
    assert 0.0 <= out["overall_score"] <= 1.0


async def test_overall_stays_within_zero_and_one(monkeypatch):
    script(monkeypatch, reply({"a": 5, "b": 5, "c": 5}))
    out = await run(
        rubric=[crit("a", weight=0.1), crit("b", weight=0.2), crit("c", weight=0.7)]
    )
    assert 0.0 <= out["overall_score"] <= 1.0


@pytest.mark.parametrize(
    "state",
    [
        {"text": "   ", "rubric": [crit("a")]},
        {"text": "x", "rubric": []},
        {"text": "x", "rubric": [crit("a")] * 21},
        {"text": "x", "rubric": [crit("a"), crit("a")]},
        {"text": "x", "rubric": [crit("a", scale={"min": 3, "max": 3})]},
        {"text": "x", "rubric": [crit("a", weight=0)]},
        {"text": "x", "rubric": [crit("a", weight=float("inf"))]},
        {"text": "x", "rubric": [crit("   ")]},
        {"text": "x", "rubric": [crit("a")], "threshold": 1.5},
        {"text": "x", "rubric": [crit("a")]},
        {"text": "x", "rubric": [crit("a")], "threshold": None},
        {"text": "x", "rubric": [crit("a")], "threshold": 0.5, "samples": 0},
        {"text": "x", "rubric": [crit("a")], "threshold": 0.5, "samples": main.MAX_SAMPLES + 1},
    ],
)
async def test_invalid_input_is_rejected_before_any_model_call(monkeypatch, state):
    calls = script(monkeypatch)
    with pytest.raises(ValidationError):
        await main.graph.ainvoke(state)
    assert calls == []


async def test_messages_carry_the_rubric_and_keep_unicode_readable(monkeypatch):
    calls = script(monkeypatch, reply({"clareza": 3}))
    await run(text="não sei", rubric=[crit("clareza")])
    system, human = calls[0][0]
    assert system.content == main.SYSTEM
    assert "não sei" in human.content
    assert json.loads(human.content)["rubric"][0]["name"] == "clareza"
