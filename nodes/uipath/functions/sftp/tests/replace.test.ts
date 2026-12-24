import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { describe, it } from "node:test";
import type { Client, SFTPWrapper, Stats } from "ssh2";
import { SftpTransport } from "../functions/_transport.ts";

type Callback = (error?: Error | null) => void;

function fileStats(): Stats {
  return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 1, mtime: 0 } as unknown as Stats;
}

function folderStats(): Stats {
  return { isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false, size: 0, mtime: 0 } as unknown as Stats;
}

function fakeServer(options: {
  posixRename: boolean;
  posixRenameStatus?: number;
  plainRenameReplaces?: boolean;
  existing?: string[];
  folders?: string[];
}) {
  const files = new Set(options.existing ?? []);
  const folders = new Set(options.folders ?? []);
  const log: string[] = [];
  const failure = (code: number) => Object.assign(new Error("Failure"), { code });
  const sftp = {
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
  const transport = new SftpTransport({} as Client, sftp as unknown as SFTPWrapper);
  return { transport, files, log };
}

describe("reading entries", () => {
  it("reports size 0 when the server sends no size attribute", async () => {
    const attrs = { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, mtime: 0 };
    const sftp = {
      readdir(_path: string, done: (error: Error | undefined, items: unknown[]) => void) {
        done(undefined, [{ filename: "a.txt", longname: "", attrs }]);
      },
    };
    const transport = new SftpTransport({} as Client, sftp as unknown as SFTPWrapper);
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
      createWriteStream: () => new Writable({ write(_data, _enc, done) { done(new Error("open failed")); } }),
      unlink(path: string, done: Callback) { removed.push(path); done(); },
    };
    const transport = new SftpTransport({} as Client, sftp as unknown as SFTPWrapper);
    await assert.rejects(transport.upload("/in/a.txt", bytes, true), /open failed/);
    assert.deepEqual(removed, []);
    assert.equal(transport.inFlightTemp, undefined);
  });

  it("rejects and keeps the target when a write fails after ssh2 destroyed the stream without an error event", async () => {
    const calls: string[] = [];
    const sftp = {
      createWriteStream() {
        const stream = new Writable({
          write(_data, _enc, done) {
            this.destroy();
            done(new Error("quota exceeded"));
          },
        });
        process.nextTick(() => stream.emit("open"));
        return Object.assign(stream, { bytesWritten: 0 });
      },
      stat(_path: string, done: (error: Error | undefined, stats: Stats) => void) {
        done(Object.assign(new Error("No such file"), { code: 2 }), undefined as never);
      },
      unlink(path: string, done: Callback) { calls.push(`unlink ${path}`); done(); },
      ext_openssh_rename(from: string, to: string, done: Callback) { calls.push(`posix-rename ${from} ${to}`); done(); },
      rename(from: string, to: string, done: Callback) { calls.push(`rename ${from} ${to}`); done(); },
    };
    const transport = new SftpTransport({} as Client, sftp as unknown as SFTPWrapper);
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
