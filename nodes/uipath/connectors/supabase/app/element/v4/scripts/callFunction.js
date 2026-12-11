const bad = (message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { message },
});

// Accepts the value itself or its JSON text.
const asJson = (value) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch (e) { return undefined; }
};

async function execute(context) {
  const { function: name, schema } = context.request?.query ?? {};
  if (!name) return bad('function is missing. Pass the name of the database function to call.');
  const given = context.request?.body?.arguments;
  const args = given === undefined || given === null || given === '' ? {} : asJson(given);
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return bad('arguments is not valid. Pass an object of argument names and values, for example {"user_id":42}.');
  }

  return await intsvc.http({
    method: 'POST',
    url: `/rest/v1/rpc/${encodeURIComponent(name)}`,
    ...(schema ? { headers: { 'Content-Profile': schema } } : {}),
    body: args,
  });
}
