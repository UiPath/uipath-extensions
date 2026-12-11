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

const parseJson = (v) => {
  if (typeof v !== 'string') return { value: v };
  try {
    return { value: JSON.parse(v) };
  } catch (e) {
    return { error: true };
  }
};

async function execute(context) {
  const b = context.request?.body ?? {};
  if (!b.name || String(b.name).trim() === '') return badInput('name is missing. Pass the prompt name; a new version is added when the prompt exists.');
  const type = String(b.type ?? 'text').trim().toLowerCase();
  if (!['text', 'chat'].includes(type)) return badInput(`type '${b.type}' is not supported. Use text or chat.`);

  let prompt;
  if (type === 'text') {
    if (b.promptText === undefined || b.promptText === null || b.promptText === '') {
      return badInput('promptText is missing. Pass the prompt text for a text prompt.');
    }
    prompt = String(b.promptText);
  } else {
    const parsed = parseJson(b.promptMessages);
    if (parsed.error || !Array.isArray(parsed.value) || parsed.value.length === 0) {
      return badInput('promptMessages is missing or not a list. For a chat prompt pass messages such as [{"role":"system","content":"You are helpful"}].');
    }
    prompt = parsed.value;
  }

  let config;
  if (b.config !== undefined && b.config !== null && b.config !== '') {
    const parsed = parseJson(b.config);
    if (parsed.error) return badInput('config is not valid JSON. Pass an object such as {"model":"gpt-4o","temperature":0.2}.');
    config = parsed.value;
  }

  const res = await intsvc.http({
    method: 'POST',
    url: '/api/public/v2/prompts',
    body: clean({
      name: String(b.name),
      type,
      prompt,
      config,
      labels: toList(b.labels),
      tags: toList(b.tags),
      commitMessage: b.commitMessage,
    }),
  });
  if (!res.ok) return failure(res, 'create the prompt version');
  return promptAnswer(res);
}
