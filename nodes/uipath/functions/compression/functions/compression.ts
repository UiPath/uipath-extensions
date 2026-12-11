import { defineFunction } from "@uipath/coded-functions-js-sdk";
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
      contentBase64: {
        type: "string",
        maxLength: 36000000,
        description: "The data for gzip, gunzip and unzip, base64 encoded. At most 25 MiB once decoded.",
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
            contentBase64: {
              type: "string",
              maxLength: 36000000,
              description: "The file content, base64 encoded.",
            },
          },
          required: ["name", "contentBase64"],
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
  handler: async (input) => {
    switch (input.operation) {
      case "gzip": {
        const data = fromBase64(required(input.contentBase64, "contentBase64", "gzip"), "contentBase64");
        return single(
          await transform(data, new CompressionStream("gzip"), MAX_OUTPUT_BYTES, tooLarge, "The data could not be compressed."),
        );
      }
      case "gunzip": {
        const data = fromBase64(required(input.contentBase64, "contentBase64", "gunzip"), "contentBase64");
        return single(
          await transform(
            data,
            new DecompressionStream("gzip"),
            MAX_OUTPUT_BYTES,
            tooLarge,
            "contentBase64 is not valid gzip data.",
          ),
        );
      }
      case "zip": {
        const files = required(input.files, "files", "zip");
        if (files.length === 0) throw new Error("files must hold at least one file for zip.");
        let total = 0;
        const decoded = files.map((file) => {
          const data = fromBase64(file.contentBase64, `File "${file.name}"`);
          total += data.length;
          if (total > MAX_INPUT_BYTES) throw new Error(`files are larger than ${MAX_INPUT_BYTES} bytes in total.`);
          return { name: file.name, data };
        });
        return single(await writeZip(decoded));
      }
      case "unzip": {
        const data = fromBase64(required(input.contentBase64, "contentBase64", "unzip"), "contentBase64");
        const files = await readZip(data);
        return {
          contentBase64: "",
          size: 0,
          files: files.map((file) => ({ name: file.name, contentBase64: toBase64(file.data), size: file.data.length })),
        };
      }
      default:
        throw new Error(`Unknown operation "${String(input.operation)}".`);
    }
  },
});
