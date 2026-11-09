import { resamplePcm16 } from './audio';
import { CodexSideband } from './codex-sideband';
import { createClaudeNativeUpstream, type ClaudeNativeAccountTransport } from './providers/claude-native-upstream';
import { createGeminiNativeUpstream, type GeminiNativeAccountTransport } from './providers/gemini-native-upstream';
import { createGeminiUpstream } from './providers/gemini';
import type { VoiceUpstream, VoiceUpstreamHandlers } from './providers/types';
import { createXaiUpstream } from './providers/xai';

export type TranslatedVoiceProvider = 'grok' | 'xai' | 'gemini' | 'claude';

export type TranslatedVoiceRequest = {
  signal?: AbortSignal;
  handlers: VoiceUpstreamHandlers;
  sendToHarness(json: string): void;
} & (
  | { provider: 'grok' | 'xai'; authorization: string; voice?: string; voiceGender?: 'feminine' | 'masculine'; url?: string }
  | { provider: 'gemini'; apiKey: string; voice?: string; url?: string }
  | { provider: 'gemini'; account: GeminiNativeAccountTransport }
  | { provider: 'claude'; account: ClaudeNativeAccountTransport; voice?: string; model?: string }
);

/**
 * Absent or openai keeps the ChatGPT byte-forward. A translated provider cannot
 * return SDP until a broker-owned WebRTC peer exists, so the offer is refused.
 */
export function translatedOfferResponse(provider: 'openai' | TranslatedVoiceProvider | undefined, sdp: string): { status: number; error: string } | null {
  if (!provider || provider === 'openai') return null;
  if (provider !== 'grok' && provider !== 'xai' && provider !== 'gemini' && provider !== 'claude') throw new Error('Unknown voice provider');
  return { status: 503, error: 'The selected account has no configured translated voice transport.' };
}

export function connectTranslatedVoice(request: TranslatedVoiceRequest) {
  let sideband: CodexSideband | undefined;
  const handlers: VoiceUpstreamHandlers = {
    ...request.handlers,
    onToolCall(call) {
      request.handlers.onToolCall(call);
      sideband?.deliver(call);
    },
  };
  const upstream: VoiceUpstream = request.provider === 'claude'
    ? createClaudeNativeUpstream({
      ...request.account, voice: request.voice, model: request.model, signal: request.signal, handlers,
    })
    : request.provider === 'gemini'
      ? ('account' in request ? createGeminiNativeUpstream({ ...request.account, signal: request.signal, handlers })
        : createGeminiUpstream({ apiKey: request.apiKey, voice: request.voice, url: request.url, signal: request.signal, handlers }))
      : createXaiUpstream({ authorization: request.authorization, voice: request.voice, voiceGender: request.voiceGender, url: request.url, signal: request.signal, handlers });
  sideband = new CodexSideband(upstream, request.sendToHarness);
  return {
    inputRate: upstream.inputRate,
    outputRate: upstream.outputRate,
    sendCapturedPcm(pcm: Buffer, rate: number) { upstream.sendPcm(resamplePcm16(pcm, rate, upstream.inputRate)); },
    sendText(text: string) { upstream.sendText(text); },
    fromHarness(raw: string) { sideband?.fromHarness(raw); },
    finishInput() { upstream.finishInput(); },
    close() { upstream.close(); },
  };
}
