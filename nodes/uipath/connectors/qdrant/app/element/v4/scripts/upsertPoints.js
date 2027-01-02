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
const MODES_NEEDING_VERSION = ['insert_only', 'update_only'];
const versionCheck = async (mode) => {
  const res = await intsvc.http({ method: 'GET', url: '/' });
  if (res.status === 403 || res.status === 404) return invalid([`Qdrant answered GET / with HTTP ${res.status}, so Update Mode ${mode} cannot be checked. Leave Update Mode empty, or allow GET / on this instance.`]);
  if (res.status >= 400) return failure(res, 'read the Qdrant version');
  const version = text(res.body?.version);
  const m = /^(\d+)\.(\d+)/.exec(version);
  if (!m) return invalid([`Qdrant did not report its version, so Update Mode ${mode} cannot be checked. Leave Update Mode empty, or use Qdrant 1.17 or later.`]);
  if (Number(m[1]) > 1 || (Number(m[1]) === 1 && Number(m[2]) >= 17)) return undefined;
  return invalid([`Update Mode ${mode} needs Qdrant 1.17 or later. This instance runs ${version}, which ignores it and would overwrite points. Leave Update Mode empty, or upgrade Qdrant.`]);
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const b = context.request?.body ?? {};
  const problems = [];
  const name = collectionName(problems, q);
  if (!Array.isArray(b.points) || b.points.length === 0) problems.push('Points must be a non-empty array of objects with an id and a vector.');
  else {
    const bad = b.points.findIndex((p) => !isObject(p) || (typeof p.id !== 'number' && text(p.id) === '') || p.vector === undefined);
    if (bad >= 0) problems.push(`Point ${bad + 1} needs an id (an unsigned integer or a UUID) and a vector.`);
    const badId = inexactId(b.points.map((p) => p?.id));
    if (badId !== undefined) problems.push(`Id ${badId} is not a point id this connector can send exactly. Use a UUID or a whole number up to ${Number.MAX_SAFE_INTEGER}.`);
  }
  const mode = text(b.updateMode);
  if (mode !== '' && !['upsert', 'insert_only', 'update_only'].includes(mode)) problems.push('Update Mode must be upsert, insert_only or update_only.');
  if (problems.length) return invalid(problems);
  if (MODES_NEEDING_VERSION.includes(mode)) {
    const refused = await versionCheck(mode);
    if (refused) return refused;
  }
  const body = { points: b.points };
  if (mode !== '') body.update_mode = mode;
  const res = await intsvc.http({ method: 'PUT', url: path(name, '/points'), query: { wait: flag(q.wait, true) ? 'true' : 'false' }, body });
  if (res.status >= 400) return failure(res, 'upsert the points');
  return answer({ status: res.body?.result?.status, operationId: res.body?.result?.operation_id });
}
