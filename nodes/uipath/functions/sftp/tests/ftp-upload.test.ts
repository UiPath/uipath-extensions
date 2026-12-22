import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Client } from "basic-ftp";
import { FtpTransport } from "../functions/_transport.ts";

describe("ftp upload cleanup", () => {
  it("removes the temporary file when the data connection fails before any data moves", async () => {
    const removed: string[] = [];
    const client = {
      uploadFrom: async () => {
        throw new Error("data connection TLS handshake failed");
      },
      remove: async (path: string) => {
        removed.push(path);
      },
    } as unknown as Client;
    const transport = new FtpTransport(client);
    await assert.rejects(transport.upload("/in/a.txt", new TextEncoder().encode("x"), true), /TLS handshake failed/);
    assert.equal(removed.length, 1);
    assert.match(removed[0] ?? "", /^\/in\/\.a\.txt\.[0-9a-f]{12}\.part$/);
    assert.equal(transport.inFlightTemp, undefined);
  });
});
