const cfg = intsvc.connectionConfig;

// Supabase takes the project API key in both headers.
function requestBase() {
  return { headers: { apikey: cfg.get('api.key'), Authorization: `Bearer ${cfg.get('api.key')}` } };
}

// The key is sent to the project URL, so only a Supabase project host is accepted.
const isProjectUrl = (url) => /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(String(url ?? '').trim());

const refuse = (error, message) => ({
  ok: false,
  status: 400,
  headers: { 'content-type': 'application/json' },
  body: { error, message },
});

async function execute(context) {
  if (!isProjectUrl(cfg.get('base.url'))) {
    return refuse('invalid_project_url', 'Project URL is not valid. Pass the https URL of a Supabase project, ending in supabase.co.');
  }
  if (!cfg.get('api.key')) {
    return refuse('missing_api_key', 'API Key is missing. Pass a key of the Supabase project.');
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
      connectionIdentity: 'Supabase key',
      config: {},
      requestBase: requestBase(),
    },
  };
}

async function test() {
  return check();
}

// The project's auth settings: a small read that any valid project key can make.
const check = () => intsvc.http({
  method: 'GET',
  url: '/auth/v1/settings',
  ...requestBase(),
});
