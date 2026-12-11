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
const ref = (problems, v, label, hint) => {
  const s = text(v);
  if (!s) {
    problems.push(`${label} is empty. ${hint}`);
    return '';
  }
  return encodeURIComponent(s.replace('/', '~'));
};
const itemQuery = (problems, q) => {
  const out = { format: 'json' };
  const offset = whole(problems, q.offset, 'Offset', 0);
  if (offset !== undefined) out.offset = offset;
  out.limit = whole(problems, q.limit, 'Limit', 1, 1000) ?? 100;
  for (const name of ['fields', 'omit', 'flatten']) {
    const list = csv(q[name]);
    if (list) out[name] = list;
  }
  for (const name of ['clean', 'desc', 'skipEmpty', 'skipHidden']) {
    if (text(q[name]) !== '') out[name] = flag(q[name]);
  }
  return out;
};
const itemsView = (res, offsetAsked, limitAsked) => {
  const items = res.body;
  const count = Number(res.headers?.['x-apify-pagination-count']);
  const total = Number(res.headers?.['x-apify-pagination-total']);
  const offset = Number(res.headers?.['x-apify-pagination-offset'] ?? offsetAsked ?? 0);
  const scanned = Number.isFinite(count) ? count : items.length;
  const hasTotal = res.headers?.['x-apify-pagination-total'] !== undefined && Number.isFinite(total) && total >= offset + items.length;
  const next = offset + limitAsked;
  const done = hasTotal ? next >= total : scanned === 0 || scanned < limitAsked;
  return { items, itemCount: items.length, total: hasTotal ? total : null, offset, nextOffset: done ? null : next };
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const problems = [];
  const dataset = ref(problems, q.datasetId, 'Dataset', 'Enter a dataset ID or username~dataset-name, for example the Dataset ID output of Get Run.');
  const query = itemQuery(problems, q);
  if (problems.length) return invalid(problems);

  const res = await intsvc.http({ method: 'GET', url: `/v2/datasets/${dataset}/items`, query });
  if (res.status >= 400) return failure(res, `read the dataset '${text(q.datasetId)}'`);
  if (!Array.isArray(res.body)) return answer({ message: 'Apify did not return a list of items for this dataset.', providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) }, 502);
  res.body = itemsView(res, query.offset, query.limit);
  return res;
}
