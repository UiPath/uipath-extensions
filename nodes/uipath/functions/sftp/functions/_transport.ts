import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { Client as FtpClient, FileType, FTPContext, FTPError } from "basic-ftp";
import { Client as SshClient, type SFTPWrapper, type Stats } from "ssh2";

export type Protocol = "sftp" | "ftp" | "ftps";
export type EntryType = "file" | "directory" | "symlink" | "other";

export interface Entry {
  name: string;
  path: string;
  type: EntryType;
  size: number;
  modifiedAt: string;
}

export interface Transport {
  list(path: string): Promise<Entry[]>;
  stat(path: string): Promise<Entry | undefined>;
  upload(path: string, bytes: Uint8Array, overwrite: boolean): Promise<void>;
  mkdir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  close(): Promise<void>;
  inFlightTemp?: string;
  openSwap?: Swap;
}

export interface Swap {
  path: string;
  backup: string;
  inPlace?: boolean;
}

export interface ConnectOptions {
  protocol: Protocol;
  host: string;
  port: number;
  username: string;
  password: string;
  privateKey?: string;
  hostKeySha256?: string;
  tlsCertSha256?: string;
  insecureSkipHostKeyCheck: boolean;
}

export class TransportError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TransportError";
    this.code = code;
  }
}

const CONNECT_TIMEOUT_MS = 20_000;

export function joinPath(dir: string, name: string): string {
  return dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;
}

export function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

export function normalizeFingerprint(value: string): string | undefined {
  const text = value.trim().replace(/^SHA256:/i, "");
  if (/^[0-9a-f]{2}(?::[0-9a-f]{2}){31}$/i.test(text)) return text.replace(/:/g, "").toLowerCase();
  if (/^[0-9a-f]{64}$/i.test(text)) return text.toLowerCase();
  if (/^[A-Za-z0-9+/]{43}=?$/.test(text)) {
    return Buffer.from(text, "base64").toString("hex");
  }
  return undefined;
}

function targetExists(path: string): TransportError {
  return new TransportError("TARGET_EXISTS", `${path} already exists`);
}

export function restoreFailed(backup: string, cause: unknown): TransportError {
  return new TransportError(
    "RESTORE_FAILED",
    `the upload failed. The old file may be at ${backup}`,
    { cause },
  );
}

function permissionsUnknown(path: string, cause?: Error): TransportError {
  const reason = cause ? ` (${cause.message})` : "";
  return new TransportError(
    "PERMISSIONS_UNKNOWN",
    `the server did not report the permissions of ${path}${reason}, so nothing was uploaded. A replaced file could become readable by more users.`,
    { cause },
  );
}

function notADirectory(path: string): TransportError {
  return new TransportError("NOT_A_DIRECTORY", `${path} exists and is not a folder`);
}

function splitPath(path: string): { dir: string; name: string } {
  const trimmed = path.replace(/\/+$/, "");
  const cut = trimmed.lastIndexOf("/");
  return { dir: cut < 0 ? "" : cut === 0 ? "/" : trimmed.slice(0, cut), name: trimmed.slice(cut + 1) };
}

function siblingPathOf(path: string, suffix: "part" | "bak"): string {
  const { dir, name } = splitPath(path);
  const sibling = `.${name}.${randomBytes(6).toString("hex")}.${suffix}`;
  return dir === "" ? sibling : joinPath(dir, sibling);
}

function markDisconnect<T extends Error>(error: T): T {
  const e = error as { code?: unknown; level?: unknown };
  if (typeof e.code === "number" && e.level === undefined) e.level = "client-disconnect";
  return error;
}

export function statusOf(error: unknown): unknown {
  return (error as { code?: unknown } | undefined)?.code;
}

const FTP_DENIED = /denied|permission|not permitted|not allowed|forbidden|unauthori[sz]ed/i;

function isFtpMissing(error: unknown): boolean {
  if (statusOf(error) !== 550) return false;
  return !FTP_DENIED.test((error as { message?: string }).message ?? "");
}

async function fileTarget(transport: Transport, path: string): Promise<Entry | undefined> {
  const existing = await transport.stat(path);
  if (existing && existing.type !== "file") throw new TransportError("NOT_A_FILE", `${path} is not a regular file`);
  return existing;
}

async function renameOver(transport: Transport, temp: string, path: string, overwrite: boolean): Promise<void> {
  try {
    await transport.rename(temp, path);
    return;
  } catch (error) {
    if (!(await fileTarget(transport, path))) throw error;
    if (!overwrite) throw targetExists(path);
  }
  const backup = siblingPathOf(path, "bak");
  const swap: Swap = { path, backup };
  transport.openSwap = swap;
  await transport.rename(path, backup).catch((error: unknown) => {
    if (typeof statusOf(error) === "number") transport.openSwap = undefined;
    throw error;
  });
  try {
    await transport.rename(temp, path);
    swap.inPlace = true;
  } catch (error) {
    await transport.rename(backup, path).catch(() => {
      throw restoreFailed(backup, error);
    });
    transport.openSwap = undefined;
    throw error;
  }
  await transport.remove(backup).then(
    () => {
      transport.openSwap = undefined;
    },
    () => undefined,
  );
}

export async function repairSwap(transport: Transport, swap: Swap, temp: string): Promise<void> {
  const { path, backup, inPlace } = swap;
  if (inPlace) return transport.remove(backup);
  // While the temporary file is there, the new file is not in place and the backup is the only old copy.
  const waiting = await transport.stat(temp);
  const target = await transport.stat(path);
  if (waiting && !target) return transport.rename(backup, path);
  const kept = await transport.stat(backup);
  if (waiting && !kept) return;
  // Some servers do not list names that start with a dot, so a missing name alone proves nothing.
  if (waiting || !target || !kept) throw new Error("the state of the swap is not clear");
  // The rename succeeded even if its reply was lost. A cleanup failure must not suggest a restore.
  swap.inPlace = true;
  await transport.remove(backup);
}

async function uploadViaTemp(
  transport: Transport,
  path: string,
  overwrite: boolean,
  write: (temp: string) => Promise<void>,
  renameInPlace?: (temp: string) => Promise<boolean>,
): Promise<void> {
  if (!overwrite && (await transport.stat(path))) throw targetExists(path);
  const temp = siblingPathOf(path, "part");
  try {
    await write(temp);
    transport.inFlightTemp = temp;
    const replaced =
      overwrite && renameInPlace
        ? await renameInPlace(temp).catch(async (error) => {
            await fileTarget(transport, path);
            throw error;
          })
        : false;
    if (!replaced) await renameOver(transport, temp, path, overwrite);
    if (!transport.openSwap) transport.inFlightTemp = undefined;
  } catch (error) {
    // The repair of an open swap needs the temporary file as its proof, so it is removed after the repair.
    if (transport.inFlightTemp !== temp || transport.openSwap) throw error;
    await transport.remove(temp).then(
      () => {
        transport.inFlightTemp = undefined;
      },
      () => undefined,
    );
    throw error;
  }
}

function entryOf(path: string, name: string, attrs: Stats): Entry {
  return {
    name,
    path,
    type: attrs.isDirectory()
      ? "directory"
      : attrs.isFile()
        ? "file"
        : attrs.isSymbolicLink()
          ? "symlink"
          : "other",
    size: attrs.size ?? 0,
    modifiedAt: attrs.mtime !== undefined ? new Date(attrs.mtime * 1000).toISOString() : "",
  };
}

export class SftpTransport implements Transport {
  inFlightTemp?: string;
  openSwap?: Swap;
  private readonly client: SshClient;
  private readonly sftp: SFTPWrapper;
  private readonly lost: Promise<never>;

  constructor(client: SshClient, sftp: SFTPWrapper) {
    this.client = client;
    this.sftp = sftp;
    this.lost = new Promise((_, reject) => {
      client.once("close", () => reject(new Error("No response from server")));
    });
    this.lost.catch(() => undefined);
  }

  // ssh2 never answers a request that is sent after the connection closed.
  private request<T>(send: (resolve: (value: T) => void, reject: (error: unknown) => void) => void): Promise<T> {
    return Promise.race([this.lost, new Promise<T>(send)]);
  }

  list(path: string): Promise<Entry[]> {
    return this.request((resolve, reject) => {
      this.sftp.readdir(path, (error, items) => {
        if (error) return reject(error);
        resolve(items.map((item) => entryOf(joinPath(path, item.filename), item.filename, item.attrs)));
      });
    });
  }

  stat(path: string): Promise<Entry | undefined> {
    return this.request((resolve, reject) => {
      this.sftp.stat(path, (error, attrs) => {
        if (!error) return resolve(entryOf(path, splitPath(path).name, attrs));
        if (statusOf(error) === 2) return resolve(undefined);
        reject(error);
      });
    });
  }

  async upload(path: string, bytes: Uint8Array, overwrite: boolean): Promise<void> {
    return uploadViaTemp(
      this,
      path,
      overwrite,
      async (temp) => this.write(temp, bytes, overwrite ? await this.modeOf(path) : undefined),
      (temp) => this.posixRename(temp, path),
    );
  }

  private modeOf(path: string): Promise<number | undefined> {
    return this.request((resolve, reject) => {
      this.sftp.stat(path, (error, attrs) => {
        if (statusOf(error) === 2) return resolve(undefined);
        if (error && typeof statusOf(error) !== "number") return reject(error);
        if (error || attrs.mode === undefined) return reject(permissionsUnknown(path, error));
        resolve(attrs.mode & 0o777);
      });
    });
  }

  private async write(path: string, bytes: Uint8Array, mode: number | undefined): Promise<void> {
    const handle = await this.request<Buffer>((resolve, reject) => {
      this.sftp.open(path, "wx", mode === undefined ? {} : { mode }, (error, opened) => {
        if (error) reject(error);
        else resolve(opened);
      });
    });
    this.inFlightTemp = path;
    if (mode !== undefined) {
      const changed = await this.request<boolean>((resolve) => this.sftp.fchmod(handle, mode, (error) => resolve(!error)));
      if (!changed) {
        // OPEN attributes are optional on some servers. Check the actual handle before writing any bytes.
        const actual = await this.request<number | undefined>((resolve) => {
          this.sftp.fstat(handle, (error, attrs) => resolve(error ? undefined : attrs.mode));
        });
        if (actual === undefined || (actual & 0o777 & ~mode) !== 0) {
          await this.request<void>((resolve) => this.sftp.close(handle, () => resolve())).catch(() => undefined);
          throw new TransportError("PERMISSIONS_UNKNOWN", "the server could not confirm safe replacement permissions, so nothing was uploaded.");
        }
      }
    }
    await this.request<void>((resolve, reject) => {
      // ssh2 leaves the file mode alone only when it gets an open handle.
      const stream = this.sftp.createWriteStream(path, { handle });
      stream.on("error", reject);
      stream.once("close", () => {
        const { bytesWritten } = stream as unknown as { bytesWritten: number };
        if (bytesWritten === bytes.byteLength) return resolve();
        reject(new Error(`the server did not accept all of the data (${bytesWritten} of ${bytes.byteLength} bytes)`));
      });
      stream.end(Buffer.from(bytes));
    });
  }

  private posixRename(from: string, to: string): Promise<boolean> {
    return this.request((resolve, reject) => {
      try {
        this.sftp.ext_openssh_rename(from, to, (error) => {
          if (!error) resolve(true);
          else if (statusOf(error) === 8) resolve(false);
          else reject(error);
        });
      } catch {
        resolve(false);
      }
    });
  }

  async mkdir(path: string): Promise<void> {
    let current = path.startsWith("/") ? "" : ".";
    for (const part of path.split("/").filter(Boolean)) {
      current = `${current}/${part}`;
      const found = await this.stat(current);
      if (found) {
        if (found.type !== "directory") throw notADirectory(current);
        continue;
      }
      await this.request<void>((resolve, reject) => {
        this.sftp.mkdir(current, (error) => (error ? reject(error) : resolve()));
      }).catch(async (error: unknown) => {
        if ((await this.stat(current))?.type !== "directory") throw error;
      });
    }
  }

  remove(path: string): Promise<void> {
    return this.request((resolve, reject) => {
      this.sftp.unlink(path, (error) => (error ? reject(error) : resolve()));
    });
  }

  rename(from: string, to: string): Promise<void> {
    return this.request((resolve, reject) => {
      this.sftp.rename(from, to, (error) => (error ? reject(error) : resolve()));
    });
  }

  async close(): Promise<void> {
    this.client.end();
  }
}

export class FtpTransport implements Transport {
  inFlightTemp?: string;
  openSwap?: Swap;
  private readonly client: FtpClient;
  private readonly pinned: boolean;

  constructor(client: FtpClient, pinned = false) {
    this.client = client;
    this.pinned = pinned;
  }

  async list(path: string): Promise<Entry[]> {
    const entries = await this.readDirectory(path, true);
    const [only] = entries;
    if (entries.length === 1 && only?.type === "file" && only.name === splitPath(path).name) {
      const found = await this.stat(path);
      if (found && found.type !== "directory") throw notADirectory(path);
    }
    return entries;
  }

  private async readDirectory(path: string, allowStatus: boolean): Promise<Entry[]> {
    const items = await this.client.list(path).catch(async (error: unknown) => {
      const { ftp } = this.client;
      if (
        !allowStatus ||
        !(error instanceof FTPError) ||
        error.code !== 425 ||
        !/session (?:resumption|reuse)/i.test(error.message) ||
        !ftp.hasTLS ||
        (ftp.tlsOptions.rejectUnauthorized !== true && !this.pinned)
      ) {
        throw error;
      }

      // RFC 959 STAT with a path keeps the listing on the verified TLS control channel.
      const reply = await this.client.sendIgnoringError(`STAT ${await this.client.protectWhitespace(path)}`);
      const lines = reply.message.split(/\r?\n/);
      if (reply.code !== 212 || !lines.shift()?.startsWith("212-") || !lines.pop()?.startsWith("212 ")) throw error;
      // Strip STAT indentation so the MLSD parser cannot mistake status text for bare filenames.
      const listing = lines.map((line) => line.trimStart()).join("\n");
      const rows = lines.filter((line) => !/^\s*total\s+\d+\s*$/i.test(line) && !/\s\.{1,2}\s*$/.test(line));
      try {
        const entries = this.client.parseList(listing);
        if (entries.length === rows.length) return entries;
      } catch {
        // An unsupported listing format cannot recover the original transfer.
      }
      throw error;
    });
    return items.map((item) => ({
      name: item.name,
      path: joinPath(path, item.name),
      type:
        item.type === FileType.Directory
          ? "directory"
          : item.type === FileType.File
            ? "file"
            : item.type === FileType.SymbolicLink
              ? "symlink"
              : "other",
      size: item.size,
      modifiedAt: item.modifiedAt ? item.modifiedAt.toISOString() : "",
    }));
  }

  async stat(path: string): Promise<Entry | undefined> {
    const { dir, name } = splitPath(path);
    if (name === "") return { name: "", path, type: "directory", size: 0, modifiedAt: "" };
    const dotted = name === "." || name === "..";
    let items: Entry[];
    try {
      items = await this.readDirectory(dotted ? path : dir, false);
    } catch (error) {
      if (isFtpMissing(error)) return undefined;
      throw error;
    }
    if (dotted) return { name, path, type: "directory", size: 0, modifiedAt: "" };
    const found = items.find((item) => item.name === name);
    return found && { ...found, path };
  }

  async upload(path: string, bytes: Uint8Array, overwrite: boolean): Promise<void> {
    return uploadViaTemp(this, path, overwrite, async (temp) => {
      this.inFlightTemp = temp;
      await this.client.uploadFrom(Readable.from([Buffer.from(bytes)]), temp);
    });
  }

  async mkdir(path: string): Promise<void> {
    const found = await this.stat(path);
    if (found && found.type !== "directory") throw notADirectory(path);
    if (!found) await this.client.ensureDir(path);
  }

  async remove(path: string): Promise<void> {
    await this.client.remove(path);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.client.rename(from, to);
  }

  async close(): Promise<void> {
    this.client.close();
  }
}

function hostKeyConflict(): TransportError {
  return new TransportError(
    "HOST_KEY_CONFLICT",
    "a fingerprint and insecureSkipHostKeyCheck cannot be used together, because the check would be skipped",
  );
}

async function connectSftp(options: ConnectOptions, signal?: AbortSignal): Promise<Transport> {
  if (options.hostKeySha256 && options.insecureSkipHostKeyCheck) throw hostKeyConflict();
  const expected = options.hostKeySha256
    ? normalizeFingerprint(options.hostKeySha256)
    : undefined;
  if (!options.insecureSkipHostKeyCheck && !expected) {
    throw new TransportError(
      "HOST_KEY_INVALID",
      "hostKeySha256 is not a SHA-256 fingerprint in hex or base64",
    );
  }
  let seen = "";
  const client = new SshClient();
  signal?.addEventListener("abort", () => client.destroy(), { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      client.once("ready", () => resolve());
      client.on("error", (error: Error) => reject(markDisconnect(error)));
      client.connect({
        host: options.host,
        port: options.port,
        username: options.username,
        ...(options.privateKey
          ? { privateKey: options.privateKey, passphrase: options.password }
          : { password: options.password }),
        readyTimeout: CONNECT_TIMEOUT_MS,
        hostHash: "sha256",
        ...(options.insecureSkipHostKeyCheck
          ? {}
          : {
              hostVerifier: (hash: string) => {
                seen = hash;
                return hash === expected;
              },
            }),
      });
    });
  } catch (error) {
    client.end();
    if (seen && seen !== expected) {
      const base64 = Buffer.from(seen, "hex").toString("base64").replace(/=+$/, "");
      throw new TransportError(
        "HOST_KEY_MISMATCH",
        `the server host key is SHA256:${base64} (hex ${seen}), which is not the expected fingerprint`,
      );
    }
    throw error;
  }
  const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
    client.sftp((error, wrapper) => (error ? reject(error) : resolve(wrapper)));
  }).catch((error: unknown) => {
    client.end();
    throw error;
  });
  sftp.once("close", () => client.end());
  return new SftpTransport(client, sftp);
}

interface PeerCertificateSource {
  getPeerCertificate?: () => { fingerprint256?: string };
}

function assertPinnedCertificate(client: FtpClient, expected: string): void {
  const certificate = (client.ftp.socket as PeerCertificateSource).getPeerCertificate?.();
  const seen = normalizeFingerprint(certificate?.fingerprint256?.replace(/:/g, "") ?? "");
  if (seen === expected) return;
  throw certificateMismatch(seen);
}

function certificateMismatch(seen: string | undefined): TransportError {
  const detail = seen
    ? `SHA256:${Buffer.from(seen, "hex").toString("base64").replace(/=+$/, "")} (hex ${seen})`
    : "not available";
  return new TransportError(
    "TLS_CERT_MISMATCH",
    `the server certificate is ${detail}, which is not the expected fingerprint`,
  );
}

interface PinnableSocket {
  getPeerCertificate?: () => { fingerprint256?: string };
  isSessionReused?: () => boolean;
  once(event: "secureConnect", listener: () => void): unknown;
  destroy(error?: Error): unknown;
}

class PinnedFtpContext extends FTPContext {
  private expected = "";

  constructor(timeout: number, expected: string) {
    super(timeout);
    this.expected = expected;
  }

  override get dataSocket(): FTPContext["dataSocket"] {
    return super.dataSocket;
  }

  override set dataSocket(socket: FTPContext["dataSocket"]) {
    super.dataSocket = socket;
    const tlsSocket = socket as PinnableSocket | undefined;
    if (!tlsSocket || typeof tlsSocket.getPeerCertificate !== "function") return;
    tlsSocket.once("secureConnect", () => {
      if (tlsSocket.isSessionReused?.()) return;
      const seen = normalizeFingerprint(tlsSocket.getPeerCertificate?.().fingerprint256?.replace(/:/g, "") ?? "");
      if (seen !== this.expected) tlsSocket.destroy(certificateMismatch(seen));
    });
  }
}

class PinnedFtpClient extends FtpClient {
  constructor(timeout: number, expected: string) {
    super(timeout);
    this.ftp.close();
    Object.assign(this, { ftp: new PinnedFtpContext(timeout, expected) });
  }
}

async function connectFtp(options: ConnectOptions, signal?: AbortSignal): Promise<Transport> {
  if (options.tlsCertSha256 && options.insecureSkipHostKeyCheck) throw hostKeyConflict();
  const pinned = options.tlsCertSha256 ? normalizeFingerprint(options.tlsCertSha256) : undefined;
  if (options.tlsCertSha256 && !pinned) {
    throw new TransportError("TLS_CERT_INVALID", "tlsCertSha256 is not a SHA-256 fingerprint in hex or base64");
  }
  const client = pinned ? new PinnedFtpClient(CONNECT_TIMEOUT_MS, pinned) : new FtpClient(CONNECT_TIMEOUT_MS);
  signal?.addEventListener("abort", () => client.close(), { once: true });
  const secureOptions = {
    host: options.host,
    port: options.port,
    ...(isIpLiteral(options.host) ? {} : { servername: options.host }),
    rejectUnauthorized: !options.insecureSkipHostKeyCheck && !pinned,
  };
  try {
    if (options.protocol !== "ftps") {
      await client.connect(options.host, options.port);
    } else if (options.port === 990) {
      await client.connectImplicitTLS(options.host, options.port, secureOptions);
    } else {
      await client.connect(options.host, options.port);
      await client.useTLS(secureOptions);
    }
    if (pinned) assertPinnedCertificate(client, pinned);
    await client.sendIgnoringError("OPTS UTF8 ON");
    await client.login(options.username, options.password);
    await client.useDefaultSettings();
  } catch (error) {
    client.close();
    throw error;
  }
  return new FtpTransport(client, Boolean(pinned));
}

export function connect(options: ConnectOptions, signal?: AbortSignal): Promise<Transport> {
  return options.protocol === "sftp" ? connectSftp(options, signal) : connectFtp(options, signal);
}
