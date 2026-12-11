import { defineFunction } from "@uipath/coded-functions-js-sdk";
import { type RawTextInput, run, type TextOutput } from "./_ops.ts";
import { textInput, textOutput } from "./_schema.ts";

export default defineFunction({
  name: "textManipulation",
  description:
    "Edits and analyzes text. Replace, regex replace and extract, split and join, change case, trim, pad, cut, repeat, normalize Unicode and white space, sort and de-duplicate lines, encode and decode, strip tags and count.",
  input: textInput,
  output: textOutput,
  handler: (input: RawTextInput): TextOutput => run(input),
});
