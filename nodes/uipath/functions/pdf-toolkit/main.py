import base64
import binascii
import io
from typing import Literal

from pypdf import PdfReader, PdfWriter
from pypdf.errors import PyPdfError
from pydantic import BaseModel, ConfigDict, Field
from uipath.platform import UiPath
from uipath.platform.attachments import Attachment

# Apply the same file limits to Base64 and job attachments.
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_FILES = 20
MAX_PAGES = 2_000
MAX_TEXT_CHARS = 1_000_000
ANGLES = (90, 180, 270)


class AttachmentIn(BaseModel):
    model_config = ConfigDict(json_schema_extra={"x-uipath-resource-kind": "JobAttachment"})

    ID: str = Field(description="ID of the uploaded job attachment.")
    FullName: str = Field(default="document.pdf", description="File name of the attachment.")
    MimeType: str = Field(default="application/pdf", description="Media type of the file.")


class AttachmentOut(BaseModel):
    model_config = ConfigDict(json_schema_extra={"x-uipath-resource-kind": "JobAttachment"})

    ID: str
    FullName: str
    MimeType: str


class PdfIn(BaseModel):
    operation: Literal["info", "extractText", "selectPages", "merge", "rotate"] = Field(
        description="What to do: info reads the page count and metadata, extractText reads the text of each page, selectPages keeps the pages you name, merge joins files into one, rotate turns pages."
    )
    file: str = Field(default="", description="The PDF as base64 text, up to 8 MiB. Every operation but merge needs it.")
    files: list[str] = Field(default=[], description="For merge: 2 to 20 PDFs as base64 text, in the order to join them.")
    attachment: AttachmentIn | None = Field(
        default=None, description="PDF job attachment instead of a Base64 file.",
    )
    attachments: list[AttachmentIn] = Field(
        default=[], description="For merge: PDF job attachments in order, instead of Base64 files.",
    )
    outputAsAttachment: bool = Field(default=False, description="Write the resulting PDF as a job attachment.")
    pages: str = Field(default="", description='The pages to use, counted from 1, such as "1-3,5". Empty means every page.')
    angle: int = Field(default=90, description="For rotate: 90, 180 or 270 degrees clockwise.")
    password: str = Field(default="", description="The password of an encrypted PDF.")


class PageText(BaseModel):
    page: int = Field(description="The page number, counted from 1.")
    text: str = Field(description="The text of the page.")


class PdfOut(BaseModel):
    operation: str = Field(default="", description="The operation performed.")
    attachment: AttachmentOut | None = Field(
        default=None,
        exclude_if=lambda value: value is None,
        description="The job attachment containing the resulting PDF, if requested.",
    )
    pageCount: int = Field(description="The number of pages in the PDF read, or in the new PDF.")
    title: str = Field(default="", description="The title in the PDF metadata, empty when it has none.")
    author: str = Field(default="", description="The author in the PDF metadata, empty when it has none.")
    encrypted: bool = Field(default=False, description="True when the PDF read is encrypted.")
    text: list[PageText] = Field(default=[], description="For extractText: the text of each selected page.")
    file: str = Field(default="", description="For selectPages, merge and rotate: the new PDF as base64 text.")


def _attachment_bytes(ref: AttachmentIn) -> bytes:
    attachment = Attachment(ID=ref.ID, FullName=ref.FullName, MimeType=ref.MimeType)
    with UiPath().attachments.open(attachment=attachment) as (_, response):
        response.raise_for_status()
        content = bytearray()
        for chunk in response.iter_bytes(chunk_size=64 * 1024):
            content.extend(chunk)
            if len(content) > MAX_FILE_BYTES:
                raise ValueError(f"The PDF attachment is larger than {MAX_FILE_BYTES} bytes.")
        return bytes(content)


def _read(data: str | bytes, password: str, name: str = "file") -> PdfReader:
    if not data:
        raise ValueError(f"{name} is missing. Send the PDF as base64 text.")
    raw = data
    if isinstance(data, str):
        if len(data) > MAX_FILE_BYTES * 4 // 3 + 4:
            raise ValueError(f"{name} is larger than {MAX_FILE_BYTES} bytes.")
        try:
            raw = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError):
            raise ValueError(f"{name} is not valid base64.") from None
    if len(raw) > MAX_FILE_BYTES:
        raise ValueError(f"{name} is larger than {MAX_FILE_BYTES} bytes.")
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
        first, separator, last = part.strip().partition("-")
        if not first.isdecimal() or (separator and not last.isdecimal()):
            raise ValueError(f'pages "{spec}" is not a list such as "1-3,5".')
        start, end = int(first), int(last or first)
        if start < 1 or end < start or end > count:
            raise ValueError(f'pages "{part.strip()}" is outside 1 to {count}.')
        picked.extend(range(start - 1, end))
        if len(picked) > MAX_PAGES:
            raise ValueError(f"pages selects more than {MAX_PAGES} pages.")
    return picked


def _write(writer: PdfWriter, output: PdfOut, as_attachment: bool) -> PdfOut:
    out = io.BytesIO()
    writer.write(out)
    if out.tell() > MAX_FILE_BYTES:
        raise ValueError(f"The result is larger than {MAX_FILE_BYTES} bytes.")
    data = out.getvalue()
    if as_attachment:
        name = "document.pdf"
        key = UiPath().attachments.upload(name=name, content=data)
        output.attachment = AttachmentOut(ID=str(key), FullName=name, MimeType="application/pdf")
    else:
        output.file = base64.b64encode(data).decode("ascii")
    return output


def pdf(input: PdfIn) -> PdfOut:
    operation = input.operation
    if operation == "merge":
        if input.attachments and input.files:
            raise ValueError("Give attachments or files for merge.")
        files = input.attachments or input.files
        if not 2 <= len(files) <= MAX_FILES:
            raise ValueError(f"merge needs 2 to {MAX_FILES} PDFs in files or attachments.")
        writer = PdfWriter()
        for index, data in enumerate(files, 1):
            raw = _attachment_bytes(data) if isinstance(data, AttachmentIn) else data
            reader = _read(raw, input.password, f"files[{index}]")
            if reader.get_fields():
                raise ValueError("Merge cannot preserve fillable forms. Flatten the form first.")
            for page in reader.pages:
                writer.add_page(page)
                if len(writer.pages) > MAX_PAGES:
                    raise ValueError(f"The result has more than {MAX_PAGES} pages.")
        return _write(writer, PdfOut(operation=operation, pageCount=len(writer.pages)), input.outputAsAttachment)

    if input.attachment and input.file:
        raise ValueError("Give attachment or file.")
    data = _attachment_bytes(input.attachment) if input.attachment else input.file
    reader = _read(data, input.password)
    count = len(reader.pages)
    meta = reader.metadata
    out = PdfOut(
        operation=operation,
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
    if operation == "rotate":
        writer = PdfWriter(clone_from=reader)
        for number in set(numbers):
            writer.pages[number].rotate(input.angle)
    else:
        if reader.get_fields():
            raise ValueError("Select Pages cannot preserve fillable forms. Flatten the form first.")
        writer = PdfWriter()
        if meta:
            writer.add_metadata(meta)
        for number in numbers:
            writer.add_page(reader.pages[number])
    out.pageCount = len(writer.pages)
    return _write(writer, out, input.outputAsAttachment)
