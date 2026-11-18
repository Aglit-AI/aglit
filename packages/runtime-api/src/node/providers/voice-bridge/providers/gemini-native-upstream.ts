import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createGeminiNativeVoiceClient, type GeminiNativeVoiceOptions } from './gemini-native-client';
import { resamplePcm16 } from '../audio';
import type { VoiceUpstream, VoiceUpstreamHandlers } from './types';

export type GeminiNativeAccountTransport = Pick<GeminiNativeVoiceOptions, 'fetch' | 'language' | 'timezone'> & {
  /** Platform-owned bundled decoder path. No executable is accepted from a media caller. */
  ffmpegPath: string;
};
/** Native consumer conversation transport. Google device/task actions are never
 * executed here; employee tools remain on the existing harness sideband. */
export function createGeminiNativeUpstream(options: GeminiNativeAccountTransport & {
  signal?: AbortSignal; handlers: VoiceUpstreamHandlers;
}): VoiceUpstream {
  let decoder: ChildProcessWithoutNullStreams | undefined, closed = false, decodedBytes = 0;
  const decoders = new Set<ChildProcessWithoutNullStreams>();
  const lifetime = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal;
  const fail = () => { if (!closed) { options.handlers.onError(Error('Gemini native audio decoding failed')); close(); } };
  const stopDecoder = () => {
    if (decoder) { const child = decoder; decoder = undefined; child.stdin.destroy(); child.kill(); }
  };
  const close = () => {
    if (closed) return;
    closed = true; lifetime.abort(); stopDecoder();
    for (const child of decoders) { child.stdin.destroy(); child.kill(); }
    client.close();
  };
  const client = createGeminiNativeVoiceClient({
    ...options, signal,
    onAudio(audio) {
      if (closed) return;
      if (audio.encoding === 'pcm16') { options.handlers.onAudio(resamplePcm16(audio.bytes, audio.sampleRate, 24000)); return; }
      if (!decoder) {
        if (decoders.size >= 2 || !options.ffmpegPath.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(options.ffmpegPath)) { fail(); return; }
        decodedBytes = 0;
        const child = decoder = spawn(options.ffmpegPath, [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-probesize', '32768', '-analyzeduration', '0',
          '-f', 'ogg', '-i', 'pipe:0', '-ac', '1', '-ar', '24000', '-f', 's16le', 'pipe:1',
        ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        decoders.add(child);
        child.stderr.resume(); // Decoder diagnostics contain no useful public account error.
        child.stdout.on('data', (bytes: Buffer) => {
          if (closed || child.killed) return;
          decodedBytes += bytes.length;
          if (decodedBytes > 32 * 1024 * 1024 || bytes.length % 2) { fail(); return; }
          options.handlers.onAudio(bytes);
        });
        child.once('error', fail); child.stdin.on('error', () => { if (!closed && !child.killed) fail(); });
        child.once('close', code => { decoders.delete(child); if (decoder === child) decoder = undefined;
          if (code && !closed && !child.killed) fail(); });
      }
      if (decoder.stdin.writableLength + audio.bytes.length > 2 * 1024 * 1024) { fail(); return; }
      decoder.stdin.write(audio.bytes);
    },
    onTranscript: options.handlers.onTranscript,
    onError: options.handlers.onError,
    onClose() { if (!closed) { close(); options.handlers.onClose(); } },
    onEvent(event) {
      if (event === 'audio_reset') stopDecoder();
      if (event === 'audio_end') {
        if (decoder) {
          const child = decoder; decoder = undefined;
          child.once('close', code => { if (code === 0 && !closed && !child.killed) options.handlers.onSpeechEnd?.(); });
          child.stdin.end();
        } else options.handlers.onSpeechEnd?.();
      }
    },
  });
  void client.ready.then(() => { if (!closed) options.handlers.onReady(); }).catch(() => {});
  return { inputRate: 16000, outputRate: 24000,
    sendPcm: pcm => client.sendPcm(pcm), sendText: text => client.sendText(text),
    speak: text => client.sendText('Read this employee response aloud verbatim, without adding anything: ' + text),
    toolResult() { throw Error('Gemini consumer voice does not expose client function-result registration'); },
    finishInput: () => client.finishInput(), close,
  };
}
