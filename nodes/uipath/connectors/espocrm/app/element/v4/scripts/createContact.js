// Create Contact: POST /Contact with X-Skip-Duplicate-Check: true.

const statusRows = {   // status -> [problem, fix]
  400: ['EspoCRM rejected the new contact as invalid', 'Check the field values, for example lastName and any account or user IDs'],
  401: ['EspoCRM did not accept the API key of this connection', 'Check that the API user is active and its API key is current, then update the connection'],
  403: ['The EspoCRM API user is not allowed to create contacts', 'In EspoCRM, give the API user a role with create access to Contacts (Administration > Roles)'],
  409: ['EspoCRM reported a conflict while creating the contact', 'Check the contact in EspoCRM and try again'],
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

async function execute(context) {
  const body = context.request?.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return invalid('The contact fields are missing. Send the new contact as a JSON object, for example {"firstName":"Ada","lastName":"Lovelace"}.');
  }
  if (typeof body.lastName !== 'string' || body.lastName.trim() === '') {
    return invalid('lastName is missing. EspoCRM needs a last name to create a contact.');
  }

  const res = await intsvc.http({
    method: 'POST',
    url: '/api/v1/Contact',
    headers: { 'X-Skip-Duplicate-Check': 'true' },
    body,
  });
  if (!res.ok) return failure(res, 'create the contact');
  if (res.body === null || typeof res.body !== 'object' || !res.body.id) return failure(res, 'create the contact');
  return res;
}
