// US calls stay relative to base.url. Every other host is also listed in runtimeMetadata.allowedHosts.
const API_BASES = {
  com: '/books/v3',
  eu: 'https://www.zohoapis.eu/books/v3',
  in: 'https://www.zohoapis.in/books/v3',
  'com.au': 'https://www.zohoapis.com.au/books/v3',
  jp: 'https://www.zohoapis.jp/books/v3',
  ca: 'https://www.zohoapis.ca/books/v3',
  sa: 'https://www.zohoapis.sa/books/v3',
  uk: 'https://www.zohoapis.uk/books/v3',
  ae: 'https://www.zohoapis.ae/books/v3',
  sg: 'https://www.zohoapis.sg/books/v3',
};

function apiBase() {
  const dc = intsvc.connectionConfig.get('zoho.datacenter') || 'com';
  if (!Object.hasOwn(API_BASES, dc)) return { error: badInput(`The connection's data center '${dc}' is not supported. Create the connection again and pick a data center from the list.`) };
  return { base: API_BASES[dc] };
}

const json = (status, body) => ({ ok: status < 400, status, headers: { 'content-type': 'application/json' }, body });
const badInput = (message) => json(400, { message });

function books() {
  const api = apiBase();
  if (api.error) return api;
  const organizationId = intsvc.connectionConfig.get('organization_id');
  if (!organizationId) return { error: badInput('The connection has no Zoho Books organization. Create the connection again, or enter the Organization ID from Settings > Organization Profile.') };
  return { base: api.base, organizationId: String(organizationId) };
}

const FIXES = [
  [[14, 57], 'Re-authenticate the connection, and check that the signed-in Zoho user can use this organization'],
  [[44, 45, 1070], 'Wait {retry} and try again'],
];

function vendorBody(res) {
  if (typeof res.body !== 'string') return res.body ?? null;
  try { return JSON.parse(res.body); } catch (e) { return res.body; }
}

function zohoFailed(res, body) {
  return res.status >= 400 || (body && typeof body === 'object' && body.code !== undefined && body.code !== 0);
}

function failure(res, body, doing) {
  const retry = res.headers?.['retry-after'];
  const code = body && typeof body === 'object' ? body.code : undefined;
  const text = body && typeof body === 'object' && typeof body.message === 'string' ? body.message.trim().replace(/\.$/, '') : '';
  const row = FIXES.find(([codes]) => codes.includes(code));
  const fix = row ? ` ${row[1].replace('{retry}', retry ? `${retry} seconds` : 'a minute')}.` : '';
  const message = text
    ? `${text}${code !== undefined ? ` (${code})` : ''}.${fix}`
    : `Zoho Books did not answer as expected when asked to ${doing} (HTTP ${res.status}).${fix}`;
  return {
    ok: false,
    status: res.status >= 400 ? res.status : 400,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(body) },
  };
}

const text = (v) => (v === undefined || v === null ? '' : String(v).trim());

const PAYMENT_MODES = ['cash', 'check', 'creditcard', 'banktransfer', 'bankremittance', 'autotransaction', 'others'];

async function execute(context) {
  const zb = books();
  if (zb.error) return zb.error;
  const input = context.request?.body ?? {};
  const customerId = text(input.customer_id);
  if (!customerId) return badInput('customer_id is missing. Pick the customer who paid.');
  const invoiceId = text(input.invoice_id);
  if (!invoiceId) return badInput('invoice_id is missing. Pick the invoice this payment pays.');
  const amount = Number(input.amount);
  if (text(input.amount) === '' || !Number.isFinite(amount) || amount <= 0) return badInput(`amount '${input.amount ?? ''}' is not valid. Pass the amount received as a positive number, for example 250.00.`);
  const date = text(input.date) || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badInput(`date '${input.date}' is not valid. Use YYYY-MM-DD, for example 2026-12-31.`);
  const mode = text(input.payment_mode).toLowerCase();
  if (!PAYMENT_MODES.includes(mode)) return badInput(`payment_mode '${input.payment_mode ?? ''}' is not valid. Zoho Books needs one of ${PAYMENT_MODES.join(', ')}.`);
  const payload = { customer_id: customerId, amount, date, payment_mode: mode, invoices: [{ invoice_id: invoiceId, amount_applied: amount }] };
  for (const key of ['reference_number', 'description', 'account_id']) if (text(input[key])) payload[key] = text(input[key]);
  const res = await intsvc.http({ method: 'POST', url: `${zb.base}/customerpayments`, query: { organization_id: zb.organizationId }, body: payload });
  const body = vendorBody(res);
  if (zohoFailed(res, body)) return failure(res, body, 'record the payment');
  return json(200, body.payment ?? {});
}
