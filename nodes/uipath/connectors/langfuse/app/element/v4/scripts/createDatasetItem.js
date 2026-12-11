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

const jsonValue = (b, key) => {
  const v = b[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') return v;
  const t = v.trim();
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      return JSON.parse(t);
    } catch (e) {
      return v;
    }
  }
  return v;
};

async function execute(context) {
  const b = context.request?.body ?? {};
  if (!b.datasetName || String(b.datasetName).trim() === '') return badInput('datasetName is missing. Pass the name of the dataset to add the item to.');
  const status = b.status ? String(b.status).trim().toUpperCase() : undefined;
  if (status && !['ACTIVE', 'ARCHIVED'].includes(status)) return badInput(`status '${b.status}' is not supported. Use ACTIVE or ARCHIVED.`);
  const res = await intsvc.http({
    method: 'POST',
    url: '/api/public/dataset-items',
    body: clean({
      datasetName: String(b.datasetName),
      input: jsonValue(b, 'input'),
      expectedOutput: jsonValue(b, 'expectedOutput'),
      metadata: jsonValue(b, 'metadata'),
      sourceTraceId: b.sourceTraceId,
      sourceObservationId: b.sourceObservationId,
      id: b.id,
      status,
    }),
  });
  if (!res.ok) return failure(res, 'create the dataset item');
  return res;
}
