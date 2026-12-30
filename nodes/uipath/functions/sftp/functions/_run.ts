import { FunctionError, type FunctionContext } from "@uipath/coded-functions-js-sdk";
import {
  type AssetCredential,
  type IAssetType,
  localEnv,
  readCredential,
} from "../maestro/connection.ts";
import { ACTIONS } from "./_schema.ts";
import {
  type ConnectOptions,
  type Entry,
  normalizeFingerprint,
  type Protocol,
  repairSwap,
  restoreFailed,
  statusOf,
  type Swap,
  type Transport,
  TransportError,
  connect,
} from "./_transport.ts";

export type Action = (typeof ACTIONS)[number];

export interface SftpInput {
  protocol?: Protocol;
  host: string;
  port?: number;
  credential?: IAssetType | null;
  privateKey?: IAssetType | null;
  hostKeySha256?: string;
  tlsCertSha256?: string;
  insecureSkipHostKeyCheck?: boolean;
  action: Action;
  path: string;
  newPath?: string;
  text?: string;
  overwrite?: boolean;
  filter?: string;
  timeoutSeconds?: number;
}

export interface SftpOutput {
  action: Action;
  path: string;
  newPath?: string;
  entries?: Entry[];
  size?: number;
  exists?: boolean;
  type?: Entry["type"];
}

export type CredentialKind = "login" | "key";

export interface Deps {
  readCredential(
    ctx: FunctionContext,
    ref: IAssetType,
    kind: CredentialKind,
  ): Promise<AssetCredential>;
  connect(options: ConnectOptions, signal?: AbortSignal): Promise<Transport>;
  deadlineMs?: number;
  cleanupMs?: number;
}

const LOCAL_VARS = {
  user: "MAESTRO_LOCAL_SFTP_USERNAME",
  pass: "MAESTRO_LOCAL_SFTP_PASSWORD",
  key: "MAESTRO_LOCAL_SFTP_PRIVATE_KEY",
} as const;

function requireLocal(name: string): string {
  const value = localEnv(name);
  if (!value) throw new Error(`local run: set ${name}`);
  return value;
}

function credentialOf(username: string | undefined, text: string): AssetCredential {
  return { ...(username === undefined ? {} : { username }), ["secret"]: text };
}

function readLocalCredential(kind: CredentialKind): AssetCredential {
  return kind === "key"
    ? credentialOf(undefined, requireLocal(LOCAL_VARS.key))
    : credentialOf(requireLocal(LOCAL_VARS.user), localEnv(LOCAL_VARS.pass) ?? "");
}

export const defaultDeps: Deps = {
  async readCredential(ctx, ref, kind) {
    return ctx.platform ? readCredential(ctx, ref) : readLocalCredential(kind);
  },
  connect,
};

const DEFAULT_TIMEOUT_SECONDS = 300;
const DEFAULT_PORT: Record<Protocol, number> = { sftp: 22, ftp: 21, ftps: 21 };
const HOST_PATTERN = /^(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\]|[0-9A-Fa-f]*:[0-9A-Fa-f]*:[0-9A-Fa-f:.]*)$/;

function fail(code: string, message: string, details?: unknown): FunctionError {
  return new FunctionError(message, {
    errorCode: `SFTP_${code}`,
    ...(details === undefined ? {} : { details }),
  });
}

const SHORT_SECRET_LENGTH = 4;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MESSAGE_LIMIT = 300;
const PLATFORM_MESSAGE_LIMIT = 700;

function redact(message: string, secrets: string[], limit = MESSAGE_LIMIT): string {
  let out = message;
  for (const secret of secrets) {
    if (!secret) continue;
    out =
      secret.length < SHORT_SECRET_LENGTH
        ? out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(secret)}(?![A-Za-z0-9])`, "g"), "***")
        : out.split(secret).join("***");
  }
  return out.slice(0, limit);
}

interface Failure {
  code: string;
  message: string;
  limit?: number;
}

const ASSET_CALL = /^could not read asset "([^"]*)" \((\d{3})\)(?:; (.+))?$/;

function platformFailure(message: string): Failure | undefined {
  const match = ASSET_CALL.exec(message);
  if (!match) return undefined;
  const [, name, status, hint] = match;
  const hinted = hint ? `; ${hint}` : "";
  if (status === "401" || status === "403") {
    return {
      code: "ASSET_DENIED",
      message: `could not read asset "${name}": the platform answered HTTP ${status}, so the robot token or its permission to use assets is the problem, not the server you connect to${hinted}.`,
      limit: PLATFORM_MESSAGE_LIMIT,
    };
  }
  if (status === "404") {
    return {
      code: "ASSET_NOT_FOUND",
      message: `asset "${name}" was not found (HTTP 404). Check the name and the folder path${hinted}.`,
      limit: PLATFORM_MESSAGE_LIMIT,
    };
  }
  return { code: "FAILED", message };
}

function classify(error: unknown): Failure {
  const e = error as { code?: unknown; level?: unknown; message?: unknown };
  const message = typeof e?.message === "string" ? e.message : "the transfer failed";
  if (error instanceof TransportError) {
    return error.code === "RESTORE_FAILED" ? { code: error.code, message, limit: Infinity } : { code: error.code, message };
  }
  const platform = platformFailure(message);
  if (platform) return platform;
  if (e?.level === "client-disconnect") {
    return /authentication/i.test(message)
      ? { code: "AUTH_FAILED", message: `the server refused the login: ${message}` }
      : { code: "FAILED", message };
  }
  if (e?.code === 2 || e?.code === 550) {
    return { code: "NOT_FOUND_OR_DENIED", message };
  }
  if (e?.code === 3) return { code: "PERMISSION_DENIED", message };
  if (e?.code === 4) {
    return { code: "REFUSED", message: `the server refused the operation (SFTP status 4): ${message}` };
  }
  if (/session (?:resumption|reuse)/i.test(message)) {
    return {
      code: "TLS_SESSION_REUSE",
      message:
        "the server refused TLS session reuse on the data connection. Check the FTPS session settings or use sftp.",
    };
  }
  if (e?.level === "client-authentication" || e?.code === 530) {
    return { code: "AUTH_FAILED", message: `the server refused the login: ${message}` };
  }
  if (e?.level === "client-timeout" || e?.code === "ETIMEDOUT" || /timed out|timeout/i.test(message)) {
    return { code: "TIMEOUT", message: "the server did not answer in time" };
  }
  if (e?.code === "ENOTFOUND" || e?.code === "ECONNREFUSED" || e?.code === "EHOSTUNREACH") {
    return { code: "CONNECT_FAILED", message: `could not reach the server (${String(e.code)})` };
  }
  return { code: "FAILED", message };
}

function requirePath(label: string, value: unknown): string {
  if (typeof value !== "string" || value === "" || value.includes("\0")) {
    throw fail("INPUT_INVALID", `${label} must be a non-empty path`);
  }
  return value;
}

function pinConflict(pin: "hostKeySha256" | "tlsCertSha256"): FunctionError {
  return fail(
    "HOST_KEY_CONFLICT",
    `Set ${pin} or insecureSkipHostKeyCheck, not both. The fingerprint would be ignored while the check is skipped.`,
  );
}

function checkPins(input: SftpInput, protocol: Protocol): void {
  if (input.hostKeySha256 && protocol !== "sftp") {
    throw fail("INPUT_INVALID", "hostKeySha256 works with sftp only.");
  }
  if (input.hostKeySha256 && input.insecureSkipHostKeyCheck) {
    throw pinConflict("hostKeySha256");
  }
  if (!input.tlsCertSha256) return;
  if (protocol !== "ftps") throw fail("INPUT_INVALID", "tlsCertSha256 works with ftps only.");
  if (input.insecureSkipHostKeyCheck) throw pinConflict("tlsCertSha256");
  if (!normalizeFingerprint(input.tlsCertSha256)) {
    throw fail("TLS_CERT_INVALID", "tlsCertSha256 is not a SHA-256 fingerprint in hex or base64.");
  }
}

function validate(input: SftpInput): { protocol: Protocol; port: number; timeoutMs: number } {
  const protocol = input.protocol ?? "sftp";
  if (protocol !== "sftp" && protocol !== "ftp" && protocol !== "ftps") {
    throw fail("INPUT_INVALID", `protocol must be sftp, ftp or ftps, not ${String(protocol)}`);
  }
  if (typeof input.host !== "string" || !HOST_PATTERN.test(input.host)) {
    throw fail("INPUT_INVALID", "host must be a host name or an IP address");
  }
  const port = input.port ?? DEFAULT_PORT[protocol];
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw fail("INPUT_INVALID", "port must be a whole number from 1 to 65535");
  }
  const seconds = input.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
    throw fail("INPUT_INVALID", "timeoutSeconds must be a whole number from 1 to 3600");
  }
  if (!input.credential) {
    throw fail("CREDENTIAL_MISSING", "Set credential to an Orchestrator Credential asset.");
  }
  if (!ACTIONS.includes(input.action)) {
    throw fail("INPUT_INVALID", `action must be one of ${ACTIONS.join(", ")}, not ${String(input.action)}`);
  }
  if (input.privateKey && protocol !== "sftp") throw fail("INPUT_INVALID", "privateKey works with sftp only.");
  requirePath("path", input.path);
  if (input.action === "rename") requirePath("newPath", input.newPath);
  if (input.action === "upload") {
    if (input.path.endsWith("/")) throw fail("INPUT_INVALID", "path must name a file when you upload text.");
    if (input.text === undefined) throw fail("INPUT_INVALID", "Set text for upload.");
    if (input.overwrite === false && protocol !== "sftp") {
      throw fail(
        "INPUT_INVALID",
        "overwrite false works with sftp only, because an FTP rename can replace a file that appeared after the check.",
      );
    }
  }
  checkPins(input, protocol);
  if (protocol === "sftp" && !input.insecureSkipHostKeyCheck && !input.hostKeySha256) {
    throw fail(
      "HOST_KEY_REQUIRED",
      "Set hostKeySha256 to the SHA-256 fingerprint of the server host key, or set insecureSkipHostKeyCheck to true.",
    );
  }
  return { protocol, port, timeoutMs: seconds * 1000 };
}

async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TransportError("TIMEOUT", `the action did not finish within ${ms / 1000} seconds`));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const CLEANUP_TIMEOUT_MS = 10_000;

async function removeAbandoned(
  deps: Deps,
  options: ConnectOptions,
  temp: string,
  swap: Swap | undefined,
  error: unknown,
): Promise<{ error: unknown; backup?: string }> {
  let cleaner: Transport | undefined;
  let repaired = false;
  await withDeadline(async (signal) => {
    const opened = await deps.connect(options, signal);
    if (signal.aborted) return void (await opened.close().catch(() => undefined));
    cleaner = opened;
    if (swap) {
      repaired = await repairSwap(opened, swap, temp).then(
        () => true,
        () => false,
      );
    }
    await opened.remove(temp);
  }, deps.cleanupMs ?? CLEANUP_TIMEOUT_MS).catch(() => undefined);
  await cleaner?.close().catch(() => undefined);
  if (!swap) return { error };
  if (!repaired && !swap.inPlace) return { error: restoreFailed(swap.backup, error) };
  return {
    error: error instanceof TransportError && error.code === "RESTORE_FAILED" ? error.cause : error,
    backup: repaired ? undefined : swap.backup,
  };
}

export async function run(
  input: SftpInput,
  ctx: FunctionContext,
  deps: Deps = defaultDeps,
): Promise<SftpOutput> {
  const { protocol, port, timeoutMs } = validate(input);
  const secrets: string[] = [];
  let transport: Transport | undefined;
  let options: ConnectOptions | undefined;
  try {
    const login = await deps.readCredential(ctx, input.credential as IAssetType, "login");
    secrets.push(login.secret);
    if (!login.username) {
      throw fail(
        "CREDENTIAL_INVALID",
        "The credential asset must be a Credential asset with a user name.",
      );
    }
    let privateKey: string | undefined;
    if (input.privateKey) {
      privateKey = (await deps.readCredential(ctx, input.privateKey, "key")).secret;
      secrets.push(privateKey);
    }
    options = {
      protocol,
      host: input.host.replace(/^\[|\]$/g, ""),
      port,
      username: login.username,
      password: login.secret,
      ...(privateKey ? { privateKey } : {}),
      ...(input.hostKeySha256 ? { hostKeySha256: input.hostKeySha256 } : {}),
      ...(input.tlsCertSha256
        ? { tlsCertSha256: normalizeFingerprint(input.tlsCertSha256) as string }
        : {}),
      insecureSkipHostKeyCheck: input.insecureSkipHostKeyCheck === true,
    };
    const connectOptions = options;
    return await withDeadline(async (signal) => {
      const opened = await deps.connect(connectOptions, signal);
      if (signal.aborted) {
        await opened.close();
        throw new TransportError("TIMEOUT", "the server answered after the deadline");
      }
      transport = opened;
      return perform(input, opened);
    }, deps.deadlineMs ?? timeoutMs).finally(() => transport?.close().catch(() => undefined));
  } catch (caught) {
    const { error, backup } =
      options && transport?.inFlightTemp
        ? await removeAbandoned(deps, options, transport.inFlightTemp, transport.openSwap, caught)
        : { error: caught };
    if (error instanceof FunctionError) throw error;
    const failure = classify(error);
    const message = redact(failure.message, secrets, failure.limit);
    const hint = backup ? `\nThe new file was uploaded. The old file may still be at ${redact(backup, secrets, Infinity)}` : "";
    throw fail(failure.code, message + hint);
  }
}

export function globMatch(pattern: string, name: string): boolean {
  const p = [...pattern.toLowerCase()];
  const n = [...name.toLowerCase()];
  let pi = 0;
  let ni = 0;
  let star = -1;
  let mark = 0;
  while (ni < n.length) {
    if (p[pi] === "*") {
      star = pi;
      mark = ni;
      pi += 1;
    } else if (p[pi] === "?" || p[pi] === n[ni]) {
      pi += 1;
      ni += 1;
    } else if (star >= 0) {
      pi = star + 1;
      mark += 1;
      ni = mark;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi += 1;
  return pi === p.length;
}

async function explainList(transport: Transport, path: string, error: unknown): Promise<never> {
  const status = statusOf(error);
  if (status === 2 || status === 4 || status === 550) {
    const found = await transport.stat(path).catch(() => undefined);
    if (found && found.type !== "directory") {
      throw fail("NOT_A_DIRECTORY", `${path} is a file, not a folder.`);
    }
  }
  throw error;
}

async function perform(
  input: SftpInput,
  transport: Transport,
): Promise<SftpOutput> {
  const { action, path } = input;
  switch (action) {
    case "list": {
      const all = await transport.list(path).catch((error: unknown) => explainList(transport, path, error));
      const pattern = input.filter;
      const entries = pattern ? all.filter((entry) => globMatch(pattern, entry.name)) : all;
      entries.sort((a, b) => a.name.localeCompare(b.name));
      return { action, path, entries };
    }
    case "upload": {
      const bytes = new TextEncoder().encode(input.text ?? "");
      await transport.upload(path, bytes, input.overwrite !== false);
      return { action, path, size: bytes.byteLength };
    }
    case "delete": {
      await transport.remove(path);
      return { action, path };
    }
    case "rename": {
      const newPath = requirePath("newPath", input.newPath);
      try {
        await transport.rename(path, newPath);
      } catch (error) {
        const status = statusOf(error);
        const exists = (target: string) => transport.stat(target).catch(() => undefined);
        if ((status === 4 || status === 550) && (await exists(path)) && (await exists(newPath))) {
          throw fail("TARGET_EXISTS", `${newPath} already exists.`);
        }
        throw error;
      }
      return { action, path, newPath };
    }
    case "mkdir": {
      await transport.mkdir(path);
      return { action, path };
    }
    case "exists": {
      const found = await transport.stat(path);
      return found ? { action, path, exists: true, type: found.type } : { action, path, exists: false };
    }
  }
}
