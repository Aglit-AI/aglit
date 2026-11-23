import { RuntimeApiEndpoint, type OpenAiCodexRealtimeVoice } from '@aglit-ai/types';
import { codexVoiceWireName } from '@aglit-ai/runtime-api/provider/codex-voice-names';
import type { RuntimeAPI } from '../api/runtime-api';

export type CodexVoiceScope = {
  employeeId: string;
  sessionId: string;
  runtimeDeviceId?: string | null;
};

/** Mobile accepts the Codex enum. The broker retains the selected provider account. */
export function codexVoiceTransportPreset(voice: string): OpenAiCodexRealtimeVoice {
  return codexVoiceWireName(voice === 'Kore' ? 'maple' : voice === 'Puck' ? 'breeze' : voice) as OpenAiCodexRealtimeVoice;
}

/** One captured chat target for this call; changing the UI never retargets cleanup. */
export function createCodexVoiceTransport(
  scope: CodexVoiceScope,
  voice: OpenAiCodexRealtimeVoice,
  request: RuntimeAPI['requestEndpoint'],
  callId = crypto.randomUUID()
) {
  const target = { employeeId: scope.employeeId, sessionId: scope.sessionId, callId };
  const query = scope.runtimeDeviceId ? { deviceId: scope.runtimeDeviceId } : undefined;
  const controller = new AbortController();
  let offered = false;
  let stopped = false;
  let stopping: Promise<unknown> | undefined;
  const stop = (): Promise<unknown> => {
    if (stopped) return stopping ?? Promise.resolve();
    stopped = true;
    controller.abort();
    if (!offered) return Promise.resolve();
    stopping = request(RuntimeApiEndpoint.STOP_CODEX_VOICE_CALL, {
      input: target, query, sessionId: target.sessionId,
    });
    return stopping;
  };
  return {
    callId,
    stop,
    async answerOffer(sdp: string, signal: AbortSignal): Promise<{ sdp: string }> {
      if (offered || stopped || signal.aborted) throw new Error('Voice start was cancelled.');
      if (!sdp || sdp.length > 65536) throw new Error('Invalid voice offer.');
      offered = true;
      const abort = () => { void stop().catch(() => {}); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        const answer = await request(RuntimeApiEndpoint.ANSWER_CODEX_VOICE_OFFER, {
          input: { ...target, voice, sdp }, query, sessionId: target.sessionId,
          signal: controller.signal,
        });
        if (stopped || signal.aborted) throw new Error('Voice start was cancelled.');
        return answer;
      } catch (error) {
        await stop().catch(() => {});
        throw error;
      } finally {
        signal.removeEventListener('abort', abort);
      }
    },
  };
}
