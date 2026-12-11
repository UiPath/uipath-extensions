// Screenshot: POST /screenshot. Browserless answers with image bytes, so the result is returned unchanged as a file.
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
  if (yes(input.fullPage)) options.fullPage = true;
  if (!isEmpty(input.imageType)) options.type = input.imageType;
  if (!isEmpty(input.quality)) {
    if (input.imageType !== 'jpeg' && input.imageType !== 'webp') return invalid('Quality works only when Image type is jpeg or webp.');
    options.quality = Number(input.quality);
  }
  if (Object.keys(options).length) body.options = options;

  if (!isEmpty(input.selector)) body.selector = input.selector;
  if (yes(input.scrollPage)) body.scrollPage = true;

  const viewport = {};
  if (!isEmpty(input.viewportWidth)) viewport.width = Number(input.viewportWidth);
  if (!isEmpty(input.viewportHeight)) viewport.height = Number(input.viewportHeight);
  if (!isEmpty(input.deviceScaleFactor)) viewport.deviceScaleFactor = Number(input.deviceScaleFactor);
  if (Object.keys(viewport).length) {
    if (isEmpty(viewport.width) || isEmpty(viewport.height)) return invalid('Set both Viewport width and Viewport height to change the viewport or the device scale factor.');
    body.viewport = viewport;
  }

  if (!isEmpty(input.waitForSelector)) body.waitForSelector = { selector: input.waitForSelector };
  if (!isEmpty(input.waitForTimeout)) body.waitForTimeout = Number(input.waitForTimeout);
  if (!isEmpty(input.waitUntil)) body.gotoOptions = { waitUntil: input.waitUntil };
  if (yes(input.bestAttempt)) body.bestAttempt = true;
  if (yes(input.blockConsentModals)) body.blockConsentModals = true;

  const query = {};
  if (yes(input.stealth)) query.stealth = 'true';

  return await intsvc.http({ method: 'POST', url: '/screenshot', query, body });
}
