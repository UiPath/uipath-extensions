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

const promptAnswer = (res) => {
  const p = res.body ?? {};
  const body = {
    ...p,
    promptText: typeof p.prompt === 'string' ? p.prompt : undefined,
    promptMessages: Array.isArray(p.prompt) ? p.prompt : undefined,
  };
  return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body };
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const b = context.request?.body ?? {};
  const name = q.promptName;
  if (!name || String(name).trim() === '') return badInput('promptName is missing. Pass the name of the prompt, including its folder.');
  if (!/^\d+$/.test(String(q.version ?? ''))) return badInput('version is missing or not a whole number. Pass the prompt version to update, for example 3.');
  const newLabels = toList(b.newLabels);
  const removeLabels = toList(b.removeLabels);
  if (!(newLabels && newLabels.length) && !(removeLabels && removeLabels.length)) {
    return badInput('No labels to change. Pass newLabels, removeLabels or both, for example ["production"].');
  }
  const res = await intsvc.http({
    method: 'PATCH',
    url: `/api/public/v2/prompts/${encodeURIComponent(String(name))}/versions/${encodeURIComponent(String(q.version))}`,
    body: clean({ newLabels, removeLabels }),
  });
  if (!res.ok) return failure(res, 'update the prompt labels');
  return promptAnswer(res);
}
