"""Removes extra escapes and wrappers from a BPMN XML string. Deterministic, no external calls."""

from __future__ import annotations

import html
import json
import re

from pydantic import BaseModel, Field
from uipath.tracing import traced

DEFINITIONS_OPEN = re.compile(r"<(?:\w+:)?definitions[\s>]")
DEFINITIONS_CLOSE = re.compile(r"</(?:\w+:)?definitions\s*>")
DOCUMENT_START = re.compile(r"<\?xml|<(?:\w+:)?definitions[\s>]")
CODE_FENCE = re.compile(r"^```[A-Za-z]*\s*\n(.*?)\n?```$", re.S)
BACKSLASH_ESCAPE = re.compile(r'\\(u[0-9a-fA-F]{4}|["\\/bfnrt])')
# The whole document is backslash-escaped: attribute quotes, closing tags or the first "<".
ESCAPED_DOCUMENT = re.compile(r'=\\+"|<\\+/|^\\+u003c', re.I)
SIMPLE_ESCAPES = {"n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f"}
MAX_PASSES = 8


class Input(BaseModel):
    bpmnXml: str = Field(
        description="The BPMN text to clean. It can be JSON-encoded, wrapped in JSON, backslash-escaped, "
        "entity-encoded or inside a code fence."
    )


class Output(BaseModel):
    bpmnXml: str = Field(default="", description="The clean BPMN 2.0 XML.")
    changed: bool = Field(default=False, description="True when the text was changed.")
    steps: list[str] = Field(default_factory=list, description="The cleaning steps, in the order applied.")
    looksLikeBpmn: bool = Field(
        default=False, description="True when the result starts with a tag and has a BPMN definitions element."
    )
    error_type: str = Field(default="", description="Error code. Empty on success.")
    error_message: str = Field(default="", description="Error detail. Empty on success.")


def _find_xml_string(value: object, depth: int = 0) -> str | None:
    """Find the string inside a parsed JSON value that holds the BPMN."""
    if isinstance(value, str):
        return value if "definitions" in value else None
    if depth > 6:
        return None
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
    for item in items:
        found = _find_xml_string(item, depth + 1)
        if found is not None:
            return found
    return None


def _unescape(match: re.Match[str]) -> str:
    seq = match.group(1)
    if seq[0] == "u":
        return chr(int(seq[1:], 16))
    return SIMPLE_ESCAPES.get(seq, seq)


def _one_pass(text: str) -> tuple[str, str] | None:
    """Apply the first cleaning rule that fits. Return the new text and the step name."""
    trimmed = text.lstrip("\ufeff").strip()
    if trimmed != text:
        return trimmed, "trimmed whitespace or byte order mark"

    fence = CODE_FENCE.match(text)
    if fence:
        return fence.group(1), "removed code fence"

    if text.startswith(("{", "[")):
        try:
            inner = _find_xml_string(json.loads(text))
            if inner is not None:
                return inner, "took BPMN out of JSON wrapper"
        except ValueError:
            pass

    if len(text) > 1 and text.startswith('"') and text.endswith('"'):
        try:
            decoded = json.loads(text)
            if isinstance(decoded, str):
                return decoded, "decoded JSON string"
        except ValueError:
            return text[1:-1], "removed surrounding quotes"

    if ESCAPED_DOCUMENT.search(text):
        return BACKSLASH_ESCAPE.sub(_unescape, text), "removed backslash escapes"

    if text.startswith("&lt;"):
        return html.unescape(text), "decoded XML entities"

    if not text.startswith("<"):
        start = DOCUMENT_START.search(text)
        closes = list(DEFINITIONS_CLOSE.finditer(text))
        if start and closes:
            return text[start.start() : closes[-1].end()], "removed text around the BPMN document"
    return None


def clean_bpmn(raw: str) -> Output:
    text = raw
    steps: list[str] = []
    for _ in range(MAX_PASSES):
        result = _one_pass(text)
        if result is None:
            break
        text, step = result
        steps.append(step)
    looks = text.lstrip().startswith("<") and bool(DEFINITIONS_OPEN.search(text))
    return Output(bpmnXml=text, changed=text != raw, steps=steps, looksLikeBpmn=looks)


@traced(name="clean_bpmn", run_type="uipath")
def main(input: Input) -> Output:
    try:
        return clean_bpmn(input.bpmnXml)
    except Exception as exc:  # errors are returned, not raised
        return Output(bpmnXml=input.bpmnXml, error_type="CLEAN_FAILED", error_message=str(exc))
