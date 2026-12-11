import { decode, encode } from "@toon-format/toon";
import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

type Mode = "encode" | "decode";
type Delimiter = "" | "," | "\t" | "|";

interface ConvertInput {
  mode: Mode;
  text: string;
  delimiter?: Delimiter;
  indentSize?: number;
  strict?: boolean;
}

export function convert(input: ConvertInput): string {
  if (input.mode === "encode") {
    let value: unknown;
    try {
      value = JSON.parse(input.text);
    } catch {
      throw new FunctionError("The text is not valid JSON.", {
        errorCode: "INVALID_JSON",
      });
    }
    return encode(value, {
      delimiter: input.delimiter || ",",
      indentSize: input.indentSize ?? 2,
    });
  }
  try {
    const value = decode(input.text, {
      indentSize: input.indentSize ?? 2,
      strict: input.strict ?? true,
    });
    return JSON.stringify(value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    throw new FunctionError(`The text is not valid TOON: ${reason}`, {
      errorCode: "INVALID_TOON",
    });
  }
}

export default defineFunction({
  name: "convert",
  description:
    "Convert JSON text to TOON text, or TOON text back to JSON text.",
  input: {
    type: "object",
    properties: {
      mode: {
        type: "string",
        enum: ["encode", "decode"],
        description: "encode turns JSON text into TOON. decode turns TOON text into JSON.",
      },
      text: {
        type: "string",
        minLength: 1,
        description: "The JSON text to encode, or the TOON text to decode.",
      },
      delimiter: {
        type: "string",
        enum: ["", ",", "\t", "|"],
        description: "Delimiter for tabular arrays when encoding. Empty means the default, a comma.",
      },
      indentSize: {
        type: "integer",
        minimum: 1,
        maximum: 8,
        default: 2,
        description: "Spaces per indent level. Must match between encode and decode. Default is 2.",
      },
      strict: {
        type: "boolean",
        description: "When decoding, reject count, width and indent mismatches. Default is true.",
      },
    },
    required: ["mode", "text"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "The TOON text when encoding, or the compact JSON text when decoding.",
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
  handler: (input: ConvertInput) => ({ text: convert(input) }),
});
