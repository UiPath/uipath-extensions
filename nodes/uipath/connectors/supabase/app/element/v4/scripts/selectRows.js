const bad = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

// Drops inputs that were left empty.
const clean = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''),
);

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

async function execute(context) {
  const { table, schema, select, filter, order, pageSize: asked, nextPage } = context.request?.query ?? {};
  if (!table) return bad('table is missing. Pass the name of the table or view to read.');
  const filters = parseFilter(filter);
  if (!filters) return bad('filter is not valid. Use column=operator.value, joined with &, for example status=eq.active&age=gt.18.');

  const page = intsvc.decodePageToken(nextPage) ?? {};
  const pageSize = Number(page.pageSize ?? asked ?? 100);
  const offset = Number(page.next ?? 0);

  const res = await intsvc.http({
    method: 'GET',
    url: `/rest/v1/${encodeURIComponent(table)}`,
    query: clean({ ...filters, select, order, limit: pageSize, offset }),
    ...(schema ? { headers: { 'Accept-Profile': schema } } : {}),
  });
  if (res.status >= 400) return res;

  const rows = Array.isArray(res.body) ? res.body : [];
  // A project can cap a page below pageSize, so a short page is not the last one: only an empty page is.
  const hasMore = rows.length > 0;
  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: rows,
  };
  intsvc.setPaginationHeaders(result, {
    current: page.next,
    next: hasMore ? String(offset + rows.length) : '',
    pageSize,
    hasMore,
  });
  return result;
}
