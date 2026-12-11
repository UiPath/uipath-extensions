async function execute(context) {
  const { voice_id: voiceId, output_format, enable_logging } = context.request?.query ?? {};
  const body = context.request?.body ?? {};
  const missing = !voiceId
    ? 'voice_id is missing. Pick the voice to speak with.'
    : !body.text
      ? 'text is missing. Pass the text to convert into speech.'
      : '';
  if (missing) {
    return { ok: false, status: 400, headers: { 'content-type': 'application/json' }, body: { message: missing } };
  }
  return await intsvc.http({
    method: 'POST',
    url: `/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps`,
    query: { output_format, enable_logging },
    body,
  });
}
