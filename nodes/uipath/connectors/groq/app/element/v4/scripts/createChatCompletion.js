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

const PASS = ['model', 'temperature', 'max_completion_tokens', 'top_p', 'seed', 'reasoning_effort', 'reasoning_format',
  'include_reasoning', 'service_tier', 'user', 'tools', 'tool_choice', 'parallel_tool_calls', 'documents', 'search_settings'];

async function execute(context) {
  const input = context.request?.body ?? {};
  if (!input.model) return invalid('The model is missing. Pick a model, for example llama-3.3-70b-versatile.');

  let messages = Array.isArray(input.messages) ? input.messages.slice() : [];
  if (typeof input.messages === 'string' && input.messages.trim()) {
    try { messages = JSON.parse(input.messages); } catch (e) {
      return invalid('Messages is not valid JSON. Enter an array such as [{"role":"user","content":"Hello"}].');
    }
    if (!Array.isArray(messages)) return invalid('Messages must be a JSON array of {role, content} objects.');
  }
  if (input.system_prompt) messages.unshift({ role: 'system', content: String(input.system_prompt) });
  if (input.prompt) messages.push({ role: 'user', content: String(input.prompt) });
  if (messages.length === 0) return invalid('There is nothing to send. Enter a prompt, or messages as a list of {role, content} objects.');

  const body = { messages };
  for (const k of PASS) if (input[k] !== undefined && input[k] !== null && input[k] !== '') body[k] = input[k];
  if (input.stop) body.stop = Array.isArray(input.stop) ? input.stop : String(input.stop).split('\n').filter(Boolean);
  if (input.response_format && typeof input.response_format === 'object') body.response_format = input.response_format;
  else if (input.response_format_type === 'json_object') body.response_format = { type: 'json_object' };
  body.stream = false;

  const res = await intsvc.http({ method: 'POST', url: '/chat/completions', body });
  if (res.status >= 400) return failure(res, 'create the chat completion');

  // Answer with exactly the declared output fields, at the top level. Nothing is nested,
  // so each output binds by its plain name.
  const v = res.body ?? {};
  const first = Array.isArray(v.choices) ? v.choices[0] : undefined;
  const usage = v.usage ?? {};
  return {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      id: v.id ?? null,
      object: v.object ?? null,
      created: v.created ?? null,
      model: v.model ?? null,
      content: first?.message?.content ?? null,
      reasoning: first?.message?.reasoning ?? null,
      finish_reason: first?.finish_reason ?? null,
      tool_calls: first?.message?.tool_calls ?? null,
      choices: Array.isArray(v.choices) ? v.choices : [],
      prompt_tokens: usage.prompt_tokens ?? null,
      completion_tokens: usage.completion_tokens ?? null,
      total_tokens: usage.total_tokens ?? null,
      total_time: usage.total_time ?? null,
      system_fingerprint: v.system_fingerprint ?? null,
      groq_request_id: v.x_groq?.id ?? null,
    },
  };
}
