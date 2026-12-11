// Merge PDFs: POST /v1/pdf/merge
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
        message: text || `PdfMunk did not answer as expected when asked to merge the PDFs (HTTP ${res.status}).`,
        providerMessage: JSON.stringify(res.body ?? null),
      },
    };
  };

  if (!Array.isArray(input.urls) || input.urls.length < 2 || input.urls.length > 15) return invalid('PDF URLs must be a list of 2 to 15 URLs. Provide between 2 and 15 PDF URLs.');

  const names = {"urls":"urls"};
  const body = {};
  for (const key of Object.keys(names)) {
    if (!isEmpty(input[key])) body[names[key]] = input[key];
  }
  body.output = 'url'; // hosted URL: the activity returns JSON, not file bytes

  const res = await intsvc.http({ method: 'POST', url: '/v1/pdf/merge', body });
  if (res.status >= 400 || res.body?.error || res.body?.success === false) return failure(res);
  return res;
}
