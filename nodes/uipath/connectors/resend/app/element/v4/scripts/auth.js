const cfg = intsvc.connectionConfig;

// Resend takes the API key as a Bearer token, and refuses any call without a User-Agent (403, code 1010).
function requestBase() {
  return {
    headers: {
      Authorization: `Bearer ${cfg.get('api.key')}`,
      'User-Agent': 'UiPath-IntegrationService-Resend/1.0',
    },
  };
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { error: 'missing_api_key', message: 'API Key is missing. Create one in the Resend dashboard under API Keys (it starts with re_).' },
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

// A Sending access key gets 401 restricted_api_key on every read, yet is a valid key that can send.
const isRestricted = (r) => {
  let b = r.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return r.status === 401 && b?.name === 'restricted_api_key';
};

async function connect() {
  const checked = await check();
  const restricted = isRestricted(checked);
  if (!checked.ok && !restricted) return checked;
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      connectionIdentity: restricted ? 'Resend API key (sending access)' : 'Resend API key (full access)',
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  const checked = await check();
  if (isRestricted(checked)) return { status: 200, headers: { 'content-type': 'application/json' }, body: {} };
  return checked;
}

// Cheapest authenticated read: one domain.
const check = () => intsvc.http({
  method: 'GET',
  url: '/domains',
  query: { limit: 1 },
  ...requestBase(),
});
