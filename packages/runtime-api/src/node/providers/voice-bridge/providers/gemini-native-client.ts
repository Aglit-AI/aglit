import { randomUUID } from 'node:crypto';
import { createWebChannelTransport, FetchXmlHttpFactory, WebChannel } from '@firebase/webchannel-wrapper/webchannel-blob';

/** Origin and RPC observed in Google's shipped consumer LiveSessionEngine.
 * This is not the API-key GenerativeService.BidiGenerateContent endpoint. */
export const GEMINI_CONSUMER_VOICE_URL = 'https://autopush-webchannel-oxygen-googleapis.pa.sandbox.google.com/$rpc/gdm.geminiapp.hydrofoil.OxygenService/ProcessSession';
export type GeminiNativeAudio = { encoding: 'pcm16' | 'ogg_opus'; sampleRate: number; bytes: Buffer };
export type GeminiNativeVoiceOptions = {
  /** Original-device authenticated fetch. It must not log headers or URLs with session IDs. */
  fetch: typeof fetch;
  signal?: AbortSignal;
  language?: string;
  timezone?: string;
  onAudio(audio: GeminiNativeAudio): void;
  onTranscript?(role: 'user' | 'assistant', text: string): void;
  onEvent?(event: 'ready' | 'audio_end' | 'audio_reset'): void;
  onError?(error: Error): void;
  onClose?(): void;
  /** Controlled transport substitution for protocol regression tests. */
  createChannel?: typeof createWebChannelTransport;
};
const limit = 2 * 1024 * 1024;
export function createGeminiNativeVoiceClient(options: GeminiNativeVoiceOptions) {
  if (options.signal?.aborted) throw Error('Gemini native voice cancelled');
  let closed = false, initialized = false, sequence = 1, encoding: GeminiNativeAudio['encoding'] | undefined, sampleRate = 24000;
  const sessionStarted = Date.now();
  let pendingBytes = 0;
  const inflight = new Map<string, number>();
  let resolveReady!: () => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  void ready.catch(() => {});
  const nativeFetch: typeof fetch = async (input, init) => {
    let request: Request;
    try { request = new Request(input, init); } catch { fail('Gemini native request construction failed'); throw Error('Gemini native request construction failed'); }
    const url = new URL(request.url);
    const expected = new URL(GEMINI_CONSUMER_VOICE_URL);
    if (url.origin !== expected.origin || url.pathname !== expected.pathname) { fail('Gemini native origin changed'); throw Error('Gemini native origin changed'); }
    // Oxygen has no application inputAck message. Release only the input IDs
    // carried by a successfully completed WebChannel forward request.
    const submitted: string[] = [];
    if (request.method === 'POST' && request.body) {
      const body = await request.clone().text();
      if (body.length > 16 * limit) { fail('Gemini native request construction failed'); throw Error('Gemini native request construction failed'); }
      for (const [key, value] of new URLSearchParams(body)) if (/^req[0-9]+___data__$/.test(key)) {
        try { const id = JSON.parse(value)?.input?.sessionInputSequenceNumber; if (typeof id === 'string' && inflight.has(id)) submitted.push(id); } catch {}
      }
    }
    const acknowledge = () => { for (const id of submitted) { const size = inflight.get(id); if (size !== undefined) { pendingBytes -= size; inflight.delete(id); } } };
    let result: Response;
    try { result = await options.fetch(new Request(request, { redirect: 'error',
      signal: options.signal ? AbortSignal.any([request.signal, options.signal]) : request.signal })); }
    catch { fail('Gemini native authenticated request failed'); throw Error('Gemini native authenticated request failed'); }
    if (!result.ok) fail('Gemini native voice HTTP ' + result.status);
    if (!result.ok || !submitted.length) return result;
    if (!result.body) { acknowledge(); return result; }
    const reader = result.body.getReader();
    return new Response(new ReadableStream({
      async pull(controller) {
        try { const chunk = await reader.read(); if (chunk.done) { acknowledge(); controller.close(); } else controller.enqueue(chunk.value); }
        catch { controller.error(Error('Gemini native forward request failed')); fail('Gemini native authenticated request failed'); }
      },
      cancel: reason => reader.cancel(reason),
    }), { status: result.status, statusText: result.statusText, headers: result.headers });
  };
  const channel = (options.createChannel ?? createWebChannelTransport)().createWebChannel(GEMINI_CONSUMER_VOICE_URL, {
    sendRawJson: true, supportsCrossDomainXhr: true, httpSessionIdParam: 'gsessionid', messageContentType: 'application/json',
    // The pinned Closure wrapper accepts its fetch context as Sb; no global fetch patch.
    xmlHttpFactory: new FetchXmlHttpFactory({ Sb: { fetch: nativeFetch } }),
    internalChannelParams: { forwardChannelRequestTimeoutMs: 10000, ...{ failFast: true, forwardChannelMaxRetries: 0 } },
  });
  const end = () => {
    if (closed) return;
    closed = true; inflight.clear(); pendingBytes = 0; clearTimeout(deadline); options.signal?.removeEventListener('abort', close);
    if (!initialized) rejectReady(Error('Gemini native voice closed before initialization'));
    options.onClose?.();
  };
  const close = () => { if (closed) return; try { channel.close(); } finally { end(); } };
  const fail = (message: string) => { if (!closed) { try { options.onError?.(Error(message)); } finally { close(); } } };
  const send = (input: Record<string, unknown>) => {
    if (closed || !initialized) throw Error('Gemini native voice is not ready');
    const id = String(sequence++), frame = { input: { sessionInputSequenceNumber: id, ...input } }, size = Buffer.byteLength(JSON.stringify(frame));
    if (size > limit || pendingBytes + size > 4 * limit || inflight.size >= 4096) { fail('Gemini native voice backpressure limit'); throw Error('Gemini native voice backpressure limit'); }
    pendingBytes += size; inflight.set(id, size); channel.send(frame);
  };
  const deadline = setTimeout(() => fail('Gemini native voice initialization timed out'), 12000); deadline.unref?.();
  options.signal?.addEventListener('abort', close, { once: true });
  channel.listen(WebChannel.EventType.OPEN, () => {
    if (closed) return;
    channel.send({ initialRequest: {
      clientSessionTimeUsec: '0',
      requestMetadata: { languageCode: options.language ?? 'en-US', timeZone: { id: options.timezone ?? 'UTC' },
        clientCapabilities: { capabilities: ['LIVE_CHAT_HISTORY_PREVIOUS_TURN_MODIFICATION'] } },
      sessionStart: { sessionMetadata: { featureMode: 'FEATURE_MODE_UNSPECIFIED', conversationId: 'c_' + randomUUID().replace(/-/g, '').slice(0, 16) },
        sessionLoggingMetadata: { clientTurnId: randomUUID(), clientLiveSessionId: randomUUID() } },
    } });
    channel.send({ input: { sessionInputSequenceNumber: String(sequence++), micAudio: { configuration: { encoding: 'AUDIO_ENCODING_PCM16', sampleRateHz: 16000, channels: [{ mic: {} }] } } } });
  });
  channel.listen(WebChannel.EventType.ERROR, () => fail('Gemini native voice connection failed'));
  channel.listen(WebChannel.EventType.CLOSE, end);
  channel.listen(WebChannel.EventType.MESSAGE, (event: any) => {
    if (closed) return;
    try {
      for (const value of Array.isArray(event.data) ? event.data : [event.data]) {
        if (Buffer.byteLength(JSON.stringify(value)) > limit) throw Error('Frame too large');
        const frame = typeof value === 'string' ? JSON.parse(value) : value;
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw Error('Invalid frame');
        const data = frame.sessionResponse ?? frame;
        if (data.error || data.status?.code) { fail('Gemini rejected native voice'); return; }
        if (data.initialResponse && !initialized) {
          initialized = true; clearTimeout(deadline);
          resolveReady(); options.onEvent?.('ready');
        }
        if (data.ping && ['string', 'number'].includes(typeof data.ping.id)) channel.send({ pong: { id: data.ping.id } });
        if (data.disconnectConfirmed || data.reconnect) { close(); return; } // Never replay interrupted input.
        const output = data.output;
        if (!output) continue;
        const user = output.userTranscription?.completeUserTranscription?.text;
        if (typeof user === 'string') options.onTranscript?.('user', user);
        const audio = output.audioOutput;
        if (!audio) continue;
        if (audio.configuration) {
          const config = audio.configuration;
          encoding = config.encoding === 'AUDIO_ENCODING_PCM16' || config.encoding === 1 ? 'pcm16' :
            config.encoding === 'AUDIO_ENCODING_OGG_OPUS' || config.encoding === 2 ? 'ogg_opus' : undefined;
          if (!encoding) throw Error('Unsupported native audio encoding');
          sampleRate = config.sampleRateHz ?? 24000;
          if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) throw Error('Invalid rate');
        }
        if (audio.audioChunk?.audio) {
          const value = audio.audioChunk.audio;
          if (!encoding || typeof value !== 'string' || value.length > limit * 2 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw Error('Invalid audio');
          const bytes = Buffer.from(value, 'base64');
          if (bytes.length > limit || encoding === 'pcm16' && bytes.length % 2) throw Error('Invalid audio');
          options.onAudio({ encoding, sampleRate, bytes });
        }
        const text = audio.tokenPlaybackMetadata?.tokenText;
        if (typeof text === 'string') options.onTranscript?.('assistant', text);
        if (audio.reset) options.onEvent?.('audio_reset');
        if (audio.silence) options.onEvent?.('audio_end');
      }
    } catch { fail('Invalid Gemini native voice response'); }
  });
  channel.open();
  return { ready, inputRate: 16000 as const,
    sendPcm(pcm: Buffer) { if (!pcm.length || pcm.length % 2 || pcm.length > limit) throw Error('Invalid Gemini input PCM'); send({ micAudio: { audioChunk: { audio: pcm.toString('base64'), clientSessionTimeUsec: String(Math.max(0, Date.now() - sessionStarted) * 1000) } } }); },
    sendText(text: string) { if (!text.trim()) throw Error('Gemini native voice text is empty'); send({ textInput: { text } }); },
    finishInput() { send({ micAudio: { endOfData: {} } }); },
    close,
  };
}
