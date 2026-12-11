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

const WEBSITE_CONTENT_CRAWLER = 'aYG0l9s7dbB7j3gbS';
const CRAWLERS = ['cheerio', 'jsdom', 'playwright:adaptive', 'playwright:firefox'];

async function execute(context) {
  const b = context.request?.body ?? {};
  const problems = [];
  const url = text(b.url);
  const valid = /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(url);
  if (!valid) problems.push('URL must start with http:// or https:// and be a full web address, for example https://docs.apify.com.');
  const crawlerType = text(b.crawlerType) || 'cheerio';
  if (!CRAWLERS.includes(crawlerType)) problems.push(`Crawler type must be one of ${CRAWLERS.join(', ')}.`);
  if (problems.length) return invalid(problems);

  const input = {
    startUrls: [{ url }],
    crawlerType,
    maxCrawlDepth: 0,
    maxCrawlPages: 1,
    maxResults: 1,
    proxyConfiguration: { useApifyProxy: true },
    removeCookieWarnings: true,
    saveMarkdown: true,
    saveHtml: flag(b.saveHtml),
  };
  const res = await intsvc.http({
    method: 'POST',
    url: `/v2/actors/${WEBSITE_CONTENT_CRAWLER}/run-sync-get-dataset-items`,
    query: { format: 'json', timeout: 100, maxItems: 1 },
    body: input,
  });
  if (res.status >= 400) return failure(res, `scrape '${url}'`);
  const item = Array.isArray(res.body) ? res.body[0] : undefined;
  if (!item) return answer({ message: `Apify scraped nothing from '${url}'. Check that the page is public and answers with HTML.` }, 502);
  res.body = {
    pageUrl: item.url ?? url,
    title: item.metadata?.title ?? null,
    description: item.metadata?.description ?? null,
    languageCode: item.metadata?.languageCode ?? null,
    statusCode: item.crawl?.httpStatusCode ?? null,
    text: item.text ?? null,
    markdown: item.markdown ?? null,
    html: item.html ?? null,
    metadata: item.metadata ?? null,
  };
  return res;
}
