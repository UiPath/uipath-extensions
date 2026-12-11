import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseListing, readPackArtifact } from "../scripts/pack-artifact.ts";
import {
  ARTIFACT_CONNECTOR,
  ARTIFACT_ICON,
  ARTIFACT_LISTING,
  ARTIFACT_MANIFEST,
  ARTIFACT_NUPKG,
  formatListing,
  NUPKG_MAX_BYTES,
  readFolder,
} from "../scripts/pack-node.ts";
import { SOURCE_LIMITS } from "../scripts/patterns.ts";

const SHA = "d".repeat(64);
const line = (path: string, size: number | string = 1, sha = SHA): string =>
  `${sha}  ${size}  ${path}\n`;
const NUPKG = Buffer.from("PK nupkg bytes");

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pack-artifact-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const artifact = async (
  listing = line("package.json") + line("registration.yaml"),
): Promise<string> => {
  const out = join(dir, "node-pack");
  await mkdir(out);
  await writeFile(join(out, ARTIFACT_NUPKG), NUPKG);
  await writeFile(join(out, ARTIFACT_LISTING), listing);
  return out;
};

const problemsOf = async (out: string): Promise<string[]> => {
  const result = await readPackArtifact(out);
  if (result.ok) throw new Error("the artifact was accepted");
  return result.problems;
};

describe("readPackArtifact", () => {
  it("accepts the artifact pack-node writes, in the order it sorts", async () => {
    const folder = join(dir, "folder");
    for (const path of [
      "README.md",
      "package.json",
      "package-lock.json",
      "registration.yaml",
      "functions/node.ts",
      "functions/_maestro/connection.ts",
      "fixtures/ok.json",
      "assets/icon.png",
    ]) {
      await mkdir(join(folder, path, ".."), { recursive: true });
      await writeFile(join(folder, path), path);
    }
    const files = await readFolder(folder);
    expect(files.map((f) => f.path)).toEqual([
      "README.md",
      "assets/icon.png",
      "fixtures/ok.json",
      "functions/_maestro/connection.ts",
      "functions/node.ts",
      "package-lock.json",
      "package.json",
      "registration.yaml",
    ]);
    const out = await artifact(formatListing(files));
    const result = await readPackArtifact(out);
    expect(result).toEqual({
      ok: true,
      nupkg: {
        path: join(out, ARTIFACT_NUPKG),
        size: NUPKG.length,
        sha256: createHash("sha256").update(NUPKG).digest("hex"),
      },
      files,
      optional: [],
    });
  });

  it("reads connector.zip in place of node.nupkg for a connector pack", async () => {
    const out = join(dir, "node-pack");
    await mkdir(out);
    await writeFile(join(out, ARTIFACT_CONNECTOR), NUPKG);
    await writeFile(join(out, ARTIFACT_LISTING), line("registration.yaml"));
    const result = await readPackArtifact(out);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.nupkg.path).toBe(join(out, ARTIFACT_CONNECTOR));
  });

  it("rejects an artifact that holds both connector.zip and node.nupkg", async () => {
    const out = await artifact();
    await writeFile(join(out, ARTIFACT_CONNECTOR), NUPKG);
    expect(await problemsOf(out)).toEqual([
      `"${ARTIFACT_CONNECTOR}" is not part of the artifact`,
    ]);
  });

  it("rejects a folder that does not exist", async () => {
    expect(await problemsOf(join(dir, "absent"))).toEqual([
      "the artifact folder is missing or is not a plain folder",
    ]);
  });

  it("rejects an artifact folder that is itself a symlink", async () => {
    const real = await artifact();
    const link = join(dir, "link");
    await symlink(real, link);
    expect(await problemsOf(link)).toEqual([
      "the artifact folder is missing or is not a plain folder",
    ]);
  });

  it("rejects an extra file because only two files are allowed", async () => {
    const out = await artifact();
    await writeFile(join(out, "extra.txt"), "x");
    expect(await problemsOf(out)).toEqual([
      '"extra.txt" is not part of the artifact',
    ]);
  });

  it("rejects an extra folder because only two files are allowed", async () => {
    const out = await artifact();
    await mkdir(join(out, "nested"));
    expect(await problemsOf(out)).toEqual([
      '"nested" is not part of the artifact',
    ]);
  });

  it("rejects manifest.json when no optional file is named, as the gate.yml path reads it", async () => {
    const out = await artifact();
    await writeFile(join(out, ARTIFACT_MANIFEST), "{}");
    expect(await problemsOf(out)).toEqual([
      `"${ARTIFACT_MANIFEST}" is not part of the artifact`,
    ]);
  });

  describe("with an optional file", () => {
    const options = { optional: [ARTIFACT_MANIFEST] };

    it("accepts the artifact with the optional file and names it", async () => {
      const out = await artifact();
      await writeFile(join(out, ARTIFACT_MANIFEST), "{}");
      const result = await readPackArtifact(out, options);
      expect(result.ok && result.optional).toEqual([ARTIFACT_MANIFEST]);
    });

    it("accepts the artifact without the optional file", async () => {
      const result = await readPackArtifact(await artifact(), options);
      expect(result.ok && result.optional).toEqual([]);
    });

    it("rejects a file that is not in the list", async () => {
      const out = await artifact();
      await writeFile(join(out, ARTIFACT_MANIFEST), "{}");
      await writeFile(join(out, "icon.png"), "x");
      const result = await readPackArtifact(out, options);
      expect(!result.ok && result.problems).toEqual([
        '"icon.png" is not part of the artifact',
      ]);
    });

    it("rejects an optional file that is a symlink", async () => {
      const out = await artifact();
      await symlink("/etc/hosts", join(out, ARTIFACT_MANIFEST));
      const result = await readPackArtifact(out, options);
      expect(!result.ok && result.problems).toEqual([
        `${ARTIFACT_MANIFEST} is a symlink`,
      ]);
    });

    it("rejects an optional file that is a folder", async () => {
      const out = await artifact();
      await mkdir(join(out, ARTIFACT_MANIFEST));
      const result = await readPackArtifact(out, options);
      expect(!result.ok && result.problems).toEqual([
        `${ARTIFACT_MANIFEST} is not a regular file`,
      ]);
    });

    it("accepts the icon beside the manifest when both are named", async () => {
      const out = await artifact();
      await writeFile(join(out, ARTIFACT_MANIFEST), "{}");
      await writeFile(join(out, ARTIFACT_ICON), "png");
      const result = await readPackArtifact(out, {
        optional: [ARTIFACT_MANIFEST, ARTIFACT_ICON],
      });
      expect(result.ok && result.optional).toEqual([
        ARTIFACT_MANIFEST,
        ARTIFACT_ICON,
      ]);
    });

    it("rejects the icon when it is not named, as the gate.yml path reads it", async () => {
      const out = await artifact();
      await writeFile(join(out, ARTIFACT_ICON), "png");
      expect(await problemsOf(out)).toEqual([
        `"${ARTIFACT_ICON}" is not part of the artifact`,
      ]);
    });

    it("rejects an icon that is a symlink", async () => {
      const out = await artifact();
      await symlink("/etc/hosts", join(out, ARTIFACT_ICON));
      const result = await readPackArtifact(out, { optional: [ARTIFACT_ICON] });
      expect(!result.ok && result.problems).toEqual([
        `${ARTIFACT_ICON} is a symlink`,
      ]);
    });

    it("still requires the two named files", async () => {
      const out = await artifact();
      await writeFile(join(out, ARTIFACT_MANIFEST), "{}");
      await rm(join(out, ARTIFACT_LISTING));
      const result = await readPackArtifact(out, options);
      expect(!result.ok && result.problems).toEqual([
        `${ARTIFACT_LISTING} is missing`,
      ]);
    });
  });

  it("rejects a nupkg that is a symlink to a file outside the folder", async () => {
    const out = await artifact();
    await rm(join(out, ARTIFACT_NUPKG));
    await symlink("/etc/hosts", join(out, ARTIFACT_NUPKG));
    expect(await problemsOf(out)).toEqual([`${ARTIFACT_NUPKG} is a symlink`]);
  });

  it("rejects a listing that is a symlink to a file outside the folder", async () => {
    const out = await artifact();
    await rm(join(out, ARTIFACT_LISTING));
    await symlink("/etc/hosts", join(out, ARTIFACT_LISTING));
    expect(await problemsOf(out)).toEqual([`${ARTIFACT_LISTING} is a symlink`]);
  });

  it("rejects a nupkg that is a folder", async () => {
    const out = await artifact();
    await rm(join(out, ARTIFACT_NUPKG));
    await mkdir(join(out, ARTIFACT_NUPKG));
    expect(await problemsOf(out)).toEqual([
      `${ARTIFACT_NUPKG} is not a regular file`,
    ]);
  });

  it.each([ARTIFACT_NUPKG, ARTIFACT_LISTING])(
    "rejects an artifact without %s",
    async (name) => {
      const out = await artifact();
      await rm(join(out, name));
      expect(await problemsOf(out)).toEqual([`${name} is missing`]);
    },
  );

  it("rejects an empty nupkg", async () => {
    const out = await artifact();
    await writeFile(join(out, ARTIFACT_NUPKG), "");
    expect(await problemsOf(out)).toEqual([
      `${ARTIFACT_NUPKG} is 0 bytes, empty or over ${NUPKG_MAX_BYTES}`,
    ]);
  });

  it("rejects a nupkg one byte over the cap", async () => {
    const out = await artifact();
    await truncate(join(out, ARTIFACT_NUPKG), NUPKG_MAX_BYTES + 1);
    expect(await problemsOf(out)).toEqual([
      `${ARTIFACT_NUPKG} is ${NUPKG_MAX_BYTES + 1} bytes, empty or over ${NUPKG_MAX_BYTES}`,
    ]);
  });

  it("accepts a nupkg exactly at the cap", async () => {
    const out = await artifact();
    await truncate(join(out, ARTIFACT_NUPKG), NUPKG_MAX_BYTES);
    expect((await readPackArtifact(out)).ok).toBe(true);
  });

  it("rejects a listing larger than the read cap before reading it", async () => {
    const out = await artifact();
    await truncate(join(out, ARTIFACT_LISTING), 1024 * 1024 + 1);
    expect(await problemsOf(out)).toEqual([
      `${ARTIFACT_LISTING} is larger than ${1024 * 1024} bytes`,
    ]);
  });

  it("names the listing problem and keeps the nupkg check", async () => {
    const out = await artifact(line("b") + line("a"));
    await writeFile(join(out, ARTIFACT_NUPKG), "");
    expect(await problemsOf(out)).toHaveLength(2);
  });
});

describe("parseListing", () => {
  it("accepts a sorted listing", () => {
    expect(parseListing(line("a.ts", 3) + line("b/c.ts", 0))).toEqual({
      ok: true,
      files: [
        { path: "a.ts", size: 3, sha256: SHA },
        { path: "b/c.ts", size: 0, sha256: SHA },
      ],
    });
  });

  it.each([
    ["one space as the separator", `${SHA} 1 a.ts\n`],
    ["an upper case digest", line("a.ts", 1, SHA.toUpperCase())],
    ["a short digest", line("a.ts", 1, "d".repeat(63))],
    ["a negative size", line("a.ts", -1)],
    ["a size with a leading zero", line("a.ts", "01")],
    ["a size that is not a number", line("a.ts", "1e3")],
    ["a size past 15 digits", line("a.ts", "1".repeat(16))],
    ["a line without a path", `${SHA}  1  \n`],
    ["a carriage return in the line", line("a.ts").replace("\n", "\r\n")],
    ["a blank line", `${line("a.ts")}\n${line("b.ts")}`],
  ])("rejects %s", (_reason, text) => {
    const result = parseListing(text);
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems[0]).toContain(
      `${ARTIFACT_LISTING} line`,
    );
  });

  it.each([
    ["a parent segment", "../x.ts"],
    ["a parent segment in the middle", "functions/../../x.ts"],
    ["an absolute path", "/etc/passwd"],
    ["a dot segment", "./a.ts"],
    ["an empty segment", "functions//a.ts"],
    ["a trailing slash", "functions/"],
    ["a backslash", "src\\..\\x.ts"],
    ["a control character", "a\u0001.ts"],
    ["a line separator", "a .ts"],
  ])("rejects a path with %s because it can leave the folder", (_r, path) => {
    const result = parseListing(line(path));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.problems.join("\n")).toMatch(
      /not a path inside the node folder|control or backslash/,
    );
  });

  it("rejects an unsorted listing", () => {
    const result = parseListing(line("b.ts") + line("a.ts"));
    expect(result).toEqual({
      ok: false,
      problems: [`${ARTIFACT_LISTING} is not sorted by path at line 2, "a.ts"`],
    });
  });

  it("sorts by UTF-16 code unit, not by locale", () => {
    expect(parseListing(line("B.ts") + line("_c.ts") + line("a.ts")).ok).toBe(
      true,
    );
    expect(parseListing(line("a.ts") + line("B.ts"))).toEqual({
      ok: false,
      problems: [`${ARTIFACT_LISTING} is not sorted by path at line 2, "B.ts"`],
    });
  });

  it("rejects two files of one folder that are out of order", () => {
    const result = parseListing(
      line("functions/b.ts") + line("functions/a.ts"),
    );
    expect(result.ok).toBe(false);
  });

  it("rejects a duplicate path", () => {
    const result = parseListing(line("a.ts") + line("a.ts"));
    expect(result).toEqual({
      ok: false,
      problems: [`${ARTIFACT_LISTING} lists "a.ts" twice`],
    });
  });

  it("rejects a listing with no final newline", () => {
    expect(parseListing(line("a.ts").trimEnd())).toEqual({
      ok: false,
      problems: [`${ARTIFACT_LISTING} does not end with a newline`],
    });
  });

  it("rejects an empty listing because a node has files", () => {
    expect(parseListing("")).toEqual({
      ok: false,
      problems: [`${ARTIFACT_LISTING} is empty`],
    });
  });

  it("rejects a listing over the file cap", () => {
    const text = Array.from({ length: SOURCE_LIMITS.files + 1 }, (_, i) =>
      line(`f${String(i).padStart(4, "0")}.ts`),
    ).join("");
    expect(parseListing(text)).toEqual({
      ok: false,
      problems: [
        `${ARTIFACT_LISTING} lists more than ${SOURCE_LIMITS.files} files`,
      ],
    });
  });
});
