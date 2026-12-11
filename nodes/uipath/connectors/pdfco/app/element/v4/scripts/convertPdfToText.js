// PDF.co reports a failure as { error: true, message }, sometimes inside a 200.
const failure = (res, doing) => {
  const b = res.body && typeof res.body === 'object' ? res.body : {};
  const code = b.errorCode ?? (typeof b.status === 'number' ? b.status : undefined);
  const retry = res.headers?.['retry-after'];
  const message = typeof b.message === 'string' && b.message
    ? `${b.message}${code ? ` (${code})` : ''}`
    : `PDF.co did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

async function execute(context) {
  const res = await intsvc.http({ method: 'POST', url: '/v1/pdf/convert/to/text-simple', body: { inline: true, ...(context.request?.body ?? {}) } });
  if (res.status >= 400 || res.body?.error === true) return failure(res, 'convert the PDF to text');
  return res;
}
