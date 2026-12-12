async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["query", "date_posted", "sort_by", "region"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }
  const page = intsvc.decodePageToken(inputs.nextPage) ?? {};
  if (page.next) query.cursor = page.next;

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/search/keyword', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }

  const items = res.body?.search_item_list ?? [];
  const cursor = res.body?.cursor;
  const next = cursor === undefined || cursor === null || String(cursor) === String(page.next ?? '') ? '' : String(cursor);
  const hasMore = items.length > 0 && next !== '';
  res.body = items;
  intsvc.setPaginationHeaders(res, { current: page.next, next: hasMore ? next : '', pageSize: page.pageSize ?? inputs.pageSize, hasMore });
  return res;
}
