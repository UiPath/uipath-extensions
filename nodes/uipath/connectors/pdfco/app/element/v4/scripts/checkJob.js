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
  const { jobId } = context.request?.body ?? {};
  if (!jobId) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { message: 'jobId is missing. Pass the jobId an asynchronous PDF.co activity returned.' },
    };
  }
  const res = await intsvc.http({ method: 'POST', url: '/v1/job/check', body: { jobid: jobId } });
  if (res.status >= 400 || res.body?.error === true) return failure(res, 'check the job');
  return res;
}
