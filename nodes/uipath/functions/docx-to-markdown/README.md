# DOCX to Markdown

Converts a Word DOCX file to GitHub flavored Markdown or plain text. The node reads the file itself. It needs no credential, calls no outside host and installs no dependency.

It replaces the two community n8n nodes `n8n-nodes-docx-to-md` (DOCX to Markdown) and `n8n-nodes-docx-converter` (DOCX to text) with one operation.

## Installation

Install the node from the Community listing in the Flow canvas (Add Node). The listing shows a version only after its registration pull request in `UiPath/uipath-extensions` is merged. Nothing is installed from this repository directly.

## Operations

| Operation        | Input                                      | Output                                                                                            |
| ---------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `docxToMarkdown` | `contentBase64`, `format`, `images`        | `content`, `format`, `title`, `wordCount`, `footnoteCount`, `tableCount`, `images`, `warnings`    |

`contentBase64` is the .docx file as a Base64 string, up to 25 MiB decoded. A `data:` URI prefix and line breaks are accepted.

`format` is `markdown` (the default) or `text`. An empty value means the default.

- Markdown keeps headings, bullet and numbered lists with nesting, tables, bold, italic, strikethrough, superscript, subscript, hyperlinks, inline code, code blocks, block quotes, images and footnotes or endnotes.
- Text drops all formatting. It keeps list markers, separates table cells with tabs and lists footnotes at the end as `[1] text`.

`images` only applies to Markdown. An empty value means `reference`.

- `reference` writes the path of the image inside the DOCX, for example `![Chart](word/media/image1.png)`.
- `inline` embeds each image as a `data:` URI, up to 8 MiB in total. Images over that budget, and image types a browser cannot show, fall back to a path and add a warning.
- `omit` leaves images out of the text.

The `images` output lists every image in all modes with its path, MIME type, size, alt text and whether it is a link to an outside file. The node never downloads a linked image.

### What is converted

- A paragraph is a heading when its style is Heading 1 to 9 (capped at level 6) or Title, or when its style or paragraph sets an outline level.
- A list item comes from the numbering of the paragraph or of its style. Nested levels are indented, numbers continue as in Word, and a list that jumps two levels is clamped.
- A table becomes a GFM table and its first row is the header. A merged cell becomes empty cells. A nested table is flattened into its cell as text. Line breaks in a cell become `<br>`.
- Text in a monospace font is inline code. A paragraph that is all monospace, or that uses a code style, is a fenced code block.
- Special Markdown characters in the text, in alt text and in link targets are escaped, so the output does not turn plain text into markup. A numbered list that follows another numbered list with a different id in Word is separated by an HTML comment (`<!-- -->`), so Markdown keeps its own numbering.
- Tracked insertions are kept. Tracked deletions, hidden text (also hidden by the default paragraph style), comments, headers and footers are not.
- Text boxes are moved after the paragraph that holds them and a warning is added. Equations are flattened to plain text with a warning.
- Hyperlinks to `http`, `https`, `mailto`, `tel` and `ftp` become links. Any other target, such as `javascript:` or a file path, and links inside the document are turned into plain text.

### Errors

A failed run reports one of these codes with a message that says what to change.

| Code                       | Meaning                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------- |
| `DOCX_INPUT_INVALID`       | `contentBase64` is missing, empty, not a string or not valid Base64, or an option is wrong. |
| `DOCX_NOT_DOCX`            | The file is not a DOCX. It may be a PDF, a text file, an Excel or PowerPoint file.        |
| `DOCX_LEGACY_OR_ENCRYPTED` | The file is an old binary .doc, or a password protected DOCX.                            |
| `DOCX_ENCRYPTED`           | The ZIP archive marks its entries as encrypted.                                          |
| `DOCX_CORRUPT_ARCHIVE`     | The ZIP archive is damaged, truncated or looks like a zip bomb.                          |
| `DOCX_CORRUPT_XML`         | A part of the document is not well formed XML, or it uses a DOCTYPE.                     |
| `DOCX_TOO_LARGE`           | The file, a part, the total expanded size, a table or the nesting is over a limit.       |

Limits. The decoded file is 25 MiB at most, one part expands to 32 MiB at most, all parts together to 128 MiB, the archive has 5,000 entries at most, a table has 500,000 cells at most, all tables of a document together 1,000,000 cells at most, the Markdown output 32 Mi characters at most, alt text and a content type are cut at 1,000 characters and XML nests 256 levels at most. The error messages never repeat the file content.

## Credentials

None. The node calls no outside host.

## Compatibility

- The node runs as a job-only coded function on the JavaScript runtime. It has no HTTP trigger.
- Legacy .doc files, password protected files and ZIP64 archives are not supported.

## Usage

Input.

```json
{
  "contentBase64": "UEsDBBQABgAIAAAAIQ...",
  "format": "markdown",
  "images": "reference"
}
```

Output.

```json
{
  "content": "# Quarterly report\n\nRevenue grew **12%**.\n\n- New region launched",
  "format": "markdown",
  "title": "Quarterly report",
  "wordCount": 8,
  "footnoteCount": 0,
  "tableCount": 0,
  "images": [],
  "warnings": []
}
```

## Resources

- Index of approved nodes: https://github.com/UiPath/uipath-extensions
- Office Open XML, ECMA-376: https://ecma-international.org/publications-and-standards/standards/ecma-376/

## License

Apache-2.0.

## Version history

- 1.0.0 - First release.
