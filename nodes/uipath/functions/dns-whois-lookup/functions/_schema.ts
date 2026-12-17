import type { JsonSchema } from "@uipath/coded-functions-js-sdk";

// `const S` keeps the literal types the handler is inferred from; `as const` would
// make the arrays readonly, which the SDK's JsonSchema rejects.
const schema = <const S extends JsonSchema>(value: S): S => value;

export const RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const DEFAULT_RECORD_TYPES: RecordType[] = ["A", "AAAA", "MX", "NS", "TXT"];

export const lookupInput = schema({
  type: "object",
  properties: {
    domain: {
      type: "string",
      minLength: 1,
      maxLength: 300,
      description:
        "Domain to look up, for example example.com. A URL such as https://www.example.com/page is accepted and its host is used. Registration data exists only for the registered domain, so pass example.co.uk rather than www.example.co.uk to get it.",
    },
    recordTypes: {
      type: "array",
      items: { type: "string", enum: [...RECORD_TYPES] },
      uniqueItems: true,
      maxItems: 8,
      description:
        "DNS record types to return: A, AAAA, CNAME, MX, NS, TXT, SOA or CAA. Empty returns A, AAAA, MX, NS and TXT.",
    },
  },
  required: ["domain"],
  additionalProperties: false,
});

export const lookupOutput = schema({
  type: "object",
  properties: {
    domain: {
      type: "string",
      description: "The domain that was looked up, in lowercase ASCII (an international name is in its xn-- form).",
    },
    dnsStatus: {
      type: "string",
      description:
        "DNS response code: NOERROR when the name exists, or NXDOMAIN when it does not. A lookup that gets any other code, such as SERVFAIL, is left out of dns and named in warnings.",
    },
    dns: {
      type: "object",
      description:
        "Records found for each requested type. A type that was not requested is left out, and so is a type whose lookup failed (see warnings). A type with no records is an empty list.",
      properties: {
        A: { type: "array", items: { type: "string" }, description: "IPv4 addresses." },
        AAAA: { type: "array", items: { type: "string" }, description: "IPv6 addresses." },
        CNAME: { type: "array", items: { type: "string" }, description: "Canonical names this name points to." },
        MX: {
          type: "array",
          description:
            "Mail servers, lowest priority number first. A single entry with an empty exchange is a null MX (RFC 7505): the domain accepts no mail.",
          items: {
            type: "object",
            properties: {
              priority: { type: "integer", description: "Preference; lower is tried first." },
              exchange: { type: "string", description: "Host name of the mail server." },
            },
            required: ["priority", "exchange"],
            additionalProperties: false,
          },
        },
        NS: { type: "array", items: { type: "string" }, description: "Name servers of the domain." },
        TXT: { type: "array", items: { type: "string" }, description: "Text records, each joined into one string, such as SPF or site verification values." },
        SOA: { type: "array", items: { type: "string" }, description: "Start of authority record as text: primary server, contact, serial, refresh, retry, expire, minimum TTL." },
        CAA: { type: "array", items: { type: "string" }, description: 'Certificate authority rules as text, for example 0 issue "letsencrypt.org".' },
      },
      additionalProperties: false,
    },
    registration: {
      type: "object",
      description:
        "Registration data from RDAP, the successor of WHOIS. Fields that the registry does not publish are empty.",
      properties: {
        rdapAvailable: {
          type: "boolean",
          description: "True when an RDAP server answered for this domain. False when the top-level domain has no RDAP service or the lookup failed; reason says which.",
        },
        registered: {
          type: "boolean",
          description: "True when the registry holds a record for the domain. False when it has none or rdapAvailable is false.",
        },
        reason: {
          type: "string",
          description: "Why there is no registration data. Empty when the record was found.",
        },
        registrar: { type: "string", description: "Name of the registrar." },
        registrarIanaId: { type: "string", description: "IANA registrar ID, when the registry gives one." },
        created: { type: "string", description: "Registration date, ISO 8601." },
        expires: { type: "string", description: "Expiration date, ISO 8601." },
        updated: { type: "string", description: "Date of the last change to the record, ISO 8601." },
        status: { type: "array", items: { type: "string" }, description: "Registry status codes, for example client transfer prohibited." },
        nameservers: { type: "array", items: { type: "string" }, description: "Name servers listed by the registry, in lowercase." },
        dnssec: { type: "boolean", description: "True when the registry says the delegation is signed with DNSSEC." },
        source: { type: "string", description: "URL of the RDAP server that answered." },
      },
      required: [
        "rdapAvailable",
        "registered",
        "reason",
        "registrar",
        "registrarIanaId",
        "created",
        "expires",
        "updated",
        "status",
        "nameservers",
        "dnssec",
        "source",
      ],
      additionalProperties: false,
    },
    warnings: { type: "array", items: { type: "string" }, description: "DNS lookups that failed, for example a timeout for one record type. Empty when every DNS lookup answered. A failed RDAP lookup is not listed here: see registration.reason." },
  },
  required: ["domain", "dnsStatus", "dns", "registration", "warnings"],
  additionalProperties: false,
});
