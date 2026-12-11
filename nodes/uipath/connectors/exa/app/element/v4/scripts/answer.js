const JSON_HEADERS = { 'content-type': 'application/json' };
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: JSON_HEADERS, body });
const invalid = (problems) => answer({ message: problems.join(' ') }, 400);
const flag = (v, fallback) => (text(v) === '' ? fallback : v === true || /^(true|1|yes)$/i.test(text(v)));
const list = (v) => (Array.isArray(v) ? v : text(v).split(/[\n,]+/)).map(text).filter(Boolean);
const whole = (problems, label, v, min, max) => {
  if (text(v) === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) problems.push(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const jsonObject = (problems, v, notObject) => {
  if (v === undefined || v === null) return undefined;
  let o = v;
  if (typeof v === 'string') {
    if (text(v) === '') return undefined;
    try { o = JSON.parse(v); } catch (e) { problems.push('Output schema is not valid JSON.'); return undefined; }
  }
  if (!isObject(o)) { problems.push(notObject); return undefined; }
  return Object.keys(o).length ? o : undefined;
};
const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const said = text(res.body?.error);
  const quoted = said ? ` Exa said: ${said}` : '';
  let message;
  if (res.status === 401) message = `Exa rejected the API key of this connection (${text(res.body?.tag) || 'INVALID_API_KEY'}). Check the key at dashboard.exa.ai/api-keys and update the connection.`;
  else if (res.status === 402 && text(res.body?.tag) === 'X402_PAYMENT_REQUIRED') message = 'Exa received no API key from this connection (X402_PAYMENT_REQUIRED). Edit the connection and enter the API key from dashboard.exa.ai/api-keys.';
  else if (res.status === 402) message = `The Exa account has no credits left, or the key reached its budget (${text(res.body?.tag) || 'payment required'}). Add credits at dashboard.exa.ai, then try again.`;
  else if (res.status === 403) message = `Exa refused to ${doing}. The plan may not include this option, or the request was blocked by content policy.${quoted}`;
  else if (res.status === 429) message = `Exa is rate limiting this account. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  else if (res.status === 503) message = 'Exa is over capacity right now and did not process the request. Try again in a few seconds.';
  else if (res.status >= 500) message = `Exa could not ${doing} right now (HTTP ${res.status}). Try again in a few minutes.`;
  else if (said) message = `Exa could not ${doing}: ${said}${/[.!?]$/.test(said) ? '' : '.'}`;
  else message = `Exa did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  return {
    ok: false,
    status: res.status < 400 ? 502 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) },
  };
};


const MODELS = ['exa', 'exa-pro', 'exa-research', 'exa-fast'];

async function execute(context) {
  const b = context.request?.body ?? {};
  const problems = [];
  const query = text(b.query);
  if (!query) problems.push('Query is missing. Enter the question to answer.');
  const model = text(b.model);
  if (model && !MODELS.includes(model)) problems.push(`Model must be one of ${MODELS.join(', ')}, or empty for the default.`);
  const country = text(b.userLocation).toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) problems.push('Country must be a two-letter ISO 3166-1 code such as US or DE.');

  const outputSchema = jsonObject(problems, b.outputSchema, 'Output schema must be a JSON Schema object, for example {"type":"object","properties":{"price":{"type":"number"}}}.');
  if (problems.length) return invalid(problems);

  const body = { query };
  if (model) body.model = model;
  if (flag(b.includeSourceText, false)) body.text = true;
  if (text(b.systemPrompt)) body.systemPrompt = text(b.systemPrompt);
  if (country) body.userLocation = country;
  if (outputSchema) body.outputSchema = outputSchema;

  const res = await intsvc.http({ method: 'POST', url: '/answer', body });
  if (res.status < 200 || res.status >= 300 || !isObject(res.body) || res.body.answer === undefined || res.body.answer === null) return failure(res, 'answer the question');
  const out = res.body;
  return answer({
    requestId: out.requestId,
    answer: typeof out.answer === 'string' ? out.answer : JSON.stringify(out.answer),
    answerJson: isObject(out.answer) ? out.answer : undefined,
    citations: Array.isArray(out.citations) ? out.citations : [],
    costTotal: out.costDollars?.total,
  });
}
