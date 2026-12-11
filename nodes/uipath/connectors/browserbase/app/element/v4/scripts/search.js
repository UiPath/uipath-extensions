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
  const query = text(b.query);
  if (!query) return invalid('Query is missing. Enter the text to search for.');
  if (query.length > 200) return invalid('Query is longer than 200 characters.');
  const body = { query };

  if (text(b.numResults)) {
    const n = Number(b.numResults);
    if (!Number.isInteger(n) || n < 1 || n > 25) return invalid('Number of results must be a whole number from 1 to 25.');
    body.numResults = n;
  }
  if (text(b.maxAgeHours)) {
    const n = Number(b.maxAgeHours);
    if (!Number.isInteger(n) || n < 1 || n > 720) return invalid('Max age in hours must be a whole number from 1 to 720.');
    body.maxAgeHours = n;
  }
  if (csv(b.includeDomains).length) body.includeDomains = csv(b.includeDomains);
  if (csv(b.excludeDomains).length) body.excludeDomains = csv(b.excludeDomains);
  for (const key of ['startPublishedDate', 'endPublishedDate', 'category', 'objective', 'provider', 'mode']) {
    if (text(b[key])) body[key] = text(b[key]);
  }
  if (text(b.userLocation)) {
    if (!/^[A-Za-z]{2}$/.test(text(b.userLocation))) return invalid('User location must be a two-letter country code, for example US.');
    body.userLocation = text(b.userLocation).toUpperCase();
  }
  if (b.moderation === true) body.moderation = true;
  if (b.excerpts === true) body.excerpts = true;

  const res = await intsvc.http({ method: 'POST', url: '/v1/search', body });
  if (res.status >= 400) return failure(res, 'search the web');
  if (res.body && !Array.isArray(res.body.results)) res.body.results = [];
  return res;
}
