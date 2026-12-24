import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { HTMLElement, type Node, parse, TextNode } from "node-html-parser";

export const MAX_HTML_CHARS = 1_000_000;
const MAX_TITLE_CHARS = 300;
const MIN_PARAGRAPH_CHARS = 25;
const LINK_HEAVY = 0.6;

const DROPPED = new Set([
  "script", "style", "noscript", "template", "head", "title", "meta", "link", "svg", "canvas", "iframe", "object", "embed", "audio", "video",
  "nav", "aside", "footer", "form", "button", "select", "input", "textarea", "dialog", "menu",
]);
const DROPPED_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog", "alert", "menu"]);
const KEPT_ALWAYS = new Set(["html", "body", "main", "article"]);
const INLINE = new Set([
  "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "font", "i", "kbd", "label", "mark", "q",
  "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "img", "picture", "wbr", "td", "th",
]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const LINK_HEAVY_TAGS = new Set(["ul", "ol", "table", "div", "section", "p"]);
// Class and id names of page furniture, as whole words between spaces, hyphens and underscores.
const NOISE =
  /(?:^|[\s_-])(?:ad|ads|advert\w*|banner|breadcrumbs?|comments?|cookies?|disqus|footer|menu|modal|nav|navbar|navigation|newsletter|pagination|popup|promo|related|share|sharing|sidebar|social|sponsor\w*|subscribe|toolbar|widget)(?:$|[\s_-])/i;
const CONTENT = /article|body|column|content|main/i;

type Info = {
  parent: Info | undefined;
  dropped: boolean;
  chars: number;
  linkChars: number;
  links: number;
  commas: number;
  score: number;
};

const tagOf = (element: HTMLElement): string => (element.tagName ?? "").toLowerCase();
const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();

function plainText(root: Node): string {
  const parts: string[] = [];
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (node instanceof TextNode) parts.push(node.text);
    else if (node instanceof HTMLElement && (node === root || !DROPPED.has(tagOf(node)))) {
      for (let i = node.childNodes.length - 1; i >= 0; i -= 1) stack.push(node.childNodes[i] as Node);
    }
  }
  return squeeze(parts.join(""));
}

function isDropped(element: HTMLElement, tag: string, inContent: boolean): boolean {
  if (DROPPED.has(tag)) return true;
  if (tag === "header" && !inContent) return true;
  if (element.hasAttribute("hidden") || element.getAttribute("aria-hidden") === "true") return true;
  if (DROPPED_ROLES.has((element.getAttribute("role") ?? "").toLowerCase())) return true;
  if (KEPT_ALWAYS.has(tag)) return false;
  const names = `${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`.slice(0, 500);
  return NOISE.test(names) && !CONTENT.test(names);
}

type Page = { infos: Map<HTMLElement, Info>; title: string };

// One walk over the page: marks what to drop, adds up text and link sizes, and scores the parents of paragraphs.
function measure(root: HTMLElement): Page {
  const infos = new Map<HTMLElement, Info>();
  let pageTitle = "";
  let socialTitle = "";
  let heading = "";
  type Frame = { node: Node; parent: Info | undefined; inContent: boolean; inLink: boolean; inHeading: boolean; done: boolean };
  const stack: Frame[] = [{ node: root, parent: undefined, inContent: false, inLink: false, inHeading: false, done: false }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1] as Frame;
    const { node, parent } = frame;
    if (node instanceof TextNode) {
      stack.pop();
      if (parent) {
        const size = squeeze(node.rawText).length;
        parent.chars += size;
        if (frame.inLink) parent.linkChars += size;
        for (let at = node.rawText.indexOf(","); at >= 0; at = node.rawText.indexOf(",", at + 1)) parent.commas += 1;
      }
      continue;
    }
    if (!(node instanceof HTMLElement)) {
      stack.pop();
      continue;
    }
    if (frame.done) {
      stack.pop();
      const info = infos.get(node) as Info;
      if (info.dropped || !parent) continue;
      parent.chars += info.chars;
      parent.linkChars += info.linkChars;
      parent.links += info.links;
      parent.commas += info.commas;
      if (tagOf(node) === "p" && info.chars >= MIN_PARAGRAPH_CHARS) {
        const points = 1 + info.commas + Math.min(Math.floor(info.chars / 100), 3);
        parent.score += points;
        if (parent.parent) parent.parent.score += points / 2;
      }
      continue;
    }
    frame.done = true;
    const tag = tagOf(node);
    const info: Info = { parent, dropped: isDropped(node, tag, frame.inContent), chars: 0, linkChars: 0, links: tag === "a" ? 1 : 0, commas: 0, score: 0 };
    infos.set(node, info);
    // A head is dropped as a whole, so its title and meta tags are read here.
    for (const element of tag === "head" ? node.childNodes : [node]) {
      if (!(element instanceof HTMLElement)) continue;
      const name = tagOf(element);
      if (name === "title" && pageTitle === "") pageTitle = plainText(element);
      if (name === "meta" && socialTitle === "" && (element.getAttribute("property") ?? "").toLowerCase() === "og:title") {
        socialTitle = squeeze(element.getAttribute("content") ?? "");
      }
    }
    if (info.dropped) continue;
    // An h1 inside an h1 is skipped, so no text is read twice.
    if (tag === "h1" && heading === "" && !frame.inHeading) heading = plainText(node);
    const inHeading = frame.inHeading || tag === "h1";
    const inContent = frame.inContent || tag === "article" || tag === "main";
    const inLink = frame.inLink || tag === "a";
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
      stack.push({ node: node.childNodes[i] as Node, parent: info, inContent, inLink, inHeading, done: false });
    }
  }
  return { infos, title: (socialTitle || pageTitle || heading).slice(0, MAX_TITLE_CHARS) };
}

// The element whose paragraphs score highest, or else the largest article, the main element or the body.
function pickMain(root: HTMLElement, infos: Map<HTMLElement, Info>): HTMLElement {
  let best: HTMLElement | undefined;
  let bestScore = 0;
  let article: HTMLElement | undefined;
  let articleChars = 0;
  let main: HTMLElement | undefined;
  let body: HTMLElement | undefined;
  for (const [element, info] of infos) {
    if (info.dropped || info.chars === 0) continue;
    const score = info.score * (1 - info.linkChars / info.chars);
    if (score > bestScore) {
      best = element;
      bestScore = score;
    }
    const tag = tagOf(element);
    if (tag === "article" && info.chars > articleChars) {
      article = element;
      articleChars = info.chars;
    }
    if (!main && (tag === "main" || element.getAttribute("role") === "main")) main = element;
    if (!body && tag === "body") body = element;
  }
  return best ?? article ?? main ?? body ?? root;
}

// List items and table rows that follow each other are joined by one line break.
type Block = { text: string; kind: "" | "item" | "row" };

function render(main: HTMLElement, infos: Map<HTMLElement, Info>): string {
  const blocks: Block[] = [];
  let line: string[] = [];
  let lineEnd = "";
  let rowHasCell = false;
  let item = false;
  let itemStarts = false;
  const add = (text: string): void => {
    if (text === "") return;
    if (itemStarts && text.trim() !== "") {
      line.push("- ");
      item = true;
      itemStarts = false;
    }
    line.push(text);
    lineEnd = text.charAt(text.length - 1);
  };
  const flush = (): void => {
    const text = line.join("").replace(/ {2,}/g, " ").replace(/ *\n */g, "\n").trim();
    if (text !== "") blocks.push({ text, kind: item ? "item" : rowHasCell ? "row" : "" });
    line = [];
    lineEnd = "";
    rowHasCell = false;
    item = false;
  };
  const stack: Array<Node | "flush" | "itemEnd"> = [main];
  while (stack.length > 0) {
    const node = stack.pop() as Node | "flush" | "itemEnd";
    if (node === "flush" || node === "itemEnd") {
      flush();
      if (node === "itemEnd") itemStarts = false;
      continue;
    }
    if (node instanceof TextNode) {
      const text = node.text.replace(/\s+/g, " ");
      add(lineEnd === " " || lineEnd === "\n" ? text.trimStart() : text);
      continue;
    }
    if (!(node instanceof HTMLElement)) continue;
    const info = infos.get(node);
    if (!info || info.dropped) continue;
    const tag = tagOf(node);
    if (tag === "br") {
      add("\n");
      continue;
    }
    if (node !== main && LINK_HEAVY_TAGS.has(tag) && info.links >= 3 && info.linkChars > info.chars * LINK_HEAVY) continue;
    if (tag === "pre") {
      flush();
      const parts: string[] = [];
      const inner: Node[] = [node];
      while (inner.length > 0) {
        const part = inner.pop() as Node;
        if (part instanceof TextNode) parts.push(part.text);
        else if (part instanceof HTMLElement && tagOf(part) === "br") parts.push("\n");
        else if (part instanceof HTMLElement && !DROPPED.has(tagOf(part))) {
          for (let i = part.childNodes.length - 1; i >= 0; i -= 1) inner.push(part.childNodes[i] as Node);
        }
      }
      const code = parts.join("").replace(/\r\n?/g, "\n").replace(/^\n+/, "").trimEnd();
      if (code !== "") blocks.push({ text: code, kind: "" });
      continue;
    }
    if (tag === "td" || tag === "th") {
      if (rowHasCell) add(" | ");
      rowHasCell = true;
    }
    const block = !INLINE.has(tag);
    if (block) {
      flush();
      stack.push(tag === "li" ? "itemEnd" : "flush");
      if (tag === "li") itemStarts = true;
    }
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) stack.push(node.childNodes[i] as Node);
  }
  flush();
  let out = "";
  for (const [index, block] of blocks.entries()) {
    if (index > 0) out += block.kind !== "" && block.kind === blocks[index - 1]?.kind ? "\n" : "\n\n";
    out += block.text;
  }
  return out;
}

export function readableText(html: string): { title: string; text: string; characterCount: number } {
  if (html.length > MAX_HTML_CHARS) {
    throw new FunctionError(`The HTML has ${html.length} characters. The limit is ${MAX_HTML_CHARS}.`, {
      errorCode: "INPUT_TOO_LARGE",
    });
  }
  // parseNoneClosedTags leaves an unclosed element as it is. Without it the parser moves the children of
  // each one at the end, which takes minutes on a page with many unclosed elements.
  const root = parse(html, { blockTextElements: { script: true, noscript: true, style: true }, parseNoneClosedTags: true });
  const { infos, title } = measure(root);
  const text = render(pickMain(root, infos), infos);
  return { title, text, characterCount: text.length };
}

export default defineFunction({
  name: "readable-text",
  description: "Keeps the main text of an HTML page and drops menus, sidebars, footers, scripts and styles.",
  input: {
    type: "object",
    properties: {
      html: {
        type: "string",
        minLength: 1,
        maxLength: MAX_HTML_CHARS,
        description: "The HTML of one page, up to 1000000 characters.",
      },
    },
    required: ["html"],
    additionalProperties: false,
  },
  output: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "The title of the page, from its og:title, its title tag or its first h1. Empty when the page has none.",
      },
      text: {
        type: "string",
        description:
          "The main text as plain text. A blank line separates paragraphs and headings, a list item starts with a hyphen, and the cells of a table row are joined with |. Links keep their text and lose their address. Empty when the page has no text.",
      },
      characterCount: { type: "integer", description: "Number of characters in text." },
    },
    required: ["title", "text", "characterCount"],
    additionalProperties: false,
  },
  handler: (input) => readableText(input.html),
});
