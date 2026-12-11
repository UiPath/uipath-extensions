const rows = [ // [statuses, problem, fix]
  [[400, 422], 'DeepSeek rejected the request parameters', 'Check the activity inputs'],
  [[401], 'DeepSeek rejected the API key for this connection', 'Check the API key and re-authenticate the connection'],
  [[402], 'The DeepSeek account has insufficient balance', 'Top up the account at platform.deepseek.com'],
  [[408, 504], 'DeepSeek timed out while processing the request', 'Send a smaller input or try again'],
  [[413], 'The file is too large for DeepSeek', 'Send a smaller file'],
  [[429], 'DeepSeek is rate limiting this connection', 'Wait {retry} and try again'],
  [[500, 503], 'DeepSeek is unavailable or overloaded', 'Wait {retry} and try again'],
];
const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const fill = (s) => s.replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const row = rows.find(([codes]) => codes.includes(res.status));
  const vendorMsg = typeof res.body?.error?.message === 'string' ? res.body.error.message : '';
  const detail = vendorMsg ? ` Details: ${vendorMsg}` : '';
  const message = (row ? `${fill(row[1])} (HTTP ${res.status}). ${fill(row[2])}.`
    : `DeepSeek did not answer as expected when asked to ${doing} (HTTP ${res.status}).`) + detail;
  return {
    ok: false,
    status: res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};
const badInput = (message) => ({ ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { message } });
const json = (body) => ({ ok: true, status: 200, headers: { 'content-type': 'application/json' }, body });
const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));
const bool = (v) => (v === undefined || v === null || v === '' ? undefined : v === true || v === 'true');
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

// POST /v1/tools/tts. Returns binary audio (wav or pcm).
async function execute(context) {
  const b = context.request?.body ?? {};
  if (!b.text) return badInput('Text is missing. Enter the text to speak.');
  const res = await intsvc.http({
    method: 'POST',
    url: '/v1/tools/tts',
    body: clean({ text: b.text, voice_id: b.voice_id, format: b.format, filter_markdown: bool(b.filter_markdown) }),
  });
  if (!res.ok) {
    const f = failure(res, 'convert text to speech');
    delete f.body.providerMessage; // body may be audio bytes
    return f;
  }
  return res;
}
