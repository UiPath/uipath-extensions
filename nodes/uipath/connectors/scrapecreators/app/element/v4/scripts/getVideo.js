async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["url", "region", "get_transcript", "download_media", "cache_max_age"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }

  const res = await intsvc.http({ method: 'GET', url: '/v2/tiktok/video', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }
  return res;
}
