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

// Drafts and unpaid invoices both take payments, but Zoho has no filter for both, so the list reads
// the Status.Draft pages first, then the Status.Unpaid pages. The page token names the phase.
const PHASES = ['Status.Draft', 'Status.Unpaid'];

function position(token) {
  const [phase, page] = String(token ?? '').split(':');
  const index = PHASES.indexOf(phase);
  return index >= 0 && Number(page) >= 1 ? { index, page: Number(page) } : { index: 0, page: 1 };
}

async function execute(context) {
  const zb = books();
  if (zb.error) return zb.error;
  const q = context.request?.query ?? {};
  const token = intsvc.decodePageToken(q.nextPage) ?? {};
  const pageSize = Math.min(Math.max(Number(token.pageSize ?? q.pageSize ?? 50) || 50, 1), 200);
  const start = position(token.next);
  let at = start;
  let records = [];
  let next = null;
  for (let calls = 0; calls < 4; calls += 1) {
    const query = { organization_id: zb.organizationId, filter_by: PHASES[at.index], sort_column: 'date', sort_order: 'D', page: String(at.page), per_page: String(pageSize) };
    if (text(q.customer_id)) query.customer_id = text(q.customer_id);
    const res = await intsvc.http({ method: 'GET', url: `${zb.base}/invoices`, query });
    const body = vendorBody(res);
    if (zohoFailed(res, body)) return failure(res, body, 'list open invoices');
    records = (body.invoices ?? []).map((i) => ({ ...i, label: `${i.invoice_number} - ${i.customer_name} - ${i.currency_code ?? ''} ${i.balance}`.replace(/\s+/g, ' ') }));
    if (body.page_context?.has_more_page === true) next = { index: at.index, page: at.page + 1 };
    else next = at.index + 1 < PHASES.length ? { index: at.index + 1, page: 1 } : null;
    if (records.length > 0 || next === null) break;
    at = next;
  }
  const nextToken = next ? `${PHASES[next.index]}:${next.page}` : '';
  const result = json(200, records);
  intsvc.setPaginationHeaders(result, { current: `${PHASES[start.index]}:${start.page}`, next: nextToken, pageSize, hasMore: nextToken !== '' });
  return result;
}
