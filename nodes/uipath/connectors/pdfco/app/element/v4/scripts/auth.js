const cfg = intsvc.connectionConfig;

function requestBase() {
  return { headers: { 'x-api-key': cfg.get('api.key') } };
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { error: 'missing_api_key', message: 'The API key is missing. Enter your PDF.co API key.' },
    };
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
    headers: { 'content-type': 'application/json' },
    body: {
      connectionIdentity: 'PDF.co key',
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  return check();
}

// The credit balance read is free. PDF.co can report a failure inside a 200.
async function check() {
  const res = await intsvc.http({
    method: 'GET',
    url: '/v1/account/credit/balance',
    ...requestBase(),
  });
  if (res.ok && res.body?.error === true) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: {
        error: 'invalid_api_key',
        message: String(res.body.message ?? 'PDF.co rejected the API key.'),
        providerMessage: JSON.stringify(res.body),
      },
    };
  }
  return res;
}
