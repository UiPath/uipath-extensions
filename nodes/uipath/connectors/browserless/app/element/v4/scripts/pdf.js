// PDF: POST /pdf. Browserless answers with PDF bytes, so the result is returned unchanged as a file.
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

  const options = {};
  if (!isEmpty(input.format)) options.format = input.format;
  if (yes(input.landscape)) options.landscape = true;
  if (yes(input.printBackground)) options.printBackground = true;
  if (yes(input.preferCSSPageSize)) options.preferCSSPageSize = true;
  if (!isEmpty(input.pageRanges)) options.pageRanges = input.pageRanges;
  if (!isEmpty(input.scale)) options.scale = Number(input.scale);
  if (yes(input.displayHeaderFooter)) options.displayHeaderFooter = true;
  if (!isEmpty(input.headerTemplate)) options.headerTemplate = input.headerTemplate;
  if (!isEmpty(input.footerTemplate)) options.footerTemplate = input.footerTemplate;

  const margin = {};
  if (!isEmpty(input.marginTop)) margin.top = input.marginTop;
  if (!isEmpty(input.marginRight)) margin.right = input.marginRight;
  if (!isEmpty(input.marginBottom)) margin.bottom = input.marginBottom;
  if (!isEmpty(input.marginLeft)) margin.left = input.marginLeft;
  if (Object.keys(margin).length) options.margin = margin;
  if (Object.keys(options).length) body.options = options;

  if (!isEmpty(input.waitForSelector)) body.waitForSelector = { selector: input.waitForSelector };
  if (!isEmpty(input.waitForTimeout)) body.waitForTimeout = Number(input.waitForTimeout);
  if (!isEmpty(input.waitUntil)) body.gotoOptions = { waitUntil: input.waitUntil };
  if (yes(input.bestAttempt)) body.bestAttempt = true;
  if (yes(input.blockConsentModals)) body.blockConsentModals = true;

  const query = {};
  if (yes(input.stealth)) query.stealth = 'true';

  return await intsvc.http({ method: 'POST', url: '/pdf', query, body });
}
