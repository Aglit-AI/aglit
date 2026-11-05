import { useCallback, useEffect, useRef, useState } from 'react';
import { getRuntimeAPI } from '../api/runtime-api';
import { isPrivateNativeRuntimeView } from '../api/private-native-runtime';
import { useProviderSettingsStore } from '../stores/providerSettingsStore';
import { hasCustomSpeechEndpoints, LocalSpeechPlayback } from '../utils/localSpeechVoice';
import { claimVoiceCapture, releaseVoiceCapture } from '../utils/voiceCaptureOwner';
import { useVoiceServiceStore } from '../stores/voiceServiceStore';
import { useAudioRecorder } from './useAudioRecorder';
import { useVoicePlayback } from './useVoicePlayback';
import type { UseOAuthRealtimeVoiceOptions } from './useOAuthRealtimeVoice';

export function useLocalSpeechAvailability(): boolean {
  const configured = useProviderSettingsStore(hasCustomSpeechEndpoints);
  // Native shells own capture and must explicitly implement this transport before advertising it.
  return configured && !isPrivateNativeRuntimeView();
}

/** Reuses authenticated capture and canonical chat delivery, without a second agent loop. */
export function useLocalSpeechVoice(options: UseOAuthRealtimeVoiceOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scope = useRef<string | null>(null);
  const generation = useRef(0);
  const playback = useVoicePlayback({ disabled: options.disabled || !active });
  const output = useRef(playback);
  output.current = playback;
  const queue = useRef<LocalSpeechPlayback | null>(null);
  if (!queue.current) queue.current = new LocalSpeechPlayback({
    synthesize: async (text, signal) => {
      const response = await getRuntimeAPI().fetchJson<{
        success: boolean; audio?: string; error?: string;
      }>('POST', '/system/voice/tts/preview', { text }, { signal });
      if (!response.success || !response.audio) throw Error(response.error || 'Local speech returned no audio.');
      const raw = atob(response.audio);
      return Uint8Array.from(raw, char => char.charCodeAt(0)).buffer;
    },
    play: audio => output.current.queueAudioAndWait(audio),
    stop: () => output.current.stopPlayback(),
    error: cause => setError(cause instanceof Error ? cause.message : 'Local speech failed.'),
  });
  const recorder = useAudioRecorder({
    agentId: options.agentId,
    agentName: options.agentName,
    sessionId: '',
    transcriptionOnly: true,
    serverLoop: false,
    disabled: options.disabled,
    deviceId: options.deviceId,
    isTTSPlaying: playback.isPlaying,
    onTranscription: text => {
      if (!scope.current || latest.current.disabled) return;
      queue.current?.stop();
      (latest.current.onRealtimeTurn ?? latest.current.onTranscription)?.(text);
    },
    onPartialTranscription: text => {
      if (scope.current) latest.current.onRealtimeTranscript?.(text);
    },
    onBargeIn: () => {
      queue.current?.stop();
      latest.current.onBargeIn?.();
    },
  });
  const capture = useRef(recorder);
  capture.current = recorder;
  const stop = useCallback(() => {
    releaseVoiceCapture(stop);
    generation.current += 1;
    const ownedScope = scope.current;
    scope.current = null;
    const store = useVoiceServiceStore.getState();
    if (ownedScope === `${store.activeAgentId}:${store.activeSessionId}`) store.clearActiveAgent();
    capture.current.cancelRecording();
    capture.current.disconnectWebSocket();
    queue.current?.stop();
    setActive(false);
  }, []);
  const startRecording = useCallback(async (sessionId?: string) => {
    if (latest.current.disabled || scope.current) return;
    const target = sessionId ?? latest.current.sessionId;
    if (!target) throw Error('Select a chat before starting voice.');
    const current = ++generation.current;
    scope.current = `${latest.current.agentId}:${target}`;
    claimVoiceCapture(stop);
    useVoiceServiceStore.getState().setActiveAgent(latest.current.agentId, target);
    setError(null);
    setActive(true);
    try {
      await capture.current.startRecording();
      if (current !== generation.current) return;
    } catch (cause) {
      if (current === generation.current) {
        stop();
        setError(cause instanceof Error ? cause.message : 'Unable to start local speech.');
      }
      throw cause;
    }
  }, [stop]);
  useEffect(() => stop, [options.agentId, options.runtimeDeviceId, stop]);
  useEffect(() => {
    if (scope.current && options.sessionId && scope.current !== `${options.agentId}:${options.sessionId}`) stop();
  }, [options.agentId, options.sessionId, stop]);
  useEffect(() => { if (options.disabled) stop(); }, [options.disabled, stop]);
  useEffect(() => {
    const failure = error ?? recorder.error ?? playback.error;
    if (active && failure) { stop(); setError(failure); }
  }, [active, error, recorder.error, playback.error, stop]);
  const speakText = useCallback((text: string) => {
    if (scope.current && !latest.current.disabled) queue.current?.speak(text);
  }, []);
  return {
    ...recorder,
    isWebSocketConnected: active && recorder.isWebSocketConnected,
    recordingState: error ? 'error' as const : recorder.recordingState,
    error: error ?? recorder.error ?? playback.error,
    startRecording,
    stopRecording: async (): Promise<null> => { stop(); return null; },
    cancelRecording: stop,
    disconnectWebSocket: stop,
    isWebSocketTTSPlaying: playback.isPlaying,
    lastSpeakingDurationMs: 0,
    sendTextMessage: (text: string) => (latest.current.onRealtimeTurn ?? latest.current.onTranscription)?.(text),
    speakText,
  };
}
