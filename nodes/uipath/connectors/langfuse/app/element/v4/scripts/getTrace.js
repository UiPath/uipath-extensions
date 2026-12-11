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

const requireQuery = (q, name, what) => {
  const v = q[name];
  if (v === undefined || v === null || String(v).trim() === '') {
    return badInput(`${name} is missing. Pass the ${what}.`);
  }
  return null;
};

const FIELDS = 'core,basic,time,io,metadata,model,usage,prompt,metrics,trace_context';

async function execute(context) {
  const ID_PARAM = 'id';
  const q = context.request?.query ?? {};
  const missing = requireQuery(q, ID_PARAM, 'id of the trace to read (32 hex characters)');
  if (missing) return missing;
  const traceId = String(q[ID_PARAM]).trim();

  // A trace is rebuilt from its observations. Read up to 4 pages of 1000 rows.
  const rows = [];
  let cursor;
  for (let call = 0; call < 4; call += 1) {
    const res = await intsvc.http({
      method: 'GET',
      url: '/api/public/v2/observations',
      query: clean({
        traceId,
        fields: FIELDS,
        fromStartTime: q.fromTimestamp,
        toStartTime: q.toTimestamp,
        limit: 1000,
        cursor,
      }),
    });
    if (!res.ok) return failure(res, 'read the trace');
    if (Array.isArray(res.body?.data)) rows.push(...res.body.data);
    cursor = res.body?.meta?.cursor;
    if (!cursor) break;
  }

  // More observations remain after 4 pages: partial totals would be wrong, so fail and point to the paged activity.
  if (cursor) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { message: `Trace '${traceId}' has more than ${rows.length} observations, which is more than Get Trace reads in one call. Use Search Observations with traceId to page through them.` },
    };
  }

  if (rows.length === 0) {
    return {
      ok: false,
      status: 404,
      headers: { 'content-type': 'application/json' },
      body: { message: `Langfuse has no trace with the id '${traceId}'. Check the trace id, or widen fromTimestamp and toTimestamp.` },
    };
  }

  const root = rows.find((o) => o.isRootObservation === true) ?? rows.find((o) => !o.parentObservationId) ?? rows[0];
  const starts = rows.map((o) => Date.parse(o.startTime)).filter((t) => !Number.isNaN(t));
  const ends = rows.map((o) => Date.parse(o.endTime ?? o.startTime)).filter((t) => !Number.isNaN(t));
  const first = starts.length ? Math.min(...starts) : NaN;
  const last = ends.length ? Math.max(...ends) : NaN;
  const totalCost = rows.reduce((sum, o) => sum + (typeof o.totalCost === 'number' ? o.totalCost : 0), 0);

  const trace = clean({
    id: traceId,
    name: root.traceName ?? root.name,
    timestamp: Number.isNaN(first) ? root.startTime : new Date(first).toISOString(),
    endTime: Number.isNaN(last) ? root.endTime : new Date(last).toISOString(),
    userId: root.userId,
    sessionId: root.sessionId,
    tags: root.tags,
    release: root.release,
    version: root.version,
    environment: root.environment,
    public: root.public,
    input: root.input,
    output: root.output,
    metadata: root.metadata,
    rootObservationId: root.id,
    totalCost,
    latency: Number.isNaN(first) || Number.isNaN(last) ? undefined : (last - first) / 1000,
    observationCount: rows.length,
    observations: rows,
  });
  return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: trace };
}
