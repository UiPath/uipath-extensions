async function execute(context) {
  const ID_PARAM = 'history_item_id';
  const id = context.request?.query?.[ID_PARAM];
  if (id === undefined || id === '') {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { message: `${ID_PARAM} is missing. Pass the id of the history item to read.` },
    };
  }
  return await intsvc.http({ method: 'GET', url: `/v1/history/${encodeURIComponent(id)}` });
}
