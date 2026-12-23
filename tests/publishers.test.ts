import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parsePublisher,
  publisherPathOf,
  readPublishers,
} from "../scripts/publishers.ts";
import { PUBLISHER_FILE as VALID } from "./helpers/publisher.ts";

const MEMBER = "  - { login: jane, id: 678 }";
const DOMAIN = " domain: acme.example,";

const problemsOf = (text: string, name = "acme"): string[] => {
  const parsed = parsePublisher(text, name);
  return "problems" in parsed ? parsed.problems : [];
};

describe("a publisher file", () => {
  it("has a path that follows from the publisher", () => {
    expect(publisherPathOf("acme")).toBe("publishers/acme.yaml");
  });

  it("is read into a publisher", () => {
    expect(parsePublisher(VALID, "acme")).toEqual({
      publisher: {
        id: "acme",
        display_name: "Acme Inc.",
        url: "https://acme.example",
        github: { type: "org", login: "acme", id: 12345 },
        verified: {
          status: "verified",
          domain: "acme.example",
          date: "2027-01-12",
        },
        members: [{ login: "jane", id: 678 }],
        security_contact: "security@acme.example",
      },
    });
  });

  it.each([
    [
      "a revoked publisher",
      VALID.replace("status: verified", "status: revoked"),
    ],
    ["no url", VALID.replace("url: https://acme.example\n", "")],
    [
      "a user without a domain",
      VALID.replace("type: org", "type: user").replace(DOMAIN, ""),
    ],
    ["a name of 80 characters", VALID.replace("Acme Inc.", "a".repeat(80))],
    ["a name of one character", VALID.replace("Acme Inc.", "A")],
    ["a name with accents", VALID.replace("Acme Inc.", "Société Générale")],
    ["a Japanese name", VALID.replace("Acme Inc.", "株式会社アクメ")],
    [
      "a url with a path and a query",
      VALID.replace(
        "https://acme.example\n",
        "https://www.acme.example/a/b?c=d&e=%20\n",
      ),
    ],
  ])("accepts %s", (_name, text) => {
    expect(problemsOf(text)).toEqual([]);
  });

  it.each([
    [
      "an unknown field",
      `${VALID}icon: a.png\n`,
      "/ must NOT have additional properties",
    ],
    [
      "an unverified status",
      VALID.replace("status: verified", "status: unverified"),
      "/verified/status must be equal to one of the allowed values",
    ],
    [
      "an org without a domain",
      VALID.replace(DOMAIN, ""),
      "/verified must have required property 'domain'",
    ],
    [
      "an impossible date",
      VALID.replace("2027-01-12", "2027-02-30"),
      '/verified/date must match format "date"',
    ],
    [
      "no members",
      VALID.replace(`members:\n${MEMBER}`, "members: []"),
      "/members must NOT have fewer than 1 items",
    ],
    [
      "a member id in quotes",
      VALID.replace("id: 678", 'id: "678"'),
      "/members/0/id must be integer",
    ],
    [
      "an http url",
      VALID.replace("https://", "http://"),
      "/url must match pattern",
    ],
    [
      "a url with credentials",
      VALID.replace("https://", "https://acme.example@"),
      "/url must match pattern",
    ],
    [
      "a name of 81 characters",
      VALID.replace("Acme Inc.", "a".repeat(81)),
      "/display_name must NOT have more than 80 characters",
    ],
    [
      "a name with a tag",
      VALID.replace("Acme Inc.", "Acme <b>"),
      "/display_name must match pattern",
    ],
    [
      "a name that ends in a space",
      VALID.replace("Acme Inc.", '"Acme "'),
      "/display_name must match pattern",
    ],
    [
      "a right-to-left override in the name",
      VALID.replace("Acme Inc.", '"Acme\\u202e Inc."'),
      "/display_name must match pattern",
    ],
    [
      "a zero-width space in the name",
      VALID.replace("Acme Inc.", '"Ac\\u200bme"'),
      "/display_name must match pattern",
    ],
    [
      "a blank Hangul filler as the name",
      VALID.replace("Acme Inc.", '"\\u3164"'),
      "/display_name must match pattern",
    ],
    [
      "a blank braille cell as the name",
      VALID.replace("Acme Inc.", '"\\u2800"'),
      "/display_name must match pattern",
    ],
    [
      "a Hangul filler inside the name",
      VALID.replace("Acme Inc.", '"Ac\\u3164me"'),
      "/display_name must match pattern",
    ],
    [
      "a combining joiner in the name",
      VALID.replace("Acme Inc.", '"Ac\\u034fme"'),
      "/display_name must match pattern",
    ],
    [
      "a variation selector in the name",
      VALID.replace("Acme Inc.", '"Acme\\ufe0f"'),
      "/display_name must match pattern",
    ],
    [
      "a private use character in the name",
      VALID.replace("Acme Inc.", '"Ac\\ue000me"'),
      "/display_name must match pattern",
    ],
    [
      "a right-to-left override in the url",
      VALID.replace(
        "https://acme.example\n",
        '"https://acme.example/\\u202egnp"\n',
      ),
      "/url must match pattern",
    ],
    [
      "a zero-width space in the url",
      VALID.replace(
        "https://acme.example\n",
        '"https://acme.example/a\\u200bb"\n',
      ),
      "/url must match pattern",
    ],
    [
      "a url with a dot as its host",
      VALID.replace("https://acme.example\n", "https://.\n"),
      "/url must match pattern",
    ],
    [
      "a url with an empty label",
      VALID.replace("https://acme.example\n", "https://-..-\n"),
      "/url must match pattern",
    ],
    [
      "a duplicate key",
      `${VALID}id: acme\n`,
      "not valid YAML: Map keys must be unique",
    ],
    ["an empty file", "", "/ must be object"],
  ])("rejects %s", (_name, text, message) => {
    expect(problemsOf(text).join("\n")).toContain(message);
  });

  it("rejects an id that differs from the file name", () => {
    expect(problemsOf(VALID, "other")).toEqual([
      "id acme differs from the file name other",
    ]);
  });

  it("rejects the uipath publisher", () => {
    expect(
      problemsOf(VALID.replace("id: acme", "id: uipath"), "uipath"),
    ).toEqual([
      "uipath needs no publisher file, because nodes/uipath/ already has tier uipath",
    ]);
  });

  it("rejects a repeated member login or id", () => {
    expect(problemsOf(VALID.replace(MEMBER, `${MEMBER}\n${MEMBER}`))).toEqual([
      "duplicate member login jane",
      "duplicate member id 678",
    ]);
  });
});

describe("the publishers folder", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "publishers-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const put = (name: string, text: string) => {
    mkdirSync(join(root, "publishers"), { recursive: true });
    writeFileSync(join(root, "publishers", name), text);
  };

  it("may be missing, because git keeps no empty folder", async () => {
    expect(await readPublishers(root)).toEqual({
      publishers: new Map(),
      problems: [],
    });
  });

  it("gives the valid publishers next to the problems of a broken file", async () => {
    put("acme.yaml", VALID);
    put("bad.yaml", "id: bad\n");
    const { publishers, problems } = await readPublishers(root);
    expect([...publishers.keys()]).toEqual(["acme"]);
    expect(publishers.get("acme")?.display_name).toBe("Acme Inc.");
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem).toMatch(/^publishers\/bad\.yaml: /);
    }
  });

  it.each(["acme.yml", "Acme.yaml", "README.md", ".yaml"])(
    "reports %s as no publisher file",
    async (name) => {
      put(name, VALID);
      expect(await readPublishers(root)).toEqual({
        publishers: new Map(),
        problems: [
          `publishers/${name} is not a publisher file, expected publishers/<publisher>.yaml`,
        ],
      });
    },
  );

  it("reports a folder", async () => {
    mkdirSync(join(root, "publishers", "acme.yaml"), { recursive: true });
    expect((await readPublishers(root)).problems).toEqual([
      "publishers/acme.yaml is not a publisher file, expected publishers/<publisher>.yaml",
    ]);
  });

  it("throws when the folder cannot be listed", async () => {
    writeFileSync(join(root, "publishers"), "");
    await expect(readPublishers(root)).rejects.toThrow("ENOTDIR");
  });
});
