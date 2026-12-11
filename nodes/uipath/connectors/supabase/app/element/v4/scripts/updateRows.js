const bad = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

// "status=eq.active&age=gt.18" -> { status: "eq.active", age: "gt.18" }, or null when a part is not column=operator.value.
// A column used twice is sent as one and=(...) condition.
const parseFilter = (text) => {
  const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  // Not columns: a filter made only of these would select every row.
  const reserved = ['select', 'order', 'limit', 'offset', 'columns', 'on_conflict', '__proto__'];
  const seen = new Map();
  for (const part of String(text ?? '').split('&')) {
    if (part.trim() === '') continue;
    const i = part.indexOf('=');
    if (i <= 0) return null;
    const key = decode(part.slice(0, i)).trim();
    const value = decode(part.slice(i + 1)).trim();
    if (key === '' || value === '' || reserved.includes(key)) return null;
    seen.set(key, [...(seen.get(key) ?? []), value]);
  }
  const out = {};
  const extra = [];
  for (const [key, values] of seen) {
    if (values.length === 1) out[key] = values[0];
    else values.forEach((v) => extra.push(`${key}.${v}`));
  }
  if (extra.length) {
    if (out.and) extra.push(`and${out.and}`);
    out.and = `(${extra.join(',')})`;
  }
  return out;
};

// Accepts the value itself or its JSON text.
const asJson = (value) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (e) { return undefined; }
};

async function execute(context) {
  const { table, schema, filter } = context.request?.query ?? {};
  if (!table) return bad('table is missing. Pass the name of the table to update.');
  const filters = parseFilter(filter);
  if (!filters) return bad('filter is not valid. Use column=operator.value, joined with &, for example status=eq.active&age=gt.18.');
  if (Object.keys(filters).length === 0) {
    return bad('filter is missing. Pass the condition that selects the rows to update, for example id=eq.42.');
  }
  const values = asJson(context.request?.body?.values);
  if (values === null || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length === 0) {
    return bad('values is missing or not valid. Pass an object of column names and new values, for example {"status":"done"}.');
  }

  return await intsvc.http({
    method: 'PATCH',
    url: `/rest/v1/${encodeURIComponent(table)}`,
    query: filters,
    headers: { Prefer: 'return=representation', ...(schema ? { 'Content-Profile': schema } : {}) },
    body: values,
  });
}
