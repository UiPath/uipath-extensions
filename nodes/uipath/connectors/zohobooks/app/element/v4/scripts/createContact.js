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

async function execute(context) {
  const zb = books();
  if (zb.error) return zb.error;
  const input = context.request?.body ?? {};
  const name = text(input.contact_name);
  if (!name) return badInput('contact_name is missing. Pass the display name of the customer or vendor, for example Acme Ltd.');
  const type = text(input.contact_type).toLowerCase() || 'customer';
  if (type !== 'customer' && type !== 'vendor') return badInput(`contact_type '${input.contact_type}' is not valid. Use customer or vendor.`);
  const payload = { contact_name: name, contact_type: type };
  for (const key of ['company_name', 'website', 'notes', 'payment_terms']) {
    if (text(input[key])) payload[key] = key === 'payment_terms' ? Number(input[key]) : text(input[key]);
  }
  if (payload.payment_terms !== undefined && !Number.isInteger(payload.payment_terms)) return badInput(`payment_terms '${input.payment_terms}' is not valid. Pass the number of days, for example 30.`);
  const person = {};
  for (const key of ['first_name', 'last_name', 'email', 'phone']) if (text(input[key])) person[key] = text(input[key]);
  if (Object.keys(person).length) payload.contact_persons = [{ ...person, is_primary_contact: true }];
  const res = await intsvc.http({ method: 'POST', url: `${zb.base}/contacts`, query: { organization_id: zb.organizationId }, body: payload });
  const body = vendorBody(res);
  if (zohoFailed(res, body)) return failure(res, body, 'create the contact');
  return json(200, body.contact ?? {});
}
