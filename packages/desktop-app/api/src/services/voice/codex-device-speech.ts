import type { SpeechAudio } from '@aglit-ai/runtime-api/node/providers/voice-bridge/speech';

type Rpc = {
  request(method: string, params: Record<string, unknown>): Promise<any>;
  subscribe(listener: (message: any) => void): () => void;
};

/** Native Codex Voice currently provides conversational audio, not standalone TTS.
 * Its v3 client-delegation transport acknowledges speakable context without audio;
 * response creation requires a different delegation mode. Use shared local fallback
 * without starting a text turn, capturing a microphone or timing out a silent call.
 */
export async function synthesizeCodexDeviceSpeech(
  _rpc: Rpc, _text: string, _voice: string, signal: AbortSignal
): Promise<SpeechAudio> {
  signal.throwIfAborted();
  throw Error('Native account speech unavailable');
}
