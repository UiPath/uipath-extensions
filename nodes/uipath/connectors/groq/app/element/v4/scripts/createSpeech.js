// Groq answers a failure with a non-2xx status and { error: { message, type, code } }.
// The success body is audio bytes, so a failure body is read only when it is JSON.
const failure = (res) => {
  const err = res.body && typeof res.body === 'object' && !('size' in res.body) ? res.body.error : undefined;
  const retry = res.headers?.['retry-after'];
  const code = err?.code || err?.type || '';
  let message;
  if (res.status === 401) message = 'Groq rejected the API key for this connection. Check the API key, or create a new key at console.groq.com/keys and update the connection.';
  else if (res.status === 429) message = `Groq is rate limiting this connection. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  else if (res.status >= 500) message = `Groq could not generate the speech because of a Groq service error (HTTP ${res.status}). Try again.`;
  else if (typeof err?.message === 'string' && err.message) message = code ? `${err.message} (${code})` : err.message;
  else message = `Groq did not answer as expected when asked to generate speech (HTTP ${res.status}).`;
  return {
    ok: false,
    status: res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: err ? { message, providerMessage: JSON.stringify({ error: err }) } : { message },
  };
};

const invalid = (message) => ({ ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { message } });

async function execute(context) {
  const input = context.request?.body ?? {};
  if (!input.model) return invalid('The model is missing. Use canopylabs/orpheus-v1-english or canopylabs/orpheus-arabic-saudi.');
  if (!input.input) return invalid('The text to speak is missing. Enter up to 200 characters of text.');
  if (!input.voice) return invalid('The voice is missing. Pick a voice that matches the model, for example troy for English or fahad for Arabic.');

  const body = { model: input.model, input: String(input.input), voice: input.voice };
  if (input.response_format) body.response_format = input.response_format;
  if (input.sample_rate !== undefined && input.sample_rate !== null && input.sample_rate !== '') body.sample_rate = Number(input.sample_rate);
  if (input.speed !== undefined && input.speed !== null && input.speed !== '') body.speed = Number(input.speed);

  const res = await intsvc.http({ method: 'POST', url: '/audio/speech', body });
  if (res.status >= 400) return failure(res);
  return res;
}
