import base64
import io
import json
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, RectangleObject, TextStringObject

from main import PdfIn, pdf

def sample_form():
    writer = PdfWriter()
    page = writer.add_blank_page(100, 100)
    widget = DictionaryObject({
        NameObject("/Type"): NameObject("/Annot"),
        NameObject("/Subtype"): NameObject("/Widget"),
        NameObject("/FT"): NameObject("/Tx"),
        NameObject("/T"): TextStringObject("InvoiceId"),
        NameObject("/V"): TextStringObject("ABC123"),
        NameObject("/Rect"): RectangleObject([1, 1, 30, 20]),
    })
    writer.add_annotation(0, widget)
    writer.root_object[NameObject("/AcroForm")] = DictionaryObject({
        NameObject("/Fields"): ArrayObject([page["/Annots"][0]]),
    })
    stream = io.BytesIO()
    writer.write(stream)
    return base64.b64encode(stream.getvalue()).decode("ascii")


def check_rejected(request, expected):
    try:
        pdf(request)
    except ValueError as error:
        assert expected in str(error)
    else:
        raise AssertionError("expected the request to fail")


def check_pdf():
    file = sample_form()
    out = pdf(PdfIn(operation="rotate", file=file, pages="1", angle=90))
    reader = PdfReader(io.BytesIO(base64.b64decode(out.file)))
    assert reader.get_fields()["InvoiceId"].value == "ABC123"
    assert reader.pages[0].rotation == 90
    assert out.operation == "rotate"
    assert "attachment" not in out.model_dump(by_alias=True)
    check_rejected(PdfIn(operation="rotate", file=file, pages="1-"), "not a list")
    check_rejected(PdfIn(operation="selectPages", file=file, pages="1"), "fillable forms")
    check_rejected(PdfIn(operation="merge", files=[file, file]), "fillable forms")


def check_attachment_manifest():
    entry = json.loads(Path(__file__).with_name("entry-points.json").read_text())["entryPoints"][0]
    inputs = entry["input"]["properties"]
    output = entry["output"]["properties"]["attachment"]
    for attachment in [inputs["attachment"], inputs["attachments"]["items"], output]:
        assert attachment["x-uipath-resource-kind"] == "JobAttachment"
        assert "ID" in attachment["required"]
        assert attachment["properties"]["ID"]["type"] == "string"


if __name__ == "__main__":
    check_pdf()
    check_attachment_manifest()
