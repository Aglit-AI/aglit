import type {
  RealtimeVoiceEnvironment,
  RealtimeVoicePeer,
  RealtimeVoiceStream,
  RealtimeVoiceTrack,
} from '@aglit-ai/types';

type NativeAudioTrack = RealtimeVoiceTrack & { enabled: boolean; kind?: string };
type NativeAudioStream = Omit<RealtimeVoiceStream, 'getTracks'> & { getTracks(): NativeAudioTrack[] };

/** The native package is injected so port checks do not boot React Native or capture audio. */
export type NativeWebRTCModule = {
  mediaDevices: { getUserMedia: RealtimeVoiceEnvironment['capture'] };
  RTCPeerConnection: new () => unknown;
  MediaStream: new (tracks: RealtimeVoiceTrack[]) => RealtimeVoiceStream;
};

export function createNativeRealtimeVoiceEnvironment(
  rtc: NativeWebRTCModule,
  answerOffer: RealtimeVoiceEnvironment['answerOffer']
): RealtimeVoiceEnvironment {
  return {
    capture: constraints => rtc.mediaDevices.getUserMedia(constraints),
    createPeer: () => new rtc.RTCPeerConnection() as RealtimeVoicePeer,
    incomingStream: event => event.streams[0] ?? new rtc.MediaStream([event.track]),
    answerOffer,
    createOutput: () => {
      let muted = true;
      let stream: NativeAudioStream | null = null;
      let disposed = false;
      const setEnabled = (target: NativeAudioStream | null, enabled: boolean) => {
        target?.getTracks().forEach(track => {
          if (!track.kind || track.kind === 'audio') track.enabled = enabled;
        });
      };
      return {
        get muted() { return muted; },
        set muted(value: boolean) {
          muted = value;
          setEnabled(stream, !muted && !disposed);
        },
        setStream(next) {
          setEnabled(stream, false);
          stream = next as NativeAudioStream | null;
          setEnabled(stream, !muted && !disposed);
        },
        // Native WebRTC renders its enabled remote audio track without an HTML audio element.
        play: async () => { setEnabled(stream, !muted && !disposed); },
        pause: () => { setEnabled(stream, false); },
        remove: () => {
          disposed = true;
          setEnabled(stream, false);
          stream = null;
        },
      };
    },
  };
}
