import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { FunctionContext } from "@uipath/coded-functions-js-sdk";
import ssh2, { type SFTPWrapper } from "ssh2";
import { type SftpInput, run } from "../functions/_run.ts";
import {
  type ConnectOptions,
  type Transport,
  TransportError,
  connect,
} from "../functions/_transport.ts";

const { Server, utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = utils.sftp;
const USER = "alice";
const SERVER_UMASK = 0o022;
const LOGIN_PASS = ["pw", "local"].join("-");

interface Tree {
  files: Map<string, Buffer>;
  dirs: Set<string>;
  renames: string[];
  modes: Map<string, number>;
  openModes: Array<number | undefined>;
  modeChanges: number[];
  handles: Set<string>;
  refuseModeChange?: boolean;
  ignoreOpenMode?: boolean;
  refuseHandleStat?: boolean;
  refuseWrite?: boolean;
  onRemove?: (path: string) => Answer | undefined;
  onRename?: (from: string, to: string) => Answer | undefined;
  onStat?: (path: string) => "disconnect" | "refuse" | "send no mode" | undefined;
  afterStat?: (path: string) => void;
  disconnect?: () => void;
  closeChannel?: () => void;
}

type Answer = "ignore" | "apply without an answer" | "refuse" | "disconnect" | "close the channel";

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function attrsOf(tree: Tree, path: string) {
  const file = tree.files.get(path);
  const now = Math.floor(Date.now() / 1000);
  if (file) return { mode: 0o100000 | (tree.modes.get(path) ?? 0o644), size: file.length, uid: 0, gid: 0, atime: now, mtime: now };
  return { mode: path === "/in/unknown" ? 0o755 : 0o040755, size: 0, uid: 0, gid: 0, atime: now, mtime: now };
}

function serve(sftp: SFTPWrapper, tree: Tree): void {
  const handles = new Map<number, { path: string; listed: boolean }>();
  let next = 1;
  const handleOf = (path: string) => {
    const id = next++;
    handles.set(id, { path, listed: false });
    tree.handles.add(path);
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(id);
    return buffer;
  };
  const open = (buffer: Buffer) => handles.get(buffer.readUInt32BE(0));
  const exists = (path: string) => tree.files.has(path) || tree.dirs.has(path);

  sftp.on("OPEN", (id, path, flags, attrs) => {
    const exclusive = (flags & OPEN_MODE.EXCL) !== 0;
    if (flags & OPEN_MODE.WRITE) {
      if (!tree.dirs.has(parentOf(path))) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
      if (exclusive && exists(path)) return sftp.status(id, STATUS_CODE.FAILURE);
      tree.files.set(path, Buffer.alloc(0));
      tree.openModes.push(attrs.mode);
      tree.modes.set(path, (tree.ignoreOpenMode ? 0o666 : attrs.mode ?? 0o666) & ~SERVER_UMASK);
    } else if (!tree.files.has(path)) {
      return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    }
    sftp.handle(id, handleOf(path));
  });
  sftp.on("WRITE", (id, handle, offset, data) => {
    const state = open(handle);
    if (!state || tree.refuseWrite) return sftp.status(id, STATUS_CODE.FAILURE);
    const old = tree.files.get(state.path) ?? Buffer.alloc(0);
    const grown = Buffer.alloc(Math.max(old.length, offset + data.length));
    old.copy(grown);
    data.copy(grown, offset);
    tree.files.set(state.path, grown);
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on("READ", (id, handle, offset, length) => {
    const file = tree.files.get(open(handle)?.path ?? "");
    if (!file || offset >= file.length) return sftp.status(id, STATUS_CODE.EOF);
    sftp.data(id, file.subarray(offset, offset + length));
  });
  sftp.on("FSTAT", (id, handle) => {
    if (tree.refuseHandleStat) return sftp.status(id, STATUS_CODE.PERMISSION_DENIED);
    const path = open(handle)?.path ?? "";
    if (!exists(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    sftp.attrs(id, attrsOf(tree, path));
  });
  sftp.on("FSETSTAT", (id, handle, attrs) => {
    const path = open(handle)?.path;
    if (!path || attrs.mode === undefined || tree.refuseModeChange) return sftp.status(id, STATUS_CODE.PERMISSION_DENIED);
    tree.modeChanges.push(attrs.mode);
    tree.modes.set(path, attrs.mode);
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on("CLOSE", (id, handle) => {
    tree.handles.delete(open(handle)?.path ?? "");
    handles.delete(handle.readUInt32BE(0));
    sftp.status(id, STATUS_CODE.OK);
  });
  const stat = (id: number, path: string) => {
    const answer = tree.onStat?.(path);
    if (answer === "disconnect") return tree.disconnect?.();
    if (answer === "refuse") return sftp.status(id, STATUS_CODE.PERMISSION_DENIED);
    if (answer === "send no mode") return sftp.attrs(id, { size: 3 } as Parameters<typeof sftp.attrs>[1]);
    if (exists(path)) sftp.attrs(id, attrsOf(tree, path));
    else sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    tree.afterStat?.(path);
  };
  sftp.on("STAT", stat);
  sftp.on("LSTAT", stat);
  sftp.on("OPENDIR", (id, path) => {
    if (tree.dirs.has(path)) return sftp.handle(id, handleOf(path));
    sftp.status(id, tree.files.has(path) ? STATUS_CODE.FAILURE : STATUS_CODE.NO_SUCH_FILE);
  });
  sftp.on("READDIR", (id, handle) => {
    const state = open(handle);
    if (!state || state.listed) return sftp.status(id, STATUS_CODE.EOF);
    state.listed = true;
    const children = [...tree.files.keys(), ...tree.dirs].filter(
      (path) => path !== "/" && parentOf(path) === state.path,
    );
    sftp.name(
      id,
      children.map((path) => ({
        filename: path.slice(path.lastIndexOf("/") + 1),
        longname: path,
        attrs: attrsOf(tree, path),
      })),
    );
  });
  sftp.on("MKDIR", (id, path) => {
    if (exists(path)) return sftp.status(id, STATUS_CODE.FAILURE);
    if (!tree.dirs.has(parentOf(path))) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    tree.dirs.add(path);
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on("REMOVE", (id, path) => {
    const answer = tree.onRemove?.(path);
    if (answer === "ignore") return;
    if (answer === "refuse") return sftp.status(id, STATUS_CODE.PERMISSION_DENIED);
    if (!tree.files.delete(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    if (answer === "apply without an answer") return;
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on("RENAME", (id, from, to) => {
    const answer = tree.onRename?.(from, to);
    if (answer === "ignore") return;
    if (answer === "refuse") return sftp.status(id, STATUS_CODE.PERMISSION_DENIED);
    if (answer === "disconnect") return tree.disconnect?.();
    if (answer === "close the channel") return tree.closeChannel?.();
    if (tree.dirs.has(from)) {
      tree.renames.push(`${from} ${to}`);
      tree.dirs.delete(from);
      tree.dirs.add(to);
      return sftp.status(id, STATUS_CODE.OK);
    }
    const file = tree.files.get(from);
    if (!file) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    if (exists(to)) return sftp.status(id, STATUS_CODE.FAILURE);
    tree.files.delete(from);
    tree.files.set(to, file);
    tree.modes.set(to, tree.modes.get(from) ?? 0o644);
    tree.renames.push(`${from} ${to}`);
    if (answer === "apply without an answer") return;
    sftp.status(id, STATUS_CODE.OK);
  });
}

let server: InstanceType<typeof Server>;
let port = 0;
let fingerprint = "";
let tree: Tree;

function reset(): void {
  tree = {
    files: new Map(),
    dirs: new Set(["/", "/in"]),
    renames: [],
    modes: new Map(),
    openModes: [],
    modeChanges: [],
    handles: new Set(),
  };
  tree.files.set("/in/old.txt", Buffer.from("old"));
}

before(async () => {
  const { private: hostKey, public: publicKey } = utils.generateKeyPairSync("ed25519");
  const parsed = utils.parseKey(publicKey);
  assert.ok(!(parsed instanceof Error));
  fingerprint = createHash("sha256").update(parsed.getPublicSSH()).digest("hex");
  server = new Server({ hostKeys: [hostKey] }, (client) => {
    // Without this, Linux adds a delay of 40 ms to each answer.
    (client as unknown as { setNoDelay(on: boolean): void }).setNoDelay(true);
    client.on("authentication", (context) => {
      if (context.method === "password" && context.username === USER && context.password === LOGIN_PASS) {
        context.accept();
      } else {
        context.reject(["password"]);
      }
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        accept().on("sftp", (acceptSftp) => {
          tree.disconnect = () => client.end();
          const sftp = acceptSftp();
          tree.closeChannel = () => sftp.end();
          serve(sftp, tree);
        });
      });
    });
    client.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
});

after(() => {
  server.close();
});

async function open(overrides: Partial<ConnectOptions> = {}, signal?: AbortSignal): Promise<Transport> {
  return connect({
    protocol: "sftp",
    host: "127.0.0.1",
    port,
    username: USER,
    ...{ ["password"]: LOGIN_PASS },
    hostKeySha256: fingerprint,
    insecureSkipHostKeyCheck: false,
    ...overrides,
  }, signal);
}

async function using<T>(work: (transport: Transport) => Promise<T>): Promise<T> {
  const transport = await open();
  try {
    return await work(transport);
  } finally {
    await transport.close();
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);

describe("against a local ssh2 server", () => {
  it("lists a folder and reads the entry types", async () => {
    reset();
    const entries = await using((t) => t.list("/in"));
    assert.deepEqual(entries.map((e) => [e.name, e.type, e.size]), [["old.txt", "file", 3]]);
  });

  it("survives a second SSH error after the connection is ready", async () => {
    reset();
    const transport = await open();
    const client = (transport as unknown as { client: { emit(event: string, error: Error): boolean } }).client;
    try {
      client.emit("error", new Error("protocol error"));
      assert.doesNotThrow(() => client.emit("error", new Error("socket reset")));
    } finally {
      await transport.close();
    }
  });

  it("marks an SSH disconnect error so it is not read as an SFTP status", async () => {
    reset();
    const transport = await open();
    const client = (transport as unknown as { client: { emit(event: string, error: Error): boolean } }).client;
    try {
      const disconnect = Object.assign(new Error("Too many authentication failures"), { code: 2 });
      client.emit("error", disconnect);
      assert.equal((disconnect as { level?: string }).level, "client-disconnect");
      const authentication = Object.assign(new Error("All configured authentication methods failed"), {
        level: "client-authentication",
      });
      client.emit("error", authentication);
      assert.equal(authentication.level, "client-authentication");
    } finally {
      await transport.close();
    }
  });

  it("refuses a host key that is not the pinned one", async () => {
    reset();
    await assert.rejects(
      open({ hostKeySha256: "cd".repeat(32) }),
      (error: unknown) => error instanceof TransportError && error.code === "HOST_KEY_MISMATCH",
    );
  });

  it("refuses the pin together with the skip flag, and does not connect", async () => {
    reset();
    await assert.rejects(
      open({ insecureSkipHostKeyCheck: true }),
      (error: unknown) => error instanceof TransportError && error.code === "HOST_KEY_CONFLICT",
    );
  });

  it("uploads a new file through a temporary name and leaves no temporary file", async () => {
    reset();
    await using((t) => t.upload("/in/new.txt", bytes("hello"), true));
    assert.equal(tree.files.get("/in/new.txt")?.toString(), "hello");
    assert.deepEqual([...tree.files.keys()].sort(), ["/in/new.txt", "/in/old.txt"]);
    assert.match(tree.renames[0] ?? "", /^\/in\/\.new\.txt\.[0-9a-f]{12}\.part \/in\/new\.txt$/);
  });

  it("replaces an existing file when overwrite is true, without a partial file", async () => {
    reset();
    await using((t) => t.upload("/in/old.txt", bytes("replaced"), true));
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "replaced");
    assert.deepEqual([...tree.files.keys()], ["/in/old.txt"]);
  });

  for (const overwrite of [true, false]) {
    it(`sends no mode for a new file when overwrite is ${overwrite}, so the server default applies`, async () => {
      reset();
      await using((t) => t.upload("/in/new.txt", bytes("hello"), overwrite));
      assert.deepEqual(tree.openModes, [undefined]);
      assert.deepEqual(tree.modeChanges, []);
      assert.equal(tree.modes.get("/in/new.txt"), 0o644);
    });
  }

  for (const mode of [0o600, 0o664]) {
    it(`keeps mode ${mode.toString(8)} of the file it replaces`, async () => {
      reset();
      tree.modes.set("/in/old.txt", mode);
      await using((t) => t.upload("/in/old.txt", bytes("replaced"), true));
      assert.equal(tree.files.get("/in/old.txt")?.toString(), "replaced");
      assert.deepEqual(tree.openModes, [mode]);
      assert.equal(tree.modes.get("/in/old.txt"), mode);
    });
  }

  it("still replaces the file when the server refuses to change a mode", async () => {
    reset();
    tree.modes.set("/in/old.txt", 0o664);
    tree.refuseModeChange = true;
    await using((t) => t.upload("/in/old.txt", bytes("replaced"), true));
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "replaced");
    assert.deepEqual(tree.openModes, [0o664]);
    assert.equal(tree.modes.get("/in/old.txt"), 0o644);
  });

  it("closes the file handle after a good write and after a failed one", async () => {
    reset();
    await using((t) => t.upload("/in/new.txt", bytes("hello"), true));
    assert.deepEqual([...tree.handles], []);
    tree.refuseWrite = true;
    await using(async (t) => {
      await assert.rejects(t.upload("/in/old.txt", bytes("new"), true));
      assert.deepEqual([...tree.handles], []);
    });
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "old");
    assert.deepEqual([...tree.files.keys()].sort(), ["/in/new.txt", "/in/old.txt"]);
  });

  it("never moves a directory aside when STAT omits its file type", async () => {
    reset();
    tree.dirs.add("/in/unknown");
    await assert.rejects(
      using((t) => t.upload("/in/unknown", bytes("new"), true)),
      (error: unknown) => error instanceof TransportError && error.code === "NOT_A_FILE",
    );
    assert.ok(tree.dirs.has("/in/unknown"));
    assert.deepEqual(tree.renames, []);
    assert.deepEqual([...tree.files.keys()], ["/in/old.txt"]);
  });

  it("keeps the old file and fails with TARGET_EXISTS when overwrite is false", async () => {
    reset();
    await assert.rejects(
      using((t) => t.upload("/in/old.txt", bytes("new"), false)),
      (error: unknown) => error instanceof TransportError && error.code === "TARGET_EXISTS",
    );
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "old");
    assert.deepEqual([...tree.files.keys()], ["/in/old.txt"]);
  });

  it("removes the temporary file when the upload cannot finish", async () => {
    reset();
    await assert.rejects(using((t) => t.upload("/missing/dir/a.txt", bytes("x"), true)));
    assert.deepEqual([...tree.files.keys()], ["/in/old.txt"]);
  });

  it("creates a folder and every missing parent, and accepts one that exists", async () => {
    reset();
    await using((t) => t.mkdir("/in/2026/12/04"));
    assert.deepEqual([...tree.dirs].sort(), ["/", "/in", "/in/2026", "/in/2026/12", "/in/2026/12/04"]);
    await using((t) => t.mkdir("/in/2026/12"));
    assert.equal(tree.dirs.size, 5);
  });

  it("refuses mkdir over a file", async () => {
    reset();
    await assert.rejects(
      using((t) => t.mkdir("/in/old.txt/sub")),
      (error: unknown) => error instanceof TransportError && error.code === "NOT_A_DIRECTORY",
    );
  });

  it("tells a file, a folder and a missing path apart with stat", async () => {
    reset();
    const found = await using(async (t) => [
      (await t.stat("/in/old.txt"))?.type,
      (await t.stat("/in"))?.type,
      await t.stat("/nope"),
    ]);
    assert.deepEqual(found, ["file", "directory", undefined]);
  });

  it("answers a list on a file with an error that stat can explain", async () => {
    reset();
    await using(async (t) => {
      await assert.rejects(t.list("/in/old.txt"));
      assert.equal((await t.stat("/in/old.txt"))?.type, "file");
    });
  });
});

describe("an upload that stops while the old file is moved aside", () => {
  const isSwap = (from: string, to: string) =>
    from.endsWith(".part") && !tree.files.has(to) && [...tree.files.keys()].some((path) => path.endsWith(".bak"));
  const isMove = (_from: string, to: string) => to.endsWith(".bak");
  const isRestore = (from: string) => from.endsWith(".bak");

  async function failedUpload({
    path = "/in/old.txt",
    deadlineMs = 1000,
    cleanupMs = 10_000,
    reconnects = true,
  } = {}): Promise<{ code: string; message: string; elapsed: number }> {
    // The first connection opens before the clock starts, so a slow handshake does not use up the deadline.
    const aborted = new AbortController();
    let first: Transport | undefined = await open({}, aborted.signal);
    const input: SftpInput = {
      host: "127.0.0.1",
      port,
      credential: { name: "cred" },
      hostKeySha256: fingerprint,
      action: "upload",
      path,
      text: "new",
    };
    const deps = {
      readCredential: async () => ({ username: USER, secret: LOGIN_PASS }),
      connect: async (...args: Parameters<typeof connect>) => {
        const opened = first;
        first = undefined;
        if (opened) {
          args[1]?.addEventListener("abort", () => aborted.abort(), { once: true });
          return opened;
        }
        if (!reconnects) throw new Error("too many sessions");
        return connect(...args);
      },
      deadlineMs,
      cleanupMs,
    };
    const { onRename } = tree;
    let renames = 0;
    if (onRename) {
      tree.onRename = (from, to) => {
        renames += 1;
        return onRename(from, to);
      };
    }
    const started = Date.now();
    const error = await run(input, {} as FunctionContext, deps).then(
      () => assert.fail("expected the upload to fail"),
      (caught: unknown) => caught as Error & { errorCode: string },
    );
    assert.ok(renames > 0 || !onRename, "the upload did not reach the first rename");
    return { code: error.errorCode, message: error.message, elapsed: Date.now() - started };
  }

  const content = () => [...tree.files].map(([path, data]) => [path, data.toString()]);

  it("puts the old file back when the time ends before the new file is in place", async () => {
    reset();
    tree.onRename = (from, to) => (isSwap(from, to) ? "ignore" : undefined);
    const { code } = await failedUpload();
    assert.equal(code, "SFTP_TIMEOUT");
    assert.deepEqual(content(), [["/in/old.txt", "old"]]);
  });

  it("removes the backup when the new file is in place but the time ended", async () => {
    reset();
    tree.onRename = (from, to) => (isSwap(from, to) ? "apply without an answer" : undefined);
    const { code, message } = await failedUpload();
    assert.equal(code, "SFTP_TIMEOUT");
    assert.doesNotMatch(message, /\.bak/);
    assert.deepEqual(content(), [["/in/old.txt", "new"]]);
  });

  it("reports a completed upload when the rename reply was lost and the backup cannot be removed", async () => {
    reset();
    tree.onRemove = (path) => (path.endsWith(".bak") ? "refuse" : undefined);
    tree.onRename = (from, to) => (isSwap(from, to) ? "apply without an answer" : undefined);
    const { code, message } = await failedUpload();
    assert.equal(code, "SFTP_TIMEOUT");
    assert.match(message, /The new file was uploaded/);
    assert.doesNotMatch(message, /the upload failed/i);
    const backup = [...tree.files.keys()].find((path) => path.endsWith(".bak"));
    assert.ok(backup && message.endsWith(backup), message);
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "new");
  });

  it("keeps the timeout error when the old file was never moved", async () => {
    reset();
    tree.onRename = (from, to) => (isMove(from, to) ? "ignore" : undefined);
    const { code } = await failedUpload();
    assert.equal(code, "SFTP_TIMEOUT");
    assert.deepEqual(content(), [["/in/old.txt", "old"]]);
  });

  it("does not claim the old file moved when the rename and reconnect are inconclusive", async () => {
    reset();
    tree.onRename = (from, to) => (isMove(from, to) ? "ignore" : undefined);
    const { code, message } = await failedUpload({ reconnects: false });
    assert.equal(code, "SFTP_RESTORE_FAILED");
    assert.match(message, /may be at \/in\/\.old\.txt\.[0-9a-f]{12}\.bak$/);
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "old");
  });

  it("names the possible backup when the upload finished but cleanup timed out", async () => {
    reset();
    tree.onRemove = (path) => (path.endsWith(".bak") ? "ignore" : undefined);
    const { code, message } = await failedUpload({ reconnects: false });
    assert.equal(code, "SFTP_TIMEOUT");
    const backup = [...tree.files.keys()].find((path) => path.endsWith(".bak"));
    assert.ok(backup && message.endsWith(`may still be at ${backup}`), message);
    assert.equal(tree.files.get(backup)?.toString(), "old");
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "new");
  });

  it("redacts the possible backup path after a cleanup timeout", async () => {
    reset();
    const path = `/in/${LOGIN_PASS}.txt`;
    tree.files.set(path, Buffer.from("old"));
    tree.onRemove = (name) => (name.endsWith(".bak") ? "ignore" : undefined);
    const { message } = await failedUpload({ path, reconnects: false });
    assert.match(message, /\.bak$/);
    assert.ok(!message.includes(LOGIN_PASS), message);
  });

  it("puts the old file back when the server moved it but the answer was lost", async () => {
    reset();
    tree.onRename = (from, to) => (isMove(from, to) ? "apply without an answer" : undefined);
    const { code } = await failedUpload();
    assert.equal(code, "SFTP_TIMEOUT");
    assert.deepEqual(content(), [["/in/old.txt", "old"]]);
  });

  it("keeps the old file and names it when the server moves it after the second connection looked", async () => {
    reset();
    let late: (() => void) | undefined;
    tree.onRename = (from, to) => {
      if (!isMove(from, to)) return undefined;
      late = () => {
        tree.files.set(to, tree.files.get(from) ?? Buffer.alloc(0));
        tree.files.delete(from);
      };
      return "ignore";
    };
    tree.afterStat = (path) => {
      if (path !== "/in/old.txt") return;
      late?.();
      late = undefined;
    };
    const { code, message } = await failedUpload();
    const [[path, text] = []] = content();
    assert.equal(content().length, 1);
    assert.match(path ?? "", /[.]bak$/);
    assert.equal(text, "old");
    assert.equal(code, "SFTP_RESTORE_FAILED");
    assert.ok(message.endsWith(path ?? "missing"), message);
  });

  it("keeps the backup when another file takes the path before the new file is in place", async () => {
    reset();
    tree.onRename = (from, to) => {
      if (!isSwap(from, to)) return undefined;
      tree.files.set(to, Buffer.from("other"));
      return "refuse";
    };
    tree.onRemove = (path) => (path.endsWith(".part") ? "apply without an answer" : undefined);
    const { code } = await failedUpload();
    assert.equal(code, "SFTP_RESTORE_FAILED");
    assert.deepEqual(content().map(([, text]) => text).sort(), ["old", "other"]);
  });

  it("does not put the old file back when the new file was in place and has been taken away", async () => {
    reset();
    tree.onRemove = (path) => {
      if (!path.endsWith(".bak") || !tree.files.delete("/in/old.txt")) return undefined;
      return "ignore";
    };
    const { code } = await failedUpload();
    assert.equal(code, "SFTP_TIMEOUT");
    assert.deepEqual(content(), []);
  });

  it("keeps the backup and names it when the new file may have been in place and is gone", async () => {
    reset();
    tree.onRename = (from, to) => {
      if (!isSwap(from, to)) return undefined;
      tree.files.delete(from);
      return "ignore";
    };
    const { code, message } = await failedUpload();
    const [[path, text] = []] = content();
    assert.equal(content().length, 1);
    assert.equal(text, "old");
    assert.equal(code, "SFTP_RESTORE_FAILED");
    assert.ok(path?.endsWith(".bak") && message.endsWith(path), message);
  });

  it("puts the old file back when the connection drops after the server moved it", async () => {
    reset();
    tree.onRename = (from, to) => {
      if (!isMove(from, to)) return undefined;
      tree.files.set(to, tree.files.get(from) ?? Buffer.alloc(0));
      tree.files.delete(from);
      return "disconnect";
    };
    const { code } = await failedUpload({ deadlineMs: 5000 });
    assert.equal(code, "SFTP_FAILED");
    assert.deepEqual(content(), [["/in/old.txt", "old"]]);
  });

  for (const answer of ["disconnect", "close the channel"] as const) {
    it(`puts the old file back at once and keeps the first error after "${answer}"`, async () => {
      reset();
      tree.onRename = (from, to) => (isSwap(from, to) ? answer : undefined);
      const { code, message, elapsed } = await failedUpload({ deadlineMs: 5000 });
      assert.deepEqual([code, message], ["SFTP_FAILED", "No response from server"]);
      assert.ok(elapsed < 2500, String(elapsed));
      assert.deepEqual(content(), [["/in/old.txt", "old"]]);
    });
  }

  it("fails at once when the connection is lost before the upload starts", async () => {
    reset();
    tree.onStat = () => "disconnect";
    const { code, message, elapsed } = await failedUpload({ deadlineMs: 5000 });
    assert.deepEqual([code, message], ["SFTP_FAILED", "No response from server"]);
    assert.ok(elapsed < 2500, String(elapsed));
    assert.deepEqual(content(), [["/in/old.txt", "old"]]);
  });

  for (const refuseHandleStat of [false, true]) {
    it(`stops before writing when the replacement mode is ${refuseHandleStat ? "unknown" : "too broad"}`, async () => {
      reset();
      tree.modes.set("/in/old.txt", 0o600);
      tree.ignoreOpenMode = true;
      tree.refuseModeChange = true;
      tree.refuseHandleStat = refuseHandleStat;
      const { code } = await failedUpload({ deadlineMs: 5000 });
      assert.equal(code, "SFTP_PERMISSIONS_UNKNOWN");
      assert.deepEqual(content(), [["/in/old.txt", "old"]]);
      assert.equal(tree.handles.size, 0);
      assert.deepEqual(tree.renames, []);
    });
  }

  for (const answer of ["refuse", "send no mode"] as const) {
    it(`leaves a private file as it is when the server answers its stat with "${answer}"`, async () => {
      reset();
      tree.modes.set("/in/old.txt", 0o600);
      tree.onStat = () => answer;
      const { code, message } = await failedUpload({ deadlineMs: 5000 });
      assert.equal(code, "SFTP_PERMISSIONS_UNKNOWN");
      assert.match(message, /did not report the permissions of \/in\/old\.txt/);
      assert.deepEqual(tree.openModes, []);
      assert.deepEqual(content(), [["/in/old.txt", "old"]]);
      assert.equal(tree.modes.get("/in/old.txt"), 0o600);
    });
  }

  it("keeps the refusal when the server does not let the old file move", async () => {
    reset();
    tree.onRename = (from, to) => (isMove(from, to) ? "refuse" : undefined);
    tree.onRemove = () => "refuse";
    const { code } = await failedUpload({ reconnects: false });
    assert.equal(code, "SFTP_PERMISSION_DENIED");
    assert.equal(tree.files.get("/in/old.txt")?.toString(), "old");
  });

  for (const answer of ["refuse", "ignore"] as const) {
    it(`names the backup when the server answers the restore with "${answer}"`, async () => {
      reset();
      tree.onRename = (from, to) => (isSwap(from, to) ? "ignore" : isRestore(from) ? answer : undefined);
      const { code, message } = await failedUpload({ cleanupMs: answer === "ignore" ? 1500 : undefined });
      assert.equal(code, "SFTP_RESTORE_FAILED");
      const backup = [...tree.files.keys()].find((path) => path.endsWith(".bak"));
      assert.ok(backup && message.endsWith(backup), message);
      assert.equal(tree.files.get(backup)?.toString(), "old");
      if (answer === "refuse") assert.deepEqual([...tree.files.keys()], [backup]);
    });
  }

  it("keeps the password out of the error that names the backup", async () => {
    reset();
    const path = `/in/${LOGIN_PASS}.txt`;
    tree.files.set(path, Buffer.from("old"));
    tree.onRename = (from, to) => (isSwap(from, to) ? "ignore" : isRestore(from) ? "refuse" : undefined);
    const { code, message } = await failedUpload({ path });
    assert.equal(code, "SFTP_RESTORE_FAILED");
    assert.ok(!message.includes(LOGIN_PASS), message);
  });
});
