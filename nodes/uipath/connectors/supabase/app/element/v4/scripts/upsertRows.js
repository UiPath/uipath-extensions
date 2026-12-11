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

// Accepts the value itself or its JSON text.
const asJson = (value) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (e) { return undefined; }
};

async function execute(context) {
  const { table, schema, onConflict } = context.request?.query ?? {};
  if (!table) return bad('table is missing. Pass the name of the table to upsert into.');
  const rows = asJson(context.request?.body?.rows);
  const isRow = (r) => r !== null && typeof r === 'object' && !Array.isArray(r);
  if (!(isRow(rows) || (Array.isArray(rows) && rows.length > 0 && rows.every(isRow)))) {
    return bad('rows is missing or not valid. Pass one row object or a list of row objects, for example [{"name":"Ada"}].');
  }

  return await intsvc.http({
    method: 'POST',
    url: `/rest/v1/${encodeURIComponent(table)}`,
    query: clean({ on_conflict: onConflict }),
    headers: { Prefer: 'resolution=merge-duplicates,return=representation', ...(schema ? { 'Content-Profile': schema } : {}) },
    body: rows,
  });
}
