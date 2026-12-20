import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { PNG } from "pngjs";
import { findNupkgEntry } from "./display.ts";
import type { Run } from "./exec.ts";
import { oneLine } from "./patterns.ts";

export const MAX_ICON_PIXELS = 512;
const MAX_ICON_ENTRY_READ_BYTES = 1024 * 1024;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IHDR_END = 24;
const INTERLACE_OFFSET = 28;
const CHUNK_OVERHEAD = 12;
export const MAX_SVG_BYTES = 256 * 1024;
export const MAX_PNG_ICON_BYTES = 32_768;

let renderer: Promise<void> | undefined;

function loadRenderer(): Promise<void> {
  renderer ??= readFile(
    createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm"),
  ).then((wasm) => initWasm(wasm));
  return renderer;
}

// No font is loaded and no image reference is resolved, so the picture depends on the SVG bytes alone.
async function drawSvg(svg: Uint8Array): Promise<Uint8Array> {
  await loadRenderer();
  let shape: InstanceType<typeof Resvg>;
  try {
    shape = new Resvg(svg, { font: { loadSystemFonts: false } });
  } catch {
    throw new Error("the SVG image cannot be read");
  }
  const { width, height } = shape;
  shape.free();
  if (!(width > 0 && height > 0)) {
    throw new Error("the SVG image has no size");
  }
  try {
    const scaled = new Resvg(svg, {
      font: { loadSystemFonts: false },
      fitTo:
        width >= height
          ? { mode: "width", value: MAX_ICON_PIXELS }
          : { mode: "height", value: MAX_ICON_PIXELS },
    });
    return scaled.render().asPng();
  } catch (error) {
    const message = (error as Error).message;
    throw new Error(
      message.includes("Target size is zero")
        ? "the SVG image is too wide or too tall to draw as an icon"
        : `the SVG image cannot be drawn: ${oneLine(message, 200)}`,
    );
  }
}

export const RENDER_TIMEOUT_MS = 20_000;
const RENDER_COMMAND = "render";
const MAX_RENDER_BYTES = 8 * 1024 * 1024;
const TOO_SLOW = "the SVG image takes too long to draw";

// A small SVG can keep resvg busy for minutes or take gigabytes, and a WebAssembly call cannot be
// stopped from inside the process. So the drawing runs in a child process with a time limit and no
// environment, and this process only re-encodes the PNG that comes back.
export async function renderSvgIcon(
  svg: Uint8Array,
  timeoutMs = RENDER_TIMEOUT_MS,
): Promise<Uint8Array> {
  if (svg.byteLength === 0 || svg.byteLength > MAX_SVG_BYTES) {
    throw new Error(
      `the SVG image is empty or larger than ${MAX_SVG_BYTES} bytes`,
    );
  }
  const drawn = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        fileURLToPath(import.meta.url),
        RENDER_COMMAND,
      ],
      {
        encoding: "buffer",
        env: {},
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: MAX_RENDER_BYTES,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout);
        if (error.killed) return reject(new Error(TOO_SLOW));
        const message = oneLine(stderr.toString("utf8"), 300);
        reject(
          new Error(
            message.startsWith("the SVG image")
              ? message
              : "the SVG image cannot be drawn",
          ),
        );
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(svg);
  });
  return reencodeIcon(drawn);
}

function hasSecondHeader(png: Buffer): boolean {
  let headers = 0;
  let offset = SIGNATURE.length;
  while (offset + 8 <= png.length) {
    if (png.toString("latin1", offset + 4, offset + 8) === "IHDR") headers++;
    if (headers > 1) return true;
    offset += CHUNK_OVERHEAD + png.readUInt32BE(offset);
  }
  return false;
}

export function reencodeIcon(bytes: Uint8Array): Uint8Array {
  const head = Buffer.from(bytes.subarray(0, IHDR_END));
  if (
    head.length < IHDR_END ||
    !head.subarray(0, SIGNATURE.length).equals(SIGNATURE) ||
    head.toString("latin1", 12, 16) !== "IHDR"
  ) {
    throw new Error("the icon is not a PNG file");
  }
  if (
    head.readUInt32BE(16) > MAX_ICON_PIXELS ||
    head.readUInt32BE(20) > MAX_ICON_PIXELS
  ) {
    throw new Error(
      `the icon is larger than ${MAX_ICON_PIXELS} by ${MAX_ICON_PIXELS} pixels`,
    );
  }
  if (bytes.length > INTERLACE_OFFSET && bytes[INTERLACE_OFFSET] !== 0) {
    throw new Error("the icon is an interlaced PNG, which is not accepted");
  }
  const png = Buffer.from(bytes);
  if (hasSecondHeader(png)) {
    throw new Error("the icon has more than one header");
  }
  return PNG.sync.write(PNG.sync.read(png), {
    colorType: 6,
    deflateLevel: 9,
    filterType: 4,
  });
}

// The catalog icon is a still picture that resvg draws with no font, and Integration Service serves
// the SVG itself to a browser. Only elements that both draw the same way are allowed: no text, no
// foreignObject, no image (it can hold a second SVG that this check never reads), no animation and no
// title, desc or metadata.
// A style element stays allowed, though a rule such as a dark colour scheme applies only in a browser.
// A name outside this list fails, and so does every prefixed name, as in the gate library.
const DRAWN_ELEMENTS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "style",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "pattern",
  "marker",
  "filter",
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDistantLight",
  "feDropShadow",
  "feFlood",
  "feFuncA",
  "feFuncB",
  "feFuncG",
  "feFuncR",
  "feGaussianBlur",
  "feMerge",
  "feMergeNode",
  "feMorphology",
  "feOffset",
  "fePointLight",
  "feSpecularLighting",
  "feSpotLight",
  "feTile",
  "feTurbulence",
]);
const EVENT_HANDLER = /^on/i;
const SPACE = /\s/;

interface Tag {
  name: string;
  attributes: [name: string, value: string][];
}

// Reads each start tag and its attributes one at a time and honours the quotes, as an XML parser
// does, so a value that holds the text of another attribute cannot stand in for that attribute.
// It returns undefined for a tag it cannot read, and the caller refuses the image.
function tagsOf(markup: string): Tag[] | undefined {
  const tags: Tag[] = [];
  const skipSpace = (from: number): number => {
    let at = from;
    while (at < markup.length && SPACE.test(markup.charAt(at))) at++;
    return at;
  };
  const nameEnd = (from: number, stops: string): number => {
    let at = from;
    while (
      at < markup.length &&
      !SPACE.test(markup.charAt(at)) &&
      !stops.includes(markup.charAt(at))
    ) {
      at++;
    }
    return at;
  };
  let at = markup.indexOf("<");
  while (at !== -1) {
    if (markup.charAt(at + 1) === "/") {
      const close = markup.indexOf(">", at);
      if (close === -1) return undefined;
      at = markup.indexOf("<", close);
      continue;
    }
    let end = nameEnd(at + 1, "/><=\"'");
    const tag: Tag = { name: markup.slice(at + 1, end), attributes: [] };
    if (tag.name === "") return undefined;
    for (;;) {
      end = skipSpace(end);
      if (markup.startsWith("/>", end)) {
        end += 2;
        break;
      }
      if (markup.charAt(end) === ">") {
        end += 1;
        break;
      }
      const attributeEnd = nameEnd(end, "/><=\"'");
      const attribute = markup.slice(end, attributeEnd);
      const equals = skipSpace(attributeEnd);
      const open = skipSpace(equals + 1);
      const quote = markup.charAt(open);
      const close = markup.indexOf(quote, open + 1);
      if (
        attribute === "" ||
        markup.charAt(equals) !== "=" ||
        (quote !== '"' && quote !== "'") ||
        close === -1
      ) {
        return undefined;
      }
      tag.attributes.push([attribute, markup.slice(open + 1, close)]);
      end = close + 1;
    }
    tags.push(tag);
    at = markup.indexOf("<", end);
  }
  return tags;
}

// Read in document order, as an XML parser does, so a comment opener inside a CDATA section (or the
// reverse) cannot hide the markup that follows it.
const SKIPPED: readonly [open: string, close: string][] = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
];

const UNENDED = "the SVG image has a comment or a section that does not end";
// XML ends a comment at the first "-->" and allows no "--" inside it. An HTML parser also ends one at
// "<!-->", "<!--->" and "--!>", so it would read the rest of such a comment as markup. The gate
// library fails the same comments.
const AMBIGUOUS_COMMENT =
  "the SVG image has a comment that parsers read in different ways";

function isAmbiguousComment(body: string): boolean {
  return (
    body.includes("--") ||
    body.startsWith(">") ||
    body.startsWith("->") ||
    body.endsWith("-")
  );
}
// A DOCTYPE can quote a comment opener, which a parser reads as a literal and this reader would not.
const DECLARATION =
  "the SVG image has a DOCTYPE or another declaration, which the icon check cannot follow";

const ENCODING = /encoding\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

// This check and resvg read the bytes as UTF-8. A browser picks the encoding from the start of the
// file with a looser reader, which takes any instruction that begins with "xml", so each of those
// must be a plain XML declaration with no encoding or UTF-8. Another encoding makes the browser
// read different markup from the same bytes, and a style sheet instruction restyles the image.
function instructionProblem(instruction: string): string | undefined {
  const target = instruction.split(/\s/, 1)[0]?.toLowerCase() ?? "";
  if (!target.startsWith("xml")) return undefined;
  if (target === "xml-stylesheet") {
    return "the SVG image links a style sheet, which the catalog icon does not support";
  }
  if (target !== "xml") {
    return "the SVG image has an instruction whose name begins with xml, which the icon check cannot follow";
  }
  const [, double, single] = ENCODING.exec(instruction) ?? [];
  const encoding = double ?? single;
  if (encoding === undefined) {
    return /encoding/i.test(instruction)
      ? "the SVG image declares an encoding that the icon check cannot read"
      : undefined;
  }
  return encoding.toLowerCase() === "utf-8"
    ? undefined
    : "the SVG image declares an encoding other than UTF-8";
}

function markupOf(text: string): { markup: string } | { problem: string } {
  let markup = "";
  let at = 0;
  while (at < text.length) {
    const next = text.indexOf("<", at);
    if (next === -1) break;
    markup += text.slice(at, next);
    const skipped = SKIPPED.find(([open]) => text.startsWith(open, next));
    if (skipped === undefined) {
      if (text.startsWith("<!", next)) return { problem: DECLARATION };
      markup += "<";
      at = next + 1;
      continue;
    }
    const end = text.indexOf(skipped[1], next + skipped[0].length);
    if (end === -1) return { problem: UNENDED };
    if (
      skipped[0] === "<!--" &&
      isAmbiguousComment(text.slice(next + skipped[0].length, end))
    ) {
      return { problem: AMBIGUOUS_COMMENT };
    }
    if (skipped[0] === "<?") {
      const problem = instructionProblem(text.slice(next + 2, end));
      if (problem !== undefined) return { problem };
    }
    at = end + skipped[1].length;
  }
  return { markup: markup + text.slice(at) };
}
const GZIP_MAGIC = [0x1f, 0x8b];

function isBlank(png: Uint8Array): boolean {
  const { data } = PNG.sync.read(Buffer.from(png));
  for (let offset = 3; offset < data.length; offset += 4) {
    if (data[offset] !== 0) return false;
  }
  return true;
}

export async function svgIconProblem(
  svg: Uint8Array,
  timeoutMs = RENDER_TIMEOUT_MS,
): Promise<string | undefined> {
  if (svg.byteLength === 0 || svg.byteLength > MAX_SVG_BYTES) {
    return `the SVG image is empty or larger than ${MAX_SVG_BYTES} bytes`;
  }
  if (GZIP_MAGIC.every((byte, index) => svg[index] === byte)) {
    return "the SVG image is compressed, and it must be plain SVG text";
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(svg);
  } catch {
    return "the SVG image is not UTF-8 text";
  }
  const read = markupOf(text);
  if ("problem" in read) return read.problem;
  const { markup } = read;
  const tags = tagsOf(markup);
  if (tags === undefined) {
    return "the SVG image has a tag that the icon check cannot read";
  }
  for (const { name, attributes } of tags) {
    if (name.includes(":")) {
      return `the SVG image uses a prefixed <${oneLine(name, 40)}> element, which the catalog icon does not support`;
    }
    if (!DRAWN_ELEMENTS.has(name)) {
      return `the SVG image uses <${oneLine(name, 40)}>, which the catalog icon does not support`;
    }
    for (const [attribute, value] of attributes) {
      if (EVENT_HANDLER.test(attribute)) {
        return "the SVG image has an event handler attribute, which the catalog icon does not support";
      }
      if (
        (attribute === "href" || attribute.endsWith(":href")) &&
        !value.startsWith("#")
      ) {
        return "the SVG image links outside itself, and a link must start with #";
      }
    }
  }
  let png: Uint8Array;
  try {
    png = await renderSvgIcon(svg, timeoutMs);
  } catch (error) {
    return (error as Error).message;
  }
  return isBlank(png) ? "the SVG image draws nothing" : undefined;
}

export async function readNupkgIcon(
  run: Run,
  nupkgPath: string,
  iconEntry: string,
): Promise<Uint8Array | undefined> {
  const entry = await findNupkgEntry(run, nupkgPath, iconEntry, true);
  if (entry === undefined) return undefined;
  return new Promise((resolve, reject) => {
    execFile(
      "unzip",
      ["-p", nupkgPath, entry],
      {
        encoding: "buffer",
        maxBuffer: MAX_ICON_ENTRY_READ_BYTES,
        timeout: 120_000,
      },
      (error, stdout) =>
        error
          ? reject(
              new Error(
                `cannot read ${iconEntry}, it is missing, damaged or over ${MAX_ICON_ENTRY_READ_BYTES} bytes`,
              ),
            )
          : resolve(stdout),
    );
  });
}

if (
  process.argv[1] === fileURLToPath(import.meta.url) &&
  process.argv[2] === RENDER_COMMAND
) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  try {
    process.stdout.write(await drawSvg(Buffer.concat(chunks)));
  } catch (error) {
    process.stderr.write((error as Error).message);
    process.exitCode = 1;
  }
}
