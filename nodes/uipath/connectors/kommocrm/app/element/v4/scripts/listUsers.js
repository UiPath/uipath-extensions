// ---- shared helpers (copied into each script: scripts cannot import) ----
// Kommo answers application/hal+json, which arrives as a string body: parse it.
const http = async (opts) => {
  const r = await intsvc.http(opts);
  if (typeof r.body === 'string' && r.body.trim()) {
    try { return { ...r, body: JSON.parse(r.body) }; } catch (e) { /* not JSON: keep the text */ }
  }
  return r;
};

const JSON_HEADERS = { 'content-type': 'application/json' };

const bad = (message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { message } });

const failure = (res, doing, notFound) => {
  const b = res.body && typeof res.body === 'object' ? res.body : {};
  const retry = res.headers?.['retry-after'];
  const details = (Array.isArray(b['validation-errors']) ? b['validation-errors'] : [])
    .flatMap((e) => (Array.isArray(e?.errors) ? e.errors : []))
    .map((e) => `${e.path}: ${e.detail} (${e.code})`);
  // Some calls (a by-id update) answer 400 with errors: { "<id>": "Lead not found" }.
  const errMap = b.errors && typeof b.errors === 'object' && !Array.isArray(b.errors)
    ? Object.entries(b.errors).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`) : [];
  details.push(...errMap);
  const isNotFound = res.status === 404 || (res.status === 400 && errMap.some((e) => /not found/i.test(e)));
  const tail = details.length ? ` Details: ${details.join('; ')}` : '';
  let message;
  if (res.status === 401) {
    message = 'Kommo rejected the long-lived token of this connection (HTTP 401). Generate a new long-lived token in your Kommo private integration and update the connection.';
  } else if (res.status === 402) {
    message = 'Kommo refused the request because the account plan does not include API access (HTTP 402). Check the Kommo subscription.';
  } else if (res.status === 403) {
    message = `Kommo denied access when asked to ${doing} (HTTP 403). Check that the user who owns the token has rights to this data.`;
  } else if (isNotFound && notFound) {
    message = notFound;
  } else if (res.status === 429) {
    message = `Kommo is rate limiting this connection (HTTP 429). Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  } else if (res.status >= 500) {
    message = `Kommo had an internal error when asked to ${doing} (HTTP ${res.status}). Try again later.`;
  } else if (b.detail || b.title) {
    message = `Kommo could not ${doing}: ${b.detail || b.title} (HTTP ${res.status}). Check the inputs.`;
  } else {
    message = `Kommo did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  }
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message: message + tail, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

const empty = (v) => v === undefined || v === null || v === '';

// An integer id input. Returns { value } or { error }.
const intInput = (v, label) => {
  if (empty(v)) return { value: undefined };
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) return { error: `${label} must be a positive whole number. Got '${v}'.` };
  return { value: n };
};

// A date input (ISO 8601 text or Unix seconds) as Unix seconds. Returns { value } or { error }.
const unixInput = (v, label) => {
  if (empty(v)) return { value: undefined };
  if (/^\d+$/.test(String(v))) return { value: Number(v) };
  const ms = Date.parse(String(v));
  if (Number.isNaN(ms)) return { error: `${label} is not a valid date. Use ISO 8601 such as 2026-12-31T17:00:00Z, or Unix seconds.` };
  return { value: Math.floor(ms / 1000) };
};

const okJson = (body) => ({ ok: true, status: 200, headers: JSON_HEADERS, body });
// ---- end helpers ----

// Lookup: Kommo users, for responsible_user_id pickers.
// Kommo pages users with page and limit (at most 250), and answers 204 past the last page.
async function execute(context) {
  const { pageSize: asked, nextPage } = context.request?.query ?? {};
  const page = intsvc.decodePageToken(nextPage) ?? {};
  const pageSize = Math.min(Math.max(Number(page.pageSize ?? asked ?? 250) || 250, 1), 250);
  const current = Number(page.next ?? 1) || 1;

  const res = await http({ method: 'GET', url: '/api/v4/users', query: { page: current, limit: pageSize } });
  if (res.status === 204) {
    const none = okJson([]);
    intsvc.setPaginationHeaders(none, { current: String(current), next: '', pageSize, hasMore: false });
    return none;
  }
  if (!res.ok) return failure(res, 'list users');

  const users = res.body?._embedded?.users ?? [];
  const hasMore = Boolean(res.body?._links?.next?.href) && users.length > 0;
  const result = okJson(users.map((u) => ({ id: u.id, name: u.name, email: u.email })));
  intsvc.setPaginationHeaders(result, { current: String(current), next: hasMore ? String(current + 1) : '', pageSize, hasMore });
  return result;
}
