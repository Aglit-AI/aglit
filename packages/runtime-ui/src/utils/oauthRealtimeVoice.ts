import { reportDevVoice } from './devVoiceDiagnostics';
import { captureVoiceMicrophone } from './browserVoiceMicrophone';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import {
  RealtimeVoiceSession,
  selectProviderRealtimeVoice,
  type ProviderModelSettings,
  type RealtimeVoiceEvent,
  type RealtimeVoicePeer,
} from '@aglit-ai/types';
import type { PrivateNativeRuntimeBridge } from '../../../host-setup-shared/src/contracts/private-native-runtime';
import { getRemotePublicApiAuthHeaders } from '../config/api-auth-storage';
import { runtimeAPI } from '../api/runtime-api';
import { codexVoiceTransportPreset, createCodexVoiceTransport, type CodexVoiceScope } from './codexVoiceTransport';

export type { RealtimeVoiceEvent } from '@aglit-ai/types';

/** Browser adapter. Native calls use the same protocol with native audio and auth adapters. */
export class OAuthRealtimeVoice extends RealtimeVoiceSession {
  readonly callId: string | null;
  private stopNativeCall: (() => Promise<unknown>) | undefined;
  constructor(
    emit: (event: RealtimeVoiceEvent) => void,
    settings?: Pick<ProviderModelSettings, 'chatProvider' | 'voiceGender' | 'realtimeVoice' | 'ttsVoice'> | null,
    scope?: CodexVoiceScope,
    room?: { input: MediaStream; receive: (stream: MediaStream) => void }
  ) {
    // Settings come from the authorized employee read; invalid preferences fail before capture.
    const { voice } = selectProviderRealtimeVoice(settings);
    const native = (window as unknown as { aglitNativeRuntime?: PrivateNativeRuntimeBridge }).aglitNativeRuntime;
    const callId = native ? crypto.randomUUID() : null;
    const transport = scope && !native ? createCodexVoiceTransport(scope, codexVoiceTransportPreset(voice), runtimeAPI.requestEndpoint) : null;
    let stopping: Promise<unknown> | undefined;
    const stopNative = () => {
      stopping ??= (callId && native?.voice
        ? native.voice.stop(callId)
        : transport?.stop() ?? Promise.resolve()).catch(() => {});
      return stopping;
    };
    super(emit, {
      nativeConversation: Boolean(scope),
      capture: async constraints => {
        if (room) return room.input;
        reportDevVoice('microphone-request');
        try {
          const stream = await captureVoiceMicrophone(constraints);
          reportDevVoice('microphone-ready');
          return stream;
        } catch (error) {
          reportDevVoice('microphone-failed', {
            name: error instanceof Error ? error.name : 'unknown',
            code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown',
          });
          throw error;
        }
      },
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
            if (stream) room?.receive(stream as MediaStream);
          },
          play: () => output.play(),
          pause: () => output.pause(),
          remove: () => output.remove(),
        };
      },
      incomingStream: event =>
        event.streams[0] ?? new MediaStream([event.track as MediaStreamTrack]),
      answerOffer: (sdp, signal) => {
        reportDevVoice('offer', { provider: settings?.chatProvider ?? 'codex', voice });
        if (native) {
          if (!native.voice || !callId) throw new Error('This installation needs a mobile update to connect Codex Voice.');
          if (signal.aborted) throw new Error('Voice start was cancelled.');
          signal.addEventListener('abort', stopNative, { once: true });
          if (!scope?.employeeId || !scope.sessionId) throw new Error('Select a chat before starting voice.');
          return native.voice.answerOffer({ employeeId: scope.employeeId, sessionId: scope.sessionId, callId, sdp, voice });
        }
        if (transport) return transport.answerOffer(sdp, signal);
        const client = createPublicApiClient({
          baseUrl: window.location.origin,
          credentials: 'include',
          resolveHeaders: () => getRemotePublicApiAuthHeaders(),
        });
        return client.invoke(
          '/models/voice/realtime',
          { sdp, voice: codexVoiceTransportPreset(voice) },
          { signal }
        );
      },
    });
    this.callId = callId ?? transport?.callId ?? null;
    this.stopNativeCall = native || transport ? stopNative : undefined;
  }

  stopAndWait(): Promise<unknown> | undefined {
    super.stop();
    return this.stopNativeCall?.();
  }

  override stop(): void {
    void this.stopAndWait();
  }
}
