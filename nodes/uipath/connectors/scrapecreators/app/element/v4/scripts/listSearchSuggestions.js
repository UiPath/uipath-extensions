async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["query", "region"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/search/suggestions', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }

  res.body = res.body?.suggestions ?? [];
  return res;
}
