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

// Create Task: POST /api/v4/tasks (array body), then read the task back.
const ENTITY_TYPES = ['leads', 'contacts', 'companies', 'customers'];

async function execute(context) {
  const input = context.request?.body ?? {};
  if (empty(input.text)) return bad('Text is missing. Enter what the task is about.');
  if (empty(input.complete_till)) return bad('Due date is missing. Enter when the task is due, for example 2026-12-31T17:00:00Z.');
  const due = unixInput(input.complete_till, 'Due date');
  const entity = intInput(input.entity_id, 'Entity ID');
  const owner = intInput(input.responsible_user_id, 'Responsible user');
  const type = intInput(input.task_type_id, 'Task type');
  const duration = intInput(input.duration, 'Duration');
  const firstError = [due, entity, owner, type, duration].find((x) => x.error);
  if (firstError) return bad(firstError.error);

  const entityType = empty(input.entity_type) ? undefined : String(input.entity_type);
  if (entityType !== undefined && !ENTITY_TYPES.includes(entityType)) {
    return bad(`Entity type '${entityType}' is not supported. Use one of: ${ENTITY_TYPES.join(', ')}.`);
  }
  if ((entityType === undefined) !== (entity.value === undefined)) {
    return bad('Entity type and Entity ID go together. Fill in both to attach the task to a record, or neither.');
  }

  const task = { text: String(input.text), complete_till: due.value, task_type_id: type.value ?? 1 };
  if (entityType !== undefined) {
    task.entity_type = entityType;
    task.entity_id = entity.value;
  }
  if (owner.value !== undefined) task.responsible_user_id = owner.value;
  if (duration.value !== undefined) task.duration = duration.value;

  const res = await http({ method: 'POST', url: '/api/v4/tasks', body: [task] });
  if (!res.ok) return failure(res, 'create the task');
  const id = res.body?._embedded?.tasks?.[0]?.id;
  if (!id) return failure(res, 'create the task');

  const read = await http({ method: 'GET', url: `/api/v4/tasks/${encodeURIComponent(id)}` });
  if (!read.ok) return okJson({ id, read_back_complete: false });
  const t = read.body ?? {};
  // Due date goes back as ISO 8601, the same form as the input.
  return okJson({ ...t, read_back_complete: true, complete_till: typeof t.complete_till === 'number' ? new Date(t.complete_till * 1000).toISOString() : t.complete_till });
}
