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

async function execute(context) {
  const q = context.request?.query ?? {};
  const problems = [];
  const id = idOf(problems, q.id, 'Page ID', 'Paste the page ID or the page URL.');
  if (problems.length) return invalid(problems);

  const res = await intsvc.http({ method: 'GET', url: `/v1/pages/${id}/markdown`, headers: NOTION_HEADERS, query: { markdown_version: 'v2' } });
  if (failed(res)) return failure(res, `read the content of page '${text(q.id)}'`);
  const m = res.body ?? {};
  res.body = {
    id: m.id ?? id,
    markdown: m.markdown ?? '',
    truncated: m.truncated ?? false,
    unknownBlockIds: m.unknown_block_ids ?? [],
  };
  return res;
}
