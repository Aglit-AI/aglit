import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { RealtimeVoiceSession, type RealtimeVoiceEvent, type RealtimeVoicePeer } from '@aglit-ai/types';
import { getRemotePublicApiAuthHeaders } from '../config/api-auth-storage';

export type { RealtimeVoiceEvent } from '@aglit-ai/types';

/** Browser adapter. Native calls use the same protocol with native audio and auth adapters. */
export class OAuthRealtimeVoice extends RealtimeVoiceSession {
  constructor(emit: (event: RealtimeVoiceEvent) => void) {
    super(emit, {
      capture: constraints => navigator.mediaDevices.getUserMedia(constraints),
      createPeer: () => new RTCPeerConnection() as unknown as RealtimeVoicePeer,
      createOutput: () => {
        const output = document.createElement('audio');
        output.autoplay = true;
        output.setAttribute('playsinline', '');
        return {
          get muted() { return output.muted; },
          set muted(value) { output.muted = value; },
          setStream: stream => { output.srcObject = stream as MediaStream | null; },
          play: () => output.play(),
          pause: () => output.pause(),
          remove: () => output.remove(),
        };
      },
      incomingStream: event => event.streams[0] ?? new MediaStream([event.track as MediaStreamTrack]),
      answerOffer: (sdp, signal) => {
        const client = createPublicApiClient({
          baseUrl: window.location.origin,
          credentials: 'include',
          resolveHeaders: () => getRemotePublicApiAuthHeaders(),
        });
        return client.invoke('/models/voice/realtime', { sdp }, { signal });
      },
    });
  }
}
