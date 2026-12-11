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

const nextValue = (res, key) => {
  const url = res.body?.serpapi_pagination?.next ?? res.body?.pagination?.next;
  const m = typeof url === 'string' ? new RegExp(`[?&]${key}=([^&#]+)`).exec(url) : null;
  return m ? decodeURIComponent(m[1]) : '';
};
const page = (records, current, next, pageSize) => {
  const result = answer(records);
  intsvc.setPaginationHeaders(result, { current, next, pageSize, hasMore: next !== '' });
  return result;
};

  const { q, pageSize: asked, nextPage, ...input } = context.request?.query ?? {};
  if (!q || !String(q).trim()) return invalid('Query is missing. Enter the text to search YouTube for.');
  const token = intsvc.decodePageToken(nextPage) ?? {};
  const pageSize = Math.min(Math.max(Number(token.pageSize ?? asked ?? 20) || 20, 1), 20);
  const cursor = token.next ? String(token.next) : '';
  const query = { engine: 'youtube', search_query: String(q).trim(), ...pick(input, ['gl', 'hl']) };
  if (cursor) query['sp'] = cursor;

  const res = await intsvc.http({ method: 'GET', url: '/search.json', query });
  if (res.ok && noResults(res)) return page([], cursor, '', pageSize);
  if (!res.ok || res.body?.error) return failure(res, 'run the YouTube search');

  const raw = res.body?.video_results;
  const records = Array.isArray(raw) ? raw.map((v) => ({ position_on_page: v.position_on_page, title: v.title, link: v.link, channel_name: v.channel?.name, channel_link: v.channel?.link, channel_verified: v.channel?.verified === true, published_date: v.published_date, views: v.views, length: v.length, description: v.description, thumbnail: v.thumbnail?.static ?? v.thumbnail })) : [];
  const searchId = res.body?.search_metadata?.id;
  return page(records.map((r) => ({ ...r, search_id: searchId })), cursor, nextValue(res, 'sp'), pageSize);
}
