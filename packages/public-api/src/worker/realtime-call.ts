/** The OAuth realtime offer is created by the authenticated, allowlisted model gateway. */
export const CODEX_REALTIME_PATH =
  '/backend-api/wham/realtime/calls?intent=quicksilver&architecture=avas';

export function createRealtimeCallBody(
  body: unknown,
  supportedVoices: readonly string[] = ['sol']
): ArrayBuffer {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('A WebRTC offer is required.');
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some(key => key !== 'sdp' && key !== 'voice')) {
    throw new Error('Only a WebRTC offer and supported voice preference can be supplied.');
  }
  const voice = record.voice === undefined ? 'sol' : record.voice;
  if (typeof voice !== 'string' || !supportedVoices.includes(voice)) {
    throw new Error('A supported realtime voice is required.');
  }
  if (
    typeof record.sdp !== 'string' ||
    record.sdp.length > 65_536 ||
    !record.sdp.startsWith('v=0') ||
    !/^m=audio /m.test(record.sdp)
  ) {
    throw new Error('A valid audio WebRTC offer is required.');
  }
  return new TextEncoder().encode(
    JSON.stringify({
      sdp: record.sdp,
      session: {
        model: 'gpt-live-1-codex',
        audio: { output: { voice } },
        delegation: { type: 'client' },
        instructions: [
          'You are the voice transport for Aglit. The connected Aglit employee performs all work.',
          'Delegate every user request to the client immediately using the user’s exact words.',
          'Never answer from your own knowledge, claim task completion, run tools, or approve actions.',
          'Remain silent while work is running. Do not greet, narrate progress, or invent replies.',
          'Only read the text in client speakable context: explicit Speak actions, final replies, and approval requests.',
          'Read that text naturally and faithfully, without adding a preamble or repeating it.',
          'A spoken request to approve is still delegated to the client; never claim permission yourself.',
        ].join('\n'),
      },
    })
  ).buffer;
}
