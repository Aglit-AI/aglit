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
  const setup = new AbortController();
  const abort = () => close();
  let setupStage: 'account' | 'peer' | 'provider' = 'account';
  const startedAt = Date.now();
  const trace = (event: string) => {
    if (process.env.AGLIT_DEV_COMPUTER_USE_ROOT)
      process.stderr.write('[native-voice] ' + JSON.stringify({ event, provider: options.account.provider, elapsedMs: Date.now() - startedAt }) + '\n');
  };
  let heardInput = false;
  let rejectReady: (error: Error) => void = () => {};
  const close = () => {
    if (closed) return;
    closed = true; rejectReady(Error('Translated voice closed'));
    trace('closed');
    setup.abort();
    options.signal.removeEventListener('abort', abort);
    peer?.close(); voice?.close(); options.onClose();
  };
  options.signal.addEventListener('abort', abort, { once: true });
  try {
    options.signal.throwIfAborted();
    await options.account.assertCurrent();
    const authorization = options.account.openVoice ? '' : (await options.account.headers()).authorization;
    trace('account-ready');
    if (!options.account.openVoice && (!authorization || !['grok', 'gemini'].includes(options.account.provider ?? ''))) throw Error('Account has no translated voice endpoint');
    setup.signal.throwIfAborted();
    const pendingPeer = answerCodexOffer(options.sdp, {
      onPcm(pcm, rate) {
        if (!providerReady) return;
        if (!heardInput) { heardInput = true; trace('first-mic-frame'); }
        voice?.sendCapturedPcm(pcm, rate);
      },
      onMessage(raw) { voice?.fromHarness(raw); },
      onClose() { if (!closed) trace('peer-closed'); rejectReady(Object.assign(Error('Native media peer closed'), { code: 'PEER_CLOSED' })); close(); },
    }, { signal: setup.signal, nodeExecutable: options.nodeExecutable }).then(value => {
      if (closed) { value.close(); throw Error('Voice start was cancelled'); }
      peer = value;
      trace('peer-ready');
      return value;
    }).catch(error => {
      throw Object.assign(Error('Native media peer setup failed'), { stage: 'peer', cause: error });
    });
    void pendingPeer.catch(() => {});
    setupStage = 'provider';
    let resolveReady: () => void = () => {};
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    void ready.catch(() => {});
    const readyEvent = { type: 'session.updated', session: { voice: options.voice } };
    const handlers: TranslatedVoiceRequest['handlers'] = {
      onReady() {
        providerReady = true;
        trace('provider-ready');
        resolveReady();
      },
      onAudio(pcm) { if (voice) peer?.sendAudio(pcm, voice.outputRate); },
      onTranscript(role, text) {
        const event = { type: role === 'user' ? 'input_transcript.added' : 'output_transcript.added', item: { text } };
        peer?.sendEvent(event); options.sendToHarness(JSON.stringify(event));
      },
      onToolCall() {}, onError(error) { trace('provider-error'); rejectReady(error); close(); }, onClose() { if (!closed) trace('provider-closed'); rejectReady(Object.assign(Error('Native provider closed'), { code: 'PROVIDER_CLOSED' })); close(); },
    };
    if (options.account.openVoice) {
      let sideband: CodexSideband | undefined;
      const upstream = options.account.openVoice({ voice: options.voice, signal: setup.signal, handlers: {
        ...handlers, onToolCall(call) { sideband?.deliver(call); },
      } });
      sideband = new CodexSideband(upstream, options.sendToHarness);
      voice = { inputRate: upstream.inputRate, outputRate: upstream.outputRate,
        sendCapturedPcm: (pcm, rate) => upstream.sendPcm(resamplePcm16(pcm, rate, upstream.inputRate)),
        sendText: text => upstream.sendText(text), fromHarness: raw => sideband!.fromHarness(raw),
        finishInput: () => upstream.finishInput(), close: () => upstream.close(),
      };
    } else voice = connectTranslatedVoice(options.account.provider === 'grok' ? {
      provider: 'grok', authorization, voice: options.voice, signal: setup.signal, handlers,
      sendToHarness: options.sendToHarness,
    } : {
      provider: 'gemini', apiKey: authorization.replace(/^Bearer /, ''), voice: options.voice,
      signal: setup.signal, handlers, sendToHarness: options.sendToHarness,
    });
    if (closed) voice.close();
    const deadline = setTimeout(() => rejectReady(Error('Native provider startup timed out')), 12000);
    const providerReadyWithinDeadline = ready.finally(() => clearTimeout(deadline));
    const [answeredPeer] = await Promise.all([pendingPeer, providerReadyWithinDeadline]);
    await options.account.assertCurrent();
    if (closed || options.signal.aborted) throw Error('Voice start was cancelled');
    trace('answer-ready');
    answeredPeer.sendEvent(readyEvent);
    options.sendToHarness(JSON.stringify(readyEvent));
    return { sdp: answeredPeer.sdp, fromHarness(raw) { if (!closed) voice?.fromHarness(raw); }, close };
  } catch (error) {
    if (error instanceof Error && 'stage' in error && error.stage === 'peer') setupStage = 'peer';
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
      ['Gemini native voice initialization timed out', 'Native provider startup timed out'].includes(message) ? 'TIMEOUT' : undefined;
    throw Object.assign(Error('Native voice setup failed'), { code: 'NATIVE_VOICE_' + setupStage.toUpperCase() + '_' + (providerCode ?? 'UNAVAILABLE') });
  }
}
