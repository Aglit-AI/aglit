import type { VoiceUpstreamHandlers } from './providers/types';
import { createHash } from 'node:crypto';
import { mountLocalModelConnection } from '../local-model-connections';
import type { LocalModelConnection } from '../model-connection-service';
import { createClaudeNativeUpstream, type ClaudeNativeAccountTransport } from './providers/claude-native-upstream';
import { createGeminiNativeUpstream, type GeminiNativeAccountTransport } from './providers/gemini-native-upstream';

export type NativeConsumerSession = { ownerId: string; accountId: string; revision: string } & (
  | { provider: 'claude'; transport: ClaudeNativeAccountTransport }
  | { provider: 'gemini'; transport: GeminiNativeAccountTransport }
);
/** Native account-setup boundary. The caller supplies an already authorized
 * original-device session reader, never credentials from a renderer/request.
 * A voice-only free account advertises no text models or inference credential. */
export async function mountNativeConsumerVoiceAccount(options: {
  ownerId: string; accountId: string; provider: 'claude' | 'gemini'; name: string;
  signal: AbortSignal; assertOwner(): Promise<unknown>;
  readSession(): Promise<NativeConsumerSession>;
}) {
  const read = async () => {
    options.signal.throwIfAborted(); await options.assertOwner();
    const session = await options.readSession(); await options.assertOwner(); options.signal.throwIfAborted();
    if (session.ownerId !== options.ownerId || session.accountId !== options.accountId || session.provider !== options.provider ||
        !session.revision || session.revision.length > 256) throw Error('Original consumer voice session changed');
    return session;
  };
  const id = 'local:voice:' + options.provider + ':' + createHash('sha256')
    .update(JSON.stringify([options.ownerId, options.accountId])).digest('hex').slice(0, 32);
  const open = (session: NativeConsumerSession, args: { voice: string; signal: AbortSignal; handlers: VoiceUpstreamHandlers }) =>
    session.provider === 'claude' ? createClaudeNativeUpstream({ ...session.transport, ...args }) :
      createGeminiNativeUpstream({ ...session.transport, signal: args.signal, handlers: args.handlers });
  let probedRevision = '', probeResult: Promise<boolean> | undefined, retryProbeAfter = 0;
  const probe = (session: NativeConsumerSession) => {
    if (probedRevision === session.revision && probeResult) return probeResult;
    if (Date.now() < retryProbeAfter) return Promise.resolve(false);
    probedRevision = session.revision;
    const result = probeResult = new Promise<boolean>(resolve => {
      let upstream: ReturnType<typeof createClaudeNativeUpstream> | undefined, settled = false;
      const finish = (ok: boolean) => { if (settled) return; settled = true; clearTimeout(timer); upstream?.close(); if (!ok) { retryProbeAfter = Date.now() + 30000; } else retryProbeAfter = 0; resolve(ok); };
      const timer = setTimeout(() => finish(false), 12000);
      try { upstream = open(session, { voice: session.provider === 'claude' ? 'buttery' : '', signal: options.signal,
        handlers: { onReady: () => finish(true), onError: () => finish(false), onClose: () => finish(false),
          onAudio() {}, onTranscript() {}, onToolCall() {} } }); if (settled) upstream.close();
      } catch { finish(false); }
    });
    void result.then(ok => { if (!ok && probeResult === result) probeResult = undefined; });
    return result;
  };
  const first = await read();
  if (!await probe(first)) throw Error('Original consumer account did not initialize native voice');
  let lastFailure = '';
  const readConnection = async (): Promise<LocalModelConnection> => {
    const base = { id, name: options.name, kind: 'local' as const, models: [],
      async dispatch(): Promise<never> { throw Error('Consumer voice account has no text inference endpoint'); } };
    let session: NativeConsumerSession;
    let stage = 'session';
    try { session = await read(); stage = 'initialization'; if (!await probe(session)) throw Error('Voice unavailable'); } catch (error) {
      const http = error instanceof Error ? /account verification rejected \(HTTP ([0-9]{3})/.exec(error.message)?.[1] : undefined;
      const failure = stage + ':' + (http ?? 'unavailable');
      if (lastFailure !== failure) { lastFailure = failure; console.error('[native-voice-account] unavailable', { provider: options.provider, stage, http }); }
      return { ...base, available: false, native_voice: false };
    }
    lastFailure = '';
    return { ...base, available: true, native_voice: true, accountRevision: session.revision,
      async readNativeVoice() {
        const current = await read();
        return { ownerId: options.ownerId, provider: current.provider, accountId: current.accountId, revision: current.revision, voice: current.provider === 'claude' ? 'buttery' : 'default',
          open(args) { return open(current, { ...args, signal: AbortSignal.any([args.signal, options.signal]), voice: current.provider === 'claude' ? 'buttery' : 'default' }); } };
      } };
  };
  const unmount = mountLocalModelConnection(options.ownerId, id, readConnection, options.signal);
  return { connectionId: id, close: unmount };
}
