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

// An empty organization ID is fine when the account has exactly one organization.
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

const pageOf = (result, current, next, pageSize) => {
  intsvc.setPaginationHeaders(result, { current, next: next ?? '', pageSize, hasMore: Boolean(next) });
  return result;
};

const IDEA_FIELDS = `id organizationId groupId position createdAt updatedAt
  content { title text date services tags { id name color } media { id type url alt thumbnailUrl } }`;
const shapeIdea = ({ content, ...idea }) => ({
  ...idea,
  title: content?.title ?? null,
  text: content?.text ?? null,
  targetDate: content?.date ?? null,
  services: content?.services ?? [],
  tags: content?.tags ?? [],
  media: content?.media ?? [],
});

const IDEAS = `query Ideas($first: Int, $after: String, $input: IdeasInput!) {
  ideas(first: $first, after: $after, input: $input) {
    edges { node { ${IDEA_FIELDS} } }
    pageInfo { hasNextPage endCursor }
  }
}`;

// Reads the page token. A token that cannot be read is rejected, so a bad value never restarts the list at page 1.
const readPage = (given) => {
  if (!has(given)) return { page: {} };
  let page;
  try { page = intsvc.decodePageToken(given); } catch (e) { page = null; }
  if (!page || typeof page !== 'object' || !page.next) {
    return { problem: bad('Next page is not a valid page token. Pass the token returned with the previous page, or leave it empty to read the first page.') };
  }
  return { page };
};

async function execute(context) {
  const q = context.request?.query ?? {};
  const read = readPage(q.nextPage);
  if (read.problem) return read.problem;
  const page = read.page;
  const pageSize = Math.min(Math.max(Number(page.pageSize ?? q.pageSize ?? 20) || 20, 1), 100);

  const membership = has(q.membership) ? String(q.membership).trim().toLowerCase() : undefined;
  if (membership && !['grouped', 'ungrouped'].includes(membership)) return bad(`Group membership '${q.membership}' is not valid. Use grouped or ungrouped.`);
  const tagIds = items(q.tagIds);

  const org = await pickOrganization(q.organizationId, 'list the ideas');
  if (org.failed) return org.failed;

  const input = clean({
    organizationId: org.id,
    groupFilter: membership ? { membership } : undefined,
    tagsFilter: tagIds.length ? { in: tagIds } : undefined,
  });
  const got = await call(IDEAS, { first: pageSize, after: page.next || undefined, input }, 'ideas', 'list the ideas', 'organization');
  if (got.failed) return got.failed;
  const ideas = (got.result.edges ?? []).map((e) => shapeIdea(e.node));
  const info = got.result.pageInfo ?? {};
  return pageOf(done(ideas), page.next, info.hasNextPage ? info.endCursor ?? '' : '', pageSize);
}
