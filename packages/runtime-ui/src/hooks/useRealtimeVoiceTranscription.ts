import { useCallback, useEffect, useRef, useState } from 'react';
import { OAuthRealtimeVoice } from '../utils/oauthRealtimeVoice';

/** Capture the first request through the same account-bound realtime transport as chat. */
export function useRealtimeVoiceTranscription(options: { onTranscription(text: string): void }) {
  const callback = useRef(options.onTranscription);
  callback.current = options.onTranscription;
  const call = useRef<OAuthRealtimeVoice | null>(null);
  const generation = useRef(0);
  const [recordingState, setRecordingState] = useState<'idle' | 'connecting' | 'recording' | 'error'>('idle');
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
  const fail = useCallback((cause: unknown) => {
    cancelRecording();
    setError(cause instanceof Error ? cause.message : 'Voice could not connect. Please try again.');
    setRecordingState('error');
  }, [cancelRecording]);
  const startRecording = useCallback(async () => {
    if (call.current) return;
    const epoch = ++generation.current;
    setError(null);
    setRecordingState('connecting');
    try {
      const active = new OAuthRealtimeVoice(event => {
        if (call.current !== active) return;
        if (event.type === 'ready') setRecordingState('recording');
        else if (event.type === 'level') setAudioLevel(event.value);
        else if (event.type === 'request') callback.current(event.text);
        else if (event.type === 'error') fail(new Error(event.message));
      });
      call.current = active;
      // Capture requests the real browser/OS permission; do not issue a second,
      // legacy WebView permission message before acquiring this microphone.
      await active.start();
    } catch (cause) {
      if (generation.current === epoch) fail(cause);
    }
  }, [fail]);
  useEffect(() => () => {
    generation.current += 1;
    call.current?.stop();
    call.current = null;
  }, []);
  return { recordingState, audioLevel, error, startRecording, cancelRecording };
}
