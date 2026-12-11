const cfg = intsvc.connectionConfig;
const JSON_HEADERS = { 'content-type': 'application/json' };

function requestBase() {
  return { headers: { 'Authorization': `Bearer ${cfg.get('api.key')}` } };
}

const invalid = (error, message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { error, message } });

async function execute(context) {
  if (!cfg.get('api.key')) return invalid('missing_api_key', 'Personal Access Token is missing. Edit the connection and enter it.');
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
    body: { connectionIdentity: 'Airtable key', config: {}, requestBase: requestBase() },
  };
}

async function test() {
  return check();
}

// The same read-only call the connector used to validate a new connection.
async function check() {
  return intsvc.http({ method: 'GET', url: '/meta/bases', ...requestBase() });
}
