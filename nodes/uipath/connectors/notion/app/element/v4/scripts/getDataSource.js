const NOTION_HEADERS = { 'Notion-Version': '2026-03-11' };
const JSON_HEADERS = { 'content-type': 'application/json' };
const answer = (body, status = 200, extra = {}) => ({ ok: status < 400, status, headers: { ...JSON_HEADERS, ...extra }, body });
const invalid = (problems) => answer({ object: 'error', status: 400, code: 'validation_error', message: problems.join(' ') }, 400);
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const boolOf = (problems, v, label) => {
  if (typeof v === 'boolean') return v;
  const t = text(v).toLowerCase();
  if (['', 'false', '0', 'no'].includes(t)) return false;
  if (['true', '1', 'yes'].includes(t)) return true;
  problems.push(`${label} must be true or false, not "${text(v)}".`);
  return false;
};
const failed = (res) => res.status >= 400 || !res.body?.object;
const SHARE_HINT = 'If the page or data source exists, share it with the integration. In Notion, open it, choose the ... menu, then Connections, then add this integration. Notion reports an unshared page as not found.';
const failure = (res, doing) => {
  const code = res.body?.code ?? null;
  const said = text(res.body?.message);
  const quoted = said ? ` Notion said: ${said}` : '';
  const retry = res.headers?.['retry-after'];
  const status = res.status >= 400 ? res.status : 502;
  let message;
  if (res.status < 400) message = `Notion sent an unexpected answer (HTTP ${res.status}) when it tried to ${doing}. A proxy or a wrong base URL can cause this. The base URL must be https://api.notion.com.`;
  else if (status === 401) message = 'Notion rejected the token of this connection because it is invalid or expired. Create a new integration token in the Notion developer portal, then update the connection.';
  else if (status === 403) message = `This connection may not ${doing}. Check that the integration has the read, update and insert content capabilities, and that no workspace block limit applies.${quoted}`;
  else if (status === 404) message = `Notion could not find what it needs to ${doing}. Check the ID. ${SHARE_HINT}${/data source /.test(doing) ? ' If the ID came from a database URL, it is a database ID, not a data source ID. Use List Data Sources to find the data source ID.' : ''}${quoted}`;
  else if (status === 409) message = `Notion reported a conflict while it tried to ${doing}. Try again.${quoted}`;
  else if (status === 429 || status === 529) message = `Notion rate limited the request to ${doing}. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  else if (status >= 500) message = `Notion failed to ${doing} (HTTP ${status}). Try again in a few minutes.${code === 'service_unavailable' ? ' A write can succeed even when this error is returned, so read the object again before you repeat the write.' : ''}`;
  else message = `Notion could not ${doing}.${quoted || ` HTTP ${status}.`}`;
  return answer(
    { object: 'error', status, code, message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) },
    status,
    retry ? { 'retry-after': String(retry) } : {},
  );
};
const ID_RE = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi;
// A page title can end in hex digits, so the ID at the end of the path wins.
const END_RE = new RegExp(`(?:^|[^0-9a-f])(${ID_RE.source})/*$`, 'i');
const idOf = (problems, v, label, hint) => {
  const urlPath = text(v).split(/[?#]/)[0];
  const found = urlPath.match(END_RE) ?? urlPath.match(ID_RE);
  if (!found) {
    problems.push(`${label} is empty or is not a Notion ID. ${hint}`);
    return '';
  }
  return found[found.length - 1];
};
const plain = (arr) => (Array.isArray(arr) ? arr.map((t) => t.plain_text ?? '').join('') : '');
const dateOf = (d) => (d ? (d.end ? `${d.start}/${d.end}` : d.start) : null);
const valueOf = (p) => {
  switch (p.type) {
    case 'title':
    case 'rich_text':
      return plain(p[p.type]);
    case 'number':
    case 'checkbox':
    case 'url':
    case 'email':
    case 'phone_number':
    case 'created_time':
    case 'last_edited_time':
      return p[p.type] ?? null;
    case 'select':
    case 'status':
      return p[p.type]?.name ?? null;
    case 'multi_select':
      return (p.multi_select ?? []).map((o) => o.name);
    case 'date':
      return dateOf(p.date);
    case 'people':
    case 'relation':
      return (p[p.type] ?? []).map((x) => x.id);
    case 'files':
      return (p.files ?? []).map((f) => f.external?.url ?? f.file?.url ?? f.name);
    case 'created_by':
    case 'last_edited_by':
      return p[p.type]?.id ?? null;
    case 'unique_id':
      return p.unique_id?.number != null ? `${p.unique_id.prefix ? `${p.unique_id.prefix}-` : ''}${p.unique_id.number}` : null;
    case 'formula': {
      const f = p.formula;
      if (!f || f.type === 'unsupported') return null;
      return f.type === 'date' ? dateOf(f.date) : (f[f.type] ?? null);
    }
    case 'rollup': {
      const r = p.rollup;
      if (!r || r.type === 'unsupported') return null;
      if (r.type === 'array') return (r.array ?? []).map(valueOf);
      return r.type === 'date' ? dateOf(r.date) : (r[r.type] ?? null);
    }
    default:
      return p[p.type] ?? null;
  }
};
const simplify = (page) => {
  const values = Object.create(null);
  const truncatedProperties = [];
  let title = '';
  for (const [name, p] of Object.entries(page.properties ?? {})) {
    values[name] = valueOf(p);
    if ((p.type === 'relation' && p.has_more === true) || (p.type === 'people' && (p.people ?? []).length >= 25)) truncatedProperties.push(name);
    if (p.type === 'title') title = plain(p.title);
  }
  const parent = page.parent ?? {};
  return {
    id: page.id,
    url: page.url ?? null,
    title,
    createdTime: page.created_time ?? null,
    lastEditedTime: page.last_edited_time ?? null,
    inTrash: page.in_trash ?? false,
    parentType: parent.type ?? null,
    parentId: typeof parent[parent.type] === 'string' ? parent[parent.type] : null,
    values,
    truncatedProperties,
  };
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const problems = [];
  const id = idOf(problems, q.id, 'Data source ID', 'Pick a data source from the list, or copy its ID from List Data Sources.');
  if (problems.length) return invalid(problems);

  const res = await intsvc.http({ method: 'GET', url: `/v1/data_sources/${id}`, headers: NOTION_HEADERS });
  if (failed(res)) return failure(res, `read the data source '${text(q.id)}'`);
  const d = res.body ?? {};
  res.body = {
    id: d.id,
    name: plain(d.title) || '(untitled)',
    url: d.url ?? null,
    databaseId: d.parent?.database_id ?? null,
    properties: Object.entries(d.properties ?? {}).map(([name, p]) => ({
      name,
      id: p.id,
      type: p.type,
      options: ['select', 'multi_select', 'status'].includes(p.type) ? (p[p.type]?.options ?? []).map((o) => o.name) : [],
    })),
  };
  return res;
}
