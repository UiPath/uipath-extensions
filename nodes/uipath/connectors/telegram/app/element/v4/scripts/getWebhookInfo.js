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

async function execute() {
  const path = botPath('getWebhookInfo');
  if (!path) return badInput(NO_TOKEN);
  const res = await intsvc.http({ method: 'GET', url: path });
  // The webhook URL can itself carry a secret path, so only say whether one is set.
  return finish(res, 'read the webhook status', (w = {}) => [{
    webhook_set: Boolean(w.url),
    pending_update_count: w.pending_update_count,
    last_error_date: w.last_error_date,
    last_error_message: w.last_error_message,
    max_connections: w.max_connections,
    allowed_updates: Array.isArray(w.allowed_updates) ? w.allowed_updates.join(',') : undefined,
  }]);
}
