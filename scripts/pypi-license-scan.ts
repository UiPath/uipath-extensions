import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FetchJson, PostJson } from "./dep-tree-gate.ts";
import type { LicenseScanClient } from "./library.ts";
import { mapLimit } from "./license-scan.ts";
import { releaseUrl } from "./pypi-client.ts";

const OSV = "https://api.osv.dev/v1/";
const BATCH = 500;
const CONCURRENCY = 8;
const SEVERITIES = ["low", "moderate", "high", "critical"] as const;
type Severity = (typeof SEVERITIES)[number];

const CLASSIFIERS: Record<string, string> = {
  "MIT License": "MIT",
  "Apache Software License": "Apache-2.0",
  "ISC License (ISCL)": "ISC",
  "Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
  "Python Software Foundation License": "PSF-2.0",
  "The Unlicense (Unlicense)": "Unlicense",
  "GNU General Public License v2 (GPLv2)": "GPL-2.0-only",
  "GNU General Public License v3 (GPLv3)": "GPL-3.0-only",
  "GNU Lesser General Public License v3 (LGPLv3)": "LGPL-3.0-only",
};
const OSI = "License :: OSI Approved :: ";

const normalizePyName = (name: string) =>
  name.toLowerCase().replace(/[-_.]+/g, "-");
const normalizeKey = (key: string) => {
  const at = key.lastIndexOf("@");
  return at < 0 ? key : `${normalizePyName(key.slice(0, at))}${key.slice(at)}`;
};

interface Entry {
  name?: unknown;
  version?: unknown;
  source?: { registry?: unknown; editable?: unknown; virtual?: unknown };
}

// One SPDX id, such as MIT or Apache-2.0. Free text such as "MIT License" does not match.
const SPDX_ID = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;

function licenseOf(doc: unknown): string {
  const info = (doc as { info?: Record<string, unknown> } | undefined)?.info;
  if (typeof info?.license_expression === "string" && info.license_expression) {
    return info.license_expression;
  }
  const license = typeof info?.license === "string" ? info.license.trim() : "";
  // setuptools writes UNKNOWN when no license is set, so the classifiers decide.
  if (SPDX_ID.test(license) && license.toUpperCase() !== "UNKNOWN") {
    return license;
  }
  const mapped = (Array.isArray(info?.classifiers) ? info.classifiers : [])
    .filter((c): c is string => typeof c === "string" && c.startsWith(OSI))
    .map((c) => CLASSIFIERS[c.slice(OSI.length)]);
  return mapped.length === 1 && mapped[0] ? mapped[0] : "UNKNOWN";
}

function severityOf(doc: unknown): Severity {
  const raw = (
    doc as { database_specific?: { severity?: unknown } } | undefined
  )?.database_specific?.severity;
  const value = typeof raw === "string" ? raw.toLowerCase() : "";
  if (value === "medium") return "moderate";
  return SEVERITIES.includes(value as Severity)
    ? (value as Severity)
    : "critical";
}

// The other ids OSV knows the advisory by, such as the PYSEC id of a GHSA, so the gate can match
// an accepted advisory listed under either.
function aliasesOf(doc: unknown): string[] {
  const raw = (doc as { aliases?: unknown } | undefined)?.aliases;
  return Array.isArray(raw)
    ? raw.filter((alias): alias is string => typeof alias === "string")
    : [];
}

export function createPypiLicenseScanner(
  getJson: FetchJson,
  postJson: PostJson,
  opts: {
    exempt: string[];
    overrides?: Record<string, string>;
    vulnerabilitiesOnly?: boolean;
    parseToml: (text: string) => unknown;
  },
): LicenseScanClient {
  return {
    kind: "license-scan",
    async scan(rootDir) {
      const lock = opts.parseToml(
        await readFile(join(rootDir, "uv.lock"), "utf8"),
      ) as { package?: Entry[] };
      if (!Array.isArray(lock?.package) || lock.package.length === 0) {
        throw new Error("uv.lock has no package entries");
      }
      const project = (
        opts.parseToml(
          await readFile(join(rootDir, "pyproject.toml"), "utf8"),
        ) as { project?: { name?: unknown } }
      ).project?.name;
      if (typeof project !== "string") {
        throw new Error("pyproject.toml has no [project].name");
      }
      const exempt = new Set(opts.exempt.map(normalizeKey));
      const overrides = new Map(
        Object.entries(opts.overrides ?? {}).map(([name, license]) => [
          normalizePyName(name),
          license,
        ]),
      );
      const seen = new Map<
        string,
        { name: string; version: string; exempt: boolean }
      >();
      for (const { name, version, source } of lock.package) {
        if (typeof name !== "string" || typeof version !== "string") {
          throw new Error(
            `unscannable dependency ${String(name)}@${String(version)}`,
          );
        }
        const root = source?.editable === "." || source?.virtual === ".";
        if (root && normalizePyName(name) === normalizePyName(project)) {
          continue;
        }
        const key = `${normalizePyName(name)}@${version}`;
        const registry = source?.registry;
        if (
          typeof registry !== "string" ||
          !registry.startsWith("https://pypi.org/")
        ) {
          if (exempt.has(key)) continue;
          throw new Error(`unscannable dependency ${name}@${version}`);
        }
        seen.set(key, { name, version, exempt: exempt.has(key) });
      }
      const packages = [...seen.values()];
      // An exemption covers the license only: every PyPI package still goes to OSV.
      const licenses = opts.vulnerabilitiesOnly
        ? []
        : await mapLimit(
            packages.filter((p) => !p.exempt),
            CONCURRENCY,
            async ({ name, version }) => ({
              name,
              version,
              license:
                overrides.get(normalizePyName(name)) ??
                licenseOf(await getJson(releaseUrl(name, version))),
            }),
          );
      const found: { id: string; package: string }[] = [];
      for (let at = 0; at < packages.length; at += BATCH) {
        const chunk = packages.slice(at, at + BATCH);
        const answer = (await postJson(`${OSV}querybatch`, {
          queries: chunk.map(({ name, version }) => ({
            package: { ecosystem: "PyPI", name },
            version,
          })),
        })) as {
          results?: { vulns?: { id?: unknown }[]; next_page_token?: unknown }[];
        };
        const { results } = answer ?? {};
        if (!Array.isArray(results) || results.length !== chunk.length) {
          throw new Error("OSV querybatch answered an unexpected shape");
        }
        results.forEach((result, i) => {
          if (!result || typeof result !== "object" || Array.isArray(result)) {
            throw new Error("OSV querybatch answered an unexpected shape");
          }
          if (result?.next_page_token) throw new Error("OSV result is paged");
          for (const vuln of result?.vulns ?? []) {
            if (typeof vuln?.id !== "string")
              throw new Error("OSV vuln has no id");
            found.push({
              id: vuln.id,
              package: (chunk[i] as { name: string }).name,
            });
          }
        });
      }
      const details = new Map<
        string,
        { severity: Severity; aliases: string[] }
      >();
      await mapLimit(
        [...new Set(found.map((v) => v.id))],
        CONCURRENCY,
        async (id) => {
          const doc = await getJson(`${OSV}vulns/${encodeURIComponent(id)}`);
          details.set(id, {
            severity: severityOf(doc),
            aliases: aliasesOf(doc),
          });
        },
      );
      return {
        licenses,
        vulnerabilities: found.map((v) => {
          const { severity, aliases } = details.get(v.id) as {
            severity: Severity;
            aliases: string[];
          };
          return aliases.length > 0
            ? { ...v, aliases, severity }
            : { ...v, severity };
        }),
      };
    },
  };
}
