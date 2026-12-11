const cfg = intsvc.connectionConfig;
const JSON_HEADERS = { 'content-type': 'application/json' };

// Groq takes the API key as a Bearer token: Authorization: Bearer <key>.
function requestBase() {
  return { headers: { 'Authorization': `Bearer ${cfg.get('api.key')}` } };
}

const invalid = (error, message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { error, message } });

async function execute(context) {
  if (!cfg.get('api.key')) return invalid('missing_api_key', 'API Key is missing. Edit the connection and enter a Groq API key from console.groq.com/keys.');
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
    headers: JSON_HEADERS,
    body: { connectionIdentity: 'Groq key', config: {}, requestBase: requestBase() },
  };
}

async function test() {
  return check();
}

// Read-only call that proves the key works.
async function check() {
  return intsvc.http({ method: 'GET', url: '/models', ...requestBase() });
}
