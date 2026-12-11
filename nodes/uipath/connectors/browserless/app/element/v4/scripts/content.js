// Content: POST /content. Browserless answers with the rendered HTML as plain text, so the script wraps it in JSON.
async function execute(context) {
  const input = context.request?.body ?? {};
  const isEmpty = (v) => v === undefined || v === null || v === '';
  const yes = (v) => v === true || v === 'true';
  const invalid = (message) => ({
    status: 400,
    headers: { 'content-type': 'application/json' },
    body: { message },
  });

  if (isEmpty(input.url) === isEmpty(input.html)) return invalid('Set exactly one of Page URL or HTML.');

  const body = {};
  if (!isEmpty(input.url)) body.url = input.url;
  if (!isEmpty(input.html)) body.html = input.html;
  if (!isEmpty(input.waitForSelector)) body.waitForSelector = { selector: input.waitForSelector };
  if (!isEmpty(input.waitForTimeout)) body.waitForTimeout = Number(input.waitForTimeout);
  if (!isEmpty(input.waitUntil)) body.gotoOptions = { waitUntil: input.waitUntil };
  if (yes(input.bestAttempt)) body.bestAttempt = true;

  const query = {};
  if (yes(input.stealth)) query.stealth = 'true';

  const res = await intsvc.http({ method: 'POST', url: '/content', query, body });
  if (res.status >= 400) return res;

  const html = typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? '');
  const code = res.headers?.['x-response-code'];
  const result = { content: html };
  if (!isEmpty(code)) result.responseCode = Number(code);
  return { status: res.status, headers: { 'content-type': 'application/json' }, body: result };
}
