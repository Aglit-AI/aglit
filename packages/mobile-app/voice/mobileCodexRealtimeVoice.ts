import { RealtimeVoiceSession, type RealtimeVoiceEvent } from '@aglit-ai/types';
import { createNativeRealtimeVoiceEnvironment, type NativeWebRTCModule } from './nativeRealtimeVoiceEnvironment';

type Transport = { answerOffer(sdp: string, signal: AbortSignal): Promise<{ sdp: string }>; stop(): Promise<void> };

/** Native chat owns its selected model/proxy account, turns and call cleanup. */
export class MobileCodexRealtimeVoice extends RealtimeVoiceSession {
  constructor(emit: (event: RealtimeVoiceEvent) => void, rtc: NativeWebRTCModule,
    private transport: Transport) {
    super(emit, { ...createNativeRealtimeVoiceEnvironment(rtc,
      (sdp, signal) => transport.answerOffer(sdp, signal)), nativeConversation: true });
  }

  override stop(): void {
    super.stop();
    void this.transport.stop().catch(() => {});
  }
}
