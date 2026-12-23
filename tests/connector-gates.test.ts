import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ACTIVITIES_FILE,
  type Activity,
  activitiesFrom,
  activitiesShape,
  activityNames,
  MAX_ACTIVITIES,
} from "../scripts/activities.ts";
import {
  CONNECTOR_KEY,
  connectorKeyFor,
  readConnectorZip,
} from "../scripts/connector-zip.ts";
import { CONNECTOR_KEY as PACK_CONNECTOR_KEY } from "../scripts/pack-node.ts";
import { SOURCE_LIMITS } from "../scripts/patterns.ts";
import {
  connectorActivities,
  connectorKeyResult,
} from "../scripts/run-gates.ts";

const V4 = readFileSync(
  new URL("./fixtures/connector/v4-activities.json", import.meta.url),
  "utf8",
);
const KEY = "custom-community-teamvoices_acme";
const NODE = "acme/teamvoices";
const UIPATH_NODE = "uipath/teamvoices";
const UIPATH_KEY = "custom-community-teamvoices";
const text = (value: string) => new TextEncoder().encode(value);
const activity = (name: string, trigger = false, display = name): Activity => ({
  name,
  display_name: display,
  description: "",
  trigger,
});

const connectorZip = (
  files: Record<string, string> = {},
  key = KEY,
  elementKey = KEY,
): Uint8Array =>
  zipSync(
    Object.fromEntries(
      Object.entries({
        "app/element/element.json": JSON.stringify({ key: elementKey }),
        ...files,
      }).map(([path, body]) => [`periodic-${key}/${path}`, text(body)]),
    ),
  );

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const viewOf = (zip: Uint8Array) =>
  new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
const lastHeader = (zip: Uint8Array, signature: number): number => {
  const view = viewOf(zip);
  let at = zip.length - 4;
  while (view.getUint32(at, true) !== signature) at--;
  return at;
};

// Overwrites one field in the last header of a kind, as a crafted archive can.
const patched = (
  zip: Uint8Array,
  signature: number,
  field: number,
  value: number,
  bytes: 2 | 4 = 4,
): Uint8Array => {
  const out = zip.slice();
  const at = lastHeader(out, signature) + field;
  if (bytes === 2) viewOf(out).setUint16(at, value, true);
  else viewOf(out).setUint32(at, value, true);
  return out;
};
const withDeclaredSize = (zip: Uint8Array, size: number): Uint8Array =>
  patched(patched(zip, LOCAL, 22, size), CENTRAL, 24, size);

describe("readConnectorZip", () => {
  it("reads the key from the single top folder and element.json", () => {
    expect(readConnectorZip(connectorZip()).key).toBe(KEY);
  });

  it("returns only element.json and the files asked for", () => {
    const zip = connectorZip({ [ACTIVITIES_FILE]: "[]" });
    expect([...readConnectorZip(zip).files.keys()]).toEqual([
      "app/element/element.json",
    ]);
    expect([...readConnectorZip(zip, [ACTIVITIES_FILE]).files.keys()]).toEqual([
      "app/element/element.json",
      ACTIVITIES_FILE,
    ]);
  });

  it("reads a file the source gate allows, up to the 5 MiB source limit", () => {
    const body = `[${" ".repeat(SOURCE_LIMITS.fileBytes - 2)}]`;
    const zip = connectorZip({ [ACTIVITIES_FILE]: body });
    const read = readConnectorZip(zip, [ACTIVITIES_FILE]);
    expect(read.files.get(ACTIVITIES_FILE)).toHaveLength(
      SOURCE_LIMITS.fileBytes,
    );
  });

  it("refuses a file over the source limit instead of leaving it out", () => {
    const zip = connectorZip({
      [ACTIVITIES_FILE]: " ".repeat(SOURCE_LIMITS.fileBytes + 1),
    });
    expect(() => readConnectorZip(zip, [ACTIVITIES_FILE])).toThrow(
      `${ACTIVITIES_FILE} in the connector zip is larger than 5 MiB`,
    );
    expect(readConnectorZip(zip).key).toBe(KEY);
  });

  it("refuses an element.json over the source limit by name", () => {
    const zip = zipSync({
      [`periodic-${KEY}/app/element/element.json`]: text(
        `{"key":"${KEY}"}${" ".repeat(SOURCE_LIMITS.fileBytes)}`,
      ),
    });
    expect(() => readConnectorZip(zip)).toThrow(
      "app/element/element.json in the connector zip is larger than 5 MiB",
    );
  });

  it.each([4, 400])(
    "refuses a file of 12 bytes that declares %i bytes",
    (size) => {
      const zip = withDeclaredSize(
        connectorZip({ [ACTIVITIES_FILE]: '[{"name":1}]' }),
        size,
      );
      expect(() => readConnectorZip(zip, [ACTIVITIES_FILE])).toThrow(
        `${ACTIVITIES_FILE} in the connector zip declares ${size} bytes but holds 12`,
      );
    },
  );

  it("refuses a file over the source limit even when the header understates its size", () => {
    const zip = withDeclaredSize(
      connectorZip({
        [ACTIVITIES_FILE]: " ".repeat(SOURCE_LIMITS.fileBytes + 1),
      }),
      4,
    );
    expect(() => readConnectorZip(zip, [ACTIVITIES_FILE])).toThrow(
      `${ACTIVITIES_FILE} in the connector zip is larger than 5 MiB`,
    );
  });

  it("stops inflating at the source limit", () => {
    const zip = withDeclaredSize(
      connectorZip({ [ACTIVITIES_FILE]: " ".repeat(32 * 1024 * 1024) }),
      4,
    );
    const packed = viewOf(zip).getUint32(lastHeader(zip, CENTRAL) + 20, true);
    // The cut stream fails only for a reader that inflates past the limit to its end.
    const cut = patched(zip, CENTRAL, 20, Math.floor(packed / 2));
    expect(() => readConnectorZip(cut, [ACTIVITIES_FILE])).toThrow(
      `${ACTIVITIES_FILE} in the connector zip is larger than 5 MiB`,
    );
  });

  it("ignores an entry that the central directory does not list", () => {
    const shipped = connectorZip({ [ACTIVITIES_FILE]: "shipped" });
    const hidden = connectorZip({ [ACTIVITIES_FILE]: "reviewed" });
    const directoryOf = (zip: Uint8Array) =>
      viewOf(zip).getUint32(lastHeader(zip, END) + 16, true);
    const extra = hidden.slice(0, directoryOf(hidden));
    const at = directoryOf(shipped);
    const zip = patched(
      Buffer.concat([shipped.slice(0, at), extra, shipped.slice(at)]),
      END,
      16,
      at + extra.length,
    );
    const read = readConnectorZip(zip, [ACTIVITIES_FILE]);
    expect(new TextDecoder().decode(read.files.get(ACTIVITIES_FILE))).toBe(
      "shipped",
    );
  });

  it("reads a whole stored entry when its local header understates the size", () => {
    const name = `periodic-${KEY}/${ACTIVITIES_FILE}`;
    const zip = patched(
      zipSync({
        [`periodic-${KEY}/app/element/element.json`]: text(
          JSON.stringify({ key: KEY }),
        ),
        [name]: [text("x".repeat(329)), { level: 0 }],
      }),
      LOCAL,
      18,
      10,
    );
    const read = readConnectorZip(zip, [ACTIVITIES_FILE]);
    expect(read.files.get(ACTIVITIES_FILE)).toHaveLength(329);
    expect(unzipSync(zip)[name]).toHaveLength(329);
  });

  it("refuses a wanted file that the zip lists twice", () => {
    const twin = ACTIVITIES_FILE.replace("activities", "activitiez");
    const zip = Buffer.from(
      connectorZip({ [ACTIVITIES_FILE]: "[]", [twin]: "[1]" }),
    );
    for (let at = zip.indexOf(twin); at !== -1; at = zip.indexOf(twin)) {
      zip.write(ACTIVITIES_FILE, at);
    }
    expect(() => readConnectorZip(zip, [ACTIVITIES_FILE])).toThrow(
      `${ACTIVITIES_FILE} is in the connector zip more than once`,
    );
  });

  it("refuses an unknown compression method", () => {
    const zip = connectorZip({ [ACTIVITIES_FILE]: "[]" });
    expect(() =>
      readConnectorZip(patched(zip, CENTRAL, 10, 12, 2), [ACTIVITIES_FILE]),
    ).toThrow(`${ACTIVITIES_FILE} in the connector zip uses the unknown`);
  });

  it("refuses a deflate stream that is cut short", () => {
    const zip = connectorZip({ [ACTIVITIES_FILE]: "[]" });
    expect(() =>
      readConnectorZip(patched(zip, CENTRAL, 20, 1), [ACTIVITIES_FILE]),
    ).toThrow(`${ACTIVITIES_FILE} in the connector zip does not inflate`);
  });

  const plain = connectorZip({ [ACTIVITIES_FILE]: "[]" });
  const directorySize = (zip: Uint8Array) =>
    viewOf(zip).getUint32(lastHeader(zip, END) + 12, true);
  it.each<[string, Uint8Array]>([
    ["is empty", new Uint8Array()],
    ["has bytes after the end record", Buffer.concat([plain, text("x")])],
    ["lists fewer entries than it holds", patched(plain, END, 10, 1, 2)],
    ["lists more entries than it holds", patched(plain, END, 10, 3, 2)],
    ["counts fewer entries on this disk", patched(plain, END, 8, 1, 2)],
    ["spans several disks", patched(plain, END, 4, 1, 2)],
    ["declares a zip comment", patched(plain, END, 20, 5, 2)],
    ["declares a wrong directory size", patched(plain, END, 12, 1)],
    [
      "hides a zip64 locator in the comment of the last entry",
      Buffer.concat([
        patched(plain, CENTRAL, 32, 20, 2).slice(0, -22),
        new Uint8Array([0x50, 0x4b, 0x06, 0x07]),
        new Uint8Array(16),
        patched(plain, END, 12, directorySize(plain) + 20).slice(-22),
      ]),
    ],
    ["has a directory offset out of range", patched(plain, END, 16, 2 ** 31)],
    ["has an entry offset out of range", patched(plain, CENTRAL, 42, 2 ** 31)],
    ["has an entry offset off a header", patched(plain, CENTRAL, 42, 1)],
    ["has a packed size out of range", patched(plain, CENTRAL, 20, 2 ** 31)],
    [
      "has a zip64 locator before the end record",
      Buffer.concat([
        plain.slice(0, -22),
        new Uint8Array([0x50, 0x4b, 0x06, 0x07]),
        new Uint8Array(16),
        plain.slice(-22),
      ]),
    ],
  ])("refuses a zip that %s", (_name, zip) => {
    expect(() => readConnectorZip(zip)).toThrow(
      "the connector zip is malformed",
    );
  });

  it("reads a key without a publisher suffix from the top folder", () => {
    const zip = connectorZip({}, UIPATH_KEY, UIPATH_KEY);
    expect(readConnectorZip(zip).key).toBe(UIPATH_KEY);
  });

  it("refuses a top folder whose key has two publisher suffixes", () => {
    const key = "custom-community-teamvoices_acme_extra";
    expect(() => readConnectorZip(connectorZip({}, key, key))).toThrow(
      "one top folder",
    );
  });

  it("refuses a zip with two top folders", () => {
    const zip = zipSync({
      [`periodic-${KEY}/app/element/element.json`]: text(`{"key":"${KEY}"}`),
      "periodic-custom-other/app/element/element.json": text("{}"),
    });
    expect(() => readConnectorZip(zip)).toThrow("one top folder");
  });

  it("refuses a top folder that is not a custom key", () => {
    expect(() => readConnectorZip(connectorZip({}, "design-x"))).toThrow(
      "one top folder",
    );
  });

  it("refuses element.json that names another key", () => {
    expect(() =>
      readConnectorZip(connectorZip({}, KEY, "custom-acme-other")),
    ).toThrow(`does not name the key ${KEY}`);
  });
});

describe("CONNECTOR_KEY", () => {
  it("is the one pattern the packer and the zip reader share", () => {
    expect(CONNECTOR_KEY).toBe(PACK_CONNECTOR_KEY);
  });

  it.each([
    "custom-acme",
    "custom-community-websearch",
    "custom-community-websearch_acme",
  ])("accepts %s", (key) => {
    expect(CONNECTOR_KEY.test(key)).toBe(true);
  });

  it.each([
    "design-x",
    "custom-",
    "custom-a_",
    "custom-_a",
    "custom-a__b",
    "custom-a_b_c",
    "custom-a_-b",
    "custom-A",
  ])("refuses %s", (key) => {
    expect(CONNECTOR_KEY.test(key)).toBe(false);
  });
});

describe("the connector-key gate", () => {
  let root: string;
  let sourceDir: string;

  const folder = async (dir: string, key: string) => {
    await mkdir(join(dir, "app/element"), { recursive: true });
    await writeFile(join(dir, "app/element/element.json"), `{"key":"${key}"}`);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "connector-key-"));
    sourceDir = join(root, "source");
    await folder(sourceDir, KEY);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const gate = (node = NODE) =>
    connectorKeyResult(
      { root, node } as Parameters<typeof connectorKeyResult>[0],
      sourceDir,
    );

  it("passes the key of its node", async () => {
    expect((await gate()).status).toBe("pass");
  });

  it("fails a key that is not custom-community-<name>_<publisher>", async () => {
    for (const key of [
      "custom-acme-teamvoices",
      "design-acme-teamvoices",
      "custom-community-acme-teamvoices",
      "custom-community-teamvoices_rival",
      "custom-community-teamvoices_acme-v2",
      "custom-community-teamvoices",
    ]) {
      await folder(sourceDir, key);
      expect(await gate()).toMatchObject({
        status: "fail",
        findings: [
          {
            message: `the connector key must be ${KEY} for ${NODE}, not ${key}`,
          },
        ],
      });
    }
  });

  it("drops the publisher from the key of a uipath node", async () => {
    await folder(sourceDir, UIPATH_KEY);
    expect((await gate(UIPATH_NODE)).status).toBe("pass");
    await folder(sourceDir, `${UIPATH_KEY}_uipath`);
    expect(await gate(UIPATH_NODE)).toMatchObject({
      status: "fail",
      findings: [
        {
          message: `the connector key must be ${UIPATH_KEY} for ${UIPATH_NODE}, not ${UIPATH_KEY}_uipath`,
        },
      ],
    });
  });

  it("derives the key from the node id", () => {
    expect(connectorKeyFor("anthropic/claudecode")).toBe(
      "custom-community-claudecode_anthropic",
    );
    expect(connectorKeyFor("uipath/websearch")).toBe(
      "custom-community-websearch",
    );
  });

  it("gives two node ids two keys", () => {
    expect(connectorKeyFor("ab/c")).not.toBe(connectorKeyFor("a/bc"));
    expect(connectorKeyFor("uipath/foo")).not.toBe(connectorKeyFor("foo/foo"));
  });

  it("rejects a node id whose publisher or name is not lowercase letters and digits", () => {
    for (const node of [
      "acme/foo-bar",
      "uipath/foo-bar",
      "acme-labs/foo",
      "acme/foo_bar",
      "Acme/foo",
      "acme",
      "acme/foo/bar",
      "/foo",
      "acme/",
    ]) {
      expect(() => connectorKeyFor(node)).toThrow(
        "each part lowercase letters and digits only",
      );
    }
  });

  it("fails a node id with a hyphen instead of building a four-part key", async () => {
    const cases: [string, string][] = [
      ["acme/foo-bar", "custom-community-foo-bar_acme"],
      ["uipath/foo-bar", "custom-community-foo-bar"],
    ];
    for (const [node, key] of cases) {
      await folder(sourceDir, key);
      expect(await gate(node)).toMatchObject({
        status: "fail",
        findings: [
          {
            message: expect.stringContaining(
              "each part lowercase letters and digits only",
            ),
          },
        ],
      });
    }
  });

  it("fails a source with no key", async () => {
    await writeFile(join(sourceDir, "app/element/element.json"), "{}");
    expect((await gate()).status).toBe("fail");
  });
});

describe("activitiesFrom", () => {
  const read = activitiesFrom(V4);

  it("maps name, displayName, description and isTrigger, sorted by display_name", () => {
    expect(read).toEqual([
      {
        name: "CreateCrawl",
        display_name: "Crawl Website",
        description: "Crawl a site and return its pages.",
        trigger: false,
      },
      {
        name: "ExtractContent",
        display_name: "Extract Content",
        description: "",
        trigger: false,
      },
      {
        name: "PageChanged",
        display_name: "Page Changed",
        description: "Starts when a watched page changes.",
        trigger: true,
      },
      {
        name: "SearchWeb",
        display_name: "Search the Web",
        description: "Run a web search and return the top results.",
        trigger: false,
      },
    ]);
    expect(activitiesShape(read)).toEqual([]);
  });

  it("caps display_name at 80 and description at 300 characters", () => {
    const [found] = activitiesFrom(
      JSON.stringify([
        {
          name: "Long",
          displayName: "x".repeat(90),
          description: "y".repeat(400),
        },
      ]),
    );
    expect(found?.display_name).toHaveLength(80);
    expect(found?.description).toHaveLength(300);
  });

  it("drops an entry whose displayName is only spaces and hidden characters", () => {
    expect(
      activitiesFrom(JSON.stringify([{ name: "A", displayName: " ​ " }])),
    ).toEqual([]);
  });

  describe("display text", () => {
    const display = (value: string) =>
      activitiesFrom(JSON.stringify([{ name: "A", displayName: value }]))[0]
        ?.display_name;

    it.each([
      ["a Persian word with ZWNJ", "می‌خواهم"],
      ["a ZWJ emoji sequence", "👨‍👩‍👧"],
    ])("keeps %s unchanged", (_name, value) => {
      expect(display(value)).toBe(value);
    });

    it.each([
      ["a soft hyphen", "co­op", "coop"],
      ["a bidi override", "ab‮cd", "abcd"],
      ["a zero width space", "ab​cd", "abcd"],
      ["a byte order mark", "ab﻿cd", "abcd"],
      ["a tag character", "ab\u{E0067}cd", "abcd"],
    ])("strips %s without adding a space", (_name, value, expected) => {
      expect(display(value)).toBe(expected);
    });

    it("turns a control character into one space", () => {
      expect(display("a\tb\nc")).toBe("a b c");
    });

    it("trims joiners at the edges", () => {
      expect(display("‍pad‌")).toBe("pad");
    });

    it("drops an entry whose displayName is only joiners", () => {
      expect(
        activitiesFrom(JSON.stringify([{ name: "A", displayName: "‍" }])),
      ).toEqual([]);
    });

    it("gives activitiesShape a list it accepts", () => {
      const read = activitiesFrom(
        JSON.stringify([
          {
            name: "A",
            displayName: "می‌خواهم",
            description: "👨‍👩 ​family",
          },
        ]),
      );
      expect(activitiesShape(read)).toEqual([]);
    });
  });

  it.each([
    ["is not JSON", "[", `${ACTIVITIES_FILE} is not valid JSON`],
    ["is not a list", "{}", `${ACTIVITIES_FILE} must be a list`],
    [
      "has a non-object entry",
      "[1]",
      `${ACTIVITIES_FILE}[0] must be an object`,
    ],
    [
      "has a displayName that is not a string",
      '[{"name":"A","displayName":3}]',
      `${ACTIVITIES_FILE}[0].displayName must be a string`,
    ],
    [
      "has an isTrigger that is not a boolean",
      '[{"name":"A","displayName":"A","isTrigger":"yes"}]',
      `${ACTIVITIES_FILE}[0].isTrigger must be true or false`,
    ],
    [
      "has markup in a description",
      '[{"name":"A","displayName":"A","description":"<b>"}]',
      `${ACTIVITIES_FILE}[0].description must not contain "<" or ">"`,
    ],
    [
      "has a name with a hidden character",
      '[{"name":"A\\u202e","displayName":"A"}]',
      `${ACTIVITIES_FILE}[0].name must have no outer space or hidden characters`,
    ],
    [
      "has a name with a joiner",
      '[{"name":"A\\u200d","displayName":"A"}]',
      `${ACTIVITIES_FILE}[0].name must have no outer space or hidden characters`,
    ],
    [
      "has a name over 100 characters",
      JSON.stringify([{ name: "n".repeat(101), displayName: "A" }]),
      `${ACTIVITIES_FILE}[0].name must be at most 100 characters`,
    ],
    [
      "lists more than 200 activities",
      JSON.stringify(
        Array.from({ length: MAX_ACTIVITIES + 1 }, (_, i) => ({
          name: `A${i}`,
          displayName: `A${i}`,
        })),
      ),
      `${ACTIVITIES_FILE} lists 201 activities, over the cap of 200`,
    ],
  ])("fails when the file %s, naming the file", (_name, input, message) => {
    expect(() => activitiesFrom(input)).toThrow(message);
  });
});

describe("activitiesShape", () => {
  it.each([
    [
      "out of order",
      [activity("B"), activity("A")],
      "out of display_name order",
    ],
    [
      "unclean text",
      [{ ...activity("A"), display_name: " A" }],
      "is not a clean activity",
    ],
    [
      "an extra key",
      [{ ...activity("A"), extra: 1 }],
      "is not a clean activity",
    ],
  ])("rejects %s", (_name, value, message) => {
    expect(activitiesShape(value).join()).toContain(message);
  });

  it("reports an invalid item before a valid one instead of throwing", () => {
    expect(activitiesShape([null, activity("A")])).toEqual([
      "activities[0] is not a clean activity",
    ]);
  });

  it("checks order against the last valid item", () => {
    expect(activitiesShape([activity("B"), null, activity("A")])).toEqual([
      "activities[1] is not a clean activity",
      "activities[2] is out of display_name order",
    ]);
  });
});

describe("activityNames", () => {
  it("puts non-trigger names first, drops repeats and caps at 100", () => {
    expect(
      activityNames([
        activity("A", true),
        activity("B"),
        activity("C", false, "B"),
        activity("D"),
      ]),
    ).toEqual(["B", "D", "A"]);
    const many = Array.from({ length: 150 }, (_, i) =>
      activity(`N${String(i).padStart(3, "0")}`),
    );
    expect(activityNames(many)).toHaveLength(100);
  });
});

describe("the connector-activities gate", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "activities-gate-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const withFile = async (body: string) => {
    await mkdir(join(dir, "app/element/v4"), { recursive: true });
    await writeFile(join(dir, ACTIVITIES_FILE), body);
  };

  it("passes a V3 connector with no activities file", async () => {
    expect((await connectorActivities(dir)).status).toBe("pass");
  });

  it("passes a valid V4 file", async () => {
    await withFile(V4);
    expect((await connectorActivities(dir)).status).toBe("pass");
  });

  it("passes an empty list", async () => {
    await withFile("[]");
    expect((await connectorActivities(dir)).status).toBe("pass");
  });

  it("passes a file where only some entries drop out", async () => {
    await withFile('[{"name":"A"},{"name":"B","displayName":"B"}]');
    expect((await connectorActivities(dir)).status).toBe("pass");
  });

  it("fails a file whose entries all drop out", async () => {
    await withFile('[{"name":"A"},{"displayName":"B"}]');
    expect(await connectorActivities(dir)).toMatchObject({
      id: "connector-activities",
      status: "fail",
      findings: [
        {
          message: `${ACTIVITIES_FILE} lists 2 activities and none has both a name and a displayName`,
        },
      ],
    });
  });

  it("fails a malformed V4 file with a message that names it", async () => {
    await withFile('[{"name":"A","displayName":"A","isTrigger":1}]');
    expect(await connectorActivities(dir)).toMatchObject({
      id: "connector-activities",
      status: "fail",
      findings: [
        { message: `${ACTIVITIES_FILE}[0].isTrigger must be true or false` },
      ],
    });
  });
});
