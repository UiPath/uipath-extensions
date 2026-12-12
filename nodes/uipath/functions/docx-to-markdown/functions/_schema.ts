import type { JsonSchema } from "@uipath/coded-functions-js-sdk";

const schema = <const S extends JsonSchema>(value: S): S => value;

export const docxInput = schema({
  type: "object",
  properties: {
    file: {
          type: "object",
          "x-uipath-resource-kind": "JobAttachment",
          properties: {
            ID: { type: "string", description: "ID of the uploaded job file." },
            FullName: { type: "string", description: "File display name." },
            MimeType: { type: "string", description: "Media type of the attached file." },
          },
          required: ["ID"],
          additionalProperties: false,
          description: "Job attachment to read instead of a Base64 value.",
        },
    outputAsAttachment: { type: "boolean", description: "Write the converted document to a job attachment." },
    contentBase64: {
      type: "string",
      description:
        "The .docx file as a Base64 string, up to 25 MiB decoded. A data: URI prefix and line breaks are accepted. Legacy .doc files and password protected files are rejected.",
    },
    format: {
      type: "string",
      enum: ["", "markdown", "text"],
      default: "markdown",
      description:
        "Leave empty for markdown. markdown keeps headings, lists, tables, bold, italic, strikethrough, links, images and footnotes as GitHub flavored Markdown. text returns plain text with no formatting, list markers kept and table cells separated by tabs.",
    },
    images: {
      type: "string",
      enum: ["", "reference", "inline", "omit"],
      default: "reference",
      description:
        "Only for the markdown format. Leave empty for reference. reference writes the path inside the DOCX, for example word/media/image1.png. inline embeds each image as a data: URI, up to 8 MiB in total. omit leaves images out. The images output lists every image in all three modes.",
    },
  },
  required: [],
  anyOf: [{ required: ["contentBase64"] }, { required: ["file"] }],
  additionalProperties: false,
});

export const docxOutput = schema({
  type: "object",
  properties: {
    contentAttachment: {
          type: "object",
          "x-uipath-resource-kind": "JobAttachment",
          properties: {
            ID: { type: "string", description: "ID of the uploaded job file." },
            FullName: { type: "string", description: "File display name." },
            MimeType: { type: "string", description: "Media type of the attached file." },
          },
          required: ["ID", "FullName", "MimeType"],
          additionalProperties: false,
          description: "Job attachment that holds the result.",
        },
    content: { type: "string", description: "The document as Markdown or plain text. Empty when requested as an attachment." },
    format: { type: "string", description: "The format of content, markdown or text." },
    title: { type: "string", description: "The document title from its properties. Empty when the file has none." },
    wordCount: { type: "integer", description: "Number of words in the body text and footnotes. Counts only words that hold a letter or a digit." },
    footnoteCount: { type: "integer", description: "Number of footnotes and endnotes that the text refers to." },
    tableCount: { type: "integer", description: "Number of tables in the body." },
    images: {
      type: "array",
      description: "Every image in the document, in order of first use.",
      items: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path of the image inside the DOCX, or the URL of a linked image." },
          contentType: { type: "string", description: "MIME type of the image. Empty for a linked image." },
          bytes: { type: "integer", description: "Size of the image in bytes. 0 for a linked image." },
          altText: { type: "string", description: "Alternative text from the document. Empty when the author set none." },
          linked: { type: "boolean", description: "True when the image is an external link and not stored in the file." },
        },
        required: ["path", "contentType", "bytes", "altText", "linked"],
        additionalProperties: false,
      },
    },
    warnings: {
      type: "array",
      description: "Things that were simplified or dropped, such as text boxes, equations or unsafe links.",
      items: { type: "string" },
    },
  },
  required: ["content", "format", "title", "wordCount", "footnoteCount", "tableCount", "images", "warnings"],
  additionalProperties: false,
});
