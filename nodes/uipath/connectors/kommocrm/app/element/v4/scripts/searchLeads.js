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

// Search Leads: GET /api/v4/leads, one page per call.
async function execute(context) {
  const q = context.request?.query ?? {};
  // A where clause is not supported: refuse it, so a filter is never silently dropped.
  if (!empty(q.where)) return bad('A where clause is not supported. Filter with the Search Leads inputs instead.');
  // A token that cannot be read is an error, not the first page.
  let page = {};
  if (!empty(q.nextPage)) {
    try { page = intsvc.decodePageToken(q.nextPage); } catch (e) { page = null; }
    // The position is a page number: anything else is not a token of this activity.
    const next = page && typeof page === 'object' && (typeof page.next === 'string' || typeof page.next === 'number') ? Number(page.next) : NaN;
    if (!Number.isSafeInteger(next) || next < 1) {
      return bad('Next page is not a valid page token. Pass the token returned with the previous page, or leave it empty to read the first page.');
    }
  }
  const pageSize = Math.min(Math.max(Number(page.pageSize ?? q.pageSize ?? 50) || 50, 1), 250);
  const pageNo = Number(page.next ?? 1) || 1;

  const pipeline = intInput(q.pipelineId, 'Pipeline');
  const status = intInput(q.statusId, 'Status');
  const owner = intInput(q.responsibleUserId, 'Responsible user');
  const from = unixInput(q.createdFrom, 'Created from');
  const to = unixInput(q.createdTo, 'Created to');
  const updated = unixInput(q.updatedFrom, 'Updated from');
  const firstError = [pipeline, status, owner, from, to, updated].find((x) => x.error);
  if (firstError) return bad(firstError.error);
  if (status.value !== undefined && pipeline.value === undefined) {
    return bad('Pipeline is missing. Kommo filters by status only within a pipeline: pick the pipeline of the status.');
  }

  const query = { page: pageNo, limit: pageSize, with: 'contacts', 'order[updated_at]': 'desc' };
  if (!empty(q.query)) query.query = String(q.query);
  if (status.value !== undefined) {
    query['filter[statuses][0][pipeline_id]'] = pipeline.value;
    query['filter[statuses][0][status_id]'] = status.value;
  } else if (pipeline.value !== undefined) {
    query['filter[pipeline_id][0]'] = pipeline.value;
  }
  if (owner.value !== undefined) query['filter[responsible_user_id][0]'] = owner.value;
  if (from.value !== undefined) query['filter[created_at][from]'] = from.value;
  if (to.value !== undefined) query['filter[created_at][to]'] = to.value;
  if (updated.value !== undefined) query['filter[updated_at][from]'] = updated.value;

  const res = await http({ method: 'GET', url: '/api/v4/leads', query });
  if (!res.ok) return failure(res, 'search leads');

  // Kommo answers 204 with no body when nothing matches.
  const leads = res.status === 204 ? [] : (res.body?._embedded?.leads ?? []);
  const hasMore = Boolean(res.body?._links?.next) && leads.length === pageSize;
  const result = okJson(leads);
  intsvc.setPaginationHeaders(result, {
    current: String(pageNo),
    next: hasMore ? String(pageNo + 1) : '',
    pageSize,
    hasMore,
  });
  return result;
}
