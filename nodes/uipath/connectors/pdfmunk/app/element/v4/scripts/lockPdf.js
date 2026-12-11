// Lock PDF: POST /v1/lockPdf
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
        message: text || `PdfMunk did not answer as expected when asked to lock the PDF (HTTP ${res.status}).`,
        providerMessage: JSON.stringify(res.body ?? null),
      },
    };
  };

  if (isEmpty(input.url)) return invalid('PDF URL is missing. Provide a value for PDF URL.');
  if (isEmpty(input.password)) return invalid('Password is missing. Provide a value for Password.');

  const names = {"url":"url","password":"password","input_password":"input_password","output_name":"output_name"};
  const body = {};
  for (const key of Object.keys(names)) {
    if (!isEmpty(input[key])) body[names[key]] = input[key];
  }
  body.output = 'url'; // hosted URL: the activity returns JSON, not file bytes

  const res = await intsvc.http({ method: 'POST', url: '/v1/lockPdf', body });
  if (res.status >= 400 || res.body?.error || res.body?.success === false) return failure(res);
  return res;
}
