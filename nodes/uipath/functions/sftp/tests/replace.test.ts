import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { describe, it } from "node:test";
import type { Client, SFTPWrapper, Stats } from "ssh2";
import { repairSwap, SftpTransport, type Transport } from "../functions/_transport.ts";

type Callback = (error?: Error | null) => void;
type OpenCallback = (error: Error | undefined, handle: Buffer) => void;

const HANDLE = Buffer.from("handle");

function fileStats(): Stats {
  return { mode: 0o100644, isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 1, mtime: 0 } as unknown as Stats;
}

function folderStats(): Stats {
  return { mode: 0o040755, isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, size: 0, mtime: 0 } as unknown as Stats;
}

function fakeServer(options: {
  posixRename: boolean;
  posixRenameStatus?: number;
  plainRenameReplaces?: boolean;
  existing?: string[];
  folders?: string[];
  statStatus?: number;
}) {
  const files = new Set(options.existing ?? []);
  const folders = new Set(options.folders ?? []);
  const log: string[] = [];
  const openModes: Array<number | undefined> = [];
  const modeChanges: number[] = [];
  const failure = (code: number) => Object.assign(new Error("Failure"), { code });
  const sftp = {
    open(_path: string, _flags: string, attrs: { mode?: number }, done: OpenCallback) {
      openModes.push(attrs.mode);
      done(undefined, HANDLE);
    },
    fchmod(_handle: Buffer, mode: number, done: Callback) {
      modeChanges.push(mode);
      done();
    },
    createWriteStream(path: string) {
      let written = 0;
      const stream = new Writable({
        write(chunk: Buffer, _encoding, done) {
          written += chunk.length;
          done();
        },
        final(done) {
          files.add(path);
          log.push(`write ${path}`);
          done();
        },
      });
      return Object.defineProperty(stream, "bytesWritten", { get: () => written });
    },
    stat(path: string, done: (error: Error | undefined, stats: Stats) => void) {
      if (options.statStatus) return done(failure(options.statStatus), undefined as never);
      if (files.has(path)) return done(undefined, fileStats());
      if (folders.has(path)) return done(undefined, folderStats());
      done(Object.assign(new Error("No such file"), { code: 2 }), undefined as never);
    },
    unlink(path: string, done: Callback) {
      log.push(`unlink ${path}`);
      files.delete(path);
      done();
    },
    rename(from: string, to: string, done: Callback) {
      log.push(`rename ${from} ${to}`);
      if ((files.has(to) && !options.plainRenameReplaces) || folders.has(to)) return done(failure(4));
      files.delete(from);
      files.add(to);
      done();
    },
    ext_openssh_rename(from: string, to: string, done: Callback) {
      if (!options.posixRename) throw new Error("Server does not support this extended request");
      log.push(`posix-rename ${from} ${to}`);
      if (options.posixRenameStatus) return done(failure(options.posixRenameStatus));
      files.delete(from);
      files.add(to);
      done();
    },
  };
  const transport = new SftpTransport(new EventEmitter() as Client, sftp as unknown as SFTPWrapper);
  return { transport, files, log, openModes, modeChanges };
}

describe("reading entries", () => {
  it("reports size 0 when the server sends no size attribute", async () => {
    const attrs = { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, mtime: 0 };
    const sftp = {
      readdir(_path: string, done: (error: Error | undefined, items: unknown[]) => void) {
        done(undefined, [{ filename: "a.txt", longname: "", attrs }]);
      },
    };
    const transport = new SftpTransport(new EventEmitter() as Client, sftp as unknown as SFTPWrapper);
    const [entry] = await transport.list("/in");
    assert.equal(entry?.size, 0);
    assert.equal(entry?.modifiedAt, "1970-01-01T00:00:00.000Z");
  });
});

const bytes = new TextEncoder().encode("x");
const shape = (log: string[]) => log.map((line) => line.replace(/\.[0-9a-f]{12}\.(part|bak)/, ".TMP.$1"));

describe("replacing a file on upload", () => {
  it("never deletes a temporary name when exclusive creation fails", async () => {
    const removed: string[] = [];
    const sftp = {
      stat(_path: string, done: (error: Error | undefined, stats: Stats) => void) { done(undefined, fileStats()); },
      open(_path: string, _flags: string, _attrs: object, done: OpenCallback) { done(new Error("open failed"), undefined as never); },
      unlink(path: string, done: Callback) { removed.push(path); done(); },
    };
    const transport = new SftpTransport(new EventEmitter() as Client, sftp as unknown as SFTPWrapper);
    await assert.rejects(transport.upload("/in/a.txt", bytes, true), /open failed/);
    assert.deepEqual(removed, []);
    assert.equal(transport.inFlightTemp, undefined);
  });

  it("rejects and keeps the target when a write fails after ssh2 destroyed the stream without an error event", async () => {
    const calls: string[] = [];
    const sftp = {
      open(_path: string, _flags: string, _attrs: object, done: OpenCallback) { done(undefined, HANDLE); },
      createWriteStream() {
        const stream = new Writable({
          write(_data, _enc, done) {
            this.destroy();
            done(new Error("quota exceeded"));
          },
        });
        return Object.assign(stream, { bytesWritten: 0 });
      },
      stat(_path: string, done: (error: Error | undefined, stats: Stats) => void) {
        done(Object.assign(new Error("No such file"), { code: 2 }), undefined as never);
      },
      unlink(path: string, done: Callback) { calls.push(`unlink ${path}`); done(); },
      ext_openssh_rename(from: string, to: string, done: Callback) { calls.push(`posix-rename ${from} ${to}`); done(); },
      rename(from: string, to: string, done: Callback) { calls.push(`rename ${from} ${to}`); done(); },
    };
    const transport = new SftpTransport(new EventEmitter() as Client, sftp as unknown as SFTPWrapper);
    await assert.rejects(transport.upload("/in/a.txt", bytes, true), /did not accept all of the data/);
    assert.deepEqual(shape(calls), ["unlink /in/.a.txt.TMP.part"]);
    assert.equal(transport.inFlightTemp, undefined);
  });

  it("uses posix-rename@openssh.com when the server offers it, so the swap is atomic", async () => {
    const { transport, files, log } = fakeServer({ posixRename: true, existing: ["/in/a.txt"] });
    await transport.upload("/in/a.txt", bytes, true);
    assert.deepEqual(shape(log), ["write /in/.a.txt.TMP.part", "posix-rename /in/.a.txt.TMP.part /in/a.txt"]);
    assert.deepEqual([...files], ["/in/a.txt"]);
  });

  it("uses the server default mode when the server answers that the target does not exist", async () => {
    const { transport, files, openModes, modeChanges } = fakeServer({ posixRename: true, statStatus: 2 });
    await transport.upload("/in/a.txt", bytes, true);
    assert.deepEqual(openModes, [undefined]);
    assert.deepEqual(modeChanges, []);
    assert.deepEqual([...files], ["/in/a.txt"]);
  });

  for (const statStatus of [3, 4, 8]) {
    it(`writes nothing when the server answers the stat of the target with status ${statStatus}`, async () => {
      const { transport, log, openModes } = fakeServer({ posixRename: true, statStatus, existing: ["/in/a.txt"] });
      await assert.rejects(transport.upload("/in/a.txt", bytes, true), { code: "PERMISSIONS_UNKNOWN" });
      assert.deepEqual(openModes, []);
      assert.deepEqual(log, []);
    });
  }

  it("stops when the connection fails while it reads the target", async () => {
    const { transport, openModes } = fakeServer({ posixRename: true, existing: ["/in/a.txt"] });
    const { sftp } = transport as unknown as { sftp: { stat: unknown } };
    sftp.stat = (_path: string, done: Callback) => done(new Error("No response from server"));
    await assert.rejects(transport.upload("/in/a.txt", bytes, true), /No response from server/);
    assert.deepEqual(openModes, []);
  });

  it("moves the target aside, renames, and drops the backup when the server has no atomic replace", async () => {
    const { transport, files, log } = fakeServer({ posixRename: false, existing: ["/in/a.txt"] });
    await transport.upload("/in/a.txt", bytes, true);
    assert.deepEqual(shape(log), [
      "write /in/.a.txt.TMP.part",
      "rename /in/.a.txt.TMP.part /in/a.txt",
      "rename /in/a.txt /in/.a.txt.TMP.bak",
      "rename /in/.a.txt.TMP.part /in/a.txt",
      "unlink /in/.a.txt.TMP.bak",
    ]);
    assert.deepEqual([...files], ["/in/a.txt"]);
    assert.equal(transport.openSwap, undefined);
  });

  it("puts the old file back when the final rename fails", async () => {
    const { transport, files, log } = fakeServer({ posixRename: false, existing: ["/in/a.txt"] });
    const sftp = (transport as unknown as { sftp: { rename: (from: string, to: string, done: Callback) => void } }).sftp;
    const rename = sftp.rename;
    let temporaryRenames = 0;
    sftp.rename = (from, to, done) => {
      if (from.endsWith(".part") && to === "/in/a.txt" && (temporaryRenames += 1) === 2) {
        return done(Object.assign(new Error("Permission denied"), { code: 3 }));
      }
      rename(from, to, done);
    };
    await assert.rejects(transport.upload("/in/a.txt", bytes, true), /Permission denied/);
    assert.deepEqual([...files], ["/in/a.txt"]);
    assert.equal(transport.openSwap, undefined);
    assert.ok(log.some((line) => /^rename \/in\/\.a\.txt\.[0-9a-f]{12}\.bak \/in\/a\.txt$/.test(line)), log.join(" | "));
    assert.ok(!log.some((line) => line.startsWith("unlink /in/a.txt")));
  });

  it("names the backup when the old file cannot be put back", async () => {
    const { transport, log } = fakeServer({ posixRename: false, existing: ["/in/a.txt"] });
    const sftp = (transport as unknown as { sftp: { rename: (from: string, to: string, done: Callback) => void } }).sftp;
    const rename = sftp.rename;
    let temporaryRenames = 0;
    sftp.rename = (from, to, done) => {
      const failing = (from.endsWith(".part") && to === "/in/a.txt" && (temporaryRenames += 1) === 2) || from.endsWith(".bak");
      if (failing) return done(Object.assign(new Error("Permission denied"), { code: 3 }));
      rename(from, to, done);
    };
    await assert.rejects(
      transport.upload("/in/a.txt", bytes, true),
      (error: unknown) => (error as { code?: string }).code === "RESTORE_FAILED" && /\/in\/\.a\.txt\.[0-9a-f]{12}\.bak/.test((error as Error).message),
    );
    assert.ok(!log.some((line) => line.startsWith("unlink") && !line.endsWith(".part")), log.join(" | "));
  });

  it("does not remove anything when the rename fails and the target is not there", async () => {
    const { transport, files, log } = fakeServer({ posixRename: false });
    const original = (transport as unknown as { sftp: { rename: unknown } }).sftp;
    original.rename = (_from: string, _to: string, done: Callback) =>
      done(Object.assign(new Error("Permission denied"), { code: 3 }));
    await assert.rejects(transport.upload("/in/a.txt", bytes, true), /Permission denied/);
    assert.ok(!log.some((line) => line.startsWith("unlink /in/a.txt")));
    assert.deepEqual([...files], []);
  });

  it("refuses to replace a folder and leaves it in place", async () => {
    const { transport, files, log } = fakeServer({ posixRename: false, folders: ["/in/reports"] });
    await assert.rejects(
      transport.upload("/in/reports", bytes, true),
      (error: unknown) => (error as { code?: string }).code === "NOT_A_FILE",
    );
    assert.ok(!log.some((line) => line.startsWith("rename /in/reports ")), log.join(" | "));
    assert.deepEqual([...files], []);
  });

  it("refuses to replace a folder when the server refuses posix-rename over it", async () => {
    const { transport, files, log } = fakeServer({ posixRename: true, posixRenameStatus: 4, folders: ["/in/reports"] });
    await assert.rejects(
      transport.upload("/in/reports", bytes, true),
      (error: unknown) => (error as { code?: string }).code === "NOT_A_FILE",
    );
    assert.ok(!log.some((line) => line.startsWith("rename /in/reports ")), log.join(" | "));
    assert.deepEqual([...files], []);
  });

  it("falls back to the backup swap when the server answers posix-rename with OP_UNSUPPORTED", async () => {
    const { transport, files, log } = fakeServer({ posixRename: true, posixRenameStatus: 8, existing: ["/in/a.txt"] });
    await transport.upload("/in/a.txt", bytes, true);
    assert.deepEqual(shape(log), [
      "write /in/.a.txt.TMP.part",
      "posix-rename /in/.a.txt.TMP.part /in/a.txt",
      "rename /in/.a.txt.TMP.part /in/a.txt",
      "rename /in/a.txt /in/.a.txt.TMP.bak",
      "rename /in/.a.txt.TMP.part /in/a.txt",
      "unlink /in/.a.txt.TMP.bak",
    ]);
    assert.deepEqual([...files], ["/in/a.txt"]);
  });

  it("checks the target first and writes nothing when overwrite is false", async () => {
    const { transport, log } = fakeServer({ posixRename: true, existing: ["/in/a.txt"] });
    await assert.rejects(transport.upload("/in/a.txt", bytes, false), /already exists/);
    assert.deepEqual(log, []);
  });
});

describe("repairing an open swap", () => {
  it("changes nothing and fails when the server lists neither the new file nor the backup", async () => {
    const calls: string[] = [];
    const transport = {
      stat: async (path: string) => (path === "/in/a.txt" ? { type: "file" } : undefined),
      rename: async () => void calls.push("rename"),
      remove: async () => void calls.push("remove"),
    } as unknown as Transport;
    const swap = { path: "/in/a.txt", backup: "/in/.a.txt.1.bak" };
    await assert.rejects(repairSwap(transport, swap, "/in/.a.txt.1.part"));
    assert.deepEqual(calls, []);
  });
});
