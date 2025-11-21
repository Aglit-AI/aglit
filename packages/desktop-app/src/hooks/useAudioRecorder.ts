import { useCallback, useRef, useState } from 'react';

export type RecordingState = 'idle' | 'recording' | 'processing' | 'error';

export interface UseAudioRecorderResult {
  recordingState: RecordingState;
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<Blob | null>;
  cancelRecording: () => void;
  setProcessing: () => void;
  setIdle: () => void;
  error: string | null;
}

export function useAudioRecorder(): UseAudioRecorderResult {
  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [error, setError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  const startRecording = useCallback(async () => {
    try {
      setError(null);
      // Don't set to 'processing' immediately - this causes button lag
      // setRecordingState('processing');

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        const message = 'Microphone capture is not available in this environment.';
        console.error('❌ Failed to start recording:', message, navigator?.mediaDevices);
        setError(message);
        setRecordingState('error');
        throw new Error(message);
      }

      // Request microphone access
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }
      });

      streamRef.current = stream;
      chunksRef.current = [];

      // Create MediaRecorder with webm format
      const mimeType = 'audio/webm;codecs=opus';
      const mediaRecorder = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported(mimeType) ? mimeType : 'audio/webm',
      });

      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      mediaRecorder.start();
      setRecordingState('recording');
      console.log('🎤 Recording started');
    } catch (err: any) {
      console.error('❌ Failed to start recording:', err);
      setError(err.message || 'Failed to access microphone');
      setRecordingState('error');
      throw err;
    }
  }, []);

  const stopRecording = useCallback(async (): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const mediaRecorder = mediaRecorderRef.current;

      if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        resolve(null);
        return;
      }

      mediaRecorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });

        // Clean up
        if (streamRef.current) {
          streamRef.current.getTracks().forEach(track => track.stop());
          streamRef.current = null;
        }

        mediaRecorderRef.current = null;
        chunksRef.current = [];

        console.log('🎤 Recording stopped, blob size:', blob.size);
        resolve(blob);
      };

      setRecordingState('processing');
      mediaRecorder.stop();
    });
  }, []);

  const cancelRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }

    mediaRecorderRef.current = null;
    chunksRef.current = [];
    setRecordingState('idle');
    setError(null);
    console.log('🎤 Recording cancelled');
  }, []);

  const setProcessing = useCallback(() => {
    setRecordingState('processing');
  }, []);

  const setIdle = useCallback(() => {
    setRecordingState('idle');
  }, []);

  return {
    recordingState,
    startRecording,
    stopRecording,
    cancelRecording,
    setProcessing,
    setIdle,
    error,
  };
}
