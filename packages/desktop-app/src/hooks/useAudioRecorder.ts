import { useCallback, useEffect, useRef, useState } from 'react';
import { chatAPI } from '../api/chat-api';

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
    | 'processing'
    | 'llm_start'
    | 'llm_chunk'
    | 'llm_end'
    | 'tts_start'
    | 'tts_end'
    | 'interrupt'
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
}

interface UseAudioRecorderOptions {
  /** Agent ID to use for LLM responses (required for voice chat) */
  agentId: string;
  /** Chat session ID for context */
  sessionId?: string;
  /** Sample rate for recording (default: 16000) */
  sampleRate?: number;
  /** Language for STT (default: 'en') */
  language?: string;
  /** Enable debug logging */
  debug?: boolean;
  /** Whether TTS is currently playing (pause capture to avoid echo) */
  isTTSPlaying?: boolean;
  /** Callback when user speech is transcribed */
  onTranscription?: (text: string, speakers?: SpeakerSegment[]) => void;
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
    sampleRate = 16000,
    language = 'en',
    debug = false,
    isTTSPlaying = false,
    onTranscription,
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

  // Sync TTS playing state to ref
  useEffect(() => {
    isTTSPlayingRef.current = isTTSPlaying;
  }, [isTTSPlaying]);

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

  // Clean up on unmount
  useEffect(() => {
    return () => {
      cleanup();
    };
  }, [cleanup]);

  // Update audio level visualization
  const updateAudioLevel = useCallback(() => {
    if (!analyserRef.current) {
      setAudioLevel(0);
      return;
    }

    const analyser = analyserRef.current;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(dataArray);

    // Calculate RMS for level representation
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      sum += dataArray[i] * dataArray[i];
    }
    const rms = Math.sqrt(sum / dataArray.length);
    const normalizedLevel = Math.min(1, rms / 128);

    setAudioLevel(normalizedLevel);

    // Continue animation if recording
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
    }
  }, []);

  // Handle WebSocket message
  const handleWebSocketMessage = useCallback(
    (event: MessageEvent) => {
      // Binary message = TTS audio
      if (event.data instanceof ArrayBuffer || event.data instanceof Blob) {
        log(
          'Received TTS audio:',
          event.data instanceof Blob ? event.data.size : event.data.byteLength,
          'bytes'
        );

        if (event.data instanceof Blob) {
          event.data.arrayBuffer().then(buffer => {
            onTTSAudio?.(buffer);
          });
        } else {
          onTTSAudio?.(event.data);
        }
        return;
      }

      // JSON message
      try {
        const msg = JSON.parse(event.data) as VoiceEvent;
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
              setTranscription(msg.text);
              // Update speaker segments if available
              const segments = msg.speakers || [];
              setSpeakerSegments(segments);
              onTranscription?.(msg.text, segments.length > 0 ? segments : undefined);
            }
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

          case 'error':
            setError(msg.message || 'Voice processing error');
            break;
        }
      } catch (e) {
        log('Failed to parse WebSocket message:', e);
      }
    },
    [log, onEvent, onTranscription, onTTSAudio, onLLMResponse]
  );

  // Get WebSocket URL based on context
  const getWebSocketUrl = useCallback((): string => {
    const context = chatAPI.getContext();
    const streamUrl = chatAPI.getActiveSessionsStreamUrl();

    // Handle relative URLs by using window.location as base
    const baseUrl = streamUrl.startsWith('http')
      ? new URL(streamUrl)
      : new URL(streamUrl, window.location.origin);

    // Construct WebSocket URL
    const protocol = baseUrl.protocol === 'https:' ? 'wss:' : 'ws:';

    let wsPath = '/voice/ws';
    if (context === 'user-remote') {
      wsPath = '/remote-access/user/api/voice/ws';
    } else if (context === 'public-remote') {
      wsPath = '/remote-access/public/api/voice/ws';
    }

    return `${protocol}//${baseUrl.host}${wsPath}`;
  }, []);

  // Start recording
  const startRecording = useCallback(async () => {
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

      log('Starting voice recording...');

      // 1. Get microphone permission
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      mediaStreamRef.current = stream;
      log('Got microphone access');

      // 2. Set up AudioContext and AudioWorklet
      const audioContext = new AudioContext({ sampleRate });
      audioContextRef.current = audioContext;

      // Create analyser for visualization
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyserRef.current = analyser;

      // Create source from microphone
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);

      // 3. Connect to WebSocket
      const wsUrl = getWebSocketUrl();
      console.log('🎤 [AudioRecorder] Connecting to WebSocket:', wsUrl);
      log('Connecting to WebSocket:', wsUrl);

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.binaryType = 'arraybuffer';

      // Connection timeout to prevent stuck 'connecting' state
      let connectionTimeout: ReturnType<typeof setTimeout> | null = setTimeout(() => {
        if (ws.readyState === WebSocket.CONNECTING) {
          console.error('❌ [AudioRecorder] WebSocket connection timeout');
          ws.close();
          setError('Connection timeout - server may be unreachable');
          setRecordingState('error');
          cleanup();
        }
      }, 10000); // 10 second timeout

      ws.onopen = async () => {
        // Clear connection timeout
        if (connectionTimeout) {
          clearTimeout(connectionTimeout);
          connectionTimeout = null;
        }
        console.log('🎤 [AudioRecorder] WebSocket connected!');
        log('WebSocket connected');

        // Send config
        const configMsg = {
          type: 'config',
          sessionId,
          agentId,
          language,
          sampleRate,
          introViaClient: true,
        };
        console.log('🎤 [AudioRecorder] Sending config:', configMsg);
        ws.send(JSON.stringify(configMsg));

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
              // Skip sending audio while TTS is playing to avoid echo
              if (isTTSPlayingRef.current) {
                return;
              }
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(e.data);
              }
            };

            // Connect: source -> worklet
            source.connect(workletNode);

            // Start audio level visualization
            updateAudioLevel();

            log('Audio pipeline ready');
          } catch (workletError) {
            console.error('❌ AudioWorklet setup failed:', workletError);
            // Fallback: use ScriptProcessorNode (deprecated but widely supported)
            setupScriptProcessor(audioContext, source, ws);
          }
        }
      };

      ws.onmessage = handleWebSocketMessage;

      ws.onerror = e => {
        if (connectionTimeout) {
          clearTimeout(connectionTimeout);
          connectionTimeout = null;
        }
        console.error('❌ [AudioRecorder] WebSocket error:', e);
        console.error('❌ [AudioRecorder] WebSocket URL was:', wsUrl);
        console.error('❌ [AudioRecorder] WebSocket readyState:', ws.readyState);
        setError(`WebSocket connection error - check if server is running at ${wsUrl}`);
        setRecordingState('error');
      };

      ws.onclose = e => {
        if (connectionTimeout) {
          clearTimeout(connectionTimeout);
          connectionTimeout = null;
        }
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
    updateAudioLevel,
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
        // Skip sending audio while TTS is playing to avoid echo
        if (isTTSPlayingRef.current) {
          return;
        }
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

        ws.send(pcmData.buffer);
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
    [log, updateAudioLevel]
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
