import type { RealtimeVoiceEvent } from '@aglit-ai/types';

export type NativeRealtimeVoiceBridge = {
  start(
    ownerId: string,
    scope: { agentId: string; sessionId: string; deviceId?: string | null; voice?: string }
  ): Promise<void>;
  stop(ownerId: string): void;
};
declare global {
  interface Window {
    __AGLIT_NATIVE_REALTIME_VOICE__?: NativeRealtimeVoiceBridge;
  }
}
/** Native owns audio, durable dispatch and audited reply playback. This port displays status only. */
export class MobileNativeRealtimeVoice {
  private ownerId = '';
  private stopped = false;
  constructor(
    private emit: (event: RealtimeVoiceEvent) => void,
    private bridge: NativeRealtimeVoiceBridge
  ) {}
  private receive = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (!this.stopped && detail?.ownerId === this.ownerId && detail.event) this.emit(detail.event);
  };
  async start(scope: {
    agentId: string;
    sessionId: string;
    deviceId?: string | null;
    voice?: string;
  }): Promise<void> {
    this.ownerId = crypto.randomUUID();
    window.addEventListener('aglitNativeRealtimeVoiceEvent', this.receive);
    try {
      await this.bridge.start(this.ownerId, scope);
    } catch (error) {
      this.stop();
      throw error;
    }
  }
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    window.removeEventListener('aglitNativeRealtimeVoiceEvent', this.receive);
    if (this.ownerId) this.bridge.stop(this.ownerId);
  }
  /** Native reads final reply audits itself; the WebView must never play them a second time. */
  speak(_text: string): void {}
}
