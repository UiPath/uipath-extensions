import { FunctionError } from "@uipath/coded-functions-js-sdk";

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}
export type XmlNode = XmlElement | string;

export const MAX_XML_DEPTH = 256;
export const MAX_XML_ELEMENTS = 3_000_000;
export const MAX_XML_NAMESPACE_CHANGES = 10_000;

const CANONICAL_PREFIX = new Map<string, string>([
  ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "w"],
  ["http://purl.oclc.org/ooxml/wordprocessingml/main", "w"],
  ["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "r"],
  ["http://purl.oclc.org/ooxml/officeDocument/relationships", "r"],
  ["http://schemas.openxmlformats.org/package/2006/relationships", "rel"],
  ["http://schemas.openxmlformats.org/drawingml/2006/main", "a"],
  ["http://purl.oclc.org/ooxml/drawingml/main", "a"],
  ["http://schemas.openxmlformats.org/drawingml/2006/picture", "pic"],
  ["http://purl.oclc.org/ooxml/drawingml/picture", "pic"],
  ["http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing", "wp"],
  ["http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing", "wp"],
  ["http://schemas.openxmlformats.org/markup-compatibility/2006", "mc"],
  ["http://schemas.openxmlformats.org/officeDocument/2006/math", "m"],
  ["http://purl.oclc.org/ooxml/officeDocument/math", "m"],
  ["urn:schemas-microsoft-com:vml", "v"],
  ["http://purl.org/dc/elements/1.1/", "dc"],
  ["http://schemas.openxmlformats.org/package/2006/metadata/core-properties", "cp"],
]);

const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const NAME_START = /[A-Za-z_:À-￿]/;
const SPACE = new Set([" ", "\t", "\n", "\r"]);

function malformed(part: string, detail: string, at: number): FunctionError {
  return new FunctionError(`The DOCX part "${part}" is not valid XML: ${detail} (offset ${at}).`, {
    errorCode: "DOCX_CORRUPT_XML",
  });
}

function decode(text: string, part: string, at: number): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(?:(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]*);)?/g, (_match, body: string | undefined) => {
    if (body === undefined) throw malformed(part, "a bare & is not allowed", at);
    if (body[0] === "#") {
      const code = body[1] === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      const legal =
        code === 0x9 || code === 0xa || code === 0xd ||
        (code >= 0x20 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff);
      return legal ? String.fromCodePoint(code) : "�";
    }
    const known = PREDEFINED[body];
    if (known === undefined) throw malformed(part, `entity &${body}; is not defined`, at);
    return known;
  });
}

interface Scope {
  readonly uris: ReadonlyMap<string, string>;
}

function canonical(raw: string, scope: Scope, isAttribute: boolean, part: string, at: number): string {
  const colon = raw.indexOf(":");
  if (colon < 0) return raw;
  const prefix = raw.slice(0, colon);
  const local = raw.slice(colon + 1);
  if (prefix === "xml") return raw;
  const uri = scope.uris.get(prefix);
  if (uri === undefined) {
    if (isAttribute && prefix === "xmlns") return raw;
    throw malformed(part, `the prefix "${prefix}" is not declared`, at);
  }
  return `${CANONICAL_PREFIX.get(uri) ?? prefix}:${local}`;
}

export function parseXml(source: string, part: string): XmlElement {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const root: XmlElement = { name: "#document", attrs: Object.create(null), children: [] };
  const stack: { el: XmlElement; raw: string; scope: Scope }[] = [
    { el: root, raw: "", scope: { uris: new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]) } },
  ];
  let elements = 0;
  let namespaceChanges = 0;
  let at = 0;
  const end = text.length;

  while (at < end) {
    const lt = text.indexOf("<", at);
    const stop = lt < 0 ? end : lt;
    if (stop > at) {
      const chunk = text.slice(at, stop);
      if (stack.length === 1) {
        if (chunk.trim() !== "") throw malformed(part, "text outside the root element", at);
      } else {
        stack[stack.length - 1].el.children.push(decode(chunk, part, at));
      }
      at = stop;
    }
    if (lt < 0) break;

    if (text.startsWith("<!--", at)) {
      const close = text.indexOf("-->", at + 4);
      if (close < 0) throw malformed(part, "a comment is not closed", at);
      at = close + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", at)) {
      const close = text.indexOf("]]>", at + 9);
      if (close < 0) throw malformed(part, "a CDATA section is not closed", at);
      if (stack.length > 1) stack[stack.length - 1].el.children.push(text.slice(at + 9, close));
      at = close + 3;
      continue;
    }
    if (text.startsWith("<?", at)) {
      const close = text.indexOf("?>", at + 2);
      if (close < 0) throw malformed(part, "a processing instruction is not closed", at);
      at = close + 2;
      continue;
    }
    if (text.startsWith("<!", at)) {
      throw malformed(part, "a DOCTYPE or entity declaration is not allowed", at);
    }
    if (text[at + 1] === "/") {
      const close = text.indexOf(">", at + 2);
      if (close < 0) throw malformed(part, "a closing tag is not finished", at);
      const raw = text.slice(at + 2, close).trim();
      const top = stack[stack.length - 1];
      if (stack.length === 1 || top.raw !== raw) throw malformed(part, `unexpected closing tag </${raw.slice(0, 40)}>`, at);
      stack.pop();
      at = close + 1;
      continue;
    }

    let cursor = at + 1;
    const nameStart = cursor;
    if (!NAME_START.test(text[cursor] ?? "")) throw malformed(part, "a tag has no name", at);
    while (cursor < end && !SPACE.has(text[cursor]) && text[cursor] !== ">" && text[cursor] !== "/") cursor++;
    const rawName = text.slice(nameStart, cursor);
    const rawAttrs: [string, string][] = [];
    let selfClosing = false;
    for (;;) {
      while (cursor < end && SPACE.has(text[cursor])) cursor++;
      if (cursor >= end) throw malformed(part, "a tag is not finished", at);
      const ch = text[cursor];
      if (ch === ">") {
        cursor++;
        break;
      }
      if (ch === "/") {
        if (text[cursor + 1] !== ">") throw malformed(part, "a stray / inside a tag", cursor);
        selfClosing = true;
        cursor += 2;
        break;
      }
      const attrStart = cursor;
      while (cursor < end && !SPACE.has(text[cursor]) && text[cursor] !== "=" && text[cursor] !== ">" && text[cursor] !== "/") cursor++;
      const attrName = text.slice(attrStart, cursor);
      while (cursor < end && SPACE.has(text[cursor])) cursor++;
      if (attrName === "" || text[cursor] !== "=") throw malformed(part, `the attribute "${attrName.slice(0, 40)}" has no value`, cursor);
      cursor++;
      while (cursor < end && SPACE.has(text[cursor])) cursor++;
      const quote = text[cursor];
      if (quote !== '"' && quote !== "'") throw malformed(part, `the attribute "${attrName.slice(0, 40)}" is not quoted`, cursor);
      const close = text.indexOf(quote, cursor + 1);
      if (close < 0) throw malformed(part, "an attribute value is not closed", cursor);
      rawAttrs.push([attrName, decode(text.slice(cursor + 1, close), part, cursor)]);
      cursor = close + 1;
    }

    const parent = stack[stack.length - 1];
    let scope = parent.scope;
    const declared = rawAttrs.filter(([key]) => key === "xmlns" || key.startsWith("xmlns:"));
    if (declared.length > 0) {
      const changed = declared.filter(([key, value]) => scope.uris.get(key === "xmlns" ? "" : key.slice(6)) !== value);
      if (changed.length > 0) {
        namespaceChanges += changed.length;
        if (namespaceChanges > MAX_XML_NAMESPACE_CHANGES) {
          throw new FunctionError(`The DOCX part "${part}" declares more than ${MAX_XML_NAMESPACE_CHANGES} namespaces.`, { errorCode: "DOCX_TOO_LARGE" });
        }
        const uris = new Map(scope.uris);
        for (const [key, value] of changed) uris.set(key === "xmlns" ? "" : key.slice(6), value);
        scope = { uris };
      }
    }
    const defaultNs = scope.uris.get("");
    let name = rawName.includes(":") ? canonical(rawName, scope, false, part, at) : rawName;
    if (!rawName.includes(":") && defaultNs !== undefined) {
      const prefix = CANONICAL_PREFIX.get(defaultNs);
      if (prefix) name = `${prefix}:${rawName}`;
    }
    const attrs: Record<string, string> = Object.create(null);
    for (const [key, value] of rawAttrs) {
      if (key === "xmlns" || key.startsWith("xmlns:")) continue;
      attrs[canonical(key, scope, true, part, at)] = value;
    }

    if (++elements > MAX_XML_ELEMENTS) {
      throw new FunctionError(`The DOCX part "${part}" has more than ${MAX_XML_ELEMENTS} elements.`, { errorCode: "DOCX_TOO_LARGE" });
    }
    const el: XmlElement = { name, attrs, children: [] };
    if (stack.length === 1 && root.children.length > 0) throw malformed(part, "more than one root element", at);
    parent.el.children.push(el);
    if (!selfClosing) {
      if (stack.length > MAX_XML_DEPTH) {
        throw new FunctionError(`The DOCX part "${part}" nests deeper than ${MAX_XML_DEPTH} levels.`, { errorCode: "DOCX_TOO_LARGE" });
      }
      stack.push({ el, raw: rawName, scope });
    }
    at = cursor;
  }

  if (stack.length > 1) throw malformed(part, `the element <${stack[stack.length - 1].raw}> is not closed`, end);
  const first = root.children.find((node): node is XmlElement => typeof node !== "string");
  if (!first) throw malformed(part, "there is no root element", 0);
  return first;
}

export function elements(el: XmlElement, name?: string): XmlElement[] {
  const found: XmlElement[] = [];
  for (const child of el.children) {
    if (typeof child !== "string" && (name === undefined || child.name === name)) found.push(child);
  }
  return found;
}

export function child(el: XmlElement | undefined, name: string): XmlElement | undefined {
  if (!el) return undefined;
  for (const node of el.children) {
    if (typeof node !== "string" && node.name === name) return node;
  }
  return undefined;
}

export function textContent(el: XmlElement): string {
  let out = "";
  for (const node of el.children) out += typeof node === "string" ? node : textContent(node);
  return out;
}
