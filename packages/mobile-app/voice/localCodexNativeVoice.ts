import { OPENAI_CODEX_REALTIME_VOICES, type RealtimeVoiceEvent } from '@aglit-ai/types';
import type { PrivateNativeRuntimeBridge } from '../../host-setup-shared/src/contracts/private-native-runtime';
import { MobileCodexRealtimeVoice } from './mobileCodexRealtimeVoice';
import type { NativeWebRTCModule } from './nativeRealtimeVoiceEnvironment';

type Scope = { employeeId: string; sessionId: string; voice: string };
type Audio = {
  start(input: Scope & { deviceId: string; source: string; requireActive: true }): Promise<void>;
  stop(): Promise<void>;
};
type Call = { ownerId: string; scope: Scope; starting: Promise<void>; peer?: MobileCodexRealtimeVoice; unsubscribe?: () => void };

/** Native audio only: the original local Codex thread owns speech cards and tools. */
export class LocalCodexNativeVoice {
  private active: Call | undefined;
  private stopping: Promise<void> = Promise.resolve();
  constructor(private runtime: PrivateNativeRuntimeBridge, private rtc: NativeWebRTCModule,
    private audio: Audio, private authorized: () => boolean,
    private emit: (ownerId: string, event: RealtimeVoiceEvent) => void) {}

  async start(ownerId: string, scope: Scope): Promise<void> {
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(ownerId) || !scope.employeeId || !scope.sessionId ||
        scope.employeeId.length > 512 || scope.sessionId.length > 512 ||
        !OPENAI_CODEX_REALTIME_VOICES.some(voice => voice === scope.voice)) throw new Error('Invalid native voice scope.');
    if (this.active) throw new Error('Stop the current voice call before starting another.');
    const call: Call = { ownerId, scope, starting: Promise.resolve() };
    this.active = call;
    call.starting = this.begin(call);
    try { await call.starting; }
    catch (error) { await this.stop(ownerId); throw error; }
  }

  private current(call: Call) { return this.active === call && this.authorized(); }
  private async begin(call: Call): Promise<void> {
    await this.stopping;
    if (!this.current(call)) throw new Error('Voice start was cancelled.');
    const gateway = this.runtime.voice;
    const state = await this.runtime.getConnectionState();
    if (!gateway || state.state !== 'ready' || !state.deviceId || !state.voiceAvailable)
      throw new Error('Open your voice-capable connected computer before starting Voice.');
    // Authorize the actual local chat before acquiring the microphone.
    const chat = await this.runtime.request({ version: 1, operationId: 'getChat',
      pathParams: { sessionId: call.scope.sessionId }, query: { employeeId: call.scope.employeeId, includeMessages: 'false' } });
    if (chat.status !== 200) throw new Error('Open the original local chat before starting Voice.');
    if (!this.current(call)) throw new Error('Voice start was cancelled.');
    call.unsubscribe = gateway.onFailure?.(failure => {
      if (this.current(call) && failure.callId === call.ownerId) {
        this.emit(call.ownerId, { type: 'error', message: failure.message });
        void this.stop(call.ownerId);
      }
    });
    await this.audio.start({ ...call.scope, deviceId: state.deviceId, source: 'native-local-codex-voice', requireActive: true });
    if (!this.current(call)) throw new Error('Voice start was cancelled.');
    call.peer = new MobileCodexRealtimeVoice(event => {
      if (!this.current(call)) return;
      this.emit(call.ownerId, event);
      if (event.type === 'error') void this.stop(call.ownerId);
    }, this.rtc, {
      answerOffer: async (sdp, signal) => {
        if (signal.aborted || !this.current(call)) throw new Error('Voice start was cancelled.');
        return gateway.answerOffer({ ...call.scope, callId: call.ownerId, sdp });
      },
      stop: () => gateway.stop(call.ownerId),
    });
    await call.peer.start();
    if (!this.current(call)) throw new Error('Voice start was cancelled.');
  }

  async stop(ownerId?: string): Promise<void> {
    const call = this.active;
    if (!call || ownerId && ownerId !== call.ownerId) return;
    this.active = undefined;
    call.unsubscribe?.(); call.peer?.stop();
    const ending = this.stopping.catch(() => {}).then(async () => {
      await call.starting.catch(() => {});
      await this.audio.stop();
    });
    this.stopping = ending.catch(() => {});
    await ending;
  }

  stoppedSession(sessionId: string): void {
    const call = this.active;
    if (!call || call.scope.sessionId !== sessionId) return;
    this.emit(call.ownerId, { type: 'error', message: 'Voice ended on this device.' });
    void this.stop(call.ownerId);
  }
}
