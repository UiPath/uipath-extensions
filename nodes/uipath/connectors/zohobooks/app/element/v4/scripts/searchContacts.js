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

const STATUS_FILTERS = { active: 'Status.Active', inactive: 'Status.Inactive', all: 'Status.All' };

async function execute(context) {
  const zb = books();
  if (zb.error) return zb.error;
  const q = context.request?.query ?? {};
  const page = intsvc.decodePageToken(q.nextPage) ?? {};
  const pageNumber = Number(page.next ?? 1);
  const pageSize = Math.min(Math.max(Number(page.pageSize ?? q.pageSize ?? 50) || 50, 1), 200);
  const status = text(q.status).toLowerCase() || 'active';
  if (!STATUS_FILTERS[status]) return badInput(`status '${q.status}' is not valid. Use active, inactive or all.`);
  const type = text(q.contactType).toLowerCase();
  if (type && type !== 'customer' && type !== 'vendor') return badInput(`contactType '${q.contactType}' is not valid. Use customer or vendor.`);
  if (type && status === 'inactive') return badInput('Zoho Books cannot filter inactive contacts by type. Set status to active or all when you set contactType.');
  const query = { organization_id: zb.organizationId, page: String(pageNumber), per_page: String(pageSize) };
  // Zoho ignores contact_type whenever filter_by is set, so the type goes into filter_by for active contacts.
  if (type && status === 'active') query.filter_by = type === 'customer' ? 'Status.ActiveCustomers' : 'Status.ActiveVendors';
  else if (type) query.contact_type = type;
  else query.filter_by = STATUS_FILTERS[status];
  if (text(q.email)) query.email = text(q.email);
  if (text(q.name)) query.contact_name_contains = text(q.name);
  if (text(q.searchText)) query.search_text = text(q.searchText);
  const res = await intsvc.http({ method: 'GET', url: `${zb.base}/contacts`, query });
  const body = vendorBody(res);
  if (zohoFailed(res, body)) return failure(res, body, 'search contacts');
  const hasMore = body.page_context?.has_more_page === true;
  const result = json(200, body.contacts ?? []);
  intsvc.setPaginationHeaders(result, { current: String(pageNumber), next: hasMore ? String(pageNumber + 1) : '', pageSize, hasMore });
  return result;
}
