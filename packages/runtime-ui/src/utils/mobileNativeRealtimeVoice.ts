import type { RealtimeVoiceEvent } from '@aglit-ai/types';
import { useVoiceSessionStore } from '../stores/voiceSessionStore';

export type NativeRealtimeVoiceBridge = {
  start(
    ownerId: string,
    scope: { employeeId: string; sessionId: string; deviceId?: string | null; voice?: string; title?: string }
  ): Promise<void>;
  stop(ownerId: string): void;
  preview?(ownerId: string, scope: { employeeId: string; sessionId: string }, jpeg: string): void;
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
  private previewTimer: ReturnType<typeof setInterval> | null = null;
  private sessionId = '';
  private ended = (event: Event) => {
    if (!this.stopped && (event as CustomEvent).detail?.ownerId === this.ownerId) {
      useVoiceSessionStore.getState().requestVoiceStop(this.sessionId);
      this.stop();
    }
  };
  constructor(
    private emit: (event: RealtimeVoiceEvent) => void,
    private bridge: NativeRealtimeVoiceBridge
  ) {}
  private receive = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (!this.stopped && detail?.ownerId === this.ownerId && detail.event) this.emit(detail.event);
  };
  async start(scope: {
    employeeId: string;
    sessionId: string;
    deviceId?: string | null;
    voice?: string;
    title?: string;
  }): Promise<void> {
    this.ownerId = crypto.randomUUID();
    this.sessionId = scope.sessionId;
    window.addEventListener('aglitNativeRealtimeVoiceEvent', this.receive);
    window.addEventListener('aglitNativeRealtimeVoiceEnded', this.ended);
    try {
      await this.bridge.start(this.ownerId, scope);
      const updatePreview = () => {
        if (this.stopped || document.visibilityState === 'hidden' || !this.bridge.preview) return;
        const video = Array.from(
          document.querySelectorAll<HTMLVideoElement>('video[data-aglit-voice-preview="desktop"]')
        ).find(
          candidate =>
            candidate.dataset.aglitVoiceSession === scope.sessionId &&
            candidate.dataset.aglitVoiceAgent === scope.employeeId &&
            candidate.readyState >= 2 &&
            candidate.videoWidth > 0
        );
        if (!video) return;
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 480;
          canvas.height = Math.max(
            1,
            Math.min(480, Math.round((480 * video.videoHeight) / video.videoWidth))
          );
          canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
          const jpeg = canvas.toDataURL('image/jpeg', 0.6).split(',')[1];
          if (jpeg && jpeg.length <= 150_000) this.bridge.preview(this.ownerId, scope, jpeg);
        } catch {
          // A protected/unavailable frame must never affect microphone ownership.
        }
      };
      if (!this.stopped) {
        updatePreview();
        this.previewTimer = setInterval(updatePreview, 10_000);
      }
    } catch (error) {
      this.stop();
      throw error;
    }
  }
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.previewTimer) clearInterval(this.previewTimer);
    this.previewTimer = null;
    window.removeEventListener('aglitNativeRealtimeVoiceEvent', this.receive);
    window.removeEventListener('aglitNativeRealtimeVoiceEnded', this.ended);
    if (this.ownerId) this.bridge.stop(this.ownerId);
  }
  /** Native reads final reply audits itself; the WebView must never play them a second time. */
  speak(_text: string): void {}
}
