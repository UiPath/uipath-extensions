import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { FetchJson } from "./dep-tree-gate.ts";
import { fetchJson, versionUrl } from "./dep-tree-gate.ts";
import type { Run } from "./exec.ts";
import { run as defaultRun } from "./exec.ts";
import type { LicenseScanClient } from "./library.ts";

const NODE_MODULES = "node_modules/";
const REGISTRY_CONCURRENCY = 8;
const SEVERITIES = ["low", "moderate", "high", "critical"] as const;
type Severity = (typeof SEVERITIES)[number];

interface Doc {
  license?: unknown;
  licenses?: unknown;
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index] as T);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

function severityOf(value: string | undefined): Severity {
  if (value === "info") return "low";
  return SEVERITIES.includes(value as Severity)
    ? (value as Severity)
    : "critical";
}

function auditVulnerabilities(
  stdout: string,
  stderr: string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`npm audit gave no JSON: ${stderr.trim()}`);
  }
  if (typeof parsed !== "object" || parsed === null || "error" in parsed) {
    throw new Error(`npm audit failed: ${stdout.slice(0, 200)}`);
  }
  const { vulnerabilities } = parsed as { vulnerabilities?: unknown };
  if (
    typeof vulnerabilities !== "object" ||
    vulnerabilities === null ||
    Array.isArray(vulnerabilities)
  ) {
    throw new Error("npm audit output has no vulnerabilities object");
  }
  return vulnerabilities as Record<string, unknown>;
}

function licenseOf(doc: Doc | undefined): string {
  const license = doc?.license;
  if (typeof license === "string") return license;
  if (typeof (license as { type?: unknown })?.type === "string") {
    return (license as { type: string }).type;
  }
  if (Array.isArray(doc?.licenses)) {
    const types = doc.licenses.map((l: { type?: unknown }) => l?.type);
    if (types.every((t) => typeof t === "string")) return types.join(" OR ");
  }
  return "UNKNOWN";
}

export interface LicenseScanOptions {
  exempt?: string[];
}

// An exempt name@version carries a license that is a file reference. It is not
// looked up, so the license gate does not judge it.
export function createLicenseScanner(
  run: Run = defaultRun,
  getJson: FetchJson = fetchJson,
  { exempt = [] }: LicenseScanOptions = {},
): LicenseScanClient {
  return {
    kind: "license-scan",
    async scan(rootDir) {
      const lock = JSON.parse(
        await readFile(join(rootDir, "package-lock.json"), "utf8"),
      ) as { packages?: Record<string, Record<string, unknown>> };
      const seen = new Map<string, { name: string; version: string }>();
      for (const [path, entry] of Object.entries(lock.packages ?? {})) {
        const at = path.lastIndexOf(NODE_MODULES);
        if (at < 0 || typeof entry.version !== "string") continue;
        const name = path.slice(at + NODE_MODULES.length);
        const key = `${name}@${entry.version}`;
        if (exempt.includes(key)) continue;
        seen.set(key, { name, version: entry.version });
      }
      const licenses = await mapLimit(
        [...seen.values()],
        REGISTRY_CONCURRENCY,
        async ({ name, version }) => ({
          name,
          version,
          license: licenseOf((await getJson(versionUrl(name, version))) as Doc),
        }),
      );
      const audit = await run(
        "npm",
        ["audit", "--json", "--package-lock-only"],
        {
          cwd: rootDir,
        },
      );
      const reported = auditVulnerabilities(audit.stdout, audit.stderr);
      const vulnerabilities = Object.entries(reported).map(([name, raw]) => {
        const entry = raw as { severity?: string; via?: unknown[] };
        const via = entry.via?.find((v) => typeof v === "object") as
          | { url?: string; source?: number }
          | undefined;
        return {
          id: via?.url ?? String(via?.source ?? name),
          package: name,
          severity: severityOf(entry.severity),
        };
      });
      return { licenses, vulnerabilities };
    },
  };
}
