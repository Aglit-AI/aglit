import { useCallback, useEffect } from 'react';
import { useAudioRecorder } from './useAudioRecorder';

/** Capture the first request on the authenticated runtime, before a chat exists. */
export function useRealtimeVoiceTranscription(options: {
  agentId: string;
  agentName?: string;
  onTranscription(text: string): void;
}) {
  const recorder = useAudioRecorder({
    agentId: options.agentId,
    agentName: options.agentName,
    sessionId: '',
    transcriptionOnly: true,
    serverLoop: false,
    onTranscription: options.onTranscription,
  });
  const cancelRecording = useCallback(() => {
    recorder.cancelRecording();
    recorder.disconnectWebSocket();
  }, [recorder.cancelRecording, recorder.disconnectWebSocket]);
  useEffect(() => () => cancelRecording(), [cancelRecording, options.agentId]);
  return {
    recordingState: recorder.recordingState === 'processing' ? 'recording' as const : recorder.recordingState,
    audioLevel: recorder.audioLevel,
    error: recorder.error,
    startRecording: recorder.startRecording,
    cancelRecording,
  };
}
