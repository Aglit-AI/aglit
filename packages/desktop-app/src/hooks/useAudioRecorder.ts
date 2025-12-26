import { useCallback, useEffect, useRef, useState } from 'react';
import { chatAPI } from '../api/chat-api';

/**
 * Pipecat Voice Pipeline States
 * - idle: Pipeline not running
 * - starting: Pipeline is initializing
 * - recording: Pipeline is running, listening for speech (Silero VAD)
 * - processing: Processing speech (STT → LLM → TTS)
 * - error: Pipeline error occurred
 */
type RecordingState = 'idle' | 'starting' | 'recording' | 'processing' | 'error';

interface PipecatEvent {
  type:
    | 'state_change'
    | 'transcription'
    | 'llm_response'
    | 'tts_start'
    | 'tts_end'
    | 'error'
    | 'log';
  data?: any;
  message?: string;
}

interface UseAudioRecorderOptions {
  /** Agent ID to use for LLM responses */
  agentId?: string;
  /** API port (default: 49217) */
  port?: number;
  /** Enable debug logging */
  debug?: boolean;
  /** Callback when user speech is transcribed */
  onTranscription?: (text: string) => void;
  /** Callback when LLM responds */
  onLLMResponse?: (text: string) => void;
  /** Callback when TTS starts speaking */
  onTTSStart?: () => void;
  /** Callback when TTS finishes speaking */
  onTTSEnd?: () => void;
  /** Callback for pipeline events */
  onEvent?: (event: PipecatEvent) => void;
}

interface UseAudioRecorderResult {
  recordingState: RecordingState;
  audioLevel: number; // 0-1 normalized audio level for visualization
  startRecording: () => Promise<void>;
  stopRecording: () => Promise<null>;
  cancelRecording: () => void;
  setProcessing: () => void;
  setIdle: () => void;
  error: string | null;
  /** Whether the user is currently speaking (VAD detected) */
  isSpeaking: boolean;
}

/**
 * Audio recorder hook using Pipecat voice pipeline
 *
 * Pipecat handles the full voice pipeline:
 * - Silero VAD for accurate speech detection
 * - Streaming STT via Aglit's Whisper endpoint
 * - LLM responses via Aglit's agent API
 * - Kokoro TTS for speech synthesis
 *
 * Audio is captured directly by the Python process (not browser),
 * providing lower latency and better quality.
 */
export function useAudioRecorder(options: UseAudioRecorderOptions = {}): UseAudioRecorderResult {
  const {
    agentId = 'p1',
    port = 49217,
    debug = false,
    // These callbacks will be used when SSE event streaming is implemented
    onTranscription: _onTranscription,
    onLLMResponse: _onLLMResponse,
    onTTSStart: _onTTSStart,
    onTTSEnd: _onTTSEnd,
    onEvent: _onEvent,
  } = options;

  // Suppress unused variable warnings - these will be used with SSE events
  void _onTranscription;
  void _onLLMResponse;
  void _onTTSStart;
  void _onTTSEnd;
  void _onEvent;

  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const audioLevelIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
      if (audioLevelIntervalRef.current) {
        clearInterval(audioLevelIntervalRef.current);
      }
    };
  }, []);

  // Simulate audio level animation while recording (actual audio is in Python process)
  const startAudioLevelSimulation = useCallback(() => {
    let phase = 0;
    audioLevelIntervalRef.current = setInterval(() => {
      // Simulate natural speech-like audio levels
      phase += 0.15;
      const base = 0.3;
      const variation = Math.sin(phase) * 0.2 + Math.sin(phase * 2.3) * 0.15 + Math.random() * 0.1;
      setAudioLevel(Math.max(0, Math.min(1, base + variation)));
    }, 50);
  }, []);

  const stopAudioLevelSimulation = useCallback(() => {
    if (audioLevelIntervalRef.current) {
      clearInterval(audioLevelIntervalRef.current);
      audioLevelIntervalRef.current = null;
    }
    setAudioLevel(0);
  }, []);

  const startRecording = useCallback(async () => {
    try {
      setError(null);
      setRecordingState('starting');

      // Start live voice chat via API (uses chatAPI for e2e encryption)
      const result = await chatAPI.fetchJson<{
        success: boolean;
        state?: string;
        error?: string;
      }>('POST', '/chats/live/start', { agentId, port, debug });

      if (!result.success) {
        throw new Error(result.error || 'Failed to start live chat');
      }

      console.log('🎤 Live chat started');
      setRecordingState('recording');
      startAudioLevelSimulation();

      // Connect to SSE stream for pipeline events
      // Note: In Electron, this would go through IPC
      // For now, we poll status or rely on callbacks from the bridge
    } catch (err: any) {
      console.error('❌ Failed to start pipecat:', err);
      setError(err.message || 'Failed to start voice pipeline');
      setRecordingState('error');
      throw err;
    }
  }, [agentId, port, debug, startAudioLevelSimulation]);

  const stopRecording = useCallback(async (): Promise<null> => {
    try {
      setRecordingState('processing');
      stopAudioLevelSimulation();

      // Stop live voice chat via API (uses chatAPI for e2e encryption)
      const result = await chatAPI.fetchJson<{
        success: boolean;
        error?: string;
      }>('POST', '/chats/live/stop');

      if (!result.success) {
        console.warn('Failed to stop live chat:', result.error);
      }

      console.log('🎤 Live chat stopped');
      setRecordingState('idle');
      setIsSpeaking(false);
    } catch (err: any) {
      console.error('❌ Failed to stop pipecat:', err);
      setError(err.message || 'Failed to stop voice pipeline');
      setRecordingState('error');
    }

    return null;
  }, [stopAudioLevelSimulation]);

  const cancelRecording = useCallback(() => {
    stopAudioLevelSimulation();

    // Fire and forget stop request
    chatAPI.fetchJson('POST', '/chats/live/stop').catch(err => {
      console.warn('Failed to cancel live chat:', err);
    });

    setRecordingState('idle');
    setError(null);
    setIsSpeaking(false);
  }, [stopAudioLevelSimulation]);

  const setProcessing = useCallback(() => {
    setRecordingState('processing');
  }, []);

  const setIdle = useCallback(() => {
    setRecordingState('idle');
  }, []);

  return {
    recordingState,
    audioLevel,
    startRecording,
    stopRecording,
    cancelRecording,
    setProcessing,
    setIdle,
    error,
    isSpeaking,
  };
}
