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

// POST /chat/completions. Sends System prompt first, then Messages unchanged, then Prompt as a user message.
async function execute(context) {
  const b = context.request?.body ?? {};
  let messages = Array.isArray(b.messages) ? [...b.messages] : [];
  if (b.system_prompt) messages = [{ role: 'system', content: b.system_prompt }, ...messages];
  if (b.prompt) messages.push({ role: 'user', content: b.prompt });
  if (!b.model) return badInput('Model is missing. Select a model, for example deepseek-flash or deepseek-v4-pro.');
  if (messages.length === 0) return badInput('Prompt is missing. Enter a prompt or send at least one item in Messages.');

  const body = clean({
    model: b.model,
    messages,
    reasoning_effort: b.reasoning_effort,
    max_tokens: num(b.max_tokens),
    temperature: num(b.temperature),
    top_p: num(b.top_p),
    response_format: b.response_format ? { type: b.response_format } : undefined,
    stop: b.stop,
    tools: Array.isArray(b.tools) && b.tools.length ? b.tools : undefined,
    tool_choice: b.tool_choice,
    logprobs: bool(b.logprobs),
    top_logprobs: num(b.top_logprobs),
    safety_check: b.safety_check_level ? { level: b.safety_check_level } : undefined,
    user_id: b.user_id,
    stream: false,
  });
  const res = await intsvc.http({ method: 'POST', url: '/chat/completions', body });
  if (!res.ok) return failure(res, 'generate a chat completion');

  const choice = res.body?.choices?.[0] ?? {};
  return json({
    ...res.body,
    content: choice.message?.content ?? null,
    reasoning_content: choice.message?.reasoning_content ?? null,
    tool_calls: choice.message?.tool_calls ?? [],
    finish_reason: choice.finish_reason ?? null,
  });
}
