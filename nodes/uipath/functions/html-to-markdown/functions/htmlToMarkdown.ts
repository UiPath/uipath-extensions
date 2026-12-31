import { defineFunction, FunctionError, type JobContext } from "@uipath/coded-functions-js-sdk";
import { lookupEntity, MAX_LEGACY_NAME_LENGTH } from "./_entities.ts";

interface HtmlToMarkdownInput {
  html: string;
  headingStyle?: "atx" | "setext" | "";
  bulletMarker?: "-" | "*" | "+" | "";
}

type HtmlToMarkdownOutput = { markdown: string };

type Element = { tag: string; attrs: Record<string, string>; children: Node[] };
type Node = Element | string;
type Options = { headingStyle: "atx" | "setext"; bulletMarker: "-" | "*" | "+"; budget: { cells: number } };
type Block =
  | { kind: "text"; md: string; code?: string }
  | { kind: "quote"; children: Block[] }
  | { kind: "list"; ordered: boolean; first: number; step: 1 | -1; loose: boolean; items: Block[][] };
type Tag = { name: string; closing: boolean; selfClosing: boolean; attrs: string; end: number };
type Row = { el: Element; end: number };

export const MAX_OUTPUT_LENGTH = 4_000_000;
const MAX_HTML_LENGTH = 1_000_000;
const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
const EMPHASIS = new Map([
  ["strong", "strong"], ["b", "strong"], ["em", "em"], ["i", "em"], ["cite", "em"],
  ["del", "del"], ["s", "del"], ["strike", "del"],
]);
const EMPHASIS_MARK = { strong: "**", em: "*", del: "~~" };
const NEXT_BULLET = { "-": "*", "*": "+", "+": "-" };
const MAX_DEPTH = 200;
const MAX_TABLE_CELLS = 100_000;
const MAX_TOTAL_CELLS = 200_000;
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "wbr", "area", "base", "col", "embed", "source", "track"]);
const SKIPPED = new Set(["script", "style", "head", "template", "noscript", "title", "iframe", "object", "svg", "math"]);
const HEAD_CONTENT = new Set(["title", "base", "link", "meta", "style", "script", "noscript", "template"]);
const NESTING_SKIPPED = new Set(["template", "svg", "math"]);
const FOREIGN = new Set(["svg", "math"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);
const HTML_SPACE = " \t\n\f\r";
const TABLE_PARTS = ["td", "th", "tr", "thead", "tbody", "tfoot"];
const HEADING = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BLOCK = new Set([
  ...HEADING, "p", "div", "section", "article", "header", "footer", "main", "nav", "aside", "address",
  "ul", "ol", "li", "pre", "blockquote", "hr", "table", "thead", "tbody", "tfoot", "tr", "td", "th",
  "caption", "figure", "figcaption", "dl", "dt", "dd", "form", "fieldset", "details", "summary", "center",
]);
const CLOSES_P = new Set([
  ...HEADING, "p", "div", "section", "article", "header", "footer", "main", "nav", "aside", "address", "ul", "ol",
  "pre", "blockquote", "hr", "table", "figure", "dl", "form", "fieldset", "details",
]);
const CP1252 = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";
const WORD = /[\p{L}\p{N}]/u;

function codePointToString(code: number): string {
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
  if (code >= 0x80 && code <= 0x9f) return CP1252[code - 0x80];
  return String.fromCodePoint(code);
}

function decodeEntities(text: string, inAttribute = false): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*)(;?)/g, (match, body: string, semi: string, offset: number) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      return codePointToString(parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10));
    }
    const whole = lookupEntity(body, semi === ";");
    if (whole !== undefined) {
      if (inAttribute && semi === "" && text[offset + match.length] === "=") return match;
      return whole;
    }
    if (inAttribute) return match;
    for (let n = Math.min(body.length - 1, MAX_LEGACY_NAME_LENGTH); n >= 2; n--) {
      const prefix = lookupEntity(body.slice(0, n), false);
      if (prefix !== undefined) return prefix + body.slice(n) + semi;
    }
    return match;
  });
}

const ATTR = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of source.matchAll(ATTR)) {
    const key = m[1].toLowerCase();
    if (!(key in attrs)) attrs[key] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "", true);
  }
  return attrs;
}

const LIST_BARRIERS = ["ul", "ol", "table", "blockquote", "div", "td", "th"];

function closeImplied(stack: Element[], name: string): void {
  const top = stack[stack.length - 1];
  const popTo = (tags: string[], barriers: string[]): void => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (tags.includes(stack[i].tag)) { stack.length = i; return; }
      if (barriers.includes(stack[i].tag)) return;
    }
  };
  if (top.tag === "p" && CLOSES_P.has(name)) stack.pop();
  if (name === "a") popTo(["a"], ["td", "th", "table"]);
  else if (name === "li") popTo(["li"], LIST_BARRIERS);
  else if (name === "dt" || name === "dd") popTo(["dt", "dd"], LIST_BARRIERS);
  else if (name === "td" || name === "th") popTo(["td", "th"], ["table"]);
  else if (name === "tr") popTo(["tr"], ["table"]);
  else if (name === "thead" || name === "tbody" || name === "tfoot") {
    popTo(["thead", "tbody", "tfoot"], ["table"]);
    popTo(["tr"], ["table"]);
  }
}

function tagEnd(html: string, from: number): number {
  let i = from;
  let named = false;
  // As in the HTML tokenizer, an = opens a value only after an attribute name.
  while (i < html.length) {
    const c = html[i++];
    if (c === ">") return i;
    if (c !== "=" || !named) {
      named = c !== "/" && (named || !/\s/.test(c));
      continue;
    }
    named = false;
    while (/\s/.test(html[i] ?? "")) i++;
    const quote = html[i];
    if (quote === '"' || quote === "'") {
      const close = html.indexOf(quote, i + 1);
      if (close === -1) return -1;
      i = close + 1;
    } else {
      while (/[^\s>]/.test(html[i] ?? "")) i++;
    }
  }
  return -1;
}

function scanTag(html: string, at: number): Tag | "unterminated" | undefined {
  const closing = html[at + 1] === "/";
  const nameStart = at + (closing ? 2 : 1);
  if (!/[a-zA-Z]/.test(html[nameStart] ?? "")) return undefined;
  let nameEnd = nameStart + 1;
  while (nameEnd < html.length && !/[\s/>]/.test(html[nameEnd])) nameEnd++;
  const end = closing ? html.indexOf(">", nameEnd) + 1 || -1 : tagEnd(html, nameEnd);
  if (end === -1) return "unterminated";
  const attrs = html.slice(nameEnd, end - 1);
  return { name: html.slice(nameStart, nameEnd).toLowerCase(), closing, selfClosing: !closing && endsSelfClosed(attrs), attrs, end };
}

function endsSelfClosed(attrs: string): boolean {
  if (!attrs.endsWith("/")) return false;
  let last: RegExpExecArray | undefined;
  for (const m of attrs.matchAll(ATTR)) last = m;
  return !(last?.[4] !== undefined && last.index + last[0].length === attrs.length);
}

const COMMENT_END = /--!?>/g;

function commentEnd(html: string, at: number): number {
  if (html[at + 4] === ">") return at + 5;
  if (html.startsWith("->", at + 4)) return at + 6;
  COMMENT_END.lastIndex = at + 4;
  return COMMENT_END.exec(html) ? COMMENT_END.lastIndex : html.length;
}

function skipElement(html: string, name: string, from: number): number {
  if (!NESTING_SKIPPED.has(name)) {
    const pattern = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, "gi");
    pattern.lastIndex = from;
    if (!pattern.exec(html)) return html.length;
    const close = html.indexOf(">", pattern.lastIndex);
    return close === -1 ? html.length : close + 1;
  }
  let depth = 1;
  let at = html.indexOf("<", from);
  while (at !== -1) {
    if (html.startsWith("<!--", at)) {
      at = html.indexOf("<", commentEnd(html, at));
      continue;
    }
    if (FOREIGN.has(name) && html.startsWith("<![CDATA[", at)) {
      const close = html.indexOf("]]>", at + 9);
      if (close === -1) return html.length;
      at = html.indexOf("<", close + 3);
      continue;
    }
    if (html[at + 1] === "!" || html[at + 1] === "?") {
      const close = html.indexOf(">", at + 2);
      if (close === -1) return html.length;
      at = html.indexOf("<", close + 1);
      continue;
    }
    const tag = scanTag(html, at);
    if (tag === "unterminated") return html.length;
    if (name === "template" && tag && !tag.closing && RAW_TEXT.has(tag.name)) {
      at = html.indexOf("<", skipElement(html, tag.name, tag.end));
      continue;
    }
    if (tag?.name === name && !(FOREIGN.has(name) && tag.selfClosing)) {
      depth += tag.closing ? -1 : 1;
      if (depth === 0) return tag.end;
    }
    at = html.indexOf("<", tag ? tag.end : at + 1);
  }
  return html.length;
}

function textStart(html: string, from: number, to: number): number {
  for (let i = from; i < to; i++) if (!HTML_SPACE.includes(html[i])) return i;
  return -1;
}

function skipHead(html: string, from: number): number {
  let pos = from;
  for (;;) {
    const at = html.indexOf("<", pos);
    const text = textStart(html, pos, at === -1 ? html.length : at);
    if (text !== -1) return text;
    if (at === -1) return html.length;
    if (html.startsWith("<!--", at)) {
      pos = commentEnd(html, at);
      continue;
    }
    if (html[at + 1] === "!" || html[at + 1] === "?") {
      const close = html.indexOf(">", at + 2);
      if (close === -1) return html.length;
      pos = close + 1;
      continue;
    }
    const tag = scanTag(html, at);
    if (tag === "unterminated") return html.length;
    if (!tag) {
      if (html[at + 1] !== "/") return at;
      const close = html.indexOf(">", at + 2);
      if (close === -1) return html.length;
      pos = close + 1;
      continue;
    }
    if (tag.closing) {
      if (tag.name === "head") return tag.end;
      pos = tag.end;
      continue;
    }
    if (!HEAD_CONTENT.has(tag.name)) return at;
    pos = SKIPPED.has(tag.name) ? skipElement(html, tag.name, tag.end) : tag.end;
  }
}

const STRUCTURE_SLACK = 3;
const REQUIRED_CHILDREN = new Map([
  ["ul", ["li"]],
  ["ol", ["li"]],
  ["table", ["caption", "thead", "tbody", "tfoot", "tr"]],
  ["thead", ["tr"]],
  ["tbody", ["tr"]],
  ["tfoot", ["tr"]],
  ["tr", ["td", "th"]],
]);

function keepsStructure(parent: string, child: string, depth: number): boolean {
  return depth <= MAX_DEPTH + STRUCTURE_SLACK && (REQUIRED_CHILDREN.get(parent)?.includes(child) ?? false);
}

function parse(html: string): Element {
  const root: Element = { tag: "#root", attrs: {}, children: [] };
  const stack: Element[] = [root];
  const top = (): Element => stack[stack.length - 1];
  const flattened: string[] = [];
  const flattenedCount = new Map<string, number>();
  let flattenedAt = 0;
  const clearFlattened = (): void => {
    flattened.length = 0;
    flattenedCount.clear();
  };
  let i = 0;
  while (i < html.length) {
    if (html[i] !== "<") {
      const next = html.indexOf("<", i);
      const end = next === -1 ? html.length : next;
      top().children.push(decodeEntities(html.slice(i, end)));
      i = end;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      i = commentEnd(html, i);
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const close = html.indexOf(">", i + 2);
      i = close === -1 ? html.length : close + 1;
      continue;
    }
    if (html[i + 1] === "/" && !/[a-zA-Z]/.test(html[i + 2] ?? "")) break;
    const tag = scanTag(html, i);
    if (tag === "unterminated") break;
    if (!tag) {
      top().children.push("<");
      i++;
      continue;
    }
    i = tag.end;
    if (tag.closing) {
      if (flattenedCount.get(tag.name)) {
        let name: string | undefined;
        do {
          name = flattened.pop();
          flattenedCount.set(name as string, (flattenedCount.get(name as string) ?? 1) - 1);
        } while (name !== tag.name);
        if (BLOCK.has(tag.name)) top().children.push("\n");
        continue;
      }
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag.name) {
          stack.length = k;
          clearFlattened();
          break;
        }
      }
      continue;
    }
    if (SKIPPED.has(tag.name)) {
      if (FOREIGN.has(tag.name) && tag.selfClosing) continue;
      i = tag.name === "head" ? skipHead(html, i) : skipElement(html, tag.name, i);
      continue;
    }
    closeImplied(stack, tag.name);
    if (flattened.length && stack.length !== flattenedAt) clearFlattened();
    if (!VOID.has(tag.name) && stack.length > MAX_DEPTH && !keepsStructure(top().tag, tag.name, stack.length)) {
      if (!flattened.length) flattenedAt = stack.length;
      flattened.push(tag.name);
      flattenedCount.set(tag.name, (flattenedCount.get(tag.name) ?? 0) + 1);
      if (BLOCK.has(tag.name)) top().children.push("\n");
      continue;
    }
    const el: Element = { tag: tag.name, attrs: parseAttrs(tag.attrs), children: [] };
    top().children.push(el);
    if (!VOID.has(tag.name)) stack.push(el);
  }
  return root;
}

function textContent(node: Node): string {
  return typeof node === "string" ? node : node.children.map(textContent).join("");
}

function escapeEntityLike(text: string): string {
  return text.replace(/&(?=#?[a-zA-Z0-9]+;)/g, "\\&");
}

function escapeText(text: string): string {
  const collapsed = text.replace(/[ \t\r\n\f]+/g, " ");
  return escapeEntityLike(
    collapsed.replace(/[\\*_`[\]<~]/g, (c, offset: number) =>
      c === "_" && WORD.test(collapsed[offset - 1] ?? "") && WORD.test(collapsed[offset + 1] ?? "") ? c : `\\${c}`,
    ),
  );
}

function isSafeUrl(value: string): boolean {
  const plain = value.replace(/^[\u0000- ]+/, "").replace(/[\t\n\r]/g, "");
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(plain)?.[1];
  return scheme === undefined || SAFE_SCHEMES.has(scheme.toLowerCase());
}

function safeUrlOf(...candidates: (string | undefined)[]): string | undefined {
  for (const candidate of candidates) {
    const value = candidate?.trim();
    if (value && isSafeUrl(value)) return value;
  }
  return undefined;
}

function join(out: string, piece: string): string {
  if (piece.startsWith("[") && out.endsWith("!")) return `${out.slice(0, -1)}\\!${piece}`;
  return out + piece;
}

function escapeLineStarts(text: string): string {
  return text.replace(/^( {0,3})(?:([-+])(?=[ \t]|$)|(\d{1,9})([.)])(?=[ \t]|$)|(#{1,6})(?=[ \t]|$)|(>)|(={3,}|-{3,}|~{3,}))/gm,
    (_m, sp: string, bullet?: string, num?: string, sep?: string, hashes?: string, gt?: string, run?: string) => {
      if (num !== undefined) return `${sp}${num}\\${sep}`;
      return `${sp}\\${bullet ?? hashes ?? gt ?? run}`;
    });
}

function urlOf(value: string): string {
  return escapeEntityLike(value.trim().replace(/\s/g, (c) => encodeURIComponent(c)).replace(/([\\()])/g, "\\$1").replace(/^</, "\\<"));
}

function titleOf(value: string | undefined): string {
  const title = (value ?? "").replace(/\s+/g, " ").trim();
  return title ? ` "${escapeEntityLike(title.replace(/(["\\])/g, "\\$1"))}"` : "";
}

function codeSpan(code: string): string {
  if (!code) return "";
  const runs: string[] = code.match(/`+/g) ?? [];
  let ticks = "`";
  while (runs.includes(ticks)) ticks += "`";
  const pad = /^`|`$/.test(code) ? " " : "";
  return `${ticks}${pad}${code}${pad}${ticks}`;
}

const LOOKAHEAD = 4;
const UNSCANNED = "\u0000";

function firstCodePoint(text: string): string {
  const code = text.codePointAt(0);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function lastCodePoint(text: string): string {
  const end = text.length;
  if (end > 1 && /[\udc00-\udfff]/.test(text[end - 1]) && /[\ud800-\udbff]/.test(text[end - 2])) return text.slice(end - 2);
  return text.slice(end - 1);
}

function imageSource(node: Element): string | undefined {
  return safeUrlOf(node.attrs.src, node.attrs["data-src"]);
}

function isCheckbox(node: Element): boolean {
  return node.attrs.type?.toLowerCase() === "checkbox";
}

function firstChar(node: Node): string {
  if (typeof node === "string") return firstCodePoint(node);
  if (node.tag === "br") return "\n";
  if (node.tag === "img") return imageSource(node) ? "[" : "";
  if (node.tag === "input") return isCheckbox(node) ? "[" : "";
  if (BLOCK.has(node.tag)) return " ";
  for (let i = 0; i < Math.min(node.children.length, LOOKAHEAD); i++) {
    const c = firstChar(node.children[i]);
    if (c) return c;
  }
  return node.children.length > LOOKAHEAD ? UNSCANNED : "";
}

function nextChar(nodes: Node[], from: number): string {
  for (let j = from; j < Math.min(nodes.length, from + LOOKAHEAD); j++) {
    const c = firstChar(nodes[j]);
    if (c) return c;
  }
  return nodes.length > from + LOOKAHEAD ? UNSCANNED : "";
}

function fitPiece(piece: string, last: string, atStart = false): string {
  if (last === "\n" && piece.startsWith("  \n")) return `\\\n${piece.slice(3)}`;
  if (piece.startsWith(" ") && (last === " " || last === "\n" || (atStart && last === ""))) return piece.slice(1);
  return piece;
}

const SPACE = /\s/;

function collapseBreaks(text: string): string {
  let out = "";
  let copied = 0;
  let i = 0;
  while (i < text.length) {
    let j = i;
    let runEnd = i;
    for (;;) {
      if (text.startsWith("\\\n", j)) {
        j += 2;
        continue;
      }
      runEnd = j;
      let newline = false;
      while (runEnd < text.length && SPACE.test(text[runEnd])) {
        if (text[runEnd] === "\n") newline = true;
        runEnd++;
      }
      if (!newline) break;
      j = runEnd;
    }
    if (j > i) {
      out += `${text.slice(copied, i)} `;
      copied = j;
      i = j;
    } else {
      i = runEnd > i ? runEnd : i + 1;
    }
  }
  return out + text.slice(copied);
}

function trimBreaks(text: string): string {
  const trimmed = text.trim();
  let start = 0;
  while (trimmed.startsWith("\\\n", start)) start += 2;
  let end = trimmed.length;
  while (end - 2 >= start && trimmed[end - 2] === "\n" && trimmed[end - 1] === "\\") end -= 2;
  const core = trimmed.slice(start, end);
  return (core === "\\" ? "" : core).trim();
}

function emphasisKind(node: Node): "strong" | "em" | "del" | undefined {
  if (typeof node === "string") return undefined;
  const kind = EMPHASIS.get(node.tag);
  return kind as "strong" | "em" | "del" | undefined;
}

function mergeEmphasis(nodes: Node[]): Node[] {
  const out: Node[] = [];
  let owned = false;
  for (const node of nodes) {
    const previous = out[out.length - 1];
    const kind = emphasisKind(node);
    if (kind !== undefined && previous !== undefined && emphasisKind(previous) === kind && !containsBlock(previous as Element) && !containsBlock(node as Element)) {
      const target = previous as Element;
      const children = (node as Element).children;
      if (owned) pushAll(target.children, children);
      else out[out.length - 1] = { tag: target.tag, attrs: target.attrs, children: [...target.children, ...children] };
      owned = true;
    } else {
      out.push(node);
      owned = false;
    }
  }
  return out;
}

function inlineNodes(source: Node[]): string {
  const nodes = mergeEmphasis(source);
  let out = "";
  let last = "";
  nodes.forEach((node, i) => {
    const piece = fitPiece(inline(node, last, nextChar(nodes, i + 1)), last);
    if (piece) {
      out = join(out, piece);
      last = lastCodePoint(piece);
    }
  });
  return out;
}

const PUNCTUATION = /[\p{P}\p{S}]/u;

function isBoundary(char: string): boolean {
  return char === "" || SPACE.test(char) || PUNCTUATION.test(char);
}

function wrap(kind: "strong" | "em" | "del", inner: string, prev: string, next: string): string {
  const core = trimBreaks(inner);
  if (!core) return inner.length ? " " : "";
  const lead = /^\s/.test(inner) ? " " : "";
  const trail = /\s$/.test(inner) ? " " : "";
  const before = lead ? " " : prev;
  const after = trail ? " " : next;
  const first = firstCodePoint(core);
  const end = lastCodePoint(core);
  const opens = !PUNCTUATION.test(first) || isBoundary(before);
  const closes = !PUNCTUATION.test(end) || isBoundary(after);
  if (!opens || !closes) return `${lead}<${kind}>${core}</${kind}>${trail}`;
  const mark = kind === "em" ? (isBoundary(before) && isBoundary(after) ? "_" : "*") : EMPHASIS_MARK[kind];
  return `${lead}${mark}${core}${mark}${trail}`;
}

function inline(node: Node, prev: string, next: string): string {
  if (typeof node === "string") return escapeText(node);
  const inner = (): string => inlineNodes(node.children);
  switch (node.tag) {
    case "br": return "  \n";
    case "wbr": return "";
    case "strong": case "b": return wrap("strong", inner(), prev, next);
    case "em": case "i": case "cite": return wrap("em", inner(), prev, next);
    case "del": case "s": case "strike": return wrap("del", inner(), prev, next);
    case "input": return isCheckbox(node) ? ("checked" in node.attrs ? "[x]" : "[ ]") : "";
    case "code": case "kbd": case "samp": case "tt": return codeSpan(textContent(node).replace(/\s+/g, " ").trim());
    case "a": {
      const label = inner();
      const text = trimBreaks(label);
      if (!text) return label.length ? " " : "";
      const lead = /^\s/.test(label) ? " " : "";
      const trail = /\s$/.test(label) ? " " : "";
      const href = safeUrlOf(node.attrs.href);
      return href ? `${lead}[${text}](${urlOf(href)}${titleOf(node.attrs.title)})${trail}` : `${lead}${text}${trail}`;
    }
    case "img": {
      const src = imageSource(node);
      if (!src) return "";
      const alt = escapeEntityLike((node.attrs.alt ?? "").replace(/\s+/g, " ").trim().replace(/([[\]\\])/g, "\\$1"));
      return `![${alt}](${urlOf(src)}${titleOf(node.attrs.title)})`;
    }
    default: {
      if (!BLOCK.has(node.tag)) return inner();
      const text = inner().trim();
      return text ? ` ${text} ` : " ";
    }
  }
}

function elementsOf(node: Element, ...tags: string[]): Element[] {
  return node.children.filter((c): c is Element => typeof c !== "string" && tags.includes(c.tag));
}

function listChildren(node: Element): Node[] {
  return node.children.flatMap((c) => {
    if (typeof c === "string" || !BLOCK.has(c.tag) || ["li", "ul", "ol"].includes(c.tag)) return [c];
    const inner = listChildren(c);
    const edge: Element = { tag: "div", attrs: {}, children: [] };
    return inner.some((n) => typeof n !== "string" && n.tag === "li") ? [edge, ...inner, edge] : [c];
  });
}

function pushAll<T>(target: T[], items: T[]): void {
  for (const item of items) target.push(item);
}

function tableRows(table: Element): Row[] {
  const groups: Element[][] = [];
  let direct: Element[] | undefined;
  for (const child of elementsOf(table, "thead", "tbody", "tfoot", "tr")) {
    if (child.tag === "tr") {
      if (!direct) groups.push((direct = []));
      direct.push(child);
    } else {
      direct = undefined;
      groups.push(elementsOf(child, "tr"));
    }
  }
  const rows: Row[] = [];
  for (const group of groups) {
    const end = rows.length + group.length;
    for (const el of group) rows.push({ el, end });
  }
  return rows;
}

const blockCache = new WeakMap<Element, boolean>();

function containsBlock(node: Element): boolean {
  let found = blockCache.get(node);
  if (found === undefined) {
    found = node.children.some((c) => typeof c !== "string" && (BLOCK.has(c.tag) || containsBlock(c)));
    blockCache.set(node, found);
  }
  return found;
}

const tableCache = new WeakMap<Element, boolean>();

function containsTable(node: Element): boolean {
  let found = tableCache.get(node);
  if (found === undefined) {
    found = node.children.some((c) => typeof c !== "string" && (c.tag === "table" || containsTable(c)));
    tableCache.set(node, found);
  }
  return found;
}

function cellLines(parts: Block[], options: Options): string[] {
  return parts.flatMap((part): string[] => {
    if (part.kind === "quote") return cellLines(part.children, options);
    if (part.kind === "text") {
      if (part.code === undefined) return part.md.split(/(?: {2,}|\\)?\n/).map((line) => line.trim()).filter(Boolean);
      const code = codeSpan(part.code.replace(/\s+/g, " ").trim());
      return code ? [code] : [];
    }
    let n = part.first;
    return part.items.map((item) => {
      const marker = part.ordered ? `${n}${part.step === -1 ? "\\." : "."} ` : `${options.bulletMarker} `;
      n += part.step;
      return `${marker}${cellLines(item, options).join("<br>")}`.trimEnd();
    });
  });
}

function spanOf(value: string | undefined, max: number): number {
  const span = Number.parseInt(value ?? "", 10);
  return Number.isInteger(span) && span > 1 ? Math.min(span, max) : 1;
}

function renderTable(table: Element, options: Options): Block[] {
  const rows = tableRows(table);
  const captions = elementsOf(table, "caption").flatMap((c) => blocks(c.children, options));
  const cellsOf = (row: Row): Element[] => elementsOf(row.el, "td", "th");
  if (!rows.length) return captions;
  if (rows.some((r) => cellsOf(r).some(containsTable)) || rows.some((r) => cellsOf(r).length === 0)) {
    const flat = [...captions];
    for (const row of rows) for (const cell of cellsOf(row)) pushAll(flat, blocks(cell.children, options));
    return flat;
  }
  const text = (cell: Element): string =>
    (containsBlock(cell)
      ? cellLines(blocks(cell.children, options), options).join("<br>")
      : collapseBreaks(inlineNodes(cell.children))
    ).replace(/\|/g, "\\|").trim();
  const spend = (cells: number): void => {
    options.budget.cells -= cells;
    if (options.budget.cells < 0) throw new Error(`tables have more than ${MAX_TOTAL_CELLS} cells in total`);
  };
  const grid: string[][] = rows.map(() => []);
  let placed = 0;
  let width = 0;
  rows.forEach((row, r) => {
    let col = 0;
    for (const cell of cellsOf(row)) {
      while (grid[r][col] !== undefined) col++;
      const colspan = spanOf(cell.attrs.colspan, 1000);
      const left = row.end - r;
      const rowspan = Number.parseInt(cell.attrs.rowspan ?? "", 10) === 0 ? left : spanOf(cell.attrs.rowspan, left);
      placed += colspan * rowspan;
      if (placed > MAX_TABLE_CELLS) throw new Error(`table has more than ${MAX_TABLE_CELLS} cells`);
      spend(colspan * rowspan);
      const value = text(cell);
      for (let dr = 0; dr < rowspan; dr++) {
        for (let dc = 0; dc < colspan; dc++) grid[r + dr][col + dc] = dr === 0 && dc === 0 ? value : "";
      }
      col += colspan;
      width = Math.max(width, col);
    }
  });
  if (width * rows.length > MAX_TABLE_CELLS) throw new Error(`table has more than ${MAX_TABLE_CELLS} cells`);
  spend(Math.max(0, width * rows.length - placed));
  const line = (cells: string[]): string => {
    const padded: string[] = [];
    for (let c = 0; c < width; c++) padded.push(cells[c] ?? "");
    return `| ${padded.join(" | ")} |`;
  };
  const first = cellsOf(rows[0]);
  const headerFirst = first.every((c) => c.tag === "th");
  const header = headerFirst ? grid[0] : [];
  const body = (headerFirst ? grid.slice(1) : grid).map(line);
  return [...captions, { kind: "text", md: [line(header), line(Array(width).fill("---")), ...body].join("\n") }];
}

function preText(pre: Element): string {
  const parts: string[] = [];
  let lineStart = true;
  const add = (text: string): void => {
    if (!text) return;
    parts.push(text);
    lineStart = text.endsWith("\n");
  };
  const walk = (node: Node): void => {
    if (typeof node === "string") return add(node);
    if (node.tag === "br") return add("\n");
    const block = BLOCK.has(node.tag);
    if (block && !lineStart) add("\n");
    for (const child of node.children) walk(child);
    if (block && !lineStart) add("\n");
  };
  for (const child of pre.children) walk(child);
  return parts.join("");
}

function blocks(source: Node[], options: Options): Block[] {
  const nodes = mergeEmphasis(source);
  const out: Block[] = [];
  let buffer = "";
  let last = "";
  const flush = (): void => {
    const text = escapeLineStarts(trimBreaks(buffer.replace(/ {2,}\n/g, "  \n").replace(/(?<! ) \n/g, "\n")));
    if (text) out.push({ kind: "text", md: text });
    buffer = "";
    last = "";
  };
  nodes.forEach((node, i) => {
    if (typeof node === "string" || (!BLOCK.has(node.tag) && (node.tag === "a" || !containsBlock(node)))) {
      const piece = fitPiece(inline(node, last, nextChar(nodes, i + 1)), last, true);
      if (piece) {
        buffer = join(buffer, piece);
        last = lastCodePoint(piece);
      }
      return;
    }
    flush();
    const children = (): Block[] => blocks(node.children, options);
    switch (node.tag) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": {
        const text = collapseBreaks(inlineNodes(node.children)).trim();
        const level = Number(node.tag[1]);
        if (!text) break;
        if (options.headingStyle === "setext" && level <= 2) {
          const safe = escapeLineStarts(text);
          out.push({ kind: "text", md: `${safe}\n${(level === 1 ? "=" : "-").repeat(Math.max(safe.length, 3))}` });
        } else {
          out.push({ kind: "text", md: `${"#".repeat(level)} ${text.replace(/(^| )(#+)$/, "$1\\$2")}` });
        }
        break;
      }
      case "hr": out.push({ kind: "text", md: "---" }); break;
      case "pre": {
        const code = node.children.find((c): c is Element => typeof c !== "string" && c.tag === "code");
        const lang = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(code?.attrs.class ?? node.attrs.class ?? "")?.[1] ?? "";
        const body = preText(node).replace(/^\n/, "").replace(/\n$/, "");
        let longest = 2;
        for (const run of body.match(/^ {0,3}`{3,}/gm) ?? []) longest = Math.max(longest, run.trim().length);
        const fence = "`".repeat(longest + 1);
        out.push({ kind: "text", md: `${fence}${lang}\n${body}\n${fence}`, code: body });
        break;
      }
      case "blockquote": {
        const inner = children();
        if (inner.length) out.push({ kind: "quote", children: inner });
        break;
      }
      case "ul": case "ol": {
        const start = Number.parseInt(node.attrs.start ?? "", 10);
        const ordered = node.tag === "ol";
        const items: Block[][] = [];
        let stray: Node[] = [];
        const flushStray = (): void => {
          pushAll(items[items.length - 1] ?? out, blocks(stray, options));
          stray = [];
        };
        for (const child of listChildren(node)) {
          if (typeof child === "string" || child.tag !== "li") {
            stray.push(child);
            continue;
          }
          flushStray();
          items.push(blocks(child.children, options));
        }
        flushStray();
        if (items.length) {
          const reversed = ordered && Object.hasOwn(node.attrs, "reversed");
          out.push({
            kind: "list",
            ordered,
            first: ordered && Number.isSafeInteger(start) && (start >= 0 || reversed) ? start : reversed ? items.length : 1,
            step: reversed ? -1 : 1,
            loose: items.some((parts) => parts.filter((p) => p.kind !== "list").length > 1),
            items,
          });
        }
        break;
      }
      case "table": pushAll(out, renderTable(node, options)); break;
      default: pushAll(out, children());
    }
  });
  flush();
  return out;
}

class OutputTooLarge extends Error {}

type Scope = { lead: string; cont: string; pending: boolean; all: string; blank: string };

class Writer {
  size = -1;
  private readonly lines: string[] = [];
  private readonly scopes: Scope[] = [];
  private pending = 0;
  private readonly options: Options;
  private readonly limit: number | undefined;

  constructor(options: Options, limit: number | undefined) {
    this.options = options;
    this.limit = limit;
  }

  result(): string {
    return this.lines.join("\n");
  }

  write(blocks: Block[], tight = false): void {
    let previous: Block | undefined;
    let previousAlt = false;
    for (const block of blocks) {
      if (previous) {
        const joins = tight && block.kind === "list" && !(block.ordered && block.first !== 1) && previous.kind !== "list";
        if (!joins) this.blank();
      }
      const alt: boolean =
        block.kind === "list" && previous?.kind === "list" && previous.ordered === block.ordered && !previousAlt;
      if (block.kind === "text") this.text(block.md);
      else if (block.kind === "quote") this.quote(block.children);
      else this.list(block, alt);
      previous = block;
      previousAlt = alt;
    }
  }

  private emit(prefix: string, text: string): void {
    this.size += prefix.length + text.length + 1;
    if (this.limit !== undefined) {
      if (this.size > this.limit) throw new OutputTooLarge();
      this.lines.push(prefix + text);
    }
  }

  private prefix(): string {
    const top = this.scopes[this.scopes.length - 1];
    if (!this.pending) return top ? top.all : "";
    let prefix = "";
    for (const scope of this.scopes) {
      prefix += scope.pending ? scope.lead : scope.cont;
      scope.pending = false;
    }
    this.pending = 0;
    return prefix;
  }

  private blank(): void {
    const top = this.scopes[this.scopes.length - 1];
    this.emit(top ? top.blank : "", "");
  }

  private text(md: string): void {
    for (const line of md.split("\n")) {
      if (line) this.emit(this.prefix(), line);
      else this.blank();
    }
  }

  private enter(scope: Omit<Scope, "all" | "blank"> & { quote: boolean }): void {
    const parent = this.scopes[this.scopes.length - 1];
    const all = (parent ? parent.all : "") + scope.cont;
    const blank = scope.quote ? `${parent ? parent.all : ""}>` : parent ? parent.blank : "";
    this.scopes.push({ lead: scope.lead, cont: scope.cont, pending: scope.pending, all, blank });
    if (scope.pending) this.pending++;
  }

  private leave(): void {
    const scope = this.scopes.pop();
    if (scope?.pending) this.pending--;
  }

  private quote(children: Block[]): void {
    this.enter({ lead: "> ", cont: "> ", pending: false, quote: true });
    this.write(children);
    this.leave();
  }

  private list(block: Extract<Block, { kind: "list" }>, alt: boolean): void {
    const delimiter = alt ? ")" : ".";
    const bullet = alt ? NEXT_BULLET[this.options.bulletMarker] : this.options.bulletMarker;
    let n = block.first;
    block.items.forEach((item, index) => {
      if (index > 0 && (block.loose || block.step === -1)) this.blank();
      const marker = block.ordered ? `${n}${block.step === -1 ? "\\." : delimiter} ` : `${bullet} `;
      n += block.step;
      this.enter({ lead: marker, cont: " ".repeat(marker.length), pending: true, quote: false });
      if (item.length) this.write(item, true);
      else this.emit(this.prefix().trimEnd(), "");
      this.leave();
    });
  }
}

function render(blocks: Block[], options: Options): string {
  try {
    const writer = new Writer(options, MAX_OUTPUT_LENGTH);
    writer.write(blocks);
    return writer.result();
  } catch (error) {
    if (!(error instanceof OutputTooLarge)) throw error;
    const counter = new Writer(options, undefined);
    counter.write(blocks);
    throw new FunctionError(
      `The Markdown would be ${counter.size} characters long and the limit is ${MAX_OUTPUT_LENGTH}. Send less HTML or less deeply nested HTML.`,
      { errorCode: "OUTPUT_TOO_LARGE" },
    );
  }
}

function main(input: HtmlToMarkdownInput, _ctx: JobContext): HtmlToMarkdownOutput {
  if (typeof input.html !== "string") throw new Error("html must be a string");
  if (input.html.length > MAX_HTML_LENGTH) throw new Error(`html is longer than ${MAX_HTML_LENGTH} characters`);
  if (input.headingStyle !== undefined && input.headingStyle !== "" && input.headingStyle !== "atx" && input.headingStyle !== "setext") {
    throw new Error("headingStyle must be atx or setext");
  }
  if (input.bulletMarker !== undefined && !["", "-", "*", "+"].includes(input.bulletMarker)) {
    throw new Error("bulletMarker must be -, * or +");
  }
  const options: Options = {
    headingStyle: input.headingStyle || "atx",
    bulletMarker: input.bulletMarker || "-",
    budget: { cells: MAX_TOTAL_CELLS },
  };
  return { markdown: render(blocks(parse(input.html).children, options), options) };
}

export default defineFunction({
  name: "htmlToMarkdown",
  description:
    "Converts HTML text to Markdown without running scripts or loading anything. Keeps only http, https, mailto, tel and relative links and image sources, and writes the text of any other link. Elements nested deeper than 200 levels are flattened. Fails with the error code OUTPUT_TOO_LARGE when the Markdown would be longer than 4,000,000 characters.",
  input: {
    type: "object",
    properties: {
      html: {
        type: "string",
        description:
          "The HTML text to convert, up to 1,000,000 characters. A table cell with block content, such as a list, stays in its table row and its blocks are joined with br tags.",
      },
      headingStyle: {
        type: "string",
        enum: ["", "atx", "setext"],
        default: "atx",
        description: "Heading style. atx writes # marks. setext underlines level 1 and 2 headings.",
      },
      bulletMarker: {
        type: "string",
        enum: ["", "-", "*", "+"],
        default: "-",
        description: "The character that starts each item of an unordered list.",
      },
    },
    required: ["html"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: { markdown: { type: "string", description: "The converted Markdown text." } },
    required: ["markdown"],
    additionalProperties: false,
  },
  handler: main,
});
