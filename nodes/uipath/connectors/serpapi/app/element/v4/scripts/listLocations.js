async function execute(context) {
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: { 'content-type': 'application/json' }, body });
const invalid = (message) => answer({ message }, 400);
const pick = (src, keys) => Object.fromEntries(keys.filter((k) => src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '').map((k) => [k, String(src[k]).trim()]));
const noResults = (res) => typeof res.body?.error === 'string' && /hasn't returned any results|no results/i.test(res.body.error);
const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const vendor = typeof res.body?.error === 'string' ? res.body.error.trim() : '';
  const said = vendor ? ` (${vendor})` : '';
  let message;
  if (res.status === 401 || res.status === 403) message = `SerpApi rejected the API key of this connection${said}. Check the key at serpapi.com/manage-api-key and update the connection.`;
  else if (res.status === 429) message = `SerpApi refused the request because the account is rate limited or has no searches left${said}. Wait ${retry ? `${retry} seconds` : 'a moment'} or add searches to the plan, then try again.`;
  else if (res.status >= 500) message = `SerpApi could not ${doing} right now (HTTP ${res.status}). Try again in a few minutes.`;
  else if (vendor) message = `SerpApi could not ${doing}: ${vendor}${/[.!?]$/.test(vendor) ? '' : '.'}`;
  else message = `SerpApi did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

  const input = context.request?.query ?? {};
  const limit = Math.min(Math.max(Number(input.limit ?? 10) || 10, 1), 100);

  const res = await intsvc.http({ method: 'GET', url: '/locations.json', query: { ...pick(input, ['q']), limit: String(limit) } });
  if (!res.ok || !Array.isArray(res.body)) return failure(res, 'search locations');
  return answer(res.body.map((l) => ({
    id: l.id, name: l.name, canonical_name: l.canonical_name, country_code: l.country_code,
    target_type: l.target_type, reach: l.reach, google_id: l.google_id,
    latitude: Array.isArray(l.gps) ? l.gps[1] : undefined, longitude: Array.isArray(l.gps) ? l.gps[0] : undefined,
  })));
}
