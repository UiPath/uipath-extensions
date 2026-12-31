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
  const b = context.request?.body ?? {};
  const problems = [];
  const id = idOf(problems, q.id, 'Page ID', 'Paste the page ID or the page URL.');
  const mode = text(b.mode) || 'append';
  const markdown = b.markdown === undefined || b.markdown === null ? '' : String(b.markdown);
  const replaceAll = boolOf(problems, b.replaceAll, 'Replace all');
  if (!['append', 'prepend', 'replace', 'findReplace'].includes(mode)) problems.push('Mode must be append, prepend, replace or findReplace.');
  if (mode !== 'replace' && mode !== 'findReplace' && !text(markdown)) problems.push('Markdown is empty. Enter the Markdown to add.');
  if ((mode === 'replace' || mode === 'findReplace') && (b.markdown === undefined || b.markdown === null)) problems.push('Markdown is missing. Enter the replacement Markdown, or an empty string to clear the content on purpose.');
  if (mode === 'findReplace' && !text(b.find)) problems.push('Find is empty. Enter the exact text on the page that Markdown replaces.');
  if (problems.length) return invalid(problems);

  let body;
  if (mode === 'findReplace') {
    body = { type: 'update_content', update_content: { content_updates: [{ old_str: String(b.find), new_str: markdown, replace_all_matches: replaceAll }] } };
  } else if (mode === 'replace') {
    body = { type: 'replace_content', replace_content: { new_str: markdown } };
  } else {
    body = { type: 'insert_content', insert_content: { content: markdown, position: { type: mode === 'prepend' ? 'start' : 'end' } } };
  }
  body.markdown_version = 'v2';

  const res = await intsvc.http({ method: 'PATCH', url: `/v1/pages/${id}/markdown`, headers: NOTION_HEADERS, body });
  if (failed(res)) return failure(res, `update the content of page '${text(q.id)}'`);
  const m = res.body ?? {};
  res.body = {
    id: m.id ?? id,
    markdown: m.markdown ?? '',
    truncated: m.truncated ?? false,
    unknownBlockIds: m.unknown_block_ids ?? [],
    warnings: m.warnings ?? [],
  };
  return res;
}
