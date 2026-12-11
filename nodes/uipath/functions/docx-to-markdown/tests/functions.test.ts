import assert from "node:assert/strict";
import { test } from "node:test";
import docxToMarkdown from "../functions/docxToMarkdown.ts";
import { docx, heading, listItem, text } from "./docxBuilder.ts";

const file = docx({ body: heading(1, "T") + text("body") + listItem("x", 1), title: "Doc" }).toString("base64");
const call = async (input: unknown) => docxToMarkdown.handler(input as never, {} as never);

test("the default format is Markdown and the metadata is returned", async () => {
  assert.deepEqual(await call({ contentBase64: file }), {
    content: "# T\n\nbody\n\n- x",
    format: "markdown",
    title: "Doc",
    wordCount: 3,
    footnoteCount: 0,
    tableCount: 0,
    images: [],
    warnings: [],
  });
});

test("the text format returns plain text", async () => {
  const output = (await call({ contentBase64: file, format: "text" })) as { content: string; format: string };
  assert.equal(output.content, "T\n\nbody\n\n- x");
  assert.equal(output.format, "text");
});

test("empty option values, as a runtime may pass for unset fields, mean the defaults", async () => {
  const output = (await call({ contentBase64: file, format: "", images: "" })) as { content: string; format: string };
  assert.equal(output.content, "# T\n\nbody\n\n- x");
  assert.equal(output.format, "markdown");
});

test("the images option is passed through and is ignored for text", async () => {
  for (const images of ["reference", "inline", "omit"]) {
    assert.equal(((await call({ contentBase64: file, images })) as { content: string }).content, "# T\n\nbody\n\n- x");
    assert.equal(((await call({ contentBase64: file, format: "text", images })) as { content: string }).content, "T\n\nbody\n\n- x");
  }
});

test("a wrong option value fails with the allowed values", async () => {
  await assert.rejects(call({ contentBase64: file, format: "html" }), { errorCode: "DOCX_INPUT_INVALID", message: "format must be one of markdown, text" });
  await assert.rejects(call({ contentBase64: file, images: "zip" }), { errorCode: "DOCX_INPUT_INVALID", message: "images must be one of reference, inline, omit" });
});

test("an invalid file fails with an error code and a message a flow author can act on", async () => {
  await assert.rejects(call({ contentBase64: "bm90IGEgZG9jeA==" }), { errorCode: "DOCX_NOT_DOCX", message: /not a DOCX/ });
  await assert.rejects(call({ contentBase64: 42 }), { errorCode: "DOCX_INPUT_INVALID" });
  await assert.rejects(call({}), { errorCode: "DOCX_INPUT_INVALID" });
});

test("error messages never echo the file content", async () => {
  const secret = Buffer.from("PK secret-token-12345 not a zip").toString("base64");
  await assert.rejects(call({ contentBase64: secret }), (error: Error) => {
    assert.ok(!error.message.includes("secret-token"));
    assert.ok(!error.message.includes(secret));
    return true;
  });
});

test("the operation declares its name, description, inputs and outputs", () => {
  assert.equal(docxToMarkdown.name, "docxToMarkdown");
  assert.ok(docxToMarkdown.description && docxToMarkdown.description.length > 20);
  const input = docxToMarkdown.input as { properties: Record<string, { description?: string }>; required: string[] };
  assert.deepEqual(input.required, ["contentBase64"]);
  for (const [name, property] of Object.entries(input.properties)) assert.ok(property.description, `input ${name} has no description`);
  const output = docxToMarkdown.output as { properties: Record<string, { description?: string }>; required: string[] };
  for (const [name, property] of Object.entries(output.properties)) assert.ok(property.description, `output ${name} has no description`);
  assert.deepEqual([...output.required].sort(), Object.keys(output.properties).sort());
});
