async function execute(context) {
  const inputs = context.request?.query ?? {};
  const query = {};
  for (const k of ["comment_id", "url"]) {
    if (inputs[k] !== undefined && inputs[k] !== null && inputs[k] !== '') query[k] = inputs[k];
  }
  const page = intsvc.decodePageToken(inputs.nextPage) ?? {};
  if (page.next) query.cursor = page.next;

  const res = await intsvc.http({ method: 'GET', url: '/v1/tiktok/video/comment/replies', query });
  if (res.status >= 400) return res;
  if (res.body?.success === false) {
    return { ...res, ok: false, status: 400 };
  }

  const items = res.body?.comments ?? [];
  const cursor = res.body?.cursor;
  const next = cursor === undefined || cursor === null || String(cursor) === String(page.next ?? '') ? '' : String(cursor);
  const hasMore = Boolean(res.body?.has_more) && next !== '';
  res.body = items;
  intsvc.setPaginationHeaders(res, { current: page.next, next: hasMore ? next : '', pageSize: page.pageSize ?? inputs.pageSize, hasMore });
  return res;
}
