import { fork, type ForkOptions } from 'node:child_process';
import path from 'node:path';
import type { CodexVoicePeer, CodexVoicePeerHandlers } from './codex-peer-native';
export type { CodexVoicePeer, CodexVoicePeerHandlers } from './codex-peer-native';

/** Native WebRTC runs outside the account/runtime process. Its IPC carries bounded
 * audio/control only; account credentials and provider sockets remain in the owner. */
export async function answerCodexOffer(sdp: string, handlers: CodexVoicePeerHandlers,
  options: { signal?: AbortSignal; iceServers?: RTCIceServer[]; nodeExecutable?: string } = {}): Promise<CodexVoicePeer> {
  if (typeof sdp !== 'string' || sdp.length > 65536 || !sdp.startsWith('v=0') || !/^m=audio /m.test(sdp))
    throw Error('Invalid native call');
  if (options.signal?.aborted) throw Error('Voice start was cancelled');
  if ((process as NodeJS.Process & { type?: string }).type && !options.nodeExecutable)
    throw Error('Original host Node executable required for voice');
  // Resolve from the admitted parent installation; the credential-free child
  // may live in a generated directory without a node_modules ancestor.
  const rtcModulePath = require.resolve('@roamhq/wrtc');
  const source = __filename.endsWith('.ts');
  const child = fork(path.join(__dirname, 'codex-peer-worker.' + (source ? 'ts' : 'js')), [], {
    execPath: options.nodeExecutable ?? process.execPath,
    execArgv: source ? ['--import', require.resolve('tsx')] : [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
    env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
  } as ForkOptions & { windowsHide: boolean });
  let closed = false, pendingBytes = 0;
  let rejectStart: (error: Error) => void = () => {};
  let shutdown: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    if (closed) return;
    closed = true; clearTimeout(deadline);
    options.signal?.removeEventListener('abort', close);
    rejectStart(Error('Voice peer closed'));
    if (child.connected) child.send({ type: 'close' }, () => {});
    shutdown = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 2000);
    shutdown.unref(); handlers.onClose();
  };
  const send = (message: unknown) => {
    if (closed || !child.connected) return;
    const size = Buffer.byteLength(JSON.stringify(message));
    if (pendingBytes + size > 4 * 1024 * 1024) { close(); return; }
    pendingBytes += size;
    child.send(message as object, error => { pendingBytes -= size; if (error) close(); });
  };
  const deadline = setTimeout(close, 12000);
  options.signal?.addEventListener('abort', close, { once: true });
  child.once('error', close);
  child.once('exit', () => { clearTimeout(shutdown); close(); clearTimeout(shutdown); });
  return new Promise<CodexVoicePeer>((resolve, reject) => {
    rejectStart = reject;
    child.on('message', (message: any) => {
      if (closed) return;
      if (message?.type === 'answer' && typeof message.sdp === 'string' && message.sdp.length <= 65536 && message.sdp.startsWith('v=0')) {
        clearTimeout(deadline);
        resolve({ sdp: message.sdp,
          sendAudio(pcm, rate) { if (pcm.length > 1024 * 1024) { close(); return; } send({ type: 'audio', pcm: pcm.toString('base64'), rate }); },
          sendEvent(event) { send({ type: 'event', event }); }, close });
      } else if (message?.type === 'pcm' && typeof message.pcm === 'string' && message.pcm.length <= 2 * 1024 * 1024) {
        try { handlers.onPcm(Buffer.from(message.pcm, 'base64'), message.rate); } catch { close(); }
      } else if (message?.type === 'message' && typeof message.message === 'string' && message.message.length <= 1024 * 1024) {
        try { handlers.onMessage(message.message); } catch { close(); }
      } else if (message?.type === 'closed' || message?.type === 'error') close();
    });
    send({ type: 'offer', sdp, iceServers: options.iceServers, rtcModulePath });
    if (options.signal?.aborted) close();
  });
}
