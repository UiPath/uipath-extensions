const cfg = intsvc.connectionConfig;
const json = { 'content-type': 'application/json' };

function requestBase() {
  return { headers: { authorization: `Bearer ${cfg.get('api.key')}` } };
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return { ok: false, status: 400, headers: json, body: { error: 'missing_api_key', message: 'API Key is missing. Edit the connection and enter it.' } };
  }
  switch (context.stage) {
    case 'connect':
      return connect();
    case 'test':
      return check();
    default:
      return intsvc.auth.unsupported();
  }
}

async function connect() {
  const checked = await check();
  if (!checked.ok) return checked;
  const user = checked.body.data.user;
  return {
    ok: true,
    status: 200,
    headers: json,
    body: {
      connectionIdentity: `Fireflies user ${user.email || user.user_id}`,
      config: {},
      requestBase: requestBase(),
    },
  };
}

// Fireflies answers a bad key with HTTP 500 and the code auth_failed (seen on a real call), so a 500 alone is not an outage.
// The user read costs one request and changes nothing.
async function check() {
  const res = await intsvc.http({
    method: 'POST',
    url: '/graphql',
    headers: requestBase().headers,
    body: { query: 'query Me { user { user_id email } }' },
  });
  const errors = Array.isArray(res.body?.errors) ? res.body.errors : [];
  const code = errors[0]?.code ?? errors[0]?.extensions?.code;
  if (res.status < 400 && !errors.length && res.body?.data?.user?.user_id) return res;
  if (res.status === 429 || code === 'too_many_requests') {
    const retry = res.headers?.['retry-after'];
    return {
      ok: false,
      status: 429,
      headers: { ...json, ...(retry ? { 'retry-after': String(retry) } : {}) },
      body: {
        error: 'rate_limited',
        message: `Fireflies is rate limiting this connection. The API key was not checked. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`,
      },
    };
  }
  if (code === 'auth_failed' || res.status === 401) {
    return {
      ok: false,
      status: 401,
      headers: json,
      body: {
        error: 'api_key_rejected',
        message: 'Fireflies rejected the API key. Copy a key from Integrations, Fireflies API in the Fireflies web app and update the connection.',
      },
    };
  }
  if (res.status >= 500 || !res.body || typeof res.body !== 'object') {
    return {
      ok: false,
      status: 502,
      headers: json,
      body: {
        error: 'provider_unavailable',
        providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000),
        message: `Fireflies had a problem on its side (HTTP ${res.status}). The API key was not checked. Try again in a few minutes.`,
      },
    };
  }
  return {
    ok: false,
    status: res.status >= 400 ? res.status : 400,
    headers: json,
    body: { error: 'key_check_failed', providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000), message: `Fireflies could not check the API key${code ? ` (${code})` : ''}. Try again, and if it keeps failing check the key in the connection.` },
  };
}
