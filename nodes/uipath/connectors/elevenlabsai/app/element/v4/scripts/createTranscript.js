// Speech to text takes a form. Every input but the file goes in as a text part.
const TEXT_PARTS = ['language_code', 'diarize', 'num_speakers', 'tag_audio_events', 'timestamps_granularity'];

async function execute(context) {
  const file = context.attachments?.file;
  if (!file) {
    return {
      ok: false,
      status: 400,
      headers: { 'content-type': 'application/json' },
      body: { message: 'No file was sent. Send the audio or video file in the "file" input.' },
    };
  }
  const input = context.request?.body ?? {};
  const form = [{ name: 'model_id', text: String(input.model_id || 'scribe_v2') }];
  for (const name of TEXT_PARTS) {
    const value = input[name];
    if (value !== undefined && value !== null && value !== '') form.push({ name, text: String(value) });
  }
  form.push({ name: 'file', attachment: file });

  return await intsvc.http({
    method: 'POST',
    url: '/v1/speech-to-text',
    query: { enable_logging: context.request?.query?.enable_logging },
    form,
  });
}
