const bad = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

// "reports/2026/a b.pdf" -> "reports/2026/a%20b.pdf", or null when a segment is "." or "..".
const objectPath = (path) => {
  const parts = String(path).split('/').filter((s) => s !== '');
  if (parts.some((s) => s === '.' || s === '..')) return null;
  return parts.map(encodeURIComponent).join('/');
};

async function execute(context) {
  const { bucket, path } = context.request?.query ?? {};
  if (!bucket) return bad('bucket is missing. Pass the name of the bucket that holds the file.');
  const target = objectPath(path ?? '');
  if (bucket === '.' || bucket === '..') return bad('bucket is not valid. Pass the name of a bucket.');
  if (target === null) return bad('path is not valid. A path cannot contain a "." or ".." segment.');
  if (!target) return bad('path is missing. Pass the path of the file in the bucket, for example reports/2026/summary.pdf.');

  return await intsvc.http({
    method: 'GET',
    url: `/storage/v1/object/${encodeURIComponent(bucket)}/${target}`,
  });
}
