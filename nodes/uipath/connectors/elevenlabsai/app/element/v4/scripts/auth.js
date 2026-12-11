const cfg = intsvc.connectionConfig;

function requestBase() {
  return { headers: { 'xi-api-key': cfg.get('api.key') } };
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { error: 'missing_api_key', message: 'The API key is missing. Enter your ElevenLabs API key.' },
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
      connectionIdentity: 'ElevenLabs key',
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  return check();
}

const check = () => intsvc.http({
  method: 'GET',
  url: '/v1/user/subscription',
  ...requestBase(),
});
