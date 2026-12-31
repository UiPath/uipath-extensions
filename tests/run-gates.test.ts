import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Run } from "../scripts/exec.ts";
import type { Library } from "../scripts/library.ts";
import { readPairs } from "../scripts/policy-files.ts";
import {
  isolatedRun,
  loadPolicy,
  scannerFor,
  sourceGateDeps,
  tomlParser,
} from "../scripts/run-gates.ts";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gates-root-"));
  await mkdir(join(root, "policy"));
  const lists: Record<string, string> = {
    "reserved-names.yaml": "- uipath\n",
    "allowed-node-imports.yaml": '- "node:util"\n',
    "allowed-dependencies.yaml": '- "@uipath/coded-functions-js-sdk"\n',
    "install-script-exempt-packages.yaml": "[]\n",
    "trusted-uipath-publishers.yaml": "[]\n",
    "python-allowed-dependencies.yaml": "[]\n",
    "python-allowed-stdlib.yaml": "[]\n",
    "python-banned-apis.yaml": "[]\n",
    "python-import-aliases.yaml": "{}\n",
  };
  for (const [name, text] of Object.entries(lists)) {
    await writeFile(join(root, "policy", name), text);
  }
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const library = {
  DEFAULT_POLICY: {
    allowedDependencies: [],
    trustedUipathScopePublishers: [],
    allowedNodeImports: ["node:path"],
    genericHosts: [],
    multiTenantHosts: [],
    reservedNames: [],
    osiLicenses: ["MIT"],
  },
} as unknown as Library;

describe("isolatedRun", () => {
  it("runs a command with a fixed environment that does not carry the token", async () => {
    vi.stubEnv("GH_TOKEN", "secret-token");
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    const base: Run = async (_command, _args, options) => {
      seen.push(options?.env);
      return { code: 0, stdout: "", stderr: "" };
    };
    await isolatedRun(base, "/home/gate")("tsc", ["--noEmit"], { cwd: "/x" });
    expect(seen[0]).toMatchObject({
      HOME: "/home/gate",
      npm_config_git: "git",
      npm_config_ignore_scripts: "true",
      npm_config_userconfig: "/dev/null",
    });
    expect(seen[0]).not.toHaveProperty("GH_TOKEN");
    expect(JSON.stringify(seen[0])).not.toContain("secret-token");
  });
});

describe("sourceGateDeps", () => {
  it("gives the source gate runners that do not carry the token", async () => {
    vi.stubEnv("GH_TOKEN", "secret-token");
    const seen: (NodeJS.ProcessEnv | undefined)[] = [];
    const base: Run = async (_command, _args, options) => {
      seen.push(options?.env);
      return { code: 0, stdout: '{"vulnerabilities":{}}', stderr: "" };
    };
    await writeFile(join(root, "package-lock.json"), '{"packages":{}}');
    const deps = await sourceGateDeps(
      { kind: "function", language: "node" },
      {} as Library,
      process.cwd(),
      "/work",
      base,
    );

    await deps.isolated("tsc", []);
    await deps.registry.auditSignatures("/x");
    await deps.scanner.scan(root);

    expect(seen).toHaveLength(3);
    for (const env of seen) {
      expect(env).toMatchObject({ HOME: join("/work", "home") });
      expect(env).not.toHaveProperty("GH_TOKEN");
    }
  });
});

describe("readPairs", () => {
  it("reads a list of id pairs", async () => {
    await writeFile(
      join(root, "policy/allowed-lookalikes.yaml"),
      '- ["uipath/toon", "uipath/totp"]\n',
    );
    expect(await readPairs(root, "allowed-lookalikes.yaml")).toEqual([
      ["uipath/toon", "uipath/totp"],
    ]);
  });

  it.each([
    ["a map", "uipath/toon: uipath/totp\n"],
    [
      "a pair of three ids",
      '- ["uipath/toon", "uipath/totp", "uipath/tote"]\n',
    ],
    ["an empty id", '- ["uipath/toon", ""]\n'],
  ])("rejects %s", async (_what, text) => {
    await writeFile(join(root, "policy/allowed-lookalikes.yaml"), text);
    await expect(readPairs(root, "allowed-lookalikes.yaml")).rejects.toThrow(
      "policy/allowed-lookalikes.yaml must be a list of id pairs",
    );
  });
});

describe("loadPolicy", () => {
  it("merges the policy files over the library defaults", async () => {
    expect(await loadPolicy(root, library)).toMatchObject({
      reservedNames: ["uipath"],
      allowedDependencies: ["@uipath/coded-functions-js-sdk"],
      allowedNodeImports: ["node:util"],
      osiLicenses: ["MIT"],
    });
  });

  it("loads the install script exemptions", async () => {
    expect(await loadPolicy(root, library)).toMatchObject({
      installScriptExempt: [],
    });
    await writeFile(
      join(root, "policy/install-script-exempt-packages.yaml"),
      '- "ssh2@1.17.0"\n',
    );
    expect(await loadPolicy(root, library)).toMatchObject({
      installScriptExempt: ["ssh2@1.17.0"],
    });
  });

  it("loads the python policy lists", async () => {
    await writeFile(
      join(root, "policy/python-allowed-dependencies.yaml"),
      "- httpx\n",
    );
    await writeFile(
      join(root, "policy/python-allowed-stdlib.yaml"),
      "- timeit\n",
    );
    await writeFile(join(root, "policy/python-banned-apis.yaml"), "- eval\n");
    await writeFile(
      join(root, "policy/python-import-aliases.yaml"),
      "yaml: pyyaml\n",
    );
    expect(await loadPolicy(root, library)).toMatchObject({
      pythonAllowedDependencies: ["httpx"],
      pythonAllowedStdlib: ["timeit"],
      pythonBannedApis: ["eval"],
      pythonImportAliases: { yaml: "pyyaml" },
    });
  });

  it("readMap rejects a non-string value", async () => {
    await writeFile(
      join(root, "policy/python-import-aliases.yaml"),
      "yaml: 1\n",
    );
    await expect(loadPolicy(root, library)).rejects.toThrow(
      "policy/python-import-aliases.yaml must be a map of strings",
    );
  });

  it("accepts no advisory when the file is missing", async () => {
    expect(await loadPolicy(root, library)).toMatchObject({
      acceptedAdvisories: [],
    });
  });

  it("loads the accepted advisories with their reason", async () => {
    await writeFile(
      join(root, "policy/accepted-advisories.yaml"),
      '- id: PYSEC-1\n  package: orjson\n  expires: "2027-01-31"\n  reason: No fix.\n',
    );
    expect((await loadPolicy(root, library)).acceptedAdvisories).toEqual([
      {
        id: "PYSEC-1",
        package: "orjson",
        expires: "2027-01-31",
        reason: "No fix.",
      },
    ]);
  });

  it.each([
    [
      "no reason",
      '- id: PYSEC-1\n  package: orjson\n  expires: "2027-01-31"\n',
    ],
    [
      "an unknown key",
      '- id: PYSEC-1\n  package: orjson\n  expires: "2027-01-31"\n  reason: x\n  versions: all\n',
    ],
    [
      "a timestamp as expiry",
      '- id: PYSEC-1\n  package: orjson\n  expires: "2027-01-31T00:00:00Z"\n  reason: x\n',
    ],
    ["a map", "PYSEC-1: orjson\n"],
    ["an empty file", ""],
    ["null", "null\n"],
  ])("rejects an advisory file with %s", async (_name, text) => {
    await writeFile(join(root, "policy/accepted-advisories.yaml"), text);
    await expect(loadPolicy(root, library)).rejects.toThrow(
      "policy/accepted-advisories.yaml must be a list of entries with id, package, expires (YYYY-MM-DD) and reason",
    );
  });

  it("fails on a policy file that is not a list of strings", async () => {
    await writeFile(join(root, "policy/reserved-names.yaml"), "uipath: true\n");
    await expect(loadPolicy(root, library)).rejects.toThrow(
      "policy/reserved-names.yaml must be a list of strings",
    );
  });
});

describe("tomlParser", () => {
  it("returns the parsed value", () => {
    expect(tomlParser(() => ({ value: { a: 1 } }))("a = 1")).toEqual({ a: 1 });
  });

  it("throws the library error", () => {
    expect(() =>
      tomlParser(() => ({ error: "file is not valid TOML" }))("["),
    ).toThrow("file is not valid TOML");
  });
});

describe("scannerFor", () => {
  const withToml = { parseTomlText: () => ({ value: {} }) };
  const none = {};
  const unused: Run = async () => ({ code: 0, stdout: "", stderr: "" });
  const lockRead = async (
    prepared: { kind: "function" | "agent"; language?: "node" | "python" },
    lib: object,
  ) => {
    await writeFile(
      join(root, "policy", "license-exempt-packages.yaml"),
      "[]\n",
    );
    await writeFile(
      join(root, "policy", "python-license-exempt-packages.yaml"),
      "[]\n",
    );
    await writeFile(
      join(root, "policy", "python-license-overrides.yaml"),
      "{}\n",
    );
    const scanner = await scannerFor(prepared, lib, root, unused);
    const dir = await mkdtemp(join(tmpdir(), "scan-empty-"));
    try {
      await scanner.scan(dir);
      return "";
    } catch (error) {
      return (error as Error).message;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  it("uses the npm scanner for a JS function", async () => {
    expect(
      await lockRead({ kind: "function", language: "node" }, withToml),
    ).toContain("package-lock.json");
  });

  it("uses the PyPI scanner for a Python function with parseTomlText", async () => {
    expect(
      await lockRead({ kind: "function", language: "python" }, withToml),
    ).toContain("uv.lock");
  });

  it("uses no PyPI scanner for a Python function without parseTomlText", async () => {
    expect(
      await lockRead({ kind: "function", language: "python" }, none),
    ).toContain("package-lock.json");
  });

  it("uses the PyPI scanner for an agent", async () => {
    expect(
      await lockRead({ kind: "agent", language: "python" }, withToml),
    ).toContain("uv.lock");
  });
});
