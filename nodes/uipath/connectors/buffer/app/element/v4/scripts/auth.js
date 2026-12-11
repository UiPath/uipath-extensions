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
      return test();
    default:
      return intsvc.auth.unsupported();
  }
}

async function connect() {
  const checked = await check();
  if (!checked.ok) return checked;
  return {
    status: 200,
    headers: json,
    body: {
      connectionIdentity: `Buffer account ${checked.body.data.account.id}`,
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  return check();
}

// Buffer answers a bad key with HTTP 401 and an errors array. The account read costs one request and changes nothing.
async function check() {
  const res = await intsvc.http({
    method: 'POST',
    url: '/',
    headers: requestBase().headers,
    body: { query: 'query Account { account { id } }' },
  });
  const failed = !res.ok || res.body?.errors?.length || !res.body?.data?.account?.id;
  if (!failed) return res;
  const message = res.body?.errors?.[0]?.message;
  const code = res.body?.errors?.[0]?.extensions?.code;
  if (res.status === 429 || code === 'RATE_LIMIT_EXCEEDED') {
    const retry = res.headers?.['retry-after'];
    return {
      ok: false,
      status: 429,
      headers: { ...json, ...(retry ? { 'retry-after': String(retry) } : {}) },
      body: {
        error: 'rate_limited',
        message: `Buffer is rate limiting this connection${message ? ` (${message})` : ''}. The API key was not checked. Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`,
      },
    };
  }
  if (res.status >= 500 || code === 'UNEXPECTED') {
    return {
      ok: false,
      status: 502,
      headers: json,
      body: {
        error: 'provider_unavailable',
        providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000),
        message: `Buffer had a problem on its side (HTTP ${res.status})${message ? ` (${message})` : ''}. The API key was not checked. Try again in a few minutes.`,
      },
    };
  }
  return {
    ok: false,
    status: res.status >= 400 ? res.status : 401,
    headers: json,
    body: {
      error: 'api_key_rejected',
      providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000),
      message: `Buffer rejected the API key${message ? ` (${message})` : ''}. Create a new key at https://publish.buffer.com/settings/api and update the connection.`,
    },
  };
}
