// Fireflies has one GraphQL endpoint (POST /graphql). A bad key answers HTTP 500 with code auth_failed, so errors are read from the errors array, not from the HTTP status.
const JSON_HEADERS = { 'content-type': 'application/json' };
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';
const bad = (message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { message } });
const done = (body) => ({ ok: true, status: 200, headers: JSON_HEADERS, body });
const sentence = (s) => (/[.!?]$/.test(String(s).trim()) ? String(s).trim() : `${String(s).trim()}.`);
const items = (v) => {
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean);
  return has(v) ? String(v).split(/[,\n]/).map((s) => s.trim()).filter(Boolean) : [];
};
const flag = (v) => v === true || String(v).trim().toLowerCase() === 'true';
const isoDate = (label, value) => {
  const text = String(value).trim();
  const m = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/);
  const date = new Date(m ? text.replace(' ', 'T') : NaN);
  const real = m && !Number.isNaN(date.getTime()) && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDate() === +m[3];
  if (!real) {
    return { problem: bad(`${label} '${value}' is not a date with a zone. Use ISO 8601, for example 2026-03-10T15:00:00Z or 2026-03-10.`) };
  }
  return { value: date.toISOString() };
};

const STATUS_BY_CODE = {
  auth_failed: 401,
  too_many_requests: 429,
  object_not_found: 404,
  paid_required: 403,
  forbidden: 403,
  require_elevated_privilege: 403,
  account_cancelled: 403,
  not_in_team: 403,
  feature_disabled: 403,
  require_ai_credits: 402,
  invalid_arguments: 400,
  args_required: 400,
  payload_too_small: 400,
  invalid_language_code: 400,
  request_timeout: 408,
};
const HINT = {
  auth_failed: 'Copy a key from Integrations, Fireflies API in the Fireflies web app and update the connection',
  too_many_requests: 'Wait {retry} and try again',
  paid_required: 'The account behind this API key needs a paid Fireflies plan for this action',
  require_elevated_privilege: 'Use the API key of a team admin',
};

const failure = (res, err, doing, object) => {
  const code = err?.code ?? err?.extensions?.code;
  const declared = Number(err?.extensions?.status);
  const status = STATUS_BY_CODE[code] ?? (declared >= 400 ? declared : res.status >= 400 ? res.status : 400);
  let retry = res.headers?.['retry-after'];
  const at = Number(err?.extensions?.metadata?.retryAfter);
  if (!retry && at > 0) retry = Math.max(1, Math.ceil((at - Date.now()) / 1000));
  const hint = (HINT[code] ?? '').replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const reason = code === 'object_not_found' ? `Fireflies could not find the ${object}` : `Fireflies could not ${doing}`;
  // Only a friendly error is safe to show. An unfriendly one may carry technical detail.
  const said = err?.friendly === true && err?.message ? ` Fireflies said: ${sentence(err.message)}` : '';
  const errors = Array.isArray(res.body?.errors) ? res.body.errors : [];
  const detail = errors.map((e) => ({ code: e?.code ?? e?.extensions?.code, status: e?.extensions?.status, ...(e?.friendly === true ? { message: e.message } : {}) }));
  return {
    ok: false,
    status,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: {
      message: `${reason} (${status}${code ? `, ${code}` : ''}).${hint ? ` ${sentence(hint)}` : ''}${said}`,
      providerMessage: JSON.stringify({ httpStatus: res.status, errors: detail }).slice(0, 2000),
    },
  };
};

// Sends one GraphQL operation. Returns { result } (the value of data[field]) or { failed } (a ready response).
async function call(query, variables, field, doing, object) {
  const res = await intsvc.http({ method: 'POST', url: '/graphql', body: { query, variables } });
  let body = res.body;
  if (typeof body === 'string' && body.trim()) {
    try { body = JSON.parse(body); } catch (e) { /* not JSON: keep text */ }
  }
  const errors = Array.isArray(body?.errors) ? body.errors : [];
  const result = res.status < 400 ? body?.data?.[field] : undefined;
  // A query that answers with errors is partial data, so it fails. A mutation keeps its result because the write already happened.
  const partial = errors.length > 0 && !/^\s*mutation\b/.test(query);
  if (result === undefined || result === null || partial) {
    return { failed: failure({ ...res, body }, errors[0], doing, object) };
  }
  return { result };
}

const UPLOAD = `mutation UploadAudio($input: AudioUploadInput) {
  uploadAudio(input: $input) { success title message }
}`;

async function execute(context) {
  const b = context.request?.body ?? {};
  if (!has(b.url)) return bad('Media URL is empty. Enter a public https link to an mp3, mp4, wav, m4a or ogg file.');
  const url = String(b.url).trim();
  if (!/^https:\/\//i.test(url)) return bad(`Media URL '${url}' is not valid. Fireflies downloads the file itself, so it must be a public https link.`);

  const webhook = has(b.webhook) ? String(b.webhook).trim() : undefined;
  if (webhook && !/^https:\/\//i.test(webhook)) return bad(`Webhook '${webhook}' is not valid. Use a public https link that Fireflies can call.`);

  let meetingDate;
  if (has(b.meetingDate)) {
    const parsed = isoDate('Meeting date', b.meetingDate);
    if (parsed.problem) return parsed.problem;
    meetingDate = parsed.value;
  }
  const input = { url };
  if (has(b.title)) input.title = String(b.title).trim();
  if (webhook) input.webhook = webhook;
  if (has(b.customLanguage)) input.custom_language = String(b.customLanguage).trim();
  if (has(b.clientReferenceId)) input.client_reference_id = String(b.clientReferenceId).trim();
  if (has(b.saveVideo)) input.save_video = flag(b.saveVideo);
  if (meetingDate) input.meeting_date = meetingDate;

  const got = await call(UPLOAD, { input }, 'uploadAudio', 'upload the audio', 'media file');
  if (got.failed) return got.failed;
  const r = got.result;
  if (r.success === false) return bad(`Fireflies could not upload the audio: ${sentence(r.message ?? 'Fireflies gave no reason')}`);
  return done({ success: Boolean(r.success), title: r.title ?? null, message: r.message ?? null });
}
