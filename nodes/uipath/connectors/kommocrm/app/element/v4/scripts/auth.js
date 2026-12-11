const cfg = intsvc.connectionConfig;

// Kommo long-lived tokens are sent as a Bearer token.
function requestBase() {
  return { headers: { Authorization: `Bearer ${cfg.get('api.key')}` } };
}

const missing = (error, message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { error, message },
});

// The token is sent to the account URL, so only accept a Kommo account host.
const KOMMO_HOST = /^https:\/\/[a-z0-9][a-z0-9-]*\.kommo\.com\/?$/i;

async function execute(context) {
  const baseUrl = cfg.get('base.url');
  if (!baseUrl) {
    return missing('missing_base_url', 'Kommo Account URL is missing. Enter the address you see in the browser when signed in to Kommo, for example https://yourcompany.kommo.com.');
  }
  if (!KOMMO_HOST.test(String(baseUrl))) {
    return missing('invalid_base_url', 'Kommo Account URL must be your Kommo account address, starting with https and with nothing after .kommo.com, for example https://yourcompany.kommo.com.');
  }
  if (!cfg.get('api.key')) {
    return missing('missing_api_key', 'Long-lived Token is missing. Generate one in your Kommo private integration (Keys and scopes tab).');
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
  let account = checked.body;
  // Kommo answers application/hal+json, which can arrive as a string body.
  if (typeof account === 'string') {
    try { account = JSON.parse(account); } catch (e) { account = {}; }
  }
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      connectionIdentity: account?.subdomain ? `Kommo ${account.subdomain}` : 'Kommo token',
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  return check();
}

// Cheapest authenticated read: the current account.
const check = () => intsvc.http({
  method: 'GET',
  url: '/api/v4/account',
  ...requestBase(),
});
