import { useCallback, useEffect, useRef, useState } from 'react';
import { chatAPI } from '../api/chat-api';
import { getRemoteSessionToken, getAccessTokenFromCookie } from '../config/api';
import { encryptBinary, decryptBinary, isE2EEncryptionReady } from '../utils/requestEncryption';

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
    | 'tts_start'
    | 'tts_end'
    | 'interrupt'
    | 'session_stop_command'
    | 'voice_approval_result'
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
  /** Spoken response for TTS (for voice_approval_result) */
  spokenResponse?: string;
  /** Original transcription that triggered approval (for voice_approval_result) */
  originalTranscription?: string;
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
  /** Language for STT (default: 'en') */
  language?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Whether TTS is currently playing (pause capture to avoid echo) */
  isTTSPlaying?: boolean;
  /** Enable continuous listening mode (filters noise/background speech) */
  continuousListening?: boolean;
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
}

// Audio worklet processor code as a string
const AUDIO_WORKLET_CODE = `
class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.bufferSize = 4096;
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
    language = 'en',
    debug = false,
    isTTSPlaying = false,
    continuousListening = false,
    onTranscription,
    onPartialTranscription,
    onTranscriptionFiltered,
    onTTSAudio,
    onLLMResponse,
    onEvent,
  } = options;

  const [recordingState, setRecordingState] = useState<RecordingState>('idle');
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [llmResponse, setLlmResponse] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [transcription, setTranscription] = useState<string | null>(null);
  const [speakerSegments, setSpeakerSegments] = useState<SpeakerSegment[]>([]);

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
  // Track when TTS started to add a grace period before barge-in detection
  const ttsStartTimeRef = useRef<number>(0);
  // Grace period in ms before barge-in detection is enabled after TTS starts
  const BARGE_IN_GRACE_PERIOD_MS = 800;
  // Track if E2E encryption is enabled for this session
  const e2eEnabledRef = useRef<boolean>(false);

  // Sync TTS playing state to ref
  useEffect(() => {
    const wasTTSPlaying = isTTSPlayingRef.current;
    isTTSPlayingRef.current = isTTSPlaying;
    if (!isTTSPlaying) {
      bargeInSentRef.current = false;
      ttsStartTimeRef.current = 0;
    } else if (!wasTTSPlaying && isTTSPlaying) {
      // TTS just started - record the start time for grace period
      ttsStartTimeRef.current = Date.now();
      console.log(
        '🎤 [AudioRecorder] TTS started, grace period until:',
        new Date(ttsStartTimeRef.current + BARGE_IN_GRACE_PERIOD_MS).toISOString()
      );
    }
  }, [isTTSPlaying]);

  // Update WebSocket config when sessionId changes (e.g., when currentSession loads)
  // This ensures voice approvals work correctly with the actual chat session ID
  useEffect(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    console.log('🎤 [AudioRecorder] Updating session config with new sessionId:', sessionId);
    ws.send(
      JSON.stringify({
        type: 'config',
        sessionId,
        agentId,
        agentName,
        language,
        sampleRate,
        continuousListening,
        introViaClient: true,
      })
    );
  }, [sessionId, agentId, agentName, language, sampleRate, continuousListening]);

  // Log helper
  const log = useCallback(
    (...args: any[]) => {
      if (debug) {
        console.log('🎤 [AudioRecorder]', ...args);
      }
    },
    [debug]
  );

  // Clean up resources
  const cleanup = useCallback(() => {
    log('Cleaning up...');

    // Stop animation frame
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    // Close WebSocket
    if (wsRef.current) {
      if (wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.close();
      }
      wsRef.current = null;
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
      } catch (e) {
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
        console.log('[useAudioRecorder] Received voice event:', msg.type, msg.text || '');
        log('Voice event:', msg.type, msg);
        onEvent?.(msg);

        switch (msg.type) {
          case 'connected':
            log('WebSocket connected, voice session:', msg.data?.voiceSessionId);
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
              console.log('[useAudioRecorder] Setting transcription:', msg.text);
              setTranscription(msg.text);
              // Update speaker segments if available
              const segments = msg.speakers || [];
              setSpeakerSegments(segments);
              console.log('[useAudioRecorder] Calling onTranscription callback');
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
            // The thought bubble will show when LLM starts processing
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

          case 'tts_start':
            // Don't change recording state - stay in recording mode
            break;

          case 'tts_end':
            // Already in recording state - no change needed
            break;

          case 'interrupt':
            // User interrupted the assistant - notify callback to stop TTS playback
            log('Interrupt detected - user speaking over assistant');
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
              spokenResponse: msg.spokenResponse,
              originalTranscription: msg.originalTranscription,
              timestamp: msg.timestamp,
            });
            break;

          case 'error':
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
  const getWebSocketUrl = useCallback((): string => {
    const context = chatAPI.getContext();
    const streamUrl = chatAPI.getActiveSessionsStreamUrl();

    console.log('🎤 [AudioRecorder] getWebSocketUrl() called');
    console.log('🎤 [AudioRecorder]   context:', context);
    console.log('🎤 [AudioRecorder]   streamUrl from chatAPI:', streamUrl);
    console.log('🎤 [AudioRecorder]   window.location.origin:', window.location.origin);
    console.log('🎤 [AudioRecorder]   window.__API_BASE_URL__:', (window as any).__API_BASE_URL__);
    console.log(
      '🎤 [AudioRecorder]   window.__REMOTE_CHAT_API_BASE_PATH__:',
      (window as any).__REMOTE_CHAT_API_BASE_PATH__
    );

    // Handle relative URLs by using window.location as base
    const baseUrl = streamUrl.startsWith('http')
      ? new URL(streamUrl)
      : new URL(streamUrl, window.location.origin);

    console.log('🎤 [AudioRecorder]   parsed baseUrl:', baseUrl.href);

    // Construct WebSocket URL through worker/tunnel
    const protocol = baseUrl.protocol === 'https:' ? 'wss:' : 'ws:';

    let wsPath = '/voice/ws';
    if (context === 'user-remote') {
      wsPath = '/remote-access/user/api/voice/ws';
    } else if (context === 'public-remote') {
      wsPath = '/remote-access/public/api/voice/ws';
    }

    console.log('🎤 [AudioRecorder]   wsPath:', wsPath);

    // Build query params for remote contexts
    // WebSocket API doesn't support custom headers, so we pass auth via query params
    const queryParams = new URLSearchParams();
    if (context === 'user-remote' || context === 'public-remote') {
      // Add agentId for routing
      if (agentId) {
        queryParams.set('agentId', agentId);
      }
      // Add remote session token for authentication
      // This is the 2FA-verified session token, not the raw OAuth credential
      const sessionToken = getRemoteSessionToken();
      console.log(
        '🎤 [AudioRecorder]   remoteSessionToken:',
        sessionToken ? `${sessionToken.substring(0, 8)}...` : 'MISSING'
      );
      if (sessionToken) {
        queryParams.set('remoteSession', sessionToken);
      } else {
        console.warn(
          '🎤 [AudioRecorder] WARNING: No remote session token available for WebSocket auth'
        );
      }

      // Add OAuth access token for mobile WebSocket auth (cookies may not be sent)
      const accessToken = getAccessTokenFromCookie();
      console.log(
        '🎤 [AudioRecorder]   accessToken from cookie:',
        accessToken ? `${accessToken.substring(0, 8)}...` : 'MISSING'
      );
      if (accessToken) {
        queryParams.set('token', accessToken);
      }

      // Signal E2E encryption if enabled
      if (e2eEnabledRef.current) {
        queryParams.set('e2e', '1');
        console.log('🎤 [AudioRecorder]   E2E encryption: enabled');
      }
    }

    const queryString = queryParams.toString();
    const wsHost = baseUrl.host;

    const wsUrl = `${protocol}//${wsHost}${wsPath}${queryString ? '?' + queryString : ''}`;

    // Also construct the equivalent HTTP URL for testing
    const httpTestUrl = `${baseUrl.protocol}//${wsHost}${wsPath}${queryString ? '?' + queryString : ''}`;
    console.log('🎤 [AudioRecorder] -------- Final WebSocket URL --------');
    console.log('🎤 [AudioRecorder] WebSocket URL:', wsUrl);
    console.log('🎤 [AudioRecorder] HTTP equivalent (for curl test):', httpTestUrl);
    console.log('🎤 [AudioRecorder] curl test command:');
    console.log(
      `🎤 [AudioRecorder]   curl -v -N -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGVzdA==" "${httpTestUrl}"`
    );
    console.log('🎤 [AudioRecorder] -----------------------------------');

    return wsUrl;
  }, [agentId]);

  // Start recording
  const startRecording = useCallback(async () => {
    const t0 = performance.now();
    const logTiming = (step: string) =>
      console.log(`🎤 [startRecording] ${step} @ ${(performance.now() - t0).toFixed(0)}ms`);

    logTiming('START');
    console.log(
      '🎤 [startRecording] Called with agentId:',
      JSON.stringify(agentId),
      'sessionId:',
      sessionId
    );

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

      // Check if E2E encryption is available for remote contexts
      const context = chatAPI.getContext();
      if (context === 'user-remote' || context === 'public-remote') {
        const e2eReady = await isE2EEncryptionReady();
        e2eEnabledRef.current = e2eReady;
        console.log('🎤 [AudioRecorder] E2E encryption ready:', e2eReady);
      } else {
        e2eEnabledRef.current = false;
      }

      log('Starting voice recording...');
      logTiming('setRecordingState(connecting)');

      // 1. Get microphone permission
      // Note: Disable browser audio processing - it can be too aggressive and filter out speech
      // We handle noise/silence detection on the backend instead
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      mediaStreamRef.current = stream;
      logTiming('getUserMedia complete');
      log('Got microphone access');

      // Log which microphone is being used
      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length > 0) {
        const track = audioTracks[0];
        const settings = track.getSettings();
        console.log('🎤 [AudioRecorder] Active microphone:', {
          label: track.label,
          deviceId: settings.deviceId,
          channelCount: settings.channelCount,
          sampleRate: settings.sampleRate,
          echoCancellation: settings.echoCancellation,
          noiseSuppression: settings.noiseSuppression,
          autoGainControl: settings.autoGainControl,
        });
      }

      // 2. Set up AudioContext and AudioWorklet
      const audioContext = new AudioContext({ sampleRate });
      audioContextRef.current = audioContext;

      // Verify the actual sample rate (browsers may not honor the requested rate)
      console.log(
        `🎤 [AudioRecorder] AudioContext created: requested=${sampleRate}Hz, actual=${audioContext.sampleRate}Hz`
      );
      if (audioContext.sampleRate !== sampleRate) {
        console.warn(
          `⚠️ [AudioRecorder] Sample rate mismatch! Requested ${sampleRate}Hz but got ${audioContext.sampleRate}Hz. Audio may sound distorted.`
        );
      }

      // Create analyser for visualization
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.12;
      analyserRef.current = analyser;

      // Create source from microphone
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);

      // 3. Connect to WebSocket with retry logic
      logTiming('Starting WebSocket connection');
      const wsUrl = getWebSocketUrl();
      const maxRetries = 3;
      const retryDelays = [1000, 2000, 4000]; // Exponential backoff

      console.log('🎤 [AudioRecorder] ========== WebSocket Connection Debug ==========');
      console.log('🎤 [AudioRecorder] Target WebSocket URL:', wsUrl);
      console.log('🎤 [AudioRecorder] Context:', chatAPI.getContext());
      console.log('🎤 [AudioRecorder] AgentId:', agentId);
      console.log('🎤 [AudioRecorder] SessionId:', sessionId);
      console.log('🎤 [AudioRecorder] Window location:', window.location.href);
      console.log('🎤 [AudioRecorder] =================================================');

      const connectWithRetry = async (attempt: number): Promise<WebSocket> => {
        return new Promise((resolve, reject) => {
          const attemptLabel = attempt === 0 ? 'Initial' : `Retry ${attempt}/${maxRetries}`;
          console.log(`🔄 [AudioRecorder] ${attemptLabel} connection attempt to: ${wsUrl}`);

          const ws = new WebSocket(wsUrl);
          ws.binaryType = 'arraybuffer';

          const connectionTimeout = setTimeout(() => {
            if (ws.readyState === WebSocket.CONNECTING) {
              console.error(
                `❌ [AudioRecorder] ${attemptLabel} timed out after 5s (readyState: ${ws.readyState})`
              );
              ws.close();
              reject(new Error(`Connection timeout (attempt ${attempt + 1})`));
            }
          }, 5000);

          ws.onopen = () => {
            console.log(
              `✅ [AudioRecorder] ${attemptLabel} succeeded! readyState: ${ws.readyState}`
            );
            clearTimeout(connectionTimeout);
            resolve(ws);
          };

          ws.onerror = event => {
            console.error(`❌ [AudioRecorder] ${attemptLabel} failed with error:`, event);
            console.error(`❌ [AudioRecorder] WebSocket URL was: ${wsUrl}`);
            console.error(`❌ [AudioRecorder] readyState at error: ${ws.readyState}`);
            clearTimeout(connectionTimeout);
            reject(new Error(`WebSocket connection failed (attempt ${attempt + 1})`));
          };

          ws.onclose = event => {
            console.log(
              `🔌 [AudioRecorder] ${attemptLabel} WebSocket closed: code=${event.code}, reason="${event.reason}", wasClean=${event.wasClean}`
            );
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
        console.error('❌ [AudioRecorder] ========== ALL ATTEMPTS FAILED ==========');
        console.error('❌ [AudioRecorder] WebSocket URL was:', wsUrl);
        console.error('❌ [AudioRecorder] Last error:', lastError?.message);
        console.error('❌ [AudioRecorder] Total attempts:', maxRetries + 1);
        console.error('❌ [AudioRecorder] To debug, try this curl command in terminal:');
        const httpUrl = wsUrl.replace('wss://', 'https://').replace('ws://', 'http://');
        console.error(
          `❌ [AudioRecorder]   curl -v -N -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: dGVzdA==" "${httpUrl}"`
        );
        console.error('❌ [AudioRecorder] ==========================================');
        setError(
          `WebSocket connection failed after ${maxRetries + 1} attempts - ${lastError?.message}`
        );
        setRecordingState('error');
        cleanup();
        return;
      }

      wsRef.current = ws;
      logTiming('WebSocket connected');

      // Send config now that we're connected
      ws.send(
        JSON.stringify({
          type: 'config',
          sessionId,
          agentId,
          agentName,
          language,
          sampleRate,
          continuousListening,
          introViaClient: true,
        })
      );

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
          logTiming('AudioWorklet module loaded');

          const workletNode = new AudioWorkletNode(audioContext, 'pcm-processor');
          workletNodeRef.current = workletNode;

          // Handle PCM data from worklet
          // Debug frame counter
          let clientFrameCount = 0;

          workletNode.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
            const pcmData = new Int16Array(e.data);
            const energy = computePcmEnergy(pcmData);
            clientFrameCount++;

            // Log energy every 50 frames (~1 second)
            if (clientFrameCount % 50 === 0) {
              console.log(
                `🎤 [Client] Sending audio | Energy: ${energy.toFixed(4)} | Frame: ${clientFrameCount} | WS: ${ws.readyState === WebSocket.OPEN ? 'OPEN' : 'CLOSED'}`
              );
            }

            if (isTTSPlayingRef.current) {
              // Only filter very quiet audio during TTS to allow barge-in with quieter mics
              // Use higher threshold (0.02) to avoid false positives from ambient noise or TTS bleedthrough
              if (energy < 0.02) {
                return;
              }
              // Check if we're still in the grace period after TTS started
              const now = Date.now();
              const timeSinceTTSStart = now - ttsStartTimeRef.current;
              if (timeSinceTTSStart < BARGE_IN_GRACE_PERIOD_MS) {
                // Still in grace period - don't trigger barge-in yet
                return;
              }
              if (!bargeInSentRef.current) {
                bargeInSentRef.current = true;
                console.log(
                  `🎤 [AudioRecorder] Barge-in detected! Energy: ${energy.toFixed(4)}, time since TTS start: ${timeSinceTTSStart}ms`
                );
                onEvent?.({ type: 'interrupt', timestamp: now });
              }
            }
            if (ws.readyState === WebSocket.OPEN) {
              // Encrypt audio if E2E is enabled
              if (e2eEnabledRef.current) {
                encryptBinary(pcmData.buffer)
                  .then(encrypted => {
                    if (ws.readyState === WebSocket.OPEN) {
                      ws.send(encrypted);
                    }
                  })
                  .catch(err => {
                    console.error('❌ [AudioRecorder] Failed to encrypt audio:', err);
                  });
              } else {
                ws.send(pcmData.buffer);
              }
            }
          };

          // Connect: source -> worklet
          source.connect(workletNode);

          // Start audio level visualization
          updateAudioLevel();
          setRecordingState('recording');
          logTiming('setRecordingState(recording) - READY');

          log('Audio pipeline ready');
        } catch (workletError) {
          console.error('❌ AudioWorklet setup failed:', workletError);
          // Fallback: use ScriptProcessorNode (deprecated but widely supported)
          setupScriptProcessor(audioContext, source, ws);
        }
      }

      ws.onmessage = handleWebSocketMessage;

      ws.onerror = e => {
        console.error('❌ [AudioRecorder] WebSocket error:', e);
        console.error('❌ [AudioRecorder] WebSocket URL was:', wsUrl);
        console.error('❌ [AudioRecorder] WebSocket readyState:', ws.readyState);
        setError(`WebSocket connection error - connection lost`);
        setRecordingState('error');
      };

      ws.onclose = e => {
        console.log('🎤 [AudioRecorder] WebSocket closed, code:', e.code, 'reason:', e.reason);
        log('WebSocket closed');
        if (recordingState !== 'idle' && recordingState !== 'error') {
          setRecordingState('idle');
        }
      };
    } catch (err: any) {
      console.error('❌ Failed to start recording:', err);
      cleanup();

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
    sessionId,
    agentId,
    sampleRate,
    language,
    log,
    cleanup,
    getWebSocketUrl,
    handleWebSocketMessage,
    computePcmEnergy,
    updateAudioLevel,
    onEvent,
    recordingState,
  ]);

  // Fallback: ScriptProcessorNode for browsers without AudioWorklet
  const setupScriptProcessor = useCallback(
    (audioContext: AudioContext, source: MediaStreamAudioSourceNode, ws: WebSocket) => {
      console.log('🎤 [AudioRecorder] Setting up ScriptProcessorNode fallback');
      log('Using ScriptProcessorNode fallback');

      const bufferSize = 4096;
      const scriptNode = audioContext.createScriptProcessor(bufferSize, 1, 1);
      let packetCount = 0;

      scriptNode.onaudioprocess = e => {
        if (ws.readyState !== WebSocket.OPEN) {
          if (packetCount === 0) {
            console.log('🎤 [AudioRecorder] WebSocket not open, state:', ws.readyState);
          }
          return;
        }

        const inputData = e.inputBuffer.getChannelData(0);
        const pcmData = new Int16Array(inputData.length);

        for (let i = 0; i < inputData.length; i++) {
          const s = Math.max(-1, Math.min(1, inputData[i]));
          pcmData[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }

        const energy = computePcmEnergy(pcmData);
        if (isTTSPlayingRef.current) {
          // Only filter very quiet audio during TTS to allow barge-in with quieter mics
          // Use higher threshold (0.02) to avoid false positives from ambient noise or TTS bleedthrough
          if (energy < 0.02) {
            return;
          }
          // Check if we're still in the grace period after TTS started
          const now = Date.now();
          const timeSinceTTSStart = now - ttsStartTimeRef.current;
          if (timeSinceTTSStart < BARGE_IN_GRACE_PERIOD_MS) {
            // Still in grace period - don't trigger barge-in yet
            return;
          }
          if (!bargeInSentRef.current) {
            bargeInSentRef.current = true;
            console.log(
              `🎤 [AudioRecorder] Barge-in detected! Energy: ${energy.toFixed(4)}, time since TTS start: ${timeSinceTTSStart}ms`
            );
            onEvent?.({ type: 'interrupt', timestamp: now });
          }
        }

        // Encrypt audio if E2E is enabled
        if (e2eEnabledRef.current) {
          encryptBinary(pcmData.buffer)
            .then(encrypted => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(encrypted);
              }
            })
            .catch(err => {
              console.error('❌ [AudioRecorder] Failed to encrypt audio:', err);
            });
        } else {
          ws.send(pcmData.buffer);
        }
        packetCount++;
        if (packetCount === 1 || packetCount % 100 === 0) {
          console.log(
            '🎤 [AudioRecorder] Sent audio packet',
            packetCount,
            'bytes:',
            pcmData.buffer.byteLength
          );
        }
      };

      source.connect(scriptNode);
      scriptNode.connect(audioContext.destination);
      console.log('🎤 [AudioRecorder] ScriptProcessor connected to audio graph');

      setRecordingState('recording');
      updateAudioLevel();
    },
    [computePcmEnergy, log, onEvent, updateAudioLevel]
  );

  // Stop recording
  const stopRecording = useCallback(async (): Promise<null> => {
    try {
      log('Stopping recording...');

      // Send stop message to server
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'stop' }));
        // Give server time to process final audio
        await new Promise(resolve => setTimeout(resolve, 500));
      }

      cleanup();
      setRecordingState('idle');
      setIsSpeaking(false);
      setAudioLevel(0);
    } catch (err: any) {
      console.error('❌ Failed to stop recording:', err);
      cleanup();
      setError(err.message || 'Failed to stop recording');
      setRecordingState('error');
    }

    return null;
  }, [log, cleanup]);

  // Cancel recording (no processing)
  const cancelRecording = useCallback(() => {
    log('Canceling recording...');
    cleanup();
    setRecordingState('idle');
    setError(null);
    setIsSpeaking(false);
    setAudioLevel(0);
    setTranscription(null);
  }, [log, cleanup]);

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
  };
}
