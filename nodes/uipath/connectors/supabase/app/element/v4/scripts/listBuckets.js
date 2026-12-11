// Drops inputs that were left empty.
const clean = (obj) => Object.fromEntries(
  Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''),
);

async function execute(context) {
  const { search, pageSize: asked, nextPage } = context.request?.query ?? {};
  const page = intsvc.decodePageToken(nextPage) ?? {};
  const pageSize = Number(page.pageSize ?? asked ?? 100);
  const offset = Number(page.next ?? 0);

  const res = await intsvc.http({
    method: 'GET',
    url: '/storage/v1/bucket',
    query: clean({ search, limit: pageSize, offset }),
  });
  if (res.status >= 400) return res;

  const buckets = Array.isArray(res.body) ? res.body : [];
  const hasMore = buckets.length === pageSize;
  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: buckets,
  };
  intsvc.setPaginationHeaders(result, {
    current: page.next,
    next: hasMore ? String(offset + pageSize) : '',
    pageSize,
    hasMore,
  });
  return result;
}
