async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["region"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/get-trending-feed', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    res.status = 400;
    return res;
  }

  res.body = res.body?.aweme_list ?? [];
  return res;
}
