import type { SpeechAudio } from '@aglit-ai/runtime-api/node/providers/voice-bridge/speech';

type Rpc = {
  request(method: string, params: Record<string, unknown>): Promise<any>;
  subscribe(listener: (message: any) => void): () => void;
};

/** Uses the admitted owner's native realtime protocol, without starting a text turn. */
export async function synthesizeCodexDeviceSpeech(
  rpc: Rpc, text: string, voice: string, signal: AbortSignal
): Promise<SpeechAudio> {
  signal.throwIfAborted();
  let threadId: string | undefined, settled = false, bytes = 0, rate = 0;
  let completed = false, tail: ReturnType<typeof setTimeout> | undefined;
  const chunks: Buffer[] = [];
  let resolve!: (value: SpeechAudio) => void, reject!: (error: Error) => void;
  const result = new Promise<SpeechAudio>((yes, no) => { resolve = yes; reject = no; });
  void result.catch(() => {});
  const fail = () => { if (!settled) { settled = true; reject(Error('Native account speech unavailable')); } };
  const drain = () => {
    clearTimeout(tail);
    if (completed && bytes) tail = setTimeout(() => {
      if (!settled) { settled = true; resolve({ pcm: Buffer.concat(chunks), sampleRate: rate }); }
    }, 500);
  };
  const unsubscribe = rpc.subscribe(message => {
    if (!threadId || message.params?.threadId !== threadId || settled) return;
    const { method, params } = message;
    if (method === 'thread/realtime/outputAudio/delta') {
      const audio = params.audio;
      if (typeof audio?.data !== 'string' || audio.data.length > 2 * 1024 * 1024 ||
          audio.numChannels !== 1 || !Number.isInteger(audio.sampleRate) ||
          audio.sampleRate < 8000 || audio.sampleRate > 48000 || rate && rate !== audio.sampleRate) { fail(); return; }
      const pcm = Buffer.from(audio.data, 'base64');
      if (pcm.length % 2 || (bytes += pcm.length) > 32 * 1024 * 1024) { fail(); return; }
      rate = audio.sampleRate; chunks.push(pcm); drain();
    } else if (method === 'thread/realtime/item/completed' &&
        params.item?.type === 'transcriptSegment' && params.item.role === 'assistant' ||
        method === 'thread/realtime/transcript/done' && params.role === 'assistant') {
      completed = true; drain();
    } else if (method === 'thread/realtime/error' || method === 'thread/realtime/closed') fail();
  });
  const deadline = setTimeout(fail, 60_000);
  signal.addEventListener('abort', fail, { once: true });
  try {
    const started = await rpc.request('thread/start', {
      ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only', dynamicTools: [],
      baseInstructions: 'Read the supplied speech aloud verbatim. Do not execute tools.',
    });
    threadId = started?.thread?.id;
    if (!threadId) throw Error('Native speech thread unavailable');
    signal.throwIfAborted();
    await rpc.request('thread/realtime/start', {
      threadId, transport: { type: 'websocket' }, outputModality: 'audio',
      version: 'v3', voice, includeStartupContext: false, clientManagedHandoffs: true,
      delegationAckFiller: false,
    });
    signal.throwIfAborted();
    await rpc.request('thread/realtime/appendSpeech', { threadId, text });
    return await result;
  } finally {
    settled = true; clearTimeout(deadline); clearTimeout(tail); unsubscribe();
    signal.removeEventListener('abort', fail);
    if (threadId) {
      await rpc.request('thread/realtime/stop', { threadId }).catch(() => {});
      await rpc.request('thread/unsubscribe', { threadId }).catch(() => {});
    }
  }
}
