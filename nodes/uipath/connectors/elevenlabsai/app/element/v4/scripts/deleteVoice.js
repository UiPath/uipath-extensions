async function execute(context) {
  const ID_PARAM = 'voice_id';
  const id = context.request?.query?.[ID_PARAM];
  if (id === undefined || id === '') {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { message: `${ID_PARAM} is missing. Pass the id of the voice to delete.` },
    };
  }
  return await intsvc.http({ method: 'DELETE', url: `/v1/voices/${encodeURIComponent(id)}` });
}
