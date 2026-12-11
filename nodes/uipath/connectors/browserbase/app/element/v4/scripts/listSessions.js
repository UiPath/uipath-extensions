async function execute(context) {
  const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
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

  const { status, q } = context.request?.query ?? {};
  const query = {};
  if (text(status)) query.status = text(status);
  if (text(q)) query.q = text(q);
  const res = await intsvc.http({ method: 'GET', url: '/v1/sessions', query });
  if (res.status >= 400) return failure(res, 'list sessions');
  res.body = Array.isArray(res.body) ? res.body : [];
  return res;
}
