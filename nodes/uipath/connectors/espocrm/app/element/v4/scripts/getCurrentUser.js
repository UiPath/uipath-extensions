// Get Current User: GET /App/user. Returns only the `user` record, without credentials.
// The vendor body also carries `token`, `acl` and `preferences`; none of them is returned,
// and the raw body is never copied into an answer.

const SECRET_KEYS = ['apiKey', 'secretKey', 'token', 'authTokenId', 'password'];

const statusRows = {   // status -> [problem, fix]
  401: ['EspoCRM did not accept the API key of this connection', 'Check that the API user is active and its API key is current, then update the connection'],
  403: ['The EspoCRM API user is not allowed to read its own user record', 'Check the API user and its role in EspoCRM (Administration > API Users)'],
  429: ['EspoCRM is rate limiting this connection', 'Wait {retry} and try again'],
};
const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const reason = res.headers?.['x-status-reason'];
  const fill = (s) => s.replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const row = res.ok ? null
    : statusRows[res.status] ?? (res.status >= 500
      ? ['EspoCRM had a server error', 'Try again later. If it keeps failing, check the EspoCRM log (data/logs)'] : null);
  const detail = typeof reason === 'string' && reason ? ` Details: ${reason}` : '';
  const message = (row ? `${fill(row[0])} (HTTP ${res.status}). ${fill(row[1])}.`
    : `EspoCRM did not answer as expected when asked to ${doing} (HTTP ${res.status}).`) + detail;
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    // No providerMessage: a 2xx body from /App/user can hold an access token.
    body: { message },
  };
};

async function execute(context) {
  const res = await intsvc.http({ method: 'GET', url: '/api/v1/App/user' });
  if (!res.ok) return failure(res, 'read the current user');

  const user = res.body?.user;
  if (user === null || typeof user !== 'object' || Array.isArray(user)) return failure(res, 'read the current user');

  const record = {};
  Object.keys(user).forEach((k) => { if (!SECRET_KEYS.includes(k)) record[k] = user[k]; });

  return {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: record,
  };
}
