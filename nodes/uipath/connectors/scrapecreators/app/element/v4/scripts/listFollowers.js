async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["handle", "user_id"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }
  const page = intsvc.decodePageToken(inputs.nextPage) ?? {};
  if (page.next) query.min_time = page.next;

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/user/followers', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }

  const items = res.body?.followers ?? [];
  const cursor = res.body?.min_time;
  const next = cursor === undefined || cursor === null || String(cursor) === String(page.next ?? '') ? '' : String(cursor);
  const hasMore = items.length > 0 && next !== '';
  res.body = items;
  intsvc.setPaginationHeaders(res, { current: page.next, next: hasMore ? next : '', pageSize: page.pageSize ?? inputs.pageSize, hasMore });
  return res;
}
