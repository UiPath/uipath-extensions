const cfg = intsvc.connectionConfig;

function requestBase() {
  return { query: { api_key: cfg.get('api.key') } };
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return { ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { error: 'missing_api_key', message: 'API key is missing. Copy it from serpapi.com/manage-api-key.' } };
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
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      connectionIdentity: checked.body?.account_email || 'SerpApi key',
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  return check();
}

// /account.json is free: it does not use a search credit.
async function check() {
  const res = await intsvc.http({ method: 'GET', url: '/account.json', ...requestBase() });
  if (!res.ok) return res;
  // SerpApi can report a rejected key inside a 200 body.
  if (res.body?.error) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: {
        message: `SerpApi rejected the API key (${res.body.error}). Check the key at serpapi.com/manage-api-key.`,
        providerMessage: JSON.stringify(res.body),
      },
    };
  }
  return res;
}
