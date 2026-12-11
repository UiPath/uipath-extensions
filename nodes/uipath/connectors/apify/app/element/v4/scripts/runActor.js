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
const readInput = (problems, v) => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'string') {
    let parsed;
    try {
      parsed = JSON.parse(v);
    } catch (e) {
      parsed = undefined;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    problems.push('Input is not valid JSON. Pass a JSON object such as {"startUrls":[{"url":"https://example.com"}]}.');
    return undefined;
  }
  if (typeof v !== 'object' || Array.isArray(v)) {
    problems.push('Input must be a JSON object. Apify Actors and tasks take their input as one object.');
    return undefined;
  }
  return v;
};
const runQuery = (problems, q, defaults = {}) => {
  const out = {};
  const build = text(q.build);
  if (build) out.build = build;
  const timeout = whole(problems, q.timeout ?? defaults.timeout, 'Run timeout', 0, defaults.maxTimeout);
  if (timeout !== undefined) out.timeout = timeout;
  const memory = whole(problems, q.memory, 'Memory', 128, 32768);
  if (memory !== undefined) {
    if ((memory & (memory - 1)) !== 0) problems.push('Memory must be a power of 2 in megabytes, for example 512, 1024 or 4096.');
    else out.memory = memory;
  }
  const maxItems = whole(problems, q.maxItems, 'Max items', 1);
  if (maxItems !== undefined) out.maxItems = maxItems;
  if (text(q.maxTotalChargeUsd) !== '') {
    const n = Number(text(q.maxTotalChargeUsd));
    if (!Number.isFinite(n) || n <= 0) problems.push('Max total charge must be a number above 0, in US dollars.');
    else out.maxTotalChargeUsd = n;
  }
  if (text(q.restartOnError) !== '') out.restartOnError = flag(q.restartOnError);
  return out;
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

async function execute(context) {
  const q = context.request?.query ?? {};
  const problems = [];
  const actor = ref(problems, q.actorId, 'Actor', 'Enter an Actor ID or a username~actor-name, for example apify~web-scraper.');
  const query = runQuery(problems, q);
  const wait = whole(problems, q.waitForFinish, 'Wait for finish', 0, 60);
  if (wait !== undefined) query.waitForFinish = wait;
  const input = readInput(problems, context.request?.body?.input);
  if (problems.length) return invalid(problems);

  const res = await intsvc.http({ method: 'POST', url: `/v2/actors/${actor}/runs`, query, body: input });
  if (res.status >= 400) return failure(res, `start the Actor '${text(q.actorId)}'`);
  res.body = runView(res.body?.data ?? {});
  return res;
}
