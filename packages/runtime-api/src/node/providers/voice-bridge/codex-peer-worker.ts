import path from 'node:path';
import { answerNativeCodexOffer, type CodexVoicePeer } from './codex-peer-native';
let peer: CodexVoicePeer | undefined, starting = false, closed = false, pending = 0;
const stop = () => { if (closed) return; closed = true; peer?.close(); process.exit(0); };
const send = (message: object) => {
  if (closed || !process.connected) { stop(); return; }
  const bytes = Buffer.byteLength(JSON.stringify(message));
  if (pending + bytes > 4 * 1024 * 1024) { stop(); return; }
  pending += bytes;
  process.send!(message, error => { pending -= bytes; if (error) stop(); });
};
process.on('disconnect', stop); process.on('SIGTERM', stop);
process.on('message', async (message: any) => {
  if (closed) return;
  try {
    if (message?.type === 'close') { stop(); return; }
    if (message?.type === 'offer' && !starting) {
      if (typeof message.rtcModulePath !== 'string' || !path.isAbsolute(message.rtcModulePath)) throw Error('Original media dependency required');
      starting = true;
      peer = await answerNativeCodexOffer(message.sdp, {
        onPcm(pcm, rate) { send({ type: 'pcm', pcm: pcm.toString('base64'), rate }); },
        onMessage(message) { send({ type: 'message', message }); }, onClose: stop,
      }, { iceServers: message.iceServers, rtcModulePath: message.rtcModulePath });
      if (closed) { peer.close(); return; }
      send({ type: 'answer', sdp: peer.sdp });
    } else if (message?.type === 'audio' && typeof message.pcm === 'string' && message.pcm.length <= 2 * 1024 * 1024)
      peer?.sendAudio(Buffer.from(message.pcm, 'base64'), message.rate);
    else if (message?.type === 'event') peer?.sendEvent(message.event);
    else stop();
  } catch { send({ type: 'error' }); stop(); }
});
