async function execute(context) {
  const answer = (body, status = 200) => ({ ok: status < 400, status, headers: { 'content-type': 'application/json' }, body });
  const invalid = (message) => answer({ message }, 400);
  const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
  const csv = (v) => text(v).split(',').map((s) => s.trim()).filter(Boolean);
  const failure = (res, doing) => {
    const retry = res.headers?.['retry-after'];
    const raw = res.body?.message;
    const vendor = Array.isArray(raw) ? raw.join('; ') : typeof raw === 'string' ? raw.trim() : typeof res.body?.error === 'string' ? res.body.error.trim() : '';
    const said = vendor ? ` (${vendor})` : '';
    let message;
    if (res.status === 401 || res.status === 403) message = `Browserbase rejected the API key of this connection${said}. Check the key at browserbase.com/settings and update the connection.`;
    else if (res.status === 402) message = `Browserbase refused the request because the plan quota is used up${said}. Add quota or wait for the next period.`;
    else if (res.status === 429) message = `Browserbase rate limited the request${said}. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
    else if (res.status >= 500) message = `Browserbase could not ${doing} right now (HTTP ${res.status}). Try again in a few minutes.`;
    else if (vendor) message = `Browserbase could not ${doing}: ${vendor}${/[.!?]$/.test(vendor) ? '' : '.'}`;
    else message = `Browserbase did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
    return {
      ok: false,
      status: res.ok ? 400 : res.status || 502,
      headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
      body: { message, providerMessage: JSON.stringify(res.body ?? null) },
    };
  };

  const b = context.request?.body ?? {};
  const url = text(b.url);
  if (!/^https?:\/\//i.test(url)) return invalid('URL is missing or does not start with http:// or https://.');
  const body = { url };

  const format = text(b.format) || 'raw';
  if (format !== 'raw') body.format = format;
  if (format === 'json') {
    // A Flow node hands over literal JSON as an object, and an expression as text. Both are accepted.
    let schema = b.schema;
    if (typeof schema !== 'object' || schema === null) {
      if (!text(schema)) return invalid('Schema is required when the format is json. Enter a JSON Schema as text.');
      try {
        schema = JSON.parse(schema);
      } catch (e) {
        return invalid('Schema is not valid JSON. Enter a JSON Schema object as text.');
      }
    }
    if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return invalid('Schema must be a JSON Schema object.');
    body.schema = schema;
  }
  for (const key of ['allowRedirects', 'allowInsecureSsl', 'proxies']) {
    if (b[key] === true) body[key] = true;
  }
  if (text(b.contextId)) body.contextId = text(b.contextId);
  if (csv(b.allowedDomains).length) body.allowedDomains = csv(b.allowedDomains);

  const res = await intsvc.http({ method: 'POST', url: '/v1/fetch', body });
  if (res.status >= 400) return failure(res, 'fetch the page');
  if (res.body && res.body.content !== undefined && typeof res.body.content !== 'string') {
    res.body.content = JSON.stringify(res.body.content);
  }
  return res;
}
