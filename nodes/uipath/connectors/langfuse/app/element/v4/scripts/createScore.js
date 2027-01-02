const badInput = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

const failure = (res, doing, configId) => {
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
  else if (s === 404 && doing === 'read the score config') message = `Langfuse has no score config with the id '${configId}' (HTTP 404).${details}`;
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

const DATA_TYPES = ['NUMERIC', 'BOOLEAN', 'CATEGORICAL', 'TEXT', 'CORRECTION'];

const uuid = () => {
  const h = [];
  for (let i = 0; i < 32; i += 1) h.push(Math.floor(Math.random() * 16).toString(16));
  h[12] = '4';
  h[16] = '89ab'[Math.floor(Math.random() * 4)];
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
};

async function execute(context) {
  const b = context.request?.body ?? {};
  const inferNameFromConfig = b.configId && !b.dataType;
  if ((!b.name || String(b.name).trim() === '') && !inferNameFromConfig) return badInput('name is missing. Pass the score name, for example correctness.');
  if (b.value === undefined || b.value === null || (typeof b.value === 'string' && b.value.trim() === '')) return badInput('value is missing. Pass the score value.');
  if (!b.traceId && !b.sessionId && !b.datasetRunId) {
    return badInput('No target for the score. Pass traceId (with observationId for an observation score), sessionId or datasetRunId.');
  }
  if (b.observationId && !b.traceId) return badInput('observationId needs traceId. Pass the traceId of the trace that holds the observation.');
  let dataType = b.dataType ? String(b.dataType).trim().toUpperCase() : undefined;
  if (dataType && !DATA_TYPES.includes(dataType)) return badInput(`dataType '${b.dataType}' is not supported. Use one of: ${DATA_TYPES.join(', ')}.`);
  const source = b.source ? String(b.source).trim().toUpperCase() : undefined;
  if (source && !['API', 'ANNOTATION'].includes(source)) return badInput(`source '${b.source}' is not supported. Use API or ANNOTATION.`);

  // NUMERIC and BOOLEAN take a number (BOOLEAN: 1 or 0); the other types take text.
  let value = b.value;
  const boolText = typeof value === 'string' ? value.trim().toLowerCase() : value;
  // With no Data Type and no Config ID, true or false is a BOOLEAN score.
  if (!dataType && !b.configId && (boolText === true || boolText === false || boolText === 'true' || boolText === 'false')) dataType = 'BOOLEAN';
  let type = dataType;
  let scoreConfig;
  const typeFromConfig = !dataType && b.configId;
  if (typeFromConfig) {
    const config = await intsvc.http({ method: 'GET', url: `/api/public/score-configs/${encodeURIComponent(String(b.configId))}` });
    if (!config.ok) return failure(config, 'read the score config', b.configId);
    scoreConfig = config.body;
    if (!scoreConfig?.name || String(scoreConfig.name).trim() === '') return badInput(`Langfuse returned no name for the score config '${b.configId}'.`);
    type = scoreConfig?.dataType;
    if (!DATA_TYPES.includes(type)) return badInput(`Langfuse returned no known data type for the score config '${b.configId}'. Set dataType to the type of the config.`);
    if (scoreConfig.isArchived) return badInput(`Score config '${b.configId}' is archived. Choose an active config.`);
  }
  const numericType = type === 'NUMERIC' || type === 'BOOLEAN' || (!type && typeof value === 'number');
  if (type === 'BOOLEAN' && (boolText === true || boolText === 'true')) value = 1;
  if (type === 'BOOLEAN' && (boolText === false || boolText === 'false')) value = 0;
  if (numericType) {
    value = Number(value);
    if (!Number.isFinite(value)) return badInput(`value is not a number. A ${type || 'NUMERIC'} score needs a finite number${type === 'BOOLEAN' ? ' (1 or 0, or true or false)' : ''}.`);
    if (type === 'BOOLEAN' && value !== 0 && value !== 1) return badInput('value must be 1 or 0 (true or false) for a BOOLEAN score.');
  } else if (!type && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(String(value).trim()) && Number.isFinite(Number(String(value).trim()))) {
    // Any finite number written as text, including scientific notation such as 1e-3.
    value = Number(value);
  } else {
    value = String(value);
  }

  if (typeFromConfig && type === 'NUMERIC') {
    if ((scoreConfig.minValue != null && !Number.isFinite(scoreConfig.minValue)) || (scoreConfig.maxValue != null && !Number.isFinite(scoreConfig.maxValue))) {
      return badInput(`Langfuse returned invalid limits for score config '${b.configId}'.`);
    }
    if (scoreConfig.minValue != null && value < scoreConfig.minValue) return badInput(`value must be at least ${scoreConfig.minValue} for score config '${b.configId}'.`);
    if (scoreConfig.maxValue != null && value > scoreConfig.maxValue) return badInput(`value must be at most ${scoreConfig.maxValue} for score config '${b.configId}'.`);
  }
  if (typeFromConfig && type === 'CATEGORICAL' && !scoreConfig.categories?.some((category) => category === value || category?.label === value)) {
    return badInput(`value must match a category in score config '${b.configId}'.`);
  }

  let metadata = b.metadata;
  if (typeof metadata === 'string' && metadata.trim() !== '') {
    try {
      metadata = JSON.parse(metadata);
    } catch (e) {
      return badInput('metadata is not valid JSON. Pass an object such as {"reviewer":"qa"}.');
    }
  }

  const id = b.id ? String(b.id) : uuid();
  const score = clean({
    id,
    name: typeFromConfig && scoreConfig.name ? scoreConfig.name : String(b.name),
    value,
    dataType: typeFromConfig ? type : dataType,
    traceId: b.traceId,
    observationId: b.observationId,
    sessionId: b.sessionId,
    datasetRunId: b.datasetRunId,
    comment: b.comment,
    metadata,
    environment: b.environment,
    configId: b.configId,
    queueId: b.queueId,
    source,
    timestamp: b.timestamp,
  });

  const res = await intsvc.http({ method: 'POST', url: '/api/public/scores', body: [score] });
  if (!res.ok) return failure(res, 'create the score');
  // 202: accepted. 207: per-score results with accepted/rejected counts.
  if (Number(res.body?.rejected ?? 0) > 0) {
    const reasons = Array.isArray(res.body?.errors) ? res.body.errors.map((e) => e?.message).filter(Boolean).join(' ') : '';
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: {
        message: `Langfuse rejected the score. ${reasons || 'Check the name, value and dataType.'}`,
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
      name: score.name,
      value: score.value,
      dataType: typeFromConfig ? type : dataType,
      traceId: score.traceId,
      observationId: score.observationId,
      sessionId: score.sessionId,
      datasetRunId: score.datasetRunId,
      message: res.body?.message || 'Score accepted. Langfuse processes scores asynchronously.',
    }),
  };
}
