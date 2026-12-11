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
const lines = (v) => (Array.isArray(v) ? v : text(v).split(/[\n\r]+/)).map(text).filter(Boolean);
const isoDate = (problems, label, v) => {
  if (text(v) === '') return undefined;
  const m = text(v).match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (!m) {
    problems.push(`${label} must be an ISO 8601 date such as 2026-01-31 or 2026-01-31T00:00:00Z.`);
    return text(v);
  }
  if (!m[2]) return `${m[1]}T00:00:00.000Z`;
  let zone = (m[5] || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  let frac = m[4] ? `.${m[4]}` : '';
  if (!zone) {
    zone = 'Z';
    frac = `.${(m[4] || '000').slice(0, 3).padEnd(3, '0')}`;
  }
  return `${m[1]}T${m[2]}:${m[3] || '00'}${frac}${zone}`;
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

const TYPES = ['auto', 'lite'];
const DEFAULT_TEXT_CHARACTERS = 100000;
const CATEGORIES = ['company', 'people', 'publication', 'news', 'personal site', 'financial report'];

async function execute(context) {
  const b = context.request?.body ?? {};
  const problems = [];
  const query = text(b.query);
  if (!query) problems.push('Query is missing. Enter what to search for, in plain language.');
  const type = text(b.type) || 'auto';
  if (!TYPES.includes(type)) problems.push(`Type must be one of ${TYPES.join(', ')}.`);
  const category = text(b.category);
  if (category && !CATEGORIES.includes(category)) problems.push(`Category must be one of ${CATEGORIES.join(', ')}, or empty.`);
  const numResults = whole(problems, 'Number of results', b.numResults, 1, 100);
  const country = text(b.userLocation).toUpperCase();
  if (country && !/^[A-Z]{2}$/.test(country)) problems.push('Country must be a two-letter ISO 3166-1 code such as US or DE.');
  const startPublishedDate = isoDate(problems, 'Published after', b.startPublishedDate);
  const endPublishedDate = isoDate(problems, 'Published before', b.endPublishedDate);

  const wantText = flag(b.includePageText, false);
  const wantSummary = flag(b.includeSummary, false);
  const wantHighlights = flag(b.includeHighlights, !wantText && !wantSummary);
  const textMax = whole(problems, 'Page text limit', b.pageTextMaxCharacters, 1, 1000000);
  const highlightsMax = whole(problems, 'Highlights limit', b.highlightsMaxCharacters, 1, 1000000);
  const maxAgeHours = whole(problems, 'Maximum content age', b.maxAgeHours, -1, 720);
  if (type === 'lite' && (wantSummary || maxAgeHours !== undefined)) {
    problems.push('Type lite serves cached text and highlights only. Use type auto to get summaries or to set the maximum content age.');
  }
  if (problems.length) return invalid(problems);

  const contents = {};
  if (wantText) contents.text = { maxCharacters: textMax || DEFAULT_TEXT_CHARACTERS };
  if (wantHighlights) contents.highlights = highlightsMax ? { maxCharacters: highlightsMax } : true;
  if (wantSummary) contents.summary = text(b.summaryQuery) ? { query: text(b.summaryQuery) } : {};
  if (maxAgeHours !== undefined) contents.maxAgeHours = maxAgeHours;

  const body = { query, type, contents };
  if (text(b.objective)) body.objective = text(b.objective);
  if (category) body.category = category;
  if (numResults !== undefined) body.numResults = numResults;
  if (list(b.includeDomains).length) body.includeDomains = list(b.includeDomains);
  if (list(b.excludeDomains).length) body.excludeDomains = list(b.excludeDomains);
  if (startPublishedDate) body.startPublishedDate = startPublishedDate;
  if (endPublishedDate) body.endPublishedDate = endPublishedDate;
  if (country) body.userLocation = country;
  if (flag(b.moderation, false)) body.moderation = true;

  const res = await intsvc.http({ method: 'POST', url: '/search', body });
  if (res.status < 200 || res.status >= 300 || !isObject(res.body)) return failure(res, 'run the search');
  const out = res.body ?? {};
  return answer({
    requestId: out.requestId,
    results: Array.isArray(out.results) ? out.results : [],
    costTotal: out.costDollars?.total,
    searchTime: out.searchTime,
    notices: Array.isArray(out.notices) ? out.notices : [],
  });
}
