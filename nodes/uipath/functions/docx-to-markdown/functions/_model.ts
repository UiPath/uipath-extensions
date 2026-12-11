export interface Format {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  sup?: boolean;
  sub?: boolean;
  code?: boolean;
}

export type Inline =
  | { t: "text"; text: string; fmt: Format }
  | { t: "tab" }
  | { t: "br" }
  | { t: "image"; index: number; alt: string }
  | { t: "note"; label: number }
  | { t: "link"; href: string; children: Inline[] };

export type Cell = Inline[][];

export type Block =
  | { t: "heading"; level: number; inlines: Inline[] }
  | { t: "para"; inlines: Inline[] }
  | { t: "quote"; inlines: Inline[] }
  | { t: "code"; text: string }
  | { t: "item"; listId: string; ordered: boolean; number: number; depth: number; inlines: Inline[] }
  | { t: "table"; rows: Cell[][] };

export interface DocxImage {
  path: string;
  contentType: string;
  bytes: number;
  altText: string;
  linked: boolean;
  read: () => Buffer;
}

export interface Note {
  label: number;
  blocks: Block[];
}

export interface DocxModel {
  title: string;
  blocks: Block[];
  notes: Note[];
  images: DocxImage[];
  tableCount: number;
  warnings: string[];
}

export function inlineText(inlines: Inline[], tab = " ", lineBreak = " "): string {
  let out = "";
  for (const inline of inlines) {
    if (inline.t === "text") out += inline.text;
    else if (inline.t === "tab") out += tab;
    else if (inline.t === "br") out += lineBreak;
    else if (inline.t === "link") out += inlineText(inline.children, tab, lineBreak);
  }
  return out;
}
