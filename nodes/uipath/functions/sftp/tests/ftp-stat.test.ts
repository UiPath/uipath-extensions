import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Client } from "basic-ftp";
import { FileType } from "basic-ftp";
import { FtpTransport } from "../functions/_transport.ts";

function failure(message: string, code: number): Error {
  return Object.assign(new Error(message), { code });
}

function transportOver(list: (path: string) => Promise<unknown[]>): { transport: FtpTransport; listed: string[] } {
  const listed: string[] = [];
  const client = {
    list: async (path: string) => {
      listed.push(path);
      return list(path);
    },
  } as unknown as Client;
  return { transport: new FtpTransport(client), listed };
}

const file = { name: "a.txt", type: FileType.File, size: 1 };

describe("ftp stat", () => {
  it("finds a file in its parent folder", async () => {
    const { transport } = transportOver(async () => [file]);
    assert.equal((await transport.stat("/in/a.txt"))?.type, "file");
  });

  it("reports a missing parent folder as absent", async () => {
    const { transport } = transportOver(async () => {
      throw failure("550 /nope: No such file or directory", 550);
    });
    assert.equal(await transport.stat("/nope/a.txt"), undefined);
  });

  it("does not report a denied parent folder as absent", async () => {
    const { transport } = transportOver(async () => {
      throw failure("550 /in: Permission denied", 550);
    });
    await assert.rejects(transport.stat("/in/a.txt"), /Permission denied/);
  });

  it("does not report an access-denied parent folder as absent", async () => {
    const { transport } = transportOver(async () => {
      throw failure("550 Access is denied.", 550);
    });
    await assert.rejects(transport.stat("/in/a.txt"), /Access is denied/);
  });

  for (const path of [".", "..", "/in/..", "/in/."]) {
    it(`finds the folder ${path} even when the server leaves . and .. out of the listing`, async () => {
      const { transport, listed } = transportOver(async () => [file]);
      const found = await transport.stat(path);
      assert.equal(found?.type, "directory");
      assert.deepEqual(listed, [path]);
    });
  }

  it("reports a dot path under a missing folder as absent and propagates other errors", async () => {
    const missing = transportOver(async () => {
      throw failure("550 No such directory", 550);
    });
    assert.equal(await missing.transport.stat("/nope/.."), undefined);
    const broken = transportOver(async () => {
      throw failure("421 Service not available", 421);
    });
    await assert.rejects(broken.transport.stat("/in/.."), /Service not available/);
  });
});
