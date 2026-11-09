import { answerCodexOffer, type CodexVoicePeer } from './codex-peer';
import { connectTranslatedVoice, type TranslatedVoiceRequest } from './session';
import { CodexSideband } from './codex-sideband';
import { resamplePcm16 } from './audio';
import type { NativeVoiceAccount } from '../model-connection-service';

export type TranslatedVoiceCall = { sdp: string; fromHarness(raw: string): void; close(): void };
/** One original account, media peer and sideband. No credential crosses the media helper. */
export async function openTranslatedVoiceCall(options: {
  account: NativeVoiceAccount; sdp: string; voice: string; nodeExecutable?: string;
  signal: AbortSignal; sendToHarness(raw: string): void; onClose(): void;
}): Promise<TranslatedVoiceCall> {
  let peer: CodexVoicePeer | undefined;
  let voice: ReturnType<typeof connectTranslatedVoice> | undefined;
  let closed = false, providerReady = false;
  let setupStage: 'account' | 'peer' | 'provider' = 'account';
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
    if (!options.account.openVoice && (!authorization || !['grok', 'gemini'].includes(options.account.provider ?? ''))) throw Error('Account has no translated voice endpoint');
    setupStage = 'peer';
    peer = await answerCodexOffer(options.sdp, {
      onPcm(pcm, rate) { if (providerReady) voice?.sendCapturedPcm(pcm, rate); },
      onMessage(raw) { voice?.fromHarness(raw); }, onClose() { rejectReady(Object.assign(Error('Native media peer closed'), { code: 'PEER_CLOSED' })); close(); },
    }, { signal: options.signal, nodeExecutable: options.nodeExecutable });
    setupStage = 'provider';
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    void ready.catch(() => {});
    const handlers: TranslatedVoiceRequest['handlers'] = {
      onReady() {
        providerReady = true;
        const event = { type: 'session.updated', session: { voice: options.voice } };
        peer?.sendEvent(event); options.sendToHarness(JSON.stringify(event)); resolveReady();
      },
      onAudio(pcm) { if (voice) peer?.sendAudio(pcm, voice.outputRate); },
      onTranscript(role, text) {
        const event = { type: role === 'user' ? 'input_transcript.added' : 'output_transcript.added', item: { text } };
        peer?.sendEvent(event); options.sendToHarness(JSON.stringify(event));
      },
      onToolCall() {}, onError(error) { rejectReady(error); close(); }, onClose() { rejectReady(Object.assign(Error('Native provider closed'), { code: 'PROVIDER_CLOSED' })); close(); },
    };
    if (options.account.openVoice) {
      let sideband: CodexSideband | undefined;
      const upstream = options.account.openVoice({ voice: options.voice, signal: options.signal, handlers: {
        ...handlers, onToolCall(call) { sideband?.deliver(call); },
      } });
      sideband = new CodexSideband(upstream, options.sendToHarness);
      voice = { inputRate: upstream.inputRate, outputRate: upstream.outputRate,
        sendCapturedPcm: (pcm, rate) => upstream.sendPcm(resamplePcm16(pcm, rate, upstream.inputRate)),
        sendText: text => upstream.sendText(text), fromHarness: raw => sideband!.fromHarness(raw),
        finishInput: () => upstream.finishInput(), close: () => upstream.close(),
      };
    } else voice = connectTranslatedVoice(options.account.provider === 'grok' ? {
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
  } catch (error) {
    close();
    const message = error instanceof Error ? error.message : '';
    // Diagnostic frames contain only internal file basenames and line numbers.
    // Never log provider messages, URLs, request headers or account material.
    const frames = error instanceof Error ? error.stack?.split('\n').slice(1, 6).map(line => line.match(/([a-zA-Z0-9_-]+\.(?:js|ts)):(\d+):(\d+)/)?.[0]).filter(Boolean) : [];
    console.error('[native-voice] setup failed', { stage: setupStage, kind: error instanceof TypeError ? 'TypeError' : error instanceof ReferenceError ? 'ReferenceError' : 'Error', frames });
    const httpStatus = /^Gemini native voice HTTP (\d{3})$/.exec(message)?.[1];
    const providerCode = setupStage !== 'provider' ? undefined :
      httpStatus ? 'HTTP_' + httpStatus :
      message === 'Gemini native authenticated request failed' ? 'REQUEST_FAILED' :
      message === 'Gemini native voice connection failed' ? 'CONNECTION_FAILED' :
      message === 'Gemini native voice initialization timed out' ? 'TIMEOUT' : undefined;
    throw Object.assign(Error('Native voice setup failed'), { code: 'NATIVE_VOICE_' + setupStage.toUpperCase() + '_' + (providerCode ?? 'UNAVAILABLE') });
  }
}
