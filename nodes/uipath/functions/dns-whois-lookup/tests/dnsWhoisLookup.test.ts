import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { FunctionError, type FunctionContext } from "@uipath/coded-functions-js-sdk";
import lookup from "../functions/dnsWhoisLookup.ts";
import { joinTxt, normalizeDomain, parseAnswers, parseRdap, resolveRecordTypes } from "../functions/_lookup.ts";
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

function stubFetch(dns: Route, rdap: Route) {
  calls.length = 0;
  mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.hostname === "dns.google") return dns(url, init);
    if (url.hostname === "rdap.org") return rdap(url, init);
    throw new Error(`unexpected host ${url.hostname}`);
  });
}

afterEach(() => mock.restoreAll());

describe("normalizeDomain", () => {
  it("lowercases, strips the trailing dot and reads the host of a URL", () => {
    assert.equal(normalizeDomain("  Example.COM. "), "example.com");
    assert.equal(normalizeDomain("https://www.example.co.uk/path?q=1"), "www.example.co.uk");
    assert.equal(normalizeDomain("example.com/path"), "example.com");
    assert.equal(normalizeDomain("https://user:secret@Example.com:8443/x"), "example.com");
    assert.equal(normalizeDomain("example.com:53"), "example.com");
    assert.equal(normalizeDomain("_dmarc.example.com"), "_dmarc.example.com");
  });

  it("converts an international name to its xn-- form", () => {
    assert.equal(normalizeDomain("bücher.de"), "xn--bcher-kva.de");
  });

  for (const bad of ["example", "1.2.3.4", "-bad.com", "a..com", "exa mple.com", "http://", `${"a".repeat(64)}.com`]) {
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
});

describe("handler", () => {
  it("returns DNS records and the registration of a registered domain", async () => {
    stubFetch(
      doh({ A: ["93.184.215.14"], AAAA: ["2606:2800:21f:cb07:6820:80da:af6b:8b2c"], MX: ["0 ."], NS: ["a.iana-servers.net."], TXT: ['"v=spf1 -all"'] }),
      () => json(RDAP_COM, {}, "https://rdap.verisign.com/com/v1/domain/example.com"),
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
    stubFetch(doh({ CAA: ['0 issue "letsencrypt.org"'] }), () => json(RDAP_COM, {}, "https://rdap.verisign.com/x"));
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
    stubFetch(doh({}, 3), () => json({ errorCode: 404, title: "Not Found" }, { status: 404 }, "https://rdap.verisign.com/com/v1/domain/nope.com"));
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
    stubFetch(doh({}), () => json({}, { status: 503 }, "https://rdap.example/x"));
    assert.equal((await handler({ domain: "example.com" }, ctx)).registration.reason, "The RDAP server answered HTTP 503.");
    mock.restoreAll();
    stubFetch(doh({}), () => {
      const response = new Response("<html>", { status: 200 });
      Object.defineProperty(response, "url", { value: "https://rdap.example/x" });
      return response;
    });
    assert.match((await handler({ domain: "example.com" }, ctx)).registration.reason, /could not be read/);
  });

  it("lists a failed record type as a warning and keeps the others", async () => {
    const answers = doh({ A: ["192.0.2.1"] });
    stubFetch((url, init) => {
      if (url.searchParams.get("type") === "TXT") throw new DOMException("timeout", "TimeoutError");
      if (url.searchParams.get("type") === "MX") return json({}, { status: 502 });
      return answers(url, init);
    }, () => json(RDAP_COM, {}, "https://rdap.verisign.com/x"));
    const result = await handler({ domain: "example.com" }, ctx);
    assert.deepEqual(result.dns.A, ["192.0.2.1"]);
    assert.equal(result.dns.TXT, undefined);
    assert.deepEqual(result.warnings, ["MX lookup failed: HTTP 502.", "TXT lookup failed: timed out after 4 s."]);
  });

  it("throws when every DNS lookup fails", async () => {
    stubFetch(() => json({}, { status: 500 }), () => json(RDAP_COM, {}, "https://rdap.verisign.com/x"));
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
    }, () => json(RDAP_COM, {}, "https://rdap.verisign.com/x"));
    const result = await handler({ domain: "example.com", recordTypes: ["A", "MX", "TXT"] }, ctx);
    assert.deepEqual(result.dns, { A: ["192.0.2.1"] });
    assert.deepEqual(result.warnings, ["MX lookup failed: DNS answered SERVFAIL.", "TXT lookup failed: DNS answered RCODE9."]);
    assert.equal(result.dnsStatus, "NOERROR");
  });

  it("faults when every DNS response has a failure code", async () => {
    stubFetch(
      (url) => json({ Status: url.searchParams.get("type") === "A" ? 2 : 5 }),
      () => json(RDAP_COM, {}, "https://rdap.verisign.com/x"),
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
    }, () => json(RDAP_COM, {}, "https://rdap.verisign.com/x"));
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
