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

const parseJson = (b, key) => {
  const v = b[key];
  if (v === undefined || v === null || v === '') return { value: undefined };
  if (typeof v !== 'string') return { value: v };
  try {
    return { value: JSON.parse(v) };
  } catch (e) {
    return { error: badInput(`${key} is not valid JSON. Pass a JSON object.`) };
  }
};

async function execute(context) {
  const b = context.request?.body ?? {};
  if (!b.name || String(b.name).trim() === '') return badInput('name is missing. Pass a name for the dataset; use slashes for folders, for example evals/qa.');
  const metadata = parseJson(b, 'metadata');
  if (metadata.error) return metadata.error;
  const inputSchema = parseJson(b, 'inputSchema');
  if (inputSchema.error) return inputSchema.error;
  const expectedOutputSchema = parseJson(b, 'expectedOutputSchema');
  if (expectedOutputSchema.error) return expectedOutputSchema.error;
  const res = await intsvc.http({
    method: 'POST',
    url: '/api/public/v2/datasets',
    body: clean({
      name: String(b.name),
      description: b.description,
      metadata: metadata.value,
      inputSchema: inputSchema.value,
      expectedOutputSchema: expectedOutputSchema.value,
    }),
  });
  if (!res.ok) return failure(res, 'create the dataset');
  return res;
}
