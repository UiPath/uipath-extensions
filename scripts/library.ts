import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Kind } from "./kind.ts";

export interface Finding {
  gate: string;
  severity: "error" | "review";
  file?: string;
  line?: number;
  message: string;
}

export interface GateResult {
  id: string;
  status: "pass" | "fail" | "review" | "skipped";
  findings: Finding[];
  data?: Record<string, string>;
}

export interface GateReport {
  gateLibraryVersion: string;
  surfaceHash?: string;
  results: GateResult[];
}

export interface GithubClient {
  readonly kind: "github";
  repository(repo: string): Promise<{
    id: number;
    ownerId: number;
    ownerLogin: string;
    immutableReleases: boolean;
  }>;
  writeRole(repo: string, login: string): Promise<boolean>;
  release(
    repo: string,
    tag: string,
  ): Promise<{
    tag: string;
    immutable: boolean;
    assets: { name: string; sha256: string }[];
  }>;
}

export interface NpmRegistryClient {
  readonly kind: "npm-registry";
  integrity(name: string, version: string): Promise<string | undefined>;
  publishedAt(name: string, version: string): Promise<string | undefined>;
  installScripts(name: string, version: string): Promise<boolean | undefined>;
  auditSignatures(
    rootDir: string,
  ): Promise<{ ok: boolean; problems: string[] }>;
  tarballDiff(name: string, from: string, to: string): Promise<string>;
}

export interface PypiFile {
  sha256: string;
  uploadedAt: string;
  yanked: boolean;
}

export interface PypiClient {
  readonly kind: "pypi";
  release(
    name: string,
    version: string,
  ): Promise<{ files: PypiFile[] } | undefined>;
}

export interface IndexReader {
  readonly kind: "index";
  registration(id: string): Promise<
    | {
        repoId?: number | undefined;
        ownerId?: number | undefined;
      }
    | undefined
  >;
  existingNames(): Promise<string[]>;
}

export interface LicenseScanClient {
  readonly kind: "license-scan";
  scan(rootDir: string): Promise<{
    licenses: { name: string; version: string; license: string }[];
    vulnerabilities: {
      id: string;
      aliases?: string[];
      package: string;
      severity: "low" | "moderate" | "high" | "critical";
    }[];
  }>;
}

export interface Policy {
  allowedDependencies: string[];
  trustedUipathScopePublishers: string[];
  allowedNodeImports: string[];
  genericHosts: string[];
  multiTenantHosts: string[];
  signerWorkflow: string;
  signerDigests: string[];
  reservedNames: string[];
  osiLicenses: string[];
  installScriptExempt: string[];
  pythonAllowedDependencies: string[];
  pythonAllowedStdlib: string[];
  pythonBannedApis: string[];
  pythonImportAliases: Record<string, string>;
  acceptedAdvisories?: {
    id: string;
    package: string;
    expires: string;
    reason: string;
  }[];
}

export type NodeTemplate = Record<string, unknown>;

export interface PublisherInput {
  id: string;
  kind: Kind;
  sharedConnector?: "present" | "absent" | "wrong-kind" | "unknown";
  sharedKind?: Kind;
  index?: string;
}

export interface NameInput {
  id: string;
  package: string;
  tier: "uipath" | "community";
  layout: "folder";
}

export interface NameContext {
  existingIds: string[];
  reserved: string[];
  allowedLookalikes?: string[][];
}

export interface GateLimit {
  value: number;
  unit: string;
  what: string;
}

export type Loaded<T> = { value: T } | { error: string };

export interface Library {
  createFixtureRunner(
    manifest: Record<string, unknown>,
  ): (path: string) => Promise<GateResult>;
  runGates(
    ctx: Record<string, unknown>,
    gates?: { id: string }[],
  ): Promise<GateReport>;
  GATES: { id: string }[];
  PYTHON_AGENT_GATES?: { id: string }[];
  PYTHON_FUNCTION_GATES?: { id: string }[];
  parseTomlText?(text: string): unknown;
  DEFAULT_POLICY: Policy;
  GATE_LIMITS?: Record<string, GateLimit>;
  publisherProblems(input: PublisherInput): string[];
  nameProblems(node: NameInput, context: NameContext): string[];
  manifestProblem(raw: unknown): string | undefined;
  readPackageJson(rootDir: string): Promise<Loaded<Record<string, unknown>>>;
  surfaceHashOf(manifest: unknown, packageJson: unknown): string;
  templateProblems(template: unknown): string[];
  loadTemplate(projectDir: string): Promise<NodeTemplate>;
  manifestFromPackage(
    template: NodeTemplate,
    nupkgPath: string,
    packageVersion: string,
  ): Promise<Record<string, unknown>>;
  buildManifest(
    template: NodeTemplate,
    entryPoint: Record<string, unknown>,
    packageVersion: string,
  ): Record<string, unknown>;
  runConnectorGates?(
    ctx: {
      rootDir: string;
      mode: "source";
      archive: Uint8Array;
      expectedVersion: string;
      nodeId: string;
      previousVersions?: string[];
    },
    libraryVersion: string,
  ): Promise<GateReport>;
  readLibraryVersion?(): string;
  CONNECTOR_GATE_IDS?: readonly string[];
  loadConnectorTemplate?(projectDir: string): Promise<unknown>;
  readConnectorFiles?(
    dir: string,
  ): Promise<{ files: { path: string; content: Uint8Array }[] }>;
  connectorFacts?(files: { path: string; content: Uint8Array }[]): unknown;
  buildConnectorManifest?(
    template: unknown,
    facts: unknown,
  ): Record<string, unknown>;
}

export async function loadLibrary(dir: string): Promise<Library> {
  const load = (file: string): Promise<Record<string, unknown>> =>
    import(pathToFileURL(join(dir, "packages/gates/dist", file)).href);
  const [index, manifest, surface, template] = await Promise.all([
    load("index.js"),
    load("manifest.js"),
    load("surface.js"),
    load("template.js"),
  ]);
  return {
    ...index,
    ...manifest,
    ...surface,
    ...template,
  } as unknown as Library;
}
