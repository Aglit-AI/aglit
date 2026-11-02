import { createPublicApiClient } from '@aglit-ai/public-api-client';
import {
  RealtimeVoiceSession,
  selectEmployeeRealtimeVoice,
  OPENAI_CODEX_REALTIME_VOICE_CATALOG,
  type ProviderModelSettings,
  type OpenAiCodexRealtimeVoice,
  type RealtimeVoiceEvent,
  type RealtimeVoicePeer,
} from '@aglit-ai/types';
import { getRemotePublicApiAuthHeaders } from '../config/api-auth-storage';

export type { RealtimeVoiceEvent } from '@aglit-ai/types';

/** Browser adapter. Native calls use the same protocol with native audio and auth adapters. */
export class OAuthRealtimeVoice extends RealtimeVoiceSession {
  constructor(
    emit: (event: RealtimeVoiceEvent) => void,
    settings?: Pick<ProviderModelSettings, 'voiceGender' | 'realtimeVoice' | 'ttsVoice'> | null
  ) {
    // Settings come from the authorized employee read; invalid preferences fail before capture.
    const { voice } = selectEmployeeRealtimeVoice(settings, OPENAI_CODEX_REALTIME_VOICE_CATALOG);
    super(emit, {
      capture: constraints => navigator.mediaDevices.getUserMedia(constraints),
      createPeer: () => new RTCPeerConnection() as unknown as RealtimeVoicePeer,
      createOutput: () => {
        const output = document.createElement('audio');
        output.autoplay = true;
        output.setAttribute('playsinline', '');
        return {
          get muted() {
            return output.muted;
          },
          set muted(value) {
            output.muted = value;
          },
          setStream: stream => {
            output.srcObject = stream as MediaStream | null;
          },
          play: () => output.play(),
          pause: () => output.pause(),
          remove: () => output.remove(),
        };
      },
      incomingStream: event =>
        event.streams[0] ?? new MediaStream([event.track as MediaStreamTrack]),
      answerOffer: (sdp, signal) => {
        const client = createPublicApiClient({
          baseUrl: window.location.origin,
          credentials: 'include',
          resolveHeaders: () => getRemotePublicApiAuthHeaders(),
        });
        return client.invoke(
          '/models/voice/realtime',
          { sdp, voice: voice as OpenAiCodexRealtimeVoice },
          { signal }
        );
      },
    });
  }
}
