import { FunctionError } from "@uipath/coded-functions-js-sdk";
import { DEFAULT_RECORD_TYPES, RECORD_TYPES, type RecordType } from "./_schema.ts";

export const DNS_TIMEOUT_MS = 4000;
export const RDAP_TIMEOUT_MS = 6000;
export const MAX_DOH_BYTES = 256 * 1024;
export const MAX_RDAP_BYTES = 1024 * 1024;
// rdap.org sits behind Cloudflare, which answers 403 to the default "node" user agent.
const USER_AGENT = "uipath-dns-whois-lookup (+https://github.com/UiPath/uipath-extensions)";

const TYPE_CODES: Record<RecordType, number> = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  CAA: 257,
};

const RCODES = ["NOERROR", "FORMERR", "SERVFAIL", "NXDOMAIN", "NOTIMP", "REFUSED"];

export interface MxRecord {
  priority: number;
  exchange: string;
}

export type DnsRecords = Partial<Record<Exclude<RecordType, "MX">, string[]>> & {
  MX?: MxRecord[];
};

export interface Registration {
  rdapAvailable: boolean;
  registered: boolean;
  reason: string;
  registrar: string;
  registrarIanaId: string;
  created: string;
  expires: string;
  updated: string;
  status: string[];
  nameservers: string[];
  dnssec: boolean;
  source: string;
}

const invalidDomain = (value: string) =>
  new FunctionError(
    `"${value}" is not a domain name. Pass a name such as example.com.`,
    { errorCode: "DNS_WHOIS_INVALID_DOMAIN" },
  );

const LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/;

export function normalizeDomain(value: unknown): string {
  if (typeof value !== "string") throw invalidDomain(String(value));
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw invalidDomain(raw);
  }
  if (url.username || url.password) throw invalidDomain(raw);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const labels = host.split(".");
  if (
    host.length > 253 ||
    labels.length < 2 ||
    !labels.every((label) => LABEL.test(label)) ||
    !/[a-z]/.test(labels[labels.length - 1])
  ) {
    throw invalidDomain(raw);
  }
  return host;
}

export function resolveRecordTypes(value: unknown): RecordType[] {
  if (value === undefined || value === null) return DEFAULT_RECORD_TYPES;
  const known: readonly string[] = RECORD_TYPES;
  if (!Array.isArray(value) || !value.every((type) => typeof type === "string" && known.includes(type))) {
    throw new FunctionError(
      `recordTypes must be a list of ${RECORD_TYPES.join(", ")}.`,
      { errorCode: "DNS_WHOIS_INVALID_RECORD_TYPE" },
    );
  }
  return value.length ? [...new Set(value as RecordType[])] : DEFAULT_RECORD_TYPES;
}

const stripDot = (name: string) => name.replace(/\.$/, "").toLowerCase();

const QUOTED_CHUNK = '"(?:[^"\\\\]|\\\\.)*"';
const ONLY_QUOTED_CHUNKS = new RegExp(`^\\s*${QUOTED_CHUNK}(?:\\s+${QUOTED_CHUNK})*\\s*$`);

const unescapeChunk = (chunk: string) =>
  chunk.replace(/\\(\d{3}|.)/g, (_match, escape: string) =>
    escape.length === 3 ? String.fromCharCode(Number(escape)) : escape,
  );

export function joinTxt(data: string): string {
  if (!ONLY_QUOTED_CHUNKS.test(data)) return data;
  const chunks = data.match(new RegExp(QUOTED_CHUNK, "g")) ?? [];
  return chunks.map((chunk) => unescapeChunk(chunk.slice(1, -1))).join("");
}

interface DohAnswer {
  type: number;
  data: string;
}

interface DohResponse {
  Status: number;
  Answer?: DohAnswer[];
}

const isDohAnswerList = (value: unknown) =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) &&
    value.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.type === "number" &&
        typeof entry.data === "string",
    ));

export function parseAnswers(type: RecordType, body: DohResponse): string[] | MxRecord[] {
  const answers = (body.Answer ?? []).filter((answer) => answer.type === TYPE_CODES[type]);
  switch (type) {
    case "MX":
      return answers
        .map((answer) => {
          const [priority, exchange = ""] = answer.data.trim().split(/\s+/);
          return { priority: Number.parseInt(priority, 10), exchange: stripDot(exchange) };
        })
        .filter((mx) => Number.isInteger(mx.priority))
        .sort((a, b) => a.priority - b.priority);
    case "NS":
    case "CNAME":
      return answers.map((answer) => (answer.data === "." ? "." : stripDot(answer.data)));
    case "TXT":
      return answers.map((answer) => joinTxt(answer.data));
    default:
      return answers.map((answer) => answer.data);
  }
}

const causeCode = (error: Error) => {
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? `(${code})` : "";
};

const describeError = (error: unknown, timeoutMs: number) =>
  error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
    ? `timed out after ${timeoutMs / 1000} s`
    : error instanceof Error
      ? [error.message, causeCode(error)].filter(Boolean).join(" ")
      : String(error);

export async function readJsonCapped(response: Response, maxBytes: number): Promise<unknown> {
  const tooLarge = () => new Error(`the answer is larger than ${maxBytes / 1024} KB`);
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) return JSON.parse("");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function queryDns(domain: string, type: RecordType): Promise<DohResponse> {
  const response = await fetch(
    `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${encodeURIComponent(type)}`,
    {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(DNS_TIMEOUT_MS),
    },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await readJsonCapped(response, MAX_DOH_BYTES)) as DohResponse;
  if (typeof body?.Status !== "number" || !isDohAnswerList(body.Answer)) {
    throw new Error("the answer is not DNS JSON");
  }
  return body;
}

export async function lookupDns(domain: string, types: RecordType[]) {
  const results = await Promise.allSettled(types.map((type) => queryDns(domain, type)));
  const dns: DnsRecords = {};
  const warnings: string[] = [];
  const statuses: number[] = [];
  results.forEach((result, index) => {
    const type = types[index];
    if (result.status === "rejected") {
      warnings.push(`${type} lookup failed: ${describeError(result.reason, DNS_TIMEOUT_MS)}.`);
      return;
    }
    const status = result.value.Status;
    if (status !== 0 && status !== 3) {
      warnings.push(`${type} lookup failed: DNS answered ${RCODES[status] ?? `RCODE${status}`}.`);
      return;
    }
    statuses.push(status);
    (dns as Record<string, unknown>)[type] = parseAnswers(type, result.value);
  });
  if (statuses.length === 0) {
    throw new FunctionError(
      `DNS lookup failed for ${domain}. ${warnings.join(" ")}`,
      { errorCode: "DNS_WHOIS_DNS_UNAVAILABLE" },
    );
  }
  return { dnsStatus: statuses.includes(3) ? "NXDOMAIN" : "NOERROR", dns, warnings };
}

interface RdapEntity {
  roles?: string[];
  vcardArray?: unknown[];
  publicIds?: { type?: string; identifier?: string }[];
}

interface RdapDomain {
  objectClassName?: unknown;
  ldhName?: unknown;
  status?: string[];
  events?: { eventAction?: string; eventDate?: string }[];
  entities?: RdapEntity[];
  nameservers?: { ldhName?: string }[];
  secureDNS?: { delegationSigned?: boolean };
}

const emptyRegistration = (fields: Partial<Registration>): Registration => ({
  rdapAvailable: false,
  registered: false,
  reason: "",
  registrar: "",
  registrarIanaId: "",
  created: "",
  expires: "",
  updated: "",
  status: [],
  nameservers: [],
  dnssec: false,
  source: "",
  ...fields,
});

const text = (value: unknown) => (typeof value === "string" ? value : "");

export function isRdapDomain(body: unknown): body is RdapDomain {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const { objectClassName, ldhName } = body as RdapDomain;
  return objectClassName === "domain" || typeof ldhName === "string";
}

export function parseRdap(body: RdapDomain, source: string): Registration {
  const event = (action: string) =>
    text(body.events?.find((entry) => entry.eventAction === action)?.eventDate);
  const registrar = body.entities?.find(
    (entity) => Array.isArray(entity.roles) && entity.roles.includes("registrar"),
  );
  const card = registrar?.vcardArray?.[1];
  const fn = Array.isArray(card)
    ? card.find((property) => Array.isArray(property) && property[0] === "fn")
    : undefined;
  const name = Array.isArray(fn) ? fn[3] : undefined;
  const ianaId = registrar?.publicIds?.find((id) => id.type === "IANA Registrar ID")?.identifier;
  return emptyRegistration({
    rdapAvailable: true,
    registered: true,
    registrar: typeof name === "string" ? name : "",
    registrarIanaId: text(ianaId),
    created: event("registration"),
    expires: event("expiration"),
    updated: event("last changed"),
    status: Array.isArray(body.status)
      ? body.status.filter((entry): entry is string => typeof entry === "string")
      : [],
    nameservers: (body.nameservers ?? [])
      .map((ns) => (text(ns.ldhName) ? stripDot(text(ns.ldhName)) : ""))
      .filter(Boolean),
    dnssec: body.secureDNS?.delegationSigned === true,
    source,
  });
}

const tldOf = (domain: string) => domain.slice(domain.lastIndexOf(".") + 1);

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

const rdapInit = (): RequestInit => ({
  headers: { accept: "application/rdap+json, application/json", "user-agent": USER_AGENT },
  signal: AbortSignal.timeout(RDAP_TIMEOUT_MS),
  redirect: "manual",
});

// The registry RDAP servers this node may call after rdap.org redirects. The hosts come from
// the IANA RDAP bootstrap file for com, net, org, info, biz, ai, dev, app, xyz, uk, ca, online,
// site and tech. Each origin is a literal so the outbound-hosts gate can read it. A redirect to
// any other host is refused, whatever name it uses and wherever that name resolves.
const REGISTRY_REQUESTS: Record<string, (path: string) => Promise<Response>> = {
  "rdap.verisign.com": (path) => fetch(`https://rdap.verisign.com/${path}`, rdapInit()),
  "rdap.publicinterestregistry.org": (path) =>
    fetch(`https://rdap.publicinterestregistry.org/${path}`, rdapInit()),
  "rdap.identitydigital.services": (path) =>
    fetch(`https://rdap.identitydigital.services/${path}`, rdapInit()),
  "rdap.nic.biz": (path) => fetch(`https://rdap.nic.biz/${path}`, rdapInit()),
  "pubapi.registry.google": (path) => fetch(`https://pubapi.registry.google/${path}`, rdapInit()),
  "rdap.centralnic.com": (path) => fetch(`https://rdap.centralnic.com/${path}`, rdapInit()),
  "rdap.nominet.uk": (path) => fetch(`https://rdap.nominet.uk/${path}`, rdapInit()),
  "rdap.ca.fury.ca": (path) => fetch(`https://rdap.ca.fury.ca/${path}`, rdapInit()),
  "rdap.radix.host": (path) => fetch(`https://rdap.radix.host/${path}`, rdapInit()),
};

// Returns the request for a redirect target, or undefined when the target is not an https URL
// on a listed registry host without credentials or a port.
function registryRequest(
  location: string | null,
  base: string,
): { send: () => Promise<Response>; href: string } | undefined {
  if (!location) return undefined;
  let target: URL;
  try {
    target = new URL(location, base);
  } catch {
    return undefined;
  }
  const send = Object.hasOwn(REGISTRY_REQUESTS, target.hostname)
    ? REGISTRY_REQUESTS[target.hostname]
    : undefined;
  const refused =
    !send ||
    target.protocol !== "https:" ||
    target.username !== "" ||
    target.password !== "" ||
    target.port !== "";
  if (refused) return undefined;
  return { send: () => send(target.pathname.slice(1) + target.search), href: target.href };
}

async function fetchRdap(domain: string): Promise<{ response: Response; requested: string }> {
  const requested = `https://rdap.org/domain/${encodeURIComponent(domain)}`;
  const first = await fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, rdapInit());
  if (!REDIRECT_STATUSES.includes(first.status)) return { response: first, requested };
  await first.body?.cancel();
  const target = registryRequest(first.headers.get("location"), requested);
  if (!target) throw new RedirectRefused();
  return { response: await target.send(), requested: target.href };
}

class RedirectRefused extends Error {
  constructor() {
    super("was sent to a location that is not allowed, so it was not followed");
  }
}

export async function lookupRegistration(domain: string): Promise<Registration> {
  let response: Response;
  let requested: string;
  try {
    ({ response, requested } = await fetchRdap(domain));
  } catch (error) {
    return emptyRegistration({
      reason: `The RDAP lookup ${describeError(error, RDAP_TIMEOUT_MS)}.`,
    });
  }
  const source = response.url || requested;
  const answeredByRegistry = new URL(source).hostname !== "rdap.org";
  if (response.status === 404) {
    return answeredByRegistry
      ? emptyRegistration({
          rdapAvailable: true,
          reason:
            "The registry has no record of this name. It is not registered, or it is a subdomain: pass the registered domain, such as example.com.",
          source,
        })
      : emptyRegistration({
          reason: `The .${tldOf(domain)} registry offers no RDAP service, so no registration data is available.`,
        });
  }
  if (response.status === 429) {
    const retry = response.headers.get("retry-after");
    return emptyRegistration({
      reason: `The RDAP server is rate limiting requests (HTTP 429)${retry ? `; retry after ${retry} s` : ""}.`,
      source,
    });
  }
  if (!response.ok) {
    return emptyRegistration({
      reason: `The RDAP server answered HTTP ${response.status}.`,
      source,
    });
  }
  try {
    const body = await readJsonCapped(response, MAX_RDAP_BYTES);
    if (!isRdapDomain(body)) {
      return emptyRegistration({ reason: "The RDAP answer is not a domain record.", source });
    }
    return parseRdap(body, source);
  } catch (error) {
    return emptyRegistration({
      reason: `The RDAP answer could not be read: ${describeError(error, RDAP_TIMEOUT_MS)}.`,
      source,
    });
  }
}
