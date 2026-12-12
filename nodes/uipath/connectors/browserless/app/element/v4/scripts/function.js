// Function: POST /function. Browserless sets the response type from what the code returns, so the script wraps JSON and text as { result }.
async function execute(context) {
  const input = context.request?.body ?? {};
  const isEmpty = (v) => v === undefined || v === null || v === '';
  const invalid = (status, message) => ({
    status,
    headers: { 'content-type': 'application/json' },
    body: { message },
  });

  if (isEmpty(input.code)) return invalid(400, 'Code is required. Write an ES module with export default async ({ page, context }) => { ... }.');

  const body = { code: input.code };
  if (!isEmpty(input.context)) body.context = input.context;

  const res = await intsvc.http({ method: 'POST', url: '/function', body });
  if (res.status >= 400) return res;

  const type = String(res.headers?.['content-type'] ?? '').toLowerCase();
  const isJson = type.includes('json');
  const isText = type.startsWith('text/');
  if (!isJson && !isText) {
    return invalid(415, `The code returned ${type || 'an unknown type'}. Return JSON or text from Code. Use the Screenshot or PDF activity for files.`);
  }
  const result = isText ? { text: res.body }
    : res.body !== null && typeof res.body === 'object' && !Array.isArray(res.body) ? res.body
    : { value: res.body };
  return { ok: true, status: res.status, headers: { 'content-type': 'application/json' }, body: { result } };
}
