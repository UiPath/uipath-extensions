import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { ZipArchive } from "./_zip.ts";
import { child, elements, parseXml, textContent, type XmlElement } from "./_xml.ts";
import {
  inlineText,
  type Block,
  type Cell,
  type DocxImage,
  type DocxModel,
  type Format,
  type Inline,
  type Note,
} from "./_model.ts";

export const MAX_TABLE_CELLS = 500_000;
const MAX_GRID_SPAN = 63;
const MAX_WARNINGS = 50;
const MAX_URL_LENGTH = 2048;
const MAX_ALT_CHARS = 1000;
const MAX_CONTENT_TYPE_CHARS = 1000;
export const MAX_DOCUMENT_TABLE_CELLS = 1_000_000;

interface Rel {
  type: string;
  target: string;
  external: boolean;
}
type Rels = Map<string, Rel>;

interface RunProps {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  sup?: boolean;
  sub?: boolean;
  mono?: boolean;
  hidden?: boolean;
}

interface Style {
  id: string;
  name: string;
  defaultParagraph: boolean;
  basedOn?: string;
  numId?: string;
  ilvl?: number;
  outline?: number;
  run: RunProps;
}

interface LevelInfo {
  fmt: string;
  start: number;
}
interface NumInstance {
  abstractId: string;
  overrides: Map<number, { start?: number; fmt?: string }>;
}
interface Numbering {
  nums: Map<string, NumInstance>;
  abstracts: Map<string, Map<number, LevelInfo>>;
}

interface Field {
  instr: string;
  phase: "instr" | "result";
  start: number;
}
interface InlineState {
  paragraphRun: RunProps;
  fields: Field[];
  floating: Block[];
}

interface NoteSource {
  el: XmlElement;
  rels: Rels;
}

const MONO_FONTS = new Set([
  "courier new", "courier", "consolas", "menlo", "monaco", "lucida console", "source code pro", "fira code",
  "fira mono", "dejavu sans mono", "liberation mono", "cascadia code", "cascadia mono", "andale mono",
  "jetbrains mono", "roboto mono", "ubuntu mono", "sf mono", "monospace", "courier prime", "lucida sans typewriter",
]);
const MONO_CHAR_STYLES = new Set(["verbatim char", "html code", "source code char", "code char", "code", "html typewriter", "macro text char"]);
const CODE_PARAGRAPH_STYLES = new Set(["code", "source code", "preformatted text", "html preformatted", "macro text", "code block"]);
const QUOTE_STYLES = new Set(["quote", "intense quote", "block text"]);
const INLINE_WRAPPERS = new Set(["w:ins", "w:moveTo", "w:smartTag", "w:customXml", "w:bdo", "w:dir", "w:sdtContent"]);
const BLOCK_WRAPPERS = new Set(["w:sdtContent", "w:customXml", "w:ins", "w:moveTo", "w:smartTag"]);
const SKIPPED_NOTE_TYPES = new Set(["separator", "continuationSeparator", "continuationNotice"]);
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", tif: "image/tiff",
  tiff: "image/tiff", webp: "image/webp", svg: "image/svg+xml", emf: "image/x-emf", wmf: "image/x-wmf",
};

function attr(el: XmlElement | undefined, name: string): string | undefined {
  return el?.attrs[name];
}

function onOff(el: XmlElement | undefined): boolean | undefined {
  if (!el) return undefined;
  const value = el.attrs["w:val"];
  return value === undefined ? true : !["0", "false", "off"].includes(value.toLowerCase());
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function relsPath(part: string): string {
  const slash = part.lastIndexOf("/");
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

function resolveTarget(part: string, target: string): string {
  const parts = target.startsWith("/") ? [] : part.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") parts.pop();
    else parts.push(segment);
  }
  return parts.join("/");
}

function loadRels(zip: ZipArchive, part: string): Rels {
  const path = relsPath(part);
  const rels: Rels = new Map();
  if (!zip.has(path)) return rels;
  for (const rel of elements(parseXml(zip.readText(path), path))) {
    if (rel.name !== "rel:Relationship" && rel.name !== "Relationship") continue;
    const id = attr(rel, "Id");
    const target = attr(rel, "Target");
    if (id === undefined || target === undefined) continue;
    const external = attr(rel, "TargetMode")?.toLowerCase() === "external";
    rels.set(id, { type: attr(rel, "Type") ?? "", target: external ? target : resolveTarget(part, target), external });
  }
  return rels;
}

function relOfType(rels: Rels, suffix: string): string | undefined {
  for (const rel of rels.values()) if (rel.type.endsWith(suffix) && !rel.external) return rel.target;
  return undefined;
}

function runProps(rPr: XmlElement | undefined): RunProps {
  const props: RunProps = {};
  if (!rPr) return props;
  const bold = onOff(child(rPr, "w:b"));
  const italic = onOff(child(rPr, "w:i"));
  const strike = onOff(child(rPr, "w:strike")) ?? onOff(child(rPr, "w:dstrike"));
  const hidden = onOff(child(rPr, "w:vanish")) ?? onOff(child(rPr, "w:specVanish"));
  if (bold !== undefined) props.bold = bold;
  if (italic !== undefined) props.italic = italic;
  if (strike !== undefined) props.strike = strike;
  if (hidden !== undefined) props.hidden = hidden;
  const align = attr(child(rPr, "w:vertAlign"), "w:val");
  if (align === "superscript" || align === "subscript" || align === "baseline") {
    props.sup = align === "superscript";
    props.sub = align === "subscript";
  }
  const fonts = child(rPr, "w:rFonts");
  const font = (attr(fonts, "w:ascii") ?? attr(fonts, "w:hAnsi"))?.toLowerCase();
  if (font !== undefined) props.mono = MONO_FONTS.has(font);
  return props;
}

function parseStyles(root: XmlElement): Map<string, Style> {
  const styles = new Map<string, Style>();
  for (const el of elements(root, "w:style")) {
    const id = attr(el, "w:styleId");
    if (!id) continue;
    const pPr = child(el, "w:pPr");
    const numPr = child(pPr, "w:numPr");
    const ilvl = attr(child(numPr, "w:ilvl"), "w:val");
    const outline = attr(child(pPr, "w:outlineLvl"), "w:val");
    styles.set(id, {
      id,
      defaultParagraph: attr(el, "w:type") === "paragraph" && ["1", "true", "on"].includes((attr(el, "w:default") ?? "").toLowerCase()),
      name: (attr(child(el, "w:name"), "w:val") ?? id).toLowerCase(),
      basedOn: attr(child(el, "w:basedOn"), "w:val"),
      numId: attr(child(numPr, "w:numId"), "w:val"),
      ilvl: ilvl === undefined ? undefined : Number.parseInt(ilvl, 10),
      outline: outline === undefined ? undefined : Number.parseInt(outline, 10),
      run: runProps(child(el, "w:rPr")),
    });
  }
  return styles;
}

function parseNumbering(root: XmlElement | undefined): Numbering {
  const numbering: Numbering = { nums: new Map(), abstracts: new Map() };
  if (!root) return numbering;
  for (const abstract of elements(root, "w:abstractNum")) {
    const id = attr(abstract, "w:abstractNumId");
    if (id === undefined) continue;
    const levels = new Map<number, LevelInfo>();
    for (const lvl of elements(abstract, "w:lvl")) {
      const index = Number.parseInt(attr(lvl, "w:ilvl") ?? "", 10);
      if (!Number.isInteger(index)) continue;
      const start = Number.parseInt(attr(child(lvl, "w:start"), "w:val") ?? "1", 10);
      levels.set(index, { fmt: attr(child(lvl, "w:numFmt"), "w:val") ?? "decimal", start: Number.isInteger(start) ? start : 1 });
    }
    numbering.abstracts.set(id, levels);
  }
  for (const num of elements(root, "w:num")) {
    const id = attr(num, "w:numId");
    const abstractId = attr(child(num, "w:abstractNumId"), "w:val");
    if (id === undefined || abstractId === undefined) continue;
    const overrides = new Map<number, { start?: number; fmt?: string }>();
    for (const over of elements(num, "w:lvlOverride")) {
      const index = Number.parseInt(attr(over, "w:ilvl") ?? "", 10);
      if (!Number.isInteger(index)) continue;
      const start = Number.parseInt(attr(child(over, "w:startOverride"), "w:val") ?? "", 10);
      overrides.set(index, {
        start: Number.isInteger(start) ? start : undefined,
        fmt: attr(child(child(over, "w:lvl"), "w:numFmt"), "w:val"),
      });
    }
    numbering.nums.set(id, { abstractId, overrides });
  }
  return numbering;
}

function mathText(el: XmlElement): string {
  let out = "";
  for (const node of elements(el)) out += node.name === "m:t" ? textContent(node) : mathText(node);
  return out;
}

function stripBold(inlines: Inline[]): Inline[] {
  return inlines.map((inline) => {
    if (inline.t === "text") return { ...inline, fmt: { ...inline.fmt, bold: undefined } };
    if (inline.t === "link") return { ...inline, children: stripBold(inline.children) };
    return inline;
  });
}

function sameFormat(a: Format, b: Format): boolean {
  return !a.bold === !b.bold && !a.italic === !b.italic && !a.strike === !b.strike && !a.sup === !b.sup && !a.sub === !b.sub && !a.code === !b.code;
}

function mergeText(inlines: Inline[]): Inline[] {
  const merged: Inline[] = [];
  for (const inline of inlines) {
    const last = merged[merged.length - 1];
    if (inline.t === "text") {
      if (inline.text === "") continue;
      if (last?.t === "text" && sameFormat(last.fmt, inline.fmt)) {
        last.text += inline.text;
        continue;
      }
      merged.push({ ...inline });
    } else if (inline.t === "link") {
      merged.push({ ...inline, children: mergeText(inline.children) });
    } else {
      merged.push(inline);
    }
  }
  return merged;
}

function hasContent(inlines: Inline[]): boolean {
  return inlines.some((inline) => {
    if (inline.t === "text") return inline.text.trim() !== "";
    if (inline.t === "link") return hasContent(inline.children);
    return inline.t === "image" || inline.t === "note";
  });
}

function rawText(inlines: Inline[]): string {
  return inlineText(inlines, "\t", "\n");
}

function append<T>(target: T[], items: readonly T[]): void {
  for (const item of items) target.push(item);
}

class Parser {
  private readonly zip: ZipArchive;
  private readonly styles: Map<string, Style>;
  private readonly numbering: Numbering;
  private readonly contentTypes = new Map<string, string>();
  private readonly images: DocxImage[] = [];
  private readonly imageIndex = new Map<string, number>();
  private readonly warnings: string[] = [];
  private readonly counters = new Map<string, number[]>();
  private readonly noteSources = new Map<string, NoteSource>();
  private readonly noteLabels = new Map<string, number>();
  private readonly noteQueue: { label: number; key: string }[] = [];
  private rels: Rels = new Map();
  private lastDepth = -1;
  private inNote = false;
  private tableCount = 0;
  private tableCells = 0;
  private readonly defaultParagraphStyle: string | undefined;

  constructor(zip: ZipArchive, mainRels: Rels) {
    this.zip = zip;
    this.rels = mainRels;
    const stylesPart = relOfType(mainRels, "/styles");
    this.styles = stylesPart && zip.has(stylesPart) ? parseStyles(parseXml(zip.readText(stylesPart), stylesPart)) : new Map();
    const numberingPart = relOfType(mainRels, "/numbering");
    this.defaultParagraphStyle = [...this.styles.values()].find((style) => style.defaultParagraph)?.id;
    this.numbering = parseNumbering(numberingPart && zip.has(numberingPart) ? parseXml(zip.readText(numberingPart), numberingPart) : undefined);
    this.readContentTypes();
    this.readNotes("footnote", relOfType(mainRels, "/footnotes"));
    this.readNotes("endnote", relOfType(mainRels, "/endnotes"));
  }

  private warn(message: string): void {
    if (this.warnings.length < MAX_WARNINGS && !this.warnings.includes(message)) this.warnings.push(message);
  }

  private readContentTypes(): void {
    const part = "[Content_Types].xml";
    for (const el of elements(parseXml(this.zip.readText(part), part))) {
      if (el.name === "Default" && attr(el, "Extension") && attr(el, "ContentType")) {
        this.contentTypes.set(`.${attr(el, "Extension")?.toLowerCase()}`, (attr(el, "ContentType") ?? "").slice(0, MAX_CONTENT_TYPE_CHARS));
      } else if (el.name === "Override" && attr(el, "PartName") && attr(el, "ContentType")) {
        this.contentTypes.set(`/${(attr(el, "PartName") ?? "").replace(/^\//, "")}`, (attr(el, "ContentType") ?? "").slice(0, MAX_CONTENT_TYPE_CHARS));
      }
    }
  }

  contentTypeOf(path: string): string | undefined {
    return this.contentTypes.get(`/${path}`);
  }

  private readNotes(kind: "footnote" | "endnote", part: string | undefined): void {
    if (!part || !this.zip.has(part)) return;
    const rels = loadRels(this.zip, part);
    for (const el of elements(parseXml(this.zip.readText(part), part), `w:${kind}`)) {
      const id = attr(el, "w:id");
      const type = attr(el, "w:type");
      if (id === undefined || (type !== undefined && SKIPPED_NOTE_TYPES.has(type))) continue;
      this.noteSources.set(`${kind}:${id}`, { el, rels });
    }
  }

  private chain(styleId: string | undefined): Style[] {
    const found: Style[] = [];
    let id = styleId;
    while (id !== undefined && found.length < 20) {
      const style = this.styles.get(id);
      if (!style || found.includes(style)) break;
      found.push(style);
      id = style.basedOn;
    }
    return found;
  }

  private charProps(styleId: string | undefined): RunProps {
    const chain = this.chain(styleId);
    const props = this.styleRunProps(chain);
    if (props.mono === undefined && chain.some((style) => MONO_CHAR_STYLES.has(style.name))) props.mono = true;
    return props;
  }

  private styleRunProps(chain: Style[]): RunProps {
    const props: RunProps = {};
    for (const style of [...chain].reverse()) Object.assign(props, style.run);
    return props;
  }

  private safeUrl(raw: string): string | undefined {
    const url = [...raw.trim()].filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f).join("");
    if (url === "" || url.length > MAX_URL_LENGTH) return undefined;
    if (/^(https?|mailto|tel|ftp):/i.test(url)) return url;
    this.warn("A link with an unsupported or local target was turned into plain text.");
    return undefined;
  }

  private hyperlinkFromInstr(instr: string): string | undefined {
    const match = /^\s*HYPERLINK\s+([\s\S]*)$/i.exec(instr);
    if (!match) return undefined;
    let url: string | undefined;
    let anchor: string | undefined;
    const tokens = [...match[1].matchAll(/"([^"]*)"|(\S+)/g)].map((token) => token[1] ?? token[2]);
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.startsWith("\\")) {
        const switchName = token.slice(1).toLowerCase();
        if (switchName === "l") anchor = tokens[++i];
        else if (switchName === "o" || switchName === "t") i++;
      } else if (url === undefined) {
        url = token;
      }
    }
    if (url === undefined) return undefined;
    return this.safeUrl(anchor ? `${url}#${anchor}` : url);
  }

  private wrapLink(href: string | undefined, inner: Inline[]): Inline[] {
    if (href === undefined || inner.length === 0) return inner;
    return [{ t: "link", href, children: inner }];
  }

  private pickChoice(el: XmlElement): XmlElement {
    return child(el, "mc:Choice") ?? child(el, "mc:Fallback") ?? el;
  }

  private blocks(container: XmlElement, out: Block[]): void {
    for (const node of elements(container)) {
      if (node.name === "w:p") this.paragraph(node, out);
      else if (node.name === "w:tbl") this.table(node, out);
      else if (node.name === "w:sdt") {
        const content = child(node, "w:sdtContent");
        if (content) this.blocks(content, out);
      } else if (BLOCK_WRAPPERS.has(node.name)) this.blocks(node, out);
      else if (node.name === "mc:AlternateContent") this.blocks(this.pickChoice(node), out);
    }
  }

  private headingLevel(chain: Style[], pPr: XmlElement | undefined): number | undefined {
    for (const style of chain) {
      const named = /^heading\s*([1-9])$/.exec(style.name) ?? /^heading([1-9])$/i.exec(style.id);
      if (named) return Math.min(Number.parseInt(named[1], 10), 6);
      if (style.name === "title") return 1;
    }
    const direct = attr(child(pPr, "w:outlineLvl"), "w:val");
    const fromStyle = chain.find((style) => style.outline !== undefined)?.outline;
    const outline = direct === undefined ? fromStyle : Number.parseInt(direct, 10);
    if (outline !== undefined && Number.isInteger(outline) && outline >= 0 && outline <= 8) return Math.min(outline + 1, 6);
    return undefined;
  }

  private paragraph(p: XmlElement, out: Block[]): void {
    const pPr = child(p, "w:pPr");
    const explicit = attr(child(pPr, "w:pStyle"), "w:val");
    const chain = this.chain(explicit !== undefined && this.styles.has(explicit) ? explicit : this.defaultParagraphStyle);
    const state: InlineState = { paragraphRun: this.styleRunProps(chain), fields: [], floating: [] };
    const collected: Inline[] = [];
    this.inlineChildren(p, collected, state);
    const inlines = mergeText(collected);
    this.emitParagraph(pPr, chain, inlines, out);
    append(out, state.floating);
  }

  private emitParagraph(pPr: XmlElement | undefined, chain: Style[], inlines: Inline[], out: Block[]): void {
    if (!hasContent(inlines)) return;
    const level = this.headingLevel(chain, pPr);
    if (level !== undefined) {
      this.lastDepth = -1;
      out.push({ t: "heading", level, inlines: stripBold(inlines) });
      return;
    }
    const numPr = child(pPr, "w:numPr");
    const styleNum = chain.find((style) => style.numId !== undefined);
    const numId = attr(child(numPr, "w:numId"), "w:val") ?? styleNum?.numId;
    if (numId !== undefined && numId !== "0") {
      const ilvlText = attr(child(numPr, "w:ilvl"), "w:val");
      const ilvl = Math.max(0, Math.min(8, ilvlText !== undefined ? Number.parseInt(ilvlText, 10) || 0 : (styleNum?.ilvl ?? 0)));
      const info = this.levelInfo(numId, ilvl);
      if (info.fmt !== "none") {
        const counter = this.counters.get(numId) ?? [];
        const previous = counter[ilvl];
        counter.length = ilvl + 1;
        counter[ilvl] = previous === undefined ? info.start : previous + 1;
        this.counters.set(numId, counter);
        const named = chain.map((style) => /^list (?:bullet|number|continue)?\s*([2-9])$/.exec(style.name)).find((found) => found !== null);
        const wanted = Math.max(ilvl, named ? Number.parseInt(named[1], 10) - 1 : 0);
        const depth = Math.min(wanted, this.lastDepth + 1);
        this.lastDepth = depth;
        out.push({ t: "item", listId: numId, ordered: info.fmt !== "bullet", number: counter[ilvl], depth, inlines });
        return;
      }
    }
    this.lastDepth = -1;
    if (chain.some((style) => QUOTE_STYLES.has(style.name))) {
      out.push({ t: "quote", inlines });
      return;
    }
    const textual = inlines.filter((inline) => inline.t === "text" && inline.text.trim() !== "");
    const allMono = textual.length > 0 && inlines.every((inline) => inline.t !== "image" && inline.t !== "note" && inline.t !== "link") && textual.every((inline) => inline.t === "text" && inline.fmt.code);
    if (allMono || chain.some((style) => CODE_PARAGRAPH_STYLES.has(style.name))) {
      const text = rawText(inlines);
      const last = out[out.length - 1];
      if (last?.t === "code") last.text += `\n${text}`;
      else out.push({ t: "code", text });
      return;
    }
    out.push({ t: "para", inlines });
  }

  private levelInfo(numId: string, ilvl: number): LevelInfo {
    const num = this.numbering.nums.get(numId);
    const base = (num && this.numbering.abstracts.get(num.abstractId)?.get(ilvl)) ?? { fmt: "bullet", start: 1 };
    const over = num?.overrides.get(ilvl);
    return { fmt: over?.fmt ?? base.fmt, start: over?.start ?? base.start };
  }

  private inlineChildren(el: XmlElement, out: Inline[], st: InlineState): void {
    for (const node of elements(el)) {
      const name = node.name;
      if (name === "w:r") this.run(node, out, st);
      else if (name === "w:hyperlink") this.hyperlink(node, out, st);
      else if (name === "w:fldSimple") {
        const inner: Inline[] = [];
        this.inlineChildren(node, inner, st);
        append(out, this.wrapLink(this.hyperlinkFromInstr(attr(node, "w:instr") ?? ""), inner));
      } else if (INLINE_WRAPPERS.has(name)) this.inlineChildren(node, out, st);
      else if (name === "w:sdt") {
        const content = child(node, "w:sdtContent");
        if (content) this.inlineChildren(content, out, st);
      } else if (name === "mc:AlternateContent") this.inlineChildren(this.pickChoice(node), out, st);
      else if (name === "m:oMath") {
        this.warn("Equations were flattened to plain text.");
        out.push({ t: "text", text: mathText(node), fmt: {} });
      } else if (name === "m:oMathPara") {
        this.warn("Equations were flattened to plain text.");
        for (const math of elements(node, "m:oMath")) out.push({ t: "text", text: mathText(math), fmt: {} });
      }
    }
  }

  private hyperlink(node: XmlElement, out: Inline[], st: InlineState): void {
    const id = attr(node, "r:id");
    const rel = id === undefined ? undefined : this.rels.get(id);
    let href: string | undefined;
    if (rel?.external) {
      const anchor = attr(node, "w:anchor");
      href = this.safeUrl(anchor ? `${rel.target}#${anchor}` : rel.target);
    }
    const inner: Inline[] = [];
    this.inlineChildren(node, inner, st);
    append(out, this.wrapLink(href, inner));
  }

  private run(r: XmlElement, out: Inline[], st: InlineState): void {
    const direct = runProps(child(r, "w:rPr"));
    const props = { ...st.paragraphRun, ...this.charProps(attr(child(child(r, "w:rPr"), "w:rStyle"), "w:val")), ...direct };
    const fmt: Format = {};
    if (props.bold) fmt.bold = true;
    if (props.italic) fmt.italic = true;
    if (props.strike) fmt.strike = true;
    if (props.sup) fmt.sup = true;
    if (props.sub) fmt.sub = true;
    if (props.mono) fmt.code = true;
    for (const node of elements(r)) {
      const field = st.fields[st.fields.length - 1];
      if (node.name === "w:fldChar") {
        const type = attr(node, "w:fldCharType");
        if (type === "begin") st.fields.push({ instr: "", phase: "instr", start: out.length });
        else if (type === "separate" && field) {
          field.phase = "result";
          field.start = out.length;
        } else if (type === "end") {
          st.fields.pop();
          if (field?.phase === "result") {
            const href = this.hyperlinkFromInstr(field.instr);
            if (href !== undefined) append(out, this.wrapLink(href, out.splice(field.start)));
          }
        }
        continue;
      }
      if (node.name === "w:instrText" || node.name === "w:delInstrText") {
        if (field) field.instr += textContent(node);
        continue;
      }
      if (props.hidden || field?.phase === "instr") continue;
      switch (node.name) {
        case "w:t":
          out.push({ t: "text", text: textContent(node), fmt });
          break;
        case "w:tab":
        case "w:ptab":
          out.push({ t: "tab" });
          break;
        case "w:br": {
          const type = attr(node, "w:type");
          if (type === undefined || type === "textWrapping") out.push({ t: "br" });
          break;
        }
        case "w:cr":
          out.push({ t: "br" });
          break;
        case "w:noBreakHyphen":
          out.push({ t: "text", text: "-", fmt });
          break;
        case "w:footnoteReference":
          this.noteRef("footnote", attr(node, "w:id"), out);
          break;
        case "w:endnoteReference":
          this.noteRef("endnote", attr(node, "w:id"), out);
          break;
        case "w:drawing":
        case "w:pict":
        case "w:object":
        case "mc:AlternateContent":
          this.drawing(node, out, st);
          break;
      }
    }
  }

  private noteRef(kind: "footnote" | "endnote", id: string | undefined, out: Inline[]): void {
    if (this.inNote || id === undefined) return;
    const key = `${kind}:${id}`;
    let label = this.noteLabels.get(key);
    if (label === undefined) {
      if (!this.noteSources.has(key)) {
        this.warn(`A ${kind} reference points to a ${kind} that does not exist and was dropped.`);
        return;
      }
      label = this.noteLabels.size + 1;
      this.noteLabels.set(key, label);
      this.noteQueue.push({ label, key });
    }
    out.push({ t: "note", label });
  }

  private drawing(root: XmlElement, out: Inline[], st: InlineState): void {
    let alt = "";
    const walk = (node: XmlElement): void => {
      for (const el of elements(node)) {
        switch (el.name) {
          case "wp:docPr":
            alt = attr(el, "descr") || attr(el, "title") || "";
            break;
          case "v:shape":
            alt = attr(el, "alt") ?? "";
            walk(el);
            break;
          case "a:blip":
            this.pushImage(attr(el, "r:embed") ?? attr(el, "r:link"), attr(el, "r:embed") === undefined, alt, out);
            break;
          case "v:imagedata":
            this.pushImage(attr(el, "r:id") ?? attr(el, "r:href"), false, alt, out);
            break;
          case "w:txbxContent": {
            const blocks: Block[] = [];
            this.blocks(el, blocks);
            append(st.floating, blocks);
            this.warn("Text box content was moved after the paragraph that holds the text box.");
            break;
          }
          case "mc:AlternateContent":
            walk(this.pickChoice(el));
            break;
          default:
            walk(el);
        }
      }
    };
    walk(root.name === "mc:AlternateContent" ? this.pickChoice(root) : root);
  }

  private pushImage(relId: string | undefined, linked: boolean, fullAlt: string, out: Inline[]): void {
    let alt = fullAlt;
    if (alt.length > MAX_ALT_CHARS) {
      alt = alt.slice(0, MAX_ALT_CHARS);
      this.warn(`Alt text longer than ${MAX_ALT_CHARS} characters was cut.`);
    }
    const rel = relId === undefined ? undefined : this.rels.get(relId);
    if (!rel) {
      this.warn("An image refers to a relationship that does not exist and was dropped.");
      return;
    }
    if (linked || rel.external) {
      if (!/^https?:\/\//i.test(rel.target) || rel.target.length > MAX_URL_LENGTH) {
        this.warn("A linked image with an unsupported target was dropped.");
        return;
      }
      out.push({ t: "image", index: this.registerImage(rel.target, "", 0, alt, true, () => Buffer.alloc(0)), alt });
      return;
    }
    if (!this.zip.has(rel.target)) {
      this.warn("An image part is missing from the file and was dropped.");
      return;
    }
    const ext = baseName(rel.target).split(".").pop()?.toLowerCase() ?? "";
    const contentType = this.contentTypeOf(rel.target) ?? this.contentTypes.get(`.${ext}`) ?? IMAGE_TYPES[ext] ?? "application/octet-stream";
    const zip = this.zip;
    const path = rel.target;
    out.push({ t: "image", index: this.registerImage(path, contentType, zip.size(path), alt, false, () => zip.read(path)), alt });
  }

  private registerImage(path: string, contentType: string, bytes: number, alt: string, linked: boolean, read: () => Buffer): number {
    const known = this.imageIndex.get(path);
    if (known !== undefined) {
      if (alt && !this.images[known].altText) this.images[known].altText = alt;
      return known;
    }
    this.images.push({ path, contentType, bytes, altText: alt, linked, read });
    this.imageIndex.set(path, this.images.length - 1);
    return this.images.length - 1;
  }

  private checkTableCells(cells: number): void {
    if (cells > MAX_TABLE_CELLS) {
      throw new FunctionError(`A table is larger than ${MAX_TABLE_CELLS} cells.`, { errorCode: "DOCX_TOO_LARGE" });
    }
    if (this.tableCells + cells > MAX_DOCUMENT_TABLE_CELLS) {
      throw new FunctionError(`The tables of the document are larger than ${MAX_DOCUMENT_TABLE_CELLS} cells together.`, {
        errorCode: "DOCX_TOO_LARGE",
      });
    }
  }

  private table(tbl: XmlElement, out: Block[]): void {
    const rows: Cell[][] = [];
    const rowEls: XmlElement[] = [];
    const collect = (node: XmlElement, name: string, into: XmlElement[]): void => {
      for (const el of elements(node)) {
        if (el.name === name) into.push(el);
        else if (el.name === "w:sdt") {
          const content = child(el, "w:sdtContent");
          if (content) collect(content, name, into);
        } else if (el.name === "w:sdtContent" || el.name === "w:ins" || el.name === "w:customXml") collect(el, name, into);
      }
    };
    collect(tbl, "w:tr", rowEls);
    let width = 0;
    for (const tr of rowEls) {
      const cellEls: XmlElement[] = [];
      collect(tr, "w:tc", cellEls);
      const row: Cell[] = [];
      for (const tc of cellEls) {
        const tcPr = child(tc, "w:tcPr");
        const span = Math.max(1, Math.min(MAX_GRID_SPAN, Number.parseInt(attr(child(tcPr, "w:gridSpan"), "w:val") ?? "1", 10) || 1));
        const merge = child(tcPr, "w:vMerge");
        const continued = merge !== undefined && (attr(merge, "w:val") === undefined || attr(merge, "w:val") === "continue");
        const blocks: Block[] = [];
        if (!continued) this.blocks(tc, blocks);
        row.push(this.flattenCell(blocks));
        for (let i = 1; i < span; i++) row.push([]);
        this.checkTableCells(row.length);
      }
      width = Math.max(width, row.length);
      rows.push(row);
      this.checkTableCells(rows.length * Math.max(width, 1));
    }
    this.lastDepth = -1;
    if (rows.length === 0 || width === 0) return;
    this.checkTableCells(rows.length * width);
    this.tableCells += rows.length * width;
    for (const row of rows) while (row.length < width) row.push([]);
    this.tableCount++;
    out.push({ t: "table", rows });
  }

  private flattenCell(blocks: Block[]): Cell {
    const cell: Cell = [];
    for (const block of blocks) {
      if (block.t === "heading" || block.t === "para" || block.t === "quote") cell.push(block.inlines);
      else if (block.t === "item") {
        const marker = block.ordered ? `${block.number}. ` : "- ";
        cell.push([{ t: "text", text: marker, fmt: {} }, ...block.inlines]);
      } else if (block.t === "code") {
        cell.push([{ t: "text", text: block.text.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run)), fmt: { code: true } }]);
      } else {
        for (const row of block.rows) {
          const text = row.map((nested) => nested.map((paragraph) => inlineText(paragraph)).join(" ").trim()).join(" | ");
          cell.push([{ t: "text", text, fmt: {} }]);
        }
      }
    }
    return cell;
  }

  parseBody(body: XmlElement): { blocks: Block[]; notes: Note[]; images: DocxImage[]; tableCount: number; warnings: string[] } {
    const blocks: Block[] = [];
    this.blocks(body, blocks);
    const notes: Note[] = [];
    this.inNote = true;
    for (const { label, key } of this.noteQueue) {
      const source = this.noteSources.get(key);
      if (!source) continue;
      this.rels = source.rels;
      this.lastDepth = -1;
      const noteBlocks: Block[] = [];
      this.blocks(source.el, noteBlocks);
      notes.push({ label, blocks: noteBlocks });
    }
    this.inNote = false;
    return { blocks, notes, images: this.images, tableCount: this.tableCount, warnings: this.warnings };
  }
}

function notDocx(detail: string): FunctionError {
  return new FunctionError(`The file is not a Word document: ${detail}.`, { errorCode: "DOCX_NOT_DOCX" });
}

export function parseDocx(data: Buffer): DocxModel {
  const zip = new ZipArchive(data);
  if (!zip.has("[Content_Types].xml")) {
    throw notDocx("the ZIP archive has no [Content_Types].xml, so it is not an Office Open XML package");
  }
  const rootRels = loadRels(zip, "");
  const declared = relOfType(rootRels, "/officeDocument");
  const main = declared ?? "word/document.xml";
  if (!zip.has(main)) {
    throw notDocx("it has no Word document part. It may be an Excel or PowerPoint file");
  }
  const mainRels = loadRels(zip, main);
  const parser = new Parser(zip, mainRels);
  const kind = parser.contentTypeOf(main);
  if (kind !== undefined && !/wordprocessingml|ms-word/.test(kind)) {
    throw notDocx(`its main part has the content type ${kind.slice(0, 120)}`);
  }
  const document = parseXml(zip.readText(main), main);
  const body = child(document, "w:body");
  if (document.name !== "w:document" || !body) throw notDocx(`"${main}" has no w:document/w:body`);
  const parsed = parser.parseBody(body);

  let title = "";
  const coreRel = relOfType(rootRels, "/core-properties") ?? "docProps/core.xml";
  if (zip.has(coreRel)) {
    try {
      const core = parseXml(zip.readText(coreRel), coreRel);
      title = textContent(child(core, "dc:title") ?? { name: "", attrs: {}, children: [] }).trim();
    } catch {
      parsed.warnings.push("The document properties could not be read, so the title is empty.");
    }
  }
  return { title, ...parsed };
}
