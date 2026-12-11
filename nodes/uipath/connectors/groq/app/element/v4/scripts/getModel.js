// Groq answers a failure with a non-2xx status and { error: { message, type, code } }.
const failure = (res, doing) => {
  const err = res.body && typeof res.body === 'object' ? res.body.error : undefined;
  const retry = res.headers?.['retry-after'];
  const code = err?.code || err?.type || '';
  let message;
  if (res.status === 401) {
    message = `Groq rejected the API key for this connection${code ? ` (${code})` : ''}. Check the API key, or create a new key at console.groq.com/keys and update the connection.`;
  } else if (res.status === 429) {
    message = `Groq is rate limiting this connection${code ? ` (${code})` : ''}. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  } else if (res.status === 498) {
    message = 'Groq flex tier capacity is exceeded. Try again later, or use another service tier.';
  } else if (res.status >= 500) {
    message = `Groq could not ${doing} because of a Groq service error (HTTP ${res.status}). Try again.`;
  } else if (typeof err?.message === 'string' && err.message) {
    message = code ? `${err.message} (${code})` : err.message;
  } else {
    message = `Groq did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  }
  if (res.status >= 500 && typeof err?.message === 'string' && err.message) message += ` Details: ${err.message}`;
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

const invalid = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

async function execute(context) {
  const query = context.request?.query ?? {};
  const model = query.model ?? query.id;
  if (!model) return invalid('The model ID is missing. Enter a model ID, for example llama-3.3-70b-versatile.');
  const res = await intsvc.http({ method: 'GET', url: `/models/${String(model).split('/').map(encodeURIComponent).join('/')}` });
  if (res.status === 404) {
    return { ...failure(res, 'get the model'), body: { message: `Groq has no model with the ID '${model}'. Check the model ID with List Models.`, providerMessage: JSON.stringify(res.body ?? null) } };
  }
  return res.status >= 400 ? failure(res, 'get the model') : res;
}
