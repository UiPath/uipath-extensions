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
  const file = context.attachments?.file;
  if (!file) return bad('No file was sent. Send the file in the "file" input.');
  const { bucket, path, upsert } = context.request?.query ?? {};
  if (!bucket) return bad('bucket is missing. Pass the name of the bucket to upload to.');
  const target = objectPath(path || file.filename || '');
  if (bucket === '.' || bucket === '..') return bad('bucket is not valid. Pass the name of a bucket.');
  if (target === null) return bad('path is not valid. A path cannot contain a "." or ".." segment.');
  if (!target) return bad('path is missing. Pass the path of the file in the bucket, for example reports/2026/summary.pdf.');

  return await intsvc.http({
    method: 'POST',
    url: `/storage/v1/object/${encodeURIComponent(bucket)}/${target}`,
    ...(String(upsert) === 'true' ? { headers: { 'x-upsert': 'true' } } : {}),
    body: file,
  });
}
