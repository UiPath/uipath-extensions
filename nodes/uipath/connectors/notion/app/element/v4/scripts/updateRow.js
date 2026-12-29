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
// With a side or center peek, p= names the open page and the path names the page behind it.
const PEEK_RE = new RegExp(`^[^#]*[?&]p=(${ID_RE.source})(?:[&#]|$)`, 'i');
const idOf = (problems, v, label, hint) => {
  const urlPath = text(v).split(/[?#]/)[0];
  const found = text(v).match(PEEK_RE) ?? urlPath.match(END_RE) ?? urlPath.match(ID_RE);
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
const richText = (s) => {
  const t = String(s);
  const out = [];
  for (let i = 0; i < t.length; i += 2000) out.push({ type: 'text', text: { content: t.slice(i, i + 2000) } });
  return out;
};
const listOf = (v) => (Array.isArray(v) ? v.map(text) : text(v).split(',').map((s) => s.trim())).filter(Boolean);
const READ_ONLY = new Set(['formula', 'rollup', 'created_time', 'created_by', 'last_edited_time', 'last_edited_by', 'unique_id', 'button']);
const toNotion = (problems, name, type, v) => {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return v;
  switch (type) {
    case 'title':
    case 'rich_text':
      return v === null ? [] : richText(v);
    case 'number': {
      if (v === null || text(v) === '') return null;
      const n = Number(v);
      if (!Number.isFinite(n)) {
        problems.push(`Property "${name}" must be a number.`);
        return undefined;
      }
      return n;
    }
    case 'select':
    case 'status':
      return v === null || text(v) === '' ? null : { name: text(v) };
    case 'multi_select':
      return listOf(v ?? []).map((n) => ({ name: n }));
    case 'date': {
      if (v === null || text(v) === '') return null;
      const [start, end] = text(v).split('/');
      return end ? { start: start.trim(), end: end.trim() } : { start: start.trim() };
    }
    case 'checkbox':
      return boolOf(problems, v, `Property "${name}"`);
    case 'url':
    case 'email':
    case 'phone_number':
      return v === null || text(v) === '' ? null : text(v);
    case 'people':
    case 'relation':
      return listOf(v ?? []).map((id) => ({ id }));
    case 'files':
      return listOf(v ?? []).map((u) => ({ name: u.split('?')[0].split('/').pop() || 'file', type: 'external', external: { url: u } }));
    default:
      problems.push(`Property "${name}" has the type ${type}, which this connector cannot write. Pass a Notion property value object for it, or leave it out.`);
      return undefined;
  }
};
const convertProps = (problems, input, types, locked = []) => {
  let props = input;
  if (typeof props === 'string' && text(props)) {
    try {
      props = JSON.parse(props);
    } catch (e) {
      problems.push('Properties is not valid JSON.');
      return {};
    }
  }
  if (props === undefined || props === null || props === '') return {};
  if (typeof props !== 'object' || Array.isArray(props)) {
    problems.push('Properties must be a JSON object such as {"Name": "Weekly note", "Status": "In progress"}.');
    return {};
  }
  const out = Object.create(null);
  const known = Object.keys(types);
  for (const [given, value] of Object.entries(props)) {
    const name = types[given] !== undefined ? given : known.find((k) => k.toLowerCase() === given.toLowerCase());
    if (name === undefined) {
      problems.push(`The data source has no property named "${given}". Its properties are ${known.map((k) => `${k} (${types[k]})`).join(', ')}.`);
      continue;
    }
    const type = types[name];
    if (locked.includes(name)) {
      problems.push(`Property "${name}" may have more than 25 items, and Notion returned only some of them. A write replaces the whole list, so it would delete the rest. Change it in Notion instead.`);
      continue;
    }
    if (READ_ONLY.has(type)) {
      problems.push(`Property "${name}" is a ${type} property. Notion sets it, so it cannot be written.`);
      continue;
    }
    const converted = toNotion(problems, name, type, value);
    if (converted !== undefined) out[name] = { [type]: converted };
  }
  return out;
};
const typesOf = (props) => Object.fromEntries(Object.entries(props ?? {}).map(([n, p]) => [n, p.type]));

async function execute(context) {
  const q = context.request?.query ?? {};
  const b = context.request?.body ?? {};
  const problems = [];
  const id = idOf(problems, q.id, 'Page ID', 'Paste the page ID or the page URL.');
  const hasProps = b.properties !== undefined && b.properties !== null && b.properties !== '';
  const hasTrash = b.inTrash !== undefined && b.inTrash !== null && b.inTrash !== '';
  if (!hasProps && !hasTrash) problems.push('Nothing to update. Set Properties, In trash, or both.');
  const trash = hasTrash ? boolOf(problems, b.inTrash, 'In trash') : false;
  if (problems.length) return invalid(problems);

  const body = {};
  if (hasProps) {
    const current = await intsvc.http({ method: 'GET', url: `/v1/pages/${id}`, headers: NOTION_HEADERS });
    if (failed(current)) return failure(current, `read the page '${text(q.id)}'`);
    const properties = convertProps(problems, b.properties, typesOf(current.body?.properties), simplify(current.body).truncatedProperties);
    if (problems.length) return invalid(problems);
    body.properties = properties;
  }
  if (hasTrash) body.in_trash = trash;

  const res = await intsvc.http({ method: 'PATCH', url: `/v1/pages/${id}`, headers: NOTION_HEADERS, body });
  if (failed(res)) return failure(res, `update the page '${text(q.id)}'`);
  res.body = simplify(res.body ?? {});
  return res;
}
