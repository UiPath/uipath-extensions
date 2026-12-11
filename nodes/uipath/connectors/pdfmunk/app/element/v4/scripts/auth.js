const cfg = intsvc.connectionConfig;
const JSON_HEADERS = { 'content-type': 'application/json' };

function requestBase() {
  return { headers: { 'CLIENT-API-KEY': cfg.get('api.key') } };
}

const invalid = (error, message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { error, message } });

async function execute(context) {
  if (!cfg.get('api.key')) return invalid('missing_api_key', 'API Key is missing. Edit the connection and enter it.');
  switch (context.stage) {
    case 'connect':
      return connect();
    case 'test':
      return test();
    default:
      return intsvc.auth.unsupported();
  }
}

// PdfMunk has no cheap read-only call to check the credential, so none is made here.
async function connect() {
  return {
    ok: true,
    status: 200,
    headers: JSON_HEADERS,
    body: { connectionIdentity: 'PdfMunk key', config: {}, requestBase: requestBase() },
  };
}

async function test() {
  return { ok: true, status: 200, headers: JSON_HEADERS, body: {} };
}
