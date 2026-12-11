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
  const whole = (v) => {
    const n = Number(v);
    return Number.isInteger(n) ? n : null;
  };

  const b = context.request?.body ?? {};
  const body = {};
  const settings = {};

  if (text(b.timeout)) {
    const n = whole(b.timeout);
    if (n === null || n < 60 || n > 21600) return invalid('Timeout must be a whole number of seconds from 60 to 21600.');
    body.timeout = n;
  }
  if (b.keepAlive === true) body.keepAlive = true;
  if (text(b.region)) body.region = text(b.region);
  if (b.proxies === true) body.proxies = true;
  if (csv(b.labels).length) body.labels = csv(b.labels);
  if (b.metadataJson !== null && typeof b.metadataJson === 'object' ? true : text(b.metadataJson)) {
    // A Flow node hands over literal JSON as an object, and an expression as text. Both are accepted.
    let meta = b.metadataJson;
    if (typeof meta !== 'object') {
      try {
        meta = JSON.parse(meta);
      } catch (e) {
        return invalid('Metadata JSON is not valid JSON. Enter a JSON object, for example {"team":"ops"}.');
      }
    }
    if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return invalid('Metadata JSON must be a JSON object.');
    body.userMetadata = meta;
  }
  if (text(b.contextId)) settings.context = { id: text(b.contextId), persist: b.contextPersist === true };
  if (text(b.viewportWidth) || text(b.viewportHeight)) {
    const w = whole(b.viewportWidth);
    const h = whole(b.viewportHeight);
    if (w === null || h === null || w < 1 || h < 1) return invalid('Set both viewport width and viewport height as whole numbers, or neither.');
    settings.viewport = { width: w, height: h };
  }
  for (const key of ['blockAds', 'solveCaptchas', 'recordSession', 'logSession', 'verified']) {
    if (typeof b[key] === 'boolean') settings[key] = b[key];
  }
  if (text(b.os)) settings.os = text(b.os);
  if (text(b.size)) settings.size = text(b.size);
  if (csv(b.allowedDomains).length) settings.allowedDomains = csv(b.allowedDomains);
  if (Object.keys(settings).length) body.browserSettings = settings;

  const res = await intsvc.http({ method: 'POST', url: '/v1/sessions', body });
  if (res.status >= 400) return failure(res, 'create the session');
  return res;
}
