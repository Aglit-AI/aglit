import { useCallback, useEffect, useRef, useState } from 'react';
import { chatAPI } from '../api/chat-api';
import {
  getApiUrl,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getAccessTokenFromCookie,
  getRemoteUserAuthHeaders,
} from '../config/api';
import { useProviderSettingsStore } from '../stores/providerSettingsStore';
import {
  clearDerivedKeyCache,
  decryptBinary,
  encryptBinary,
  getEncryptionKeyInfo,
  getStoredServerPublicKey,
  isE2EEncryptionReady,
  setServerEncryptionPublicKey,
} from '../utils/requestEncryption';
import { signUrl } from '../utils/requestSigning';

/**
 * Detect if running in mobile WebView where AudioWorklet blob URLs may be blocked.
 */
const isMobileWebView = (): boolean => {
  if (typeof window === 'undefined') return false;
  if ((window as any).__AGLIT_MOBILE_CLIENT__ === true) return true;
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') return true;
  return false;
};

const requestMobileMicrophonePermission = async (): Promise<boolean> => {
  if (typeof window === 'undefined') return true;
  const bridge = (window as any).ReactNativeWebView;
  if (!bridge || typeof bridge.postMessage !== 'function') {
    return true;
  }

  return await new Promise(resolve => {
    let settled = false;
    const handler = (event: Event) => {
      if (settled) return;
      settled = true;
      const detail = (event as CustomEvent)?.detail as { granted?: boolean } | undefined;
      resolve(detail?.granted !== false);
    };
    window.addEventListener('aglit-native-microphone-permission', handler as EventListener, {
      once: true,
    });
    const timeoutId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(true);
    }, 1500);
    try {
      bridge.postMessage(JSON.stringify({ type: 'requestMicrophonePermission' }));
    } catch {
      window.clearTimeout(timeoutId);
      if (!settled) {
        settled = true;
        resolve(true);
      }
    }
  });
};

const syncServerEncryptionKey = async (): Promise<boolean> => {
  try {
    const context = chatAPI.getContext();
    if (context !== 'user-remote') {
      return true;
    }

    const authUrl = getApiUrl('/chats/auth');
    const headers: Record<string, string> = {
      ...getRemoteUserAuthHeaders(),
      'X-Requested-With': 'XMLHttpRequest',
      'Cache-Control': 'no-cache',
    };

    const sessionToken = getRemoteSessionToken();
    if (sessionToken) {
      headers['X-Aglit-Remote-Session'] = sessionToken;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);

    let response: Response;
    try {
      response = await fetch(authUrl, {
        method: 'GET',
        credentials: 'include',
        headers,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }

    if (!response.ok) {
      console.warn('🎤 [AudioRecorder] Failed to fetch auth for key sync:', response.status);
      return false;
    }

    let payload: any = null;
    try {
      payload = await response.json();
    } catch {
      return false;
    }

    if (payload?.authenticated && typeof payload.serverEncryptionPublicKey === 'string') {
      const serverKey = payload.serverEncryptionPublicKey.trim();
      if (serverKey.length > 0) {
        const storedKey = await getStoredServerPublicKey();
        if (storedKey !== serverKey) {
          console.log('🎤 [AudioRecorder] Updating server encryption key (key changed)', {
            storedKeyPrefix: storedKey?.slice(0, 20),
            newKeyPrefix: serverKey.slice(0, 20),
          });
          await setServerEncryptionPublicKey(serverKey);
          clearDerivedKeyCache();
        }

        const serverStoredClientKey =
          typeof payload.clientEncryptionPublicKey === 'string'
            ? payload.clientEncryptionPublicKey.trim()
            : null;
        if (serverStoredClientKey) {
          const clientKeyInfo = await getEncryptionKeyInfo();
          if (clientKeyInfo && clientKeyInfo.publicKeyBase64 !== serverStoredClientKey) {
            console.warn('🎤 [AudioRecorder] Client public key mismatch - re-auth required', {
              clientKeyPrefix: clientKeyInfo.publicKeyBase64.slice(0, 20),
              serverStoredPrefix: serverStoredClientKey.slice(0, 20),
            });
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('remoteSessionAuthRequired', {
                  detail: { source: 'audio-recorder', reason: 'client_key_mismatch' },
                })
              );
            }
            return false;
          }
        }

        return true;
      }
    }

    console.warn('🎤 [AudioRecorder] Auth response missing serverEncryptionPublicKey', {
      authenticated: payload?.authenticated,
      hasServerKey: typeof payload?.serverEncryptionPublicKey === 'string',
    });
    return false;
  } catch (error) {
    console.warn('🎤 [AudioRecorder] Failed to sync server encryption key:', error);
    return false;
  }
};

/**
 * Voice Session States
 * - idle: Not recording
 * - connecting: Connecting to WebSocket
 * - recording: Actively recording and streaming audio
 * - processing: Server is processing speech (STT/TTS)
 * - error: An error occurred
 */
type RecordingState = 'idle' | 'connecting' | 'recording' | 'processing' | 'error';

/** Speaker segment from diarization */
export interface SpeakerSegment {
  speaker: string; // e.g., "SPEAKER_00"
  text: string;
  start: number;
  end: number;
}

export interface VoiceEvent {
  type:
    | 'connected'
    | 'config_ack'
    | 'vad_start'
    | 'vad_end'
    | 'transcription'
    | 'transcription_partial'
    | 'transcription_filtered'
    | 'processing'
    | 'llm_start'
    | 'llm_chunk'
    | 'llm_end'
    | 'speak_text'
    | 'reasoning_text'
    | 'tts_start'
    | 'tts_end'
    | 'interrupt'
    | 'session_stop_command'
    | 'session_paused'
    | 'live_stream_event'
    | 'session_created'
    | 'voice_approval_result'
    | 'wake_word_listening'
    | 'wake_word_detected'
    | 'queued_message'
    | 'warning'
    | 'error'
    | 'pong';
  data?: any;
  text?: string;
  message?: string;
  timestamp?: number;
  /** Speaker segments from diarization */
  speakers?: SpeakerSegment[];
  /** Number of distinct speakers detected */
  speakerCount?: number;
  /** Transcription text (for session_stop_command) */
  transcription?: string;
  /** Detected intent (for session_stop_command / transcription_filtered) */
  intent?: string;
  /** Confidence level for filtered transcriptions */
  confidence?: 'high' | 'medium' | 'low';
  /** Reason for filtering transcription */
  reason?: string;
  /** Latency in ms for intent classification */
  latencyMs?: number;
  /** Voice approval action (for voice_approval_result) */
  action?: 'approve' | 'reject' | 'approve_all' | 'list' | 'unknown';
  /** Whether voice approval succeeded (for voice_approval_result) */
  success?: boolean;
  /** Error message if voice approval failed (for voice_approval_result) */
  errorMessage?: string;
  /** Spoken response for TTS (for voice_approval_result) */
  spokenResponse?: string;
  /** Original transcription that triggered approval (for voice_approval_result) */
  originalTranscription?: string;
  /** Whether this transcription is display-only (already handled as an intent) */
  intentResolved?: boolean;
  /** Session ID (for session_created) */
  sessionId?: string;
  /** Agent ID (for session_created) */
  agentId?: string;
  /** Whether wake word listening is active (for wake_word_listening) */
  active?: boolean;
  /** Wake words being listened for (for wake_word_listening) */
  wakeWords?: string[];
  /** Wake word that was detected (for wake_word_detected) */
  wakeWord?: string;
  /** Whether this text is spoken aloud via TTS (false = thought/italic) */
  spoken?: boolean;
  /** Live stream payload envelope (for live_stream_event) */
  event?: unknown;
}

interface UseAudioRecorderOptions {
  /** Agent ID to use for LLM responses (required for voice chat) */
  agentId: string;
  /** Chat session ID - REQUIRED for voice approval and context */
  sessionId: string;
  /** Agent name for better intent classification context */
  agentName?: string;
  /** Sample rate for recording (default: 16000) */
  sampleRate?: number;
  /** Language for STT (auto-detect if not specified) */
  language?: string;
  /** Specific audio input device ID to use */
  deviceId?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Disable audio recording entirely (e.g., when overlay window handles audio) */
  disabled?: boolean;
  /** Whether TTS is currently playing (pause capture to avoid echo) */
  isTTSPlaying?: boolean;
  /** Enable intent classification for ASR correction and noise filtering (avatar mode) */
  enableIntentClassification?: boolean;
  /** Enable server-side LLM loop (avoid client round-trip) */
  serverLoop?: boolean;
  /** Wake words for voice activation (from agent config) */
  wakeWords?: string[];
  /** Callback when user speech is transcribed */
  onTranscription?: (text: string, speakers?: SpeakerSegment[]) => void;
  /** Callback when partial transcription is received */
  onPartialTranscription?: (text: string) => void;
  /** Callback when transcription was filtered (noise/background) */
  onTranscriptionFiltered?: (event: VoiceEvent) => void;
  /** Callback when TTS audio is received (binary WAV data) */
  onTTSAudio?: (audioData: ArrayBuffer) => void;
  /** Callback when LLM response is received */
  onLLMResponse?: (text: string) => void;
  /** Callback for all voice events */
  onEvent?: (event: VoiceEvent) => void;
  /** Callback when speech is detected during TTS playback (client-side barge-in) */
  onBargeIn?: () => void;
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
  /** Whether speech is being detected (VAD active) */
  isSpeaking: boolean;
  /** Current transcription text */
  transcription: string | null;
  /** Speaker segments from diarization */
  speakerSegments: SpeakerSegment[];
  /** LLM response text */
  llmResponse: string | null;
  /** Whether WebSocket is connected (independent of mic state) */
  isWebSocketConnected: boolean;
  /** Whether TTS is streaming via WebSocket (separate from file-based TTS) */
  isWebSocketTTSPlaying: boolean;
  /** Connect WebSocket without starting mic (for text-only mode) */
  connectWebSocket: () => Promise<void>;
  /** Disconnect WebSocket (call when exiting avatar mode) */
  disconnectWebSocket: () => void;
  /** Send text message through WebSocket (for text input in avatar mode) */
  sendTextMessage: (text: string) => void;
}

// Audio worklet processor code as a string
const AUDIO_WORKLET_CODE = `
class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufferSize = 2048;
    this.buffer = new Float32Array(this.bufferSize);
    this.bufferIndex = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    if (!input || !input[0]) return true;

    const inputChannel = input[0];

    for (let i = 0; i < inputChannel.length; i++) {
      this.buffer[this.bufferIndex++] = inputChannel[i];

      if (this.bufferIndex >= this.bufferSize) {
        // Convert to 16-bit PCM
        const pcmData = new Int16Array(this.bufferSize);
        for (let j = 0; j < this.bufferSize; j++) {
          const s = Math.max(-1, Math.min(1, this.buffer[j]));
          pcmData[j] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }

        this.port.postMessage(pcmData.buffer, [pcmData.buffer]);
        this.buffer = new Float32Array(this.bufferSize);
        this.bufferIndex = 0;
      }
    }

    return true;
  }
}

registerProcessor('pcm-processor', PCMProcessor);
`;

/**
 * Audio recorder hook using WebSocket for real-time voice streaming
 *
 * Flow:
 * 1. Client opens WebSocket to /voice/ws
 * 2. Client sends config message with sessionId, agentId, language
 * 3. Client captures audio via AudioWorklet, converts to PCM, sends as binary
 * 4. Server runs VAD, detects speech, transcribes with Whisper
 * 5. Server sends events: vad_start, vad_end, transcription, tts_start
 * 6. Server sends TTS audio as binary WebSocket messages
 * 7. Client plays TTS audio
 *
 * This enables real-time voice chat on any device with a microphone.
 */
export function useAudioRecorder(options: UseAudioRecorderOptions): UseAudioRecorderResult {
  const {
    agentId,
    sessionId,
    agentName,
    sampleRate = 16000,
    language, // No default - let Whisper auto-detect
    deviceId: requestedDeviceId,
    debug = false,
    disabled = false, // When true, all recording/connection is blocked
    isTTSPlaying = false,
    enableIntentClassification = false,
    serverLoop = false,
    wakeWords,
    onTranscription,
    onPartialTranscription,
    onTranscriptionFiltered,
    onTTSAudio,
    onLLMResponse,
    onBargeIn,
    onEvent,
  } = options;

  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [llmResponse, setLlmResponse] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [transcription, setTranscription] = useState<string | null>(null);
  const [speakerSegments, setSpeakerSegments] = useState<SpeakerSegment[]>([]);
  const [isWebSocketConnected, setIsWebSocketConnected] = useState<boolean>(false);
  const [isWebSocketTTSPlaying, setIsWebSocketTTSPlaying] = useState<boolean>(false);
  const interactiveLearningEnabled = useProviderSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const interactiveLearningDiarizationEnabled = useProviderSettingsStore(
    state => state.interactiveLearningDiarizationEnabled
  );

  // Refs for cleanup
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const workletBlobUrlRef = useRef<string | null>(null);
  // Track TTS playing state to pause audio capture (avoid echo)
  const isTTSPlayingRef = useRef<boolean>(false);
  const bargeInSentRef = useRef<boolean>(false);
  const bargeInSpeechStartRef = useRef<number | null>(null);
  // Track when TTS started to add a grace period before barge-in detection
  const ttsStartTimeRef = useRef<number>(0);
  // Track when TTS ended to add a post-TTS silence period (echo tail)
  const ttsEndTimeRef = useRef<number>(0);
  const ttsNoiseFloorRef = useRef<number>(0);
  // Grace period in ms before barge-in detection is enabled after TTS starts
  const BARGE_IN_GRACE_PERIOD_MS = 400;
  const BARGE_IN_MIN_ENERGY = 0.012;
  const BARGE_IN_MIN_SUSTAIN_MS = 450;
  // Keep sending quiet speech during TTS; only drop near-silence.
  const TTS_SEND_MIN_ENERGY = 0.003;
  const TTS_NOISE_FLOOR_ALPHA = 0.08;
  const TTS_NOISE_FLOOR_HEADROOM = 0.002;
  const TTS_SEND_NOISE_MARGIN = 0.0035;
  const BARGE_IN_NOISE_MARGIN = 0.006;
  // Post-TTS echo tail filter should not clip speech starts.
  const POST_TTS_SILENCE_MIN_ENERGY = 0.008;
  // Silence period in ms after TTS ends to filter echo tail
  const POST_TTS_SILENCE_MS = 400;

  // Refs to track latest config values (for sending after WS connects)
  const configRef = useRef({
    agentName,
    wakeWords,
    agentId,
    sessionId,
    language,
    sampleRate,
    enableIntentClassification,
    serverLoop,
    interactiveLearningEnabled,
    interactiveLearningDiarizationEnabled,
  });
  // Keep refs updated with latest values
  configRef.current = {
    agentName,
    wakeWords,
    agentId,
    sessionId,
    language,
    sampleRate,
    enableIntentClassification,
    serverLoop,
    interactiveLearningEnabled,
    interactiveLearningDiarizationEnabled,
  };
  // Track if E2E encryption is enabled for this session
  const e2eEnabledRef = useRef<boolean>(false);
  // Auto-reconnect state
  const shouldReconnectRef = useRef<boolean>(false);
  const reconnectAttemptsRef = useRef<number>(0);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const MAX_RECONNECT_ATTEMPTS = 5;
  const RECONNECT_DELAY_MS = 1000;

  // Sync TTS playing state to ref and notify server
  useEffect(() => {
    const wasTTSPlaying = isTTSPlayingRef.current;
    isTTSPlayingRef.current = isTTSPlaying;

    // Notify server of TTS state change so it can suppress interrupt detection
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) {
      if (isTTSPlaying && !wasTTSPlaying) {
        // TTS just started - tell server to ignore audio (suppress interrupts)
        ws.send(JSON.stringify({ type: 'tts_start' }));
        log('📢 Sent tts_start to server');
      } else if (!isTTSPlaying && wasTTSPlaying) {
        // TTS just ended - tell server to resume listening
        ws.send(JSON.stringify({ type: 'tts_stop' }));
        log('📢 Sent tts_stop to server');
      }
    }

    if (!isTTSPlaying) {
      ttsStartTimeRef.current = 0;
      // Track when TTS ended for post-TTS silence period
      if (wasTTSPlaying) {
        ttsEndTimeRef.current = Date.now();
      }
      ttsNoiseFloorRef.current = 0;
      bargeInSentRef.current = false;
      bargeInSpeechStartRef.current = null;
    } else if (!wasTTSPlaying && isTTSPlaying) {
      // TTS just started - record the start time for grace period
      ttsStartTimeRef.current = Date.now();
      ttsEndTimeRef.current = 0; // Clear end time when TTS starts
      ttsNoiseFloorRef.current = 0;
      bargeInSentRef.current = false;
      bargeInSpeechStartRef.current = null;
    }
  }, [isTTSPlaying]);

  // Clean up when disabled - disconnect everything
  useEffect(() => {
    if (disabled) {
      if (debug) console.log('🎤 [AudioRecorder] Audio recording disabled - cleaning up');
      // Stop any active recording
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(track => track.stop());
        mediaStreamRef.current = null;
      }
      // Disconnect worklet
      if (workletNodeRef.current) {
        workletNodeRef.current.disconnect();
        workletNodeRef.current = null;
      }
      // Close WebSocket
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      // Close audio context
      if (audioContextRef.current) {
        audioContextRef.current.close().catch(() => {});
        audioContextRef.current = null;
      }
      setIsWebSocketConnected(false);
      setRecordingState('idle');
    }
  }, [disabled, debug]);

  // Update WebSocket config when session/agent config changes
  // This ensures wake words and other settings are updated when agent loads
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    ws.send(
      JSON.stringify({
        type: 'config',
        sessionId,
        agentId,
        agentName,
        language,
        sampleRate,
        enableIntentClassification,
        serverLoop,
        wakeWords,
        introViaClient: true,
        interactiveLearningEnabled,
        diarize: interactiveLearningDiarizationEnabled,
      })
    );
  }, [
    sessionId,
    agentId,
    agentName,
    language,
    sampleRate,
    enableIntentClassification,
    serverLoop,
    wakeWords,
    interactiveLearningEnabled,
    interactiveLearningDiarizationEnabled,
  ]);

  // Log helper
  const log = useCallback(
    (...args: any[]) => {
      if (debug) {
        console.log('🎤 [AudioRecorder]', ...args);
      }
    },
    [debug]
  );

  // Clean up mic resources only (not WebSocket)
  const cleanupMic = useCallback(() => {
    log('Cleaning up mic resources...');

    // Stop animation frame
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    // Disconnect worklet
    if (workletNodeRef.current) {
      workletNodeRef.current.disconnect();
      workletNodeRef.current = null;
    }

    // Stop media stream tracks
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }

    // Close audio context
    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch {
        // Ignore
      }
      audioContextRef.current = null;
    }

    // Clean up worklet blob URL
    if (workletBlobUrlRef.current) {
      URL.revokeObjectURL(workletBlobUrlRef.current);
      workletBlobUrlRef.current = null;
    }

    analyserRef.current = null;
  }, [log]);

  // Clean up WebSocket only
  const cleanupWebSocket = useCallback(() => {
    log('Cleaning up WebSocket...');

    // Clear reconnect timeout
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }

    // Close WebSocket
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.close();
      }
      wsRef.current = null;
    }

    setIsWebSocketConnected(false);
  }, [log]);

  // Clean up all resources (mic + WebSocket)
  const cleanup = useCallback(() => {
    cleanupMic();
    cleanupWebSocket();
  }, [cleanupMic, cleanupWebSocket]);

  // Clean up on unmount only
  // IMPORTANT: Don't include cleanup in deps - we always want the latest cleanup ref
  // but we don't want to re-run this effect when cleanup changes (which would
  // cause premature WebSocket disconnection)
  const cleanupRef = useRef(cleanup);
  cleanupRef.current = cleanup;

  useEffect(() => {
    return () => {
      cleanupRef.current();
    };
  }, []); // Only run on unmount

  // Update audio level visualization
  const updateAudioLevel = useCallback(() => {
    if (!analyserRef.current) {
      setAudioLevel(0);
      return;
    }

    const analyser = analyserRef.current;
    const dataArray = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(dataArray);

    // Calculate RMS from time-domain waveform for responsive mic levels
    let sumSquares = 0;
    for (let i = 0; i < dataArray.length; i++) {
      const normalized = (dataArray[i] - 128) / 128;
      sumSquares += normalized * normalized;
    }
    const rms = Math.sqrt(sumSquares / dataArray.length);
    const normalizedLevel = Math.min(1, rms * 2.5);

    setAudioLevel(normalizedLevel);

    // Continue animation if recording
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
    }
  }, []);

  const computePcmEnergy = useCallback((pcmData: Int16Array): number => {
    let sumSquares = 0;
    for (let i = 0; i < pcmData.length; i++) {
      const sample = pcmData[i] / 32768;
      sumSquares += sample * sample;
    }
    return Math.sqrt(sumSquares / pcmData.length);
  }, []);

  const maybeTriggerBargeIn = useCallback(
    (energy: number, now: number = Date.now(), minEnergy: number = BARGE_IN_MIN_ENERGY) => {
      if (!onBargeIn || bargeInSentRef.current || !isTTSPlayingRef.current) {
        return;
      }
      if (energy < minEnergy) {
        bargeInSpeechStartRef.current = null;
        return;
      }
      const timeSinceTTSStart = now - ttsStartTimeRef.current;
      if (timeSinceTTSStart < BARGE_IN_GRACE_PERIOD_MS) {
        return;
      }
      if (bargeInSpeechStartRef.current === null) {
        bargeInSpeechStartRef.current = now;
        return;
      }
      const sustainedMs = now - bargeInSpeechStartRef.current;
      if (sustainedMs < BARGE_IN_MIN_SUSTAIN_MS) {
        return;
      }
      bargeInSentRef.current = true;
      bargeInSpeechStartRef.current = null;
      log('🎤 [AudioRecorder] Barge-in detected (speech during TTS)');
      onBargeIn();
    },
    [onBargeIn, log]
  );

  // Handle WebSocket message
  const handleWebSocketMessage = useCallback(
    (event: MessageEvent) => {
      // Binary message = TTS audio (possibly encrypted)
      if (event.data instanceof ArrayBuffer || event.data instanceof Blob) {
        const size = event.data instanceof Blob ? event.data.size : event.data.byteLength;
        log('Received TTS audio:', size, 'bytes', e2eEnabledRef.current ? '(encrypted)' : '');

        const processAudio = async (buffer: ArrayBuffer) => {
          if (e2eEnabledRef.current) {
            try {
              const decrypted = await decryptBinary(buffer);
              onTTSAudio?.(decrypted);
            } catch (err) {
              console.error('❌ [AudioRecorder] Failed to decrypt TTS audio:', err);
            }
          } else {
            onTTSAudio?.(buffer);
          }
        };

        if (event.data instanceof Blob) {
          event.data.arrayBuffer().then(processAudio);
        } else {
          processAudio(event.data);
        }
        return;
      }

      // JSON message
      try {
        const msg = JSON.parse(event.data) as VoiceEvent;
        log('Voice event:', msg.type);
        onEvent?.(msg);

        switch (msg.type) {
          case 'connected':
            log('WebSocket connected, session:', msg.data?.sessionId ?? msg.data?.voiceSessionId);
            break;

          case 'config_ack':
            log('Config acknowledged');
            setRecordingState('recording');
            break;

          case 'vad_start':
            setIsSpeaking(true);
            break;

          case 'vad_end':
            setIsSpeaking(false);
            break;

          case 'transcription':
            if (msg.text) {
              setTranscription(msg.text);
              // Update speaker segments if available
              const segments = msg.speakers || [];
              setSpeakerSegments(segments);
              onTranscription?.(msg.text, segments.length > 0 ? segments : undefined);
            }
            break;
          case 'transcription_partial':
            if (msg.text) {
              setTranscription(msg.text);
              onPartialTranscription?.(msg.text);
            }
            break;

          case 'transcription_filtered':
            // Transcription was filtered (noise, background, other person)
            log('Transcription filtered:', msg.text, msg.intent, msg.reason);
            onTranscriptionFiltered?.({
              type: 'transcription_filtered',
              text: msg.text,
              intent: msg.intent,
              confidence: msg.confidence,
              reason: msg.reason,
              latencyMs: msg.latencyMs,
              timestamp: msg.timestamp,
            });
            break;

          case 'processing':
            // Don't change recording state - stay in recording mode for continuous listening
            break;

          case 'llm_start':
            // Don't change recording state - stay in recording mode
            setLlmResponse(null); // Clear previous response
            break;

          case 'llm_end':
            if (msg.text) {
              setLlmResponse(msg.text);
              onLLMResponse?.(msg.text);
            }
            break;
          case 'llm_chunk':
            if (msg.text) {
              const chunkText = msg.text;
              setLlmResponse(prev => (prev ? `${prev}${chunkText}` : chunkText));
            }
            break;

          case 'speak_text':
            // 1:1 sync: dispatch avatar event to show text being spoken
            if (msg.text && sessionId) {
              window.dispatchEvent(
                new CustomEvent(`aglit-session-event-${sessionId}`, {
                  detail: {
                    type: 'avatar_action',
                    payload: {
                      action: 'speak_text',
                      text: msg.text,
                    },
                    timestamp: msg.timestamp ?? Date.now(),
                  },
                })
              );
            }
            break;

          case 'reasoning_text':
            // Forward reasoning text through onEvent for display
            onEvent?.({
              type: 'reasoning_text',
              text: msg.text,
              timestamp: msg.timestamp,
              spoken: msg.spoken,
            });
            break;

          case 'tts_start':
            // Track WebSocket TTS playback separately from file-based TTS
            // This is critical for avatar animations and thinking state
            log('📢 WebSocket TTS started');
            setIsWebSocketTTSPlaying(true);
            break;

          case 'tts_end':
            // TTS streaming ended
            log('📢 WebSocket TTS ended');
            setIsWebSocketTTSPlaying(false);
            break;

          case 'interrupt':
            // User interrupted the assistant - notify callback to stop TTS playback
            onEvent?.({ type: 'interrupt', timestamp: msg.timestamp });
            setRecordingState('recording');
            break;

          case 'session_stop_command':
            // LLM validated this as a real stop command - abort session
            log('Session stop command validated:', msg.transcription, msg.intent);
            onEvent?.({
              type: 'session_stop_command',
              transcription: msg.transcription,
              intent: msg.intent,
              timestamp: msg.timestamp,
            });
            break;

          case 'voice_approval_result':
            // Voice approval was handled by the server
            log('Voice approval result:', msg.action, msg.spokenResponse);
            onEvent?.({
              type: 'voice_approval_result',
              action: msg.action,
              success: msg.success,
              errorMessage: msg.errorMessage,
              spokenResponse: msg.spokenResponse,
              originalTranscription: msg.originalTranscription,
              timestamp: msg.timestamp,
            });
            break;

          case 'session_paused':
            // Session paused - likely waiting for tool approval
            log('Session paused:', msg.reason, msg.data);
            // Spread message to pass all fields through (data contains paused action)
            onEvent?.({
              ...msg,
              type: 'session_paused',
            });
            break;

          case 'error':
            if ((msg as { code?: string }).code === 'e2e_decrypt_failed') {
              const context = chatAPI.getContext();
              if (
                typeof window !== 'undefined' &&
                (context === 'user-remote' || context === 'public-remote')
              ) {
                window.dispatchEvent(
                  new CustomEvent('remoteSessionAuthRequired', {
                    detail: { source: 'audio-recorder', reason: 'e2e_decrypt_failed' },
                  })
                );
              }
              shouldReconnectRef.current = false;
              setRecordingState('idle');
              setError(msg.message || 'Voice encryption failed. Please re-authenticate.');
              break;
            }
            setError(msg.message || 'Voice processing error');
            break;
        }
      } catch (e) {
        log('Failed to parse WebSocket message:', e);
      }
    },
    [log, onEvent, onTranscription, onPartialTranscription, onTTSAudio, onLLMResponse]
  );

  // Get WebSocket URL based on context
  const getWebSocketUrl = useCallback(async (): Promise<string> => {
    const context = chatAPI.getContext();

    // Build the WebSocket path based on context
    const wsPath = '/voice/ws';

    // Use chatAPI.getStreamUrl() which handles all contexts properly
    // (including public-remote where getActiveSessionsStreamUrl() would throw)
    const httpUrl = chatAPI.getStreamUrl(wsPath);
    const baseOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const baseUrl = new URL(httpUrl, baseOrigin);
    if (context === 'user-remote' || context === 'public-remote') {
      // Add agentId for routing
      if (agentId) {
        baseUrl.searchParams.set('agentId', agentId);
      }
      // Add remote session token for authentication
      // This is the 2FA-verified session token, not the raw OAuth credential
      const sessionToken = getRemoteSessionToken();
      if (sessionToken) {
        baseUrl.searchParams.set('remoteSession', sessionToken);
      }

      // Add OAuth access token for mobile WebSocket auth (cookies may not be sent)
      const accessToken = getAccessTokenFromCookie();
      if (accessToken) {
        baseUrl.searchParams.set('token', accessToken);
      }

      // Signal E2E encryption if enabled
      if (e2eEnabledRef.current) {
        baseUrl.searchParams.set('e2e', '1');
      }

      if (context === 'user-remote') {
        const clientInstanceId = getRemoteSessionClientId();
        if (clientInstanceId) {
          baseUrl.searchParams.set('clientInstanceId', clientInstanceId);
        }
      }
    }

    const unsignedUrl = baseUrl.toString();
    const signedUrl = context === 'user-remote' ? await signUrl(unsignedUrl) : unsignedUrl;
    return signedUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
  }, [agentId]);

  // Track connection in progress to prevent duplicate connections
  const connectingRef = useRef<boolean>(false);

  // Connect WebSocket (independent of mic)
  // Call this when avatar mode starts, before starting mic capture
  const connectWebSocket = useCallback(async (): Promise<void> => {
    // Skip if disabled (e.g., overlay window handles audio)
    if (disabled) {
      log('Audio recording disabled - skipping WebSocket connection');
      return;
    }

    // Already connected or connecting
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      log('WebSocket already connected');
      return;
    }
    if (wsRef.current?.readyState === WebSocket.CONNECTING) {
      log('WebSocket already connecting');
      return;
    }
    if (connectingRef.current) {
      log('WebSocket connection already in progress');
      return;
    }

    // Validate agentId
    if (!agentId || agentId.trim().length === 0) {
      console.error('🎤 [connectWebSocket] No agentId configured');
      setError('No agent ID configured. Cannot connect.');
      return;
    }

    connectingRef.current = true;
    try {
      log('Connecting WebSocket...');

      // Check if E2E encryption is available for remote contexts
      const context = chatAPI.getContext();
      if (context === 'user-remote' || context === 'public-remote') {
        if (context === 'user-remote') {
          const syncSuccess = await syncServerEncryptionKey();
          if (!syncSuccess) {
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('remoteSessionAuthRequired', {
                  detail: { source: 'audio-recorder', reason: 'e2e_decrypt_failed' },
                })
              );
            }
            setError('Voice encryption keys need to be re-verified. Please re-authenticate.');
            connectingRef.current = false;
            setRecordingState('error');
            return;
          }
        }

        const e2eReady = await isE2EEncryptionReady();
        e2eEnabledRef.current = e2eReady;
        if (!e2eReady) {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('remoteSessionAuthRequired', {
                detail: { source: 'audio-recorder', reason: 'no_encryption_key' },
              })
            );
          }
          setError('Voice encryption not ready. Approve the device to enable voice.');
          connectingRef.current = false;
          setRecordingState('error');
          return;
        }
      } else {
        e2eEnabledRef.current = false;
      }

      const wsUrl = await getWebSocketUrl();
      const maxRetries = 3;
      const retryDelays = [1000, 2000, 4000];

      const connectWithRetry = async (attempt: number): Promise<WebSocket> => {
        return new Promise((resolve, reject) => {
          const ws = new WebSocket(wsUrl);
          ws.binaryType = 'arraybuffer';

          const connectionTimeout = setTimeout(() => {
            if (ws.readyState === WebSocket.CONNECTING) {
              ws.close();
              reject(new Error(`Connection timeout (attempt ${attempt + 1})`));
            }
          }, 5000);

          ws.onopen = () => {
            clearTimeout(connectionTimeout);
            resolve(ws);
          };

          ws.onerror = () => {
            clearTimeout(connectionTimeout);
            reject(new Error(`WebSocket connection failed (attempt ${attempt + 1})`));
          };
        });
      };

      let ws: WebSocket | null = null;
      let lastError: Error | null = null;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          ws = await connectWithRetry(attempt);
          break;
        } catch (err) {
          lastError = err as Error;
          if (attempt < maxRetries) {
            await new Promise(r => setTimeout(r, retryDelays[attempt] || 4000));
          }
        }
      }

      if (!ws) {
        console.error('❌ [connectWebSocket] WebSocket connection failed:', lastError?.message);
        setError(`WebSocket connection failed - ${lastError?.message}`);
        return;
      }

      wsRef.current = ws;
      setIsWebSocketConnected(true);

      // Send config using refs to get latest values (agent may have loaded while connecting)
      const cfg = configRef.current;
      ws.send(
        JSON.stringify({
          type: 'config',
          sessionId: cfg.sessionId,
          agentId: cfg.agentId,
          agentName: cfg.agentName,
          language: cfg.language,
          sampleRate: cfg.sampleRate,
          enableIntentClassification: cfg.enableIntentClassification,
          serverLoop: cfg.serverLoop,
          wakeWords: cfg.wakeWords,
          introViaClient: true,
          interactiveLearningEnabled: cfg.interactiveLearningEnabled,
          diarize: cfg.interactiveLearningDiarizationEnabled,
        })
      );

      ws.onmessage = handleWebSocketMessage;

      ws.onerror = () => {
        setError('WebSocket connection error');
        setIsWebSocketConnected(false);
        // Note: onclose will also be called after onerror, which handles state reset
      };

      ws.onclose = (event: CloseEvent) => {
        log('WebSocket closed');
        setIsWebSocketConnected(false);

        if (event.code === 4402) {
          const context = chatAPI.getContext();
          if (
            typeof window !== 'undefined' &&
            (context === 'user-remote' || context === 'public-remote')
          ) {
            window.dispatchEvent(
              new CustomEvent('remoteSessionAuthRequired', {
                detail: { source: 'audio-recorder', reason: 'e2e_decrypt_failed' },
              })
            );
          }
          shouldReconnectRef.current = false;
          setRecordingState('idle');
          setError('Voice encryption failed. Please re-authenticate.');
          return;
        }

        // Don't reconnect if closed for deduplication (replaced by another connection)
        if (event.code === 4000) {
          log('Closed for deduplication - not reconnecting');
          shouldReconnectRef.current = false;
          setRecordingState('idle'); // Reset so WakeWordSummonListener can restart if needed
          return;
        }

        // Auto-reconnect if we should stay connected
        if (shouldReconnectRef.current && reconnectAttemptsRef.current < MAX_RECONNECT_ATTEMPTS) {
          reconnectAttemptsRef.current++;
          log(`Attempting reconnect ${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS}...`);

          reconnectTimeoutRef.current = setTimeout(() => {
            if (shouldReconnectRef.current) {
              void connectWebSocket();
            } else {
              // Reconnection was cancelled - reset state
              setRecordingState('idle');
            }
          }, RECONNECT_DELAY_MS);
        } else {
          // Exhausted reconnection attempts or not supposed to reconnect
          log('Not reconnecting - resetting recording state to idle');
          setRecordingState('idle');
        }
      };

      shouldReconnectRef.current = true;
      reconnectAttemptsRef.current = 0;
      connectingRef.current = false;
      log('WebSocket connected');
    } catch (err: any) {
      console.error('❌ [connectWebSocket] Failed:', err);
      setError(err.message || 'Failed to connect WebSocket');
      connectingRef.current = false;
      setRecordingState('idle'); // Reset so caller can retry
    }
  }, [
    agentId,
    sessionId,
    agentName,
    wakeWords,
    language,
    sampleRate,
    enableIntentClassification,
    serverLoop,
    disabled,
    log,
    getWebSocketUrl,
    handleWebSocketMessage,
  ]);

  // Disconnect WebSocket (call when exiting avatar mode)
  const disconnectWebSocket = useCallback(() => {
    log('Disconnecting WebSocket...');
    shouldReconnectRef.current = false;
    cleanupWebSocket();
  }, [log, cleanupWebSocket]);

  // Send text message through WebSocket (for text input in avatar mode)
  const sendTextMessage = useCallback(
    (text: string) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        console.warn('🎤 [sendTextMessage] WebSocket not connected');
        return;
      }

      log(
        'Sending text message via WebSocket:',
        text.substring(0, 50) + (text.length > 50 ? '...' : '')
      );
      wsRef.current.send(
        JSON.stringify({
          type: 'text_message',
          text,
          sessionId,
        })
      );
    },
    [log, sessionId]
  );

  // Fallback: ScriptProcessorNode for browsers without AudioWorklet
  // Defined before startRecording since it's called from there
  const setupScriptProcessor = useCallback(
    (audioContext: AudioContext, source: MediaStreamAudioSourceNode, ws: WebSocket) => {
      log('Using ScriptProcessorNode fallback');

      const bufferSize = 2048;
      const scriptNode = audioContext.createScriptProcessor(bufferSize, 1, 1);

      scriptNode.onaudioprocess = e => {
        if (ws.readyState !== WebSocket.OPEN) {
          return;
        }

        const inputData = e.inputBuffer.getChannelData(0);
        const pcmData = new Int16Array(inputData.length);

        for (let i = 0; i < inputData.length; i++) {
          const s = Math.max(-1, Math.min(1, inputData[i]));
          pcmData[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }

        const energy = computePcmEnergy(pcmData);
        const now = Date.now();
        let shouldSend = true;

        // Filter audio during TTS playback to avoid echo, but keep quiet speech frames.
        if (isTTSPlayingRef.current) {
          const timeSinceTTSStart = now - ttsStartTimeRef.current;
          const baseline = ttsNoiseFloorRef.current;
          const baselineBargeThreshold = Math.max(
            BARGE_IN_MIN_ENERGY,
            baseline + BARGE_IN_NOISE_MARGIN
          );
          if (energy <= baselineBargeThreshold + TTS_NOISE_FLOOR_HEADROOM) {
            const blended =
              baseline === 0 ? energy : baseline + (energy - baseline) * TTS_NOISE_FLOOR_ALPHA;
            ttsNoiseFloorRef.current = blended;
          }
          const updatedBaseline = ttsNoiseFloorRef.current;
          const bargeInThreshold = Math.max(
            BARGE_IN_MIN_ENERGY,
            updatedBaseline + BARGE_IN_NOISE_MARGIN
          );
          const sendThreshold = Math.max(
            TTS_SEND_MIN_ENERGY,
            updatedBaseline + TTS_SEND_NOISE_MARGIN
          );
          if (timeSinceTTSStart >= BARGE_IN_GRACE_PERIOD_MS && energy >= bargeInThreshold) {
            maybeTriggerBargeIn(energy, now, bargeInThreshold);
          }
          if (energy < sendThreshold) {
            shouldSend = false;
          }
        }

        // Filter echo tail after TTS ends - speakers may still be reverberating
        if (ttsEndTimeRef.current > 0) {
          const timeSinceTTSEnd = now - ttsEndTimeRef.current;
          if (timeSinceTTSEnd < POST_TTS_SILENCE_MS) {
            if (energy < POST_TTS_SILENCE_MIN_ENERGY) {
              shouldSend = false;
            }
          } else {
            // Silence period over, clear the end time
            ttsEndTimeRef.current = 0;
          }
        }

        if (!shouldSend) {
          return;
        }

        // Use wsRef.current to get the latest WS connection
        const currentWs = wsRef.current;
        if (currentWs?.readyState === WebSocket.OPEN) {
          if (e2eEnabledRef.current) {
            encryptBinary(pcmData.buffer)
              .then(encrypted => {
                if (currentWs.readyState === WebSocket.OPEN) {
                  currentWs.send(encrypted);
                }
              })
              .catch(() => {
                // Encryption failed - silently drop packet
              });
          } else {
            currentWs.send(pcmData.buffer);
          }
        }
      };

      source.connect(scriptNode);
      scriptNode.connect(audioContext.destination);

      setRecordingState('recording');
      updateAudioLevel();
    },
    [computePcmEnergy, log, maybeTriggerBargeIn, onEvent, updateAudioLevel]
  );

  // Start recording (mic capture)
  // If WebSocket not connected, connects it first
  const startRecording = useCallback(async () => {
    // Skip if disabled (e.g., overlay window handles audio)
    if (disabled) {
      log('Audio recording disabled - skipping startRecording');
      return;
    }

    // Validate agentId before starting
    if (!agentId || agentId.trim().length === 0) {
      console.error(
        '🎤 [startRecording] No agentId configured, value was:',
        JSON.stringify(agentId)
      );
      setError('No agent ID configured. Cannot start voice chat.');
      setRecordingState('error');
      return;
    }

    try {
      setError(null);
      setTranscription(null);
      setSpeakerSegments([]);
      setRecordingState('connecting');

      log('Starting voice recording...');

      // 1. Connect WebSocket if not already connected
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        await connectWebSocket();
        // Wait a bit for connection to stabilize
        await new Promise(r => setTimeout(r, 100));
      }

      // Verify WS is connected
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        setError('WebSocket not connected');
        setRecordingState('error');
        return;
      }

      const ws = wsRef.current;

      // 2. Get microphone permission
      // Use user-selected device if provided, otherwise auto-detect
      let preferredDeviceId: string | undefined = requestedDeviceId;

      if (isMobileWebView()) {
        const micGranted = await requestMobileMicrophonePermission();
        if (!micGranted) {
          setError('Microphone permission denied');
          setRecordingState('error');
          return;
        }
      }

      if (!preferredDeviceId) {
        // Auto-detect: find a real microphone (avoid virtual devices)
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const audioInputs = devices.filter(d => d.kind === 'audioinput');
          log(`Found ${audioInputs.length} audio input devices`);

          // Filter out virtual audio devices that might capture noise instead of voice
          const virtualDevicePatterns = /virtual|sync|loopback|blackhole|aggregate|soundflower/i;
          const realMics = audioInputs.filter(d => !virtualDevicePatterns.test(d.label));

          // Prefer built-in microphone or first real mic
          const builtInMic = realMics.find(d => /macbook|built-in|internal/i.test(d.label));
          const selectedDevice = builtInMic || realMics[0];

          if (selectedDevice) {
            preferredDeviceId = selectedDevice.deviceId;
            log(
              `Auto-selected microphone: "${selectedDevice.label}" (avoiding ${audioInputs.length - realMics.length} virtual devices)`
            );
          } else if (audioInputs.length > 0) {
            log(`Warning: Only virtual audio devices found, using default`);
          }
        } catch (enumError) {
          log(`Could not enumerate devices: ${enumError}`);
        }
      } else {
        log(`Using user-selected microphone: ${preferredDeviceId.substring(0, 8)}...`);
      }

      // Enable browser's built-in audio processing for echo cancellation
      // This prevents TTS audio from speakers being picked up by the mic
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: preferredDeviceId ? { exact: preferredDeviceId } : undefined,
          channelCount: 1,
          sampleRate,
          // Enable browser's built-in audio processing
          echoCancellation: true, // Filter TTS audio from speakers
          noiseSuppression: true, // Reduce background noise
          autoGainControl: true, // Normalize mic levels
        },
      });

      mediaStreamRef.current = stream;

      // Log which audio device is being used and verify echo cancellation
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        const settings = audioTrack.getSettings();
        log(
          `Got microphone access - Device: "${audioTrack.label}", ID: ${settings.deviceId?.substring(0, 8)}..., Sample Rate: ${settings.sampleRate}Hz`
        );
        // Log echo cancellation status - critical for voice mode
        log(
          `Audio processing: echoCancellation=${settings.echoCancellation ?? 'unknown'}, noiseSuppression=${settings.noiseSuppression ?? 'unknown'}, autoGainControl=${settings.autoGainControl ?? 'unknown'}`
        );
        if (settings.echoCancellation === false) {
          console.warn(
            '⚠️ [AudioRecorder] Echo cancellation NOT active - TTS audio may be picked up by mic'
          );
        }
      } else {
        log('Got microphone access - No audio track info available');
      }

      // 3. Set up AudioContext and AudioWorklet
      const audioContext = new AudioContext({ sampleRate });
      audioContextRef.current = audioContext;

      // Create analyser for visualization
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.12;
      analyserRef.current = analyser;

      // Create source from microphone
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);

      // 4. Set up audio capture
      // On mobile WebView, AudioWorklet blob URLs may be blocked, so use ScriptProcessor
      const useMobileWorkAround = isMobileWebView();
      if (useMobileWorkAround) {
        log('Mobile WebView detected, using ScriptProcessor');
        setupScriptProcessor(audioContext, source, ws);
      } else {
        // Try AudioWorklet first (better performance)
        try {
          // Create worklet from inline code
          const blob = new Blob([AUDIO_WORKLET_CODE], { type: 'application/javascript' });
          const workletUrl = URL.createObjectURL(blob);
          workletBlobUrlRef.current = workletUrl;

          await audioContext.audioWorklet.addModule(workletUrl);

          const workletNode = new AudioWorkletNode(audioContext, 'pcm-processor');
          workletNodeRef.current = workletNode;

          // Handle PCM data from worklet
          workletNode.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
            const pcmData = new Int16Array(e.data);
            const energy = computePcmEnergy(pcmData);
            const now = Date.now();
            let shouldSend = true;

            if (isTTSPlayingRef.current) {
              const timeSinceTTSStart = now - ttsStartTimeRef.current;
              const baseline = ttsNoiseFloorRef.current;
              const baselineBargeThreshold = Math.max(
                BARGE_IN_MIN_ENERGY,
                baseline + BARGE_IN_NOISE_MARGIN
              );
              if (energy <= baselineBargeThreshold + TTS_NOISE_FLOOR_HEADROOM) {
                const blended =
                  baseline === 0 ? energy : baseline + (energy - baseline) * TTS_NOISE_FLOOR_ALPHA;
                ttsNoiseFloorRef.current = blended;
              }
              const updatedBaseline = ttsNoiseFloorRef.current;
              const bargeInThreshold = Math.max(
                BARGE_IN_MIN_ENERGY,
                updatedBaseline + BARGE_IN_NOISE_MARGIN
              );
              const sendThreshold = Math.max(
                TTS_SEND_MIN_ENERGY,
                updatedBaseline + TTS_SEND_NOISE_MARGIN
              );
              if (timeSinceTTSStart >= BARGE_IN_GRACE_PERIOD_MS && energy >= bargeInThreshold) {
                maybeTriggerBargeIn(energy, now, bargeInThreshold);
              }
              if (energy < sendThreshold) {
                shouldSend = false;
              }
              // Don't send client-side interrupt events - let the server validate intent
              // Server will send 'interrupt' or 'session_stop_command' after validating
              // that the user's speech is a real command and not noise/echo
            }

            if (ttsEndTimeRef.current > 0) {
              const timeSinceTTSEnd = now - ttsEndTimeRef.current;
              if (timeSinceTTSEnd < POST_TTS_SILENCE_MS) {
                if (energy < POST_TTS_SILENCE_MIN_ENERGY) {
                  shouldSend = false;
                }
              } else {
                ttsEndTimeRef.current = 0;
              }
            }

            if (!shouldSend) {
              return;
            }
            // Use wsRef.current to get the latest WS connection
            const currentWs = wsRef.current;
            if (currentWs?.readyState === WebSocket.OPEN) {
              // Encrypt audio if E2E is enabled
              if (e2eEnabledRef.current) {
                encryptBinary(pcmData.buffer)
                  .then(encrypted => {
                    if (currentWs.readyState === WebSocket.OPEN) {
                      currentWs.send(encrypted);
                    }
                  })
                  .catch(err => {
                    console.error('❌ [AudioRecorder] Failed to encrypt audio:', err);
                  });
              } else {
                currentWs.send(pcmData.buffer);
              }
            }
          };

          // Connect: source -> worklet
          source.connect(workletNode);

          // Start audio level visualization
          updateAudioLevel();
          setRecordingState('recording');
          log('Audio pipeline ready');
        } catch (workletError) {
          console.error('❌ AudioWorklet setup failed:', workletError);
          // Fallback: use ScriptProcessorNode (deprecated but widely supported)
          setupScriptProcessor(audioContext, source, ws);
        }
      }
    } catch (err: any) {
      console.error('❌ Failed to start recording:', err);
      cleanupMic();

      let errorMessage = err.message || 'Failed to start recording';
      if (err.name === 'NotAllowedError') {
        errorMessage = 'Microphone permission denied';
      } else if (err.name === 'NotFoundError') {
        errorMessage = 'No microphone found';
      }

      setError(errorMessage);
      setRecordingState('error');
      throw err;
    }
  }, [
    agentId,
    sampleRate,
    disabled,
    log,
    cleanupMic,
    connectWebSocket,
    computePcmEnergy,
    maybeTriggerBargeIn,
    updateAudioLevel,
    onEvent,
    requestedDeviceId,
    setupScriptProcessor,
  ]);

  // Stop recording (mic only, WebSocket stays open)
  const stopRecording = useCallback(async (): Promise<null> => {
    try {
      log('Stopping mic capture (WebSocket stays open)...');

      // Send stop message to server to signal mic capture ended
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'mic_stop' }));
        // Give server time to process final audio
        await new Promise(resolve => setTimeout(resolve, 200));
      }

      // Only clean up mic resources, not WebSocket
      cleanupMic();
      setRecordingState('idle');
      setIsSpeaking(false);
      setAudioLevel(0);
    } catch (err: any) {
      console.error('❌ Failed to stop recording:', err);
      cleanupMic();
      setError(err.message || 'Failed to stop recording');
      setRecordingState('error');
    }

    return null;
  }, [log, cleanupMic]);

  // Cancel recording (mic only, WebSocket stays open)
  const cancelRecording = useCallback(() => {
    log('Canceling mic capture...');
    cleanupMic();
    setRecordingState('idle');
    setError(null);
    setIsSpeaking(false);
    setAudioLevel(0);
    setTranscription(null);
  }, [log, cleanupMic]);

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
    transcription,
    speakerSegments,
    llmResponse,
    // New: WebSocket lifecycle (independent of mic)
    isWebSocketConnected,
    isWebSocketTTSPlaying,
    connectWebSocket,
    disconnectWebSocket,
    sendTextMessage,
  };
}
