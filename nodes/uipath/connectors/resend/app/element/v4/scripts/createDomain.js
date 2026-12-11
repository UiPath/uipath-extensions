// ---- shared helpers (copied into each script: scripts cannot import) ----
const JSON_HEADERS = { 'content-type': 'application/json' };
const empty = (v) => v === undefined || v === null || v === '';
const bad = (message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { message } });

const FIX = {
  missing_api_key: 'Add the API key to the connection',
  invalid_api_key: 'Create a new API key in Resend and update the connection',
  restricted_api_key: 'This connection uses a Sending access key, which can only send emails. Create the connection again with a Full access key',
  invalid_access: 'Use an API key with access to this data',
  validation_error: 'Check the inputs',
  missing_required_field: 'Fill in the required inputs',
  invalid_from_address: 'Use an address on a domain verified in Resend, for example Acme <billing@acme.com>',
  invalid_idempotency_key: 'Use an idempotency key of 1 to 256 characters',
  invalid_idempotent_request: 'Use a new idempotency key for a different request',
  concurrent_idempotent_requests: 'Wait for the first request with this idempotency key to finish',
  rate_limit_exceeded: 'Wait {retry} and try again',
  daily_quota_exceeded: 'Wait until the daily quota resets, or upgrade the Resend plan',
  monthly_quota_exceeded: 'Wait for the next billing period, or upgrade the Resend plan',
  security_error: 'Check the request and try again',
  forge_not_enabled: 'Enable Forge for this domain in Resend first',
  application_error: 'Try again later',
  internal_server_error: 'Try again later',
  service_unavailable: 'Try again later',
};

// Resend errors look like { statusCode, name, message }.
const failure = (res, doing, what) => {
  let b = res.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { /* keep text */ } }
  const o = b && typeof b === 'object' ? b : {};
  const code = typeof o.name === 'string' ? o.name : '';
  const vmsg = typeof o.message === 'string' ? o.message.trim().replace(/\.$/, '') : '';
  const retry = res.headers?.['retry-after'];
  const fill = (s) => s.replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const tag = code ? ` (${code})` : '';
  let message;
  if (res.status === 404 || code === 'not_found') {
    message = `Resend could not find the ${what}${tag}. Check the ${what} ID.`;
  } else if (vmsg) {
    const fix = FIX[code] || (res.status >= 500 ? 'Try again later' : 'Check the inputs');
    message = `Resend could not ${doing}: ${vmsg}${tag}. ${fill(fix)}.`;
  } else if (code) {
    message = `Resend returned an error${tag} when asked to ${doing}.${FIX[code] ? ` ${fill(FIX[code])}.` : ''}`;
  } else {
    message = `Resend did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  }
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

// A list of addresses or ids: an array as is, or comma-separated text. Returns undefined when empty.
const list = (v) => {
  if (empty(v)) return undefined;
  const arr = Array.isArray(v) ? v : String(v).split(',');
  const out = arr.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => !empty(x));
  return out.length ? out : undefined;
};

// A boolean input, from a boolean or the text true/false. Returns { value } or { error }.
const bool = (v, label) => {
  if (empty(v)) return { value: undefined };
  if (v === true || v === false) return { value: v };
  const s = String(v).toLowerCase();
  if (s === 'true') return { value: true };
  if (s === 'false') return { value: false };
  return { error: `${label} must be true or false. Got '${v}'.` };
};

// An object input, from an object or JSON text. Returns { value } or { error }.
const obj = (v, label) => {
  if (empty(v)) return { value: undefined };
  if (typeof v === 'object') return { value: v };
  try { return { value: JSON.parse(String(v)) }; } catch (e) {
    return { error: `${label} must be a JSON value, for example {"key":"value"}.` };
  }
};

// Copy the non-empty inputs named in keys.
const pick = (src, keys) => {
  const out = {};
  for (const k of keys) if (!empty(src?.[k])) out[k] = src[k];
  return out;
};

// The id a method declares in its query, checked.
const idOf = (query, param, what) => {
  const v = query?.[param];
  return empty(v) ? { error: `${param} is missing. Pass the ID of the ${what}.` } : { value: String(v) };
};

// One page of a Resend cursor list: { object: 'list', has_more, data }.
const listPage = async (context, url, extra, doing, what) => {
  const { pageSize: asked, nextPage, where, ...rest } = context.request?.query ?? {};
  // A where clause is not supported: refuse it, so a filter is never silently dropped.
  if (!empty(where)) {
    return bad(`A where clause is not supported.${extra.length ? ` Filter with ${extra.join(', ')} instead.` : ' Remove it.'}`);
  }
  // A token that cannot be read is an error, not the first page.
  let page = {};
  if (!empty(nextPage)) {
    try { page = intsvc.decodePageToken(nextPage); } catch (e) { page = null; }
    if (!page || typeof page !== 'object' || empty(page.next)) {
      return bad('Next page is not a valid page token. Pass the token returned with the previous page, or leave it empty to read the first page.');
    }
  }
  const pageSize = Math.min(Math.max(Number(page.pageSize ?? asked ?? 100) || 100, 1), 100);
  const query = { ...pick(rest, extra), limit: pageSize };
  if (!empty(page.next)) query.after = page.next;
  const res = await intsvc.http({ method: 'GET', url, query });
  if (!res.ok) return failure(res, doing, what);
  // A 2xx without a data array is not an empty list: report it, with the vendor's body.
  if (!Array.isArray(res.body?.data)) return failure({ ...res, body: res.body, ok: true }, doing, what);
  const records = res.body.data;
  const last = records.length ? records[records.length - 1]?.id : undefined;
  const hasMore = res.body?.has_more === true && !empty(last);
  const result = { ok: true, status: 200, headers: { 'content-type': res.headers?.['content-type'] ?? 'application/json' }, body: records };
  intsvc.setPaginationHeaders(result, { current: page.next ?? '', next: hasMore ? String(last) : '', pageSize, hasMore });
  return result;
};
// ---- end helpers ----

// Tracking, TLS and capability inputs shared by create and update. Returns { value } or { error }.
const domainOptions = (input) => {
  const open = bool(input.open_tracking, 'Open tracking');
  const click = bool(input.click_tracking, 'Click tracking');
  const err = [open, click].find((x) => x.error);
  if (err) return { error: err.error };
  const out = pick(input, ['tracking_subdomain', 'tls']);
  if (!empty(out.tls) && !['opportunistic', 'enforced'].includes(out.tls)) {
    return { error: `TLS must be opportunistic or enforced. Got '${out.tls}'.` };
  }
  if (open.value !== undefined) out.open_tracking = open.value;
  if (click.value !== undefined) out.click_tracking = click.value;
  const caps = {};
  for (const k of ['sending', 'receiving']) {
    if (empty(input[k])) continue;
    if (!['enabled', 'disabled'].includes(input[k])) return { error: `${k === 'sending' ? 'Sending' : 'Receiving'} must be enabled or disabled. Got '${input[k]}'.` };
    caps[k] = input[k];
  }
  if (Object.keys(caps).length) out.capabilities = caps;
  return { value: out };
};

// Resend accepts a name it already has and makes a second domain. Look for the name first.
// A script may make only a few calls, so the lookup reads at most 3 pages and leaves one call for the create.
// Returns { hit } for an existing domain, {} when the whole list was read without a match, or { error }.
const LOOKUP_PAGES = 3;
const findDomain = async (name) => {
  const wanted = String(name).trim().toLowerCase();
  let after;
  for (let i = 0; i < LOOKUP_PAGES; i += 1) {
    const query = { limit: 100 };
    if (!empty(after)) query.after = after;
    const res = await intsvc.http({ method: 'GET', url: '/domains', query });
    // A lookup that fails is an error: without it the name cannot be checked.
    if (!res.ok) return { error: failure(res, 'check for an existing domain', 'domain') };
    if (!Array.isArray(res.body?.data)) return { error: failure({ ...res, ok: true }, 'check for an existing domain', 'domain') };
    const hit = res.body.data.find((d) => String(d?.name ?? '').toLowerCase() === wanted);
    if (hit) return { hit };
    const last = res.body.data.length ? res.body.data[res.body.data.length - 1]?.id : undefined;
    if (res.body.has_more !== true || empty(last)) return {};
    after = last;
  }
  return { error: bad(`Resend has more than ${LOOKUP_PAGES * 100} domains, so Create Domain could not check whether ${name} already exists. Check the name with List Domains, or create the domain in Resend.`) };
};

// Create Domain: POST /domains.
async function execute(context) {
  const input = context.request?.body ?? {};
  if (empty(input.name)) return bad('Name is missing. Pass the domain name, for example example.com.');
  const opts = domainOptions(input);
  if (opts.error) return bad(opts.error);
  const regions = ['us-east-1', 'eu-west-1', 'sa-east-1', 'ap-northeast-1'];
  if (!empty(input.region) && !regions.includes(input.region)) {
    return bad(`Region must be one of ${regions.join(', ')}. Got '${input.region}'.`);
  }
  const found = await findDomain(input.name);
  if (found.error) return found.error;
  const existing = found.hit;
  if (existing) {
    return {
      ok: false,
      status: 409,
      headers: JSON_HEADERS,
      body: { message: `Resend already has a domain named ${existing.name} (ID ${existing.id}). Use that domain, or delete it before creating it again.`, id: existing.id },
    };
  }
  const body = { ...pick(input, ['name', 'region', 'custom_return_path']), ...opts.value };
  const res = await intsvc.http({ method: 'POST', url: '/domains', body });
  if (!res.ok) return failure(res, 'create the domain', 'domain');
  return res;
}
