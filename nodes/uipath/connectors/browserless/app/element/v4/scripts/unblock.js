// Unblock: POST /unblock. Loads a page past bot checks and returns JSON with the HTML, cookies and a base64 screenshot.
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
  const wantContent = yes(input.includeContent);
  const wantCookies = yes(input.includeCookies);
  const wantScreenshot = yes(input.includeScreenshot);
  if (!wantContent && !wantCookies && !wantScreenshot) return invalid('Turn on at least one of Include content, Include cookies or Include screenshot.');

  const body = { url: input.url, content: wantContent, cookies: wantCookies, screenshot: wantScreenshot, browserWSEndpoint: false };
  if (!isEmpty(input.waitForSelector)) body.waitForSelector = { selector: input.waitForSelector };
  if (!isEmpty(input.waitForTimeout)) body.waitForTimeout = Number(input.waitForTimeout);
  if (!isEmpty(input.waitUntil)) body.gotoOptions = { waitUntil: input.waitUntil };
  if (yes(input.bestAttempt)) body.bestAttempt = true;

  const query = {};
  if (!isEmpty(input.proxy)) query.proxy = input.proxy;
  if (!isEmpty(input.proxyCountry)) query.proxyCountry = input.proxyCountry;

  const res = await intsvc.http({ method: 'POST', url: '/unblock', query, body });
  if (res.status >= 400) return res;
  if (res.body && typeof res.body === 'object') delete res.body.browserWSEndpoint;
  return res;
}
