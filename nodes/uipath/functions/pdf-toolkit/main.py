import base64
import binascii
import io
from typing import Literal

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PyPdfError
from pydantic import BaseModel, Field

# Files travel as base64 text in the job input and output, so the caps stay small.
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_FILES = 20
MAX_PAGES = 2_000
MAX_TEXT_CHARS = 1_000_000
ANGLES = (90, 180, 270)


class PdfIn(BaseModel):
    operation: Literal["info", "extractText", "selectPages", "merge", "rotate"] = Field(
        description="What to do: info reads the page count and metadata, extractText reads the text of each page, selectPages keeps the pages you name, merge joins files into one, rotate turns pages."
    )
    file: str = Field(default="", description="The PDF as base64 text, up to 8 MiB. Every operation but merge needs it.")
    files: list[str] = Field(default=[], description="For merge: 2 to 20 PDFs as base64 text, in the order to join them.")
    pages: str = Field(default="", description='The pages to use, counted from 1, such as "1-3,5". Empty means every page.')
    angle: int = Field(default=90, description="For rotate: 90, 180 or 270 degrees clockwise.")
    password: str = Field(default="", description="The password of an encrypted PDF.")


class PageText(BaseModel):
    page: int = Field(description="The page number, counted from 1.")
    text: str = Field(description="The text of the page.")


class PdfOut(BaseModel):
    pageCount: int = Field(description="The number of pages in the PDF read, or in the new PDF.")
    title: str = Field(default="", description="The title in the PDF metadata, empty when it has none.")
    author: str = Field(default="", description="The author in the PDF metadata, empty when it has none.")
    encrypted: bool = Field(default=False, description="True when the PDF read is encrypted.")
    text: list[PageText] = Field(default=[], description="For extractText: the text of each selected page.")
    file: str = Field(default="", description="For selectPages, merge and rotate: the new PDF as base64 text.")


def _read(data: str, password: str, name: str = "file") -> PdfReader:
    if not data:
        raise ValueError(f"{name} is missing. Send the PDF as base64 text.")
    if len(data) > MAX_FILE_BYTES * 4 // 3 + 4:
        raise ValueError(f"{name} is larger than {MAX_FILE_BYTES} bytes.")
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError(f"{name} is not valid base64.") from None
    try:
        reader = PdfReader(io.BytesIO(raw))
        if reader.is_encrypted and not reader.decrypt(password):
            raise ValueError(f"{name} is encrypted and the password is missing or wrong.")
        count = len(reader.pages)
    except PyPdfError:
        raise ValueError(f"{name} is not a PDF that can be read.") from None
    if count > MAX_PAGES:
        raise ValueError(f"{name} has {count} pages, more than {MAX_PAGES}.")
    return reader


def _page_numbers(spec: str, count: int) -> list[int]:
    """Turn "1-3,5" into zero-based page indexes. No spec means every page."""
    if not spec.strip():
        return list(range(count))
    picked: list[int] = []
    for part in spec.split(","):
        first, _, last = part.strip().partition("-")
        if not first.isdecimal() or (last and not last.isdecimal()):
            raise ValueError(f'pages "{spec}" is not a list such as "1-3,5".')
        start, end = int(first), int(last or first)
        if start < 1 or end < start or end > count:
            raise ValueError(f'pages "{part.strip()}" is outside 1 to {count}.')
        picked.extend(range(start - 1, end))
        if len(picked) > MAX_PAGES:
            raise ValueError(f"pages selects more than {MAX_PAGES} pages.")
    return picked


def _write(writer: PdfWriter) -> str:
    out = io.BytesIO()
    writer.write(out)
    if out.tell() > MAX_FILE_BYTES:
        raise ValueError(f"The result is larger than {MAX_FILE_BYTES} bytes.")
    return base64.b64encode(out.getvalue()).decode("ascii")


def pdf(input: PdfIn) -> PdfOut:
    operation = input.operation
    if operation == "merge":
        if not 2 <= len(input.files) <= MAX_FILES:
            raise ValueError(f"merge needs 2 to {MAX_FILES} PDFs in files.")
        writer = PdfWriter()
        for index, data in enumerate(input.files, 1):
            for page in _read(data, input.password, f"files[{index}]").pages:
                writer.add_page(page)
                if len(writer.pages) > MAX_PAGES:
                    raise ValueError(f"The result has more than {MAX_PAGES} pages.")
        return PdfOut(pageCount=len(writer.pages), file=_write(writer))

    reader = _read(input.file, input.password)
    count = len(reader.pages)
    meta = reader.metadata
    out = PdfOut(
        pageCount=count,
        title=(meta.title if meta else None) or "",
        author=(meta.author if meta else None) or "",
        encrypted=reader.is_encrypted,
    )
    if operation == "info":
        return out
    numbers = _page_numbers(input.pages, count)
    if operation == "extractText":
        total = 0
        for number in numbers:
            text = reader.pages[number].extract_text() or ""
            total += len(text)
            if total > MAX_TEXT_CHARS:
                raise ValueError(f"The text is longer than {MAX_TEXT_CHARS} characters. Select fewer pages.")
            out.text.append(PageText(page=number + 1, text=text))
        return out
    if operation == "rotate" and input.angle not in ANGLES:
        raise ValueError("angle must be 90, 180 or 270.")
    writer = PdfWriter()
    if meta:
        writer.add_metadata(meta)
    for number in numbers if operation == "selectPages" else range(count):
        page = writer.add_page(reader.pages[number])
        if operation == "rotate" and number in numbers:
            page.rotate(input.angle)
    out.pageCount = len(writer.pages)
    out.file = _write(writer)
    return out
