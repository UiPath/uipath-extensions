// Generate PDF: POST /v1/generatePdf
async function execute(context) {
  const input = context.request?.body ?? {};
  const isEmpty = (v) => v === undefined || v === null || v === '';
  const invalid = (message) => ({
    ok: false,
    status: 400,
    headers: { 'content-type': 'application/json' },
    body: { message },
  });
  // PdfMunk reports a failure as { error: "<text>" }, sometimes on HTTP 200 (an invalid API key).
  const failure = (res) => {
    const text = typeof res.body?.error === 'string' ? res.body.error
      : typeof res.body?.message === 'string' ? res.body.message : '';
    const retry = res.headers?.['retry-after'];
    return {
      ok: false,
      status: res.ok ? 400 : res.status || 502,
      headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
      body: {
        message: text || `PdfMunk did not answer as expected when asked to generate the PDF (HTTP ${res.status}).`,
        providerMessage: JSON.stringify(res.body ?? null),
      },
    };
  };

  if (isEmpty(input.url) && isEmpty(input.html_content)) return invalid('Neither Page URL nor HTML content is set. Provide one of them.');
  if (!isEmpty(input.url) && !isEmpty(input.html_content)) return invalid('Both Page URL and HTML content are set. Provide only one of them.');

  const names = {"url":"url","html_content":"html_content","css_content":"css_content","paper_size":"paper_size","landscape":"landscape","printBackground":"printBackground","preferCSSPageSize":"preferCSSPageSize","viewPortWidth":"viewPortWidth","viewPortHeight":"viewPortHeight","wait_till":"wait_till","dynamic_params":"dynamic_params"};
  const body = {};
  for (const key of Object.keys(names)) {
    if (!isEmpty(input[key])) body[names[key]] = input[key];
  }
  body.output_format = 'url'; // hosted URL: the activity returns JSON, not file bytes

  const res = await intsvc.http({ method: 'POST', url: '/v1/generatePdf', body });
  if (res.status >= 400 || res.body?.error || res.body?.success === false) return failure(res);
  return res;
}
