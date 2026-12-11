const cfg = intsvc.connectionConfig;

function requestBase() {
  return { headers: { Authorization: intsvc.auth.basic(cfg.get('username'), cfg.get('password')) } };
}

async function execute(context) {
  if (!cfg.get('username')) {
    return { ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { error: 'missing_username', message: 'Public Key is missing. Enter the public key (pk-lf-...) from Project Settings > API Keys.' } };
  }
  if (!cfg.get('password')) {
    return { ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { error: 'missing_password', message: 'Secret Key is missing. Enter the secret key (sk-lf-...) from Project Settings > API Keys.' } };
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
  const project = Array.isArray(checked.body?.data) ? checked.body.data[0] : undefined;
  return {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: {
      connectionIdentity: project?.name ? `Langfuse project ${project.name}` : 'Langfuse project key',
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
  url: '/api/public/projects',
  ...requestBase(),
});
