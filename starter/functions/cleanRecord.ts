import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export function cleanText(text: string): string {
  const cleaned = text.normalize("NFC").replace(/\s+/g, " ").trim();
  if (cleaned === "") {
    throw new FunctionError("The text is empty after cleaning.", {
      errorCode: "EMPTY_TEXT",
    });
  }
  return cleaned;
}

export default defineFunction({
  name: "cleanRecord",
  description: "Trim and normalize the text of one record.",
  input: {
    type: "object",
    properties: {
      text: {
        type: "string",
        pattern: "\\S",
        description: "Text to clean.",
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      text: { type: "string", description: "The cleaned text." },
    },
    required: ["text"],
    additionalProperties: false,
  },
  handler: (input) => ({ text: cleanText(input.text) }),
});
