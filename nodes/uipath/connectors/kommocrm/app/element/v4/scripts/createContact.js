// ---- shared helpers (copied into each script: scripts cannot import) ----
// Kommo answers application/hal+json, which arrives as a string body: parse it.
const http = async (opts) => {
  const r = await intsvc.http(opts);
  if (typeof r.body === 'string' && r.body.trim()) {
    try { return { ...r, body: JSON.parse(r.body) }; } catch (e) { /* not JSON: keep the text */ }
  }
  return r;
};

const JSON_HEADERS = { 'content-type': 'application/json' };

const bad = (message) => ({ ok: false, status: 400, headers: JSON_HEADERS, body: { message } });

const failure = (res, doing, notFound) => {
  const b = res.body && typeof res.body === 'object' ? res.body : {};
  const retry = res.headers?.['retry-after'];
  const details = (Array.isArray(b['validation-errors']) ? b['validation-errors'] : [])
    .flatMap((e) => (Array.isArray(e?.errors) ? e.errors : []))
    .map((e) => `${e.path}: ${e.detail} (${e.code})`);
  // Some calls (a by-id update) answer 400 with errors: { "<id>": "Lead not found" }.
  const errMap = b.errors && typeof b.errors === 'object' && !Array.isArray(b.errors)
    ? Object.entries(b.errors).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`) : [];
  details.push(...errMap);
  const isNotFound = res.status === 404 || (res.status === 400 && errMap.some((e) => /not found/i.test(e)));
  const tail = details.length ? ` Details: ${details.join('; ')}` : '';
  let message;
  if (res.status === 401) {
    message = 'Kommo rejected the long-lived token of this connection (HTTP 401). Generate a new long-lived token in your Kommo private integration and update the connection.';
  } else if (res.status === 402) {
    message = 'Kommo refused the request because the account plan does not include API access (HTTP 402). Check the Kommo subscription.';
  } else if (res.status === 403) {
    message = `Kommo denied access when asked to ${doing} (HTTP 403). Check that the user who owns the token has rights to this data.`;
  } else if (isNotFound && notFound) {
    message = notFound;
  } else if (res.status === 429) {
    message = `Kommo is rate limiting this connection (HTTP 429). Wait ${retry ? `${retry} seconds` : 'a moment'} and try again.`;
  } else if (res.status >= 500) {
    message = `Kommo had an internal error when asked to ${doing} (HTTP ${res.status}). Try again later.`;
  } else if (b.detail || b.title) {
    message = `Kommo could not ${doing}: ${b.detail || b.title} (HTTP ${res.status}). Check the inputs.`;
  } else {
    message = `Kommo did not answer as expected when asked to ${doing} (HTTP ${res.status}).`;
  }
  return {
    ok: false,
    status: res.ok ? 400 : res.status || 502,
    headers: { ...JSON_HEADERS, ...(retry ? { 'retry-after': String(retry) } : {}) },
    body: { message: message + tail, providerMessage: JSON.stringify(res.body ?? null) },
  };
};

const empty = (v) => v === undefined || v === null || v === '';

// An integer id input. Returns { value } or { error }.
const intInput = (v, label) => {
  if (empty(v)) return { value: undefined };
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) return { error: `${label} must be a positive whole number. Got '${v}'.` };
  return { value: n };
};

// A date input (ISO 8601 text or Unix seconds) as Unix seconds. Returns { value } or { error }.
const unixInput = (v, label) => {
  if (empty(v)) return { value: undefined };
  if (/^\d+$/.test(String(v))) return { value: Number(v) };
  const ms = Date.parse(String(v));
  if (Number.isNaN(ms)) return { error: `${label} is not a valid date. Use ISO 8601 such as 2026-12-31T17:00:00Z, or Unix seconds.` };
  return { value: Math.floor(ms / 1000) };
};

const okJson = (body) => ({ ok: true, status: 200, headers: JSON_HEADERS, body });
// ---- end helpers ----

// Create Contact: POST /api/v4/contacts (array body), optionally link it to a lead, then read it back.
const firstValue = (contact, code) => {
  const field = (contact?.custom_fields_values ?? []).find((f) => f.field_code === code);
  return field?.values?.[0]?.value;
};

async function execute(context) {
  const input = context.request?.body ?? {};
  if (empty(input.name) && empty(input.first_name) && empty(input.last_name)) {
    return bad('Name is missing. Enter the contact Name, or a First name or Last name.');
  }
  const owner = intInput(input.responsible_user_id, 'Responsible user');
  const company = intInput(input.company_id, 'Company ID');
  const lead = intInput(input.lead_id, 'Lead ID');
  const firstError = [owner, company, lead].find((x) => x.error);
  if (firstError) return bad(firstError.error);
  if (!empty(input.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.email))) {
    return bad(`Email '${input.email}' is not a valid email address. Check the address.`);
  }

  // Check the lead before creating anything, so a wrong Lead ID does not leave a contact behind.
  if (lead.value !== undefined) {
    const found = await http({ method: 'GET', url: `/api/v4/leads/${encodeURIComponent(lead.value)}` });
    // Kommo answers 204 with no body for a lead that does not exist.
    if (found.status === 204 || found.status === 404 || (found.ok && !found.body?.id)) {
      return bad(`Kommo could not find a lead with id ${lead.value} to link the contact to. No contact was created. Check the lead id.`);
    }
    if (!found.ok) return failure(found, `read lead ${lead.value} before creating the contact`);
  }

  const contact = {};
  if (!empty(input.name)) contact.name = String(input.name);
  if (!empty(input.first_name)) contact.first_name = String(input.first_name);
  if (!empty(input.last_name)) contact.last_name = String(input.last_name);
  if (owner.value !== undefined) contact.responsible_user_id = owner.value;
  const fields = [];
  if (!empty(input.email)) fields.push({ field_code: 'EMAIL', values: [{ value: String(input.email), enum_code: 'WORK' }] });
  if (!empty(input.phone)) fields.push({ field_code: 'PHONE', values: [{ value: String(input.phone), enum_code: 'WORK' }] });
  if (fields.length) contact.custom_fields_values = fields;
  const embedded = {};
  const tags = empty(input.tags) ? [] : String(input.tags).split(',').map((t) => t.trim()).filter(Boolean);
  if (tags.length) embedded.tags = tags.map((name) => ({ name }));
  if (company.value !== undefined) embedded.companies = [{ id: company.value }];
  if (Object.keys(embedded).length) contact._embedded = embedded;

  const res = await http({ method: 'POST', url: '/api/v4/contacts', body: [contact] });
  if (!res.ok) return failure(res, 'create the contact');
  const id = res.body?._embedded?.contacts?.[0]?.id;
  if (!id) return failure(res, 'create the contact');

  if (lead.value !== undefined) {
    let link;
    try {
      link = await http({
        method: 'POST',
        url: `/api/v4/contacts/${encodeURIComponent(id)}/link`,
        body: [{ to_entity_id: lead.value, to_entity_type: 'leads' }],
      });
    } catch (e) {
      // The link call never got an answer. The contact exists, so still report its id.
      link = { ok: false, status: 502, headers: {}, body: null };
    }
    if (!link.ok) {
      // The contact already exists. Say so in every link failure, with its id, so a retry does not create a duplicate.
      const failed = failure(link, `link the new contact ${id} to lead ${lead.value}`,
        `Kommo could not find a lead with id ${lead.value} to link the contact to. Check the lead id.`);
      failed.body.message = `Kommo created contact ${id}, but linking it to lead ${lead.value} failed. Do not run Create Contact again: link contact ${id} to the lead in Kommo. ${failed.body.message}`;
      failed.body.id = id;
      return failed;
    }
  }

  const read = await http({ method: 'GET', url: `/api/v4/contacts/${encodeURIComponent(id)}`, query: { with: 'leads' } });
  if (!read.ok) return okJson({ id, read_back_complete: false });
  const c = read.body ?? {};
  return okJson({ ...c, read_back_complete: true, email: firstValue(c, 'EMAIL'), phone: firstValue(c, 'PHONE') });
}
