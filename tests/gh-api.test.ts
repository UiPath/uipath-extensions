import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Run, run } from "../scripts/exec.ts";
import {
  createApi,
  type GhApi,
  isNotFound,
  readAt,
  setOutputs,
} from "../scripts/gh-api.ts";

const FAKE_GH = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const fail = (message) => {
  process.stderr.write(message);
  process.exit(1);
};
if (args[0] !== "api") fail("unknown command " + args[0]);
let method;
let accept = "";
let paginate = false;
let slurp = false;
const fields = {};
const rest = args.slice(1);
const path = rest.pop();
for (let i = 0; i < rest.length; i++) {
  const arg = rest[i];
  if (arg === "-X") method = rest[++i];
  else if (arg === "-H") accept = rest[++i];
  else if (arg === "--paginate") paginate = true;
  else if (arg === "--slurp") slurp = true;
  else if (arg === "-f" || arg === "-F") {
    const text = rest[++i];
    const at = text.indexOf("=");
    const key = text.slice(0, at);
    const value = text.slice(at + 1);
    if (arg === "-f") fields[key] = value;
    else if (value === "true" || value === "false") fields[key] = value === "true";
    else if (/^[0-9]+$/.test(value)) fields[key] = Number(value);
    else if (value.startsWith("@")) fields[key] = readFileSync(value.slice(1), "utf8");
    else fields[key] = value;
  } else fail("unknown flag " + arg);
}
if (slurp && !paginate) fail("the --slurp option requires --paginate");
if (path.includes("missing")) fail("gh: Not Found (HTTP 404)\\n");
if (path.includes("broken")) fail("gh: Server Error (HTTP 500)\\n");
if (path.includes("empty")) process.exit(0);
if (path.includes("pages")) {
  if (!paginate) process.stdout.write(JSON.stringify([1, 2]));
  else if (slurp) process.stdout.write(JSON.stringify([[1, 2], [3]]));
  else process.stdout.write(JSON.stringify([1, 2]) + JSON.stringify([3]));
  process.exit(0);
}
if (path.includes("file")) {
  process.stdout.write(
    accept === "Accept: application/vnd.github.raw+json"
      ? "raw text\\n"
      : JSON.stringify({ content: "cmF3IHRleHQK", encoding: "base64" }),
  );
  process.exit(0);
}
process.stdout.write(
  JSON.stringify({
    method: method ?? (Object.keys(fields).length > 0 ? "POST" : "GET"),
    fields,
  }),
);
`;

let dir: string;
let api: GhApi;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gh-api-"));
  const gh = join(dir, "gh");
  await writeFile(gh, FAKE_GH);
  await chmod(gh, 0o755);
  const viaFakeGh: Run = (command, args, options = {}) =>
    run(command, args, {
      ...options,
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH ?? ""}`,
      },
    });
  api = createApi(viaFakeGh);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("createApi with a gh executable", () => {
  it("reads one JSON document with a GET", async () => {
    expect(await api.get("repos/acme/node/echo")).toEqual({
      method: "GET",
      fields: {},
    });
  });

  it("returns the items of every page as one flat list", async () => {
    expect(await api.getAll("repos/acme/node/pages")).toEqual([1, 2, 3]);
  });

  it("returns a file as the raw text and not as the JSON wrapper", async () => {
    expect(await api.raw("repos/acme/node/file")).toBe("raw text\n");
  });

  it("sends a boolean as a JSON boolean and a string as a string", async () => {
    expect(
      await api.send("POST", "repos/acme/node/echo", {
        draft: true,
        prerelease: false,
        name: "v1",
      }),
    ).toEqual({
      method: "POST",
      fields: { draft: true, prerelease: false, name: "v1" },
    });
  });

  it.each(["true", "false", "42"])(
    "keeps the string %s a string",
    async (value) => {
      expect(
        await api.send("PATCH", "repos/acme/node/echo", { body: value }),
      ).toEqual({ method: "PATCH", fields: { body: value } });
    },
  );

  it("sends a body that starts with @ as text and never reads a file", async () => {
    const body = "@reviewer please look at /etc/hostname";
    expect(await api.send("POST", "repos/acme/node/echo", { body })).toEqual({
      method: "POST",
      fields: { body },
    });
  });

  it("returns nothing for an answer with an empty body", async () => {
    expect(await api.send("DELETE", "repos/acme/node/empty")).toBeUndefined();
  });

  it("names the path and the gh message when gh fails", async () => {
    await expect(api.get("repos/acme/node/broken")).rejects.toThrow(
      "gh api repos/acme/node/broken failed: gh: Server Error (HTTP 500)",
    );
  });

  it("fails a write when gh fails", async () => {
    await expect(
      api.send("POST", "repos/acme/node/broken", { name: "v1" }),
    ).rejects.toThrow("gh api repos/acme/node/broken failed");
  });
});

describe("isNotFound and readAt", () => {
  it("tells a 404 from other failures", () => {
    expect(isNotFound(new Error("gh: Not Found (HTTP 404)"))).toBe(true);
    expect(isNotFound(new Error("gh: Server Error (HTTP 500)"))).toBe(false);
    expect(isNotFound("gh: Not Found (HTTP 404)")).toBe(true);
  });

  it("reads a file at a ref as raw text", async () => {
    expect(await readAt(api, "acme/node", "file", "main")).toBe("raw text\n");
  });

  it("returns undefined for a file the ref does not have", async () => {
    expect(await readAt(api, "acme/node", "missing", "main")).toBeUndefined();
  });

  it("rethrows any failure that is not a 404", async () => {
    await expect(readAt(api, "acme/node", "broken", "main")).rejects.toThrow(
      "HTTP 500",
    );
  });
});

describe("setOutputs", () => {
  const original = process.env.GITHUB_OUTPUT;
  let outputFile: string;

  beforeEach(() => {
    outputFile = join(dir, "output");
    process.env.GITHUB_OUTPUT = outputFile;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (original === undefined) delete process.env.GITHUB_OUTPUT;
    else process.env.GITHUB_OUTPUT = original;
  });

  it("appends one key=value line per output to the GITHUB_OUTPUT file", async () => {
    await writeFile(outputFile, "earlier=1\n");
    setOutputs({ kind: "source", pr: "7" });
    expect(await readFile(outputFile, "utf8")).toBe(
      "earlier=1\nkind=source\npr=7\n",
    );
  });

  it("prints the lines when GITHUB_OUTPUT is not set", () => {
    delete process.env.GITHUB_OUTPUT;
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    setOutputs({ kind: "none" });
    expect(write).toHaveBeenCalledWith("kind=none\n");
  });

  it.each([
    ["a line feed", "ok\nadmin=true"],
    ["a carriage return", "ok\radmin=true"],
    ["a CRLF", "ok\r\nadmin=true"],
  ])("refuses a value with %s and writes nothing", async (_name, value) => {
    await writeFile(outputFile, "");
    expect(() => setOutputs({ first: "fine", reason: value })).toThrow(
      "output reason spans lines",
    );
    expect(await readFile(outputFile, "utf8")).toBe("");
  });
});
