import { useCallback, useEffect, useRef, useState } from 'react';
import { OAuthRealtimeVoice } from '../utils/oauthRealtimeVoice';
import { requestMobileMicrophonePermission } from '../utils/mobileMicrophonePermission';

/** Capture the first request before a chat exists, using the authenticated public voice gateway. */
export function useRealtimeVoiceTranscription(options: { onTranscription(text: string): void }) {
  const callback = useRef(options.onTranscription);
  callback.current = options.onTranscription;
  const call = useRef<OAuthRealtimeVoice | null>(null);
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
    setRecordingState('idle');
    setAudioLevel(0);
  }, []);
  const startRecording = useCallback(async () => {
    if (call.current) return;
    const epoch = ++generation.current;
    setError(null);
    setRecordingState('connecting');
    const active = new OAuthRealtimeVoice(event => {
      if (call.current !== active) return;
      if (event.type === 'ready') setRecordingState('recording');
      else if (event.type === 'level') setAudioLevel(event.value);
      else if (event.type === 'request') callback.current(event.text);
      else if (event.type === 'error') {
        cancelRecording();
        setError(event.message);
        setRecordingState('error');
      }
    });
    call.current = active;
    try {
      const granted = await requestMobileMicrophonePermission();
      if (generation.current !== epoch || call.current !== active) return;
      if (!granted) throw new Error('Microphone permission is required for Voice.');
      await active.start();
    } catch (cause) {
      if (generation.current !== epoch || call.current !== active) return;
      cancelRecording();
      setError(cause instanceof Error ? cause.message : 'Unable to start Voice.');
      setRecordingState('error');
    }
  }, [cancelRecording]);
  useEffect(
    () => () => {
      generation.current += 1;
      call.current?.stop();
      call.current = null;
    },
    []
  );
  return {
    recordingState,
    audioLevel,
    error,
    startRecording,
    cancelRecording,
  };
}
