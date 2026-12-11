// Add Watermark: POST /v1/watermark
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
        message: text || `PdfMunk did not answer as expected when asked to add the watermark (HTTP ${res.status}).`,
        providerMessage: JSON.stringify(res.body ?? null),
      },
    };
  };

  if (isEmpty(input.file_url)) return invalid('File URL is missing. Provide a value for File URL.');
  if (isEmpty(input.text)) return invalid('Watermark text is missing. Provide a value for Watermark text.');

  const names = {"file_url":"file_url","text":"text","opacity":"opacity","angle":"angle","font_size":"font_size"};
  const body = {};
  for (const key of Object.keys(names)) {
    if (!isEmpty(input[key])) body[names[key]] = input[key];
  }
  body.output_format = 'url'; // hosted URL: the activity returns JSON, not file bytes

  const res = await intsvc.http({ method: 'POST', url: '/v1/watermark', body });
  if (res.status >= 400 || res.body?.error || res.body?.success === false) return failure(res);
  return res;
}
