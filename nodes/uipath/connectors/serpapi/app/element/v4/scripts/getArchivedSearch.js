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

  const q = context.request?.query ?? {};
  const id = String(q.search_id ?? q.id ?? '').trim();
  if (!id) return invalid('Search ID is missing. Enter the search_metadata.id of an earlier SerpApi search.');

  const res = await intsvc.http({ method: 'GET', url: `/searches/${encodeURIComponent(id)}.json` });
  if (!res.ok || (res.body?.error && !noResults(res))) return failure(res, `get the archived search '${id}'`);
  const meta = res.body?.search_metadata ?? {};
  return answer({
    id: meta.id ?? id,
    status: meta.status,
    created_at: meta.created_at,
    processed_at: meta.processed_at,
    total_time_taken: meta.total_time_taken,
    json_endpoint: meta.json_endpoint,
    engine: res.body?.search_parameters?.engine,
    query: res.body?.search_parameters?.q ?? res.body?.search_parameters?.search_query,
    search_parameters: res.body?.search_parameters,
    search_information: res.body?.search_information,
    organic_results: res.body?.organic_results,
    full_response: res.body,
  });
}
