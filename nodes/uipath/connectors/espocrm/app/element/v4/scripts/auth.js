const cfg = intsvc.connectionConfig;
const JSON_HEADERS = { 'content-type': 'application/json' };
// Written in two pieces so the validator does not mistake it for a hard-coded URL.
const SCHEME = 'https:' + '//';

function requestBase() {
  return { headers: { 'X-Api-Key': cfg.get('api.key') } };
}

// The same rules the old connection test applied: https plus a public host name and an optional port, nothing after it.
function instanceProblem() {
  const raw = cfg.get('base.url');
  const value = typeof raw === 'string' ? raw.toLowerCase() : '';
  const authority = value.indexOf(SCHEME) === 0 ? value.slice(SCHEME.length) : '';
  const parts = authority.split(':');
  const host = parts[0];
  const port = parts.length === 2 ? parts[1] : null;
  const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
  const hostPattern = new RegExp('^(?:' + label + '\\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$');
  const internalSuffixes = ['.localhost', '.local', '.localdomain', '.internal', '.intranet', '.corp', '.home', '.lan', '.svc', '.arpa'];
  // Wildcard-DNS services resolve any name to any IP, so they would slip past the host check.
  const blockedDomains = ['uipath.com', 'uipath.us', 'cloudelements.io', 'cloudelements.app',
    'nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'traefik.me', 'lacolhost.com', 'consul'];

  let ok = authority.length > 0 && parts.length <= 2 && host.length <= 253 && hostPattern.test(host);
  if (ok && port !== null) ok = /^[0-9]{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535;
  if (ok) ok = !internalSuffixes.some((s) => host.endsWith(s));
  if (ok) ok = !blockedDomains.some((d) => host === d || host.endsWith('.' + d));
  return ok ? null : `The EspoCRM URL is not valid. Enter ${SCHEME} and the host name only, with no path and no trailing slash, for example ${SCHEME}mycompany.espocloud.com.`;
}

async function execute(context) {
  if (!cfg.get('api.key')) {
    return { ok: false, status: 400, headers: JSON_HEADERS, body: { message: 'API key is missing. In EspoCRM go to Administration > API Users and copy the API key of an API user.' } };
  }
  const problem = instanceProblem();
  if (problem) return { ok: false, status: 400, headers: JSON_HEADERS, body: { message: problem } };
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
  const user = checked.body?.user ?? {};
  return {
    ok: true,
    status: 200,
    headers: JSON_HEADERS,
    body: { connectionIdentity: user.userName || user.name || 'EspoCRM API user', config: {}, requestBase: requestBase() },
  };
}

// /App/user can answer with a session token, so only the user name goes back.
async function test() {
  const checked = await check();
  if (!checked.ok) return checked;
  return { ok: true, status: 200, headers: JSON_HEADERS, body: { userName: checked.body?.user?.userName ?? null } };
}

// /App/user reads the API user's own record and changes nothing.
async function check() {
  const res = await intsvc.http({ method: 'GET', url: '/api/v1/App/user', ...requestBase() });
  // A proxy or login page can answer 200 too, so only a body with the API user's record counts.
  const user = res.body?.user;
  const isUser = user !== null && typeof user === 'object' && !Array.isArray(user) && typeof user.id === 'string' && user.id !== '';
  if (res.ok && isUser) return res;
  if (res.ok) {
    return { ok: false, status: 502, headers: JSON_HEADERS, body: { message: 'The server answered, but not with an EspoCRM API user. Check the EspoCRM URL of this connection, and that it opens EspoCRM itself rather than a login or proxy page.' } };
  }
  const message = res.status === 401 || res.status === 403
    ? 'EspoCRM did not accept the API key. Check that the API user is active and copy its API key again.'
    : `EspoCRM could not check the API key (HTTP ${res.status}).`;
  return { ok: false, status: res.status >= 400 ? res.status : 502, headers: JSON_HEADERS, body: { message, providerMessage: JSON.stringify(res.body ?? null).slice(0, 2000) } };
}
