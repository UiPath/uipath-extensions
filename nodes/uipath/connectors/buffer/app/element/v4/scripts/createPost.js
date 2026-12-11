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
const CALENDAR_PARTS = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/;
const isRealCalendarDate = (text) => {
  const parts = CALENDAR_PARTS.exec(text);
  if (!parts) return true;
  const [year, month, day, hour, minute, second] = parts.slice(1).map((p) => Number(p ?? 0));
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day && hour <= 23 && minute <= 59 && second <= 59;
};
const isoDate = (label, value) => {
  const text = String(value).trim();
  const date = new Date(text);
  if (Number.isNaN(date.getTime()) || !isRealCalendarDate(text)) {
    return { problem: bad(`${label} '${value}' is not a date. Use ISO 8601 with a real calendar day, for example 2026-03-10T15:00:00Z.`) };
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

const POST_FIELDS = `id status text dueAt sentAt createdAt updatedAt channelId channelService shareMode schedulingType
  notificationStatus isCustomScheduled externalLink ideaId via
  tags { id name }
  assets { id type mimeType source thumbnail }
  error { message supportUrl }`;
const shapePost = ({ error, ...post }) => ({
  ...post,
  tags: post.tags ?? [],
  assets: post.assets ?? [],
  errorMessage: error?.message ?? null,
  errorSupportUrl: error?.supportUrl ?? null,
});

const MODES = ['addToQueue', 'shareNext', 'shareNow', 'customScheduled'];
const SCHEDULING_TYPES = ['automatic', 'notification'];
const CHANNEL = 'query Channel($input: ChannelInput!) { channel(input: $input) { id service type } }';
const CREATE = `mutation CreatePost($input: CreatePostInput!) {
  createPost(input: $input) {
    __typename
    ... on PostActionSuccess { post { ${POST_FIELDS} } }
    ... on MutationError { message }
  }
}`;
// A link may contain commas, so a text list is split on new lines or on a comma that is followed by another link.
const URL_LIST = /\n|,\s*(?=https?:\/\/)/i;
const isWebAddress = (v) => /^https?:\/\/\S+$/i.test(v);

// Instagram personal profiles and Facebook groups can only be published by a reminder. Every other channel used here is automatic.
const needsNotification = (channel) => {
  const service = String(channel.service).toLowerCase();
  const type = String(channel.type).toLowerCase();
  return (service === 'instagram' && type === 'profile') || (service === 'facebook' && type === 'group');
};

async function execute(context) {
  const b = context.request?.body ?? {};
  const channelId = String(b.channelId ?? '').trim();
  if (!channelId) return bad('Channel ID is missing. Enter the ID of the channel to post to, from List Channels.');

  const imageUrls = items(b.imageUrls, URL_LIST);
  const videoUrl = has(b.videoUrl) ? String(b.videoUrl).trim() : '';
  if (!has(b.text) && imageUrls.length === 0 && !videoUrl) return bad('Text is missing. Enter the post text, or attach an image or a video.');
  const badUrl = [...imageUrls.map((u) => ['Image URL', u]), ...(videoUrl ? [['Video URL', videoUrl]] : [])].find(([, u]) => !isWebAddress(u));
  if (badUrl) return bad(`${badUrl[0]} '${badUrl[1]}' is not a web address. Use a full link that starts with https://.`);

  const mode = has(b.mode) ? String(b.mode).trim() : 'addToQueue';
  if (!MODES.includes(mode)) return bad(`Mode '${b.mode}' is not valid. Use one of ${MODES.join(', ')}.`);
  let dueAt;
  if (mode === 'customScheduled') {
    if (!has(b.dueAt)) return bad('Due at is missing. A custom scheduled post needs a date and time, for example 2026-03-10T15:00:00Z.');
    const parsed = isoDate('Due at', b.dueAt);
    if (parsed.problem) return parsed.problem;
    dueAt = parsed.value;
  } else if (has(b.dueAt)) {
    return bad(`Due at is only used when Mode is customScheduled, and Mode is ${mode}. Clear Due at, or set Mode to customScheduled.`);
  }

  let schedulingType = has(b.schedulingType) ? String(b.schedulingType).trim() : undefined;
  if (schedulingType && !SCHEDULING_TYPES.includes(schedulingType)) return bad(`Scheduling type '${b.schedulingType}' is not valid. Use automatic or notification.`);

  let metadata;
  if (has(b.metadata)) {
    try {
      metadata = typeof b.metadata === 'string' ? JSON.parse(b.metadata) : b.metadata;
    } catch (e) {
      metadata = undefined;
    }
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return bad('Network options are not a JSON object. Use the shape of the Buffer PostInputMetaData type, for example {"instagram":{"type":"reel"}}.');
    }
  }

  if (!schedulingType) {
    const channel = await call(CHANNEL, { input: { id: channelId } }, 'channel', `look up the channel '${channelId}'`, 'channel');
    if (channel.failed) return channel.failed;
    schedulingType = needsNotification(channel.result) ? 'notification' : 'automatic';
  }

  const assets = [
    ...imageUrls.map((url, i) => ({ image: clean({ url, metadata: i === 0 && has(b.imageAltText) ? { altText: String(b.imageAltText) } : undefined }) })),
    ...(videoUrl ? [{ video: { url: videoUrl } }] : []),
  ];
  const tagIds = items(b.tagIds);
  const input = clean({
    channelId,
    mode,
    schedulingType,
    text: has(b.text) ? String(b.text) : undefined,
    dueAt,
    assets: assets.length ? assets : undefined,
    saveToDraft: has(b.saveToDraft) ? b.saveToDraft === true || String(b.saveToDraft).toLowerCase() === 'true' : undefined,
    tagIds: tagIds.length ? tagIds : undefined,
    ideaId: has(b.ideaId) ? String(b.ideaId).trim() : undefined,
    metadata,
  });

  const got = await call(CREATE, { input }, 'createPost', 'create the post', 'channel');
  if (got.failed) return got.failed;
  if (!got.result.post) return rejected(got.result, 'create the post');
  return done(shapePost(got.result.post));
}
