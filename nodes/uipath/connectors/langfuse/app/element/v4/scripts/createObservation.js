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

const TYPES = ['span', 'generation', 'event', 'embedding', 'agent', 'tool', 'chain', 'retriever', 'guardrail', 'evaluator'];
const LEVELS = ['DEBUG', 'DEFAULT', 'WARNING', 'ERROR'];

const objectInput = (b, key) => {
  const v = b[key];
  if (v === undefined || v === null || v === '') return { value: undefined };
  const parsed = parseMaybeJson(v);
  if (parsed.error || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return { error: badInput(`${key} is not a JSON object. Pass an object, for example {"input":10,"output":25}.`) };
  }
  return { value: parsed.value };
};

async function execute(context) {
  const b = context.request?.body ?? {};
  const traceId = String(b.traceId ?? '').trim().toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(traceId)) {
    return badInput('traceId is missing or not valid. Pass the id of the trace (32 hexadecimal characters), for example the id returned by Create Trace.');
  }
  if (!b.name || String(b.name).trim() === '') return badInput('name is missing. Pass a name for the observation.');
  const type = String(b.type ?? 'span').trim().toLowerCase();
  if (!TYPES.includes(type)) return badInput(`type '${b.type}' is not supported. Use one of: ${TYPES.map((t) => t.toUpperCase()).join(', ')}.`);
  const level = b.level ? String(b.level).trim().toUpperCase() : undefined;
  if (level && !LEVELS.includes(level)) return badInput(`level '${b.level}' is not supported. Use one of: ${LEVELS.join(', ')}.`);

  const id = b.id ? String(b.id).trim().toLowerCase() : hex(16);
  if (!/^[0-9a-f]{16}$/.test(id) || /^0+$/.test(id)) {
    return badInput('id is not a valid observation id. Pass 16 hexadecimal characters (OpenTelemetry span id), or leave it empty to generate one.');
  }
  const parent = b.parentObservationId ? String(b.parentObservationId).trim().toLowerCase() : undefined;
  if (parent && !/^[0-9a-f]{16}$/.test(parent)) {
    return badInput('parentObservationId is not valid. Pass the id of the parent observation (16 hexadecimal characters), for example rootObservationId from Create Trace.');
  }

  const startValue = b.startTime || new Date().toISOString();
  const start = toNano(startValue);
  if (!start) return badInput('startTime is not a date. Pass an ISO 8601 date-time, for example 2026-01-31T10:00:00Z.');
  const endValue = type === 'event' ? startValue : (b.endTime || startValue);
  const end = toNano(endValue);
  if (!end) return badInput('endTime is not a date. Pass an ISO 8601 date-time, for example 2026-01-31T10:00:05Z.');
  if (Date.parse(endValue) < Date.parse(startValue)) return badInput('endTime is before startTime. Check both values.');
  if (b.completionStartTime && Number.isNaN(Date.parse(b.completionStartTime))) {
    return badInput('completionStartTime is not a date. Pass an ISO 8601 date-time.');
  }

  const metadata = objectInput(b, 'metadata');
  if (metadata.error) return metadata.error;
  const modelParameters = objectInput(b, 'modelParameters');
  if (modelParameters.error) return modelParameters.error;
  const usageDetails = objectInput(b, 'usageDetails');
  if (usageDetails.error) return usageDetails.error;
  const costDetails = objectInput(b, 'costDetails');
  if (costDetails.error) return costDetails.error;

  let promptVersion;
  if (b.promptVersion !== undefined && b.promptVersion !== null && b.promptVersion !== '') {
    promptVersion = Number(b.promptVersion);
    if (!Number.isInteger(promptVersion)) return badInput('promptVersion is not a whole number. Pass the prompt version, for example 3.');
  }

  const tags = toList(b.tags);
  const attributes = [
    attr('langfuse.observation.type', type),
    attr('langfuse.observation.level', level),
    attr('langfuse.observation.status_message', b.statusMessage),
    attr('langfuse.observation.input', asText(b.input)),
    attr('langfuse.observation.output', asText(b.output)),
    attr('langfuse.observation.model.name', b.model),
    attr('langfuse.observation.model.parameters', asText(modelParameters.value)),
    attr('langfuse.observation.usage_details', asText(usageDetails.value)),
    attr('langfuse.observation.cost_details', asText(costDetails.value)),
    attr('langfuse.observation.prompt.name', b.promptName),
    attr('langfuse.observation.prompt.version', promptVersion),
    attr('langfuse.observation.completion_start_time', b.completionStartTime),
    attr('langfuse.version', b.version),
    attr('langfuse.environment', b.environment),
    // Trace attributes are copied to every observation so Langfuse can filter on them.
    attr('langfuse.trace.name', b.traceName),
    attr('langfuse.user.id', b.userId),
    attr('langfuse.session.id', b.sessionId),
    attr('langfuse.trace.tags', tags && tags.length ? tags : undefined),
    attr('langfuse.release', b.release),
    ...metadataAttrs('langfuse.observation.metadata', metadata.value),
  ].filter(Boolean);

  const span = {
    traceId,
    spanId: id,
    name: String(b.name),
    kind: 1,
    startTimeUnixNano: start,
    endTimeUnixNano: end,
    attributes,
    status: level === 'ERROR' ? { code: 2, message: b.statusMessage ?? '' } : { code: 0 },
  };
  if (parent) span.parentSpanId = parent;

  const res = await exportSpan(span);
  if (!res.ok) return failure(res, 'create the observation');
  const partial = rejected(res);
  if (partial) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: {
        message: `Langfuse rejected the observation. ${partial.errorMessage || 'Check the inputs of the activity'}.`,
        providerMessage: JSON.stringify(res.body ?? null),
      },
    };
  }
  return {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: clean({
      id,
      traceId,
      parentObservationId: parent,
      type: type.toUpperCase(),
      name: String(b.name),
      level,
      startTime: new Date(Date.parse(startValue)).toISOString(),
      endTime: new Date(Date.parse(endValue)).toISOString(),
    }),
  };
}
