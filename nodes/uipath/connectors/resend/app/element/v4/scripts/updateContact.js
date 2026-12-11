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

// Update Contact: PATCH /contacts/{id or email}.
async function execute(context) {
  const id = idOf(context.request?.query, 'id', 'contact');
  if (id.error) return bad(id.error);
  const input = context.request?.body ?? {};
  const unsub = bool(input.unsubscribed, 'Unsubscribed');
  const props = obj(input.properties, 'Properties');
  const err = [unsub, props].find((x) => x.error);
  if (err) return bad(err.error);
  const body = pick(input, ['first_name', 'last_name']);
  if (unsub.value !== undefined) body.unsubscribed = unsub.value;
  if (props.value) body.properties = props.value;
  if (Object.keys(body).length === 0) return bad('Nothing to update. Pass at least one of First name, Last name, Unsubscribed or Properties.');
  const res = await intsvc.http({ method: 'PATCH', url: `/contacts/${encodeURIComponent(id.value)}`, body });
  if (!res.ok) return failure(res, 'update the contact', 'contact');
  return res;
}
