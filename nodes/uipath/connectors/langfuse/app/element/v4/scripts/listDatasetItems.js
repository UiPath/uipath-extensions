const badInput = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const b = res.body;
  let vendor = '';
  if (b && typeof b === 'object') {
    if (typeof b.message === 'string') vendor = b.message;
    else if (typeof b.error === 'string') vendor = b.error;
  } else if (typeof b === 'string') {
    vendor = b.slice(0, 300);
  }
  const s = res.status;
  const details = vendor ? ` Details: ${vendor}` : '';
  let message;
  if (s === 401) message = `Langfuse rejected the API keys of this connection when asked to ${doing} (HTTP 401). Check the public key, secret key and host URL, then re-authenticate the connection.${details}`;
  else if (s === 403) message = `The API key of this connection is not allowed to ${doing} (HTTP 403). Use a project-scoped API key of the project that holds the data.${details}`;
  else if (s === 404) message = `Langfuse found nothing to ${doing} (HTTP 404). Check the name or id you passed.${details}`;
  else if (s === 429) message = `Langfuse is rate limiting this connection (HTTP 429). Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.${details}`;
  else if (s >= 500) message = `Langfuse had an internal problem when asked to ${doing} (HTTP ${s}). Try again later.${details}`;
  else if (vendor) message = `${vendor} (HTTP ${s}). Check the inputs of the activity.`;
  else message = `Langfuse did not answer as expected when asked to ${doing} (HTTP ${s}).`;
  return {
    ok: false,
    status: res.ok ? 400 : s || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(b ?? null) },
  };
};

const clean = (obj) => {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  return out;
};

// Langfuse page/limit pagination: one vendor call per page.
const pagePosition = (q, max) => {
  let token = {};
  if (q.nextPage !== undefined && q.nextPage !== null && q.nextPage !== '') {
    try { token = intsvc.decodePageToken(q.nextPage); } catch (e) { token = null; }
    // The position is a page number: anything else is not a token of this activity.
    const next = token && typeof token === 'object' && (typeof token.next === 'string' || typeof token.next === 'number') ? Number(token.next) : NaN;
    if (!Number.isSafeInteger(next) || next < 1) {
      return { error: 'Next page is not a valid page token. Pass the token returned with the previous page, or leave it empty to read the first page.' };
    }
  }
  const pageSize = Math.min(Math.max(Number(token.pageSize ?? q.pageSize ?? 50) || 50, 1), max);
  const page = Math.max(Number(token.next ?? 1) || 1, 1);
  return { page, pageSize };
};

const pagedAnswer = (res, records, page, pageSize) => {
  const totalPages = Number(res.body?.meta?.totalPages ?? 0);
  const hasMore = totalPages > page;
  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: records,
  };
  intsvc.setPaginationHeaders(result, { current: String(page), next: hasMore ? String(page + 1) : '', pageSize, hasMore });
  return result;
};

async function execute(context) {
  const q = context.request?.query ?? {};
  if (q.version && !q.datasetName) return badInput('version needs datasetName. Pass the dataset name to read items at a point in time.');
  // A where clause is not supported: refuse it, so a filter is never silently dropped.
  if (q.where !== undefined && q.where !== null && q.where !== '') {
    return badInput('A where clause is not supported. Use the filter inputs of the activity instead.');
  }
  const position = pagePosition(q, 100);
  if (position.error) return badInput(position.error);
  const { page, pageSize } = position;
  const res = await intsvc.http({
    method: 'GET',
    url: '/api/public/dataset-items',
    query: clean({
      datasetName: q.datasetName,
      sourceTraceId: q.sourceTraceId,
      sourceObservationId: q.sourceObservationId,
      version: q.version,
      page,
      limit: pageSize,
    }),
  });
  if (!res.ok) return failure(res, 'list dataset items');
  const rows = Array.isArray(res.body?.data) ? res.body.data : [];
  return pagedAnswer(res, rows, page, pageSize);
}
