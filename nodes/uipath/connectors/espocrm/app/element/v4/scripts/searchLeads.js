// Search Leads: GET /Lead with where filters, maxSize, offset, orderBy and order.
// Returns the records array and sets paging headers from EspoCRM's `total`.

const statusRows = {   // status -> [problem, fix]
  400: ['EspoCRM rejected the lead search as invalid', 'Check the where filter, orderBy and the other search inputs'],
  401: ['EspoCRM did not accept the API key of this connection', 'Check that the API user is active and its API key is current, then update the connection'],
  403: ['The EspoCRM API user is not allowed to search leads', 'In EspoCRM, give the API user a role with read access to Leads (Administration > Roles)'],
  429: ['EspoCRM is rate limiting this connection', 'Wait {retry} and try again'],
};
const failure = (res, doing) => {
  const retry = res.headers?.['retry-after'];
  const reason = res.headers?.['x-status-reason'];
  const fill = (s) => s.replace('{retry}', retry ? `${retry} seconds` : 'a moment');
  const row = res.ok ? null
    : statusRows[res.status] ?? (res.status >= 500
      ? ['EspoCRM had a server error', 'Try again later. If it keeps failing, check the EspoCRM log (data/logs)'] : null);
  const detail = typeof reason === 'string' && reason ? ` Details: ${reason}` : '';
  const message = (row ? `${fill(row[0])} (HTTP ${res.status}). ${fill(row[1])}.`
    : `EspoCRM did not answer as expected when asked to ${doing} (HTTP ${res.status}).`) + detail;
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { 'content-type': 'application/json', ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message, providerMessage: JSON.stringify(res.body ?? null) },
  };
};
const invalid = (message) => ({ ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { message } });
const has = (v) => v !== undefined && v !== null && String(v).trim() !== '';

const WHERE_KEYS = ['type', 'attribute', 'value', 'dateTime', 'timeZone'];
const WHERE_EXAMPLE = '[{"type":"equals","attribute":"status","value":"New"}]';

// Returns an error text, or '' when every where item is well formed.
const checkWhere = (items, path) => {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const at = `${path}[${i}]`;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return `${at} is not an object`;
    if (typeof item.type !== 'string' || item.type === '') return `${at} has no "type"`;
    const extra = Object.keys(item).filter((k) => !WHERE_KEYS.includes(k));
    if (extra.length) return `${at} has unknown key "${extra[0]}" (allowed: ${WHERE_KEYS.join(', ')})`;
    if (Array.isArray(item.value) && item.value.some((v) => v !== null && typeof v === 'object')) {
      const nested = checkWhere(item.value, `${at}.value`);
      if (nested) return nested;
    }
  }
  return '';
};

// Writes where items as PHP-style query keys: whereGroup[0][type]=equals ...
const flatten = (prefix, value, out) => {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) { value.forEach((v, i) => flatten(`${prefix}[${i}]`, v, out)); return; }
  if (typeof value === 'object') { Object.keys(value).forEach((k) => flatten(`${prefix}[${k}]`, value[k], out)); return; }
  out[prefix] = String(value);
};

async function execute(context) {
  const { where, maxSize, offset, orderBy, order, pageSize, nextPage } = context.request?.query ?? {};
  const page = intsvc.decodePageToken(nextPage) ?? {};

  const sizeIn = has(page.pageSize) ? page.pageSize : has(maxSize) ? maxSize : has(pageSize) ? pageSize : 50;
  const size = Number(sizeIn);
  if (!Number.isInteger(size) || size < 1 || size > 200) {
    return invalid(`maxSize '${sizeIn}' is not valid. Send a whole number from 1 to 200.`);
  }

  const offsetIn = has(page.next) ? page.next : has(offset) ? offset : 0;
  const start = Number(offsetIn);
  if (!Number.isInteger(start) || start < 0) {
    return invalid(`offset '${offsetIn}' is not valid. Send a whole number of 0 or more.`);
  }

  let direction;
  if (has(order)) {
    direction = String(order).trim().toLowerCase();
    if (direction !== 'asc' && direction !== 'desc') {
      return invalid(`order '${order}' is not valid. Send asc or desc.`);
    }
  }

  const query = { maxSize: String(size), offset: String(start) };
  if (has(orderBy)) query.orderBy = String(orderBy).trim();
  if (direction) query.order = direction;

  if (has(where)) {
    let items = where;
    if (typeof where === 'string') {
      try {
        items = JSON.parse(where);
      } catch (e) {
        return invalid(`The where filter is not valid JSON. Send a JSON array of where items, for example ${WHERE_EXAMPLE}.`);
      }
    }
    if (items !== null && typeof items === 'object' && !Array.isArray(items)) items = [items];
    if (!Array.isArray(items)) {
      return invalid(`The where filter must be a JSON array of where items, for example ${WHERE_EXAMPLE}.`);
    }
    const problem = checkWhere(items, 'where');
    if (problem) return invalid(`The where filter is not valid: ${problem}. Send items like ${WHERE_EXAMPLE}.`);
    // whereGroup is EspoCRM's alias for where; it avoids web firewalls that block "where[...]".
    flatten('whereGroup', items, query);
  }

  const res = await intsvc.http({ method: 'GET', url: '/api/v1/Lead', query });
  if (!res.ok) return failure(res, 'search leads');
  if (!Array.isArray(res.body?.list)) return failure(res, 'search leads');

  const records = res.body.list;
  const total = Number(res.body.total);
  // total: the record count, or -1 (more records) / -2 (no more) when counting is off.
  const hasMore = total === -1 ? true
    : total === -2 ? false
      : Number.isFinite(total) && total >= 0 ? start + records.length < total
        : records.length === size;
  const next = hasMore && records.length > 0 ? String(start + records.length) : '';

  const result = {
    ok: true,
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: records,
  };
  intsvc.setPaginationHeaders(result, { current: String(start), next, pageSize: size, hasMore: next !== '' });
  return result;
}
