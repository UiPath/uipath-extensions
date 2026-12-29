import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Client, FileType } from "basic-ftp";
import { FunctionError, type FunctionContext } from "@uipath/coded-functions-js-sdk";
import {
  type Deps,
  type SftpInput,
  defaultDeps,
  globMatch,
  run,
} from "../functions/_run.ts";
import {
  FtpTransport,
  type ConnectOptions,
  type Entry,
  type Transport,
  TransportError,
  isIpLiteral,
  joinPath,
  normalizeFingerprint,
} from "../functions/_transport.ts";

const ctx = {} as FunctionContext;
const HEX = "ab".repeat(32);
const FAKE_LOGIN = "pw-123";
const FAKE_PEM = "-----KEY-----";

interface Recorder {
  connects: ConnectOptions[];
  calls: string[];
  closed: number;
  reads: string[];
  overwrites: boolean[];
}

function makeDeps(
  overrides: Partial<Deps> = {},
  transport: Partial<Transport> = {},
): { deps: Deps; rec: Recorder } {
  const rec: Recorder = {
    connects: [],
    calls: [],
    closed: 0,
    reads: [],
    overwrites: [],
  };
  const fake: Transport = {
    async list(path) {
      rec.calls.push(`list ${path}`);
      const entries: Entry[] = [
        { name: "b.txt", path: "/in/b.txt", type: "file", size: 2, modifiedAt: "" },
        { name: "a", path: "/in/a", type: "directory", size: 0, modifiedAt: "" },
      ];
      return entries;
    },
    async upload(path, bytes, overwrite) {
      rec.calls.push(`upload ${path} ${bytes.byteLength}`);
      rec.overwrites.push(overwrite);
    },
    async stat(path) {
      rec.calls.push(`stat ${path}`);
      return undefined;
    },
    async mkdir(path) {
      rec.calls.push(`mkdir ${path}`);
    },
    async remove(path) {
      rec.calls.push(`remove ${path}`);
    },
    async rename(from, to) {
      rec.calls.push(`rename ${from} ${to}`);
    },
    async close() {
      rec.closed += 1;
    },
    ...transport,
  };
  const deps: Deps = {
    async readCredential(_ctx, ref) {
      rec.reads.push(ref.name);
      return ref.name === "key"
        ? { secret: FAKE_PEM }
        : { username: "alice", secret: FAKE_LOGIN };
    },
    async connect(options) {
      rec.connects.push(options);
      return fake;
    },
    ...overrides,
  };
  return { deps, rec };
}

const base: SftpInput = {
  host: "files.example.com",
  credential: { name: "cred" },
  hostKeySha256: HEX,
  action: "list",
  path: "/in",
};

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof FunctionError, String(error));
    return String((error as FunctionError & { errorCode?: string }).errorCode ?? "");
  }
  throw new Error("expected a FunctionError");
}

describe("input checks", () => {
  const bad: Array<[string, Partial<SftpInput>, string]> = [
    ["an unknown action", { action: "download" as never }, "SFTP_INPUT_INVALID"],
    ["a directory upload", { action: "upload", path: "/out/", text: "x" }, "SFTP_INPUT_INVALID"],
    ["a host with a slash", { host: "a/b" }, "SFTP_INPUT_INVALID"],
    ["an empty host", { host: "" }, "SFTP_INPUT_INVALID"],
    ["a port above 65535", { port: 70000 }, "SFTP_INPUT_INVALID"],
    ["a port that is not whole", { port: 22.5 }, "SFTP_INPUT_INVALID"],
    ["an unknown protocol", { protocol: "scp" as never }, "SFTP_INPUT_INVALID"],
    ["no credential", { credential: null }, "SFTP_CREDENTIAL_MISSING"],
    ["an empty path", { path: "" }, "SFTP_INPUT_INVALID"],
    ["a path with a NUL", { path: "/a\0b" }, "SFTP_INPUT_INVALID"],
    ["a rename without newPath", { action: "rename" }, "SFTP_INPUT_INVALID"],
    ["an upload with no text", { action: "upload", path: "/x.txt" }, "SFTP_INPUT_INVALID"],
    ["sftp with no host key and no skip", { hostKeySha256: undefined }, "SFTP_HOST_KEY_REQUIRED"],
  ];

  for (const [label, patch, expected] of bad) {
    it(`rejects ${label} before it reads a credential or connects`, async () => {
      const { deps, rec } = makeDeps();
      assert.equal(await code(run({ ...base, ...patch }, ctx, deps)), expected);
      assert.deepEqual(rec.reads, []);
      assert.equal(rec.connects.length, 0);
    });
  }

  for (const protocol of ["ftp", "ftps"] as const) {
    it(`rejects an SSH pin on ${protocol} before reading credentials`, async () => {
      const { deps, rec } = makeDeps();
      for (const insecureSkipHostKeyCheck of [true, false]) {
        assert.equal(await code(run({ ...base, protocol, insecureSkipHostKeyCheck }, ctx, deps)), "SFTP_INPUT_INVALID");
      }
      assert.deepEqual(rec.reads, []);
      assert.deepEqual(rec.connects, []);
    });
  }

  it("does not ask for a host key on ftp and ftps", async () => {
    for (const protocol of ["ftp", "ftps"] as const) {
      const { deps } = makeDeps();
      await run({ ...base, protocol, hostKeySha256: undefined }, ctx, deps);
    }
  });

  it("lets insecureSkipHostKeyCheck stand in for the fingerprint", async () => {
    const { deps, rec } = makeDeps();
    await run(
      { ...base, hostKeySha256: undefined, insecureSkipHostKeyCheck: true },
      ctx,
      deps,
    );
    assert.equal(rec.connects[0]?.insecureSkipHostKeyCheck, true);
  });
});

describe("connecting", () => {
  it("uses the default port of each protocol and the credential login", async () => {
    const ports: Record<string, number> = { sftp: 22, ftp: 21, ftps: 21 };
    for (const protocol of ["sftp", "ftp", "ftps"] as const) {
      const { deps, rec } = makeDeps();
      await run({ ...base, protocol, hostKeySha256: protocol === "sftp" ? HEX : undefined }, ctx, deps);
      assert.equal(rec.connects[0]?.port, ports[protocol]);
      assert.equal(rec.connects[0]?.username, "alice");
      assert.equal(rec.connects[0]?.password, FAKE_LOGIN);
    }
  });

  it("hands an IPv6 host to the transport without brackets", async () => {
    const { deps, rec } = makeDeps();
    await run({ ...base, host: "[2001:db8::1]" }, ctx, deps);
    assert.equal(rec.connects[0]?.host, "2001:db8::1");
  });

  for (const host of ["2001:db8::1", "::1", "::ffff:192.0.2.1"]) {
    it(`accepts the bare IPv6 address ${host}`, async () => {
      const { deps, rec } = makeDeps();
      await run({ ...base, host }, ctx, deps);
      assert.equal(rec.connects[0]?.host, host);
    });
  }

  for (const host of ["files.example.com:22", "a:b", "x::y", "::1/64"]) {
    it(`rejects the host ${host}`, async () => {
      const { deps } = makeDeps();
      assert.equal(await code(run({ ...base, host }, ctx, deps)), "SFTP_INPUT_INVALID");
    });
  }

  it("keeps a port the caller sets", async () => {
    const { deps, rec } = makeDeps();
    await run({ ...base, port: 2222 }, ctx, deps);
    assert.equal(rec.connects[0]?.port, 2222);
  });

  it("passes the key and uses the password as its passphrase for sftp", async () => {
    const { deps, rec } = makeDeps();
    await run({ ...base, privateKey: { name: "key" } }, ctx, deps);
    assert.equal(rec.connects[0]?.privateKey, FAKE_PEM);
    assert.equal(rec.connects[0]?.password, FAKE_LOGIN);
  });

  it("refuses a private key for ftp", async () => {
    const { deps } = makeDeps();
    assert.equal(
      await code(run({ ...base, protocol: "ftp", hostKeySha256: undefined, privateKey: { name: "key" } }, ctx, deps)),
      "SFTP_INPUT_INVALID",
    );
  });

  it("needs a Credential asset with a user name", async () => {
    const { deps } = makeDeps({
      readCredential: async () => ({ secret: FAKE_LOGIN }),
    });
    assert.equal(await code(run(base, ctx, deps)), "SFTP_CREDENTIAL_INVALID");
  });
});

describe("actions", () => {
  it("lists a folder and sorts the entries by name", async () => {
    const { deps, rec } = makeDeps();
    const out = await run(base, ctx, deps);
    assert.deepEqual(rec.calls, ["list /in"]);
    assert.deepEqual(out.entries?.map((e) => e.name), ["a", "b.txt"]);
    assert.equal(out.action, "list");
    assert.equal(out.path, "/in");
  });

  it("uploads text as UTF-8 to the given path", async () => {
    const { deps, rec } = makeDeps();
    const out = await run({ ...base, action: "upload", path: "/out/a.txt", text: "héllo" }, ctx, deps);
    assert.deepEqual(rec.calls, ["upload /out/a.txt 6"]);
    assert.deepEqual(out, { action: "upload", path: "/out/a.txt", size: 6 });
  });

  it("refuses to upload text to a folder path", async () => {
    const { deps } = makeDeps();
    assert.equal(
      await code(run({ ...base, action: "upload", path: "/out/", text: "x" }, ctx, deps)),
      "SFTP_INPUT_INVALID",
    );
  });

  it("deletes a file", async () => {
    const { deps, rec } = makeDeps();
    const out = await run({ ...base, action: "delete", path: "/in/old.txt" }, ctx, deps);
    assert.deepEqual(rec.calls, ["remove /in/old.txt"]);
    assert.deepEqual(out, { action: "delete", path: "/in/old.txt" });
  });

  it("renames a file", async () => {
    const { deps, rec } = makeDeps();
    const out = await run(
      { ...base, action: "rename", path: "/in/a.txt", newPath: "/done/a.txt" },
      ctx,
      deps,
    );
    assert.deepEqual(rec.calls, ["rename /in/a.txt /done/a.txt"]);
    assert.deepEqual(out, { action: "rename", path: "/in/a.txt", newPath: "/done/a.txt" });
  });

  for (const action of ["chmod", "download"]) {
    it(`refuses the action ${action}, which this node does not offer`, async () => {
      const { deps } = makeDeps();
      assert.equal(
        await code(run({ ...base, action: action as never }, ctx, deps)),
        "SFTP_INPUT_INVALID",
      );
    });
  }
});

describe("failures", () => {
  it("closes the connection after success and after failure", async () => {
    const ok = makeDeps();
    await run(base, ctx, ok.deps);
    assert.equal(ok.rec.closed, 1);
    const bad = makeDeps({}, {
      async list() {
        throw new Error("boom");
      },
    });
    await assert.rejects(run(base, ctx, bad.deps));
    assert.equal(bad.rec.closed, 1);
  });

  it("maps an authentication failure to SFTP_AUTH_FAILED", async () => {
    const { deps } = makeDeps({
      connect: async () => {
        throw Object.assign(new Error("All configured authentication methods failed"), {
          level: "client-authentication",
        });
      },
    });
    assert.equal(await code(run(base, ctx, deps)), "SFTP_AUTH_FAILED");
  });

  it("does not read an SSH disconnect reason as an SFTP status", async () => {
    for (const [message, expected] of [
      ["Too many authentication failures", "SFTP_AUTH_FAILED"],
      ["Protocol error", "SFTP_FAILED"],
    ] as const) {
      for (const reason of [2, 3, 4]) {
        const { deps } = makeDeps({
          connect: async () => {
            throw Object.assign(new Error(message), { code: reason, level: "client-disconnect" });
          },
        });
        assert.equal(await code(run(base, ctx, deps)), expected, `${message} with reason ${reason}`);
      }
    }
  });

  it("uses the FTP status before guessing from the path in the error message", async () => {
    const { deps } = makeDeps({}, {
      async remove(path) { throw Object.assign(new Error(`550 ${path}: No such file`), { code: 550 }); },
    });
    for (const path of ["/timeout.csv", "/session reuse.csv"]) {
      const input = { ...base, protocol: "ftp", hostKeySha256: undefined, action: "delete", path } as const;
      assert.equal(await code(run(input, ctx, deps)), "SFTP_NOT_FOUND_OR_DENIED");
    }
  });

  it("maps an FTP 530 to SFTP_AUTH_FAILED", async () => {
    const { deps } = makeDeps({
      connect: async () => {
        throw Object.assign(new Error("530 Login incorrect"), { code: 530 });
      },
    });
    assert.equal(await code(run({ ...base, protocol: "ftp", hostKeySha256: undefined }, ctx, deps)), "SFTP_AUTH_FAILED");
  });

  it("explains an FTPS server that requires TLS session reuse", async () => {
    const { deps } = makeDeps({
      connect: async () => {
        throw Object.assign(
          new Error("425 Cannot secure data connection - TLS session resumption required."),
          { code: 425 },
        );
      },
    });
    assert.equal(
      await code(run({ ...base, protocol: "ftps", hostKeySha256: undefined }, ctx, deps)),
      "SFTP_TLS_SESSION_REUSE",
    );
  });

  it("maps an unreachable host to SFTP_CONNECT_FAILED", async () => {
    const { deps } = makeDeps({
      connect: async () => {
        throw Object.assign(new Error("getaddrinfo ENOTFOUND files.example.com"), {
          code: "ENOTFOUND",
        });
      },
    });
    assert.equal(await code(run(base, ctx, deps)), "SFTP_CONNECT_FAILED");
  });

  it("explains the generic SFTP failure status", async () => {
    const { deps } = makeDeps({}, {
      async rename() {
        throw Object.assign(new Error("Failure"), { code: 4 });
      },
    });
    const input: SftpInput = { ...base, action: "rename", path: "/a", newPath: "/b" };
    assert.equal(await code(run(input, ctx, deps)), "SFTP_REFUSED");
  });

  it("keeps a host key mismatch code from the transport", async () => {
    const { deps } = makeDeps({
      connect: async () => {
        throw new TransportError("HOST_KEY_MISMATCH", "the server host key SHA-256 is abcd");
      },
    });
    assert.equal(await code(run(base, ctx, deps)), "SFTP_HOST_KEY_MISMATCH");
  });

  it("maps a missing remote file to SFTP_NOT_FOUND_OR_DENIED", async () => {
    const { deps } = makeDeps({}, {
      async remove() {
        throw Object.assign(new Error("No such file"), { code: 2 });
      },
    });
    assert.equal(
      await code(run({ ...base, action: "delete", path: "/nope" }, ctx, deps)),
      "SFTP_NOT_FOUND_OR_DENIED",
    );
  });

  it("never lets the password or the key into an error message", async () => {
    const { deps } = makeDeps({}, {
      async list() {
        throw new Error(`denied for alice with ${FAKE_LOGIN} and ${FAKE_PEM}`);
      },
    });
    let message = "";
    try {
      await run({ ...base, privateKey: { name: "key" } }, ctx, deps);
    } catch (error) {
      message = (error as Error).message;
    }
    assert.ok(message.length > 0);
    assert.ok(!message.includes(FAKE_LOGIN), message);
    assert.ok(!message.includes(FAKE_PEM), message);
  });

  it("gives up on an action that never finishes and closes the connection", async () => {
    const { deps, rec } = makeDeps(
      { deadlineMs: 20 },
      { list: () => new Promise<never>(() => {}) },
    );
    assert.equal(await code(run(base, ctx, deps)), "SFTP_TIMEOUT");
    assert.equal(rec.closed, 1);
  });

  it("removes the temporary file of a stalled upload over a second connection after the deadline", async () => {
    const order: string[] = [];
    const first = makeDeps(
      {},
      {
        upload: () => new Promise<never>(() => {}),
        close: async () => {
          order.push("close first");
        },
      },
    );
    const stalled = await first.deps.connect({} as ConnectOptions);
    stalled.inFlightTemp = "/in/.a.txt.0123456789ab.part";
    const cleaner = makeDeps(
      {},
      {
        remove: async (path) => {
          order.push(`remove ${path}`);
        },
        close: async () => {
          order.push("close cleaner");
        },
      },
    );
    const cleanerTransport = await cleaner.deps.connect({} as ConnectOptions);
    const transports = [stalled, cleanerTransport];
    const deps: Deps = {
      ...first.deps,
      deadlineMs: 20,
      connect: async () => transports.shift() as Transport,
    };
    const upload: SftpInput = { ...base, action: "upload", path: "/in/a.txt", text: "x" };
    assert.equal(await code(run(upload, ctx, deps)), "SFTP_TIMEOUT");
    assert.deepEqual(order, ["close first", "remove /in/.a.txt.0123456789ab.part", "close cleaner"]);
  });

  it("retries a failed partial upload cleanup after a disconnect before the deadline", async () => {
    let progress: (() => void) | undefined;
    let partial = "";
    const client = {
      trackProgress(handler?: () => void) { progress = handler; },
      async uploadFrom(_source: unknown, path: string) {
        partial = path;
        progress?.();
        throw new Error("socket closed");
      },
      async remove() { throw new Error("client closed"); },
      close() {},
    };
    const first = new FtpTransport(client as unknown as Client);
    const cleaner = makeDeps();
    const { deps } = makeDeps({
      connect: async (options) => partial ? cleaner.deps.connect(options) : first,
    });
    const input = { ...base, protocol: "ftp", hostKeySha256: undefined, action: "upload", text: "test" } as const;
    assert.equal(await code(run(input, ctx, deps)), "SFTP_FAILED");
    assert.match(partial, /[.]part$/);
    assert.deepEqual(cleaner.rec.calls, [`remove ${partial}`]);
    assert.equal(cleaner.rec.closed, 1);
  });

  it("keeps the first error when a second connection can put the old file back after a disconnect", async () => {
    const swap = { path: "/in/a.txt", backup: "/in/.a.txt.0123456789ab.bak" };
    const first = makeDeps({}, {
      async upload() {
        throw new TransportError("RESTORE_FAILED", `it is at ${swap.backup}`, { cause: new Error("socket closed") });
      },
    });
    const lost = await first.deps.connect({} as ConnectOptions);
    lost.inFlightTemp = "/in/.a.txt.0123456789ab.part";
    lost.openSwap = swap;
    const cleaner = makeDeps({}, {
      async stat(path) {
        cleaner.rec.calls.push(`stat ${path}`);
        return path === lost.inFlightTemp ? { name: "", path, type: "file", size: 1, modifiedAt: "" } : undefined;
      },
    });
    const transports = [lost, await cleaner.deps.connect({} as ConnectOptions)];
    const deps: Deps = { ...first.deps, connect: async () => transports.shift() as Transport };
    const input: SftpInput = { ...base, action: "upload", path: swap.path, text: "x" };
    await assert.rejects(run(input, ctx, deps), { message: "socket closed", errorCode: "SFTP_FAILED" });
    assert.deepEqual(cleaner.rec.calls, [
      `stat ${lost.inFlightTemp}`,
      `stat ${swap.path}`,
      `rename ${swap.backup} ${swap.path}`,
      `remove ${lost.inFlightTemp}`,
    ]);
  });

  const TIMED_OUT = "SFTP_TIMEOUT";
  const swapCases = [
    { stall: "last rename", second: "works", code: TIMED_OUT, left: ["/in/a.txt=old"] },
    { stall: "last rename", second: "cannot connect", code: "SFTP_RESTORE_FAILED", left: ["BACKUP=old", "TEMP=new"] },
    { stall: "backup removal", second: "works", code: TIMED_OUT, left: ["/in/a.txt=new"] },
    { stall: "backup removal", second: "cannot connect", code: TIMED_OUT, left: ["/in/a.txt=new", "BACKUP=old"] },
  ];
  for (const protocol of ["ftp", "ftps"] as const) {
    for (const { stall, second, code: expected, left } of swapCases) {
      it(`settles a swap over ${protocol} when the ${stall} stalls and the second connection ${second}`, async () => {
        const files = new Map([["/in/a.txt", "old"]]);
        const clientOf = (stalls: boolean) => {
          let swaps = 0;
          let failPending: ((error: Error) => void) | undefined;
          const pending = () => new Promise<never>((_, reject) => { failPending = reject; });
          let closed = false;
          const checkOpen = () => {
            if (closed) throw new Error("client is closed");
          };
          return new FtpTransport({
            ftp: {},
            async list() {
              checkOpen();
              return [...files.keys()].map((path) => ({ name: path.slice(4), type: FileType.File, size: 3 }));
            },
            async uploadFrom(_source: unknown, path: string) {
              checkOpen();
              files.set(path, "new");
            },
            async remove(path: string) {
              checkOpen();
              if (stalls && stall === "backup removal" && path.endsWith(".bak")) return pending();
              if (!files.delete(path)) throw Object.assign(new Error("No such file"), { code: 550 });
            },
            async rename(from: string, to: string) {
              checkOpen();
              if (stalls && stall === "last rename" && from.endsWith(".part") && (swaps += 1) === 2) return pending();
              if (files.has(to)) throw Object.assign(new Error("File exists"), { code: 550 });
              files.set(to, files.get(from) ?? "");
              files.delete(from);
            },
            close() {
              closed = true;
              failPending?.(new Error("User closed client during task"));
            },
          } as unknown as Client);
        };
        const transports = [clientOf(true), ...(second === "works" ? [clientOf(false)] : [])];
        const { deps } = makeDeps({
          deadlineMs: 50,
          cleanupMs: 50,
          connect: async (_options, signal) => {
            const next = transports.shift();
            if (!next) throw new Error("connection refused");
            signal?.addEventListener("abort", () => void next.close(), { once: true });
            return next;
          },
        });
        const input: SftpInput = { ...base, protocol, hostKeySha256: undefined, action: "upload", path: "/in/a.txt", text: "new" };
        const failed = await run(input, ctx, deps).catch((error: FunctionError & { errorCode: string }) => error);
        assert.ok(failed instanceof FunctionError);
        assert.equal(failed.errorCode, expected);
        const shape = ([path, text]: [string, string]) =>
          `${path.replace(/^.*[.]bak$/, "BACKUP").replace(/^.*[.]part$/, "TEMP")}=${text}`;
        assert.deepEqual([...files].map(shape).sort(), left);
        if (second === "works") {
          assert.doesNotMatch(failed.message, /\.bak/);
        } else {
          const backup = [...files.keys()].find((path) => path.endsWith(".bak"));
          assert.ok(backup && failed.message.endsWith(backup), failed.message);
        }
      });
    }
  }

  it("gives up on the cleanup after its own deadline and closes a late connection", async () => {
    const stalled = makeDeps({}, { list: () => new Promise<never>(() => {}) });
    const transport = await stalled.deps.connect({} as ConnectOptions);
    transport.inFlightTemp = "/in/.a.txt.0123456789ab.part";
    const late = makeDeps();
    const lateTransport = await late.deps.connect({} as ConnectOptions);
    const transports = [transport];
    const deps: Deps = {
      ...stalled.deps,
      deadlineMs: 10,
      cleanupMs: 10,
      connect: async () =>
        transports.length > 0
          ? (transports.shift() as Transport)
          : new Promise((resolve) => setTimeout(() => resolve(lateTransport), 40)),
    };
    assert.equal(await code(run(base, ctx, deps)), "SFTP_TIMEOUT");
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(late.rec.closed, 1);
    assert.ok(!late.rec.calls.some((call) => call.startsWith("remove")));
  });

  it("closes the cleanup connection when its remove never finishes", async () => {
    const stalled = makeDeps({}, { list: () => new Promise<never>(() => {}) });
    const transport = await stalled.deps.connect({} as ConnectOptions);
    transport.inFlightTemp = "/in/.a.txt.0123456789ab.part";
    const cleaner = makeDeps({}, { remove: () => new Promise<never>(() => {}) });
    const cleanerTransport = await cleaner.deps.connect({} as ConnectOptions);
    const transports = [transport, cleanerTransport];
    const deps: Deps = {
      ...stalled.deps,
      deadlineMs: 10,
      cleanupMs: 10,
      connect: async () => transports.shift() as Transport,
    };
    assert.equal(await code(run(base, ctx, deps)), "SFTP_TIMEOUT");
    assert.equal(cleaner.rec.closed, 1);
  });

  it("closes a connection that opens after the deadline", async () => {
    const late = makeDeps();
    let pending: AbortSignal | undefined;
    const opened = await late.deps.connect({} as ConnectOptions);
    const deps: Deps = {
      ...late.deps,
      deadlineMs: 10,
      connect: (_options, signal) => {
        pending = signal;
        return new Promise((resolve) => setTimeout(() => resolve(opened), 40));
      },
    };
    assert.equal(await code(run(base, ctx, deps)), "SFTP_TIMEOUT");
    assert.ok(pending?.aborted);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(late.rec.closed, 1);
  });

  it("passes a FunctionError through unchanged", async () => {
    const { deps } = makeDeps({
      readCredential: async () => {
        throw new FunctionError("custom", { errorCode: "X" });
      },
    });
    assert.equal(await code(run(base, ctx, deps)), "X");
  });
});

describe("helpers", () => {
  it("normalizes a fingerprint from hex, from base64 and from the ssh-keygen form", () => {
    const bytes = Buffer.from(HEX, "hex");
    const b64 = bytes.toString("base64").replace(/=+$/, "");
    assert.equal(normalizeFingerprint(HEX), HEX);
    assert.equal(normalizeFingerprint(HEX.toUpperCase()), HEX);
    assert.equal(normalizeFingerprint(`SHA256:${b64}`), HEX);
    assert.equal(normalizeFingerprint(b64), HEX);
    assert.equal(normalizeFingerprint("not a fingerprint"), undefined);
    assert.equal(normalizeFingerprint("ab".repeat(31)), undefined);
  });

  it("tells an IP literal from a host name", () => {
    assert.equal(isIpLiteral("127.0.0.1"), true);
    assert.equal(isIpLiteral("2001:db8::1"), true);
    assert.equal(isIpLiteral("files.example.com"), false);
    assert.equal(isIpLiteral("host-1.example.com"), false);
  });

  it("joins paths with a single slash", () => {
    assert.equal(joinPath("/a", "b"), "/a/b");
    assert.equal(joinPath("/a/", "b"), "/a/b");
  });
});

function credentialWith(text: string, withUser = true) {
  return { ...(withUser ? { username: "alice" } : {}), ["secret"]: text };
}

const setEnv = (name: string, value: string) => {
  process.env[name] = value;
};
const LOCAL_PASS = ["pw", "local"].join("-");
const LOCAL_PEM = ["-----BEGIN", "TEST", "KEY-----"].join(" ");

describe("pinning", () => {
  const fixed = {
    hostKeySha256: HEX,
    insecureSkipHostKeyCheck: true,
  };

  it("refuses a host key pin together with the skip flag before it reads a credential", async () => {
    const { deps, rec } = makeDeps();
    assert.equal(await code(run({ ...base, ...fixed }, ctx, deps)), "SFTP_HOST_KEY_CONFLICT");
    assert.deepEqual(rec.reads, []);
    assert.equal(rec.connects.length, 0);
  });

  it("refuses a certificate pin together with the skip flag", async () => {
    const { deps } = makeDeps();
    const input = {
      ...base,
      protocol: "ftps",
      hostKeySha256: undefined,
      tlsCertSha256: HEX,
      insecureSkipHostKeyCheck: true,
    } satisfies SftpInput;
    assert.equal(await code(run(input, ctx, deps)), "SFTP_HOST_KEY_CONFLICT");
  });

  for (const protocol of ["sftp", "ftp"] as const) {
    it(`refuses a certificate pin for ${protocol}`, async () => {
      const { deps } = makeDeps();
      const input = { ...base, protocol, tlsCertSha256: HEX } satisfies SftpInput;
      assert.equal(await code(run(input, ctx, deps)), "SFTP_INPUT_INVALID");
    });
  }

  it("refuses a certificate pin that is not a SHA-256 fingerprint", async () => {
    const { deps, rec } = makeDeps();
    const input = {
      ...base,
      protocol: "ftps",
      hostKeySha256: undefined,
      tlsCertSha256: "not-a-fingerprint",
    } satisfies SftpInput;
    assert.equal(await code(run(input, ctx, deps)), "SFTP_TLS_CERT_INVALID");
    assert.deepEqual(rec.reads, []);
  });

  it("hands an ftps certificate pin to the transport as lowercase hex", async () => {
    const { deps, rec } = makeDeps();
    const input = {
      ...base,
      protocol: "ftps",
      hostKeySha256: undefined,
      tlsCertSha256: `SHA256:${Buffer.from(HEX, "hex").toString("base64")}`,
    } satisfies SftpInput;
    await run(input, ctx, deps);
    assert.equal(rec.connects[0]?.tlsCertSha256, HEX);
  });
});

describe("overwrite", () => {
  for (const protocol of ["ftp", "ftps"] as const) {
    it(`refuses overwrite false over ${protocol}, where a rename can replace a file`, async () => {
      const { deps, rec } = makeDeps();
      const input: SftpInput = { ...base, protocol, hostKeySha256: undefined, action: "upload", path: "/in/a.txt", text: "x", overwrite: false };
      assert.equal(await code(run(input, ctx, deps)), "SFTP_INPUT_INVALID");
      assert.deepEqual(rec.connects, []);
    });
  }

  const text: SftpInput = { ...base, action: "upload", path: "/out/a.txt", text: "hi" };

  it("replaces a file by default", async () => {
    const { deps, rec } = makeDeps();
    await run(text, ctx, deps);
    assert.deepEqual(rec.overwrites, [true]);
  });

  it("passes overwrite false to the transport", async () => {
    const { deps, rec } = makeDeps();
    await run({ ...text, overwrite: false }, ctx, deps);
    assert.deepEqual(rec.overwrites, [false]);
  });

  it("reports SFTP_TARGET_EXISTS when the transport finds the target", async () => {
    const { deps } = makeDeps({}, {
      async upload() {
        throw new TransportError("TARGET_EXISTS", "/out/a.txt already exists");
      },
    });
    assert.equal(await code(run({ ...text, overwrite: false }, ctx, deps)), "SFTP_TARGET_EXISTS");
  });
});

describe("mkdir, exists, filter and timeout", () => {
  it("creates a folder and reports its path", async () => {
    const { deps, rec } = makeDeps();
    const out = await run({ ...base, action: "mkdir", path: "/a/b" }, ctx, deps);
    assert.deepEqual(rec.calls, ["mkdir /a/b"]);
    assert.deepEqual(out, { action: "mkdir", path: "/a/b" });
  });

  it("says a missing path does not exist", async () => {
    const { deps } = makeDeps();
    const out = await run({ ...base, action: "exists", path: "/nope" }, ctx, deps);
    assert.deepEqual(out, { action: "exists", path: "/nope", exists: false });
  });

  it("says what is at a path that exists", async () => {
    const entry: Entry = { name: "a.txt", path: "/in/a.txt", type: "file", size: 3, modifiedAt: "" };
    const { deps } = makeDeps({}, { stat: async () => entry });
    const out = await run({ ...base, action: "exists", path: "/in/a.txt" }, ctx, deps);
    assert.deepEqual(out, { action: "exists", path: "/in/a.txt", exists: true, type: "file" });
  });

  it("filters a list by entry name with * and ?, ignoring case", async () => {
    const { deps } = makeDeps();
    const names = async (filter: string) =>
      (await run({ ...base, filter }, ctx, deps)).entries?.map((e) => e.name);
    assert.deepEqual(await names("*.TXT"), ["b.txt"]);
    assert.deepEqual(await names("?"), ["a"]);
    assert.deepEqual(await names("*"), ["a", "b.txt"]);
    assert.deepEqual(await names("[a].*"), []);
    assert.deepEqual(await names(""), ["a", "b.txt"]);
  });

  it("matches wildcard characters in file names and counts Unicode code points", () => {
    assert.ok(globMatch("*", "*draft.csv"));
    assert.ok(globMatch("*.csv", "*draft.csv"));
    assert.ok(globMatch("?.csv", "😀.csv"));
    assert.ok(!globMatch("?.csv", "😀a.csv"));
  });

  it("refuses a timeout outside 1 to 3600 seconds", async () => {
    for (const timeoutSeconds of [0, 3601, 1.5]) {
      const { deps } = makeDeps();
      assert.equal(await code(run({ ...base, timeoutSeconds }, ctx, deps)), "SFTP_INPUT_INVALID");
    }
  });

  it("uses timeoutSeconds as the deadline of the whole action", { timeout: 8000 }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { deps, rec } = makeDeps({}, { list: () => new Promise<never>(() => {}) });
    let settled = false;
    const outcome = code(run({ ...base, timeoutSeconds: 2 }, ctx, deps)).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1999);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false, "still waiting one millisecond before the deadline");
    t.mock.timers.tick(1);
    assert.equal(await outcome, "SFTP_TIMEOUT");
    assert.equal(rec.closed, 1);
  });
});

describe("explaining failures", () => {
  const failing = (message: string, extra: object = {}) =>
    makeDeps({
      readCredential: async () => {
        throw Object.assign(new Error(message), extra);
      },
    });

  it("says a 401 on an asset read is a permission problem and names no internal path", async () => {
    const { deps } = failing('could not read asset "sftp-login" (401)');
    let error: Error | undefined;
    try {
      await run(base, ctx, deps);
    } catch (caught) {
      error = caught as Error;
    }
    assert.equal((error as { errorCode?: string }).errorCode, "SFTP_ASSET_DENIED");
    assert.match(error?.message ?? "", /sftp-login/);
    assert.match(error?.message ?? "", /permission/i);
    assert.match(error?.message ?? "", /401/);
    assert.doesNotMatch(error?.message ?? "", /orchestrator_|odata|https?:/);
  });

  const EXPOSE_HINT =
    'check that "Expose value to API" is on for the asset and that the user of the job can view assets in the folder';
  const SLASH_HINT =
    'a name that holds "/" is not found on this route even when the asset exists, so rename the asset';
  const DENIED =
    "the platform answered HTTP 403, so the robot token or its permission to use assets is the problem, not the server you connect to";

  async function messageOf(promise: Promise<unknown>): Promise<string> {
    try {
      await promise;
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error("expected a FunctionError");
  }

  it("makes no restricted token claim on a 401", async () => {
    const { deps } = failing('could not read asset "sftp-login" (401)');
    const message = await messageOf(run(base, ctx, deps));
    assert.equal(
      message,
      'could not read asset "sftp-login": the platform answered HTTP 401, so the robot token or its permission to use assets is the problem, not the server you connect to.',
    );
  });

  it("makes no restricted token claim on a 403", async () => {
    const { deps } = failing('could not read asset "sftp-login" (403)');
    const message = await messageOf(run(base, ctx, deps));
    assert.equal(message, `could not read asset "sftp-login": ${DENIED}.`);
    assert.equal(await code(run(base, ctx, deps)), "SFTP_ASSET_DENIED");
  });

  it("keeps the Expose value to API hint on a 403", async () => {
    const { deps } = failing(`could not read asset "sftp-login" (403); ${EXPOSE_HINT}`);
    const message = await messageOf(run(base, ctx, deps));
    assert.equal(message, `could not read asset "sftp-login": ${DENIED}; ${EXPOSE_HINT}.`);
    assert.equal(await code(run(base, ctx, deps)), "SFTP_ASSET_DENIED");
  });

  it("keeps the hint when the asset name is long", async () => {
    const name = "a".repeat(200);
    const { deps } = failing(`could not read asset "${name}" (403); ${EXPOSE_HINT}`);
    const message = await messageOf(run(base, ctx, deps));
    assert.ok(message.includes(name), "the asset name stays");
    assert.ok(message.endsWith(`${EXPOSE_HINT}.`), message);
  });

  it("says a 404 on an asset read means the asset is missing", async () => {
    const { deps } = failing('could not read asset "sftp-login" (404)');
    assert.equal(await code(run(base, ctx, deps)), "SFTP_ASSET_NOT_FOUND");
    assert.equal(
      await messageOf(run(base, ctx, deps)),
      'asset "sftp-login" was not found (HTTP 404). Check the name and the folder path.',
    );
  });

  it("keeps the slash hint on a 404 even when the asset name is long", async () => {
    const name = `${"a".repeat(200)}/b`;
    const { deps } = failing(`could not read asset "${name}" (404); ${SLASH_HINT}`);
    const message = await messageOf(run(base, ctx, deps));
    assert.equal(await code(run(base, ctx, deps)), "SFTP_ASSET_NOT_FOUND");
    assert.ok(message.endsWith(`${SLASH_HINT}.`), message);
  });

  it("keeps the server message when the login is refused", async () => {
    const { deps } = makeDeps({
      connect: async () => {
        throw Object.assign(new Error("530 Login incorrect for alice"), { code: 530 });
      },
    });
    let message = "";
    try {
      await run({ ...base, protocol: "ftp", hostKeySha256: undefined }, ctx, deps);
    } catch (error) {
      message = (error as Error).message;
    }
    assert.match(message, /Login incorrect/);
  });

  it("does not say the target exists when the server only answers with status 4", async () => {
    const { deps } = makeDeps({}, {
      async rename() {
        throw Object.assign(new Error("Failure"), { code: 4 });
      },
    });
    let message = "";
    try {
      await run({ ...base, action: "rename", path: "/a", newPath: "/b" }, ctx, deps);
    } catch (error) {
      message = (error as Error).message;
    }
    assert.doesNotMatch(message, /already exists/);
    assert.match(message, /Failure/);
  });

  it("says the target exists when a refused rename finds one there", async () => {
    const entry: Entry = { name: "b", path: "/b", type: "file", size: 1, modifiedAt: "" };
    const { deps } = makeDeps({}, {
      async rename() {
        throw Object.assign(new Error("Failure"), { code: 4 });
      },
      stat: async (path) => (path === "/a" || path === "/b" ? entry : undefined),
    });
    const input: SftpInput = { ...base, action: "rename", path: "/a", newPath: "/b" };
    assert.equal(await code(run(input, ctx, deps)), "SFTP_TARGET_EXISTS");
  });

  it("does not say the target exists when the source is missing", async () => {
    const entry: Entry = { name: "b", path: "/b", type: "file", size: 1, modifiedAt: "" };
    const { deps } = makeDeps({}, {
      async rename() {
        throw Object.assign(new Error("No such file"), { code: 550 });
      },
      stat: async (path) => (path === "/b" ? entry : undefined),
    });
    const input: SftpInput = { ...base, action: "rename", path: "/a", newPath: "/b" };
    assert.equal(await code(run(input, ctx, deps)), "SFTP_NOT_FOUND_OR_DENIED");
  });

  it("keeps the whole backup path when the old file could not be put back", async () => {
    const backup = `/in/${"d".repeat(250)}/.a.txt.0123456789ab.bak`;
    const { deps } = makeDeps({}, {
      async upload() {
        throw new TransportError("RESTORE_FAILED", `the upload failed and the old file could not be put back, it is at ${backup}`);
      },
    });
    const message = await messageOf(run({ ...base, action: "upload", path: "/in/a.txt", text: "x" }, ctx, deps));
    assert.ok(message.endsWith(backup), message);
  });

  for (const status of [2, 4]) {
    it(`says a list on a file is not a folder, not that it was missing (status ${status})`, async () => {
      const entry: Entry = { name: "f", path: "/f", type: "file", size: 1, modifiedAt: "" };
      const { deps } = makeDeps({}, {
        async list() {
          throw Object.assign(new Error("No such file"), { code: status });
        },
        stat: async () => entry,
      });
      assert.equal(await code(run({ ...base, path: "/f" }, ctx, deps)), "SFTP_NOT_A_DIRECTORY");
    });
  }

  it("keeps not-found for a list on a path that is really missing", async () => {
    const { deps } = makeDeps({}, {
      async list() {
        throw Object.assign(new Error("No such file"), { code: 2 });
      },
    });
    assert.equal(await code(run({ ...base, path: "/gone" }, ctx, deps)), "SFTP_NOT_FOUND_OR_DENIED");
  });

  it("does not garble a message that holds a short password inside a word", async () => {
    const { deps } = makeDeps({
      readCredential: async () => credentialWith("ab"),
      connect: async () => {
        throw new Error("the table ab is not readable");
      },
    });
    let message = "";
    try {
      await run(base, ctx, deps);
    } catch (error) {
      message = (error as Error).message;
    }
    assert.match(message, /table/);
    assert.doesNotMatch(message, /\bab\b/);
  });
});

describe("local runs", () => {
  const names = ["MAESTRO_LOCAL_SFTP_USERNAME", "MAESTRO_LOCAL_SFTP_PASSWORD", "MAESTRO_LOCAL_SFTP_PRIVATE_KEY"];
  const saved = names.map((name) => process.env[name]);
  const restore = () =>
    names.forEach((name, index) => {
      const value = saved[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  const local = { platform: null, robot: null } as unknown as FunctionContext;

  it("reads the login from MAESTRO_LOCAL_SFTP_* when there is no platform", async () => {
    setEnv("MAESTRO_LOCAL_SFTP_USERNAME", "alice");
    setEnv("MAESTRO_LOCAL_SFTP_PASSWORD", LOCAL_PASS);
    try {
      assert.deepEqual(
        await defaultDeps.readCredential(local, { name: "x" }, "login"),
        credentialWith(LOCAL_PASS),
      );
    } finally {
      restore();
    }
  });

  it("accepts an empty local password when there is a user name", async () => {
    setEnv("MAESTRO_LOCAL_SFTP_USERNAME", "alice");
    setEnv("MAESTRO_LOCAL_SFTP_PASSWORD", "");
    try {
      assert.deepEqual(
        await defaultDeps.readCredential(local, { name: "x" }, "login"),
        credentialWith(""),
      );
    } finally {
      restore();
    }
  });

  it("reads the private key from MAESTRO_LOCAL_SFTP_PRIVATE_KEY", async () => {
    setEnv("MAESTRO_LOCAL_SFTP_PRIVATE_KEY", LOCAL_PEM);
    try {
      assert.deepEqual(
        await defaultDeps.readCredential(local, { name: "k" }, "key"),
        credentialWith(LOCAL_PEM, false),
      );
    } finally {
      restore();
    }
  });

  it("names the variable to set when it is missing", async () => {
    delete process.env.MAESTRO_LOCAL_SFTP_USERNAME;
    try {
      await assert.rejects(
        defaultDeps.readCredential(local, { name: "x" }, "login"),
        /MAESTRO_LOCAL_SFTP_USERNAME/,
      );
    } finally {
      restore();
    }
  });
});
