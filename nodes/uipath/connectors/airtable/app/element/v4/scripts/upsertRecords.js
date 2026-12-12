const JSON_HEADERS = { 'content-type': 'application/json' };
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: JSON_HEADERS, body });
const invalid = (problems) => answer({ message: problems.join(' ') }, 400);
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const flag = (v) => v === true || /^(true|1|yes)$/i.test(text(v));
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const whole = (problems, v, label, min, max) => {
  if (text(v) === '') return undefined;
  const n = Number(text(v));
  if (!Number.isInteger(n) || n < min || n > max) {
    problems.push(`${label} must be a whole number from ${min} to ${max}.`);
    return undefined;
  }
  return n;
};
const failure = (res, doing) => {
  const err = res.body?.error;
  const type = text(typeof err === 'string' ? err : err?.type);
  const detail = text(typeof err === 'object' && err !== null ? err.message : '');
  const said = [type, detail].filter(Boolean).join(': ');
  const quoted = said ? ` Airtable said: ${said}` : '';
  const status = res.status >= 400 ? res.status : 502;
  let message;
  if (status === 401) message = 'Airtable rejected the personal access token of this connection. Create a new token at airtable.com/create/tokens and update the connection.';
  else if (status === 403) message = `Airtable refused to ${doing}. The token needs the right scope and the base added to its access list, and your Airtable user needs access to the base, or the base, table or record does not exist.${quoted}`;
  else if (status === 404) message = `Airtable could not find what it needs to ${doing}. Check the base, the table and the record ID.${quoted}`;
  else if (status === 413) message = `Airtable refused to ${doing} because the request is too large.${quoted}`;
  else if (status === 422) message = `Airtable could not ${doing} because a value or a field name is not valid.${quoted}`;
  else if (status === 429) message = `Airtable rate limited the request to ${doing}. The limit is 5 requests per second per base. Wait 30 seconds and try again.`;
  else if (status >= 500) message = `Airtable failed to ${doing} (HTTP ${status}). Try again in a few minutes.${quoted}`;
  else message = `Airtable could not ${doing}.${quoted || ` HTTP ${status}.`}`;
  return { ok: false, status, headers: { ...JSON_HEADERS, ...(res.headers?.['retry-after'] !== undefined ? { 'retry-after': res.headers['retry-after'] } : {}) }, body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) } };
};
const baseOf = (problems, q) => {
  const id = text(q.baseId);
  if (id === '') problems.push('Base is required.');
  else if (!/^app[A-Za-z0-9]+$/.test(id)) problems.push('Base must be a base ID that starts with app. Pick a base from the list.');
  return id;
};
const tableOf = (problems, q) => {
  const id = text(q.tableId);
  if (id === '') problems.push('Table is required.');
  else if (id === '.' || id === '..' || /[\u0000-\u001f]/.test(id)) problems.push('Table must be a table ID or a table name, not . or .. and without control characters.');
  return id;
};
const recordIdOf = (problems, v, label) => {
  const id = text(v);
  if (id === '') problems.push(`${label} is required.`);
  else if (!/^rec[A-Za-z0-9]+$/.test(id)) problems.push(`${label} must be a record ID that starts with rec.`);
  return id;
};
const tablePath = (base, table, tail = '') => `/${encodeURIComponent(base)}/${encodeURIComponent(table)}${tail}`;
const BATCH_MAX = 10;
const recordsOf = (problems, b, shape) => {
  const list = b.records;
  if (list === undefined || list === null || (Array.isArray(list) && list.length === 0)) {
    if (isObject(b.fields)) return shape === 'update' ? [] : [{ fields: b.fields }];
    problems.push(shape === 'update' ? 'Give Records, or Record ID with Fields.' : 'Give Records, or Fields for one record.');
    return [];
  }
  if (Array.isArray(list) && list.length > 0 && isObject(b.fields)) {
    problems.push('Give Records or Fields, not both.');
    return [];
  }
  if (!Array.isArray(list)) {
    problems.push('Records must be an array.');
    return [];
  }
  if (list.length > BATCH_MAX) problems.push(`Airtable accepts at most ${BATCH_MAX} records per request. Split the list and call again.`);
  list.forEach((r, i) => {
    if (!isObject(r) || !isObject(r.fields)) problems.push(`Record ${i + 1} must be an object with a fields object.`);
    else if (shape === 'update' && !/^rec[A-Za-z0-9]+$/.test(text(r.id))) problems.push(`Record ${i + 1} needs an id that starts with rec.`);
  });
  return list;
};
const pageOf = (context) => {
  const q = context.request?.query ?? {};
  const token = intsvc.decodePageToken(q.nextPage) ?? {};
  return { q, offset: text(token.next) };
};
const pageHeaders = (res, current, next, pageSize) => {
  intsvc.setPaginationHeaders(res, { current, next: next || '', pageSize, hasMore: Boolean(next) });
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const b = context.request?.body ?? {};
  const problems = [];
  const base = baseOf(problems, q);
  const table = tableOf(problems, q);
  const records = recordsOf(problems, b, 'create');
  const merge = Array.isArray(b.fieldsToMergeOn) ? b.fieldsToMergeOn.map(text).filter(Boolean) : text(b.fieldsToMergeOn).split(',').map((s) => s.trim()).filter(Boolean);
  if (merge.length < 1 || merge.length > 3) problems.push('Fields to merge on needs 1 to 3 field names.');
  if (problems.length) return invalid(problems);
  const body = { performUpsert: { fieldsToMergeOn: merge }, records: records.map((r) => ({ fields: r.fields })) };
  if (flag(b.typecast)) body.typecast = true;
  const res = await intsvc.http({ method: 'PATCH', url: tablePath(base, table), body });
  if (res.status >= 400) return failure(res, 'upsert the records');
  const out = {
    records: (res.body?.records ?? []).map((r) => ({ id: r.id, createdTime: r.createdTime, fields: r.fields ?? {} })),
    createdRecords: res.body?.createdRecords ?? [],
    updatedRecords: res.body?.updatedRecords ?? [],
  };
  // One record: also give it at the top level, where id, createdTime and fields are declared.
  if (out.records.length === 1) Object.assign(out, out.records[0]);
  if (res.body?.details !== undefined) out.details = res.body.details;
  return answer(out);
}
