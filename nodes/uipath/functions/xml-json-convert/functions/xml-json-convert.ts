import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_TEXT_CHARS = 5_000_000;
export const MAX_OUTPUT_CHARS = 10_000_000;
export const MAX_DEPTH = 200;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function fail(message: string, errorCode: string): never {
  throw new FunctionError(message, { errorCode });
}

// Counts characters as the maxLength of the schema does: an emoji is one, though it takes two
// UTF-16 units.
export function countCharacters(text: string): number {
  let count = text.length;
  for (let i = 0; i < text.length - 1; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        count -= 1;
        i += 1;
      }
    }
  }
  return count;
}

function checkText(text: string): void {
  // A text within the limit in UTF-16 units is within it in characters too, so it is not counted.
  if (text.length <= MAX_TEXT_CHARS) return;
  const size = countCharacters(text);
  if (size > MAX_TEXT_CHARS) fail(`The text has ${size} characters. The limit is ${MAX_TEXT_CHARS}.`, "INPUT_TOO_LARGE");
}

// What follows <?xml: a version, then an optional encoding and an optional standalone.
const XML_DECLARATION =
  /^version[ \t\n]*=[ \t\n]*(["'])1\.[0-9]+\1(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(["'])[A-Za-z][A-Za-z0-9._-]*\2)?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(["'])(?:yes|no)\3)?[ \t\n]*$/;

const NAME_START = "A-Za-z_:\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u02ff\\u0370-\\u037d\\u037f-\\u1fff\\u200c\\u200d\\u2070-\\u218f\\u2c00-\\u2fef\\u3001-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd\\u{10000}-\\u{effff}";
const NAME_REST = `${NAME_START}\\-.0-9\\u00b7\\u0300-\\u036f\\u203f\\u2040`;
// The u flag reads a character above U+FFFF as one character, so names may hold them.
const NAME = new RegExp(`[${NAME_START}][${NAME_REST}]*`, "yu");
const WHOLE_NAME = new RegExp(`^[${NAME_START}][${NAME_REST}]*$`, "u");
const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);|&/g;
const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
// Any character XML does not allow. With the u flag a lone surrogate matches as one character.
const NOT_XML_CHAR = /[^\x09\x0A\x0D\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

// White space as XML means it in text: space, tab and line feed. A carriage return in the
// source is already a line feed here, and a no-break space or an ideographic space is content.
function isXmlSpace(code: number): boolean {
  return code === 0x20 || code === 0x9 || code === 0xa;
}

type Piece = { raw: string; at: number; exact: boolean };

// Drops the white space at both ends of the text of an element. It stops at CDATA and at the
// first other character, so CDATA keeps its own spaces and loses the indentation around it.
function trimPieces(pieces: Piece[]): void {
  for (const piece of pieces) {
    if (piece.exact) break;
    let start = 0;
    while (start < piece.raw.length && isXmlSpace(piece.raw.charCodeAt(start))) start += 1;
    piece.raw = piece.raw.slice(start);
    piece.at += start;
    if (piece.raw !== "") break;
  }
  for (let i = pieces.length - 1; i >= 0; i -= 1) {
    const piece = pieces[i] as Piece;
    if (piece.exact) break;
    let end = piece.raw.length;
    while (end > 0 && isXmlSpace(piece.raw.charCodeAt(end - 1))) end -= 1;
    piece.raw = piece.raw.slice(0, end);
    if (piece.raw !== "") break;
  }
}

// True for a whole number past the safe range, written without an exponent: 9007199254740993
// and 9007199254740993.0 both lose digits. One written as 1e16 is a float by intent and is kept.
function losesDigits(value: number, source: string): boolean {
  return Number.isInteger(value) && !Number.isSafeInteger(value) && !/[eE]/.test(source);
}

// The digits of a number and the power of ten they stand at, so 1.50, 15e-1 and 1.5 are equal.
function decimalOf(text: string): string {
  const found = /^-?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!found) return text;
  const fraction = found[2] ?? "";
  const digits = `${found[1]}${fraction}`;
  // Counted by index: a pattern such as /0+$/ takes quadratic time on a long run of zeros.
  let start = 0;
  while (start < digits.length && digits.charCodeAt(start) === 0x30) start += 1;
  let end = digits.length;
  while (end > start && digits.charCodeAt(end - 1) === 0x30) end -= 1;
  if (end === start) return "0";
  return `${digits.slice(start, end)}e${Number(found[3] ?? 0) - fraction.length + digits.length - end}`;
}

// True when the number would be written with other digits than it was given with:
// 1.0000000000000001 comes back as 1, and 1234567890.123456789 as 1234567890.1234567.
function changesDigits(value: number, source: string): boolean {
  return decimalOf(source) !== decimalOf(String(value));
}

function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

// A number in plain decimal. String() writes 1e-8 and 1e+21, which the decimal types of XML
// Schema and of .NET refuse, so those become 0.00000001 and 1 with 21 zeros.
function plainNumber(value: number): string {
  const text = String(value);
  const found = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!found) return text;
  const digits = `${found[2]}${found[3] ?? ""}`;
  const point = (found[2] as string).length + Number(found[4]);
  if (point <= 0) return `${found[1]}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${found[1]}${digits}${"0".repeat(point - digits.length)}`;
  return `${found[1]}${digits.slice(0, point)}.${digits.slice(point)}`;
}

function typedText(text: string): string | number | boolean {
  if (text === "true") return true;
  if (text === "false") return false;
  if (PLAIN_NUMBER.test(text)) {
    const number = Number(text);
    if (plainNumber(number) === text && (text.includes(".") || Number.isSafeInteger(number))) return number;
  }
  return text;
}

export function xmlToJson(source: string, typedValues = false, alwaysArray = false): { result: string; data: Json } {
  checkText(source);
  const text = (source.charCodeAt(0) === 0xfeff ? source.slice(1) : source).replace(/\r\n?/g, "\n");
  let pos = 0;

  const bad = (what: string, errorCode = "XML_INVALID", at = pos): never => {
    const before = text.slice(0, at);
    const line = before.split("\n").length;
    // The column counts characters, so an emoji before the error is one step and not two.
    const column = countCharacters(before.slice(before.lastIndexOf("\n") + 1)) + 1;
    return fail(`The XML is not valid at line ${line}, column ${column}: ${what}.`, errorCode);
  };
  const convert = (value: string): Json => (typedValues ? typedText(value) : value);
  const skipSpace = (): boolean => {
    const start = pos;
    while (pos < text.length && " \t\n".includes(text.charAt(pos))) pos += 1;
    return pos > start;
  };
  const skipPast = (end: string, what: string): string => {
    const stop = text.indexOf(end, pos);
    if (stop < 0) bad(`the ${what} is not closed`);
    const body = text.slice(pos, stop);
    pos = stop + end.length;
    return body;
  };
  const readName = (): string => {
    NAME.lastIndex = pos;
    const found = NAME.exec(text);
    if (!found) return bad("expected a name");
    pos += found[0].length;
    return found[0];
  };
  const decode = (raw: string, at: number): string =>
    raw.replace(ENTITY, (whole, body: string | undefined, offset: number) => {
      if (body === undefined) return bad("& must be written as &amp;", "XML_INVALID", at + offset);
      if (!body.startsWith("#")) {
        if (!Object.hasOwn(NAMED, body)) {
          return bad(`the entity ${whole} is not supported. Only &lt; &gt; &amp; &quot; &apos; and numbers are`, "XML_UNKNOWN_ENTITY", at + offset);
        }
        return NAMED[body] as string;
      }
      const code = body.charAt(1) === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!isXmlChar(code)) return bad(`${whole} is not a character that XML allows`, "XML_INVALID", at + offset);
      return String.fromCodePoint(code);
    });

  const skipComment = (): void => {
    const at = pos;
    pos += 4;
    const body = skipPast("-->", "comment");
    if (body.includes("--") || body.endsWith("-")) bad("-- is not allowed inside a comment", "XML_INVALID", at);
  };
  const skipInstruction = (): void => {
    const at = pos;
    pos += 2;
    const target = readName();
    if (target.toLowerCase() === "xml" && at !== 0) {
      bad("the XML declaration must be the first thing in the document", "XML_INVALID", at);
    }
    if (!text.startsWith("?>", pos) && !skipSpace()) bad("expected a space or ?> after the name of the processing instruction");
    const body = skipPast("?>", "processing instruction");
    if (target.toLowerCase() === "xml" && !XML_DECLARATION.test(body)) {
      bad('the XML declaration must read like <?xml version="1.0" encoding="UTF-8"?>', "XML_INVALID", at);
    }
  };
  let seenDoctype = false;
  // Reads to the > that ends the DOCTYPE. A > or a [ inside a quoted literal is part of the literal.
  const skipDoctype = (): void => {
    const start = pos;
    if (seenDoctype) bad("a document has one DOCTYPE at most", "XML_INVALID", start);
    seenDoctype = true;
    pos += 9;
    if (!skipSpace()) bad("expected a space and the name of the root element after <!DOCTYPE", "XML_INVALID", start);
    readName();
    for (;;) {
      if (pos >= text.length) bad("the DOCTYPE is not closed", "XML_INVALID", start);
      const ch = text.charAt(pos);
      pos += 1;
      if (ch === ">") return;
      // Without this, a DOCTYPE that is not closed would swallow the element after it.
      if (ch === "<") bad("the DOCTYPE is not closed before the next <", "XML_INVALID", start);
      if (ch === "[") bad("a DOCTYPE that declares entities is not supported", "XML_DOCTYPE", start);
      if (ch === '"' || ch === "'") skipPast(ch, "DOCTYPE literal");
    }
  };

  // Skips comments, processing instructions and white space between elements.
  function skipMisc(allowDoctype: boolean): void {
    for (;;) {
      skipSpace();
      if (text.startsWith("<?", pos)) skipInstruction();
      else if (text.startsWith("<!--", pos)) skipComment();
      else if (allowDoctype && text.startsWith("<!DOCTYPE", pos)) skipDoctype();
      else return;
    }
  }

  // preserve is the xml:space setting that the element inherits from its parents.
  function parseElement(depth: number, preserve: boolean): [string, Json] {
    if (depth > MAX_DEPTH) bad(`elements are nested more than ${MAX_DEPTH} levels deep`, "XML_TOO_DEEP");
    const open = pos;
    pos += 1;
    const name = readName();
    const attributes: Array<[string, string]> = [];
    const seen = new Set<string>();
    let empty = false;
    for (;;) {
      const spaced = skipSpace();
      if (text.startsWith("/>", pos)) {
        pos += 2;
        empty = true;
        break;
      }
      if (text.charAt(pos) === ">") {
        pos += 1;
        break;
      }
      if (pos >= text.length) bad(`the tag <${name}> is not closed`, "XML_INVALID", open);
      if (!spaced) bad("expected a space, > or />");
      const at = pos;
      const attribute = readName();
      if (seen.has(attribute)) bad(`the attribute ${attribute} appears twice`, "XML_INVALID", at);
      seen.add(attribute);
      skipSpace();
      if (text.charAt(pos) !== "=") bad("expected = after the attribute name");
      pos += 1;
      skipSpace();
      const quote = text.charAt(pos);
      if (quote !== '"' && quote !== "'") bad("expected a quoted attribute value");
      pos += 1;
      const valueAt = pos;
      const raw = skipPast(quote, "attribute value");
      if (raw.includes("<")) bad("< is not allowed in an attribute value", "XML_INVALID", valueAt + raw.indexOf("<"));
      const decoded = decode(raw.replace(/[\t\n]/g, " "), valueAt);
      attributes.push([attribute, decoded]);
      if (attribute === "xml:space" && (decoded === "preserve" || decoded === "default")) preserve = decoded === "preserve";
    }

    const children: Array<[string, Json]> = [];
    const pieces: Piece[] = [];
    while (!empty) {
      if (pos >= text.length) bad(`the element <${name}> has no closing tag`, "XML_INVALID", open);
      if (text.charAt(pos) !== "<") {
        const at = pos;
        const next = text.indexOf("<", pos);
        pos = next < 0 ? text.length : next;
        const raw = text.slice(at, pos);
        const end = raw.indexOf("]]>");
        if (end >= 0) bad("]]> in text must be written as ]]&gt;", "XML_INVALID", at + end);
        pieces.push({ raw, at, exact: false });
      } else if (text.startsWith("</", pos)) {
        const at = pos;
        pos += 2;
        const closing = readName();
        if (closing !== name) bad(`</${closing}> closes <${name}>`, "XML_INVALID", at);
        skipSpace();
        if (text.charAt(pos) !== ">") bad("expected >");
        pos += 1;
        break;
      } else if (text.startsWith("<!--", pos)) {
        skipComment();
      } else if (text.startsWith("<![CDATA[", pos)) {
        pos += 9;
        pieces.push({ raw: skipPast("]]>", "CDATA section"), at: pos, exact: true });
      } else if (text.startsWith("<?", pos)) {
        skipInstruction();
      } else if (text.startsWith("<!", pos)) {
        bad("this declaration is not allowed inside an element");
      } else {
        children.push(parseElement(depth + 1, preserve));
      }
    }

    // The trim comes before the decoding, so a space written as &#32; or &#160; stays.
    if (!preserve) trimPieces(pieces);
    const body = pieces.map((piece) => (piece.exact ? piece.raw : decode(piece.raw, piece.at))).join("");
    if (attributes.length === 0 && children.length === 0) return [name, convert(body)];
    // No prototype, so an element named __proto__ becomes a plain key.
    const value: { [key: string]: Json } = Object.create(null);
    for (const [attribute, raw] of attributes) value[`@${attribute}`] = convert(raw);
    const lists = new Set<string>();
    for (const [child, item] of children) {
      if (lists.has(child)) {
        (value[child] as Json[]).push(item);
      } else if (alwaysArray || child in value) {
        value[child] = child in value ? [value[child] as Json, item] : [item];
        lists.add(child);
      } else {
        value[child] = item;
      }
    }
    if (body !== "") value["#text"] = convert(body);
    return [name, value];
  }

  const forbidden = NOT_XML_CHAR.exec(text);
  if (forbidden) {
    const code = (forbidden[0].codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0");
    bad(`the character U+${code} is not allowed in XML`, "XML_INVALID", forbidden.index);
  }
  skipMisc(true);
  if (text.charAt(pos) !== "<" || pos >= text.length) bad("expected the root element");
  const [name, value] = parseElement(1, false);
  skipMisc(false);
  if (text.startsWith("<!DOCTYPE", pos)) bad("the DOCTYPE must come before the root element");
  if (pos < text.length) bad("only one root element is allowed");
  const root: { [key: string]: Json } = Object.create(null);
  root[name] = value;
  const result = JSON.stringify(root);
  return { result, data: JSON.parse(result) as Json };
}

function checkJsonDepth(text: string): void {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (inString) {
      if (code === 0x5c) i += 1;
      else if (code === 0x22) inString = false;
    } else if (code === 0x22) {
      inString = true;
    } else if (code === 0x7b || code === 0x5b) {
      depth += 1;
      if (depth > MAX_DEPTH) fail(`The JSON is nested more than ${MAX_DEPTH} levels deep.`, "JSON_TOO_DEEP");
    } else if (code === 0x7d || code === 0x5d) {
      depth -= 1;
    }
  }
}

// The text of each number comes as a third argument on Node 21 and later. Without it, every
// whole value past the safe range is refused, also one written as 1e16.
function checkNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value !== "number") return value;
  if (!Number.isFinite(value)) fail("A number in the JSON is too large to read.", "UNSAFE_NUMBER");
  if (losesDigits(value, context?.source ?? "")) {
    fail(
      "A whole number in the JSON is outside the safe range and would lose digits. Quote large integers to keep them as text.",
      "UNSAFE_NUMBER",
    );
  }
  if (context?.source !== undefined && changesDigits(value, context.source)) {
    fail(
      `The number ${context.source.slice(0, 40)} in the JSON has more digits than a number can hold and would be rounded. Quote it to keep it as text.`,
      "UNSAFE_NUMBER",
    );
  }
  return value;
}

function isRecord(value: Json): value is { [key: string]: Json } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkName(name: string): string {
  if (!WHOLE_NAME.test(name)) fail(`"${name.slice(0, 80)}" cannot be the name of an XML element or attribute.`, "JSON_INVALID_NAME");
  return name;
}

function escapeXml(value: string | number | boolean, attribute: boolean): string {
  const text = typeof value === "number" ? plainNumber(value) : String(value);
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.codePointAt(i) as number;
    if (!isXmlChar(code)) {
      fail(`The character U+${code.toString(16).toUpperCase().padStart(4, "0")} cannot be written in XML.`, "JSON_INVALID_CHARACTER");
    }
    if (code > 0xffff) i += 1;
    if (code === 0x26) out += "&amp;";
    else if (code === 0x3c) out += "&lt;";
    else if (code === 0x3e) out += "&gt;";
    else if (code === 0xd) out += "&#13;";
    else if (attribute && code === 0x22) out += "&quot;";
    else if (attribute && code === 0x9) out += "&#9;";
    else if (attribute && code === 0xa) out += "&#10;";
    else out += String.fromCodePoint(code);
  }
  return out;
}

export function jsonToXml(text: string, rootName = "", pretty = false, xmlDeclaration = false): { result: string } {
  checkText(text);
  checkJsonDepth(text);
  let parsed: Json;
  try {
    parsed = JSON.parse(text, checkNumber) as Json;
  } catch (error) {
    if (error instanceof FunctionError) throw error;
    return fail("The input is not valid JSON.", "JSON_INVALID");
  }

  if (Array.isArray(parsed)) {
    fail(
      'A list at the top has no element name. Put it under a key, such as {"item":[1,2]}, and set rootName to wrap that in a root element.',
      "JSON_NO_ROOT",
    );
  }
  let name = rootName;
  let value: Json = parsed;
  if (name === "") {
    const keys = isRecord(parsed) ? Object.keys(parsed) : [];
    if (keys.length !== 1) {
      fail("The JSON must be an object with exactly one key, which names the root element. Or set rootName to wrap the JSON in a root element.", "JSON_NO_ROOT");
    }
    name = keys[0] as string;
    value = (parsed as { [key: string]: Json })[name] as Json;
  }
  if (Array.isArray(value)) {
    fail("The root element cannot be a list, because XML has one root. Set rootName to wrap the list in a root element.", "JSON_NO_ROOT");
  }

  const parts: string[] = [];
  let size = 0;
  const emit = (part: string): void => {
    // Characters, as the limit of the input counts them: an emoji is one.
    size += countCharacters(part);
    if (size > MAX_OUTPUT_CHARS) {
      fail(`The XML would be longer than ${MAX_OUTPUT_CHARS} characters. Split the input.`, "OUTPUT_TOO_LARGE");
    }
    parts.push(part);
  };
  const lineBreak = (level: number): void => {
    if (pretty) emit(`\n${"  ".repeat(level)}`);
  };

  // preserve is the xml:space setting that the element inherits. Under it a line break would be content.
  function writeElement(tag: string, item: Json, level: number, preserve: boolean): void {
    if (Array.isArray(item)) {
      fail(`The list "${tag.slice(0, 80)}" holds another list. XML cannot repeat an element inside itself without a name.`, "JSON_NESTED_ARRAY");
    }
    if (!isRecord(item)) {
      const body = item === null ? "" : escapeXml(item, false);
      emit(body === "" ? `<${tag}/>` : `<${tag}>${body}</${tag}>`);
      return;
    }
    const space = item["@xml:space"];
    if (space === "preserve" || space === "default") preserve = space === "preserve";
    emit(`<${tag}`);
    let body = "";
    const children: Array<[string, Json]> = [];
    for (const [key, child] of Object.entries(item)) {
      if (key === "#text" || key.startsWith("@")) {
        if (typeof child === "object" && child !== null) {
          fail(`"${key.slice(0, 80)}" must be text, a number, true, false or null.`, "JSON_NOT_TEXT");
        }
        if (key === "#text") body = child === null ? "" : escapeXml(child, false);
        else if (child !== null) emit(` ${checkName(key.slice(1))}="${escapeXml(child, true)}"`);
      } else {
        checkName(key);
        for (const one of Array.isArray(child) ? child : [child]) children.push([key, one]);
      }
    }
    if (body === "" && children.length === 0) {
      emit("/>");
      return;
    }
    emit(`>${body}`);
    // Text next to child elements is kept as is, so no line breaks are added around it.
    const indent = body === "" && !preserve;
    for (const [key, child] of children) {
      if (indent) lineBreak(level + 1);
      writeElement(key, child, level + 1, preserve);
    }
    if (indent && children.length > 0) lineBreak(level);
    emit(`</${tag}>`);
  }

  checkName(name);
  if (xmlDeclaration) emit(`<?xml version="1.0" encoding="UTF-8"?>${pretty ? "\n" : ""}`);
  writeElement(name, value, 0, false);
  return { result: parts.join("") };
}

export default defineFunction({
  name: "xml-json-convert",
  description: "Converts XML text to JSON text, or JSON text to XML text.",
  input: {
    type: "object",
    properties: {
      direction: {
        type: "string",
        enum: ["xmlToJson", "jsonToXml"],
        description: "xmlToJson reads XML and returns JSON. jsonToXml reads JSON and returns XML.",
      },
      text: {
        type: "string",
        maxLength: MAX_TEXT_CHARS,
        description:
          "The XML text or the JSON text to convert, up to 5000000 characters and 200 levels deep. In the JSON, an element is a key, an attribute is a key that starts with @, the text of an element that also has attributes or children is the key #text, and a repeated element is a list. For example <order id=\"7\"><item>pen</item><item>ink</item></order> is {\"order\":{\"@id\":\"7\",\"item\":[\"pen\",\"ink\"]}}. Text loses the spaces, tabs and line breaks around it, unless they are in CDATA or under xml:space=\"preserve\". The JSON keeps no order between the text of an element and its child elements, or between child elements of different names, so <p>Hello <b>big</b> world</p> does not convert back to the same XML. For jsonToXml, a number that would come back with other digits is refused with UNSAFE_NUMBER: a whole number past 9007199254740991 written without an exponent, or any number with more digits than a number can hold, such as 1234567890.123456789 or 1.0000000000000001. Put such a value in quotes to keep it as text.",
      },
      typedValues: {
        type: "boolean",
        default: false,
        description:
          "For xmlToJson only. When true, text that is exactly true or false becomes a boolean, and text that is a plain number such as -5 or 10.25 becomes a number. Other text stays text, including 007, 1.50, 1e5 and whole numbers too large to keep their exact value. When false, every value is text.",
      },
      alwaysArray: {
        type: "boolean",
        default: false,
        description:
          "For xmlToJson only. When true, every child element is put in a list, also when it appears once, so the shape does not depend on the count. When false, only a repeated element becomes a list.",
      },
      rootName: {
        type: "string",
        maxLength: 200,
        default: "",
        description:
          "For jsonToXml only. The name of a root element to wrap the JSON in. Leave it empty when the JSON is an object with one key, which then names the root element. A list at the top has no element name, so put it under a key first, such as {\"item\":[1,2]}.",
      },
      pretty: {
        type: "boolean",
        default: false,
        description: "For jsonToXml only. When true, each element starts on its own line, indented by two spaces.",
      },
      xmlDeclaration: {
        type: "boolean",
        default: false,
        description: "For jsonToXml only. When true, the XML starts with <?xml version=\"1.0\" encoding=\"UTF-8\"?>.",
      },
    },
    required: ["direction", "text"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      direction: { type: "string", enum: ["xmlToJson", "jsonToXml"], description: "The direction of the conversion." },
      result: {
        type: "string",
        description: "The converted text. JSON text for xmlToJson and XML text for jsonToXml.",
      },
      data: {
        description: "For xmlToJson only. The same JSON as result, as an object whose one key is the root element.",
      },
    },
    required: ["direction", "result"],
    additionalProperties: false,
  },
  handler: (input) => {
    const converted =
      input.direction === "xmlToJson"
        ? xmlToJson(input.text, input.typedValues ?? false, input.alwaysArray ?? false)
        : jsonToXml(input.text, input.rootName ?? "", input.pretty ?? false, input.xmlDeclaration ?? false);
    return { direction: input.direction, ...converted };
  },
});
