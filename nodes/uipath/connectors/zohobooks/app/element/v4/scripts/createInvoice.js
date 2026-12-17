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

// Fields the connector checks itself. Every other line field, such as tax_id or unit, goes to Zoho Books as given.
const CHECKED_LINE_FIELDS = new Set(['item_id', 'name', 'description', 'rate', 'quantity', 'discount']);

function lineItems(input) {
  let items = input.line_items;
  if (typeof items === 'string' && items.trim()) {
    try { items = JSON.parse(items); } catch (e) { return { error: 'line_items is not valid JSON. Pass an array such as [{"name":"Consulting","rate":100,"quantity":2}].' }; }
  }
  if (items === undefined || items === null || items === '' || (Array.isArray(items) && items.length === 0)) {
    if (!text(input.item_id) && !text(input.item_name)) {
      return { error: 'The invoice has no line items. Pass line_items, or Item ID or Item name with Rate and Quantity.' };
    }
    items = [{ item_id: input.item_id, name: input.item_name, description: input.item_description, rate: input.rate, quantity: input.quantity }];
  }
  if (!Array.isArray(items)) return { error: 'line_items must be an array of line items, each with item_id or name, plus rate and quantity.' };
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const src = items[i] ?? {};
    const line = {};
    if (typeof src === 'object') {
      for (const [key, value] of Object.entries(src)) if (!CHECKED_LINE_FIELDS.has(key) && text(value) !== '') line[key] = value;
    }
    if (text(src.item_id)) line.item_id = text(src.item_id);
    if (text(src.name)) line.name = text(src.name);
    if (!line.item_id && !line.name) return { error: `Line item ${i + 1} has neither item_id nor name. Pass the ID of an item, or a name for a one-off line.` };
    if (text(src.description)) line.description = text(src.description);
    for (const key of ['rate', 'quantity']) {
      if (text(src[key]) === '') continue;
      const n = Number(src[key]);
      if (!Number.isFinite(n)) return { error: `Line item ${i + 1} has ${key} '${src[key]}', which is not a number.` };
      line[key] = n;
    }
    const discount = text(src.discount);
    if (/^\d+(\.\d+)?%$/.test(discount)) line.discount = discount;
    else if (discount !== '') {
      const n = Number(discount);
      if (!Number.isFinite(n)) return { error: `Line item ${i + 1} has discount '${src.discount}', which is neither an amount nor a percentage such as 10%.` };
      line.discount = n;
    }
    if (!line.item_id && line.rate === undefined) return { error: `Line item ${i + 1} has no rate. A line without item_id needs a rate.` };
    out.push(line);
  }
  return { items: out };
}

async function execute(context) {
  const zb = books();
  if (zb.error) return zb.error;
  const input = context.request?.body ?? {};
  const customerId = text(input.customer_id);
  if (!customerId) return badInput('customer_id is missing. Pick the customer, or pass a contact_id from Search Contacts or Create Contact.');
  const lines = lineItems(input);
  if (lines.error) return badInput(lines.error);
  for (const key of ['date', 'due_date']) {
    if (text(input[key]) && !/^\d{4}-\d{2}-\d{2}$/.test(text(input[key]))) return badInput(`${key} '${input[key]}' is not valid. Use YYYY-MM-DD, for example 2026-12-31.`);
  }
  const payload = { customer_id: customerId, line_items: lines.items };
  for (const key of ['date', 'due_date', 'reference_number', 'notes', 'terms']) if (text(input[key])) payload[key] = text(input[key]);
  const query = { organization_id: zb.organizationId };
  if (text(input.invoice_number)) {
    payload.invoice_number = text(input.invoice_number);
    query.ignore_auto_number_generation = 'true';
  }
  const created = await intsvc.http({ method: 'POST', url: `${zb.base}/invoices`, query, body: payload });
  const createdBody = vendorBody(created);
  if (zohoFailed(created, createdBody)) return failure(created, createdBody, 'create the invoice');
  const invoice = createdBody.invoice ?? {};
  const markAsSent = input.mark_as_sent === true || text(input.mark_as_sent).toLowerCase() === 'true';
  if (!markAsSent || !invoice.invoice_id) return json(200, invoice);

  const idPath = `${zb.base}/invoices/${encodeURIComponent(invoice.invoice_id)}`;
  const partial = (detail) => json(200, {
    ...invoice,
    mark_as_sent_status: 'unconfirmed',
    mark_as_sent_message: `Invoice ${invoice.invoice_id} was created. ${detail} Check this invoice with Get Invoice before marking it as sent. Create Invoice again would create another invoice.`,
  });
  try {
    const sent = await intsvc.http({ method: 'POST', url: `${idPath}/status/sent`, query: { organization_id: zb.organizationId } });
    const sentBody = vendorBody(sent);
    if (zohoFailed(sent, sentBody)) {
      const reason = sentBody && typeof sentBody === 'object' && typeof sentBody.message === 'string' ? sentBody.message.trim().replace(/\.$/, '') : '';
      return partial(`Zoho Books rejected the mark-as-sent request (HTTP ${sent.status})${reason ? `: ${reason}` : ''}.`);
    }
  } catch {
    return partial('Zoho Books did not confirm that the invoice was marked as sent.');
  }
  // The invoice exists and is sent, so a failed read-back still answers with it rather than inviting a duplicate retry.
  try {
    const reread = await intsvc.http({ method: 'GET', url: idPath, query: { organization_id: zb.organizationId } });
    const rereadBody = vendorBody(reread);
    if (!zohoFailed(reread, rereadBody) && rereadBody.invoice) return json(200, { ...rereadBody.invoice, mark_as_sent_status: 'sent' });
  } catch (e) {
    // Fall through to the invoice already created.
  }
  return json(200, { ...invoice, status: 'sent', mark_as_sent_status: 'sent' });
}
