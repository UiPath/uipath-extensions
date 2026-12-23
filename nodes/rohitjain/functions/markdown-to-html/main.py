from markdown_it import MarkdownIt
from pydantic import BaseModel, Field

MAX_MARKDOWN_CHARS = 500_000


class ConvertIn(BaseModel):
    markdown: str = Field(description="The Markdown text to convert, up to 500,000 characters.")
    breaks: bool = Field(
        default=False,
        description="Turn each single line break into <br>, as chat and LLM output expects.",
    )


class ConvertOut(BaseModel):
    html: str = Field(description="The HTML fragment. Raw HTML in the Markdown is escaped, not kept.")


def convert(input: ConvertIn) -> ConvertOut:
    if len(input.markdown) > MAX_MARKDOWN_CHARS:
        raise ValueError(
            f"markdown has {len(input.markdown)} characters, more than {MAX_MARKDOWN_CHARS}. Split it first."
        )
    # js-default adds GFM tables and strikethrough to CommonMark, keeps html off and needs no linkify package.
    md = MarkdownIt("js-default", {"breaks": input.breaks})
    return ConvertOut(html=md.render(input.markdown))
