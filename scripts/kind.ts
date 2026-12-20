import { readNupkgJson } from "./display.ts";
import type { Run } from "./exec.ts";

export const OPERATE_FILE = "operate.json";
export const KINDS = ["function", "agent"] as const;
export const NODE_KINDS = [...KINDS, "connector"] as const;
export const CONNECTOR_ELEMENT = "app/element/element.json";
export const CONNECTOR_METADATA = "app/element/element-metadata.json";
export type PackedKind = (typeof KINDS)[number];
export type Kind = (typeof NODE_KINDS)[number];

export const isKind = (value: unknown): value is PackedKind =>
  typeof value === "string" && (KINDS as readonly string[]).includes(value);

export const isNodeKind = (value: unknown): value is Kind =>
  typeof value === "string" &&
  (NODE_KINDS as readonly string[]).includes(value);

export function kindFromOperate(operate: Record<string, unknown>): PackedKind {
  const { contentType } = operate;
  if (!isKind(contentType)) {
    throw new Error(
      `${OPERATE_FILE} contentType ${JSON.stringify(contentType)} is not one of ${KINDS.join(", ")}`,
    );
  }
  return contentType;
}

// The build repo still passes run; it can go once that caller changes.
export async function readNupkgKind(
  _run: Run,
  nupkgPath: string,
): Promise<PackedKind | undefined> {
  const operate = await readNupkgJson(nupkgPath, OPERATE_FILE, true);
  return operate === undefined ? undefined : kindFromOperate(operate);
}

export function kindFromFolder(paths: string[]): Kind {
  const node = paths.includes("package.json");
  const python = paths.includes("pyproject.toml");
  if (paths.includes(CONNECTOR_ELEMENT)) {
    if (node || python) {
      throw new Error(
        `the node folder holds ${CONNECTOR_ELEMENT} (connector) and a function or agent project, and a node is one kind`,
      );
    }
    return "connector";
  }
  if (node === python) {
    throw new Error(
      `the node folder must hold package.json (function), pyproject.toml (agent) or ${CONNECTOR_ELEMENT} (connector), and only one`,
    );
  }
  return node ? "function" : "agent";
}

export type Language = "node" | "python";
export interface NodeKind {
  kind: Kind;
  language?: Language;
}
export interface PackedRuntime {
  kind: PackedKind;
  targetRuntime?: string;
}

export function resolveNodeKind(
  paths: string[],
  declared: Kind | undefined,
): NodeKind {
  if (declared === undefined) {
    const kind = kindFromFolder(paths);
    if (kind === "connector") return { kind };
    return {
      kind,
      language: paths.includes("package.json") ? "node" : "python",
    };
  }
  const node = paths.includes("package.json");
  const python = paths.includes("pyproject.toml");
  const connector = paths.includes(CONNECTOR_ELEMENT);
  if (declared === "connector") {
    if (!connector || node || python) {
      throw new Error(
        `a connector node must hold ${CONNECTOR_ELEMENT} and no package.json or pyproject.toml`,
      );
    }
    return { kind: declared };
  }
  if (connector || node === python) {
    throw new Error(
      `a ${declared} node must hold package.json or pyproject.toml, and only one, and no ${CONNECTOR_ELEMENT}`,
    );
  }
  if (declared === "agent" && node) {
    throw new Error("an agent node must hold pyproject.toml, not package.json");
  }
  return { kind: declared, language: node ? "node" : "python" };
}

export async function readNupkgRuntime(
  nupkgPath: string,
): Promise<PackedRuntime | undefined> {
  const operate = await readNupkgJson(nupkgPath, OPERATE_FILE, true);
  if (operate === undefined) return undefined;
  const { targetRuntime } = operate;
  return {
    kind: kindFromOperate(operate),
    ...(typeof targetRuntime === "string" && { targetRuntime }),
  };
}

export function runtimeProblem(
  node: NodeKind,
  packed: PackedRuntime | undefined,
): string | undefined {
  if (node.kind === "agent") {
    return packed?.kind === "agent"
      ? undefined
      : `the node is an agent but the package is ${packed?.kind ?? "not packed with an operate.json"}`;
  }
  if (node.kind !== "function") return undefined;
  if (node.language === "python") {
    if (packed?.kind !== "function") {
      return `the node is a python function but the package is ${packed?.kind ?? "not packed with an operate.json"}`;
    }
    return packed.targetRuntime === "python"
      ? undefined
      : `a python function must pack with targetRuntime python, got ${JSON.stringify(packed.targetRuntime)}`;
  }
  if (packed === undefined) return undefined;
  if (packed.kind !== "function") {
    return `the node is a function but the package is ${packed.kind}`;
  }
  return packed.targetRuntime === "javascript"
    ? undefined
    : `a node function must pack with targetRuntime javascript, got ${JSON.stringify(packed.targetRuntime)}`;
}
