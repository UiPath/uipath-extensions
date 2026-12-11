async function execute(context) {
  const { pageSize: asked, nextPage, ...filters } = context.request?.query ?? {};
  const page = intsvc.decodePageToken(nextPage) ?? {};
  // The vendor allows 1000 items a page at most.
  const pageSize = Math.min(Number(page.pageSize ?? asked) || 100, 1000);

  const res = await intsvc.http({
    method: 'GET',
    url: '/v1/history',
    query: { ...filters, page_size: pageSize, start_after_history_item_id: page.next },
  });
  if (res.status >= 400) return res;

  const next = res.body?.has_more ? res.body.last_history_item_id || '' : '';
  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': res.headers?.['content-type'] ?? 'application/json' },
    body: res.body?.history ?? [],
  };
  intsvc.setPaginationHeaders(result, { current: page.next, next, pageSize, hasMore: next !== '' });
  return result;
}
