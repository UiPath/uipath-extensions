async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["url", "product_id", "region"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }
  const page = intsvc.decodePageToken(inputs.nextPage) ?? {};
  const current = Number(page.next ?? 1);
  query.page = String(current);

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/shop/product/reviews', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }

  const items = res.body?.product_reviews ?? [];
  const hasMore = Boolean(res.body?.has_more) && items.length > 0;
  const next = hasMore ? String(current + 1) : '';
  res.body = items;
  intsvc.setPaginationHeaders(res, { current: String(current), next, pageSize: page.pageSize ?? inputs.pageSize, hasMore });
  return res;
}
