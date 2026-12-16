import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatRoomVoice, type ChatRoomVoiceEvent } from '../utils/chatRoomVoice';
import { findVoiceDesktop } from '../utils/voiceDesktop';
import { OAuthRealtimeVoice } from '../utils/oauthRealtimeVoice';
import { MobileNativeRealtimeVoice } from '../utils/mobileNativeRealtimeVoice';
import type { PreparedMobileVoice } from '../utils/mobileVoiceLaunch';
import { reportDevVoice } from '../utils/devVoiceDiagnostics';
import type {
  UseVoiceServiceOptions,
  UseVoiceServiceResult,
} from './voiceControls';
import { selectProviderRealtimeVoice, type ProviderModelSettings } from '@aglit-ai/types';
import { codexVoiceTransportPreset } from '../utils/codexVoiceTransport';
import { useVoiceServiceStore } from '../stores/voiceServiceStore';

// Stop the previous microphone synchronously before opening another chat's call.
let stopActiveBrowserVoice: (() => void) | null = null;

export type UseOAuthRealtimeVoiceOptions = UseVoiceServiceOptions & {
  runtimeDeviceId?: string | null;
  /** Validated chat-local cosmetic selection; applied on the next call only. */
  realtimeVoiceOverride?: string;
  /** Settings from the authorized employee record rendered by the chat. */
  providerSettings?: ProviderModelSettings | null;
  /** Resolve persisted cosmetic preferences before microphone/native ownership. */
  resolveProviderSettings?: () => Promise<ProviderModelSettings | null | undefined>;
  takePreparedMobileVoice?: (sessionId: string) => PreparedMobileVoice | undefined;
  onNativeVoiceReady?: () => void;
  /** Completed OpenAI turns bypass all legacy Cartesia transcript processing. */
  onRealtimeTurn?: (text: string) => void;
  /** Recognition preview only; never an invitation to dispatch a partial turn. */
  onRealtimeTranscript?: (text: string) => void;
};

/** Retains chat controls while replacing its Cartesia/PCM path with OAuth WebRTC. */
export function useOAuthRealtimeVoice(
  options: UseOAuthRealtimeVoiceOptions
): Omit<UseVoiceServiceResult, 'startRecording'> & {
  startRecording: (overrideSessionId?: string, joinSharedDesktop?: boolean) => Promise<void>;
  speakText: (text: string) => void;
  outputAudioLevel: number | null;
} {
  const callbacks = useRef(options);
  callbacks.current = options;
  const call = useRef<ChatRoomVoice | OAuthRealtimeVoice | MobileNativeRealtimeVoice | null>(null);
  const [recordingState, setRecordingState] =
    useState<UseVoiceServiceResult['recordingState']>('idle');
  const [error, setError] = useState<string | null>(null);
  const [audioLevel, setAudioLevel] = useState(0);
  const [transcription, setTranscription] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [outputAudioLevel, setOutputAudioLevel] = useState<number | null>(null);
  const outputLevelSeen = useRef(false);
  const scope = useRef<string | null>(null);
  const preferenceRequest = useRef(0);
  const resolvingPreference = useRef(false);
  const preference = useRef<{
    resolve: NonNullable<UseOAuthRealtimeVoiceOptions['resolveProviderSettings']>;
    employeeId: string; deviceId?: string | null;
    pending: Promise<ProviderModelSettings | null | undefined>;
  } | null>(null);
  const readPreference = useCallback((starting: UseOAuthRealtimeVoiceOptions) => {
    const resolve = starting.resolveProviderSettings!;
    const cached = preference.current;
    if (cached?.resolve === resolve && cached.employeeId === starting.employeeId &&
      cached.deviceId === starting.runtimeDeviceId)
      return cached.pending;
    const entry = { resolve, employeeId: starting.employeeId, deviceId: starting.runtimeDeviceId,
      pending: Promise.resolve().then(resolve) };
    preference.current = entry;
    const clear = () => { if (preference.current === entry) preference.current = null; };
    void entry.pending.then(clear, clear);
    return entry.pending;
  }, []);
  const activeEmployeeId = useVoiceServiceStore(state => state.activeEmployeeId);
  const activeSessionId = useVoiceServiceStore(state => state.activeSessionId);
  const stop = useCallback(() => {
    if (call.current) reportDevVoice('stop');
    preferenceRequest.current += 1;
    preference.current = null;
    resolvingPreference.current = false;
    const ownedScope = scope.current;
    if (stopActiveBrowserVoice === stop) stopActiveBrowserVoice = null;
    call.current?.stop();
    call.current = null;
    scope.current = null;
    const store = useVoiceServiceStore.getState();
    if (ownedScope && ownedScope === `${store.activeEmployeeId}:${store.activeSessionId}`)
      store.clearActiveAgent();
    setRecordingState('idle');
    setAudioLevel(0);
    outputLevelSeen.current = false;
    setOutputAudioLevel(null);
    setSpeaking(false);
  }, []);
  const startRecording = useCallback(
    async (overrideSessionId?: string, joinSharedDesktop = false) => {
      if (callbacks.current.disabled || call.current || resolvingPreference.current) return;
      const privateWindow = window as unknown as { aglitNativeRuntime?: { voice?: unknown }; __AGLIT_NATIVE_VOICE_HOST_REVISION__?: number };
      reportDevVoice('start', { nativeRuntime: Boolean(privateWindow.aglitNativeRuntime),
        nativeVoice: Boolean(privateWindow.aglitNativeRuntime?.voice),
        nativeAudio: Boolean(window.__AGLIT_NATIVE_REALTIME_VOICE__),
        hostRevision: privateWindow.__AGLIT_NATIVE_VOICE_HOST_REVISION__ ?? null });
      const nativeAudio = window.__AGLIT_NATIVE_REALTIME_VOICE__;
      // The native bridge is installed on the app-pinned origin. A hostname or
      // diagnostic revision marker does not establish whether audio is usable.
      if (privateWindow.aglitNativeRuntime?.voice &&
          (typeof nativeAudio?.start !== 'function' || typeof nativeAudio?.stop !== 'function')) {
        const error = new Error('Native microphone connection is unavailable. Please try Voice again after the app reconnects.');
        reportDevVoice('native-audio-unavailable', {
          hostRevision: privateWindow.__AGLIT_NATIVE_VOICE_HOST_REVISION__ ?? null });
        setError(error.message);
        setRecordingState('error');
        throw error;
      }
      const starting = callbacks.current;
      const sessionId = overrideSessionId ?? starting.sessionId;
      if (!sessionId || !starting.employeeId)
        throw new Error('Select a chat before starting voice.');
      const request = ++preferenceRequest.current;
      setError(null);
      setRecordingState('connecting');
      // Chat refreshes can replace the settings callback without changing this call's scope.
      const preferenceIsCurrent = () =>
        request === preferenceRequest.current && !callbacks.current.disabled && !call.current &&
        callbacks.current.employeeId === starting.employeeId &&
        callbacks.current.sessionId === starting.sessionId &&
        callbacks.current.runtimeDeviceId === starting.runtimeDeviceId;
      let providerSettings = starting.providerSettings;
      if (starting.resolveProviderSettings) {
        resolvingPreference.current = true;
        try {
          providerSettings = await readPreference(starting);
        } catch (cause) {
          if (!preferenceIsCurrent()) {
            if (request === preferenceRequest.current) stop();
            return;
          }
          setError(cause instanceof Error ? cause.message : 'Unable to read team voice.');
          setRecordingState('error');
          throw cause;
        } finally {
          if (request === preferenceRequest.current) resolvingPreference.current = false;
        }
        if (!preferenceIsCurrent()) {
          if (request === preferenceRequest.current) stop();
          return;
        }
      }
      const voiceSettings = {
        ...providerSettings,
        realtimeVoice: starting.realtimeVoiceOverride ?? providerSettings?.realtimeVoice,
        ttsVoice: starting.ttsVoiceOverride ?? providerSettings?.ttsVoice,
      };
      // Reject unsupported preferences before acquiring microphone ownership.
      const prepared = starting.takePreparedMobileVoice?.(sessionId);
      let voice: ReturnType<typeof selectProviderRealtimeVoice>['voice'];
      try {
        voice = prepared?.voice ?? selectProviderRealtimeVoice(voiceSettings).voice;
      } catch (cause) {
        stop();
        setError(cause instanceof Error ? cause.message : 'Unable to read team voice.');
        setRecordingState('error');
        throw cause;
      }
      stopActiveBrowserVoice?.();
      stopActiveBrowserVoice = stop;
      setError(null);
      setRecordingState('connecting');
      scope.current = `${callbacks.current.employeeId}:${sessionId}`;
      useVoiceServiceStore.getState().setActiveAgent(callbacks.current.employeeId, sessionId);
      const nativeBridge = window.__AGLIT_NATIVE_REALTIME_VOICE__;
      const observed = new Set<string>();
      const receive = (event: ChatRoomVoiceEvent) => {
        if (call.current !== next) return;
        if (['ready', 'partial', 'request', 'error'].includes(event.type) && !observed.has(event.type)) {
          observed.add(event.type);
          reportDevVoice(event.type, event.type === 'error' ? { message: event.message }
            : event.type === 'partial' || event.type === 'request' ? { hasText: Boolean(event.text.trim()) }
            : { provider: voiceSettings.chatProvider ?? 'codex', voice });
        }
        switch (event.type) {
          case 'reconnecting':
            setRecordingState('connecting');
            setSpeaking(false);
            setOutputAudioLevel(null);
            outputLevelSeen.current = false;
            break;
          case 'ready':
            setRecordingState('recording');
            if (next instanceof MobileNativeRealtimeVoice) callbacks.current.onNativeVoiceReady?.();
            break;
          case 'level':
            setAudioLevel(event.value);
            break;
          case 'output-level':
            if (event.value > 0 && !observed.has('output-audio')) {
              observed.add('output-audio');
              reportDevVoice('output-audio', { provider: voiceSettings.chatProvider ?? 'codex', voice });
            }
            outputLevelSeen.current = true;
            setOutputAudioLevel(event.value);
            break;
          case 'speaking':
            setSpeaking(event.active);
            if (!event.active) setOutputAudioLevel(outputLevelSeen.current ? 0 : null);
            break;
          case 'partial':
            setTranscription(event.text);
            (callbacks.current.onRealtimeTranscript ?? callbacks.current.onPartialTranscription)?.(
              event.text
            );
            // Realtime endpointing is authoritative; partials are display-only.
            break;
          case 'request':
            setTranscription(event.text);
            // The native conversation owns this turn. Recognition is presentation only.
            (callbacks.current.onRealtimeTranscript ?? callbacks.current.onPartialTranscription)?.(event.text);
            break;
          case 'error':
            stop();
            setError(event.message);
            setRecordingState('error');
            break;
        }
      };
      const target = { employeeId: starting.employeeId, sessionId, runtimeDeviceId: starting.runtimeDeviceId };
      const desktop = joinSharedDesktop && !nativeBridge && !prepared &&
        findVoiceDesktop(target.employeeId, sessionId, target.runtimeDeviceId);
      const next = prepared?.call ?? (nativeBridge
        ? new MobileNativeRealtimeVoice(receive, nativeBridge)
        : desktop
          ? new ChatRoomVoice(desktop, receive, voiceSettings, target)
          : new OAuthRealtimeVoice(receive, voiceSettings, target));
      call.current = next;
      try {
        if (prepared) {
          prepared.attach(receive);
          reportDevVoice('new-chat-native-adopted');
          await prepared.started;
        } else if (next instanceof MobileNativeRealtimeVoice) {
          await next.start({
            employeeId: callbacks.current.employeeId,
            sessionId,
            voice: codexVoiceTransportPreset(voice),
            title: starting.agentName,
            // The native shell selects the remote device; deviceId here is a microphone ID.
          });
        } else {
          await next.start(callbacks.current.deviceId);
        }
      } catch (cause) {
        // An explicit cancel, a native error event, or a newer call already
        // released this attempt. Its delayed rejection must not clear Voice again.
        if (call.current !== next) return;
        const failure = cause as { body?: { category?: unknown; nativeCode?: unknown } } | null;
        const category = failure?.body?.category;
        reportDevVoice('start-error', { message: cause instanceof Error ? cause.message : 'Unable to start voice',
          category: typeof category === 'string' && ['unsupported','invalid_request','feature_disabled','authorization','not_found','timeout','cancelled','not_ready','native_error'].includes(category) ? category : 'unknown',
          nativeCode: typeof failure?.body?.nativeCode === 'number' ? failure.body.nativeCode : null });
        stop();
        setError(cause instanceof Error ? cause.message : 'Unable to start voice.');
        setRecordingState('error');
        throw cause;
      }
    },
    [stop, readPreference]
  );
  const mountedVoiceDevice = useRef(options.runtimeDeviceId);
  const voiceDisposal = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (voiceDisposal.current !== null) clearTimeout(voiceDisposal.current);
    voiceDisposal.current = null;
    if (mountedVoiceDevice.current !== options.runtimeDeviceId) stop();
    mountedVoiceDevice.current = options.runtimeDeviceId;
    // Preserve the same call across React Refresh/StrictMode effect replay.
    // A real unmount still releases microphone and native ownership promptly.
    return () => { voiceDisposal.current = setTimeout(stop, 0); };
  }, [options.runtimeDeviceId, stop]);
  useEffect(() => {
    const nativeFailed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const owned = call.current;
      if (!(owned instanceof OAuthRealtimeVoice || owned instanceof ChatRoomVoice) ||
          !owned.callId || detail?.callId !== owned.callId ||
          scope.current !== `${callbacks.current.employeeId}:${detail?.sessionId}`) return;
      const message = typeof detail.message === 'string' ? detail.message : 'Native voice disconnected.';
      reportDevVoice('native-call-failed', { message });
      stop();
      setError(message);
      setRecordingState('error');
    };
    window.addEventListener('aglitNativeCodexVoiceFailed', nativeFailed);
    return () => window.removeEventListener('aglitNativeCodexVoiceFailed', nativeFailed);
  }, [stop]);
  useEffect(() => {
    const endWhenHidden = () => {
      if (
        document.visibilityState === 'hidden' &&
        !(call.current instanceof MobileNativeRealtimeVoice)
      )
        stop();
    };
    const endBrowserPage = () => {
      if (!(call.current instanceof MobileNativeRealtimeVoice)) stop();
    };
    window.addEventListener('pagehide', endBrowserPage);
    document.addEventListener('visibilitychange', endWhenHidden);
    return () => {
      window.removeEventListener('pagehide', endBrowserPage);
      document.removeEventListener('visibilitychange', endWhenHidden);
    };
  }, [stop]);
  useEffect(() => {
    if (
      options.disabled ||
      (scope.current &&
        options.sessionId &&
        scope.current !== `${options.employeeId}:${options.sessionId}`)
    )
      stop();
  }, [options.employeeId, options.sessionId, options.disabled, stop]);
  useEffect(() => {
    if (scope.current && scope.current !== `${activeEmployeeId}:${activeSessionId}`) stop();
  }, [activeEmployeeId, activeSessionId, stop]);
  const speakText = useCallback((text: string) => call.current?.speak(text), []);
  return {
    recordingState,
    audioLevel,
    outputAudioLevel,
    startRecording,
    stopRecording: async () => {
      stop();
      return null;
    },
    cancelRecording: stop,
    setProcessing: () => {},
    setIdle: () => {
      if (!call.current) setRecordingState('idle');
    },
    error,
    isSpeaking: audioLevel > 0.08,
    lastSpeakingDurationMs: 0,
    transcription,
    speakerSegments: [],
    llmResponse: null,
    isWebSocketConnected: recordingState === 'recording',
    isWebSocketTTSPlaying: speaking,
    connectWebSocket: async () => {},
    disconnectWebSocket: stop,
    // Text requests still use the canonical chat send handler; never submit them to a parallel agent.
    sendTextMessage: text =>
      (callbacks.current.onRealtimeTurn ?? callbacks.current.onTranscription)?.(text),
    speakText,
  };
}
