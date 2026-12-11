async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["handle"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/user/audience', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    res.status = 400;
    return res;
  }

  res.body = res.body?.audienceLocations ?? [];
  return res;
}
