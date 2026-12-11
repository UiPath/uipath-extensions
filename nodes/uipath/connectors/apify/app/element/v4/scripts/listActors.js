const JSON_HEADERS = { 'content-type': 'application/json' };
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: JSON_HEADERS, body });
const invalid = (problems) => answer({ message: problems.join(' ') }, 400);
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const flag = (v) => v === true || /^(true|1|yes)$/i.test(text(v));
const whole = (problems, v, label, min, max) => {
  if (text(v) === '') return undefined;
  const n = Number(text(v));
  if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
    problems.push(`${label} must be a whole number from ${min}${max !== undefined ? ` to ${max}` : ' up'}.`);
    return undefined;
  }
  return n;
};
const csv = (v) => text(v).split(',').map((s) => s.trim()).filter(Boolean).join(',');
const failure = (res, doing) => {
  const err = res.body?.error;
  const said = text(typeof err === 'string' ? err : (err?.message ?? (typeof res.body === 'string' ? res.body : '')));
  const quoted = said ? ` Apify said: ${said}` : '';
  const retry = res.headers?.['retry-after'];
  const status = res.status >= 400 ? res.status : 502;
  let message;
  if (status === 401) message = 'Apify rejected the API token of this connection. Create a new token in Apify Console under Settings, API and integrations, then update the connection.';
  else if (status === 402) message = `Apify could not ${doing} because the account is out of usage credit or the Actor needs a paid plan.${quoted}`;
  else if (status === 403) message = `The API token of this connection may not ${doing}. Use a token that has access to this resource.${quoted}`;
  else if (status === 404) message = `Apify could not find what it needs to ${doing}. Check the ID, or use the username~name form.${quoted}`;
  else if (status === 408) message = `Apify gave up waiting while it tried to ${doing}. For long jobs use Run Actor and poll with Get Run.${quoted}`;
  else if (status === 413) message = `Apify refused the input to ${doing} because it is too large.${quoted}`;
  else if (status === 429) message = `Apify rate limited the request to ${doing}. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  else if (status >= 500) message = `Apify failed to ${doing} (HTTP ${status}). Try again in a few minutes.`;
  else message = `Apify could not ${doing}.${quoted || ` HTTP ${status}.`}`;
  return {
    ok: false,
    status,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) },
  };
};
const pageOf = (context) => {
  const q = context.request?.query ?? {};
  const token = intsvc.decodePageToken(q.nextPage) ?? {};
  return { q, offset: Number(token.next ?? 0) || 0, pageSize: Number(token.pageSize ?? q.pageSize ?? 50) || 50 };
};
const pageHeaders = (res, offset, pageSize, list) => {
  const total = Number(list.total);
  const count = Array.isArray(list.items) ? list.items.length : 0;
  const hasMore = Number.isFinite(total) ? offset + count < total : count === pageSize;
  intsvc.setPaginationHeaders(res, { current: String(offset), next: hasMore ? String(offset + count) : '', pageSize, hasMore });
};

async function execute(context) {
  const { offset, pageSize } = pageOf(context);
  const query = { my: true, offset, limit: Math.min(Math.max(pageSize, 1), 1000), desc: true };
  const res = await intsvc.http({ method: 'GET', url: '/v2/actors', query });
  if (res.status >= 400) return failure(res, 'list your Actors');
  const list = res.body?.data ?? { items: [] };
  res.body = (list.items ?? []).map((a) => ({
    id: a.id,
    value: `${a.username}~${a.name}`,
    name: a.title ? `${a.title} (${a.username}/${a.name})` : `${a.username}/${a.name}`,
  }));
  pageHeaders(res, offset, query.limit, { ...list, items: res.body });
  return res;
}
