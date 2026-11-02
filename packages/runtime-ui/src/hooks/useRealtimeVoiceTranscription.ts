import { useCallback, useEffect, useRef, useState } from 'react';
import { useAudioRecorder } from './useAudioRecorder';
import { OAuthRealtimeVoice } from '../utils/oauthRealtimeVoice';
import { requestMobileMicrophonePermission } from '../utils/mobileMicrophonePermission';

/** Capture the first request before a chat exists, using the authenticated public voice gateway. */
export function useRealtimeVoiceTranscription(options: { onTranscription(text: string): void }) {
  const callback = useRef(options.onTranscription);
  callback.current = options.onTranscription;
  const call = useRef<OAuthRealtimeVoice | null>(null);
  const usingFallback = useRef(false);
  const [fallback, setFallback] = useState(false);
  const cartesia = useAudioRecorder({
    agentId: '', sessionId: '', transcriptionOnly: true, serverLoop: false,
    onTranscription: text => callback.current(text),
  });
  const fallbackRecorder = useRef(cartesia);
  fallbackRecorder.current = cartesia;
  const generation = useRef(0);
  const [recordingState, setRecordingState] = useState<
    'idle' | 'connecting' | 'recording' | 'error'
  >('idle');
  const [audioLevel, setAudioLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const cancelRecording = useCallback(() => {
    generation.current += 1;
    const active = call.current;
    call.current = null;
    active?.stop();
    if (usingFallback.current) fallbackRecorder.current.disconnectWebSocket();
    usingFallback.current = false;
    setFallback(false);
    setRecordingState('idle');
    setAudioLevel(0);
  }, []);
  const startFallback = useCallback(async (epoch: number) => {
    if (generation.current !== epoch || usingFallback.current) return;
    call.current?.stop();
    call.current = null;
    usingFallback.current = true;
    setFallback(true);
    try {
      await fallbackRecorder.current.startRecording();
      if (generation.current !== epoch) fallbackRecorder.current.disconnectWebSocket();
    } catch (cause) {
      if (generation.current === epoch) {
        cancelRecording();
        setError(cause instanceof Error ? cause.message : 'Unable to start Cartesia voice.');
        setRecordingState('error');
      }
    }
  }, [cancelRecording]);
  const startRecording = useCallback(async () => {
    if (call.current || usingFallback.current) return;
    const epoch = ++generation.current;
    setError(null);
    setRecordingState('connecting');
    const active = new OAuthRealtimeVoice(event => {
      if (call.current !== active) return;
      if (event.type === 'ready') setRecordingState('recording');
      else if (event.type === 'level') setAudioLevel(event.value);
      else if (event.type === 'request') callback.current(event.text);
      else if (event.type === 'error') {
        void startFallback(epoch);
      }
    });
    call.current = active;
    try {
      const granted = await requestMobileMicrophonePermission();
      if (generation.current !== epoch || call.current !== active) return;
      if (!granted) throw new DOMException('Microphone permission is required for Voice.', 'NotAllowedError');
      await active.start();
    } catch (cause) {
      if (generation.current !== epoch || call.current !== active) return;
      if (cause instanceof Error && ['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(cause.name)) {
        cancelRecording();
        setError(cause.message);
        setRecordingState('error');
      } else {
        await startFallback(epoch);
      }
    }
  }, [cancelRecording, startFallback]);
  useEffect(
    () => () => {
      generation.current += 1;
      call.current?.stop();
      call.current = null;
      if (usingFallback.current) fallbackRecorder.current.disconnectWebSocket();
    },
    []
  );
  return {
    recordingState: fallback ? cartesia.recordingState : recordingState,
    audioLevel: fallback ? cartesia.audioLevel : audioLevel,
    error: fallback ? cartesia.error : error,
    startRecording,
    cancelRecording,
  };
}
