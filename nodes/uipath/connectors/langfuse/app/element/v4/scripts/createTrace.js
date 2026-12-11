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

const hex = (n) => {
  let s = '';
  for (let i = 0; i < n; i += 1) s += Math.floor(Math.random() * 16).toString(16);
  return s;
};

const toNano = (value) => {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : `${ms}000000`;
};

const toBool = (v) => (v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined);

const asText = (v) => {
  if (v === undefined || v === null || v === '') return undefined;
  return typeof v === 'string' ? v : JSON.stringify(v);
};

const attr = (key, v) => {
  if (v === undefined || v === null || v === '') return null;
  if (Array.isArray(v)) return { key, value: { arrayValue: { values: v.map((x) => ({ stringValue: String(x) })) } } };
  if (typeof v === 'boolean') return { key, value: { boolValue: v } };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { key, value: { intValue: String(v) } } : { key, value: { doubleValue: v } };
  }
  return { key, value: { stringValue: String(v) } };
};

const metadataAttrs = (prefix, metadata) => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return [];
  return Object.entries(metadata).map(([k, v]) => attr(`${prefix}.${k}`, asText(v)));
};

const parseMaybeJson = (v) => {
  if (typeof v !== 'string') return { value: v };
  const t = v.trim();
  if (t === '') return { value: undefined };
  try {
    return { value: JSON.parse(t) };
  } catch (e) {
    return { error: true };
  }
};

const exportSpan = async (span) => {
  const res = await intsvc.http({
    method: 'POST',
    url: '/api/public/otel/v1/traces',
    headers: { 'content-type': 'application/json', 'x-langfuse-ingestion-version': '4' },
    body: {
      resourceSpans: [{
        resource: { attributes: [attr('service.name', 'uipath-integration-service')] },
        scopeSpans: [{ scope: { name: 'uipath-langfuse-connector', version: '1.0.0' }, spans: [span] }],
      }],
    },
  });
  return res;
};

const rejected = (res) => {
  const p = res.body?.partialSuccess;
  return p && Number(p.rejectedSpans ?? 0) > 0 ? p : null;
};

// Langfuse v4 ingests traces through OpenTelemetry. A trace is created as its root span,
// carrying the trace attributes.
async function execute(context) {
  const b = context.request?.body ?? {};
  if (!b.name || String(b.name).trim() === '') return badInput('name is missing. Pass a name for the trace.');

  const traceId = b.id ? String(b.id).trim().toLowerCase() : hex(32);
  if (!/^[0-9a-f]{32}$/.test(traceId) || /^0+$/.test(traceId)) {
    return badInput('id is not a valid trace id. Pass 32 hexadecimal characters (OpenTelemetry trace id), or leave it empty to generate one.');
  }
  const timestamp = b.timestamp || new Date().toISOString();
  const start = toNano(timestamp);
  if (!start) return badInput('timestamp is not a date. Pass an ISO 8601 date-time, for example 2026-01-31T10:00:00Z.');
  const endValue = b.endTimestamp || timestamp;
  const end = toNano(endValue);
  if (!end) return badInput('endTimestamp is not a date. Pass an ISO 8601 date-time, for example 2026-01-31T10:00:05Z.');
  if (Date.parse(endValue) < Date.parse(timestamp)) return badInput('endTimestamp is before timestamp. Check both values.');

  let metadata = b.metadata;
  if (typeof metadata === 'string') {
    const parsed = parseMaybeJson(metadata);
    if (parsed.error || (parsed.value !== undefined && (typeof parsed.value !== 'object' || Array.isArray(parsed.value)))) {
      return badInput('metadata is not a JSON object. Pass an object such as {"customer":"acme"}.');
    }
    metadata = parsed.value;
  }

  const spanId = hex(16);
  const tags = toList(b.tags);
  const input = asText(b.input);
  const output = asText(b.output);
  const attributes = [
    attr('langfuse.observation.type', 'span'),
    attr('langfuse.trace.name', String(b.name)),
    attr('langfuse.user.id', b.userId),
    attr('langfuse.session.id', b.sessionId),
    attr('langfuse.trace.tags', tags && tags.length ? tags : undefined),
    attr('langfuse.release', b.release),
    attr('langfuse.version', b.version),
    attr('langfuse.environment', b.environment),
    attr('langfuse.trace.public', toBool(b.public)),
    attr('langfuse.observation.input', input),
    attr('langfuse.observation.output', output),
    attr('langfuse.trace.input', input),
    attr('langfuse.trace.output', output),
    ...metadataAttrs('langfuse.trace.metadata', metadata),
  ].filter(Boolean);

  const res = await exportSpan({
    traceId,
    spanId,
    name: String(b.name),
    kind: 1,
    startTimeUnixNano: start,
    endTimeUnixNano: end,
    attributes,
    status: { code: 0 },
  });
  if (!res.ok) return failure(res, 'create the trace');
  const partial = rejected(res);
  if (partial) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: {
        message: `Langfuse rejected the trace. ${partial.errorMessage || 'Check the inputs of the activity'}.`,
        providerMessage: JSON.stringify(res.body ?? null),
      },
    };
  }
  return {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: clean({
      id: traceId,
      rootObservationId: spanId,
      name: String(b.name),
      timestamp: new Date(Date.parse(timestamp)).toISOString(),
      endTime: new Date(Date.parse(endValue)).toISOString(),
      userId: b.userId,
      sessionId: b.sessionId,
      tags,
      release: b.release,
      version: b.version,
      environment: b.environment,
    }),
  };
}
