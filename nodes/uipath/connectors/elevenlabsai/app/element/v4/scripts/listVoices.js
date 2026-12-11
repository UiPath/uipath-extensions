async function execute(context) {
  const { pageSize: asked, nextPage, ...filters } = context.request?.query ?? {};
  const page = intsvc.decodePageToken(nextPage) ?? {};
  // The vendor allows 100 voices a page at most.
  const pageSize = Math.min(Number(page.pageSize ?? asked) || 100, 100);

  const res = await intsvc.http({
    method: 'GET',
    url: '/v2/voices',
    query: { ...filters, page_size: pageSize, next_page_token: page.next, include_total_count: false },
  });
  if (res.status >= 400) return res;

  const next = res.body?.has_more ? res.body.next_page_token || '' : '';
  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': res.headers?.['content-type'] ?? 'application/json' },
    body: res.body?.voices ?? [],
  };
  intsvc.setPaginationHeaders(result, { current: page.next, next, pageSize, hasMore: next !== '' });
  return result;
}
