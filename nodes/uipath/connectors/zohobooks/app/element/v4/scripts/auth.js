const cfg = intsvc.connectionConfig;

const DATA_CENTERS = {
  com: { label: 'United States (zoho.com)', accounts: 'https://accounts.zoho.com', apiDomain: 'https://www.zohoapis.com', api: '/books/v3' },
  eu: { label: 'Europe (zoho.eu)', accounts: 'https://accounts.zoho.eu', apiDomain: 'https://www.zohoapis.eu', api: 'https://www.zohoapis.eu/books/v3' },
  in: { label: 'India (zoho.in)', accounts: 'https://accounts.zoho.in', apiDomain: 'https://www.zohoapis.in', api: 'https://www.zohoapis.in/books/v3' },
  'com.au': { label: 'Australia (zoho.com.au)', accounts: 'https://accounts.zoho.com.au', apiDomain: 'https://www.zohoapis.com.au', api: 'https://www.zohoapis.com.au/books/v3' },
  jp: { label: 'Japan (zoho.jp)', accounts: 'https://accounts.zoho.jp', apiDomain: 'https://www.zohoapis.jp', api: 'https://www.zohoapis.jp/books/v3' },
  ca: { label: 'Canada (zohocloud.ca)', accounts: 'https://accounts.zohocloud.ca', apiDomain: 'https://www.zohoapis.ca', api: 'https://www.zohoapis.ca/books/v3' },
  sa: { label: 'Saudi Arabia (zoho.sa)', accounts: 'https://accounts.zoho.sa', apiDomain: 'https://www.zohoapis.sa', api: 'https://www.zohoapis.sa/books/v3' },
  uk: { label: 'United Kingdom (zoho.uk)', accounts: 'https://accounts.zoho.uk', apiDomain: 'https://www.zohoapis.uk', api: 'https://www.zohoapis.uk/books/v3' },
  ae: { label: 'United Arab Emirates (zoho.ae)', accounts: 'https://accounts.zoho.ae', apiDomain: 'https://www.zohoapis.ae', api: 'https://www.zohoapis.ae/books/v3' },
  sg: { label: 'Singapore (zoho.sg)', accounts: 'https://accounts.zoho.sg', apiDomain: 'https://www.zohoapis.sg', api: 'https://www.zohoapis.sg/books/v3' },
};

const fail = (status, error, message) => ({ ok: false, status, headers: { 'content-type': 'application/json' }, body: { error, message } });
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
const origin = (url) => text(url).replace(/\/+$/, '').toLowerCase();

function client(dc) {
  return {
    url: `${dc.accounts}/oauth/v2/token`,
    clientId: cfg.get('oauth.api.key'),
    clientSecret: cfg.get('oauth.api.secret'),
    clientAuth: 'client_secret_post',
  };
}

async function execute(context) {
  if (!cfg.get('oauth.api.key')) return fail(400, 'missing_client_id', 'Client ID is missing. Copy it from your Zoho API Console client.');
  if (!cfg.get('oauth.api.secret')) return fail(400, 'missing_client_secret', 'Client Secret is missing. Copy it from your Zoho API Console client.');
  const dcKey = cfg.get('zoho.datacenter') || 'com';
  const dc = Object.hasOwn(DATA_CENTERS, dcKey) ? { ...DATA_CENTERS[dcKey], key: dcKey } : null;
  if (!dc) return fail(400, 'unsupported_data_center', `Data center '${dcKey}' is not supported. Pick one from the list.`);
  switch (context.stage) {
    case 'authorize':
      return authorize(context, dc);
    case 'connect':
      return connect(context, dc);
    case 'refresh':
      return refresh(dc);
    case 'test':
      return test(dc);
    default:
      return intsvc.auth.unsupported();
  }
}

async function authorize(context, dc) {
  const { url } = intsvc.auth.oauth2.authorizeUrl({
    url: `${dc.accounts}/oauth/v2/auth`,
    clientId: cfg.get('oauth.api.key'),
    redirectUri: cfg.get('oauth.callback.url'),
    state: context.providerData?.state,
    scope: cfg.get('oauth.scope'),
    params: { access_type: 'offline', prompt: 'consent' },
  });
  return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: { oauthUrl: url } };
}

function wrongDataCenter(seenOrigin, dc) {
  const actual = Object.entries(DATA_CENTERS).map(([key, d]) => ({ ...d, key }))
    .find((d) => d.accounts === seenOrigin || d.apiDomain === seenOrigin);
  const where = actual ? `the ${actual.label} data center` : `another data center (${seenOrigin})`;
  return fail(400, 'wrong_data_center', `Your Zoho account is in ${where}, but the connection uses ${dc.label}. Create the connection again and pick ${actual ? actual.label : 'your data center'}.`);
}

async function connect(context, dc) {
  const server = origin(context.providerData?.['accounts-server']);
  if (server && server !== dc.accounts) return wrongDataCenter(server, dc);

  const token = await intsvc.auth.oauth2.getToken({
    ...client(dc),
    grantType: 'authorization_code',
    code: context.providerData?.code,
    redirectUri: cfg.get('oauth.callback.url'),
  });
  if (!token.body?.access_token || token.body?.error !== undefined) return tokenFailure(token, 400, 'sign in to Zoho');
  const apiDomain = origin(token.body.api_domain);
  if (apiDomain.startsWith('https://') && apiDomain !== dc.apiDomain) return wrongDataCenter(apiDomain, dc);

  const orgs = await listOrganizations(dc, token.body.access_token);
  if (orgs.failure) return orgs.failure;
  const list = orgs.list;
  if (list.length === 0) return fail(400, 'no_organization', `This Zoho account has no Zoho Books organization in ${dc.label}. Set up Zoho Books first, or pick the data center where your organization is.`);
  const wanted = text(cfg.get('organization_id'));
  const org = wanted ? list.find((o) => String(o.organization_id) === wanted) : list.find((o) => o.is_default_org) ?? list[0];
  if (!org) {
    const known = list.map((o) => `${o.organization_id} (${o.name})`).join(', ');
    return fail(400, 'unknown_organization', `Organization ID ${wanted} is not one of this account's Zoho Books organizations. Use one of: ${known}.`);
  }
  return saved(token, { organization_id: String(org.organization_id) }, `${org.name} (${org.organization_id})`);
}

async function refresh(dc) {
  const token = await intsvc.auth.oauth2.getToken({
    ...client(dc),
    grantType: 'refresh_token',
    refreshToken: cfg.get('oauth.user.refresh_token'),
  });
  if (!token.body?.access_token || token.body?.error !== undefined) return tokenFailure(token, 401, 'refresh the Zoho token');
  return saved(token, {});
}

// Zoho answers token errors with HTTP 200 and { error }, so a token reply without an access token is a failure.
const TOKEN_FIXES = {
  invalid_code: 'The sign-in code expired or was already used. Create the connection again and finish the Zoho sign-in within 2 minutes',
  invalid_client: 'Zoho does not know this Client ID in the chosen data center. Check the Client ID, the data center, and Multi-DC on the API Console client',
  invalid_client_secret: 'The Client Secret is wrong. Copy it again from the Zoho API Console',
  invalid_redirect_uri: 'Add the connection form\'s redirect URL to Authorized Redirect URIs on the Zoho API Console client',
  invalid_token: 'The refresh token was revoked or replaced. Re-authenticate the connection',
  access_denied: 'Zoho refused the request, often because too many tokens were requested. Wait a few minutes, then re-authenticate the connection',
};

function tokenFailure(token, statusWhen2xx, doing) {
  const error = typeof token.body?.error === 'string' ? token.body.error : 'no_access_token';
  const fix = TOKEN_FIXES[error];
  const message = `Zoho did not return an access token when asked to ${doing} (${error}).${fix ? ` ${fix}.` : ''}`;
  return fail(token.status >= 400 ? token.status : statusWhen2xx, error, message);
}

// The connection test proves the token works and the saved organization is still reachable.
async function test(dc) {
  const orgs = await listOrganizations(dc, cfg.get('oauth.user.token'));
  if (orgs.failure) return orgs.failure;
  const wanted = text(cfg.get('organization_id'));
  if (wanted && !orgs.list.some((o) => String(o.organization_id) === wanted)) {
    return fail(403, 'organization_unavailable', `The signed-in Zoho user can no longer use organization ${wanted}. Create the connection again.`);
  }
  return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body: {} };
}

// Zoho can answer an error with HTTP 200 and a nonzero code, so both are checked.
async function listOrganizations(dc, accessToken) {
  const res = await intsvc.http({
    method: 'GET',
    url: `${dc.api}/organizations`,
    headers: { Authorization: 'Zoho-oauthtoken ' + accessToken },
  });
  let body = res.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (e) { body = undefined; }
  }
  if (!res.ok || body?.code !== 0) {
    const reason = typeof body?.message === 'string' ? ` Zoho said: ${body.message}` : '';
    return { failure: fail(res.ok ? 400 : res.status, 'organizations_unavailable', `Zoho Books did not list your organizations (HTTP ${res.status}).${reason}`) };
  }
  return { list: Array.isArray(body.organizations) ? body.organizations : [] };
}

function saved(token, extra, identity) {
  const config = { 'oauth.user.token': token.body.access_token, ...extra };
  if (token.body.refresh_token) config['oauth.user.refresh_token'] = token.body.refresh_token;
  const body = { config, requestBase: { headers: { Authorization: 'Zoho-oauthtoken ' + token.body.access_token } } };
  if (identity) body.connectionIdentity = identity;
  if (token.body.expires_in !== undefined) body.expiresIn = Number(token.body.expires_in);
  return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, body };
}
