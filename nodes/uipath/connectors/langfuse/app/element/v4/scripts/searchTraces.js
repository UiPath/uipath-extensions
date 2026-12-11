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

const toList = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  if (Array.isArray(v)) return v.map(String).filter((x) => x !== '');
  return String(v).split(',').map((x) => x.trim()).filter((x) => x !== '');
};

// Langfuse cursor pagination: one vendor call per page; meta.cursor is absent on the last page.
const cursorPosition = (q, max) => {
  let token = {};
  if (q.nextPage !== undefined && q.nextPage !== null && q.nextPage !== '') {
    try { token = intsvc.decodePageToken(q.nextPage); } catch (e) { token = null; }
    if (!token || typeof token !== 'object' || !token.next) {
      return { error: 'Next page is not a valid page token. Pass the token returned with the previous page, or leave it empty to read the first page.' };
    }
  }
  const pageSize = Math.min(Math.max(Number(token.pageSize ?? q.pageSize ?? 50) || 50, 1), max);
  return { cursor: token.next || undefined, pageSize };
};

const cursorAnswer = (res, records, cursor, pageSize) => {
  const next = res.body?.meta?.cursor || '';
  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: records,
  };
  intsvc.setPaginationHeaders(result, { current: cursor ?? '', next, pageSize, hasMore: next !== '' });
  return result;
};

// A v4 trace is the set of observations sharing a traceId. Its root observation
// (isRootObservation=true) carries the trace-level attributes, so one root row = one trace.
const toTrace = (o) => clean({
  id: o.traceId,
  name: o.traceName ?? o.name,
  timestamp: o.startTime,
  endTime: o.endTime,
  userId: o.userId,
  sessionId: o.sessionId,
  tags: o.tags,
  release: o.release,
  version: o.version,
  environment: o.environment,
  level: o.level,
  public: o.public,
  input: o.input,
  output: o.output,
  latency: o.latency,
  rootObservationId: o.id,
});

async function execute(context) {
  const q = context.request?.query ?? {};
  // A where clause is not supported: refuse it, so a filter is never silently dropped.
  if (q.where !== undefined && q.where !== null && q.where !== '') {
    return badInput('A where clause is not supported. Use the filter inputs of the activity instead.');
  }
  const position = cursorPosition(q, 1000);
  if (position.error) return badInput(position.error);
  const { cursor, pageSize } = position;

  const filter = [];
  if (q.name) filter.push({ type: 'string', column: 'traceName', operator: '=', value: String(q.name) });
  const tags = toList(q.tags);
  if (tags && tags.length) filter.push({ type: 'arrayOptions', column: 'tags', operator: 'any of', value: tags });

  const query = clean({
    fields: 'core,basic,io,metrics,trace_context',
    isRootObservation: 'true',
    userId: q.userId,
    sessionId: q.sessionId,
    environment: q.environment,
    version: q.version,
    fromStartTime: q.fromTimestamp,
    toStartTime: q.toTimestamp,
    filter: filter.length ? JSON.stringify(filter) : undefined,
    limit: pageSize,
    cursor,
  });

  const res = await intsvc.http({ method: 'GET', url: '/api/public/v2/observations', query });
  if (!res.ok) return failure(res, 'search traces');
  const rows = Array.isArray(res.body?.data) ? res.body.data : [];
  // A trace can hold more than one span without a parent: keep the first row of each trace id.
  const seen = new Set();
  const traces = rows.map(toTrace).filter((t) => (seen.has(t.id) ? false : seen.add(t.id)));
  return cursorAnswer(res, traces, cursor, pageSize);
}
