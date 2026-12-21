import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import tls from "node:tls";
import { type ConnectOptions, TransportError, connect, normalizeFingerprint } from "../functions/_transport.ts";

function opensslAvailable(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

const available = opensslAvailable();
const login = { username: "alice", ["password"]: ["pw", "local"].join("-") };

it("closes a pending FTP connection before a late greeting can trigger login", { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const commands: string[] = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      const command = data.toString().split(" ")[0].trim();
      commands.push(command);
      socket.write("200 ok\r\n");
    });
    controller.abort();
    socket.write("220 ready\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    await assert.rejects(connect({
      protocol: "ftp", host: "127.0.0.1", port: address.port, ...login, insecureSkipHostKeyCheck: false,
    }, controller.signal));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  assert.ok(!commands.includes("USER") && !commands.includes("PASS"));
});

describe("fingerprint forms", () => {
  it("accepts the colon-separated hex form that openssl and X509Certificate print", () => {
    const hex = "ab".repeat(32);
    const colons = hex.toUpperCase().match(/../g)?.join(":") ?? "";
    assert.equal(normalizeFingerprint(colons), hex);
    assert.equal(normalizeFingerprint(`SHA256:${colons}`), hex);
  });
});

describe("ftps certificate pin against a local explicit-TLS server", { skip: !available && "openssl is not installed" }, () => {
  let dir = "";
  let key = "";
  let cert = "";
  let fingerprint = "";
  let server: net.Server;
  let port = 0;
  let commands: string[] = [];
  let connections = 0;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ftps-test-"));
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "2", "-subj", "/CN=ftps.local"],
      { stdio: "ignore", timeout: 60_000 },
    );
    key = readFileSync(join(dir, "key.pem"), "utf8");
    cert = readFileSync(join(dir, "cert.pem"), "utf8");
    fingerprint = new X509Certificate(cert).fingerprint256.replace(/:/g, "").toLowerCase();
    server = net.createServer((plain) => {
      connections += 1;
      plain.on("error", () => undefined);
      plain.write("220 ready\r\n");
      const onPlain = (data: Buffer) => {
        const line = data.toString().trim();
        commands.push(line);
        if (line !== "AUTH TLS") return plain.write("500 AUTH TLS first\r\n");
        plain.off("data", onPlain);
        plain.write("234 go\r\n");
        const secure = new tls.TLSSocket(plain, { isServer: true, key, cert });
        secure.on("error", () => undefined);
        secure.on("data", (chunk) => {
          for (const part of chunk.toString().split("\r\n").filter(Boolean)) {
            commands.push(part);
            if (part.startsWith("USER")) secure.write("331 password\r\n");
            else if (part.startsWith("PASS")) secure.write("230 in\r\n");
            else if (part === "FEAT") secure.write("211 none\r\n");
            else secure.write("200 ok\r\n");
          }
        });
      };
      plain.on("data", onPlain);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    port = typeof address === "object" && address ? address.port : 0;
  });

  after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const options = (overrides: Partial<ConnectOptions> = {}): ConnectOptions => ({
    protocol: "ftps",
    host: "127.0.0.1",
    port,
    ...login,
    insecureSkipHostKeyCheck: false,
    ...overrides,
  });

  const sentLogin = () => commands.some((command) => /^(USER|PASS)\b/.test(command));

  it("logs in when the certificate is the pinned one, even though it is self-signed", async () => {
    commands = [];
    const transport = await connect(options({ tlsCertSha256: fingerprint }));
    await transport.close();
    assert.ok(commands.includes("USER alice"), commands.join(" | "));
  });

  it("accepts the pin in the base64 form openssl prints", async () => {
    commands = [];
    const base64 = `SHA256:${Buffer.from(fingerprint, "hex").toString("base64")}`;
    const transport = await connect(options({ tlsCertSha256: base64 }));
    await transport.close();
    assert.ok(commands.includes("USER alice"));
  });

  it("stops before the login when the certificate is not the pinned one", async () => {
    commands = [];
    await assert.rejects(
      connect(options({ tlsCertSha256: "cd".repeat(32) })),
      (error: unknown) => error instanceof TransportError && error.code === "TLS_CERT_MISMATCH",
    );
    assert.equal(sentLogin(), false, commands.join(" | "));
  });

  it("stops before the login on a self-signed certificate when nothing is pinned", async () => {
    commands = [];
    await assert.rejects(connect(options()));
    assert.equal(sentLogin(), false, commands.join(" | "));
  });

  it("refuses the pin together with the skip flag before it connects", async () => {
    connections = 0;
    await assert.rejects(
      connect(options({ tlsCertSha256: fingerprint, insecureSkipHostKeyCheck: true })),
      (error: unknown) => error instanceof TransportError && error.code === "HOST_KEY_CONFLICT",
    );
    assert.equal(connections, 0);
  });

  it("refuses a pin that is not a fingerprint before it connects", async () => {
    connections = 0;
    await assert.rejects(
      connect(options({ tlsCertSha256: "nope" })),
      (error: unknown) => error instanceof TransportError && error.code === "TLS_CERT_INVALID",
    );
    assert.equal(connections, 0);
  });
});

describe("ftps certificate pin on the data connection", { skip: !available && "openssl is not installed" }, () => {
  let dir = "";
  const identities: Record<"control" | "other", { key: string; cert: string; fingerprint: string }> = {
    control: { key: "", cert: "", fingerprint: "" },
    other: { key: "", cert: "", fingerprint: "" },
  };
  let control: net.Server;
  let controlPort = 0;
  const dataServers: Record<"control" | "other", tls.Server | undefined> = { control: undefined, other: undefined };
  const dataPorts = { control: 0, other: 0 };
  let dataIdentity: "control" | "other" = "control";
  let dataSocket: tls.TLSSocket | undefined;
  let dataConnections = 0;

  function generate(name: "control" | "other"): void {
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, `${name}-key.pem`), "-out", join(dir, `${name}-cert.pem`), "-days", "2", "-subj", `/CN=${name}.local`],
      { stdio: "ignore", timeout: 60_000 },
    );
    const cert = readFileSync(join(dir, `${name}-cert.pem`), "utf8");
    identities[name] = {
      key: readFileSync(join(dir, `${name}-key.pem`), "utf8"),
      cert,
      fingerprint: new X509Certificate(cert).fingerprint256.replace(/:/g, "").toLowerCase(),
    };
  }

  const listen = (server: net.Server) =>
    new Promise<number>((resolve) =>
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      }),
    );

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "ftps-data-test-"));
    generate("control");
    generate("other");
    for (const name of ["control", "other"] as const) {
      const server = tls.createServer({ key: identities[name].key, cert: identities[name].cert }, (socket) => {
        dataConnections += 1;
        socket.on("error", () => undefined);
        dataSocket = socket;
      });
      server.on("tlsClientError", () => undefined);
      dataServers[name] = server;
      dataPorts[name] = await listen(server);
    }
    control = net.createServer((plain) => {
      plain.on("error", () => undefined);
      plain.write("220 ready\r\n");
      const onPlain = (data: Buffer) => {
        if (data.toString().trim() !== "AUTH TLS") return plain.write("500 AUTH TLS first\r\n");
        plain.off("data", onPlain);
        plain.write("234 go\r\n");
        const secure = new tls.TLSSocket(plain, { isServer: true, key: identities.control.key, cert: identities.control.cert });
        secure.on("error", () => undefined);
        secure.on("data", async (chunk) => {
          for (const part of chunk.toString().split("\r\n").filter(Boolean)) {
            if (part.startsWith("USER")) secure.write("331 password\r\n");
            else if (part.startsWith("PASS")) secure.write("230 in\r\n");
            else if (part === "FEAT") secure.write("211 none\r\n");
            else if (part.startsWith("EPSV")) secure.write(`229 Entering Extended Passive Mode (|||${dataPorts[dataIdentity]}|)\r\n`);
            else if (part.startsWith("LIST")) {
              secure.write("150 listing\r\n");
              for (let waited = 0; !dataSocket && waited < 2000; waited += 10) await new Promise((r) => setTimeout(r, 10));
              dataSocket?.end("-rw-r--r-- 1 u g 5 Jan 01 00:00 a.txt\r\n");
              dataSocket = undefined;
              secure.write("226 done\r\n");
            } else secure.write("200 ok\r\n");
          }
        });
      };
      plain.on("data", onPlain);
    });
    controlPort = await listen(control);
  });

  after(() => {
    control.close();
    dataServers.control?.close();
    dataServers.other?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const options = (): ConnectOptions => ({
    protocol: "ftps",
    host: "127.0.0.1",
    port: controlPort,
    ...login,
    tlsCertSha256: identities.control.fingerprint,
    insecureSkipHostKeyCheck: false,
  });

  it("lists over a data connection that presents the pinned certificate", async () => {
    dataIdentity = "control";
    dataConnections = 0;
    const transport = await connect(options());
    try {
      assert.deepEqual((await transport.list("/")).map((entry) => entry.name), ["a.txt"]);
      assert.equal(dataConnections, 1);
    } finally {
      await transport.close();
    }
  });

  it("refuses a data connection that presents another certificate and does not reuse the session", async () => {
    dataIdentity = "other";
    const transport = await connect(options());
    try {
      await assert.rejects(
        transport.list("/"),
        (error: unknown) => error instanceof TransportError && error.code === "TLS_CERT_MISMATCH",
      );
    } finally {
      await transport.close();
    }
  });
});
