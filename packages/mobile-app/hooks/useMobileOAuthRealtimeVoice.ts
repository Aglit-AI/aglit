import { useEffect, useRef } from 'react';
import { AppState, Platform, NativeEventEmitter, NativeModules } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as ExpoCrypto from 'expo-crypto';
import * as WebRTC from 'react-native-webrtc';
import {
  selectEmployeeRealtimeVoice,
  OPENAI_CODEX_REALTIME_VOICE_CATALOG,
  type OpenAiCodexRealtimeVoice,
  type RealtimeVoiceEvent,
} from '@aglit-ai/types';
import type { RemoteSessionCryptoProvider } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { MobileVoiceSessionModule } from '../config/mobileAppConstants';
import { injectSafeMobileJavaScript } from '../utils/mobileInjectedJavaScript';
import type { NativeWebRTCModule } from '../voice/nativeRealtimeVoiceEnvironment';
import { MobileCodexRealtimeVoice } from '../voice/mobileCodexRealtimeVoice';
import {
  MobileRealtimeVoiceController,
  type MobileVoiceScope,
} from '../voice/mobileRealtimeVoiceController';
import { createMobileVoiceRuntimeTransport } from '../voice/mobileVoiceRuntimeTransport';
import { MobileVoiceOutbox } from '../voice/mobileVoiceOutbox';
import { createSecureMobileVoiceOutboxStorage } from '../voice/secureMobileVoiceOutboxStorage';
import { useMobileNativeVoiceSession } from './useMobileNativeVoiceSession';
import { reportMobileDevVoice } from '../voice/devVoiceDiagnostics';

type Options = {
  accountId: string | null;
  deviceId: string | null;
  webViewRef: { current: { injectJavaScript(script: string): void } | null };
  requestMicrophonePermission(): Promise<boolean>;
  apiBaseUrl: string;
  buildAuthHeaders(): Record<string, string>;
  resolveCredentials(scope: MobileVoiceScope): {
    accountId: string;
    provider: RemoteSessionCryptoProvider;
  };
  runtimeUrl: Parameters<typeof createMobileVoiceRuntimeTransport>[0]['url'];
  refreshAccessTokenSafely(): Promise<void>;
  repairRemoteSessionAuth(scope: MobileVoiceScope, reason?: string): Promise<boolean>;
};
type NativeMessage = {
  type?: string;
  id?: string;
  ownerId?: string;
  jpeg?: string;
  scope?: { employeeId?: string; sessionId?: string; deviceId?: string | null; voice?: string; title?: string };
};

/** The native shell owns scope/auth, microphone, completed turns, and audited replies even with a suspended WebView. */
export function useMobileOAuthRealtimeVoice(options: Options) {
  const current = useRef(options);
  current.current = options;
  const owner = useRef<string | null>(null);
  const activeScope = useRef<MobileVoiceScope | null>(null);
  const activeVoice = useRef<OpenAiCodexRealtimeVoice>('sol');
  const lastEvent = useRef<RealtimeVoiceEvent | null>(null);
  const speaking = useRef(false);
  const lastPreviewAt = useRef(0);
  const nativeAudio = useMobileNativeVoiceSession();
  const audio = useRef(nativeAudio);
  audio.current = nativeAudio;
  const service = useRef<{
    controller: MobileRealtimeVoiceController;
    outbox: MobileVoiceOutbox;
  } | null>(null);
  const emit = (event: RealtimeVoiceEvent) => {
    if (event.type === 'speaking') speaking.current = event.active;
    lastEvent.current = event;
    const sessionId = activeScope.current?.sessionId;
    // ActivityKit must follow native transport state even while WebView is suspended.
    if (owner.current && sessionId && (event.type === 'ready' || event.type === 'speaking')) {
      void MobileVoiceSessionModule?.updateVoiceSessionState?.({
        sessionId,
        speaking: event.type === 'speaking' && event.active,
      }).catch(() => {
        // A display failure must never interrupt the active microphone or dispatch.
      });
    }
    if (!owner.current || !current.current.webViewRef.current) return;
    const detail = { ownerId: owner.current, event };
    injectSafeMobileJavaScript(
      current.current.webViewRef.current,
      'native-realtime-voice-event',
      'window.dispatchEvent(new CustomEvent("aglitNativeRealtimeVoiceEvent",{detail:' +
        JSON.stringify(detail) +
        '})); true;'
    );
  };
  if (!service.current) {
    const transport = createMobileVoiceRuntimeTransport({
      getAccountId: () => current.current.accountId,
      resolveCredentials: scope => current.current.resolveCredentials(scope),
      url: (...args) => current.current.runtimeUrl(...args),
      refreshAccessTokenSafely: () => current.current.refreshAccessTokenSafely(),
      repairRemoteSessionAuth: (scope, reason) =>
        current.current.repairRemoteSessionAuth(scope, reason),
    });
    const outbox = new MobileVoiceOutbox({
      getAccountId: () => current.current.accountId,
      storage: createSecureMobileVoiceOutboxStorage(SecureStore, value =>
        ExpoCrypto.digestStringAsync(ExpoCrypto.CryptoDigestAlgorithm.SHA256, value)
      ),
      deliver: transport.deliver,
      onError: (error, turn) => {
        const scope = activeScope.current;
        if (
          turn &&
          (turn.accountId !== current.current.accountId ||
            !scope ||
            turn.scope.deviceId !== scope.deviceId ||
            turn.scope.employeeId !== scope.employeeId ||
            turn.scope.sessionId !== scope.sessionId)
        )
          return;
        const status =
          error && typeof error === 'object' && 'status' in error
            ? Number((error as { status: unknown }).status)
            : null;
        // The outbox retains and retries an unconfirmed turn with its original ID.
        // A slow receipt or temporary network failure must not end the audio call.
        if (turn && ![401, 403, 404, 409].includes(status ?? 0)) return;
        emit({
          type: 'error',
          message: 'Voice request is saved. Open this chat to reconnect and send it.',
        });
        void service.current?.controller.stop();
      },
    });
    const controller = new MobileRealtimeVoiceController({
      nativeConversation: true,
      getAccountId: () => current.current.accountId,
      createCall: event => {
        const scope = activeScope.current;
        if (!current.current.accountId || !scope) throw new Error('Sign in before starting Voice.');
        return new MobileCodexRealtimeVoice(event, WebRTC as unknown as NativeWebRTCModule,
          transport.createVoiceCall(scope, activeVoice.current, ExpoCrypto.randomUUID()));
      },
      readConversation: transport.readConversation,
      dispatchTurn: (scope, text, id) => outbox.accept(scope, text, id),
      createRequestId: () => ExpoCrypto.randomUUID(),
      startAudioSession: (scope) =>
        audio.current.startNativeVoiceSession({
          ...scope,
          title: scope.title || 'Aglit Voice',
          source: 'native-openai-realtime',
          requireActive: true,
        }),
      stopAudioSession: () => audio.current.stopNativeVoiceSession('native-openai-realtime-stop'),
      onEvent: emit,
      onTurnDispatched: () => emit({ type: 'partial', text: '' }),
    });
    service.current = { controller, outbox };
  }
  useEffect(() => {
    owner.current = null;
    activeScope.current = null;
    lastEvent.current = null;
    service.current!.outbox.suspend();
    void service.current!.controller.stop();
    service.current!.outbox.resume(true);
  }, [options.accountId, options.deviceId]);
  useEffect(() => {
    const module = NativeModules?.MobileVoiceSessionModule;
    if (!module) return;
    const subscription = new NativeEventEmitter(module).addListener(
      'MobileVoiceTransportEvent',
      event => {
        if (
          event.type !== 'voice_session_stopped' ||
          event.sessionId !== activeScope.current?.sessionId ||
          !owner.current
        )
          return;
        const endedOwner = owner.current;
        owner.current = null;
        activeScope.current = null;
        lastEvent.current = null;
        void service.current!.controller.stop();
        if (current.current.webViewRef.current)
          injectSafeMobileJavaScript(
            current.current.webViewRef.current,
            'native-voice-ended',
            'window.dispatchEvent(new CustomEvent("aglitNativeRealtimeVoiceEnded",{detail:' +
              JSON.stringify({ ownerId: endedOwner }) +
              '})); true;'
          );
      }
    );
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        service.current!.outbox.resume(true);
        // Restore display state; native call/dispatch never depends on this event.
        if (lastEvent.current) emit(lastEvent.current);
      }
    });
    return () => {
      subscription.remove();
      service.current?.outbox.close();
      void service.current?.controller.stop();
    };
  }, []);
  const stopOwnedVoice = async () => {
    owner.current = null;
    activeScope.current = null;
    lastEvent.current = null;
    await service.current?.controller.stop();
  };
  return {
    stopVoiceForTerminatedRenderer() {
      if (!owner.current) return;
      if (__DEV__) console.info('[mobile-webview]', 'voice-owner-released');
      void stopOwnedVoice().then(
        () => { if (__DEV__) console.info('[mobile-webview]', 'voice-teardown-complete'); },
        () => { if (__DEV__) console.warn('[mobile-webview]', 'voice-teardown-failed'); }
      );
    },
    handleNativeRealtimeVoiceMessage: async (message: NativeMessage): Promise<void> => {
      if (message.type === 'nativeRealtimeVoicePreview') {
        const scope = activeScope.current;
        if (
          !scope ||
          message.ownerId !== owner.current ||
          message.scope?.sessionId !== scope.sessionId ||
          message.scope?.employeeId !== scope.employeeId ||
          !message.jpeg ||
          message.jpeg.length > 150_000 ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(message.jpeg) ||
          Date.now() - lastPreviewAt.current < 9_000
        )
          return;
        lastPreviewAt.current = Date.now();
        await MobileVoiceSessionModule?.updateVoiceSessionState?.({
          sessionId: scope.sessionId,
          speaking: speaking.current,
          previewJpeg: message.jpeg,
        }).catch(() => {});
        return;
      }
      const id = typeof message.id === 'string' ? message.id : '';
      const respond = (error?: string) => {
        if (!id || !current.current.webViewRef.current) return;
        injectSafeMobileJavaScript(
          current.current.webViewRef.current,
          'native-realtime-voice-response',
          'window.__AGLIT_HANDLE_NATIVE_REALTIME_VOICE_RESPONSE__ && window.__AGLIT_HANDLE_NATIVE_REALTIME_VOICE_RESPONSE__(' +
            JSON.stringify({ id, error: error ?? null }) +
            '); true;'
        );
      };
      if (message.type === 'nativeRealtimeVoiceStop') {
        if (message.ownerId && message.ownerId === owner.current) {
          await stopOwnedVoice();
        }
        respond();
        return;
      }
      if (message.type !== 'nativeRealtimeVoiceStart') return;
      reportMobileDevVoice('remote-start-received');
      try {
        const input = message.scope;
        const selected = current.current;
        if (
          (Platform.OS !== 'ios' && Platform.OS !== 'android') ||
          !selected.accountId ||
          !selected.deviceId ||
          !message.ownerId ||
          !input?.employeeId?.trim() ||
          !input.sessionId?.trim() ||
          (input.deviceId && input.deviceId !== selected.deviceId)
        )
          throw new Error('Open an authenticated chat before starting Voice.');
        const scope: MobileVoiceScope = {
          deviceId: selected.deviceId,
          employeeId: input.employeeId.trim(),
          sessionId: input.sessionId.trim(),
          title: typeof input.title === 'string' ? input.title.trim().slice(0, 120) : undefined,
        };
        // A catalog voice is cosmetic only; supplied identity never grants chat access.
        const voice = selectEmployeeRealtimeVoice({ realtimeVoice: input.voice }, OPENAI_CODEX_REALTIME_VOICE_CATALOG)
          .voice as OpenAiCodexRealtimeVoice;
        const stopping = service.current!.controller.stop();
        owner.current = message.ownerId;
        activeScope.current = scope;
        activeVoice.current = voice;
        speaking.current = false;
        lastPreviewAt.current = 0;
        lastEvent.current = null;
        const assertCurrentStart = () => {
          if (
            owner.current !== message.ownerId ||
            current.current.accountId !== selected.accountId ||
            current.current.deviceId !== scope.deviceId
          )
            throw new Error('Voice start was cancelled.');
        };
        await stopping;
        reportMobileDevVoice('remote-previous-audio-stopped');
        assertCurrentStart();
        try {
          selected.resolveCredentials(scope);
        } catch (error) {
          // Reuse the authenticated native session repair before opening audio.
          // The server still validates this device and chat's ownership.
          if (!(await selected.repairRemoteSessionAuth(scope, 'voice_start'))) throw error;
          assertCurrentStart();
          current.current.resolveCredentials(scope);
        }
        assertCurrentStart();
        reportMobileDevVoice('remote-auth-ready');
        if (!(await selected.requestMicrophonePermission()))
          throw new Error('Microphone permission is required for Voice.');
        assertCurrentStart();
        reportMobileDevVoice('remote-microphone-admitted');
        await service.current!.controller.start(scope);
        reportMobileDevVoice('remote-call-started');
        if (owner.current !== message.ownerId) throw new Error('Voice start was cancelled.');
        service.current!.outbox.resume(true);
        respond();
      } catch (error) {
        // Native modules can reject with objects that are not Errors; keep their text.
        const detail = (error as { message?: unknown } | null)?.message;
        const reason = typeof detail === 'string' && detail.trim() ? detail : 'Unable to start Voice.';
        reportMobileDevVoice('remote-start-failed', { message: reason });
        if (owner.current === message.ownerId) {
          owner.current = null;
          activeScope.current = null;
          await service.current!.controller.stop();
        }
        respond(reason);
      }
    },
  };
}
