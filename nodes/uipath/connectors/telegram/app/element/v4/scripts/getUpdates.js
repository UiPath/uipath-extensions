// --- shared helpers (copied into every script: scripts cannot import) ---
const JSON_HEADERS = { 'content-type': 'application/json' };

const badInput = (message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { message } });

// The bot token is the credential and it sits in the URL path (/bot<token>/METHOD). It comes only from the
// connection and is never logged or copied into a message. An opaque ipe-ref value is accepted whole, and
// the host swaps the real token in at the transport edge.
const TOKEN_RE = /^(\d{3,20}:[A-Za-z0-9_-]{20,}|ipe-ref-[0-9a-f]{32})$/i;
const botToken = () => String(intsvc.connectionConfig.get('api.key') ?? '').trim();
const botPath = (method) => {
  const t = botToken();
  return TOKEN_RE.test(t) ? `/bot${t}/${method}` : null;
};
// A gateway page or an error text can quote the request URL, which holds the token.
const scrub = (s) => {
  const t = botToken();
  return t ? s.split(t).join('***').split(encodeURIComponent(t)).join('***') : s;
};
const NO_TOKEN = 'The connection has no valid bot token. Edit the connection and paste the token that @BotFather gave you (it looks like 123456:ABC-DEF...).';

const chatId = (v) => {
  const s = String(v ?? '').trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  return /^@[A-Za-z0-9_]{5,32}$/.test(s) ? s : null;
};
const BAD_CHAT = 'Chat ID is missing or not valid. Use the numeric chat ID, or @channelusername for a public channel.';
const toBool = (v) => (typeof v === 'boolean' ? v : String(v).toLowerCase() === 'true');
const has = (v) => v !== undefined && v !== null && v !== '';
const PARSE_MODES = ['HTML', 'MarkdownV2'];
// Telegram counts text and caption length after it parses the formatting, so only a plain text can be checked here.
const overLimit = (s, max, parseMode) => !has(parseMode) && [...s].length > max;

const vendorText = (b) => (b && typeof b === 'object' && typeof b.description === 'string' ? b.description : '');

// [status test, problem, fix]
const rows = [
  [(s) => s === 401, () => 'Telegram rejected the bot token of this connection', () => 'Create a new token with @BotFather (/token) and update the connection'],
  [(s) => s === 403, (d) => `The bot is not allowed to ${d}`, () => 'The user may have blocked the bot, or the bot is not in the chat. Add the bot to the group, or make it an administrator of the channel'],
  [(s) => s === 404, () => 'Telegram did not accept the bot token or the method', () => 'Check the bot token of the connection'],
  [(s) => s === 409, () => 'Telegram refused the request because of a conflict', () => 'If a webhook is set on this bot, run Delete Webhook first, because getUpdates and a webhook cannot be used together. If another reader is polling this bot, stop it'],
  [(s) => s === 400, (d) => `Telegram rejected the request to ${d}`, () => 'Check the inputs. The chat ID must be a chat the bot can reach, a message to reply to must exist in that chat, and a URL or file ID must be valid'],
  [(s) => s === 429, () => 'Telegram is rate limiting this bot', () => 'Wait {retry} and try again. Telegram allows about 1 message per second in one chat and 20 per minute in a group'],
  [(s) => s >= 500, () => 'Telegram had an internal error', () => 'Try again later'],
];

const failure = (res, doing) => {
  const status = res.status >= 400 ? res.status : (Number(res.body?.error_code) || 502);
  const retry = res.body?.parameters?.retry_after ?? res.headers?.['retry-after'];
  const fill = (s) => s.replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const row = rows.find(([test]) => test(status));
  const text = vendorText(res.body);
  const message = scrub((row
    ? `${fill(row[1](doing))} (HTTP ${status}). ${fill(row[2]())}.`
    : `Telegram did not answer as expected when asked to ${doing} (HTTP ${status}).`)
    + (text ? ` Details: ${text}` : ''));
  return {
    ok: false,
    status,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: scrub(JSON.stringify(res.body ?? null)) },
  };
};

// Telegram wraps every answer as { ok, result }. Unwrap it and reshape the result.
const finish = (res, doing, shape) => {
  if (res.status >= 400 || res.body?.ok !== true) return failure(res, doing);
  res.body = shape(res.body?.result);
  return res;
};

const flatMessage = (m = {}, chatIdAsText = false) => ({
  message_id: m.message_id,
  chat_id: chatIdAsText && m.chat?.id !== undefined ? String(m.chat.id) : m.chat?.id,
  date: m.date,
  text: m.text,
  caption: m.caption,
  file_id: m.document?.file_id ?? m.voice?.file_id ?? m.audio?.file_id,
  file_unique_id: m.document?.file_unique_id ?? m.voice?.file_unique_id ?? m.audio?.file_unique_id,
  file_name: m.document?.file_name,
  mime_type: m.document?.mime_type ?? m.voice?.mime_type,
  file_size: m.document?.file_size ?? m.voice?.file_size,
  duration: m.voice?.duration,
});
// --- end shared helpers ---

const flatUpdate = (u = {}) => {
  const type = Object.keys(u).find((k) => k !== 'update_id') ?? '';
  const m = u[type] && typeof u[type] === 'object' ? u[type] : {};
  const from = m.from ?? {};
  return {
    update_id: u.update_id,
    update_type: type,
    message_id: m.message_id,
    chat_id: m.chat?.id,
    chat_type: m.chat?.type,
    chat_title: m.chat?.title ?? m.chat?.username,
    from_id: from.id,
    from_username: from.username,
    from_first_name: from.first_name,
    date: m.date,
    text: m.text,
    caption: m.caption,
    voice_file_id: m.voice?.file_id,
    voice_duration: m.voice?.duration,
    document_file_id: m.document?.file_id,
    document_file_name: m.document?.file_name,
    document_mime_type: m.document?.mime_type,
    raw: u,
  };
};

async function execute(context) {
  const path = botPath('getUpdates');
  if (!path) return badInput(NO_TOKEN);
  const { pageSize: asked, nextPage, offset, timeout, allowed_updates: allowed } = context.request?.query ?? {};
  const page = intsvc.decodePageToken(nextPage) ?? {};
  const limit = Math.min(100, Math.max(1, Number(page.pageSize ?? asked ?? 100) || 100));
  const query = { limit };
  const start = page.next ?? offset;
  if (has(start)) {
    if (!/^-?\d+$/.test(String(start).trim())) return badInput('Offset is not valid. Use the update ID after the last one you processed, which is the last update_id plus 1.');
    query.offset = Number(start);
  }
  if (has(timeout)) {
    const t = Number(timeout);
    if (!Number.isInteger(t) || t < 0 || t > 20) return badInput('Timeout is not valid. Use whole seconds from 0 to 20.');
    query.timeout = t;
  }
  // An empty list would reset the saved setting to the default types, so send the parameter only with a name in it.
  const types = has(allowed) ? String(allowed).split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (types.length) query.allowed_updates = JSON.stringify(types);
  const res = await intsvc.http({ method: 'GET', url: path, query });
  const out = finish(res, 'read updates', (list) => (Array.isArray(list) ? list.map(flatUpdate) : []));
  if (out.ok === false) return out;
  const items = out.body;
  const last = items.length ? items[items.length - 1].update_id : undefined;
  const more = items.length >= limit && last !== undefined;
  intsvc.setPaginationHeaders(out, { current: has(start) ? String(start) : '', next: more ? String(last + 1) : '', pageSize: limit, hasMore: more });
  return out;
}
