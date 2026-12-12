import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { createAttachment, readAttachment } from "../maestro/connection.ts";
import { type Bytes, fromBase64, MAX_INPUT_BYTES, MAX_OUTPUT_BYTES, toBase64, tooLarge, transform } from "./_bytes.ts";
import { readZip, writeZip } from "./_zip.ts";

function required<T>(value: T | undefined, field: string, operation: string): T {
  if (value === undefined) throw new Error(`${field} is required for ${operation}.`);
  return value;
}

function single(data: Bytes) {
  return { contentBase64: toBase64(data), size: data.length, files: [] };
}

export default defineFunction({
  name: "compression",
  description: "Compresses and decompresses gzip data and zip archives, passed as base64.",
  input: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["gzip", "gunzip", "zip", "unzip"],
        description:
          "gzip compresses contentBase64. gunzip decompresses a gzip file in contentBase64. zip packs files into one archive. unzip unpacks the zip archive in contentBase64 into files.",
      },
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
      outputAsAttachment: { type: "boolean", description: "Write the result files to job attachments." },
      contentBase64: {
        type: "string",
        maxLength: 4 * Math.ceil(MAX_OUTPUT_BYTES / 3),
        description: "The data for gzip, gunzip and unzip, base64 encoded. At most 25 MiB for gzip or 50 MiB for gunzip and unzip, once decoded.",
      },
      files: {
        type: "array",
        maxItems: 1000,
        description: "The files to pack for zip, at most 25 MiB in total once decoded.",
        items: {
          type: "object",
          properties: {
            name: {
              type: "string",
              maxLength: 1024,
              description: "Path of the file in the archive, such as report.pdf or data/2026.csv.",
            },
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
            contentBase64: {
              type: "string",
              maxLength: 36000000,
              description: "The file content, base64 encoded.",
            },
          },
          required: ["name"],
          anyOf: [{ required: ["contentBase64"] }, { required: ["file"] }],
          additionalProperties: false,
        },
      },
    },
    required: ["operation"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      operation: { type: "string", description: "The operation performed." },
      attachment: {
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
      contentBase64: {
        type: "string",
        description: "The result of gzip, gunzip or zip, base64 encoded. Empty for unzip.",
      },
      size: {
        type: "integer",
        description: "Size in bytes of the decoded contentBase64.",
      },
      files: {
        type: "array",
        description: "For unzip, each file in the archive in order, without folder entries. Empty for the other operations.",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "Path of the file in the archive." },
            contentBase64: { type: "string", description: "The file content, base64 encoded." },
            attachment: {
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
            size: { type: "integer", description: "Size of the file in bytes." },
          },
          required: ["name", "contentBase64", "size"],
          additionalProperties: false,
        },
      },
    },
    required: ["contentBase64", "size", "files"],
    additionalProperties: false,
  },
  handler: async (input, ctx) => {
    const attachmentContext = { ...ctx, params: {}, headers: {} };
    const bytesFrom = async (value: string | undefined, file: { ID: string } | undefined, field: string, limit = MAX_INPUT_BYTES) => {
      if (!file) return fromBase64(required(value, field, input.operation), field, limit);
      if (value) throw new Error(`Give ${field} or a job attachment.`);
      const { bytes } = await readAttachment(attachmentContext, file);
      if (bytes.byteLength > limit) throw new Error(`${field} is larger than ${limit} bytes.`);
      return new Uint8Array(bytes);
    };
    const attachment = async (name: string, data: Bytes, MimeType = "application/octet-stream") => ({
      ...await createAttachment(attachmentContext, name, data),
      MimeType,
    });
    const output = async (data: Bytes, name: string, mime: string) => input.outputAsAttachment
      ? { operation: input.operation, contentBase64: "", size: data.length, files: [], attachment: await attachment(name, data, mime) }
      : { operation: input.operation, ...single(data) };
    switch (input.operation) {
      case "gzip": {
        const data = await bytesFrom(input.contentBase64, input.file, "contentBase64");
        return output(
          await transform(data, new CompressionStream("gzip"), MAX_OUTPUT_BYTES, tooLarge, "The data could not be compressed."),
          "content.gz", "application/gzip",
        );
      }
      case "gunzip": {
        const data = await bytesFrom(input.contentBase64, input.file, "contentBase64", MAX_OUTPUT_BYTES);
        return output(
          await transform(
            data,
            new DecompressionStream("gzip"),
            MAX_OUTPUT_BYTES,
            tooLarge,
            "contentBase64 is not valid gzip data.",
          ),
          "content", "application/octet-stream",
        );
      }
      case "zip": {
        const files = required(input.files, "files", "zip");
        if (files.length === 0) throw new Error("files must hold at least one file for zip.");
        let total = 0;
        const decoded: { name: string; data: Bytes }[] = [];
        for (const file of files) {
          const data = await bytesFrom(file.contentBase64, file.file, `File "${file.name}"`);
          total += data.length;
          if (total > MAX_INPUT_BYTES) throw new Error(`files are larger than ${MAX_INPUT_BYTES} bytes in total.`);
          decoded.push({ name: file.name, data });
        }
        return output(await writeZip(decoded), "archive.zip", "application/zip");
      }
      case "unzip": {
        const data = await bytesFrom(input.contentBase64, input.file, "contentBase64", MAX_OUTPUT_BYTES);
        const files = [];
        for (const file of await readZip(data)) {
          const result = { name: file.name, contentBase64: "", size: file.data.length };
          files.push(input.outputAsAttachment
            ? { ...result, attachment: await attachment(file.name.split("/").at(-1) ?? file.name, file.data) }
            : { ...result, contentBase64: toBase64(file.data) });
        }
        return { operation: input.operation, contentBase64: "", size: 0, files };
      }
      default:
        throw new Error(`Unknown operation "${String(input.operation)}".`);
    }
  },
});
