import { reportMobileDevVoice } from './devVoiceDiagnostics';
import { RealtimeVoiceSession, type RealtimeVoiceEvent } from '@aglit-ai/types';
import { createNativeRealtimeVoiceEnvironment, type NativeWebRTCModule } from './nativeRealtimeVoiceEnvironment';

type Transport = { answerOffer(sdp: string, signal: AbortSignal): Promise<{ sdp: string }>; stop(): Promise<void> };

/** Native chat owns its selected model/proxy account, turns and call cleanup. */
export class MobileCodexRealtimeVoice extends RealtimeVoiceSession {
  constructor(emit: (event: RealtimeVoiceEvent) => void, rtc: NativeWebRTCModule,
    private transport: Transport) {
    super(event => {
      if (event.type === 'ready' || event.type === 'error' || event.type === 'speaking')
        reportMobileDevVoice('call-' + event.type, event.type === 'error' ? { message: event.message }
          : event.type === 'speaking' ? { active: event.active } : {});
      emit(event);
    }, { ...createNativeRealtimeVoiceEnvironment(rtc,
      (sdp, signal) => transport.answerOffer(sdp, signal)), nativeConversation: true,
      onTiming: (stage, elapsedMs) => reportMobileDevVoice('rtc-' + stage, { elapsedMs }),
    });
  }

  override stop(): void {
    reportMobileDevVoice('call-stop');
    super.stop();
    void this.transport.stop().catch(() => {});
  }
}
