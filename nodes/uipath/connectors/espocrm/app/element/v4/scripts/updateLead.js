// Update Lead: PUT /Lead/{id}. EspoCRM changes only the fields sent (partial body).

const statusRows = {   // status -> [problem, fix]
  400: ['EspoCRM rejected the lead update as invalid', 'Check the field values, for example picklist values such as status and source'],
  401: ['EspoCRM did not accept the API key of this connection', 'Check that the API user is active and its API key is current, then update the connection'],
  403: ['The EspoCRM API user is not allowed to update this lead', 'In EspoCRM, give the API user a role with edit access to Leads (Administration > Roles)'],
  404: ['EspoCRM could not find the lead', 'Check the lead ID'],
  409: ['EspoCRM reported a conflict while updating the lead', 'The lead may be locked or changed by someone else. Reload it and try again'],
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
  const id = String(context.request?.query?.id ?? '').trim();
  if (!id) return invalid('The lead ID is missing. Send the ID of the lead to update.');

  const input = context.request?.body;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return invalid('The fields to change are missing. Send them as a JSON object, for example {"status":"In Process"}.');
  }
  const { id: _ignored, ...changes } = input;   // the ID goes in the path, not the body
  if (Object.keys(changes).length === 0) {
    return invalid('No fields to change were sent. Send at least one lead field, for example status.');
  }

  const res = await intsvc.http({ method: 'PUT', url: `/api/v1/Lead/${encodeURIComponent(id)}`, body: changes });
  if (!res.ok) return failure(res, 'update the lead');
  if (res.body === null || typeof res.body !== 'object' || Array.isArray(res.body)) return failure(res, 'update the lead');
  return res;
}
