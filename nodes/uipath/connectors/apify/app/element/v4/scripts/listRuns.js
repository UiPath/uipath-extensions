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
const TERMINAL = ['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED'];
const STATUSES = ['READY', 'RUNNING', 'SUCCEEDED', 'FAILED', 'TIMING-OUT', 'TIMED-OUT', 'ABORTING', 'ABORTED'];
const runView = (r) => ({
  id: r.id,
  actorId: r.actId,
  taskId: r.actorTaskId ?? null,
  status: r.status,
  isFinished: TERMINAL.includes(r.status),
  statusMessage: r.statusMessage ?? null,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt ?? null,
  buildId: r.buildId,
  buildNumber: r.buildNumber ?? null,
  exitCode: r.exitCode ?? null,
  origin: r.meta?.origin ?? null,
  datasetId: r.defaultDatasetId,
  keyValueStoreId: r.defaultKeyValueStoreId,
  requestQueueId: r.defaultRequestQueueId,
  containerUrl: r.containerUrl ?? null,
  consoleUrl: r.consoleUrl ?? (r.id ? `https://console.apify.com/view/runs/${r.id}` : null),
  usageTotalUsd: r.usageTotalUsd ?? null,
  stats: r.stats ?? null,
  options: r.options ?? null,
});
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

const listView = (r) => ({
  id: r.id,
  actorId: r.actId,
  taskId: r.actorTaskId ?? null,
  status: r.status,
  isFinished: TERMINAL.includes(r.status),
  startedAt: r.startedAt,
  finishedAt: r.finishedAt ?? null,
  buildId: r.buildId,
  buildNumber: r.buildNumber ?? null,
  origin: r.meta?.origin ?? null,
  datasetId: r.defaultDatasetId,
  keyValueStoreId: r.defaultKeyValueStoreId,
  requestQueueId: r.defaultRequestQueueId,
  usageTotalUsd: r.usageTotalUsd ?? null,
});
const when = (problems, v, label) => {
  const s = text(v);
  if (!s) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) {
    problems.push(`${label} must be an ISO 8601 date and time, for example 2026-12-01T00:00:00Z.`);
    return undefined;
  }
  return s;
};

async function execute(context) {
  const { q, offset, pageSize } = pageOf(context);
  const problems = [];
  const actorText = text(q.actorId);
  const actor = actorText ? encodeURIComponent(actorText.replace('/', '~')) : '';
  const query = { offset, limit: Math.min(Math.max(pageSize, 1), 1000) };
  const statuses = text(q.status).toUpperCase().split(',').map((s) => s.trim()).filter(Boolean);
  const bad = statuses.filter((s) => !STATUSES.includes(s));
  if (bad.length) problems.push(`Status has an unknown value (${bad.join(', ')}). Use ${STATUSES.join(', ')}.`);
  else if (statuses.length) query.status = statuses.join(',');
  const after = when(problems, q.startedAfter, 'Started after');
  if (after) query.startedAfter = after;
  const before = when(problems, q.startedBefore, 'Started before');
  if (before) query.startedBefore = before;
  if (text(q.desc) !== '') query.desc = flag(q.desc);
  if (problems.length) return invalid(problems);

  const res = await intsvc.http({ method: 'GET', url: actor ? `/v2/actors/${actor}/runs` : '/v2/actor-runs', query });
  if (res.status >= 400) return failure(res, actorText ? `list the runs of the Actor '${actorText}'` : 'list the runs');
  const list = res.body?.data ?? { items: [] };
  res.body = (list.items ?? []).map(listView);
  pageHeaders(res, offset, query.limit, list);
  return res;
}
