import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { PNG } from "pngjs";
import { afterAll, describe, expect, it } from "vitest";
import {
  MAX_ICON_PIXELS,
  MAX_SVG_BYTES,
  readNupkgIcon,
  reencodeIcon,
  renderSvgIcon,
  svgIconProblem,
} from "../scripts/icon.ts";
import { zipOf } from "./helpers/nupkg.ts";
import {
  headerOnlyPng,
  pngOf,
  withInterlace,
  withSecondHeader,
  withTextChunk,
} from "./helpers/png.ts";

describe("reencodeIcon", () => {
  it("returns a PNG with the same pixels as the input", () => {
    const input = pngOf(8, 6);
    const output = reencodeIcon(input);
    const before = PNG.sync.read(input);
    const after = PNG.sync.read(Buffer.from(output));
    expect([after.width, after.height]).toEqual([8, 6]);
    expect(after.data.equals(before.data)).toBe(true);
  });

  it("drops a text chunk that hides data in the file, so the output differs from the input", () => {
    const input = withTextChunk(pngOf(), "Comment\0hidden payload");
    expect(input.includes("hidden payload")).toBe(true);
    const output = Buffer.from(reencodeIcon(input));
    expect(output.includes("hidden payload")).toBe(false);
    expect(output.equals(input)).toBe(false);
  });

  it("rejects bytes after the end of the image instead of keeping them", () => {
    const input = Buffer.concat([pngOf(), Buffer.from("trailing payload")]);
    expect(() => reencodeIcon(input)).toThrow(
      "unrecognised content at end of stream",
    );
  });

  it("rejects an interlaced PNG before it is decoded", () => {
    expect(() => reencodeIcon(withInterlace(pngOf(8, 8)))).toThrow(
      "the icon is an interlaced PNG, which is not accepted",
    );
  });

  it("returns the same bytes when it re-encodes its own output", () => {
    const once = reencodeIcon(pngOf(16, 16));
    expect(Buffer.from(reencodeIcon(once)).equals(Buffer.from(once))).toBe(
      true,
    );
  });

  it("accepts an image of exactly 512 by 512 pixels", () => {
    const side = MAX_ICON_PIXELS;
    const output = PNG.sync.read(Buffer.from(reencodeIcon(pngOf(side, side))));
    expect([output.width, output.height]).toEqual([side, side]);
  });

  it.each([
    ["wider than 512", 513, 512],
    ["taller than 512", 512, 513],
  ])("rejects an image %s", (_name, width, height) => {
    expect(() => reencodeIcon(pngOf(width, height))).toThrow(
      "the icon is larger than 512 by 512 pixels",
    );
  });

  it("reads the size from the header before it decodes", () => {
    expect(() => reencodeIcon(headerOnlyPng(40_000, 40_000))).toThrow(
      "the icon is larger than 512 by 512 pixels",
    );
  });

  it.each([
    ["declares a larger image", MAX_ICON_PIXELS + 1, MAX_ICON_PIXELS + 1],
    ["repeats the first header", 1, 1],
  ])(
    "rejects a second header that %s, before it decodes",
    (_name, width, height) => {
      const input = withSecondHeader(pngOf(1, 1), width, height);
      expect(() => reencodeIcon(input)).toThrow(
        "the icon has more than one header",
      );
    },
  );

  it.each([
    ["text", Buffer.from("not a png at all, just some text")],
    ["an empty file", Buffer.alloc(0)],
    ["a signature with no header", headerOnlyPng(1, 1).subarray(0, 10)],
  ])("rejects %s", (_name, bytes) => {
    expect(() => reencodeIcon(bytes)).toThrow("the icon is not a PNG file");
  });

  it("rejects a PNG whose data is damaged", () => {
    const input = pngOf();
    const damaged = Buffer.concat([input.subarray(0, 40), Buffer.alloc(20, 7)]);
    expect(() => reencodeIcon(damaged)).toThrow(
      "unrecognised content at end of stream",
    );
  });
});

describe("renderSvgIcon", { timeout: 30_000 }, () => {
  const svg = (body: string, size = 'width="64" height="64"') =>
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" ${size} viewBox="0 0 64 64">${body}</svg>`,
    );
  const pixel = (png: PNG, x: number, y: number) => [
    ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4),
  ];

  it("draws the shapes of the SVG at 512 pixels", async () => {
    const output = PNG.sync.read(
      Buffer.from(
        await renderSvgIcon(
          svg('<rect fill="#ff0000" x="0" y="0" width="32" height="64"/>'),
        ),
      ),
    );
    expect([output.width, output.height]).toEqual([512, 512]);
    expect(pixel(output, 100, 256)).toEqual([255, 0, 0, 255]);
    expect(pixel(output, 400, 256)).toEqual([0, 0, 0, 0]);
  });

  it("keeps the longer side at 512 pixels for an image that is not square", async () => {
    const wide = PNG.sync.read(
      Buffer.from(
        await renderSvgIcon(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100"/></svg>',
          ),
        ),
      ),
    );
    expect([wide.width, wide.height]).toEqual([512, 256]);
    const tall = PNG.sync.read(
      Buffer.from(
        await renderSvgIcon(
          Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="200"><rect width="100" height="200"/></svg>',
          ),
        ),
      ),
    );
    expect([tall.width, tall.height]).toEqual([256, 512]);
  });

  it("returns the same bytes for the same SVG", async () => {
    const input = svg('<circle fill="currentColor" cx="32" cy="32" r="20"/>');
    const first = Buffer.from(await renderSvgIcon(input));
    expect(first.equals(Buffer.from(await renderSvgIcon(input)))).toBe(true);
    expect(Buffer.from(reencodeIcon(first)).equals(first)).toBe(true);
  });

  it("does not fetch or draw an image the SVG links to", async () => {
    const output = PNG.sync.read(
      Buffer.from(
        await renderSvgIcon(
          svg(
            '<image href="https://example.invalid/a.png" width="64" height="64"/><image href="file:///etc/passwd" width="64" height="64"/>',
          ),
        ),
      ),
    );
    expect(output.data.every((byte) => byte === 0)).toBe(true);
  });

  it.each([
    ["an empty file", Buffer.alloc(0), "empty or larger than"],
    [
      "a file over the size cap",
      Buffer.concat([svg(""), Buffer.alloc(MAX_SVG_BYTES, 0x20)]),
      "empty or larger than",
    ],
    ["bytes that are not SVG", Buffer.from("not an svg"), "cannot be read"],
    ["a PNG", Buffer.from(pngOf(4, 4)), "cannot be read"],
  ])("rejects %s", async (_name, input, message) => {
    await expect(renderSvgIcon(input)).rejects.toThrow(message);
  });
});

describe("the time limit on drawing", () => {
  const slow = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><mask id="m"><rect fill="#fff" width="64" height="64"/></mask>${'<rect mask="url(#m)" fill="#f00" width="64" height="64"/>'.repeat(4000)}</svg>`,
  );

  it("stops an image that keeps the renderer busy", async () => {
    await expect(renderSvgIcon(slow, 1500)).rejects.toThrow(
      "the SVG image takes too long to draw",
    );
  });

  it("reports the same image as a problem", async () => {
    expect(await svgIconProblem(slow, 1500)).toBe(
      "the SVG image takes too long to draw",
    );
  });
});

describe("svgIconProblem", () => {
  const svg = (body: string, head = "") =>
    Buffer.from(
      `${head}<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg" width="64" height="64">${body}</svg>`,
    );
  const RECT = '<rect fill="#ff0000" width="64" height="64"/>';
  const NESTED =
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><text x="4" y="40">AB</text></svg>';

  it("accepts an image made of shapes", async () => {
    expect(await svgIconProblem(svg(RECT))).toBeUndefined();
  });

  it.each([
    ["text", '<text x="4" y="40">AB</text>'],
    ["text", `${RECT}<text x="4" y="40">AB</text>`],
    ["text", "<text>AB</text>"],
    ["text", `${RECT}<text\n x="4">AB</text>`],
    ["TEXT", `${RECT}<TEXT>AB</TEXT>`],
    ["tspan", `${RECT}<tspan>AB</tspan>`],
    ["script", `${RECT}<script>alert(1)</script>`],
    [
      "animate",
      `<rect fill="#ff0000" width="64" height="64"><animate attributeName="opacity" to="0" dur="1s" fill="freeze"/></rect>`,
    ],
    ["set", `${RECT}<set attributeName="fill" to="blue"/>`],
    ["a", `${RECT}<a href="#x"><rect width="4" height="4"/></a>`],
    ["newElement", `${RECT}<newElement/>`],
    [
      "image",
      `${RECT}<image width="64" height="64" href="data:image/svg+xml;base64,${Buffer.from(NESTED).toString("base64")}"/>`,
    ],
    [
      "image",
      `${RECT}<image width="64" height="64" href="&#100;ata:image/svg+xml;base64,${Buffer.from(NESTED).toString("base64")}"/>`,
    ],
    [
      "image",
      `${RECT}<image href="https://example.invalid/a.png" width="64" height="64"/>`,
    ],
    [
      "feImage",
      `${RECT}<filter id="f"><feImage href="data:image/svg+xml,x"/></filter>`,
    ],
    [
      "foreignObject",
      `${RECT}<foreignObject width="64" height="64"><p xmlns="http://www.w3.org/1999/xhtml">AB</p></foreignObject>`,
    ],
  ])(
    "rejects an image that uses <%s>, which the icon does not support",
    async (tag, body) => {
      expect(await svgIconProblem(svg(body))).toBe(
        `the SVG image uses <${tag}>, which the catalog icon does not support`,
      );
    },
  );

  it.each([
    ["a comment", "<!-- <text>old label</text> -->"],
    [
      "a comment with a link",
      '<!-- <use href="https://example.invalid/a.svg"/> -->',
    ],
    ["a CDATA section", "<![CDATA[ <text>old label</text> ]]>"],
    ["a processing instruction", "<?note <text>old label</text> ?>"],
  ])(
    "accepts a shape icon with a refused tag inside %s",
    async (_name, extra) => {
      expect(await svgIconProblem(svg(`${RECT}${extra}`))).toBeUndefined();
    },
  );

  it.each([
    [
      "a comment opener inside a CDATA section",
      "<![CDATA[ <!-- ]]><text>AB</text><![CDATA[ --> ]]>",
    ],
    [
      "a CDATA opener inside a comment",
      "<!-- <![CDATA[ --><text>AB</text><!-- ]]> -->",
    ],
    [
      "a comment opener inside a processing instruction",
      "<?x <!-- ?><text>AB</text><?y --> ?>",
    ],
  ])("still rejects text that follows %s", async (_name, body) => {
    expect(await svgIconProblem(svg(`${RECT}${body}`))).toBe(
      "the SVG image uses <text>, which the catalog icon does not support",
    );
  });

  it.each([
    [
      "a DOCTYPE whose literal opens a comment over the whole image",
      `<!DOCTYPE svg SYSTEM "<!--"><svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${RECT}<text>AB</text><g id="-->"/></svg>`,
    ],
    [
      "a plain DOCTYPE",
      `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${svg(RECT).toString("utf8")}`,
    ],
    [
      "another declaration",
      svg(`${RECT}<!ATTLIST rect id ID #IMPLIED>`).toString("utf8"),
    ],
  ])("rejects %s", async (_name, text) => {
    expect(await svgIconProblem(Buffer.from(text))).toBe(
      "the SVG image has a DOCTYPE or another declaration, which the icon check cannot follow",
    );
  });

  it.each([
    [
      "an onload attribute",
      `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" onload="document.title='x'">${RECT}</svg>`,
      "the SVG image has an event handler attribute, which the catalog icon does not support",
    ],
    [
      "an event handler in another case",
      svg(
        `<rect ONCLICK="x()" fill="#ff0000" width="64" height="64"/>`,
      ).toString("utf8"),
      "the SVG image has an event handler attribute, which the catalog icon does not support",
    ],
    [
      "an XHTML script under a prefix",
      svg(
        `${RECT}<h:script xmlns:h="http://www.w3.org/1999/xhtml">document.title='x'</h:script>`,
      ).toString("utf8"),
      "the SVG image uses a prefixed <h:script> element, which the catalog icon does not support",
    ],
    [
      "an XHTML iframe under a prefix",
      svg(
        `${RECT}<h:iframe xmlns:h="http://www.w3.org/1999/xhtml" src="data:text/html,hi"/>`,
      ).toString("utf8"),
      "the SVG image uses a prefixed <h:iframe> element, which the catalog icon does not support",
    ],
    [
      "a style element under a prefix of another namespace, which the renderer still applies",
      svg(`${RECT}<m:style xmlns:m="urn:x">rect{fill:#00f}</m:style>`).toString(
        "utf8",
      ),
      "the SVG image uses a prefixed <m:style> element, which the catalog icon does not support",
    ],
    [
      "a style sheet instruction",
      `<?xml-stylesheet type="text/css" href="data:text/css,rect%7Bfill:red%7D"?>${svg(RECT).toString("utf8")}`,
      "the SVG image links a style sheet, which the catalog icon does not support",
    ],
    [
      "an encoding declaration that makes a browser read other markup",
      `<?xml version="1.0" encoding="Shift_JIS"?>${svg(`${RECT}<![CDATA[\u00c1]]><!-- ]]><text>AB</text> -->`).toString("utf8")}`,
      "the SVG image declares an encoding other than UTF-8",
    ],
    [
      "an instruction that only begins with xml and names an encoding, which a browser still reads",
      `<?xmlfoo encoding="Shift_JIS"?>${svg(RECT).toString("utf8")}`,
      "the SVG image has an instruction whose name begins with xml, which the icon check cannot follow",
    ],
    [
      "an encoding name in upper case letters",
      `<?xml version="1.0" ENCODING="Shift_JIS"?>${svg(RECT).toString("utf8")}`,
      "the SVG image declares an encoding other than UTF-8",
    ],
    [
      "an encoding with no quotes",
      `<?xml version="1.0" encoding=Shift_JIS?>${svg(RECT).toString("utf8")}`,
      "the SVG image declares an encoding that the icon check cannot read",
    ],
    [
      "a UTF-16 encoding declaration on UTF-8 bytes",
      `<?xml version='1.0' encoding='UTF-16'?>${svg(RECT).toString("utf8")}`,
      "the SVG image declares an encoding other than UTF-8",
    ],
  ])("rejects %s", async (_name, text, message) => {
    expect(await svgIconProblem(Buffer.from(text))).toBe(message);
  });

  it.each([
    ["an XML declaration with no encoding", '<?xml version="1.0"?>'],
    [
      "a UTF-8 declaration in lower case",
      '<?xml version="1.0" encoding="utf-8"?>',
    ],
    [
      "a byte order mark and a UTF-8 declaration",
      '\ufeff<?xml version="1.0" encoding="UTF-8"?>',
    ],
    [
      "an XMP packet instruction",
      "<?xpacket begin='' id='W5M0MpCehiHzreSzNTczkc9d'?>",
    ],
  ])("accepts a shape icon with %s", async (_name, head) => {
    const text = head.startsWith("<?xpacket")
      ? svg(`${head}${RECT}`).toString("utf8")
      : `${head}${svg(RECT).toString("utf8")}`;
    expect(await svgIconProblem(Buffer.from(text))).toBeUndefined();
  });

  it("names the size, not the renderer, for an image that is too wide", async () => {
    const wide =
      '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="1"><rect fill="#f00" width="3000" height="1"/></svg>';
    expect(await svgIconProblem(Buffer.from(wide))).toBe(
      "the SVG image is too wide or too tall to draw as an icon",
    );
  });

  it("rejects a comment that does not end", async () => {
    expect(await svgIconProblem(svg(`${RECT}<!-- <text>AB</text>`))).toBe(
      "the SVG image has a comment or a section that does not end",
    );
  });

  it.each([
    ["an HTML parser ends at once", "<!--><text>AB</text>-->"],
    ["an HTML parser ends after one dash", "<!---><text>AB</text>-->"],
    ["holds a bang ending", "<!-- a --!><text>AB</text> -->"],
    ["holds two dashes", "<!-- a -- b -->"],
    ["ends with three dashes", "<!-- a --->"],
  ])(
    "rejects a comment that %s, as the gate library does",
    async (_name, comment) => {
      expect(await svgIconProblem(svg(`${RECT}${comment}`))).toBe(
        "the SVG image has a comment that parsers read in different ways",
      );
    },
  );

  it.each(["title", "desc", "metadata"])(
    "rejects a %s element, so a comment inside it cannot hide markup",
    async (name) => {
      const body = `${RECT}<${name}><!-- <text>AB</text> --></${name}>`;
      expect(await svgIconProblem(svg(body))).toBe(
        `the SVG image uses <${name}>, which the catalog icon does not support`,
      );
    },
  );

  it("accepts a comment with single dashes", async () => {
    expect(
      await svgIconProblem(svg(`<!-- a - b -->${RECT}<!-- -x- -->`)),
    ).toBeUndefined();
  });

  it("accepts a style element, as an image with a dark colour scheme rule uses one", async () => {
    const body =
      '<style>.ink { fill: #000000; } @media (prefers-color-scheme: dark) { .ink { fill: #FFFFFF; } }</style><rect class="ink" width="64" height="64"/>';
    expect(await svgIconProblem(svg(body))).toBeUndefined();
  });

  it("accepts a gradient and a use that link inside the file", async () => {
    const body =
      '<defs><linearGradient id="a"><stop offset="0" stop-color="#f00"/></linearGradient><linearGradient id="b" xlink:href="#a" xmlns:xlink="http://www.w3.org/1999/xlink"/><rect id="r" width="32" height="32" fill="url(#b)"/></defs><use href="#r"/>';
    expect(await svgIconProblem(svg(body))).toBeUndefined();
  });

  it.each([
    ["another file", '<use href="other.svg#r"/>'],
    ["a web address", `<use xlink:href='https://example.invalid/a.svg#r'/>`],
    ["a data URI", '<use href="data:image/svg+xml,x"/>'],
    ["a character reference", '<use href="&#35;r"/>'],
    ["nothing", '<use href=""/>'],
  ])("rejects a link to %s", async (_name, body) => {
    expect(await svgIconProblem(svg(`${RECT}${body}`))).toBe(
      "the SVG image links outside itself, and a link must start with #",
    );
  });

  it("rejects an entity declaration, which could hide a text element", async () => {
    const head =
      "<!DOCTYPE svg [<!ENTITY t \"<text x='4' y='40'>AB</text>\">]>";
    expect(await svgIconProblem(svg(`${RECT}&t;`, head))).toBe(
      "the SVG image has a DOCTYPE or another declaration, which the icon check cannot follow",
    );
  });

  it.each([
    ["an entity declaration", '<!-- <!ENTITY t "x"> is not used here -->'],
    ["a DOCTYPE", "<!-- <!DOCTYPE svg> was removed -->"],
  ])(
    "accepts a shape icon whose comment mentions %s",
    async (_name, comment) => {
      expect(await svgIconProblem(svg(`${comment}${RECT}`))).toBeUndefined();
    },
  );

  it("rejects the prefixed metadata elements that an editor exports, as the gate library does", async () => {
    const exported = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:cc="http://creativecommons.org/ns#" xmlns:dc="http://purl.org/dc/elements/1.1/" width="64" height="64" inkscape:version="1.3">
      <sodipodi:namedview id="base" pagecolor="#ffffff"><inkscape:grid type="xygrid"/></sodipodi:namedview>
      <metadata><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format><dc:type rdf:resource="http://purl.org/dc/dcmitype/StillImage"/></cc:Work></rdf:RDF></metadata>
      <title>Logo</title>
      <g inkscape:label="Layer 1">${RECT}</g>
    </svg>`;
    expect(await svgIconProblem(Buffer.from(exported))).toBe(
      "the SVG image uses a prefixed <sodipodi:namedview> element, which the catalog icon does not support",
    );
  });

  it.each([
    [
      "a prefix that names the SVG namespace",
      `${RECT}<s:text x="4" y="40">AB</s:text>`,
      "the SVG image uses a prefixed <s:text> element, which the catalog icon does not support",
    ],
    [
      "a prefix in another script that names the SVG namespace",
      `${RECT}<é:text xmlns:é="http://www.w3.org/2000/svg">AB</é:text>`,
      "the SVG image uses a prefixed <é:text> element, which the catalog icon does not support",
    ],
    [
      "a prefix that names another namespace",
      `${RECT}<m:note xmlns:m="urn:meta"/>`,
      "the SVG image uses a prefixed <m:note> element, which the catalog icon does not support",
    ],
    [
      "a value that holds the text of a link, before the real one",
      `${RECT}<use data-a="href='#" href="https://example.invalid/a.svg#r" data-b="'"/>`,
      "the SVG image links outside itself, and a link must start with #",
    ],
    [
      "a tag with an attribute that has no quotes",
      `${RECT}<g id=a/>`,
      "the SVG image has a tag that the icon check cannot read",
    ],
    [
      "an SVG element inside metadata",
      `${RECT}<metadata><animate attributeName="opacity" to="0"/></metadata>`,
      "the SVG image uses <metadata>, which the catalog icon does not support",
    ],
  ])("still rejects %s", async (_name, body, message) => {
    expect(await svgIconProblem(svg(body))).toBe(message);
  });

  it.each([
    ["has no shape", ""],
    [
      "has only a transparent shape",
      '<rect fill="none" width="64" height="64"/>',
    ],
  ])(
    "rejects an image that %s, because it draws nothing",
    async (_name, body) => {
      expect(await svgIconProblem(svg(body))).toBe(
        "the SVG image draws nothing",
      );
    },
  );

  it("rejects a gzip stream, which would hide its tags from this check", async () => {
    const hidden = gzipSync(svg(`${RECT}<text x="4" y="40">AB</text>`));
    expect(await svgIconProblem(hidden)).toBe(
      "the SVG image is compressed, and it must be plain SVG text",
    );
  });

  it("rejects bytes that are not UTF-8", async () => {
    const latin1 = Buffer.concat([
      Buffer.from("<!-- "),
      Buffer.from([0xe9]),
      Buffer.from(" -->"),
      svg(RECT),
    ]);
    expect(await svgIconProblem(latin1)).toBe(
      "the SVG image is not UTF-8 text",
    );
  });

  it("reports an image over the size cap", async () => {
    const big = Buffer.concat([svg(RECT), Buffer.alloc(300 * 1024, 0x20)]);
    expect(await svgIconProblem(big)).toBe(
      `the SVG image is empty or larger than ${MAX_SVG_BYTES} bytes`,
    );
  });

  it("reports bytes that are not SVG", async () => {
    expect(await svgIconProblem(Buffer.from("not an svg"))).toBe(
      "the SVG image cannot be read",
    );
  });
});

describe("readNupkgIcon with a large entry", () => {
  it("refuses an icon entry over the read cap", async () => {
    const dir = await mkdtemp(join(tmpdir(), "icon-"));
    try {
      const path = join(dir, "node.nupkg");
      await writeFile(
        path,
        zipOf({
          "package.json": "{}",
          "assets/icon.png": new Uint8Array(1024 * 1024 + 1),
        }),
      );
      await expect(readNupkgIcon(path, "assets/icon.png")).rejects.toThrow(
        "assets/icon.png is over 1048576 bytes",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("readNupkgIcon with two names for one entry", () => {
  const dirs: string[] = [];
  afterAll(() =>
    Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))),
  );

  it("reads the entry under its header name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "icon-"));
    dirs.push(dir);
    const path = join(dir, "node.nupkg");
    const shown = pngOf(4, 4);
    const hidden = pngOf(8, 8);
    await writeFile(
      path,
      zipOf(
        {
          "package.json": "{}",
          "assets/icon.png": shown,
          "assets/decoy.png": hidden,
        },
        {
          "assets/icon.png": "assets/renamed.png",
          "assets/decoy.png": "assets/icon.png",
        },
      ),
    );
    const icon = await readNupkgIcon(path, "assets/icon.png");
    expect(Buffer.from(icon ?? "")).toEqual(Buffer.from(shown));
  });
});
