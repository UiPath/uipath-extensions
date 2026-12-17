import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { FunctionError, type FunctionContext } from "@uipath/coded-functions-js-sdk";
import lookup from "../functions/dnsWhoisLookup.ts";
import {
  isRdapDomain,
  joinTxt,
  MAX_DOH_BYTES,
  MAX_RDAP_BYTES,
  normalizeDomain,
  parseAnswers,
  parseRdap,
  readJsonCapped,
  resolveRecordTypes,
} from "../functions/_lookup.ts";
import { lookupOutput } from "../functions/_schema.ts";

const ctx = { user: null, robot: null, platform: null, params: {}, headers: {} } satisfies FunctionContext;
const handler = (lookup as unknown as {
  handler: (input: unknown, ctx: FunctionContext) => Promise<any>;
}).handler;

const TYPE_CODES: Record<string, number> = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28, CAA: 257 };

type Route = (url: URL, init?: RequestInit) => Response | Promise<Response>;

function json(body: unknown, init: ResponseInit = {}, url = ""): Response {
  const response = new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
  if (url) Object.defineProperty(response, "url", { value: url });
  return response;
}

const doh = (answers: Record<string, string[]>, status = 0): Route => (url) => {
  const type = url.searchParams.get("type") ?? "";
  const data = answers[type] ?? [];
  return json({ Status: status, Answer: data.map((d) => ({ name: "x.", type: TYPE_CODES[type], TTL: 60, data: d })) });
};

const RDAP_COM = {
  ldhName: "EXAMPLE.COM",
  status: ["client transfer prohibited"],
  events: [
    { eventAction: "registration", eventDate: "1995-08-14T04:00:00Z" },
    { eventAction: "expiration", eventDate: "2027-08-13T04:00:00Z" },
    { eventAction: "last changed", eventDate: "2026-08-14T07:01:39Z" },
  ],
  entities: [
    { roles: ["registrant"], vcardArray: ["vcard", [["fn", {}, "text", "Someone Else"]]] },
    {
      roles: ["registrar"],
      publicIds: [{ type: "IANA Registrar ID", identifier: "376" }],
      vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "RESERVED-Internet Assigned Numbers Authority"]]],
    },
  ],
  nameservers: [{ ldhName: "A.IANA-SERVERS.NET" }, { ldhName: "b.iana-servers.net." }],
  secureDNS: { delegationSigned: true },
};

const calls: { url: URL; init?: RequestInit }[] = [];

function stubFetch(dns: Route, rdap: Route, registry?: Route) {
  calls.length = 0;
  mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.hostname === "dns.google") return dns(url, init);
    if (url.hostname === "rdap.org") return rdap(url, init);
    if (registry && url.hostname !== "dns.google") return registry(url, init);
    throw new Error(`unexpected host ${url.hostname}`);
  });
}

afterEach(() => mock.restoreAll());

describe("normalizeDomain", () => {
  it("lowercases, strips the trailing dot and reads the host of a URL", () => {
    assert.equal(normalizeDomain("  Example.COM. "), "example.com");
    assert.equal(normalizeDomain("https://www.example.co.uk/path?q=1"), "www.example.co.uk");
    assert.equal(normalizeDomain("example.com/path"), "example.com");
    assert.equal(normalizeDomain("https://Example.com:8443/x"), "example.com");
    assert.equal(normalizeDomain("example.com:53"), "example.com");
    assert.equal(normalizeDomain("_dmarc.example.com"), "_dmarc.example.com");
  });

  it("converts an international name to its xn-- form", () => {
    assert.equal(normalizeDomain("bücher.de"), "xn--bcher-kva.de");
  });

  for (const bad of [
    "example",
    "1.2.3.4",
    "-bad.com",
    "a..com",
    "exa mple.com",
    "http://",
    `${"a".repeat(64)}.com`,
    "example.com@evil.com",
    "user@example.com",
    "https://user:secret@example.com:8443/x",
  ]) {
    it(`rejects ${JSON.stringify(bad)}`, () => {
      assert.throws(
        () => normalizeDomain(bad),
        (error: unknown) => error instanceof FunctionError && error.errorCode === "DNS_WHOIS_INVALID_DOMAIN",
      );
    });
  }
});

describe("input guards", () => {
  for (const bad of [undefined, null, 42, { name: "example.com" }]) {
    it(`rejects a domain of ${JSON.stringify(bad) ?? "undefined"}`, () => {
      assert.throws(
        () => normalizeDomain(bad),
        (error: unknown) => error instanceof FunctionError && error.errorCode === "DNS_WHOIS_INVALID_DOMAIN",
      );
    });
  }

  it("uses the default record types when none are given", () => {
    assert.deepEqual(resolveRecordTypes(undefined), ["A", "AAAA", "MX", "NS", "TXT"]);
    assert.deepEqual(resolveRecordTypes([]), ["A", "AAAA", "MX", "NS", "TXT"]);
    assert.deepEqual(resolveRecordTypes(["MX", "A", "MX"]), ["MX", "A"]);
  });

  for (const bad of ["A", ["PTR"], ["a"], ["A&type=ANY"], [1]]) {
    it(`rejects recordTypes ${JSON.stringify(bad)}`, () => {
      assert.throws(
        () => resolveRecordTypes(bad),
        (error: unknown) => error instanceof FunctionError && error.errorCode === "DNS_WHOIS_INVALID_RECORD_TYPE",
      );
    });
  }
});

describe("parseAnswers", () => {
  it("keeps only answers of the asked type, so a CNAME chain is not read as an address", () => {
    const body = { Status: 0, Answer: [
      { type: 5, data: "alias.example.net." },
      { type: 1, data: "192.0.2.1" },
    ] };
    assert.deepEqual(parseAnswers("A", body), ["192.0.2.1"]);
    assert.deepEqual(parseAnswers("CNAME", body), ["alias.example.net"]);
  });

  it("parses MX into priority and exchange and sorts by priority", () => {
    const body = { Status: 0, Answer: [
      { type: 15, data: "20 ALT.mail.example.com." },
      { type: 15, data: "10 mail.example.com." },
      { type: 15, data: "garbage" },
    ] };
    assert.deepEqual(parseAnswers("MX", body), [
      { priority: 10, exchange: "mail.example.com" },
      { priority: 20, exchange: "alt.mail.example.com" },
    ]);
  });

  it("keeps the root name \".\" for NS and CNAME and still reads MX \".\" as a null MX", () => {
    assert.deepEqual(parseAnswers("CNAME", { Status: 0, Answer: [{ type: 5, data: "." }] }), ["."]);
    assert.deepEqual(parseAnswers("NS", { Status: 0, Answer: [{ type: 2, data: "." }] }), ["."]);
    assert.deepEqual(parseAnswers("MX", { Status: 0, Answer: [{ type: 15, data: "0 ." }] }), [{ priority: 0, exchange: "" }]);
  });

  it("returns an empty list when there is no answer", () => {
    assert.deepEqual(parseAnswers("AAAA", { Status: 0 }), []);
  });
});

describe("joinTxt", () => {
  it("joins quoted chunks and unescapes them", () => {
    assert.equal(joinTxt('"v=spf1 include:_spf.example.com " "~all"'), "v=spf1 include:_spf.example.com ~all");
    assert.equal(joinTxt('"say \\"hi\\""'), 'say "hi"');
  });

  it("leaves unquoted text as it is", () => {
    assert.equal(joinTxt("v=spf1 -all"), "v=spf1 -all");
  });

  it("decodes a three-digit decimal escape to its character", () => {
    assert.equal(joinTxt('"a\\032b"'), "a b");
    assert.equal(joinTxt('"tab\\009end" "\\092"'), "tab\tend\\");
  });

  it("keeps the whole value when quoted text is followed by anything else", () => {
    assert.equal(joinTxt('"quoted" tail'), '"quoted" tail');
    assert.equal(joinTxt('"a" b "c"'), '"a" b "c"');
  });
});

describe("parseRdap", () => {
  it("reads the registrar, dates, status, name servers and DNSSEC", () => {
    const registration = parseRdap(RDAP_COM, "https://rdap.verisign.com/com/v1/domain/example.com");
    assert.deepEqual(registration, {
      rdapAvailable: true,
      registered: true,
      reason: "",
      registrar: "RESERVED-Internet Assigned Numbers Authority",
      registrarIanaId: "376",
      created: "1995-08-14T04:00:00Z",
      expires: "2027-08-13T04:00:00Z",
      updated: "2026-08-14T07:01:39Z",
      status: ["client transfer prohibited"],
      nameservers: ["a.iana-servers.net", "b.iana-servers.net"],
      dnssec: true,
      source: "https://rdap.verisign.com/com/v1/domain/example.com",
    });
  });

  it("leaves the registrar empty when its entity has no vcardArray", () => {
    const registration = parseRdap(
      { entities: [{ roles: ["registrar"], publicIds: [{ type: "IANA Registrar ID", identifier: "9" }] }] },
      "s",
    );
    assert.equal(registration.registrar, "");
    assert.equal(registration.registrarIanaId, "9");
  });

  it("leaves fields empty when the registry does not publish them", () => {
    const registration = parseRdap({ events: [{ eventAction: "last changed", eventDate: "2026-09-25T06:26:58Z" }] }, "s");
    assert.equal(registration.registrar, "");
    assert.equal(registration.created, "");
    assert.equal(registration.expires, "");
    assert.equal(registration.updated, "2026-09-25T06:26:58Z");
    assert.deepEqual(registration.nameservers, []);
    assert.equal(registration.dnssec, false);
  });

  it("keeps only string values for dates, the IANA ID, status and name servers", () => {
    const registration = parseRdap(
      {
        events: [
          { eventAction: "registration", eventDate: 1995 },
          { eventAction: "expiration", eventDate: { at: "2027" } },
        ],
        entities: [{ roles: ["registrar"], publicIds: [{ type: "IANA Registrar ID", identifier: 376 }] }],
        status: ["active", { code: "x" }, 7],
        nameservers: [{ ldhName: 5 }, { ldhName: "NS1.EXAMPLE.NET." }],
      } as never,
      "s",
    );
    assert.equal(registration.created, "");
    assert.equal(registration.expires, "");
    assert.equal(registration.registrarIanaId, "");
    assert.deepEqual(registration.status, ["active"]);
    assert.deepEqual(registration.nameservers, ["ns1.example.net"]);
  });

  it("does not take an entity whose roles is a string for the registrar", () => {
    const registration = parseRdap(
      {
        entities: [
          { roles: "registrar-x", vcardArray: ["vcard", [["fn", {}, "text", "Wrong Entity"]]] },
        ],
      } as never,
      "s",
    );
    assert.equal(registration.registrar, "");
  });
});

describe("isRdapDomain", () => {
  for (const [name, body] of [
    ["an empty object", {}],
    ["an array", []],
    ["a string", "ok"],
    ["null", null],
    ["an RDAP error object", { errorCode: 500, title: "Internal Error" }],
  ] as const) {
    it(`rejects ${name}`, () => assert.equal(isRdapDomain(body), false));
  }

  it("accepts a domain object by objectClassName or by ldhName", () => {
    assert.equal(isRdapDomain({ objectClassName: "domain" }), true);
    assert.equal(isRdapDomain({ ldhName: "example.com" }), true);
  });
});

const redirect = (location: string, status = 302): Route => () =>
  new Response(null, { status, headers: { location } });

const oversize = (bytes: number) => new Response(`{"pad":"${"x".repeat(bytes)}"}`, { status: 200 });

describe("RDAP redirect", () => {
  it("asks rdap.org without following redirects", async () => {
    stubFetch(doh({}), () => json(RDAP_COM, {}, "https://rdap.org/domain/example.com"));
    await handler({ domain: "example.com" }, ctx);
    assert.equal(calls.find((call) => call.url.hostname === "rdap.org")?.init?.redirect, "manual");
  });

  it("follows one https redirect to a registry host and reports it as the source", async () => {
    stubFetch(
      doh({}),
      redirect("https://rdap.verisign.com/com/v1/domain/example.com"),
      () => json(RDAP_COM),
    );
    const result = await handler({ domain: "example.com" }, ctx);
    assert.equal(result.registration.registered, true);
    assert.equal(result.registration.source, "https://rdap.verisign.com/com/v1/domain/example.com");
    const registryCall = calls.find((call) => call.url.hostname === "rdap.verisign.com");
    assert.equal(registryCall?.init?.redirect, "manual");
    assert.ok(registryCall?.init?.signal instanceof AbortSignal);
  });

  for (const host of [
    "rdap.verisign.com",
    "rdap.publicinterestregistry.org",
    "rdap.identitydigital.services",
    "rdap.nic.biz",
    "pubapi.registry.google",
    "rdap.centralnic.com",
    "rdap.nominet.uk",
    "rdap.ca.fury.ca",
    "rdap.radix.host",
  ]) {
    it(`follows a redirect to the listed registry ${host}`, async () => {
      const location = `https://${host}/rdap/domain/example.com?x=1`;
      stubFetch(doh({}), redirect(location), () => json(RDAP_COM));
      const result = await handler({ domain: "example.com" }, ctx);
      assert.equal(result.registration.registered, true);
      assert.equal(result.registration.source, location);
      const registryCall = calls.find((call) => call.url.hostname === host);
      assert.equal(registryCall?.url.pathname, "/rdap/domain/example.com");
      assert.equal(registryCall?.url.search, "?x=1");
    });
  }

  for (const location of [
    "https://x.attacker.example/rdap/domain/example.com",
    "https://rdap.verisign.com.attacker.example/com/v1/domain/example.com",
    "https://rdap.org/domain/example.com",
    "http://169.254.169.254/latest/meta-data",
    "http://rdap.verisign.com/com/v1/domain/example.com",
    "https://169.254.169.254/latest",
    "https://127.0.0.1/x",
    "https://[::1]/x",
    "https://2130706433/x",
    "https://localhost/x",
    "https://registry.internal/x",
    "https://intranet/x",
    "https://user:pw@rdap.verisign.com/x",
    "https://rdap.verisign.com:8443/x",
    "file:///etc/passwd",
    "https://rdap.verisign.com./com/v1/domain/example.com",
    "https://localhost./x",
    "https://metadata.google.internal./x",
    "https://169-254-169-254.nip.io/x",
  ]) {
    it(`refuses a redirect to ${location}`, async () => {
      let registryCalls = 0;
      stubFetch(doh({ A: ["192.0.2.1"] }), redirect(location), () => {
        registryCalls += 1;
        return json(RDAP_COM);
      });
      const result = await handler({ domain: "example.com" }, ctx);
      assert.equal(registryCalls, 0);
      assert.equal(result.registration.rdapAvailable, false);
      assert.match(result.registration.reason, /not allowed, so it was not followed/);
      assert.deepEqual(result.dns.A, ["192.0.2.1"]);
    });
  }

  it("reports an unregistered domain when the registry it was redirected to answers 404", async () => {
    const location = "https://rdap.verisign.com/com/v1/domain/nope.com";
    stubFetch(
      doh({}, 3),
      redirect(location),
      () => json({ errorCode: 404, title: "Not Found" }, { status: 404 }),
    );
    const result = await handler({ domain: "nope.com" }, ctx);
    assert.equal(result.registration.rdapAvailable, true);
    assert.equal(result.registration.registered, false);
    assert.equal(result.registration.source, location);
    assert.match(result.registration.reason, /no record/);
  });

  for (const [name, body] of [
    ["an empty object", {}],
    ["an array", []],
    ["a string", "ok"],
    ["an RDAP error object", { errorCode: 500, title: "Internal Error" }],
  ] as const) {
    it(`does not report ${name} from the registry as a registration`, async () => {
      stubFetch(
        doh({}),
        redirect("https://rdap.verisign.com/com/v1/domain/example.com"),
        () => json(body),
      );
      const result = await handler({ domain: "example.com" }, ctx);
      assert.equal(result.registration.rdapAvailable, false);
      assert.equal(result.registration.registered, false);
      assert.equal(result.registration.reason, "The RDAP answer is not a domain record.");
    });
  }

  it("refuses a redirect with no Location header", async () => {
    stubFetch(doh({}), () => new Response(null, { status: 302 }));
    const result = await handler({ domain: "example.com" }, ctx);
    assert.match(result.registration.reason, /not allowed, so it was not followed/);
  });

  it("does not follow a second redirect", async () => {
    stubFetch(
      doh({}),
      redirect("https://rdap.verisign.com/a"),
      redirect("http://169.254.169.254/b"),
    );
    const result = await handler({ domain: "example.com" }, ctx);
    assert.equal(result.registration.rdapAvailable, false);
    assert.equal(result.registration.reason, "The RDAP server answered HTTP 302.");
    assert.equal(calls.filter((call) => call.url.hostname === "169.254.169.254").length, 0);
  });
});

describe("response size cap", () => {
  it("reads a JSON body under the cap", async () => {
    assert.deepEqual(await readJsonCapped(json({ a: 1 }), 1024), { a: 1 });
  });

  it("rejects a body over the cap while streaming", async () => {
    await assert.rejects(readJsonCapped(oversize(2048), 1024), /larger than 1 KB/);
  });

  it("rejects on a declared Content-Length over the cap", async () => {
    const response = new Response("{}", { headers: { "content-length": "5000" } });
    await assert.rejects(readJsonCapped(response, 1024), /larger than 1 KB/);
  });

  it("warns instead of reading an oversize DNS answer", async () => {
    stubFetch(
      (url) => (url.searchParams.get("type") === "A" ? oversize(MAX_DOH_BYTES + 1) : doh({ NS: ["a.iana-servers.net."] })(url)),
      () => json(RDAP_COM),
    );
    const result = await handler({ domain: "example.com", recordTypes: ["A", "NS"] }, ctx);
    assert.deepEqual(result.dns, { NS: ["a.iana-servers.net"] });
    assert.match(result.warnings[0], /^A lookup failed: the answer is larger than 256 KB/);
  });

  it("reports an oversize RDAP answer as unreadable", async () => {
    stubFetch(doh({}), redirect("https://rdap.verisign.com/x"), () => oversize(MAX_RDAP_BYTES + 1));
    const result = await handler({ domain: "example.com" }, ctx);
    assert.match(result.registration.reason, /could not be read: the answer is larger than 1024 KB/);
  });
});

describe("handler", () => {
  it("returns DNS records and the registration of a registered domain", async () => {
    stubFetch(
      doh({ A: ["93.184.215.14"], AAAA: ["2606:2800:21f:cb07:6820:80da:af6b:8b2c"], MX: ["0 ."], NS: ["a.iana-servers.net."], TXT: ['"v=spf1 -all"'] }),
      redirect("https://rdap.verisign.com/com/v1/domain/example.com"),
      () => json(RDAP_COM),
    );
    const result = await handler({ domain: "Example.com" }, ctx);
    assert.equal(result.domain, "example.com");
    assert.equal(result.dnsStatus, "NOERROR");
    assert.deepEqual(result.dns, {
      A: ["93.184.215.14"],
      AAAA: ["2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
      MX: [{ priority: 0, exchange: "" }],
      NS: ["a.iana-servers.net"],
      TXT: ["v=spf1 -all"],
    });
    assert.equal(result.registration.registrar, "RESERVED-Internet Assigned Numbers Authority");
    assert.deepEqual(result.warnings, []);
  });

  it("sends a user agent and a timeout on the RDAP request, and asks only the requested types", async () => {
    stubFetch(doh({ CAA: ['0 issue "letsencrypt.org"'] }), () => json(RDAP_COM));
    const result = await handler({ domain: "example.com", recordTypes: ["CAA"] }, ctx);
    assert.deepEqual(result.dns, { CAA: ['0 issue "letsencrypt.org"'] });
    const dnsCalls = calls.filter((call) => call.url.hostname === "dns.google");
    assert.deepEqual(dnsCalls.map((call) => call.url.searchParams.get("type")), ["CAA"]);
    const rdapCall = calls.find((call) => call.url.hostname === "rdap.org");
    assert.equal(rdapCall?.url.pathname, "/domain/example.com");
    const headers = rdapCall?.init?.headers as Record<string, string>;
    assert.match(headers["user-agent"], /^uipath-dns-whois-lookup \(\+https:/);
    assert.ok(rdapCall?.init?.signal instanceof AbortSignal);
    assert.ok(dnsCalls[0].init?.signal instanceof AbortSignal);
  });

  it("reports NXDOMAIN and an unregistered domain when the registry answers 404", async () => {
    stubFetch(
      doh({}, 3),
      redirect("https://rdap.verisign.com/com/v1/domain/nope.com"),
      () => json({ errorCode: 404, title: "Not Found" }, { status: 404 }),
    );
    const result = await handler({ domain: "nope.com" }, ctx);
    assert.equal(result.dnsStatus, "NXDOMAIN");
    assert.equal(result.registration.rdapAvailable, true);
    assert.equal(result.registration.registered, false);
    assert.match(result.registration.reason, /no record/);
  });

  it("reports a TLD without RDAP when rdap.org itself answers 404", async () => {
    stubFetch(doh({ A: ["192.0.2.1"] }), () => json({ errorCode: 404 }, { status: 404 }, "https://rdap.org/domain/example.de"));
    const result = await handler({ domain: "example.de" }, ctx);
    assert.equal(result.registration.rdapAvailable, false);
    assert.equal(result.registration.registered, false);
    assert.equal(result.registration.reason, "The .de registry offers no RDAP service, so no registration data is available.");
    assert.equal(result.registration.source, "");
  });

  it("does not throw on HTTP 429 and passes on Retry-After", async () => {
    stubFetch(doh({ A: ["192.0.2.1"] }), () => json({}, { status: 429, headers: { "retry-after": "10" } }, "https://rdap.org/domain/example.com"));
    const result = await handler({ domain: "example.com" }, ctx);
    assert.equal(result.registration.rdapAvailable, false);
    assert.match(result.registration.reason, /HTTP 429\); retry after 10 s/);
    assert.deepEqual(result.dns.A, ["192.0.2.1"]);
  });

  it("does not throw when the RDAP request times out", async () => {
    stubFetch(doh({ A: ["192.0.2.1"] }), () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    const result = await handler({ domain: "example.com" }, ctx);
    assert.equal(result.registration.rdapAvailable, false);
    assert.equal(result.registration.reason, "The RDAP lookup timed out after 6 s.");
  });

  it("does not throw on another RDAP status or an unreadable body", async () => {
    stubFetch(doh({}), redirect("https://rdap.verisign.com/x"), () => json({}, { status: 503 }));
    assert.equal((await handler({ domain: "example.com" }, ctx)).registration.reason, "The RDAP server answered HTTP 503.");
    mock.restoreAll();
    stubFetch(doh({}), redirect("https://rdap.verisign.com/x"), () => new Response("<html>", { status: 200 }));
    assert.match((await handler({ domain: "example.com" }, ctx)).registration.reason, /could not be read/);
  });

  it("lists a failed record type as a warning and keeps the others", async () => {
    const answers = doh({ A: ["192.0.2.1"] });
    stubFetch((url, init) => {
      if (url.searchParams.get("type") === "TXT") throw new DOMException("timeout", "TimeoutError");
      if (url.searchParams.get("type") === "MX") return json({}, { status: 502 });
      return answers(url, init);
    }, () => json(RDAP_COM));
    const result = await handler({ domain: "example.com" }, ctx);
    assert.deepEqual(result.dns.A, ["192.0.2.1"]);
    assert.equal(result.dns.TXT, undefined);
    assert.deepEqual(result.warnings, ["MX lookup failed: HTTP 502.", "TXT lookup failed: timed out after 4 s."]);
  });

  for (const [name, answer] of [
    ["a non-array Answer", { Status: 0, Answer: "nope" }],
    ["an Answer object", { Status: 0, Answer: { type: 15, data: "0 ." } }],
    ["an entry without data", { Status: 0, Answer: [{ type: 15 }] }],
    ["a null entry", { Status: 0, Answer: [null] }],
    ["an entry with a numeric data", { Status: 0, Answer: [{ type: 15, data: 5 }] }],
  ] as const) {
    it(`turns ${name} into a warning and keeps the other record types`, async () => {
      const answers = doh({ A: ["192.0.2.1"] });
      stubFetch(
        (url, init) => (url.searchParams.get("type") === "MX" ? json(answer) : answers(url, init)),
        () => json(RDAP_COM),
      );
      const result = await handler({ domain: "example.com", recordTypes: ["A", "MX"] }, ctx);
      assert.deepEqual(result.dns, { A: ["192.0.2.1"] });
      assert.deepEqual(result.warnings, ["MX lookup failed: the answer is not DNS JSON."]);
    });
  }

  it("throws when every DNS lookup fails", async () => {
    stubFetch(() => json({}, { status: 500 }), () => json(RDAP_COM));
    await assert.rejects(
      handler({ domain: "example.com", recordTypes: ["A"] }, ctx),
      (error: unknown) => error instanceof FunctionError && error.errorCode === "DNS_WHOIS_DNS_UNAVAILABLE",
    );
  });

  it("warns and leaves out a type whose DNS answer is SERVFAIL or another error code", async () => {
    const answers = doh({ A: ["192.0.2.1"] });
    stubFetch((url, init) => {
      const type = url.searchParams.get("type");
      if (type === "MX") return json({ Status: 2 });
      if (type === "TXT") return json({ Status: 9 });
      return answers(url, init);
    }, () => json(RDAP_COM));
    const result = await handler({ domain: "example.com", recordTypes: ["A", "MX", "TXT"] }, ctx);
    assert.deepEqual(result.dns, { A: ["192.0.2.1"] });
    assert.deepEqual(result.warnings, ["MX lookup failed: DNS answered SERVFAIL.", "TXT lookup failed: DNS answered RCODE9."]);
    assert.equal(result.dnsStatus, "NOERROR");
  });

  it("faults when every DNS response has a failure code", async () => {
    stubFetch(
      (url) => json({ Status: url.searchParams.get("type") === "A" ? 2 : 5 }),
      () => json(RDAP_COM),
    );
    await assert.rejects(
      handler({ domain: "example.com", recordTypes: ["A", "MX"] }, ctx),
      (error: unknown) => error instanceof FunctionError && error.errorCode === "DNS_WHOIS_DNS_UNAVAILABLE",
    );
  });

  it("adds the cause code of a network failure to the warning", async () => {
    const answers = doh({ A: ["192.0.2.1"] });
    stubFetch((url, init) => {
      if (url.searchParams.get("type") === "MX") {
        throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }) });
      }
      if (url.searchParams.get("type") === "TXT") throw new TypeError("fetch failed");
      return answers(url, init);
    }, () => json(RDAP_COM));
    const result = await handler({ domain: "example.com", recordTypes: ["A", "MX", "TXT"] }, ctx);
    assert.deepEqual(result.warnings, ["MX lookup failed: fetch failed (ENOTFOUND).", "TXT lookup failed: fetch failed."]);
  });

  it("describes a null MX in the output schema", () => {
    assert.match(lookupOutput.properties.dns.properties.MX.description, /null MX \(RFC 7505\).*accepts no mail/);
  });

  it("throws on an unknown record type before any request", async () => {
    stubFetch(doh({}), () => json(RDAP_COM));
    await assert.rejects(
      handler({ domain: "example.com", recordTypes: ["PTR"] }, ctx),
      (error: unknown) => error instanceof FunctionError && error.errorCode === "DNS_WHOIS_INVALID_RECORD_TYPE",
    );
    assert.equal(calls.length, 0);
  });

  it("throws on an invalid domain before any request", async () => {
    stubFetch(doh({}), () => json(RDAP_COM));
    await assert.rejects(handler({ domain: "not a domain" }, ctx), FunctionError);
    assert.equal(calls.length, 0);
  });
});
