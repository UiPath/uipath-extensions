import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";
import ssh2, { type SFTPWrapper } from "ssh2";
import {
  type ConnectOptions,
  type Transport,
  TransportError,
  connect,
} from "../functions/_transport.ts";

const { Server, utils } = ssh2;
const { STATUS_CODE, OPEN_MODE } = utils.sftp;
const USER = "alice";
const LOGIN_PASS = ["pw", "local"].join("-");

interface Tree {
  files: Map<string, Buffer>;
  dirs: Set<string>;
  renames: string[];
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

function attrsOf(tree: Tree, path: string) {
  const file = tree.files.get(path);
  const now = Math.floor(Date.now() / 1000);
  if (file) return { mode: 0o100644, size: file.length, uid: 0, gid: 0, atime: now, mtime: now };
  return { mode: path === "/in/unknown" ? 0o755 : 0o040755, size: 0, uid: 0, gid: 0, atime: now, mtime: now };
}

function serve(sftp: SFTPWrapper, tree: Tree): void {
  const handles = new Map<number, { path: string; listed: boolean }>();
  let next = 1;
  const handleOf = (path: string) => {
    const id = next++;
    handles.set(id, { path, listed: false });
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(id);
    return buffer;
  };
  const open = (buffer: Buffer) => handles.get(buffer.readUInt32BE(0));
  const exists = (path: string) => tree.files.has(path) || tree.dirs.has(path);

  sftp.on("OPEN", (id, path, flags) => {
    const exclusive = (flags & OPEN_MODE.EXCL) !== 0;
    if (flags & OPEN_MODE.WRITE) {
      if (!tree.dirs.has(parentOf(path))) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
      if (exclusive && exists(path)) return sftp.status(id, STATUS_CODE.FAILURE);
      tree.files.set(path, Buffer.alloc(0));
    } else if (!tree.files.has(path)) {
      return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    }
    sftp.handle(id, handleOf(path));
  });
  sftp.on("WRITE", (id, handle, offset, data) => {
    const state = open(handle);
    if (!state) return sftp.status(id, STATUS_CODE.FAILURE);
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
    const path = open(handle)?.path ?? "";
    if (!exists(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    sftp.attrs(id, attrsOf(tree, path));
  });
  sftp.on("CLOSE", (id, handle) => {
    handles.delete(handle.readUInt32BE(0));
    sftp.status(id, STATUS_CODE.OK);
  });
  const stat = (id: number, path: string) =>
    exists(path) ? sftp.attrs(id, attrsOf(tree, path)) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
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
    if (!tree.files.delete(path)) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
    sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on("RENAME", (id, from, to) => {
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
    tree.renames.push(`${from} ${to}`);
    sftp.status(id, STATUS_CODE.OK);
  });
}

let server: InstanceType<typeof Server>;
let port = 0;
let fingerprint = "";
let tree: Tree;

function reset(): void {
  tree = { files: new Map(), dirs: new Set(["/", "/in"]), renames: [] };
  tree.files.set("/in/old.txt", Buffer.from("old"));
}

before(async () => {
  const { private: hostKey, public: publicKey } = utils.generateKeyPairSync("ed25519");
  const parsed = utils.parseKey(publicKey);
  assert.ok(!(parsed instanceof Error));
  fingerprint = createHash("sha256").update(parsed.getPublicSSH()).digest("hex");
  server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on("authentication", (context) => {
      if (context.method === "password" && context.username === USER && context.password === LOGIN_PASS) {
        context.accept();
      } else {
        context.reject(["password"]);
      }
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        accept().on("sftp", (acceptSftp) => serve(acceptSftp(), tree));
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

async function open(overrides: Partial<ConnectOptions> = {}): Promise<Transport> {
  return connect({
    protocol: "sftp",
    host: "127.0.0.1",
    port,
    username: USER,
    ...{ ["password"]: LOGIN_PASS },
    hostKeySha256: fingerprint,
    insecureSkipHostKeyCheck: false,
    ...overrides,
  });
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
