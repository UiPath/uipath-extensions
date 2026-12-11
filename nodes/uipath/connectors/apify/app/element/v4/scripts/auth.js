const cfg = intsvc.connectionConfig;
const JSON_HEADERS = { 'content-type': 'application/json' };

function requestBase() {
  return { headers: { authorization: `Bearer ${cfg.get('api.key')}` } };
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return { ok: false, status: 400, headers: JSON_HEADERS, body: { error: 'missing_api_token', message: 'API token is missing. Create one in Apify Console under Settings, API and integrations.' } };
  }
  switch (context.stage) {
    case 'connect':
      return connect();
    case 'test':
      return test();
    default:
      return intsvc.auth.unsupported();
  }
}

async function connect() {
  const checked = await check();
  if (!checked.ok) return checked;
  const user = checked.body?.data ?? {};
  return {
    ok: true,
    status: 200,
    headers: JSON_HEADERS,
    body: { connectionIdentity: user.username || user.email || 'Apify token', config: {}, requestBase: requestBase() },
  };
}

async function test() {
  return check();
}

// /v2/users/me reads the token's own account and runs nothing.
async function check() {
  const res = await intsvc.http({ method: 'GET', url: '/v2/users/me', ...requestBase() });
  if (res.ok) return res;
  const said = res.body?.error?.message;
  const message = res.status === 401
    ? 'Apify rejected the API token. Create a new token in Apify Console under Settings, API and integrations.'
    : `Apify could not check the API token (HTTP ${res.status}).${said ? ` Apify said: ${said}` : ''}`;
  return { ok: false, status: res.status >= 400 ? res.status : 502, headers: JSON_HEADERS, body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) } };
}
