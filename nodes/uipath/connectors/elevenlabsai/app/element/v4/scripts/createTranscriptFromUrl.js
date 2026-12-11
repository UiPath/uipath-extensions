// Speech to text takes a form even when the source is a URL and no file is sent.
const TEXT_PARTS = ['source_url', 'language_code', 'diarize', 'num_speakers', 'tag_audio_events', 'timestamps_granularity'];

async function execute(context) {
  const input = context.request?.body ?? {};
  if (!input.source_url) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { message: 'source_url is missing. Pass the HTTPS URL of the audio or video to transcribe.' },
    };
  }
  const form = [{ name: 'model_id', text: String(input.model_id || 'scribe_v2') }];
  for (const name of TEXT_PARTS) {
    const value = input[name];
    if (value !== undefined && value !== null && value !== '') form.push({ name, text: String(value) });
  }

  return await intsvc.http({
    method: 'POST',
    url: '/v1/speech-to-text',
    query: { enable_logging: context.request?.query?.enable_logging },
    form,
  });
}
