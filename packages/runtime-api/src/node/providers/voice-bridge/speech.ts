import type { NativeVoiceAccount } from '../model-connection-service';
import { createXaiUpstream } from './providers/xai';
import { createGeminiUpstream } from './providers/gemini';
import type { VoiceUpstream, VoiceUpstreamHandlers } from './providers/types';

export type SpeechAudio = { pcm: Buffer; sampleRate: number };

/** One utterance through the exact account transport used by Voice. No microphone or tools. */
export async function synthesizeNativeVoiceSpeech(
  account: NativeVoiceAccount, text: string, voice: string, signal: AbortSignal
): Promise<SpeechAudio> {
  await account.assertCurrent();
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const combined = AbortSignal.any([signal, lifetime.signal]);
  let upstream: VoiceUpstream | undefined, bytes = 0, settled = false, sent = false;
  const chunks: Buffer[] = [];
  let ended = false, tail: ReturnType<typeof setTimeout> | undefined;
  const drain = () => {
    clearTimeout(tail);
    if (ended && bytes) tail = setTimeout(() => {
      if (settled || !upstream) return;
      settled = true; resolve({ pcm: Buffer.concat(chunks), sampleRate: upstream.outputRate });
    }, 500);
  };
  let resolve!: (audio: SpeechAudio) => void, reject!: (error: Error) => void;
  const result = new Promise<SpeechAudio>((yes, no) => { resolve = yes; reject = no; });
  void result.catch(() => {});
  const fail = () => { if (!settled) { settled = true; reject(Error('Selected voice provider could not synthesize speech')); } };
  const handlers: VoiceUpstreamHandlers = {
    onReady() {
      // Native adapters may signal readiness while their factory is returning.
      queueMicrotask(() => {
        if (!settled && !sent && upstream) { sent = true; upstream.speak(text); }
      });
    },
    onAudio(pcm) {
      if (settled) return;
      if (pcm.length % 2 || (bytes += pcm.length) > 32 * 1024 * 1024) { fail(); return; }
      chunks.push(Buffer.from(pcm)); drain();
    },
    onSpeechEnd() {
      if (settled) return;
      ended = true; drain();
    },
    onTranscript() {},
    onToolCall() { fail(); }, // Speech must never dispatch an employee request.
    onError: fail, onClose: fail,
  };
  const deadline = setTimeout(fail, 60_000);
  combined.addEventListener('abort', fail, { once: true });
  const revocation = setInterval(() => { void account.assertCurrent().catch(fail); }, 1000);
  try {
    if (account.openVoice) upstream = account.openVoice({ voice, signal: combined, handlers });
    else {
      const authorization = (await account.headers()).authorization;
      combined.throwIfAborted();
      if (account.provider === 'grok') upstream = createXaiUpstream({ authorization, voice, signal: combined, handlers });
      else if (account.provider === 'gemini') upstream = createGeminiUpstream({
        apiKey: authorization.replace(/^Bearer /, ''), voice, signal: combined, handlers,
      });
      else throw Error('Selected account has no native speech transport');
    }
    const audio = await result;
    await account.assertCurrent();
    signal.throwIfAborted();
    return audio;
  } finally {
    settled = true; clearTimeout(deadline); clearTimeout(tail); clearInterval(revocation);
    combined.removeEventListener('abort', fail);
    lifetime.abort(); upstream?.close();
  }
}

export function speechWav({ pcm, sampleRate }: SpeechAudio): Buffer {
  if (!pcm.length || pcm.length % 2 || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000)
    throw Error('Invalid synthesized PCM audio');
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
