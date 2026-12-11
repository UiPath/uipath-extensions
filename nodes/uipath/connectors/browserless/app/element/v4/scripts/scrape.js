// Scrape: POST /scrape. Browserless answers with JSON: data[] holds one entry per selector, each with a results[] list.
async function execute(context) {
  const input = context.request?.body ?? {};
  const isEmpty = (v) => v === undefined || v === null || v === '';
  const yes = (v) => v === true || v === 'true';
  const invalid = (message) => ({
    status: 400,
    headers: { 'content-type': 'application/json' },
    body: { message },
  });

  if (isEmpty(input.url)) return invalid('Page URL is required.');
  const selectors = Array.isArray(input.selectors) ? input.selectors.filter((s) => !isEmpty(s)) : [];
  if (selectors.length === 0) return invalid('Selectors needs at least one CSS selector.');

  const body = { url: input.url, elements: selectors.map((selector) => ({ selector })) };
  if (!isEmpty(input.waitForSelector)) body.waitForSelector = { selector: input.waitForSelector };
  if (!isEmpty(input.waitForTimeout)) body.waitForTimeout = Number(input.waitForTimeout);
  if (!isEmpty(input.waitUntil)) body.gotoOptions = { waitUntil: input.waitUntil };
  if (yes(input.bestAttempt)) body.bestAttempt = true;

  const query = {};
  if (yes(input.stealth)) query.stealth = 'true';

  const res = await intsvc.http({ method: 'POST', url: '/scrape', query, body });
  return res;
}
