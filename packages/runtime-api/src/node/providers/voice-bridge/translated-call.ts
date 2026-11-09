import { answerCodexOffer, type CodexVoicePeer } from './codex-peer';
import { connectTranslatedVoice, type TranslatedVoiceRequest } from './session';
import type { NativeVoiceAccount } from '../model-connection-service';

export type TranslatedVoiceCall = { sdp: string; fromHarness(raw: string): void; close(): void };
/** One original account, media peer and sideband. No credential crosses the media helper. */
export async function openTranslatedVoiceCall(options: {
  account: NativeVoiceAccount; sdp: string; voice: string; nodeExecutable?: string;
  signal: AbortSignal; sendToHarness(raw: string): void; onClose(): void;
}): Promise<TranslatedVoiceCall> {
  let peer: CodexVoicePeer | undefined;
  let voice: ReturnType<typeof connectTranslatedVoice> | undefined;
  let closed = false;
  let rejectReady: (error: Error) => void = () => {};
  const close = () => {
    if (closed) return;
    closed = true; rejectReady(Error('Translated voice closed'));
    peer?.close(); voice?.close(); options.onClose();
  };
  try {
    await options.account.assertCurrent();
    const headers = await options.account.headers();
    const authorization = headers.authorization;
    if (!authorization || !['grok', 'gemini'].includes(options.account.provider ?? '')) throw Error('Account has no translated voice endpoint');
    peer = await answerCodexOffer(options.sdp, {
      onPcm(pcm, rate) { voice?.sendCapturedPcm(pcm, rate); },
      onMessage(raw) { voice?.fromHarness(raw); }, onClose: close,
    }, { signal: options.signal, nodeExecutable: options.nodeExecutable });
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    void ready.catch(() => {});
    const handlers: TranslatedVoiceRequest['handlers'] = {
      onReady() {
        const event = { type: 'session.updated', session: { voice: options.voice } };
        peer?.sendEvent(event); options.sendToHarness(JSON.stringify(event)); resolveReady();
      },
      onAudio(pcm) { if (voice) peer?.sendAudio(pcm, voice.outputRate); },
      onTranscript(role, text) {
        const event = { type: role === 'user' ? 'input_transcript.added' : 'output_transcript.added', item: { text } };
        peer?.sendEvent(event); options.sendToHarness(JSON.stringify(event));
      },
      onToolCall() {}, onError() { close(); }, onClose: close,
    };
    voice = connectTranslatedVoice(options.account.provider === 'grok' ? {
      provider: 'grok', authorization, voice: options.voice, signal: options.signal, handlers,
      sendToHarness: options.sendToHarness,
    } : {
      provider: 'gemini', apiKey: authorization.replace(/^Bearer /, ''), voice: options.voice,
      signal: options.signal, handlers, sendToHarness: options.sendToHarness,
    });
    const deadline = setTimeout(close, 12000);
    try { await ready; } finally { clearTimeout(deadline); }
    await options.account.assertCurrent();
    if (closed || options.signal.aborted) throw Error('Voice start was cancelled');
    return { sdp: peer.sdp, fromHarness(raw) { if (!closed) voice?.fromHarness(raw); }, close };
  } catch (error) { close(); throw error; }
}
