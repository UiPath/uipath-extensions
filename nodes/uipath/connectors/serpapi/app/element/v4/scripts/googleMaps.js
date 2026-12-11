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
  if (!q || !String(q).trim()) return invalid('Query is missing. Enter the place or business to search Google Maps for.');
  const token = intsvc.decodePageToken(nextPage) ?? {};
  const pageSize = Math.min(Math.max(Number(token.pageSize ?? asked ?? 20) || 20, 1), 20);
  const cursor = token.next ? String(token.next) : '';
  const query = { engine: 'google_maps', q: String(q).trim(), ...pick(input, ['ll', 'gl', 'hl']), type: 'search' };
  if (cursor) query['start'] = cursor;

  // Google Maps fails without a map center, so a Location name is turned into one.
  const place = String(input.location ?? '').trim();
  if (!query.ll && !place) return invalid('Location or Map center is missing. Enter a place, e.g. Austin, Texas, or a Map center such as @30.2672,-97.7431,14z.');
  if (!query.ll) {
    const found = await intsvc.http({ method: 'GET', url: '/locations.json', query: { q: place, limit: '1' } });
    if (!found.ok || !Array.isArray(found.body)) return failure(found, `find the location '${place}'`);
    const gps = found.body[0]?.gps;
    if (!Array.isArray(gps) || gps.length < 2) return invalid(`SerpApi has no location named '${place}'. Use Search Locations to find the exact name, or enter a Map center.`);
    query.ll = `@${gps[1]},${gps[0]},14z`;
  }

  const res = await intsvc.http({ method: 'GET', url: '/search.json', query });
  if (res.ok && noResults(res)) return page([], cursor, '', pageSize);
  if (!res.ok || res.body?.error) return failure(res, 'run the Google Maps search');

  const raw = res.body?.local_results ?? (res.body?.place_results ? [res.body.place_results] : []);
  const records = Array.isArray(raw) ? raw.map((p) => ({ position: p.position, title: p.title, place_id: p.place_id, data_id: p.data_id, address: p.address, phone: p.phone, website: p.website, rating: p.rating, reviews: p.reviews, price: p.price, type: p.type, types: p.types, open_state: p.open_state, latitude: p.gps_coordinates?.latitude, longitude: p.gps_coordinates?.longitude, thumbnail: p.thumbnail })) : [];
  const searchId = res.body?.search_metadata?.id;
  return page(records.map((r) => ({ ...r, search_id: searchId })), cursor, nextValue(res, 'start'), pageSize);
}
