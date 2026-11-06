import type { VoiceEvent } from '../stores/voiceServiceStore';
import type { SpeakerSegment } from './useAudioRecorder';

type RecordingState = 'idle' | 'connecting' | 'recording' | 'processing' | 'error';

export interface UseVoiceServiceOptions {
  /** Agent ID for this voice session */
  employeeId: string;
  /** Chat session ID */
  sessionId: string;
  /** Agent name for context */
  agentName?: string;
  /** Override TTS voice (remote chat agent override) */
  ttsVoiceOverride?: string | null;
  /** Override TTS speed (remote chat agent override) */
  ttsSpeedOverride?: number | null;
  /** Wake words for this agent */
  wakeWords?: string[];
  /** Enable server-side LLM loop */
  serverLoop?: boolean;
  /** True when session was summoned via wake word (suppress prewarm greeting). */
  summonedViaWakeWord?: boolean;
  /** Disable this subscription (e.g., when overlay handles audio) */
  disabled?: boolean;
  /** Whether TTS is currently playing */
  isTTSPlaying?: boolean;
  /** Specific audio input device ID */
  deviceId?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Callback when transcription is received */
  onTranscription?: (text: string, speakers?: SpeakerSegment[]) => void;
  /** Callback when partial transcription is received */
  onPartialTranscription?: (text: string) => void;
  /** Callback when transcription was filtered (noise/background) */
  onTranscriptionFiltered?: (event: VoiceEvent) => void;
  /** Callback for TTS audio */
  onTTSAudio?: (audioData: ArrayBuffer) => void;
  /** Callback when LLM response is received */
  onLLMResponse?: (text: string) => void;
  /** Callback for all voice events */
  onEvent?: (event: VoiceEvent) => void;
  /** Callback when barge-in is detected */
  onBargeIn?: () => void;
}

export interface UseVoiceServiceResult {
  /** Recording state */
  recordingState: RecordingState;
  /** Audio level (0-1) */
  audioLevel: number;
  /** Start recording. Optional overrideSessionId to use instead of prop value (for race conditions) */
  startRecording: (overrideSessionId?: string) => Promise<void>;
  /** Stop recording */
  stopRecording: () => Promise<null>;
  /** Cancel recording */
  cancelRecording: () => void;
  /** Set state to processing */
  setProcessing: () => void;
  /** Set state to idle */
  setIdle: () => void;
  /** Error message if any */
  error: string | null;
  /** Whether speech is being detected */
  isSpeaking: boolean;
  /** Duration of last speech segment (vad_start to vad_end) in ms */
  lastSpeakingDurationMs: number;
  /** Current transcription text */
  transcription: string | null;
  /** Speaker segments from diarization */
  speakerSegments: SpeakerSegment[];
  /** LLM response text */
  llmResponse: string | null;
  /** Whether WebSocket is connected */
  isWebSocketConnected: boolean;
  /** Whether TTS is streaming via WebSocket */
  isWebSocketTTSPlaying: boolean;
  /** Connect WebSocket */
  connectWebSocket: () => Promise<void>;
  /** Disconnect WebSocket */
  disconnectWebSocket: () => void;
  /** Send text message */
  sendTextMessage: (text: string, overrideSessionId?: string) => void;
}
