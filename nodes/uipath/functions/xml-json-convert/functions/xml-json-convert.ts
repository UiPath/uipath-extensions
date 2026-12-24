import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";

export const MAX_TEXT_CHARS = 5_000_000;
export const MAX_OUTPUT_CHARS = 10_000_000;
export const MAX_DEPTH = 200;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

function fail(message: string, errorCode: string): never {
  throw new FunctionError(message, { errorCode });
}

function checkText(text: string): void {
  if (text.length > MAX_TEXT_CHARS) {
    fail(`The text has ${text.length} characters. The limit is ${MAX_TEXT_CHARS}.`, "INPUT_TOO_LARGE");
  }
}

const NAME_START = "A-Za-z_:\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u02ff\\u0370-\\u037d\\u037f-\\u1fff\\u200c\\u200d\\u2070-\\u218f\\u2c00-\\u2fef\\u3001-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd";
const NAME_REST = `${NAME_START}\\-.0-9\\u00b7\\u0300-\\u036f\\u203f\\u2040`;
const NAME = new RegExp(`[${NAME_START}][${NAME_REST}]*`, "y");
const WHOLE_NAME = new RegExp(`^[${NAME_START}][${NAME_REST}]*$`);
const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);|&/g;
const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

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

function typedText(text: string): string | number | boolean {
  if (text === "true") return true;
  if (text === "false") return false;
  if (PLAIN_NUMBER.test(text)) {
    const number = Number(text);
    if (String(number) === text && (text.includes(".") || Number.isSafeInteger(number))) return number;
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
    const column = at - before.lastIndexOf("\n");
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

  // Skips comments, processing instructions and white space between elements.
  function skipMisc(allowDoctype: boolean): void {
    for (;;) {
      skipSpace();
      if (text.startsWith("<?", pos)) {
        pos += 2;
        skipPast("?>", "processing instruction");
      } else if (text.startsWith("<!--", pos)) {
        pos += 4;
        skipPast("-->", "comment");
      } else if (allowDoctype && text.startsWith("<!DOCTYPE", pos)) {
        const start = pos;
        const body = skipPast(">", "DOCTYPE");
        if (body.includes("[")) {
          bad("a DOCTYPE that declares entities is not supported", "XML_DOCTYPE", start);
        }
      } else {
        return;
      }
    }
  }

  function parseElement(depth: number): [string, Json] {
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
      attributes.push([attribute, decode(raw.replace(/[\t\n]/g, " "), valueAt)]);
    }

    const children: Array<[string, Json]> = [];
    let content = "";
    let exact = false;
    while (!empty) {
      if (pos >= text.length) bad(`the element <${name}> has no closing tag`, "XML_INVALID", open);
      if (text.charAt(pos) !== "<") {
        const at = pos;
        const next = text.indexOf("<", pos);
        pos = next < 0 ? text.length : next;
        content += decode(text.slice(at, pos), at);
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
        pos += 4;
        skipPast("-->", "comment");
      } else if (text.startsWith("<![CDATA[", pos)) {
        pos += 9;
        content += skipPast("]]>", "CDATA section");
        exact = true;
      } else if (text.startsWith("<?", pos)) {
        pos += 2;
        skipPast("?>", "processing instruction");
      } else if (text.startsWith("<!", pos)) {
        bad("this declaration is not allowed inside an element");
      } else {
        children.push(parseElement(depth + 1));
      }
    }

    const body = exact ? content : content.trim();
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

  skipMisc(true);
  if (text.charAt(pos) !== "<" || pos >= text.length) bad("expected the root element");
  const [name, value] = parseElement(1);
  skipMisc(false);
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

function checkNumber(_key: string, value: unknown): unknown {
  if (typeof value === "number" && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
    fail("A number in the JSON is outside the safe range. Quote large integers to keep them as text.", "UNSAFE_NUMBER");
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
  const text = String(value);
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

  let name = rootName;
  let value = parsed;
  if (name === "") {
    const keys = isRecord(parsed) ? Object.keys(parsed) : [];
    if (keys.length !== 1) {
      fail("The JSON must be an object with exactly one key, which names the root element. Or set rootName to wrap the JSON in a root element.", "JSON_NO_ROOT");
    }
    name = keys[0] as string;
    value = (parsed as { [key: string]: Json })[name] as Json;
  }
  if (Array.isArray(value)) {
    fail(
      rootName === ""
        ? "The root element cannot be a list, because XML has one root. Set rootName to wrap the list."
        : "A list at the top has no element name. Put it under a key, such as {\"item\":[1,2]}, and keep rootName.",
      "JSON_NO_ROOT",
    );
  }

  const parts: string[] = [];
  let size = 0;
  const emit = (part: string): void => {
    size += part.length;
    if (size > MAX_OUTPUT_CHARS) {
      fail(`The XML would be longer than ${MAX_OUTPUT_CHARS} characters. Split the input.`, "OUTPUT_TOO_LARGE");
    }
    parts.push(part);
  };
  const lineBreak = (level: number): void => {
    if (pretty) emit(`\n${"  ".repeat(level)}`);
  };

  function writeElement(tag: string, item: Json, level: number): void {
    if (Array.isArray(item)) {
      fail(`The list "${tag.slice(0, 80)}" holds another list. XML cannot repeat an element inside itself without a name.`, "JSON_NESTED_ARRAY");
    }
    if (!isRecord(item)) {
      const body = item === null ? "" : escapeXml(item, false);
      emit(body === "" ? `<${tag}/>` : `<${tag}>${body}</${tag}>`);
      return;
    }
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
    const indent = body === "";
    for (const [key, child] of children) {
      if (indent) lineBreak(level + 1);
      writeElement(key, child, level + 1);
    }
    if (indent && children.length > 0) lineBreak(level);
    emit(`</${tag}>`);
  }

  checkName(name);
  if (xmlDeclaration) emit(`<?xml version="1.0" encoding="UTF-8"?>${pretty ? "\n" : ""}`);
  writeElement(name, value, 0);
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
          "The XML text or the JSON text to convert, up to 5000000 characters and 200 levels deep. In the JSON, an element is a key, an attribute is a key that starts with @, the text of an element that also has attributes or children is the key #text, and a repeated element is a list. For example <order id=\"7\"><item>pen</item><item>ink</item></order> is {\"order\":{\"@id\":\"7\",\"item\":[\"pen\",\"ink\"]}}.",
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
          "For jsonToXml only. The name of a root element to wrap the JSON in. Leave it empty when the JSON is an object with one key, which then names the root element.",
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
