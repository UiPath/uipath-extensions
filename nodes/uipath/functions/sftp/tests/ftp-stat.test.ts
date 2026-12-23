import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Client } from "basic-ftp";
import { FileType, FTPError, parseList } from "basic-ftp";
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

describe("ftp list on a file path", () => {
  it("refuses a path that is a file, though the server answers LIST with the file itself", async () => {
    const named = { name: "report.csv", type: FileType.File, size: 1 };
    const { transport } = transportOver(async () => [named]);
    await assert.rejects(transport.list("/data/report.csv"), (error: unknown) => {
      return (error as { code?: string }).code === "NOT_A_DIRECTORY";
    });
  });

  it("still lists a folder that holds one file with the folder's own name", async () => {
    const calls: string[] = [];
    const client = {
      list: async (path: string) => {
        calls.push(path);
        return path === "/data" ? [{ name: "data", type: FileType.Directory, size: 0 }] : [{ name: "data", type: FileType.File, size: 1 }];
      },
    } as unknown as Client;
    const entries = await new FtpTransport(client).list("/data/data");
    assert.deepEqual(entries.map(({ path }) => path), ["/data/data/data"]);
    assert.deepEqual(calls, ["/data/data", "/data"]);
  });
});

describe("FTPS directory status", () => {
  const reuse = new FTPError({ code: 425, message: "425 Cannot secure data connection - TLS session resumption required." });
  const listing = "212-Status of /my dir:\r\n drwx------ 2 demo users 0 Mar 31 2023 pub\r\n -rw------- 1 demo users 379 Sep 19 2023 readme.txt\r\n212 End.";

  function server(message = listing, error: Error = reuse, hasTLS = true, rejectUnauthorized = true, pinned = false) {
    const commands: string[] = [];
    const client = {
      ftp: { hasTLS, tlsOptions: { rejectUnauthorized } },
      list: async () => {
        throw error;
      },
      protectWhitespace: async (path: string) => path,
      sendIgnoringError: async (command: string) => {
        commands.push(command);
        return { code: Number(message.slice(0, 3)), message };
      },
      parseList,
    } as unknown as Client;
    return { transport: new FtpTransport(client, pinned), commands };
  }

  it("lists over the verified control channel when data session reuse is required", async () => {
    const { transport, commands } = server();
    const entries = await transport.list("/my dir");
    assert.deepEqual(commands, ["STAT /my dir"]);
    assert.deepEqual(entries.map(({ path, type, size }) => [path, type, size]), [
      ["/my dir/pub", "directory", 0],
      ["/my dir/readme.txt", "file", 379],
    ]);
  });

  it("lists over the control channel when the certificate is pinned, though the chain is not verified", async () => {
    const { transport, commands } = server(listing, reuse, true, false, true);
    const entries = await transport.list("/my dir");
    assert.deepEqual(commands, ["STAT /my dir"]);
    assert.deepEqual(entries.map(({ name }) => name), ["pub", "readme.txt"]);
  });

  it("accepts ls -la style replies that carry a total line, . and ..", async () => {
    const reply = listing.replace(
      " drwx",
      " total 8\r\n drwx------ 2 demo users 0 Mar 31 2023 .\r\n drwx------ 3 demo users 0 Mar 31 2023 ..\r\n drwx",
    );
    const { transport } = server(reply);
    const entries = await transport.list("/my dir");
    assert.deepEqual(entries.map(({ name }) => name), ["pub", "readme.txt"]);
  });

  it("does not use directory status for file existence checks", async () => {
    const { transport, commands } = server();
    await assert.rejects(transport.stat("/my dir/file"), reuse);
    assert.deepEqual(commands, []);
  });

  it("does not retry plain FTP, unchecked TLS, unrelated 425 or certificate failures", async () => {
    for (const { transport, commands } of [
      server(listing, reuse, false),
      server(listing, reuse, true, false),
      server(listing, new FTPError({ code: 425, message: "425 Cannot open connection" })),
      server(listing, new Error("certificate mismatch")),
    ]) {
      await assert.rejects(transport.list("/"));
      assert.deepEqual(commands, []);
    }
  });

  it("rejects unsupported, truncated and partially parsed directory responses", async () => {
    for (const reply of [
      "502 Unsupported",
      "211 Server status",
      "212-Status\n212",
      "212-Status\n Unknown listing format\n212 End.",
      listing.replace("212 End.", ""),
      listing.replace(" drwx", " bad row\n drwx"),
    ]) {
      await assert.rejects(server(reply).transport.list("/my dir"), reuse);
    }
  });
});
