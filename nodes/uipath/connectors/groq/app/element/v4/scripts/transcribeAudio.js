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

// Groq reads the audio request as a form, with either a file part or a url text part.
// Every input but the file goes in as a text part.
const audioRequest = async (context, path, allowed, doing) => {
  const input = context.request?.body ?? {};
  const file = context.attachments?.file;
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (!input.model) return { error: invalid(`The model is missing. Use one of: ${allowed.models.join(', ')}.`) };
  if (!file && !url) return { error: invalid('There is no audio. Attach an audio file (flac, mp3, mp4, mpeg, mpga, m4a, ogg, wav or webm), or enter its URL.') };
  if (file && url) return { error: invalid('Both an audio file and an audio URL were given. Send only one of them.') };
  if (url && !/^https?:\/\//i.test(url) && !/^data:/i.test(url)) return { error: invalid('The audio URL must start with https:// (or be a base64 data URL).') };

  const format = input.response_format || 'json';
  const form = [{ name: 'model', text: String(input.model) }];
  for (const name of allowed.keys) {
    const value = input[name];
    if (value !== undefined && value !== null && value !== '') form.push({ name, text: String(value) });
  }
  if (input.timestamp_granularities && allowed.timestamps) {
    if (format !== 'verbose_json') return { error: invalid('Timestamp granularities need the response format verbose_json. Set Response format to verbose_json, or clear the timestamps.') };
    const g = input.timestamp_granularities === 'both' ? ['word', 'segment'] : [String(input.timestamp_granularities)];
    for (const x of g) form.push({ name: 'timestamp_granularities[]', text: x });
  }
  if (url) form.push({ name: 'url', text: url });
  else form.push({ name: 'file', attachment: file });

  const res = await intsvc.http({ method: 'POST', url: path, form });
  if (res.status >= 400) return { error: failure(res, doing) };

  // response_format=text answers plain text; return it as { text } so the output is always an object.
  const out = typeof res.body === 'string' ? { text: res.body } : res.body;
  return { answer: { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: out } };
};

async function execute(context) {
  const r = await audioRequest(context, '/audio/transcriptions', {
    models: ['whisper-large-v3', 'whisper-large-v3-turbo'],
    keys: ['language', 'prompt', 'response_format', 'temperature'],
    timestamps: true,
  }, 'transcribe the audio');
  return r.error ?? r.answer;
}
