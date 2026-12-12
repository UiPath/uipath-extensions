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

const FIELD_SCHEMAS = ['keyword', 'integer', 'float', 'geo', 'text', 'bool', 'datetime', 'uuid'];

async function execute(context) {
  const q = context.request?.query ?? {};
  const b = context.request?.body ?? {};
  const problems = [];
  const name = collectionName(problems, q);
  const fieldName = text(b.fieldName);
  if (fieldName === '') problems.push('Field Name is required.');
  const fieldSchema = text(b.fieldSchema);
  if (!FIELD_SCHEMAS.includes(fieldSchema)) problems.push(`Field Type must be one of ${FIELD_SCHEMAS.join(', ')}.`);
  if (problems.length) return invalid(problems);
  const res = await intsvc.http({ method: 'PUT', url: path(name, '/index'), query: { wait: 'true' }, body: { field_name: fieldName, field_schema: fieldSchema } });
  if (res.status >= 400) return failure(res, 'create the payload index');
  return answer({ status: res.body?.result?.status, operationId: res.body?.result?.operation_id });
}
