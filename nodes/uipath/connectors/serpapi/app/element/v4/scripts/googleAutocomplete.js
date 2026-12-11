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
  const { q, ...input } = context.request?.query ?? {};
  if (!q || !String(q).trim()) return invalid('Query is missing. Enter the start of the text to get Google suggestions for.');

  const res = await intsvc.http({ method: 'GET', url: '/search.json', query: { engine: 'google_autocomplete', q: String(q), ...pick(input, ['gl', 'hl', 'cp']) } });
  if (res.ok && noResults(res)) return answer([]);
  if (!res.ok || res.body?.error) return failure(res, 'get Google suggestions');

  const raw = res.body?.suggestions;
  const records = (Array.isArray(raw) ? raw : []).map((s, i) => ({
    position: i + 1,
    value: s.value,
    relevance: s.relevance,
    type: s.type,
  }));
  const searchId = res.body?.search_metadata?.id;
  return answer(records.map((r) => ({ ...r, search_id: searchId })));
}
