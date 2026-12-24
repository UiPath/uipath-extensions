from markdown_it import MarkdownIt
from markdown_it.common.utils import escapeHtml
from pydantic import BaseModel, Field

MAX_MARKDOWN_CHARS = 500_000


class ConvertIn(BaseModel):
    markdown: str = Field(description="The Markdown text to convert, up to 500,000 characters.")
    breaks: bool = Field(
        default=False,
        description="Turn each single line break into <br>, as chat and LLM output expects.",
    )


class ConvertOut(BaseModel):
    html: str = Field(
        description="The HTML fragment. Raw HTML in the Markdown is escaped, not kept, and each image becomes its alt text."
    )


def _image_as_alt_text(self, tokens, idx, options, env):
    # An <img> loads its URL when the email or page opens, so injected Markdown could leak data through it.
    return escapeHtml(self.renderInlineAsText(tokens[idx].children or [], options, env))


def convert(input: ConvertIn) -> ConvertOut:
    if len(input.markdown) > MAX_MARKDOWN_CHARS:
        raise ValueError(
            f"markdown has {len(input.markdown)} characters, more than {MAX_MARKDOWN_CHARS}. Split it first."
        )
    # js-default adds GFM tables and strikethrough to CommonMark, keeps html off and needs no linkify package.
    md = MarkdownIt("js-default", {"breaks": input.breaks})
    md.add_render_rule("image", _image_as_alt_text)
    return ConvertOut(html=md.render(input.markdown))
