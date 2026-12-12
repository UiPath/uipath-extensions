import json
from pathlib import Path

import main
import pytest


def fake(answer):
    async def ask(*_args):
        return answer

    return ask


async def run(monkeypatch, answer, fields):
    monkeypatch.setattr(main, "ask_model", fake(answer))
    return await main.graph.ainvoke({"text": "Ada, 36, lives in Lima", "fields": fields})


async def result(monkeypatch, answer, fields):
    out = await run(monkeypatch, answer, fields)
    return json.loads(out["json_result"])


async def test_returns_the_requested_fields(monkeypatch):
    out = await result(monkeypatch, '{"name": "Ada", "age": 36}', ["name", "age"])
    assert out == {"name": "Ada", "age": 36}


async def test_output_is_a_json_string(monkeypatch):
    out = await run(monkeypatch, '{"name": "Ada"}', ["name"])
    assert out == {"json_result": '{"name": "Ada"}'}


async def test_absent_field_becomes_null(monkeypatch):
    out = await result(monkeypatch, '{"name": "Ada"}', ["name", "city"])
    assert out == {"name": "Ada", "city": None}


async def test_extra_key_is_dropped(monkeypatch):
    out = await result(monkeypatch, '{"name": "Ada", "mood": "happy"}', ["name"])
    assert out == {"name": "Ada"}


async def test_keys_follow_the_requested_order(monkeypatch):
    out = await run(monkeypatch, '{"b": 2, "a": 1}', ["a", "b"])
    assert out == {"json_result": '{"a": 1, "b": 2}'}


async def test_key_match_is_exact(monkeypatch):
    out = await result(monkeypatch, '{"Name": "Ada"}', ["name"])
    assert out == {"name": None}


async def test_fenced_json_is_unwrapped(monkeypatch):
    out = await result(monkeypatch, '```json\n{"name": "Ada"}\n```', ["name"])
    assert out == {"name": "Ada"}


async def test_fence_without_language_is_unwrapped(monkeypatch):
    out = await result(monkeypatch, '```\n{"name": "Ada"}\n```', ["name"])
    assert out == {"name": "Ada"}


async def test_surrounding_whitespace_is_ignored(monkeypatch):
    out = await result(monkeypatch, '  \n{"name": "Ada"}\n ', ["name"])
    assert out == {"name": "Ada"}


async def test_non_ascii_is_kept_as_written(monkeypatch):
    out = await run(monkeypatch, '{"city": "São Paulo"}', ["city"])
    assert out == {"json_result": '{"city": "São Paulo"}'}


@pytest.mark.parametrize(
    "answer",
    [
        "I cannot help with that.",
        "",
        "   ",
        '{"name": "Ada"',
        'Here you go: {"name": "Ada"}',
    ],
)
async def test_reply_that_is_not_json_raises(monkeypatch, answer):
    with pytest.raises(ValueError, match="not valid JSON"):
        await run(monkeypatch, answer, ["name"])


@pytest.mark.parametrize("answer", ['["Ada"]', '"Ada"', "36", "null", "true"])
async def test_json_that_is_not_an_object_raises(monkeypatch, answer):
    with pytest.raises(ValueError, match="not a JSON object"):
        await run(monkeypatch, answer, ["name"])


@pytest.mark.parametrize(
    "answer",
    [
        '{"v": NaN}',
        '{"v": Infinity}',
        '{"v": -Infinity}',
        '{"v": 1e999}',
        '{"v": -1e999}',
        '{"v": {"a": [1, NaN]}}',
    ],
)
async def test_non_finite_number_raises(monkeypatch, answer):
    with pytest.raises(ValueError, match="not valid JSON"):
        await run(monkeypatch, answer, ["v"])


async def test_non_finite_number_in_a_dropped_field_is_ignored(monkeypatch):
    out = await result(monkeypatch, '{"name": "Ada", "other": NaN}', ["name"])
    assert out == {"name": "Ada"}


async def test_empty_fields_raises(monkeypatch):
    with pytest.raises(ValueError):
        await run(monkeypatch, "{}", [])


@pytest.mark.parametrize(
    "state",
    [
        {"text": "a" * (main.MAX_TEXT_CHARS + 1), "fields": ["name"]},
        {"text": "a", "fields": ["name"] * (main.MAX_FIELDS + 1)},
        {"text": "a", "fields": ["n" * (main.MAX_FIELD_CHARS + 1)]},
        {"text": "a", "fields": [""]},
    ],
)
async def test_input_over_the_cap_is_rejected_before_any_model_call(monkeypatch, state):
    calls = []

    async def ask(*_args):
        calls.append(1)
        return "{}"

    monkeypatch.setattr(main, "ask_model", ask)
    with pytest.raises(ValueError):
        await main.graph.ainvoke(state)
    assert calls == []


async def test_model_reply_is_capped(monkeypatch):
    seen = {}

    class Fake:
        def __init__(self, **kwargs):
            seen.update(kwargs)

        async def ainvoke(self, _messages):
            class Reply:
                content = "{}"

            return Reply()

    monkeypatch.setattr(main, "UiPathAzureChatOpenAI", Fake)
    assert await main.ask_model("x", ["a"]) == "{}"
    assert seen["max_tokens"] == main.MAX_REPLY_TOKENS


def test_every_field_has_its_description_in_the_entry_point():
    entry = json.loads(Path(main.__file__).with_name("entry-points.json").read_text())["entryPoints"][0]
    for side, model in (("input", main.GraphInput), ("output", main.GraphOutput)):
        for name, field in model.model_fields.items():
            assert field.description, name
            assert entry[side]["properties"][name].get("description") == field.description

@pytest.mark.parametrize("fields", [["name", "name"], [" "]])
def test_rejects_duplicate_and_blank_field_names(fields):
    with pytest.raises(ValueError, match="Field names"):
        main.GraphInput(text="Ada", fields=fields)
