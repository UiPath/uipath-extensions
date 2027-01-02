const JSON_HEADERS = { 'content-type': 'application/json' };
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: JSON_HEADERS, body });
const invalid = (problems) => answer({ message: problems.join(' ') }, 400);
const flag = (v, fallback) => (text(v) === '' ? fallback : v === true || /^(true|1|yes)$/i.test(text(v)));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const vendorSaid = (body) => {
  const err = body?.status?.error ?? body?.error ?? body?.message;
  return text(typeof err === 'string' ? err : typeof body === 'string' ? body : '');
};
const failure = (res, doing) => {
  const said = vendorSaid(res.body);
  const quoted = said ? ` Qdrant said: ${said}` : '';
  const status = res.status >= 400 ? res.status : 502;
  let message;
  if (status === 401) message = 'Qdrant rejected the API key of this connection. Check the key on the connection, or leave it empty for an instance that has no API key.';
  else if (status === 403) message = `The API key of this connection may not ${doing}. Use a key with write access.${quoted}`;
  else if (status === 404) message = `Qdrant could not find what it needs to ${doing}. Check the collection name.${quoted}`;
  else if (status === 409) message = `Qdrant refused to ${doing} because of a conflict. The collection may already exist.${quoted}`;
  else if (status === 429) message = 'Qdrant rate limited the request. Wait a moment and try again.';
  else if (status >= 500) message = `Qdrant failed to ${doing} (HTTP ${status}). Try again in a few minutes.${quoted}`;
  else message = `Qdrant could not ${doing}.${quoted || ` HTTP ${status}.`}`;
  return { ok: false, status, headers: { ...JSON_HEADERS, ...(res.headers?.['retry-after'] !== undefined ? { 'retry-after': res.headers['retry-after'] } : {}) }, body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) } };
};
const collectionName = (problems, q) => {
  const name = text(q.collectionName);
  if (name === '') problems.push('Collection is required.');
  return name;
};
const path = (name, tail = '') => `/collections/${encodeURIComponent(name)}${tail}`;
const inexactId = (ids) => ids.find((v) => typeof v === 'number' && (!Number.isSafeInteger(v) || v < 0));
const GROUPS = ['must', 'should', 'must_not', 'min_should'];
// A filter without a condition matches every point, also when it is one part of another filter.
const hasConditions = (filter) => {
  if (isObject(filter.min_should) && !(filter.min_should.min_count > 0)) return false;
  const parts = [filter.must, filter.should, filter.must_not, filter.min_should?.conditions].flat().filter(isObject);
  return parts.length > 0 && parts.every((c) => {
    if (isObject(c.nested)) return isObject(c.nested.filter) && hasConditions(c.nested.filter);
    // An empty list or text, or its negation, can match every point that has the key. An empty value is an exact match.
    if (isObject(c.match) && Object.entries(c.match).some(([k, v]) => k !== 'value' && (Array.isArray(v) ? v.length === 0 : text(v) === ''))) return false;
    const bounds = c.range ?? c.values_count;
    if (isObject(bounds)) return ['gt', 'gte', 'lt', 'lte'].some((k) => text(bounds[k]) !== '');
    return Object.keys(c).some((k) => !GROUPS.includes(k)) || hasConditions(c);
  });
};
const hasIdValues = (v) => {
  if (Array.isArray(v)) return v.flatMap(hasIdValues);
  return isObject(v) ? Object.entries(v).flatMap(([k, x]) => (k === 'has_id' ? x : hasIdValues(x))) : [];
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const b = context.request?.body ?? {};
  const problems = [];
  const name = collectionName(problems, q);
  const hasIds = Array.isArray(b.ids) && b.ids.length > 0;
  const hasFilter = isObject(b.filter) && Object.keys(b.filter).length > 0;
  if (!Array.isArray(b.ids) && text(b.ids) !== '') problems.push('Ids must be an array of unsigned integers or UUIDs.');
  if (!isObject(b.filter) && (Array.isArray(b.filter) || text(b.filter) !== '')) problems.push('Filter must be an object that holds must, should, must_not or min_should.');
  else if (hasIds === hasFilter) problems.push('Set exactly one of Ids and Filter.');
  else if (hasFilter && !hasConditions(b.filter)) problems.push('Filter, or a filter inside it, holds no condition, a range or values_count without a bound, a match (other than value) with an empty list or text, or a min_count of 0, so it can match every point. Give each one a condition in must, should, must_not or min_should.');
  const badId = inexactId([...(hasIds ? b.ids : []), ...hasIdValues(b.filter)]);
  if (badId !== undefined) problems.push(`Id ${badId} is not a point id this connector can send exactly. Use a UUID or a whole number up to ${Number.MAX_SAFE_INTEGER}.`);
  if (problems.length) return invalid(problems);
  const body = hasIds ? { points: b.ids } : { filter: b.filter };
  const res = await intsvc.http({ method: 'POST', url: path(name, '/points/delete'), query: { wait: flag(q.wait, true) ? 'true' : 'false' }, body });
  if (res.status >= 400) return failure(res, 'delete the points');
  return answer({ status: res.body?.result?.status, operationId: res.body?.result?.operation_id });
}
