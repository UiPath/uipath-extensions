import { fail } from "./_errors.ts";
import { decodeEntities, encodeEntities, firstInvalidXmlCharacter } from "./_entities.ts";
import { requireWellFormed } from "./_text.ts";

export const FORMATS = ["base64", "base64url", "hex", "url", "html", "xml"] as const;
export type Format = (typeof FORMATS)[number];

export const CHARSET_HELP =
  "Encoding supports utf-8, utf-16le, utf-16be, iso-8859-1 and us-ascii. Decoding also accepts any WHATWG label that this runtime knows, such as windows-1252, shift_jis or gbk.";

type Charset = "utf-8" | "utf-16le" | "utf-16be" | "iso-8859-1" | "us-ascii";

const ALIASES: Record<string, Charset> = {
  "utf-8": "utf-8",
  utf8: "utf-8",
  "utf-16le": "utf-16le",
  utf16le: "utf-16le",
  "utf-16be": "utf-16be",
  utf16be: "utf-16be",
  "iso-8859-1": "iso-8859-1",
  latin1: "iso-8859-1",
  "iso8859-1": "iso-8859-1",
  "us-ascii": "us-ascii",
  ascii: "us-ascii",
};

function knownCharset(label: string): Charset | undefined {
  const key = label.trim().toLowerCase();
  return Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined;
}

function unmappable(char: string, index: number, charset: string): never {
  const code = (char.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0");
  fail(
    "UNMAPPABLE_CHARACTER",
    `The character U+${code} at position ${index} cannot be written in ${charset}. Use utf-8 or utf-16le, or remove the character first.`,
  );
}

export function textToBytes(text: string, label: string, addBom: boolean): Uint8Array {
  const charset = knownCharset(label);
  if (charset === undefined) fail("UNSUPPORTED_CHARSET", `"${label}" is not a charset that can be encoded. ${CHARSET_HELP}`);
  if (charset === "utf-8") {
    requireWellFormed("text", text);
    const body = new TextEncoder().encode(text);
    if (!addBom) return body;
    const out = new Uint8Array(body.length + 3);
    out.set([0xef, 0xbb, 0xbf]);
    out.set(body, 3);
    return out;
  }
  if (charset === "utf-16le" || charset === "utf-16be") {
    requireWellFormed("text", text);
    const little = charset === "utf-16le";
    const offset = addBom ? 2 : 0;
    const out = new Uint8Array(offset + text.length * 2);
    const view = new DataView(out.buffer);
    if (addBom) view.setUint16(0, 0xfeff, little);
    for (let i = 0; i < text.length; i += 1) view.setUint16(offset + i * 2, text.charCodeAt(i), little);
    return out;
  }
  const limit = charset === "iso-8859-1" ? 0xff : 0x7f;
  const out = new Uint8Array(text.length);
  let position = 0;
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (code > limit) unmappable(char, position, charset);
    out[position] = code;
    position += char.length;
  }
  return out;
}

export function bytesToText(bytes: Uint8Array, label: string, stripBom: boolean): string {
  const charset = knownCharset(label);
  if (charset === "iso-8859-1" || charset === "us-ascii") {
    let out = "";
    for (let i = 0; i < bytes.length; i += 1) {
      const byte = bytes[i] as number;
      if (charset === "us-ascii" && byte > 0x7f) {
        fail("DECODE_FAILED", `Byte 0x${byte.toString(16).toUpperCase()} at position ${i} is not US-ASCII. Pick the charset the text was written in.`);
      }
      out += String.fromCharCode(byte);
    }
    return out;
  }
  const name = charset ?? label.trim();
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(name, { fatal: true, ignoreBOM: !stripBom });
  } catch {
    fail("UNSUPPORTED_CHARSET", `"${label}" is not a charset this runtime can decode. ${CHARSET_HELP}`);
  }
  try {
    return decoder.decode(bytes);
  } catch {
    fail("DECODE_FAILED", `The bytes are not valid ${name}. Pick the charset the text was written in.`);
  }
}

const WHITESPACE = /[\t\n\f\r ]+/g;

function strictBase64(text: string, url: boolean): Uint8Array {
  const compact = text.replace(WHITESPACE, "");
  const alphabet = url ? /^[A-Za-z0-9\-_]*={0,2}$/ : /^[A-Za-z0-9+/]*={0,2}$/;
  if (!alphabet.test(compact)) {
    fail(
      "DECODE_FAILED",
      url
        ? "The text is not base64url. It may only use A-Z, a-z, 0-9, - and _ (and optional = padding). Use format base64 for text with + and /."
        : "The text is not base64. It may only use A-Z, a-z, 0-9, + and / (and optional = padding). Use format base64url for text with - and _.",
    );
  }
  const body = compact.replace(/=+$/, "");
  const padding = compact.length - body.length;
  if (body.length % 4 === 1 || (padding > 0 && compact.length % 4 !== 0)) {
    fail("DECODE_FAILED", "The base64 text has a bad length. It is cut off or has extra characters.");
  }
  return Uint8Array.from(Buffer.from(body, url ? "base64url" : "base64"));
}

function strictHex(text: string): Uint8Array {
  const compact = text.replace(WHITESPACE, "");
  if (!/^[0-9a-fA-F]*$/.test(compact)) fail("DECODE_FAILED", "The text is not hex. It may only use 0-9 and a-f.");
  if (compact.length % 2 !== 0) fail("DECODE_FAILED", "The hex text has an odd number of digits. Each byte needs two.");
  return Uint8Array.from(Buffer.from(compact, "hex"));
}

export type CodecOptions = {
  charset: string;
  addBom: boolean;
  stripBom: boolean;
  urlScope: "component" | "uri";
  plusAsSpace: boolean;
  entityScope: "minimal" | "nonAscii";
};

export function encode(text: string, format: Format, options: CodecOptions): string {
  switch (format) {
    case "base64":
      return Buffer.from(textToBytes(text, options.charset, options.addBom)).toString("base64");
    case "base64url":
      return Buffer.from(textToBytes(text, options.charset, options.addBom)).toString("base64url");
    case "hex":
      return Buffer.from(textToBytes(text, options.charset, options.addBom)).toString("hex");
    case "url": {
      requireWellFormed("text", text);
      const encoded = options.urlScope === "uri" ? encodeURI(text) : encodeURIComponent(text);
      return options.plusAsSpace ? encoded.replace(/\+/g, "%2B").replace(/%20/g, "+") : encoded;
    }
    case "html":
      return encodeEntities(text, "html", options.entityScope);
    case "xml": {
      const bad = firstInvalidXmlCharacter(text);
      if (bad !== null) {
        const code = (bad.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0");
        fail("UNMAPPABLE_CHARACTER", `The character U+${code} is not allowed in XML 1.0, not even as an entity. Remove it first.`);
      }
      return encodeEntities(text, "xml", options.entityScope);
    }
  }
}

export function decode(text: string, format: Format, options: CodecOptions): string {
  switch (format) {
    case "base64":
      return bytesToText(strictBase64(text, false), options.charset, options.stripBom);
    case "base64url":
      return bytesToText(strictBase64(text, true), options.charset, options.stripBom);
    case "hex":
      return bytesToText(strictHex(text), options.charset, options.stripBom);
    case "url": {
      const source = options.plusAsSpace ? text.replace(/\+/g, " ") : text;
      try {
        return options.urlScope === "uri" ? decodeURI(options.plusAsSpace ? source.replace(/%2B/gi, "+") : source) : decodeURIComponent(source);
      } catch {
        fail("DECODE_FAILED", "The text has a broken percent sequence. A % must be followed by two hex digits, and the bytes must form valid UTF-8.");
      }
    }
    case "html":
      return decodeEntities(text, "html");
    case "xml":
      return decodeEntities(text, "xml");
  }
}
