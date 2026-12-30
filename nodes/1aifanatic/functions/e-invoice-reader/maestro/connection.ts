import type { FunctionContext } from "@uipath/coded-functions-js-sdk";

const TIMEOUT_MS = 20_000;
const PLATFORM_HOST = /^(?:[a-z0-9-]+\.)*uipath\.com$/;
const PATH_SEGMENT = /^[A-Za-z0-9_-]+$/;
const LOCAL_ENV = /^MAESTRO_LOCAL_[A-Z0-9_]+$/;

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type ICredentialType = string;

export interface IAssetType {
  name: string;
  folderPath?: string;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface LocalVendor {
  baseUrl: string;
  header: string;
  prefix?: string;
  env: string;
}

export interface Connection {
  request<T>(
    method: Method,
    path: string,
    options?: RequestOptions,
  ): Promise<T>;
  get<T>(path: string, options?: RequestOptions): Promise<T>;
  post<T>(path: string, options?: RequestOptions): Promise<T>;
  put<T>(path: string, options?: RequestOptions): Promise<T>;
  patch<T>(path: string, options?: RequestOptions): Promise<T>;
  delete<T>(path: string, options?: RequestOptions): Promise<T>;
}

type Send = (
  method: Method,
  path: string,
  options: RequestOptions,
) => Promise<unknown>;

export class VendorError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(`${vendorMessage(body) ?? "vendor error"} (${status})`);
    this.name = "VendorError";
    this.status = status;
    this.body = body;
  }
}

function vendorMessage(body: unknown): string | undefined {
  if (typeof body === "string") return body.trim().slice(0, 300) || undefined;
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  for (const value of [record.message, record.error, record.detail]) {
    if (typeof value === "string" && value.trim()) {
      return value.trim().slice(0, 300);
    }
    const nested = vendorMessage(typeof value === "object" ? value : undefined);
    if (nested) return nested;
  }
  return undefined;
}

export function localEnv(name: string): string | undefined {
  if (!LOCAL_ENV.test(name)) {
    throw new Error(`localEnv reads only MAESTRO_LOCAL_* variables: ${name}`);
  }
  return process.env[name];
}

function cleanQuery(
  query: RequestOptions["query"],
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) out[key] = String(value);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const MAX_BODY_BYTES = 8 * 1024 * 1024;

async function readBody(res: Response): Promise<unknown> {
  const tooBig = `the response is larger than ${MAX_BODY_BYTES} bytes`;
  if (Number(res.headers.get("content-length")) > MAX_BODY_BYTES) {
    throw new Error(tooBig);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error(tooBig);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function viaIntegrationService(
  baseUrl: unknown,
  orgId: unknown,
  tenantId: unknown,
  token: unknown,
  connectionId: string,
): Send {
  const root = platformRoot(baseUrl, orgId, tenantId);
  if (typeof token !== "string" || token === "") {
    throw new Error("this job has no robot token");
  }
  const endpoint = `${root}/elements_/v3/element/instances/${encodeURIComponent(connectionId)}/http-request`;
  return async (method, path, options) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        authentication: "connector",
        method,
        path,
        url: path,
        query: cleanQuery(options.query),
        headers: options.headers,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const envelope = (await readBody(res)) as
      | {
          code?: number;
          body?: unknown;
          rawStringBody?: string;
          message?: string;
        }
      | undefined;
    if (typeof envelope?.code !== "number") {
      const detail = vendorMessage(envelope);
      throw new Error(
        `Integration Service rejected the call (${res.status})${detail ? `: ${detail}` : ""}`,
      );
    }
    let body = envelope.body;
    if (body === undefined && envelope.rawStringBody) {
      try {
        body = JSON.parse(envelope.rawStringBody);
      } catch {
        body = envelope.rawStringBody;
      }
    }
    if (envelope.code >= 400) throw new VendorError(envelope.code, body);
    return body;
  };
}

function platformRoot(
  baseUrl: unknown,
  orgId: unknown,
  tenantId: unknown,
): string {
  const origin = new URL(String(baseUrl));
  if (origin.protocol !== "https:" || !PLATFORM_HOST.test(origin.hostname)) {
    throw new Error("the platform URL is not a UiPath cloud host");
  }
  if (
    typeof orgId !== "string" ||
    typeof tenantId !== "string" ||
    !PATH_SEGMENT.test(orgId) ||
    !PATH_SEGMENT.test(tenantId)
  ) {
    throw new Error("the organization or tenant id is not a plain id");
  }
  return `${origin.origin}/${orgId}/${tenantId}`;
}

function requireAssetName(ref: IAssetType): void {
  if (typeof ref?.name !== "string" || ref.name === "") {
    throw new Error("an asset name is required");
  }
  if (ref.name === "." || ref.name === "..") {
    throw new Error(`"${ref.name}" is not an asset name`);
  }
}

async function fetchAsset(
  ctx: FunctionContext,
  token: string,
  ref: IAssetType,
): Promise<Record<string, unknown>> {
  const platform = ctx.platform;
  if (!platform) {
    throw new Error("an asset read needs a deployed job; this run has none");
  }
  const root = platformRoot(
    platform.baseUrl,
    platform.orgId,
    platform.tenantId,
  );
  const folder: Record<string, string> = ref.folderPath
    ? { "X-UIPATH-FolderPath": ref.folderPath }
    : platform.folderKey
      ? { "X-UIPATH-FolderKey": platform.folderKey }
      : {};
  const res = await fetch(
    `${root}/orchestrator_/api/Assets/name/${encodeURIComponent(ref.name)}/value`,
    {
      headers: { Authorization: `Bearer ${token}`, ...folder },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    const refused =
      res.status === 403
        ? '; check that "Expose value to API" is on for the asset and that the user of the job can view assets in the folder'
        : "";
    const slash =
      res.status === 404 && ref.name.includes("/")
        ? '; a name that holds "/" is not found on this route even when the asset exists, so rename the asset'
        : "";
    throw new Error(
      `could not read asset "${ref.name}" (${res.status})${refused}${slash}`,
    );
  }
  const body = await readBody(res);
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

function secretOf(asset: Record<string, unknown>, ref: IAssetType): string {
  const credential =
    asset.ValueType === "Credential" || asset.ValueType === "WindowsCredential";
  const value = [
    asset.CredentialPassword,
    asset.SecretValue,
    asset.StringValue,
    credential ? undefined : asset.Value,
  ].find((v) => typeof v === "string" && v !== "");
  if (typeof value !== "string") {
    throw new Error(`asset "${ref.name}" has no value`);
  }
  return value;
}

async function readAsset(
  ctx: FunctionContext,
  token: string,
  ref: IAssetType,
): Promise<string> {
  return secretOf(await fetchAsset(ctx, token, ref), ref);
}

export interface AssetCredential {
  username?: string;
  secret: string;
}

export async function readCredential(
  ctx: FunctionContext,
  ref: IAssetType,
): Promise<AssetCredential> {
  requireAssetName(ref);
  const token = ctx.robot?.accessToken;
  if (!ctx.platform || typeof token !== "string" || token === "") {
    throw new Error(
      "reading a credential needs a deployed job with a robot token",
    );
  }
  const asset = await fetchAsset(ctx, token, ref);
  const username = asset.CredentialUsername;
  return {
    ...(typeof username === "string" && username !== "" && { username }),
    secret: secretOf(asset, ref),
  };
}

export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const BLOB_TIMEOUT_MS = 60_000;
const AZURE_BLOB_HOST = /^[a-z0-9]+\.blob\.core\.windows\.net$/;
const ATTACHMENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AttachmentRef {
  ID: string;
}

export interface AttachmentFile {
  name: string;
  bytes: Uint8Array;
}

function blobAddress(
  access: Record<string, unknown> | undefined,
  missing: string,
): { url: URL; needsToken: boolean } {
  let url: URL;
  try {
    url = new URL(String(access?.Uri));
  } catch {
    throw new Error(missing);
  }
  const onPlatform = PLATFORM_HOST.test(url.hostname);
  if (
    url.protocol !== "https:" ||
    !(onPlatform || AZURE_BLOB_HOST.test(url.hostname))
  ) {
    throw new Error(
      "the attachment URL is not a UiPath cloud or Azure Blob host",
    );
  }
  const needsToken = access?.RequiresAuth === true;
  if (needsToken && !onPlatform) {
    throw new Error(
      "the attachment URL asks for a token and is not a UiPath cloud host",
    );
  }
  return { url, needsToken };
}

export async function readAttachment(
  ctx: FunctionContext,
  ref: AttachmentRef,
): Promise<AttachmentFile> {
  if (typeof ref?.ID !== "string" || !ATTACHMENT_ID.test(ref.ID)) {
    throw new Error("an attachment ID is required");
  }
  const platform = ctx.platform;
  const token = ctx.robot?.accessToken;
  if (!platform || typeof token !== "string" || token === "") {
    throw new Error(
      "reading an attachment needs a deployed job with a robot token",
    );
  }
  const root = platformRoot(
    platform.baseUrl,
    platform.orgId,
    platform.tenantId,
  );
  const meta = await fetch(
    `${root}/orchestrator_/odata/Attachments(${ref.ID})`,
    {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!meta.ok) {
    throw new Error(`could not read attachment "${ref.ID}" (${meta.status})`);
  }
  const record = await readBody(meta);
  const body =
    typeof record === "object" && record !== null
      ? (record as Record<string, unknown>)
      : {};
  const access = body.BlobFileAccess as Record<string, unknown> | undefined;
  const { url, needsToken } = blobAddress(
    access,
    `attachment "${ref.ID}" has no download address`,
  );
  const res = await fetch(url, {
    headers: needsToken ? { Authorization: `Bearer ${token}` } : {},
    redirect: "error",
    signal: AbortSignal.timeout(BLOB_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(
      `could not download attachment "${ref.ID}" (${res.status})`,
    );
  }
  const tooBig = `attachment "${ref.ID}" is larger than ${MAX_ATTACHMENT_BYTES} bytes`;
  if (Number(res.headers.get("content-length")) > MAX_ATTACHMENT_BYTES) {
    throw new Error(tooBig);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_ATTACHMENT_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error(tooBig);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    name:
      typeof body.Name === "string" && body.Name !== "" ? body.Name : ref.ID,
    bytes,
  };
}

export interface NewAttachment {
  ID: string;
  FullName: string;
}

export class AttachmentUploadError extends Error {
  readonly attachmentId: string;

  constructor(message: string, attachmentId: string, cause: unknown) {
    super(message, { cause });
    this.name = "AttachmentUploadError";
    this.attachmentId = attachmentId;
  }
}

export async function createAttachment(
  ctx: FunctionContext,
  name: string,
  bytes: Uint8Array,
): Promise<NewAttachment> {
  if (typeof name !== "string" || name.trim() === "" || /\p{Cc}/u.test(name)) {
    throw new Error("an attachment name is required");
  }
  if (!(bytes instanceof Uint8Array)) {
    throw new Error(`the content of attachment "${name}" must be a Uint8Array`);
  }
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error(
      `attachment "${name}" is larger than ${MAX_ATTACHMENT_BYTES} bytes`,
    );
  }
  const platform = ctx.platform;
  const token = ctx.robot?.accessToken;
  if (!platform || typeof token !== "string" || token === "") {
    throw new Error(
      "creating an attachment needs a deployed job with a robot token",
    );
  }
  const root = platformRoot(
    platform.baseUrl,
    platform.orgId,
    platform.tenantId,
  );
  const created = await fetch(`${root}/orchestrator_/odata/Attachments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ Name: name }),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!created.ok) {
    throw new Error(
      `could not create attachment "${name}" (${created.status})`,
    );
  }
  const record = await readBody(created);
  const body =
    typeof record === "object" && record !== null
      ? (record as Record<string, unknown>)
      : {};
  const id = body.Id;
  if (typeof id !== "string" || !ATTACHMENT_ID.test(id)) {
    throw new Error(`the server returned no attachment ID for "${name}"`);
  }
  try {
    const access = body.BlobFileAccess as Record<string, unknown> | undefined;
    const { url, needsToken } = blobAddress(
      access,
      `attachment "${name}" has no upload address`,
    );
    const headers: Record<string, string> = {};
    const required = access?.Headers as Record<string, unknown> | undefined;
    const keys = required?.Keys ?? required?.keys;
    const values = required?.Values ?? required?.values;
    if (Array.isArray(keys) && Array.isArray(values)) {
      keys.forEach((key, index) => {
        const value = values[index];
        if (typeof key === "string" && typeof value === "string") {
          headers[key] = value;
        }
      });
    }
    if (needsToken) headers.Authorization = `Bearer ${token}`;
    const put = await fetch(url, {
      method: "PUT",
      headers,
      body: bytes as BodyInit,
      redirect: "error",
      signal: AbortSignal.timeout(BLOB_TIMEOUT_MS),
    }).catch((cause: unknown) => {
      throw new Error(`could not upload attachment "${name}"`, { cause });
    });
    if (!put.ok) {
      throw new Error(`could not upload attachment "${name}" (${put.status})`);
    }
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new AttachmentUploadError(
      `${reason}; attachment record ${id} was created and is left in place`,
      id,
      cause,
    );
  }
  return { ID: id, FullName: name };
}

function viaAsset(
  ctx: FunctionContext,
  token: string,
  ref: IAssetType,
  local: LocalVendor | undefined,
): Send {
  if (!local) {
    throw new Error("an asset credential needs the vendor settings");
  }
  let send: Promise<Send> | undefined;
  return async (method, path, options) => {
    send ??= readAsset(ctx, token, ref).then(
      (key) => withKey(key, local),
      (error: unknown) => {
        send = undefined;
        throw error;
      },
    );
    return (await send)(method, path, options);
  };
}

function direct(local: LocalVendor | undefined): Send {
  if (!local) {
    throw new Error(
      "not running as a deployed job, and no local vendor settings were given",
    );
  }
  const key = localEnv(local.env);
  if (!key) throw new Error(`local run: set ${local.env}`);
  return withKey(key, local);
}

function withKey(key: string, local: LocalVendor): Send {
  const base = new URL(local.baseUrl);
  if (base.protocol !== "https:") {
    throw new Error("the local vendor URL must use https");
  }
  const root = base.href.replace(/\/$/, "");
  return async (method, path, options) => {
    const url = new URL(root + path);
    for (const [name, value] of Object.entries(
      cleanQuery(options.query) ?? {},
    )) {
      url.searchParams.set(name, value);
    }
    const res = await fetch(url, {
      method,
      headers: {
        ...options.headers,
        ...(options.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
        [local.header]: `${local.prefix ?? ""}${key}`,
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await readBody(res);
    if (!res.ok) throw new VendorError(res.status, body);
    return body;
  };
}

export function connection(
  ctx: FunctionContext,
  credential: ICredentialType | IAssetType,
  local?: LocalVendor,
): Connection {
  const asset =
    typeof credential === "object" && credential !== null
      ? credential
      : undefined;
  if (asset) {
    requireAssetName(asset);
  } else if (typeof credential !== "string" || credential === "") {
    throw new Error("a connection is required");
  }
  const platform = ctx.platform;
  const token = ctx.robot?.accessToken;
  const send =
    platform && token
      ? asset
        ? viaAsset(ctx, token, asset, local)
        : viaIntegrationService(
            platform.baseUrl,
            platform.orgId,
            platform.tenantId,
            token,
            credential as string,
          )
      : direct(local);
  const request = async <T>(
    method: Method,
    path: string,
    options: RequestOptions = {},
  ): Promise<T> => {
    if (!path.startsWith("/") || path.startsWith("//")) {
      throw new Error(`the path must be relative to the connection: ${path}`);
    }
    return (await send(method, path, options)) as T;
  };
  return {
    request,
    get: (path, options) => request("GET", path, options),
    post: (path, options) => request("POST", path, options),
    put: (path, options) => request("PUT", path, options),
    patch: (path, options) => request("PATCH", path, options),
    delete: (path, options) => request("DELETE", path, options),
  };
}
