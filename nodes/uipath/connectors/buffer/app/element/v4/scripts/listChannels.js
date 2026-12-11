// Buffer has one GraphQL endpoint (POST /). Errors come in two shapes: typed mutation errors in data, and an errors array.
const JSON_HEADERS = { 'content-type': 'application/json' };
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));
const bad = (message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { message } });
const done = (body) => ({ ok: true, status: 200, headers: JSON_HEADERS, body });
const items = (v, splitter = /[,\n]/) => {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
  return has(v) ? String(v).split(splitter).map((s) => s.trim()).filter(Boolean) : [];
};
const sentence = (s) => (/[.!?]$/.test(String(s).trim()) ? String(s).trim() : `${String(s).trim()}.`);
const isoDate = (label, value) => {
  const date = new Date(String(value).trim());
  if (Number.isNaN(date.getTime())) {
    return { problem: bad(`${label} '${value}' is not a date. Use ISO 8601, for example 2026-03-10T15:00:00Z.`) };
  }
  return { value: date.toISOString() };
};
const KEY_FIX = 'Create a new key at https://publish.buffer.com/settings/api and update the connection';
const BY_CODE = {
  UNAUTHENTICATED: [401, 'Buffer rejected the API key of this connection', KEY_FIX],
  UNAUTHORIZED: [401, 'Buffer rejected the API key of this connection', KEY_FIX],
  FORBIDDEN: [403, 'This Buffer API key is not allowed to do this', 'Check that the account behind the key can open the organization or channel'],
  NOT_FOUND: [404, 'Buffer could not find the {object}', 'Check the ID'],
  RATE_LIMIT_EXCEEDED: [429, 'Buffer is rate limiting this connection', 'Wait {retry} and try again'],
  UNEXPECTED: [502, 'Buffer had a problem on its side', 'Try again in a few minutes'],
};
const BY_STATUS = { 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 429: 'RATE_LIMIT_EXCEEDED' };
const TYPED = { InvalidInputError: 400, UnauthorizedError: 403, NotFoundError: 404, LimitReachedError: 400, UnexpectedError: 502 };

const failure = (res, err, doing, object) => {
  const retry = res.headers?.['retry-after'];
  const row = BY_CODE[err?.extensions?.code] ?? BY_CODE[BY_STATUS[res.status]];
  const badId = row ? null : /\bInvalid (\w+)Id format\.?$/.exec(err?.message ?? '');
  if (badId) return bad(`Buffer could not ${doing}: the ${badId[1].toLowerCase()} ID is not in a valid format (400). Check the ID.`);
  const fill = (s) => s.replace('{object}', object).replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const said = err?.message ? ` Buffer said: ${sentence(err.message)}` : '';
  let status;
  let message;
  if (row) {
    status = row[0];
    message = `${fill(row[1])} (${row[0]}). ${fill(row[2])}.${said}`;
  } else if (err?.message) {
    status = res.status >= 400 ? res.status : 400;
    message = `Buffer could not ${doing}: ${sentence(err.message)}`;
  } else {
    status = res.status >= 400 ? res.status : 502;
    message = `Buffer did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  }
  return {
    ok: false,
    status,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

const rejected = (result, doing) => ({
  ok: false,
  status: TYPED[result.__typename] ?? 400,
  headers: JSON_HEADERS,
  body: { message: `Buffer could not ${doing}: ${sentence(result.message ?? 'Buffer gave no reason')}`, providerMessage: JSON.stringify(result) },
});

// Sends one GraphQL operation. Returns { result } (the value of data[field]) or { failed } (a ready response).
async function call(query, variables, field, doing, object) {
  const res = await intsvc.http({ method: 'POST', url: '/', body: { query, variables } });
  let body = res.body;
  if (typeof body === 'string' && body.trim()) {
    try { body = JSON.parse(body); } catch (e) { /* not JSON: keep text */ }
  }
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const result = res.ok ? body?.data?.[field] : undefined;
  // A query that answers with errors is partial data, so it fails. A mutation keeps its result because the write already happened.
  const partial = errors.length > 0 && !/^\s*mutation\b/.test(query);
  if (result === undefined || result === null || partial) {
    return { failed: failure({ ...res, body }, errors[0], doing, object) };
  }
  return { result };
}

const pageOf = (result, current, next, pageSize) => {
  intsvc.setPaginationHeaders(result, { current, next: next ?? '', pageSize, hasMore: Boolean(next) });
  return result;
};

const CHANNELS = `query Channels($input: ChannelsInput!) {
  channels(input: $input) {
    id name displayName service type descriptor avatar timezone organizationId serviceId externalLink
    isDisconnected isLocked isQueuePaused hasActiveMemberDevice createdAt updatedAt
  }
}`;

async function pickOrganization(given, doing) {
  if (has(given)) return { id: String(given).trim() };
  const got = await call('query Organizations { account { organizations { id name } } }', {}, 'account', doing, 'account');
  if (got.failed) return got;
  const orgs = got.result.organizations ?? [];
  if (orgs.length === 1) return { id: orgs[0].id };
  if (orgs.length === 0) return { failed: bad('Organization ID is empty and this Buffer account has no organization. Create one in Buffer first.') };
  return {
    failed: bad(`Organization ID is empty and this Buffer account has ${orgs.length} organizations. Enter the ID of one of them: ${orgs.map((o) => `${o.name} (${o.id})`).join(', ')}.`),
  };
}

async function execute(context) {
  const q = context.request?.query ?? {};
  const filter = has(q.isLocked) ? { isLocked: q.isLocked === true || String(q.isLocked).toLowerCase() === 'true' } : undefined;

  const org = await pickOrganization(q.organizationId, 'list the channels');
  if (org.failed) return org.failed;
  const got = await call(CHANNELS, { input: clean({ organizationId: org.id, filter }) }, 'channels', 'list the channels', 'organization');
  if (got.failed) return got.failed;
  // Buffer answers an unknown organization with an empty list, so an empty answer for a given ID is checked against the account.
  if (got.result.length === 0 && has(q.organizationId)) {
    const account = await call('query Organizations { account { organizations { id } } }', {}, 'account', 'list the channels', 'account');
    if (account.failed) return account.failed;
    if (!(account.result.organizations ?? []).some((o) => o.id === org.id)) {
      return { ok: false, status: 404, headers: JSON_HEADERS, body: { message: `Buffer could not find the organization '${org.id}' (404). Check the ID, or use List Organizations to see the ones this API key can open.` } };
    }
  }
  return pageOf(done(got.result), '1', '', got.result.length);
}
