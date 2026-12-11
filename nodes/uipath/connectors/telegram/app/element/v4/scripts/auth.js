const cfg = intsvc.connectionConfig;
const JSON_HEADERS = { 'content-type': 'application/json' };

function requestBase() {
  return { headers: { 'X-Telegram-Bot-Token': cfg.get('api.key') } };
}

const invalid = (error, message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { error, message } });

async function execute(context) {
  if (!cfg.get('api.key')) return invalid('missing_api_key', 'Bot token is missing. Edit the connection and enter it.');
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
  const username = checked.body?.result?.username;
  return {
    ok: true,
    status: 200,
    headers: JSON_HEADERS,
    body: { connectionIdentity: username ? `@${username}` : 'Telegram bot', config: {}, requestBase: requestBase() },
  };
}

async function test() {
  const checked = await check();
  if (!checked.ok) return checked;
  return { ok: true, status: 200, headers: JSON_HEADERS, body: {} };
}

// The bot token sits in the URL path (/bot<token>/METHOD), as in the activity scripts. An opaque ipe-ref
// value is accepted whole. The token is never copied into a message.
const TOKEN_RE = /^(\d{3,20}:[A-Za-z0-9_-]{20,}|ipe-ref-[0-9a-f]{32})$/i;
const scrub = (s, t) => (t ? s.split(t).join('***').split(encodeURIComponent(t)).join('***') : s);

// getMe is read-only and is the call the Get Bot Info activity makes.
async function check() {
  const token = String(cfg.get('api.key') ?? '').trim();
  if (!TOKEN_RE.test(token)) {
    return invalid('invalid_bot_token', 'Bot token is not valid. Paste the token that @BotFather gave you (it looks like 123456:ABC-DEF...).');
  }
  const res = await intsvc.http({ method: 'GET', url: `/bot${token}/getMe` });
  if (res.status < 400 && res.body?.ok === true) return res;
  const status = res.status >= 400 ? res.status : (Number(res.body?.error_code) || 502);
  const rejected = status === 401 || status === 404;
  return {
    ok: false,
    status: rejected ? 401 : status,
    headers: JSON_HEADERS,
    body: {
      error: rejected ? 'bot_token_rejected' : 'token_check_failed',
      message: rejected
        ? 'Telegram rejected the bot token. Create a new token with @BotFather (/token) and update the connection.'
        : `Telegram could not check the bot token (HTTP ${status}). Try again in a moment.`,
      providerMessage: scrub(JSON.stringify(res.body ?? null), token).slice(0, 2000),
    },
  };
}
