const JSON_HEADERS = { 'content-type': 'application/json' };
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const answer = (body, status = 200) => ({ ok: status < 400, status, headers: JSON_HEADERS, body });
const invalid = (problems) => answer({ message: problems.join(' ') }, 400);
const flag = (v, fallback) => (text(v) === '' ? fallback : v === true || /^(true|1|yes)$/i.test(text(v)));
const list = (v) => (Array.isArray(v) ? v : text(v).split(/[\n,]+/)).map(text).filter(Boolean);
const whole = (problems, label, v, min, max) => {
  if (text(v) === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) problems.push(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const said = text(res.body?.error);
  const quoted = said ? ` Exa said: ${said}` : '';
  let message;
  if (res.status === 401) message = `Exa rejected the API key of this connection (${text(res.body?.tag) || 'INVALID_API_KEY'}). Check the key at dashboard.exa.ai/api-keys and update the connection.`;
  else if (res.status === 402 && text(res.body?.tag) === 'X402_PAYMENT_REQUIRED') message = 'Exa received no API key from this connection (X402_PAYMENT_REQUIRED). Edit the connection and enter the API key from dashboard.exa.ai/api-keys.';
  else if (res.status === 402) message = `The Exa account has no credits left, or the key reached its budget (${text(res.body?.tag) || 'payment required'}). Add credits at dashboard.exa.ai, then try again.`;
  else if (res.status === 403) message = `Exa refused to ${doing}. The plan may not include this option, or the request was blocked by content policy.${quoted}`;
  else if (res.status === 429) message = `Exa is rate limiting this account. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  else if (res.status === 503) message = 'Exa is over capacity right now and did not process the request. Try again in a few seconds.';
  else if (res.status >= 500) message = `Exa could not ${doing} right now (HTTP ${res.status}). Try again in a few minutes.`;
  else if (said) message = `Exa could not ${doing}: ${said}${/[.!?]$/.test(said) ? '' : '.'}`;
  else message = `Exa did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  return {
    ok: false,
    status: res.status < 400 ? 502 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) },
  };
};


const DEFAULT_TEXT_CHARACTERS = 100000;

async function execute(context) {
  const b = context.request?.body ?? {};
  const problems = [];
  const urls = (Array.isArray(b.urls) ? b.urls : text(b.urls).split(/[\n\r]+|,\s*(?=https?:\/\/)/i)).map(text).filter(Boolean);
  if (!urls.length) problems.push('URLs is missing. Enter one or more page URLs, separated by commas or new lines.');
  if (urls.length > 100) problems.push('URLs allows at most 100 pages per call.');
  const bad = urls.filter((u) => !/^https?:\/\/\S+$/i.test(u));
  if (bad.length) problems.push(`Every URL must start with http:// or https://. Check: ${bad.slice(0, 3).join(', ')}.`);

  const wantSummary = flag(b.includeSummary, false);
  const wantHighlights = flag(b.includeHighlights, false);
  const wantText = flag(b.includePageText, !wantSummary && !wantHighlights);
  const textMax = whole(problems, 'Page text limit', b.pageTextMaxCharacters, 1, 5000000);
  const highlightsMax = whole(problems, 'Highlights limit', b.highlightsMaxCharacters, 1, 1000000);
  const maxAgeHours = whole(problems, 'Maximum content age', b.maxAgeHours, -1, 720);
  const subpages = whole(problems, 'Subpages', b.subpages, 0, 100);
  const targets = list(b.subpageTarget);

  if (problems.length) return invalid(problems);

  const body = { urls };
  if (wantText) body.text = { maxCharacters: textMax || DEFAULT_TEXT_CHARACTERS };
  if (wantHighlights) body.highlights = highlightsMax ? { maxCharacters: highlightsMax } : true;
  if (wantSummary) body.summary = text(b.summaryQuery) ? { query: text(b.summaryQuery) } : {};
  if (maxAgeHours !== undefined) body.maxAgeHours = maxAgeHours;
  if (subpages) body.subpages = subpages;
  if (targets.length) body.subpageTarget = targets;

  const res = await intsvc.http({ method: 'POST', url: '/contents', body });
  if (res.status < 200 || res.status >= 300 || !isObject(res.body)) return failure(res, 'get the page contents');
  const out = res.body;
  const statuses = Array.isArray(out.statuses) ? out.statuses : [];
  return answer({
    requestId: out.requestId,
    results: Array.isArray(out.results) ? out.results : [],
    statuses,
    failedCount: statuses.filter((s) => s?.status === 'error').length,
    costTotal: out.costDollars?.total,
  });
}
