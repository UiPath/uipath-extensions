import { defineFunction, FunctionError } from "@uipath/coded-functions-js-sdk";
import { HTMLElement, type Node, parse, TextNode } from "node-html-parser";

export const MAX_HTML_CHARS = 1_000_000;
const MAX_TITLE_CHARS = 300;
const MIN_PARAGRAPH_CHARS = 25;
const LINK_HEAVY = 0.6;

const DROPPED = new Set([
  "script", "style", "noscript", "template", "title", "meta", "base", "link", "svg", "canvas", "iframe", "object", "embed", "audio", "video",
  "nav", "aside", "footer", "button", "select", "input", "textarea", "dialog", "menu",
]);
const DROPPED_ROLES = new Set(["navigation", "banner", "contentinfo", "complementary", "search", "dialog", "alertdialog", "menu"]);
const KEPT_ALWAYS = new Set(["html", "head", "body", "main", "article"]);
// The tags that start a new line. Any other tag, such as a custom element, stays in its sentence.
const BLOCK = new Set([
  "", "html", "head", "body", "address", "article", "aside", "blockquote", "br", "caption", "center", "dd", "details", "dir", "div", "dl",
  "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "legend", "li",
  "main", "nav", "ol", "optgroup", "option", "p", "pre", "section", "summary", "table", "tbody", "tfoot", "thead", "tr", "ul",
]);
// Tags that mark up words inside a sentence. One of them never wraps the text of a page.
const PHRASING = new Set([
  "a", "abbr", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins", "kbd", "label", "mark",
  "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "var",
]);
// A wrapper counts as page furniture this many levels deep at most, one inside the other.
const MAX_WRAPPERS = 8;
const SIBLING_SHARE = 5;
const LISTS_AND_TABLES = new Set(["ul", "ol", "dl", "table"]);
const CONTENT_ROLES = new Set(["main", "article"]);
const PARTS_OF_A_WHOLE = new Set(["li", "dt", "dd", "td", "th", "tr", "tbody", "thead", "tfoot"]);
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const LINK_HEAVY_TAGS = new Set(["ul", "ol", "table", "div", "section", "p"]);
// Class and id names of page furniture, as whole words between spaces, hyphens and underscores.
const NOISE =
  /(?:^|[\s_-])(?:ad|ads|advert\w*|banner|breadcrumbs?|comments?|cookies?|disqus|footer|menu|modal|nav|navbar|navigation|newsletter|pagination|popup|promo|related|share|sharing|sidebar|social|sponsor\w*|subscribe)(?:$|[\s_-])/i;
const CONTENT = /article|body|column|content|main/i;
const NBSP_ENTITY = /&(?:nbsp|#160|#x0*a0);/gi;
const TOPIC_CLASS = /(?<=^|\s)(?:category|tag|product_cat|product_tag)-\S*/gi;

type Info = {
  parent: Info | undefined;
  dropped: boolean;
  // True below a dropped element. pickMain sets it.
  blocked: boolean;
  chars: number;
  // chars, plus the text inside elements that are set aside.
  allChars: number;
  // Paragraphs and headings with text, and the paragraphs among them. A td with a paragraph
  // and two blocks or more is a layout cell.
  blocks: number;
  paragraphs: number;
  // Tables and line breaks inside, and for a tr the cells it holds.
  tables: number;
  breaks: number;
  cells: number;
  // Headings with text inside, and menus inside, also in parts that are dropped.
  headings: number;
  navs: number;
  // True when the element is dropped for aria-hidden or for its class or id.
  aside: boolean;
  // The table around the element, and for a table the most cells with text in one of its rows.
  table: Info | undefined;
  rowCells: number;
  linkChars: number;
  links: number;
  commas: number;
  score: number;
};

const tagOf = (element: HTMLElement): string => (element.tagName ?? "").toLowerCase();
const roleOf = (element: HTMLElement): string => (element.getAttribute("role") ?? "").toLowerCase();
// An article, a main element, or an element with one of those roles.
const isContentElement = (element: HTMLElement, tag: string): boolean =>
  tag === "article" || tag === "main" || CONTENT_ROLES.has(roleOf(element));

// Counts characters as a reader does: an emoji is one, though it takes two UTF-16 units. The
// maxLength of the schema counts the same way.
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

// The first characters of a text, never half of an emoji.
function cut(text: string, limit: number): string {
  return text.length <= limit ? text : Array.from(text).slice(0, limit).join("");
}
const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();

// With infos, the walk takes the drop decisions that the body text took, so a heading reads the
// same in the title and in the text. Without them, as for a title tag, it applies the rules itself.
function plainText(root: Node, infos?: Map<HTMLElement, Info>): string {
  const parts: string[] = [];
  const stack: Array<Node | " "> = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Node | " ";
    if (node === " ") parts.push(" ");
    else if (node instanceof TextNode) parts.push(node.text);
    else if (node instanceof HTMLElement) {
      const tag = tagOf(node);
      // Hidden parts and furniture stay out of a title, as they stay out of the text.
      if (node !== root && (infos ? infos.get(node)?.dropped !== false : isDropped(node, tag, true))) continue;
      // A line break or a block inside a heading separates two words.
      if (node !== root && BLOCK.has(tag)) {
        parts.push(" ");
        stack.push(" ");
      }
      for (let i = node.childNodes.length - 1; i >= 0; i -= 1) stack.push(node.childNodes[i] as Node);
    }
  }
  return squeeze(parts.join(""));
}

// A button that opens a part of the page, or that is all a heading holds, carries the question
// of an FAQ or the title of an accordion: <h2><button>How do I sign out?</button></h2>.
function isTitleButton(element: HTMLElement): boolean {
  if (element.hasAttribute("aria-expanded") || element.hasAttribute("aria-controls")) return true;
  const parent = element.parentNode;
  if (!(parent instanceof HTMLElement) || !HEADINGS.has(tagOf(parent))) return false;
  return parent.childNodes.every((child) => child === element || (child instanceof TextNode && child.rawText.trim() === ""));
}

// Dropped for its tag, its role or the hidden attribute. Nothing inside is read.
function isFurniture(element: HTMLElement, tag: string, inContent: boolean): boolean {
  if (element.hasAttribute("hidden")) return true;
  const role = roleOf(element);
  // An alert inside the content is a notice of the text, such as a deprecation box.
  if (DROPPED_ROLES.has(role) || (role === "alert" && !inContent)) return true;
  // After the hidden and role checks, so a hidden title button stays out.
  if (tag === "button" && isTitleButton(element)) return false;
  return DROPPED.has(tag);
}

// Set aside for aria-hidden or for its class or id. The inside is still measured, because either
// can sit on a wrapper of the whole page: class="page has-sidebar", or the aria-hidden that a
// modal library puts on the app root while a dialog is open. Inside pre and code the class rule
// is off, where a highlighter marks a code comment with class="token comment".
function isSetAside(element: HTMLElement, tag: string, inCode: boolean): boolean {
  if (element.getAttribute("aria-hidden") === "true") return true;
  if (inCode || KEPT_ALWAYS.has(tag)) return false;
  // WordPress and WooCommerce name the topics of a post or a product on its wrapper, as in
  // category-cookies, tag-promo and product_cat-cookies.
  const names = `${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`.slice(0, 500).replace(TOPIC_CLASS, " ");
  return NOISE.test(names) && !CONTENT.test(names);
}

const isDropped = (element: HTMLElement, tag: string, inContent: boolean): boolean =>
  isFurniture(element, tag, inContent) || isSetAside(element, tag, false);

// Adds what a kept element holds to the element above it.
function addTo(parent: Info, info: Info): void {
  parent.chars += info.chars;
  parent.linkChars += info.linkChars;
  parent.links += info.links;
  parent.commas += info.commas;
  parent.blocks += info.blocks;
  parent.paragraphs += info.paragraphs;
  parent.tables += info.tables;
  parent.breaks += info.breaks;
  parent.headings += info.headings;
}

const isCell = (tag: string): boolean => tag === "td" || tag === "th";
// A td lays out the page, and is not one value of a row, when it holds several paragraphs or a
// heading and a paragraph, when it wraps a table, or when no row of its table has two cells with
// text and it holds a paragraph, a heading or a line break, as in an email with spacer cells. A th never is, and a heading alone is a column title.
function isLayoutCell(tag: string, info: Info | undefined): boolean {
  if (tag !== "td" || info === undefined) return false;
  if ((info.paragraphs >= 1 && info.blocks >= 2) || info.tables > 0) return true;
  // In a table where some row has two cells with text, a cell beside an empty one is still data.
  return info.parent?.cells === 1 && (info.table?.rowCells ?? 1) <= 1 && (info.blocks > 0 || info.breaks > 0);
}

// The points a paragraph gives to the element around it.
const pointsOf = (info: Info): number =>
  info.chars < MIN_PARAGRAPH_CHARS ? 0 : 1 + info.commas + Math.min(Math.floor(info.chars / 100), 3);
const scoreOf = (info: Info | undefined): number =>
  info === undefined || info.chars === 0 ? 0 : info.score * (1 - info.linkChars / info.chars);

const isBreadcrumb = (element: HTMLElement): boolean =>
  /breadcrumb/i.test(`${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("class") ?? ""} ${element.getAttribute("id") ?? ""}`.slice(0, 500));

type Page = { infos: Map<HTMLElement, Info>; pageTitle: string; socialTitle: string; headings: HTMLElement[] };

// One walk over the page: marks what to drop, adds up text and link sizes, and scores the parents of paragraphs.
function measure(root: HTMLElement): Page {
  const infos = new Map<HTMLElement, Info>();
  let pageTitle = "";
  let socialTitle = "";
  const headings: HTMLElement[] = [];
  const outerHeaders = new Set<Info>();
  type Frame = {
    node: Node;
    parent: Info | undefined;
    table: Info | undefined;
    inContent: boolean;
    inLink: boolean;
    inHeading: boolean;
    inCode: boolean;
    done: boolean;
  };
  const stack: Frame[] = [{ node: root, parent: undefined, table: undefined, inContent: false, inLink: false, inHeading: false, inCode: false, done: false }];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1] as Frame;
    const { node, parent } = frame;
    if (node instanceof TextNode) {
      stack.pop();
      if (parent) {
        // The raw text is measured, so a no-break space written as an entity must not count as text.
        const size = squeeze(node.rawText.replace(NBSP_ENTITY, " ")).length;
        parent.chars += size;
        parent.allChars += size;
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
      if (!parent) continue;
      parent.allChars += info.allChars;
      parent.navs += info.navs;
      // A header outside the content is the top of the site, unless it holds a headline and no
      // menu: <div class="post"><header><h1>How bees fly</h1></header>..</div>.
      if (outerHeaders.has(info) && info.headings > 0 && info.navs === 0) info.dropped = false;
      if (info.dropped) continue;
      const name = tagOf(node);
      if (name === "table") info.tables += 1;
      if (name === "br") info.breaks += 1;
      if (info.chars > 0 && (name === "p" || HEADINGS.has(name))) {
        info.blocks += 1;
        if (name === "p") info.paragraphs += 1;
        else info.headings += 1;
      }
      // Only a cell with text counts, so the empty spacer cells of an email are not cells of a row.
      if (isCell(name) && info.chars > 0) parent.cells += 1;
      if (name === "tr" && info.table) info.table.rowCells = Math.max(info.table.rowCells, info.cells);
      addTo(parent, info);
      if (name === "p" && info.chars >= MIN_PARAGRAPH_CHARS) {
        const points = pointsOf(info);
        parent.score += points;
        if (parent.parent && !parent.dropped) parent.parent.score += points / 2;
      }
      continue;
    }
    frame.done = true;
    const tag = tagOf(node);
    const furniture = isFurniture(node, tag, frame.inContent);
    const setAside = !furniture && isSetAside(node, tag, frame.inCode);
    const outerHeader = !furniture && !setAside && tag === "header" && !frame.inContent;
    const info: Info = {
      parent,
      dropped: furniture || setAside || outerHeader,
      blocked: false,
      chars: 0,
      allChars: 0,
      blocks: 0,
      paragraphs: 0,
      tables: 0,
      breaks: 0,
      cells: 0,
      headings: 0,
      navs: 0,
      aside: setAside,
      table: frame.table,
      rowCells: 0,
      linkChars: 0,
      links: tag === "a" ? 1 : 0,
      commas: 0,
      score: 0,
    };
    infos.set(node, info);
    if (tag === "title" && pageTitle === "") pageTitle = plainText(node);
    if (tag === "meta" && socialTitle === "" && (node.getAttribute("property") ?? "").toLowerCase() === "og:title") {
      socialTitle = squeeze(node.getAttribute("content") ?? "");
    }
    if (outerHeader) outerHeaders.add(info);
    // A breadcrumb is not the menu of the site, so it does not make a header the top of the site.
    if (parent && (tag === "nav" || roleOf(node) === "navigation") && !isBreadcrumb(node)) parent.navs += 1;
    if (furniture) continue;
    // An h1 inside an h1 is skipped, so no text is read twice.
    if (tag === "h1" && !frame.inHeading) headings.push(node);
    const inHeading = frame.inHeading || tag === "h1";
    const inContent = frame.inContent || isContentElement(node, tag);
    const inLink = frame.inLink || tag === "a";
    const inCode = frame.inCode || tag === "pre" || tag === "code";
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
      stack.push({ node: node.childNodes[i] as Node, parent: info, table: tag === "table" ? info : frame.table, inContent, inLink, inHeading, inCode, done: false });
    }
  }
  return { infos, pageTitle, socialTitle, headings };
}

// The nearest element at or above this one that passes the test, among those that are kept.
function nearest(start: HTMLElement, infos: Map<HTMLElement, Info>, test: (element: HTMLElement, tag: string) => boolean): HTMLElement | undefined {
  for (let node: Node | null = start; node instanceof HTMLElement; node = node.parentNode) {
    if (infos.get(node)?.dropped !== false) return undefined;
    if (test(node, tagOf(node))) return node;
  }
  return undefined;
}

type Seeds = { best?: HTMLElement; article?: HTMLElement; main?: HTMLElement; body?: HTMLElement; wrapper?: Info };

// Among the kept elements: the one whose paragraphs score highest, the largest article, the main
// element and the body. wrapper is the set-aside element with the most text inside that has no
// dropped element above it.
function seedsOf(infos: Map<HTMLElement, Info>): Seeds {
  const seeds: Seeds = {};
  let bestScore = 0;
  let articleChars = 0;
  // A Map lists a parent before its children, so one pass settles blocked.
  for (const [element, info] of infos) {
    const above = info.parent?.blocked === true;
    info.blocked = info.dropped || above;
    // A wrapper of the page is a block or a custom element. An inline tag such as a span is not.
    if (info.aside && info.dropped && !above && !PHRASING.has(tagOf(element)) && info.allChars > (seeds.wrapper?.allChars ?? 0)) seeds.wrapper = info;
    if (info.blocked || info.chars === 0) continue;
    const score = scoreOf(info);
    if (score > bestScore) {
      seeds.best = element;
      bestScore = score;
    }
    const tag = tagOf(element);
    if ((tag === "article" || roleOf(element) === "article") && info.chars > articleChars) {
      seeds.article = element;
      articleChars = info.chars;
    }
    if (!seeds.main && (tag === "main" || roleOf(element) === "main")) seeds.main = element;
    if (!seeds.body && tag === "body") seeds.body = element;
  }
  return seeds;
}

// The element to print, and the element whose paragraphs scored highest. The pick starts from
// that element, or else the largest article, the main element or the body, and is then widened
// so no part of the text around it is lost.
function pickMain(root: HTMLElement, infos: Map<HTMLElement, Info>): { picked: HTMLElement; best: HTMLElement | undefined } {
  let seeds = seedsOf(infos);
  // A furniture name or aria-hidden can sit on a wrapper of the page. While the kept part has no
  // paragraph, article or main element, the set-aside element with the most text is kept too, if
  // it holds more text than the kept part. Only that one level is opened, so a comments block
  // inside the wrapper stays out when the wrapper has other text to offer.
  for (let round = 0; round < MAX_WRAPPERS && !seeds.best && !seeds.article && !seeds.main; round += 1) {
    const wrapper = seeds.wrapper;
    if (!wrapper || wrapper.allChars <= (infos.get(root)?.chars ?? 0)) break;
    wrapper.dropped = false;
    for (let above = wrapper.parent; above; above = above.parent) addTo(above, wrapper);
    seeds = seedsOf(infos);
  }
  const { best, article, main, body } = seeds;
  let picked = best ?? article ?? main ?? body ?? root;
  if (best) {
    // A section inside an article wins the score, but the headline and the closing lines of the
    // article sit beside it. A page whose article has no paragraphs loses to a short note outside.
    const home = nearest(best, infos, isContentElement);
    const rival = article ?? main;
    if (home) picked = home;
    else if (rival && (infos.get(rival) as Info).chars >= (infos.get(best) as Info).chars) picked = rival;
  }
  if (best && picked === best) {
    // Sections of one text sit side by side, each with its own paragraphs, under a heading. While
    // a sibling is a heading, or scores a fifth of the best element or more, the parent is the text. A
    // wrapper that holds nothing else is looked through, as the sibling can sit beside it.
    const bestScore = scoreOf(infos.get(best));
    for (let inner = picked; ; ) {
      const parent = inner.parentNode;
      const parentInfo = parent instanceof HTMLElement ? infos.get(parent) : undefined;
      if (!(parent instanceof HTMLElement) || parentInfo?.dropped !== false) break;
      const hasSibling = parent.childNodes.some((child) => {
        if (child === inner || !(child instanceof HTMLElement)) return false;
        const info = infos.get(child);
        if (info?.dropped !== false) return false;
        // A heading names the text, and a paragraph of its own beside the best block is part of it.
        const tag = tagOf(child);
        if (HEADINGS.has(tag)) return info.chars > 0;
        if (tag === "p") return info.chars >= MIN_PARAGRAPH_CHARS;
        return scoreOf(info) * SIBLING_SHARE >= bestScore;
      });
      if (hasSibling) picked = parent;
      else if (parentInfo.chars !== infos.get(inner)?.chars) break;
      inner = parent;
    }
  }
  // A wrapper between an item or a cell and its paragraph must not hide the item, so the pick
  // moves to the outermost item, cell or row around it, up to the article or main element.
  let part: HTMLElement | undefined;
  for (let node: Node | null = picked; node instanceof HTMLElement; node = node.parentNode) {
    const tag = tagOf(node);
    // A layout cell holds the text itself, so the row and the table around it are not the text.
    if (infos.get(node)?.dropped !== false || isContentElement(node, tag) || isLayoutCell(tag, infos.get(node))) break;
    if (PARTS_OF_A_WHOLE.has(tag)) part = node;
  }
  if (part) picked = part;
  // One item of a list or one cell of a table is never the whole text, so its container is taken,
  // and a list inside an item of another list leads on to that outer list.
  for (;;) {
    const tag = tagOf(picked);
    const parent = picked.parentNode;
    if (!(parent instanceof HTMLElement) || infos.get(parent)?.dropped !== false) break;
    if (isLayoutCell(tag, infos.get(picked)) || isLayoutCell(tagOf(parent), infos.get(parent))) break;
    const inPart = PARTS_OF_A_WHOLE.has(tagOf(parent));
    if (!PARTS_OF_A_WHOLE.has(tag) && !(LISTS_AND_TABLES.has(tag) && inPart)) break;
    picked = parent;
  }
  return { picked, best };
}

// List items, and table rows, that follow each other in one list or table are joined by one line break.
type Block = { text: string; kind: "" | "item" | "row"; group: number };

function render(main: HTMLElement, best: HTMLElement | undefined, infos: Map<HTMLElement, Info>): string {
  // The element that won the score, and the elements around it, are never skipped for their links.
  const spine = new Set<HTMLElement>();
  for (let node: Node | null | undefined = best; node instanceof HTMLElement && node !== main; node = node.parentNode) spine.add(node);
  const blocks: Block[] = [];
  let line: string[] = [];
  let lineEnd = "";
  let rowHasCell = false;
  let item = false;
  let itemStarts = false;
  // group names the outermost list or table that is open, so two lists in a row stay apart.
  let group = 0;
  let groups = 0;
  let containerDepth = 0;
  let cellDepth = 0;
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
    if (text !== "") blocks.push({ text, kind: item ? "item" : rowHasCell ? "row" : "", group });
    line = [];
    lineEnd = "";
    rowHasCell = false;
    item = false;
  };
  type Marker = "flush" | "itemEnd" | "groupEnd" | "cellEnd" | "space";
  const stack: Array<Node | Marker> = [main];
  while (stack.length > 0) {
    const node = stack.pop() as Node | Marker;
    if (node === "flush" || node === "itemEnd") {
      flush();
      if (node === "itemEnd") itemStarts = false;
      continue;
    }
    if (node === "groupEnd") {
      containerDepth -= 1;
      if (containerDepth === 0) group = 0;
      continue;
    }
    if (node === "cellEnd") {
      cellDepth -= 1;
      continue;
    }
    if (node === "space") {
      add(" ");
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
      add(cellDepth > 0 ? " " : "\n");
      continue;
    }
    if (node !== main && !spine.has(node) && LINK_HEAVY_TAGS.has(tag) && info.links >= 3 && info.linkChars > info.chars * LINK_HEAVY) continue;
    if (tag === "pre") {
      const parts: string[] = [];
      const inner: Node[] = [node];
      while (inner.length > 0) {
        const part = inner.pop() as Node;
        if (part instanceof TextNode) {
          parts.push(part.text);
          continue;
        }
        // Hidden parts and furniture stay out, as outside a pre. A class or an id drops nothing here.
        if (!(part instanceof HTMLElement) || infos.get(part)?.dropped !== false) continue;
        if (tagOf(part) === "br") parts.push("\n");
        else for (let i = part.childNodes.length - 1; i >= 0; i -= 1) inner.push(part.childNodes[i] as Node);
      }
      const code = parts.join("").replace(/\r\n?/g, "\n").replace(/^\n+/, "").trimEnd();
      if (cellDepth > 0) {
        // Code in a cell stays in its row, on one line.
        add(" ");
        add(code.replace(/\s+/g, " ").trim());
        add(" ");
        continue;
      }
      flush();
      if (code === "") continue;
      if (itemStarts) {
        blocks.push({ text: `- ${code}`, kind: "item", group });
        itemStarts = false;
      } else blocks.push({ text: code, kind: "", group: 0 });
      continue;
    }
    // The printed element and a layout cell are blocks. Any other cell is one value of its row.
    const cell = isCell(tag) && node !== main && !(cellDepth === 0 && isLayoutCell(tag, info));
    if (cell) {
      if (rowHasCell) add(" | ");
      rowHasCell = true;
    }
    if (BLOCK.has(tag) || (isCell(tag) && !cell)) {
      if (cellDepth > 0) {
        // A paragraph or a list inside a cell only separates words, so the row stays on one line.
        add(" ");
        stack.push("space");
      } else {
        flush();
        if (LISTS_AND_TABLES.has(tag)) {
          if (containerDepth === 0) {
            groups += 1;
            group = groups;
          }
          containerDepth += 1;
          stack.push("groupEnd");
        }
        stack.push(tag === "li" ? "itemEnd" : "flush");
        if (tag === "li") itemStarts = true;
      }
    }
    if (cell) {
      cellDepth += 1;
      stack.push("cellEnd");
    }
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) stack.push(node.childNodes[i] as Node);
  }
  flush();
  let out = "";
  for (const [index, block] of blocks.entries()) {
    const previous = blocks[index - 1];
    const tight = block.kind !== "" && block.kind === previous?.kind && block.group === previous.group;
    if (index > 0) out += tight ? "\n" : "\n\n";
    out += block.text;
  }
  return out;
}

export function readableText(html: string): { title: string; text: string; characterCount: number } {
  // The schema already asks for a text that is not empty. This holds when a caller gets past the schema.
  if (typeof html !== "string") throw new FunctionError("html must be text.", { errorCode: "INVALID_INPUT" });
  if (html.trim() === "") throw new FunctionError("html is empty.", { errorCode: "INVALID_INPUT" });
  const size = countCharacters(html);
  if (size > MAX_HTML_CHARS) {
    throw new FunctionError(`The HTML has ${size} characters. The limit is ${MAX_HTML_CHARS}.`, {
      errorCode: "INPUT_TOO_LARGE",
    });
  }
  // parseNoneClosedTags leaves an unclosed element as it is. Without it the parser moves the children of
  // each one at the end, which takes minutes on a page with many unclosed elements.
  const root = parse(html, { blockTextElements: { script: true, noscript: true, style: true }, parseNoneClosedTags: true });
  const { infos, pageTitle, socialTitle, headings } = measure(root);
  const { picked, best } = pickMain(root, infos);
  const text = render(picked, best, infos);
  let title = socialTitle || pageTitle;
  // The first kept h1 that has text. pickMain settles which elements are kept.
  for (const element of headings) {
    if (title !== "") break;
    if (infos.get(element)?.blocked === false) title = plainText(element, infos);
  }
  title = cut(title, MAX_TITLE_CHARS);
  return { title, text, characterCount: countCharacters(text) };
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
          "The main text as plain text. A blank line separates paragraphs and headings, a list item starts with a hyphen, and the cells of a table row are joined with |. Links keep their text and lose their address. Empty when no text is left after menus, hidden parts and other furniture are dropped.",
      },
      characterCount: { type: "integer", description: "Number of characters in text. An emoji counts as one." },
    },
    required: ["title", "text", "characterCount"],
    additionalProperties: false,
  },
  handler: (input) => readableText(input.html),
});
