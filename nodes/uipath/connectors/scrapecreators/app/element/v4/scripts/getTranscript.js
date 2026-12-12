async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["url", "language", "use_ai_as_fallback", "allow_long_transcription"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/video/transcript', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }
  return res;
}
