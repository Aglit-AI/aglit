/**
 * Voice WebSocket Service
 *
 * Real-time bidirectional voice streaming over WebSocket.
 * This service handles ONLY audio capture, VAD, and STT.
 * LLM and TTS are handled by the client via the regular chat API.
 *
 * Protocol:
 * - Client sends: Binary audio frames (PCM 16-bit, mono, 16kHz)
 * - Server sends: JSON messages for events
 *
 * Message types (JSON):
 * - { type: 'config', sampleRate: 16000, language: 'en', sessionId: '...', agentId: '...' }
 * - { type: 'vad_start' } - Speech detected
 * - { type: 'vad_end' } - Speech ended
 * - { type: 'transcription_partial', text: '...' } - Partial transcription while speaking
 * - { type: 'transcription', text: '...', speakers?: SpeakerTranscription[], speakerCount: number }
 *   - speakers: Array of { speaker: 'SPEAKER_00', text: '...', start: 0.0, end: 1.5 }
 * - { type: 'interrupt' } - User speaking while processing (barge-in)
 * - { type: 'error', message: '...' }
 *
 * Client Flow:
 * 1. Receive 'transcription_partial' events while speaking (for live preview)
 * 2. Receive final 'transcription' event when speech ends
 * 3. Call regular chat sendMessage API with transcription text
 * 4. Streaming response shows in thought bubble
 * 5. When p1_system speak tool executes, play TTS audio
 * 6. On 'interrupt' event, cancel current session and stop TTS
 */

import { WebSocket, WebSocketServer } from 'ws';
import { IncomingMessage } from 'http';
import {
  createStreamingSession,
  prewarmStreamingSTT,
  isStreamingAvailable,
  StreamingSession,
  STTStreamEvent,
} from '../streaming-stt-bridge';
import {
  invokeSession,
  addSubscriber,
  removeSubscriber,
  getActiveProviderInvocations,
  subscribeToGlobalSessionEvents,
  unsubscribeFromGlobalSessionEvents,
  GlobalSessionEventSubscriber,
} from '../chat/chat-orchestrator-service';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import {
  transcribeAudio,
  transcribeAudioBuffer,
  transcribeAudioStreaming,
  transcribeAudioWithDiarization,
  TranscribeOptions,
  WhisperSpeakerSegment,
} from '../stt-bridge.js';
import {
  warmupKokoroEnvironment,
  getVoiceForLanguage,
  speakStreaming,
} from '../tool/first-party-providers/system/tools/kokoro-bridge';
import { prewarmWhisper } from '../stt-bridge';
import { container } from 'tsyringe';
import type { VoiceIntentHandler, VoiceIntentResult } from './voice-intent-handler';
import type { VoiceIntentClassifier } from './voice-intent-classifier';
import { checkCompleteness } from './voice-intent-classifier';
import { filterGibberish } from './gibberish-filter';
import { loadConversationHistory } from '../tool/first-party-providers/system/tools/chat-history-service';
import { ROOT_AGENT_FILLER_PHRASES } from '../agent/system/root-agent';

// Voice logging - disabled by default to avoid I/O latency
// Set AGLIT_VOICE_DEBUG=1 to enable verbose file logging
// Set AGLIT_VOICE_LOG_INTENTS=1 to log only real intents (not noise/messages)
const VOICE_DEBUG_ENABLED = process.env.AGLIT_VOICE_DEBUG === '1';
const VOICE_LOG_INTENTS = process.env.AGLIT_VOICE_LOG_INTENTS === '1';
const VOICE_LOG_PATH = path.join(os.homedir(), '.aglit-ai-dev', 'logs', 'voice-ws.log');

function voiceLog(..._args: any[]) {
  if (!VOICE_DEBUG_ENABLED) return;
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${_args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  // Use async write to avoid blocking event loop
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

// Intent-only logging - logs real voice commands (approve, reject, stop, etc.)
// Skips noise ('ignore') and regular messages ('message') to reduce log volume
function intentLog(intent: string, transcription: string, confidence?: string, extra?: string) {
  if (!VOICE_LOG_INTENTS && !VOICE_DEBUG_ENABLED) return;
  if (intent === 'ignore' || intent === 'message') return; // Skip noise and regular messages
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] INTENT: ${intent} (${confidence ?? 'n/a'}) - "${transcription}"${extra ? ` - ${extra}` : ''}\n`;
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

// VAD Configuration (can be tuned via environment variables)
// Energy thresholds: Higher = less sensitive to noise, lower = more sensitive
const VAD_SILENCE_THRESHOLD = Number(process.env.AGLIT_VAD_SILENCE_THRESHOLD) || 0.003; // Energy below this = silence
const VAD_SPEECH_THRESHOLD = Number(process.env.AGLIT_VAD_SPEECH_THRESHOLD) || 0.008; // Energy above this = speech
const VAD_SILENCE_DURATION_MS = Number(process.env.AGLIT_VAD_SILENCE_MS) || 800; // Wait 0.8s of silence before processing
const VAD_MIN_SPEECH_DURATION_MS = Number(process.env.AGLIT_VAD_MIN_SPEECH_MS) || 250; // Minimum 0.25s of speech to process (was 0.5s)
const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2; // 16-bit PCM
// Max audio duration before forcing a flush (shorter = faster transcription, longer = better context)
// Low-latency mode is ON by default; set AGLIT_VOICE_LOW_LATENCY=0 to revert to quality-first.
const LOW_LATENCY_STT = process.env.AGLIT_VOICE_LOW_LATENCY !== '0';
const MAX_AUDIO_DURATION_SECONDS =
  Number(process.env.AGLIT_VAD_MAX_DURATION_S) || (LOW_LATENCY_STT ? 3 : 5); // Shorter chunks to cut latency
const MAX_AUDIO_BUFFER_BYTES = MAX_AUDIO_DURATION_SECONDS * SAMPLE_RATE * BYTES_PER_SAMPLE; // e.g., 10s = 320,000 bytes

// Utterance buffering configuration
// Allows accumulating multiple speech segments across natural pauses
const UTTERANCE_TIMEOUT_MS = Number(process.env.AGLIT_UTTERANCE_TIMEOUT_MS) || 2500; // Max wait between segments before flushing
const UTTERANCE_MAX_DURATION_MS = Number(process.env.AGLIT_UTTERANCE_MAX_MS) || 15000; // Force flush after 15s total
const VOICE_WHISPER_MODEL = (() => {
  const allowed = ['tiny', 'base', 'small', 'medium', 'large', 'turbo'] as const;
  const raw = process.env.AGLIT_VOICE_WHISPER_MODEL;
  if (raw && allowed.includes(raw as (typeof allowed)[number])) {
    return raw as (typeof allowed)[number];
  }
  return 'base'; // Use base model for better accuracy
})();
// Enable streaming STT by default for faster partials; allow opt-out via env flag.
const STREAMING_STT_ENABLED = process.env.AGLIT_VOICE_STREAMING_STT !== '0';

// E2E encryption constants (must match client)
const AES_GCM_NONCE_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;

// Low-latency STT tuning: set default beam/best_of for whisper_server when not provided
if (LOW_LATENCY_STT) {
  if (!process.env.AGLIT_STT_BEAM_SIZE) {
    process.env.AGLIT_STT_BEAM_SIZE = '2';
  }
  if (!process.env.AGLIT_STT_BEST_OF) {
    process.env.AGLIT_STT_BEST_OF = '2';
  }
}

export interface VoiceWebSocketConfig {
  /** Chat session ID - REQUIRED for voice approval and context */
  sessionId: string;
  agentId?: string; // Optional - for context only, not used for LLM
  language?: string;
  sampleRate?: number;
  /** Enable speaker diarization (default: false for faster response) */
  diarize?: boolean;
  /** Enable intent classification for ASR correction and noise filtering */
  enableIntentClassification?: boolean;
  /** Agent name for intent classification (helps detect direct address) */
  agentName?: string;
  /** Enable server-side LLM loop to avoid client round-trip */
  serverLoop?: boolean;
  /** Wake words to listen for (includes ASR variations like "Aglit", "Aglet"). */
  wakeWords?: string[];
}

/** Speaker segment from transcription */
export interface SpeakerTranscription {
  speaker: string; // e.g., "SPEAKER_00"
  text: string;
  start: number;
  end: number;
}

// Number of frames to keep in pre-speech buffer (captures audio just before speech is detected)
const PRE_SPEECH_BUFFER_FRAMES = 10; // ~250ms at 4096 samples/frame @ 16kHz

interface VoiceSession {
  id: string;
  ws: WebSocket;
  config: VoiceWebSocketConfig;
  audioBuffer: Buffer[];
  totalAudioBytes: number;
  isSpeaking: boolean;
  speechStartTime: number | null;
  lastSpeechTime: number;
  silenceCheckInterval: NodeJS.Timeout | null;
  isProcessing: boolean;
  /** Buffer for interrupt audio (collected while processing) */
  interruptBuffer: Buffer[];
  /** Pre-speech ring buffer - keeps last N frames before speech detected */
  preSpeechBuffer: Buffer[];
  /** Frame counter for debugging */
  frameCount?: number;
  /** Last energy level for debugging */
  lastEnergy?: number;
  /** Streaming STT session for real-time transcription */
  streamingSession?: StreamingSession;
  /** Last partial transcription (for deduplication) */
  lastPartialText?: string;
  /** Whether the current audio buffer came from an interrupt */
  isFromInterrupt?: boolean;
  /** Whether E2E encryption is enabled for this session */
  e2eEnabled: boolean;
  /** Derived AES key for E2E encryption/decryption */
  encryptionKey: Buffer | null;
  /** Active provider stream ID for server-side loop */
  activeStreamId?: string;
  /** Active subscriber for provider events */
  streamSubscriber?: (event: Record<string, unknown>) => void;
  /** Buffered LLM output for chunked TTS */
  ttsBuffer?: string;
  /** Pending TTS segments */
  ttsQueue?: string[];
  /** TTS worker active flag */
  ttsActive?: boolean;
  /** Disable TTS for the current response (tool use, etc.) */
  ttsDisabled?: boolean;
  /** Incrementing token to cancel queued TTS */
  ttsGenerationId?: number;
  /** Mic is muted - skip audio processing */
  micMuted?: boolean;
  /** TTS is playing - suppress interrupt detection */
  ttsPlaying?: boolean;
  /** Utterance buffer - accumulates transcription segments across pauses */
  utteranceBuffer: string[];
  /** When the first segment of the current utterance arrived */
  utteranceStartTime: number | null;
  /** When the last segment was added to the buffer */
  lastSegmentTime: number;
  /** Timer for utterance completion timeout */
  utteranceTimeoutId: NodeJS.Timeout | null;
  // ─── Wake Word Mode ───────────────────────────────────────────────────────
  /** Whether wake word detection is enabled */
  wakeWordEnabled: boolean;
  /** Wake words to detect (includes ASR variations) */
  wakeWords: string[];
  /** Rolling buffer of transcribed text for context before wake word */
  rollingTextBuffer: string;
  /** Audio buffer for current utterance (VAD-based) */
  wakeWordAudioBuffer: Buffer[];
  /** Interval for batch processing (legacy - kept for compatibility) */
  wakeWordTranscribeInterval: NodeJS.Timeout | null;
  /** Whether wake word has been detected (capturing until pause) */
  wakeWordDetected: boolean;
  /** Context captured around wake word */
  wakeWordContext: {
    beforeText: string; // ~500 chars before wake word
    afterText: string; // Text after wake word until pause
    fullText: string; // Full transcribed text including wake word
    detectedAt: number; // Timestamp of detection
  } | null;
  // ─── VAD state for wake word detection ───────────────────────────────────
  /** Whether VAD detects speech for wake word listening */
  wakeWordIsSpeaking: boolean;
  /** When speech started for wake word listening */
  wakeWordSpeechStartTime: number | null;
  /** Pre-speech buffer for wake word (captures audio before speech detected) */
  wakeWordPreSpeechBuffer: Buffer[];
  /** Cooldown until - don't listen for wake word until after this timestamp */
  wakeWordCooldownUntil: number;
  /** When true, system is waiting for wake word - ignores regular transcriptions until wake word is heard */
  awaitingWakeWord: boolean;
  /** Conversation grace period - timestamp until which wake word is not required after TTS ends */
  conversationGraceUntil: number;
  /** Global session event subscriber (for paused_action_created, etc.) */
  globalSessionSubscriber?: GlobalSessionEventSubscriber;
}

class VoiceWebSocketService {
  private sessions = new Map<string, VoiceSession>();
  private chatSessionIndex = new Map<string, string>();
  private activeTtsStreams = new Set<string>();
  private wss: WebSocketServer | null = null;
  private _debugSampleCount = 0;
  private _voiceIntentHandler: VoiceIntentHandler | null = null;

  /**
   * Lazily resolve the unified voice intent handler.
   * Consolidates approval handling, interrupt validation, and other intents
   * into a single LLM call to reduce quota usage.
   */
  private getVoiceIntentHandler(): VoiceIntentHandler | null {
    if (this._voiceIntentHandler) {
      return this._voiceIntentHandler;
    }

    try {
      // Dynamically import to avoid circular dependencies
      const { VoiceIntentHandler: Handler } = require('./voice-intent-handler');
      const { PausedToolService: TAS } = require('../agent/paused-tool-service');
      const AgentManagementService = container.resolve('AgentManagementService') as any;
      const PausedToolServiceInstance = container.resolve(TAS) as any;
      const ToolsProviderService = container.resolve('ToolsProviderService') as any;

      this._voiceIntentHandler = new Handler(
        AgentManagementService,
        PausedToolServiceInstance,
        ToolsProviderService
      );
      return this._voiceIntentHandler;
    } catch (error) {
      // Services not yet available - this is expected during early initialization
      voiceLog('⚠️ [VoiceWS] Voice intent handler not available yet:', error);
      return null;
    }
  }

  private _voiceIntentClassifier: VoiceIntentClassifier | null = null;

  /**
   * Lazily resolve the voice intent classifier.
   * Used for continuous listening mode to filter noise/background speech.
   */
  private getVoiceIntentClassifier(): VoiceIntentClassifier | null {
    if (this._voiceIntentClassifier) {
      return this._voiceIntentClassifier;
    }

    try {
      const { VoiceIntentClassifier: Classifier } = require('./voice-intent-classifier');
      const AgentManagementService = container.resolve('AgentManagementService') as any;
      const ToolsProviderService = container.resolve('ToolsProviderService') as any;

      this._voiceIntentClassifier = new Classifier(AgentManagementService, ToolsProviderService);
      return this._voiceIntentClassifier;
    } catch (error) {
      voiceLog('⚠️ [VoiceWS] Voice intent classifier not available yet:', error);
      return null;
    }
  }

  /**
   * Initialize WebSocket server
   */
  initialize(wss: WebSocketServer): void {
    this.wss = wss;

    wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    // Prewarm streaming STT worker for faster first response
    if (STREAMING_STT_ENABLED) {
      prewarmStreamingSTT().catch(err => {
        console.warn('⚠️ [VoiceWS] Failed to prewarm streaming STT:', err.message);
      });
    }

    // Prewarm TTS and STT environments in background (installs if needed)
    warmupKokoroEnvironment();
    void prewarmWhisper();

    console.log('🎤 [VoiceWS] WebSocket service initialized');
  }

  /**
   * Set the encryption key for a voice session.
   * Called by remote-access-server after validating the remote session.
   */
  setSessionEncryptionKey(voiceSessionId: string, encryptionKey: Buffer): boolean {
    const session = this.sessions.get(voiceSessionId);
    if (!session) {
      console.warn(`⚠️ [VoiceWS] Cannot set encryption key: session ${voiceSessionId} not found`);
      return false;
    }
    if (!session.e2eEnabled) {
      console.warn(
        `⚠️ [VoiceWS] Cannot set encryption key: E2E not enabled for session ${voiceSessionId}`
      );
      return false;
    }
    session.encryptionKey = encryptionKey;
    console.log(`🔐 [VoiceWS] Encryption key set for session ${voiceSessionId}`);
    return true;
  }

  /**
   * Encrypt binary data for WebSocket transmission.
   * Returns: [12-byte nonce][ciphertext with GCM tag]
   */
  private encryptBinary(key: Buffer, data: Buffer): Buffer {
    const nonce = randomBytes(AES_GCM_NONCE_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([nonce, ciphertext, tag]);
  }

  /**
   * Decrypt binary data from WebSocket.
   * Expects: [12-byte nonce][ciphertext with GCM tag]
   */
  private decryptBinary(key: Buffer, encryptedData: Buffer): Buffer {
    if (encryptedData.length < AES_GCM_NONCE_LENGTH + AES_GCM_TAG_LENGTH + 1) {
      throw new Error('Encrypted data too short');
    }

    const nonce = encryptedData.subarray(0, AES_GCM_NONCE_LENGTH);
    const ciphertext = encryptedData.subarray(
      AES_GCM_NONCE_LENGTH,
      encryptedData.length - AES_GCM_TAG_LENGTH
    );
    const tag = encryptedData.subarray(encryptedData.length - AES_GCM_TAG_LENGTH);

    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  /**
   * Handle new WebSocket connection
   */
  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const sessionId = randomUUID();
    console.log(`🎤 [VoiceWS] New connection: ${sessionId}`);

    // Check for E2E encryption flag in query params (passed by client)
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const e2eEnabled = url.searchParams.get('e2e') === '1';

    // Detect if this is a remote session (requires E2E encryption)
    const isRemoteSession =
      url.pathname.startsWith('/remote-access/') || url.searchParams.has('remoteSession');

    // Check if encryption key was attached by remote-access-server
    const encryptionKey = (req as any).__e2eEncryptionKey as Buffer | undefined;

    // Reject remote sessions without E2E encryption
    if (isRemoteSession && !e2eEnabled) {
      console.warn(`🚫 [VoiceWS] Rejecting remote session ${sessionId}: E2E encryption required`);
      ws.close(4401, 'E2E encryption required for remote voice sessions');
      return;
    }

    // Reject remote sessions with E2E enabled but no encryption key
    if (isRemoteSession && e2eEnabled && !encryptionKey) {
      console.warn(
        `🚫 [VoiceWS] Rejecting remote session ${sessionId}: encryption key not provided`
      );
      ws.close(4401, 'Encryption key required for remote voice sessions');
      return;
    }

    const session: VoiceSession = {
      id: sessionId,
      ws,
      config: {
        sessionId: '',
        agentId: '',
        language: undefined, // Allow Whisper to auto-detect language
        sampleRate: SAMPLE_RATE,
        diarize: false, // Disabled by default for faster response
      },
      audioBuffer: [],
      totalAudioBytes: 0,
      isSpeaking: false,
      speechStartTime: null,
      lastSpeechTime: 0,
      silenceCheckInterval: null,
      isProcessing: false,
      interruptBuffer: [],
      preSpeechBuffer: [],
      e2eEnabled,
      encryptionKey: encryptionKey ?? null,
      ttsBuffer: '',
      ttsQueue: [],
      ttsActive: false,
      ttsDisabled: false,
      ttsGenerationId: 0,
      utteranceBuffer: [],
      utteranceStartTime: null,
      lastSegmentTime: 0,
      utteranceTimeoutId: null,
      // Wake word mode (disabled by default)
      wakeWordEnabled: false,
      wakeWords: [],
      rollingTextBuffer: '',
      wakeWordAudioBuffer: [],
      wakeWordTranscribeInterval: null,
      wakeWordDetected: false,
      wakeWordContext: null,
      // VAD state for wake word
      wakeWordIsSpeaking: false,
      wakeWordSpeechStartTime: null,
      wakeWordPreSpeechBuffer: [],
      wakeWordCooldownUntil: 0,
      awaitingWakeWord: false, // Will be set to true when wake words are configured
      conversationGraceUntil: 0, // Timestamp until which wake word is not required after TTS
    };

    if (e2eEnabled) {
      console.log(
        `🔐 [VoiceWS] E2E encryption enabled for session ${sessionId}, key: ${encryptionKey ? 'present' : 'missing'}`
      );
    }

    this.sessions.set(sessionId, session);

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[] | string, isBinary: boolean) => {
      // Convert various binary formats to Buffer
      let processedData: Buffer | string;
      if (isBinary) {
        if (Buffer.isBuffer(data)) {
          processedData = data;
        } else if (data instanceof ArrayBuffer) {
          processedData = Buffer.from(data);
        } else if (Array.isArray(data)) {
          processedData = Buffer.concat(data);
        } else {
          console.warn('⚠️ [VoiceWS] Unknown binary data type:', typeof data);
          return;
        }
      } else {
        processedData = data.toString();
      }
      this.handleMessage(session, processedData);
    });

    ws.on('close', () => {
      this.handleDisconnect(session);
    });

    ws.on('error', error => {
      console.error(`❌ [VoiceWS] WebSocket error for ${sessionId}:`, error);
      this.handleDisconnect(session);
    });

    // Send welcome message
    this.sendJson(ws, { type: 'connected', voiceSessionId: sessionId });
  }

  /**
   * Handle incoming message (binary audio or JSON config)
   */
  private handleMessage(session: VoiceSession, data: Buffer | string): void {
    // JSON message (config or control)
    if (typeof data === 'string') {
      try {
        const msg = JSON.parse(data);
        this.handleJsonMessage(session, msg);
      } catch (e) {
        console.error('❌ [VoiceWS] Invalid JSON message:', e);
      }
      return;
    }

    // Binary message (audio data)
    if (Buffer.isBuffer(data)) {
      // Log first few binary messages to verify audio is arriving (skip if muted)
      if (!session.micMuted && (!session.frameCount || session.frameCount < 3)) {
        console.log(`🎤 [VoiceWS] Received binary audio: ${data.length} bytes`);
      }
      this.handleAudioData(session, data);
    } else {
      console.warn(`⚠️ [VoiceWS] Unknown message type: ${typeof data}`);
    }
  }

  /**
   * Handle JSON control message
   */
  private handleJsonMessage(session: VoiceSession, msg: any): void {
    switch (msg.type) {
      case 'config': {
        // Validate required sessionId
        const newSessionId = msg.sessionId?.trim();
        if (!newSessionId) {
          console.warn(`⚠️ [VoiceWS] Rejecting config: sessionId is required`);
          this.sendJson(session.ws, {
            type: 'error',
            message: 'sessionId is required for voice mode',
          });
          return;
        }

        // DEDUPLICATION: Close any existing voice session for this chat session
        // This handles the case where multiple windows try to connect simultaneously
        const existingVoiceSessionId = this.chatSessionIndex.get(newSessionId);
        if (existingVoiceSessionId && existingVoiceSessionId !== session.id) {
          const existingSession = this.sessions.get(existingVoiceSessionId);
          if (existingSession) {
            console.log(
              `🎤 [VoiceWS] Closing duplicate session ${existingVoiceSessionId} for chat ${newSessionId}`
            );
            this.cleanupStreamingSession(existingSession);
            // Clean up global session subscriber before closing
            if (existingSession.globalSessionSubscriber) {
              unsubscribeFromGlobalSessionEvents(existingSession.globalSessionSubscriber);
              existingSession.globalSessionSubscriber = undefined;
            }
            existingSession.ws.close(4000, 'Replaced by new connection');
            this.sessions.delete(existingVoiceSessionId);
          }
          this.chatSessionIndex.delete(newSessionId);
        }

        // Clean up old session mapping if changing sessionId
        if (session.config.sessionId && session.config.sessionId !== newSessionId) {
          const mapped = this.chatSessionIndex.get(session.config.sessionId);
          if (mapped === session.id) {
            this.chatSessionIndex.delete(session.config.sessionId);
          }
        }
        session.config = {
          sessionId: newSessionId,
          agentId: msg.agentId || session.config.agentId,
          agentName: msg.agentName || session.config.agentName,
          language: msg.language, // Allow Whisper to auto-detect if not specified
          sampleRate: msg.sampleRate || SAMPLE_RATE,
          diarize: msg.diarize === true, // Default to false for faster response
          enableIntentClassification: msg.enableIntentClassification === true,
          serverLoop: msg.serverLoop === true,
          // Use wakeWords from config, or build defaults from agent name
          wakeWords: msg.wakeWords?.length
            ? msg.wakeWords
            : this.buildDefaultWakeWords(msg.agentName),
        };

        // ─── Wake Word Mode (always on for voice) ─────────────────────────────
        // Voice mode always uses wake word detection to filter noise
        // Use wake words from config - this should be set by the UI from agent settings
        const newWakeWords = session.config.wakeWords?.length
          ? session.config.wakeWords
          : this.buildDefaultWakeWords(session.config.agentName);
        const wakeWordsChanged = JSON.stringify(session.wakeWords) !== JSON.stringify(newWakeWords);
        session.wakeWordEnabled = true; // Always enabled for voice mode
        session.wakeWords = newWakeWords;
        session.awaitingWakeWord = true; // Start awaiting wake word - ignore speech until wake word detected

        if (wakeWordsChanged || !session.wakeWordTranscribeInterval) {
          // Start/restart wake word listening
          console.log(
            `👂 [VoiceWS] Voice mode active - awaitingWakeWord: ${session.awaitingWakeWord}, agentName: "${session.config.agentName}", wakeWords: ${session.wakeWords.join(', ')}`
          );
          this.startWakeWordListening(session);
          this.sendJson(session.ws, {
            type: 'wake_word_listening',
            active: true,
            wakeWords: session.wakeWords,
          });
        }

        this.chatSessionIndex.set(session.config.sessionId, session.id);

        // Subscribe to global session events to receive events even before stream subscriber is ready
        // This ensures we get notified immediately when events arrive, avoiding race conditions
        if (session.globalSessionSubscriber) {
          unsubscribeFromGlobalSessionEvents(session.globalSessionSubscriber);
        }
        const chatSessionId = session.config.sessionId;
        let globalLlmStarted = false;
        session.globalSessionSubscriber = (
          eventSessionId: string,
          _agentId: string | undefined,
          event: Record<string, unknown>
        ) => {
          const type = event.type as string;
          // Debug: log ALL events received to trace the issue
          console.log(
            `📡 [VoiceWS] Global event received: ${type} for session ${eventSessionId} (our session: ${chatSessionId})`
          );
          if (eventSessionId !== chatSessionId) return;

          // Handle paused_action_created from global events
          if (type === 'paused_action_created') {
            console.log(
              `⏸️ [VoiceWS] Sending session_paused to client for session ${chatSessionId}`
            );
            this.sendJson(session.ws, {
              type: 'session_paused',
              reason: 'pending_approval',
              data: event.data,
              timestamp: Date.now(),
            });
            console.log(`⏸️ [VoiceWS] session_paused sent successfully`);

            // Clear any pending TTS from the response (we'll speak the approval message instead)
            session.ttsBuffer = '';
            session.ttsQueue = [];

            // Speak the approval request for voice feedback
            const pausedData = event.data as
              | {
                  tool?: {
                    displayName?: string;
                    name?: string;
                    arguments?: { x_aglit_tool_reason?: string };
                  };
                  message?: string;
                }
              | undefined;
            const toolName = pausedData?.tool?.displayName || pausedData?.tool?.name || 'a tool';
            const toolReason = pausedData?.tool?.arguments?.x_aglit_tool_reason;
            const approvalMessage = toolReason
              ? `I need your approval: ${toolReason}`
              : `I need your approval to use ${toolName}.`;

            console.log(`🗣️ [VoiceWS] Speaking approval message: "${approvalMessage}"`);
            // Send as dialog text
            this.sendJson(session.ws, {
              type: 'llm_chunk',
              text: approvalMessage,
              timestamp: Date.now(),
            });
            // Speak it via TTS (don't set ttsDisabled so this can play)
            void this.speakFiller(session, approvalMessage, session.config.language || 'en');
            return;
          }

          // Handle text_delta - send as llm_chunk for dialog updates
          if (type === 'text_delta') {
            const delta = (event as { delta?: string }).delta;
            if (typeof delta === 'string' && delta.length > 0) {
              if (!globalLlmStarted) {
                globalLlmStarted = true;
                this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
              }
              this.sendJson(session.ws, { type: 'llm_chunk', text: delta, timestamp: Date.now() });
            }
            return;
          }

          // Handle tool_start/tool_started for avatar speak - send speak text as llm_chunk
          if (type === 'tool_start' || type === 'tool_started') {
            const data = event.data as Record<string, unknown> | undefined;
            const toolName = (data?.toolName as string) || (data?.name as string) || '';
            const args = data?.arguments as Record<string, unknown> | undefined;
            const isAvatarSpeak =
              (toolName === 'p1_avatar' || toolName === 'p1_system_speak') &&
              args?.action === 'speak' &&
              typeof args?.text === 'string';
            if (isAvatarSpeak) {
              const speakText = args?.text as string;
              voiceLog(
                `🗣️ [VoiceWS] Global: Avatar speak detected: "${speakText.slice(0, 50)}..."`
              );
              if (!globalLlmStarted) {
                globalLlmStarted = true;
                this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
              }
              this.sendJson(session.ws, {
                type: 'llm_chunk',
                text: speakText,
                timestamp: Date.now(),
              });
            }
            return;
          }

          // Handle message_start - signal LLM is starting to respond
          if (type === 'message_start') {
            if (!globalLlmStarted) {
              globalLlmStarted = true;
              this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
            }
            return;
          }

          // Handle message_added - signal LLM response complete
          if (type === 'message_added') {
            const message = (event as { message?: { content?: string } }).message;
            if (message?.content) {
              this.sendJson(session.ws, {
                type: 'llm_end',
                text: message.content,
                timestamp: Date.now(),
              });
            }
            return;
          }

          // Handle session_stop - clear LLM state for next turn
          if (type === 'session_stop' || type === 'stopped') {
            globalLlmStarted = false;
            return;
          }
        };
        subscribeToGlobalSessionEvents(session.globalSessionSubscriber);
        voiceLog(`📡 [VoiceWS] Subscribed to global session events for ${chatSessionId}`);

        this.sendJson(session.ws, { type: 'config_ack', config: session.config });
        break;
      }

      case 'stop':
        // Client requested stop - process any remaining audio
        if (session.isSpeaking && session.audioBuffer.length > 0) {
          this.processAccumulatedAudio(session);
        }
        break;

      case 'ping':
        this.sendJson(session.ws, { type: 'pong', timestamp: Date.now() });
        break;

      case 'mic_stop':
        // Client muted mic - stop processing audio, clear buffers
        session.micMuted = true;
        // Clear any accumulated audio to prevent processing stale data
        session.audioBuffer = [];
        session.utteranceBuffer = [];
        session.isSpeaking = false;
        session.speechStartTime = null;
        if (session.utteranceTimeoutId) {
          clearTimeout(session.utteranceTimeoutId);
          session.utteranceTimeoutId = null;
        }
        // Clear wake word state but keep listening
        session.wakeWordAudioBuffer = [];
        session.wakeWordDetected = false;
        session.wakeWordContext = null;
        this.sendJson(session.ws, { type: 'mic_stop_ack' });
        break;

      case 'mic_start':
        // Client unmuted mic - resume processing
        session.micMuted = false;
        this.sendJson(session.ws, { type: 'mic_start_ack' });
        break;

      case 'tts_start':
        // Client started TTS playback - suppress interrupt detection
        session.ttsPlaying = true;
        this.sendJson(session.ws, { type: 'tts_start_ack' });
        break;

      case 'tts_stop':
        // Client stopped TTS playback - resume normal interrupt detection
        session.ttsPlaying = false;
        this.sendJson(session.ws, { type: 'tts_stop_ack' });
        break;

      default:
        console.warn(`⚠️ [VoiceWS] Unknown message type: ${msg.type}`);
    }
  }

  /**
   * Handle incoming audio data with VAD
   * Supports continuous listening and interruption (barge-in)
   */
  private handleAudioData(session: VoiceSession, audioData: Buffer): void {
    // Skip audio processing if mic is muted
    if (session.micMuted) {
      return;
    }

    // Decrypt audio if E2E encryption is enabled
    let decryptedData = audioData;
    if (session.e2eEnabled && session.encryptionKey) {
      try {
        decryptedData = this.decryptBinary(session.encryptionKey, audioData);
      } catch (err) {
        console.error(`❌ [VoiceWS] Failed to decrypt audio:`, err);
        return; // Skip corrupted frame
      }
    } else if (session.e2eEnabled && !session.encryptionKey) {
      // E2E enabled but no key yet - wait for it
      console.warn(`⚠️ [VoiceWS] E2E enabled but no encryption key yet, dropping frame`);
      return;
    }

    // Track frames received for debugging
    if (!session.frameCount) session.frameCount = 0;
    session.frameCount++;

    // Calculate audio energy for VAD
    const energy = this.calculateEnergy(decryptedData);
    const isSpeech = energy > VAD_SPEECH_THRESHOLD;
    const isSilence = energy < VAD_SILENCE_THRESHOLD;

    // ─── VAD-based Wake Word Detection ──────────────────────────────────────
    // Instead of fixed intervals, use VAD to detect complete utterances:
    // 1. Keep a pre-speech buffer (last ~250ms before speech)
    // 2. When speech starts, buffer audio
    // 3. When silence detected after speech, transcribe complete utterance
    // 4. Check for wake word in transcription
    // 5. After processing, pause listening briefly to avoid continuous TV transcription
    const now = Date.now();
    if (
      session.wakeWordEnabled &&
      !session.wakeWordDetected &&
      now >= session.wakeWordCooldownUntil
    ) {
      // Maintain pre-speech ring buffer (captures audio before speech detected)
      session.wakeWordPreSpeechBuffer.push(decryptedData);
      if (session.wakeWordPreSpeechBuffer.length > PRE_SPEECH_BUFFER_FRAMES) {
        session.wakeWordPreSpeechBuffer.shift();
      }

      if (isSpeech) {
        session.lastSpeechTime = Date.now();

        if (!session.wakeWordIsSpeaking) {
          // Speech just started - include pre-speech buffer
          session.wakeWordIsSpeaking = true;
          session.wakeWordSpeechStartTime = Date.now();
          session.wakeWordAudioBuffer = [...session.wakeWordPreSpeechBuffer];
          console.log(`👂 [WakeWord] Speech started (energy: ${energy.toFixed(4)})`);
        }
        // Add current frame to buffer
        session.wakeWordAudioBuffer.push(decryptedData);
      } else if (session.wakeWordIsSpeaking) {
        // Still add audio during brief pauses
        session.wakeWordAudioBuffer.push(decryptedData);

        // Check if enough silence to end utterance
        const silenceDuration = Date.now() - session.lastSpeechTime;
        const speechDuration = session.wakeWordSpeechStartTime
          ? Date.now() - session.wakeWordSpeechStartTime
          : 0;

        if (
          silenceDuration > VAD_SILENCE_DURATION_MS &&
          speechDuration > VAD_MIN_SPEECH_DURATION_MS
        ) {
          // Silence detected after sufficient speech - transcribe utterance
          console.log(
            `👂 [WakeWord] Speech ended after ${speechDuration}ms (silence: ${silenceDuration}ms)`
          );
          session.wakeWordIsSpeaking = false;
          session.wakeWordSpeechStartTime = null;
          // Transcribe the complete utterance
          void this.transcribeWakeWordUtterance(session);
        }
      }
    }

    // Track last speech time for pause detection (used after wake word is detected)
    if (isSpeech) {
      session.lastSpeechTime = Date.now();
    }

    // If wake word was detected, check for pause to flush utterance
    if (session.wakeWordDetected) {
      // Continue buffering audio after wake word
      session.wakeWordAudioBuffer.push(decryptedData);
      const silenceDuration = Date.now() - session.lastSpeechTime;
      this.checkWakeWordPauseFlush(session, silenceDuration);
    }

    // Handle TTS interruption: user speaking during TTS playback
    if (session.ttsPlaying) {
      const ttsEnergyThreshold = 0.02; // Higher threshold during TTS
      if (energy > ttsEnergyThreshold) {
        session.interruptBuffer.push(decryptedData);
        if (session.interruptBuffer.length > 20) {
          // Significant speech during TTS - notify client to stop TTS
          this.sendJson(session.ws, { type: 'interrupt', timestamp: Date.now() });
          session.interruptBuffer = [];
        }
      } else {
        session.interruptBuffer = [];
      }
    }
  }

  /**
   * Start a streaming STT session for real-time partials
   */
  private startStreamingSession(session: VoiceSession): void {
    const streamId = `${session.id}-${Date.now()}`;
    const streamingSession = createStreamingSession(streamId, {
      language: session.config.language,
    });

    streamingSession.on('partial', (event: STTStreamEvent) => {
      if (event.text && event.text !== session.lastPartialText) {
        session.lastPartialText = event.text;
        this.sendJson(session.ws, {
          type: 'transcription_partial',
          text: event.text,
          timestamp: Date.now(),
        });
      }
    });

    streamingSession.on('final', (event: STTStreamEvent) => {
      // Store final text for use in processAccumulatedAudio
      if (event.text) {
        session.lastPartialText = event.text;
      }
    });

    streamingSession.on('error', (event: STTStreamEvent) => {
      console.warn(`⚠️ [VoiceWS] Streaming STT error: ${event.error}`);
    });

    session.streamingSession = streamingSession;
    console.log(`🎤 [VoiceWS] Started streaming STT session: ${streamId}`);
  }

  /**
   * Calculate RMS energy of audio buffer
   */
  private calculateEnergy(audioData: Buffer): number {
    if (audioData.length < 2) return 0;

    let sum = 0;
    let minSample = 32767;
    let maxSample = -32768;
    const samples = audioData.length / BYTES_PER_SAMPLE;

    for (let i = 0; i < audioData.length - 1; i += BYTES_PER_SAMPLE) {
      // Read 16-bit signed integer (little-endian)
      const sample = audioData.readInt16LE(i);
      minSample = Math.min(minSample, sample);
      maxSample = Math.max(maxSample, sample);
      // Normalize to -1 to 1
      const normalized = sample / 32768;
      sum += normalized * normalized;
    }

    const energy = Math.sqrt(sum / samples);

    return energy;
  }

  /**
   * Start silence detection interval
   */
  private startSilenceCheck(session: VoiceSession): void {
    if (session.silenceCheckInterval) {
      clearInterval(session.silenceCheckInterval);
    }

    session.silenceCheckInterval = setInterval(() => {
      if (!session.isSpeaking) {
        this.stopSilenceCheck(session);
        return;
      }

      const silenceDuration = Date.now() - session.lastSpeechTime;
      const speechDuration = session.speechStartTime ? Date.now() - session.speechStartTime : 0;

      // Check if we've had enough silence after speech
      if (silenceDuration >= VAD_SILENCE_DURATION_MS) {
        // End streaming session first to get final result
        if (session.streamingSession) {
          session.streamingSession.end();
        }

        // Check minimum speech duration
        if (speechDuration >= VAD_MIN_SPEECH_DURATION_MS) {
          this.sendJson(session.ws, { type: 'vad_end', timestamp: Date.now() });
          this.processAccumulatedAudio(session);
        } else {
          // Too short, discard
          session.isSpeaking = false;
          session.audioBuffer = [];
          session.totalAudioBytes = 0;
          this.cleanupStreamingSession(session);
        }
        this.stopSilenceCheck(session);
      }
    }, 50); // Check every 50ms for faster response (was 75ms)
  }

  /**
   * Stop silence detection
   */
  private stopSilenceCheck(session: VoiceSession): void {
    if (session.silenceCheckInterval) {
      clearInterval(session.silenceCheckInterval);
      session.silenceCheckInterval = null;
    }
  }

  /**
   * Clean up streaming session
   */
  private cleanupStreamingSession(session: VoiceSession): void {
    if (session.streamingSession) {
      session.streamingSession.destroy();
      session.streamingSession = undefined;
    }
  }

  // ============================================================
  // UTTERANCE BUFFERING: Accumulate transcription segments across pauses
  // ============================================================

  /**
   * Add a transcription segment to the utterance buffer.
   * Returns the combined text of all buffered segments.
   */
  private addToUtteranceBuffer(session: VoiceSession, text: string): string {
    const now = Date.now();

    // Initialize start time on first segment
    if (session.utteranceStartTime === null) {
      session.utteranceStartTime = now;
    }

    // Add to buffer
    session.utteranceBuffer.push(text);
    session.lastSegmentTime = now;

    // Return combined text
    return session.utteranceBuffer.join(' ').trim();
  }

  /**
   * Get the combined utterance buffer text.
   */
  private getUtteranceBufferText(session: VoiceSession): string {
    return session.utteranceBuffer.join(' ').trim();
  }

  /**
   * Clear the utterance buffer and cancel any pending timeout.
   */
  private clearUtteranceBuffer(session: VoiceSession): void {
    session.utteranceBuffer = [];
    session.utteranceStartTime = null;
    session.lastSegmentTime = 0;

    if (session.utteranceTimeoutId) {
      clearTimeout(session.utteranceTimeoutId);
      session.utteranceTimeoutId = null;
    }
  }

  /**
   * Start or restart the utterance timeout.
   * When timeout fires, force-flush the buffer.
   */
  private startUtteranceTimeout(session: VoiceSession): void {
    // Clear any existing timeout
    if (session.utteranceTimeoutId) {
      clearTimeout(session.utteranceTimeoutId);
    }

    session.utteranceTimeoutId = setTimeout(() => {
      if (session.utteranceBuffer.length > 0) {
        voiceLog(
          `🎤 [VoiceWS] Utterance timeout - flushing buffer: "${this.getUtteranceBufferText(session)}"`
        );
        void this.flushUtteranceBuffer(session, 'timeout');
      }
    }, UTTERANCE_TIMEOUT_MS);
  }

  /**
   * Check if utterance has exceeded max duration.
   */
  private isUtteranceMaxDurationExceeded(session: VoiceSession): boolean {
    if (session.utteranceStartTime === null) return false;
    return Date.now() - session.utteranceStartTime >= UTTERANCE_MAX_DURATION_MS;
  }

  /**
   * Flush the utterance buffer - process the combined text through intent classification and send.
   */
  private async flushUtteranceBuffer(
    session: VoiceSession,
    reason: 'complete' | 'timeout' | 'max_duration'
  ): Promise<void> {
    const combinedText = this.getUtteranceBufferText(session);

    if (!combinedText) {
      this.clearUtteranceBuffer(session);
      session.isProcessing = false;
      return;
    }

    voiceLog(`🎤 [VoiceWS] Flushing utterance buffer (${reason}): "${combinedText}"`);

    // Clear buffer before processing to avoid duplicate flushes
    this.clearUtteranceBuffer(session);

    // Continue with the normal transcription processing flow
    await this.processCompleteUtterance(session, combinedText);
  }

  /**
   * Process a complete utterance and send to client.
   * Intent classification is ONLY used for tool approval commands (approve/reject/approve_all).
   * Regular messages go directly to the main LLM which handles garbled transcriptions.
   */
  private async processCompleteUtterance(
    session: VoiceSession,
    transcription: string
  ): Promise<void> {
    try {
      // Get session IDs for later use
      const chatSessionId = session.config.sessionId;
      const agentId = session.config.agentId;

      // Basic filtering: skip very short or empty transcriptions
      const trimmed = transcription.trim();
      if (!trimmed || trimmed.length < 2) {
        voiceLog(`🎤 [VoiceWS] Filtered (too short): "${transcription}"`);
        session.isProcessing = false;
        return;
      }

      // The main LLM handles transcription interpretation with full context.
      // We use the unified voice intent handler for approvals, interrupts, and other commands.
      const effectiveTranscription = transcription;

      // Check if this transcription came from an interrupt
      const wasFromInterrupt = session.isFromInterrupt;
      session.isFromInterrupt = false; // Reset flag

      // Use unified voice intent handler for all command classification
      // This consolidates approvals, interrupts, and new session commands into a single handler
      voiceLog(
        `🔍 [VoiceWS] Intent check: sessionId=${chatSessionId || 'MISSING'}, agentId=${agentId || 'MISSING'}, fromInterrupt=${wasFromInterrupt}, transcription="${transcription.substring(0, 50)}"`
      );

      if (chatSessionId && agentId) {
        const intentHandler = this.getVoiceIntentHandler();
        if (intentHandler) {
          try {
            const intentResult = await intentHandler.classifyIntent(
              transcription,
              chatSessionId,
              agentId,
              {
                execute: true, // Actually perform the action if recognized
                fromInterrupt: wasFromInterrupt,
                voiceSessionId: session.id,
              }
            );

            voiceLog(
              `🎤 [VoiceWS] Intent result: ${intentResult.intent} (confidence: ${intentResult.confidence}, handled: ${intentResult.handled})`
            );

            // Log real intents (not noise/message) even when verbose logging is off
            intentLog(
              intentResult.intent,
              transcription,
              intentResult.confidence,
              intentResult.handled ? 'handled' : undefined
            );

            // Handle different intents
            switch (intentResult.intent) {
              case 'approve':
              case 'reject':
              case 'approve_all':
                if (intentResult.handled) {
                  // Send approval result to client
                  this.sendJson(session.ws, {
                    type: 'voice_approval_result',
                    action: intentResult.intent,
                    spokenResponse: intentResult.spokenResponse,
                    result: intentResult.result,
                    originalTranscription: transcription,
                    timestamp: Date.now(),
                  });

                  voiceLog(
                    `🎤 [VoiceWS] Voice approval handled: ${intentResult.intent}`,
                    intentResult.spokenResponse
                  );

                  session.isProcessing = false;
                  return; // Don't send transcription to client - approval was handled
                }
                break;

              case 'stop':
                if (intentResult.handled || intentResult.confidence === 'high') {
                  voiceLog(`🎤 [VoiceWS] Stop command detected: "${transcription}"`);

                  // If TTS was playing, NOW we send the interrupt (we validated it's a real stop intent)
                  if (session.ttsPlaying) {
                    voiceLog(`🎤 [VoiceWS] Validated stop intent during TTS - sending interrupt`);
                    this.sendJson(session.ws, { type: 'interrupt', timestamp: Date.now() });
                  }

                  // Send stop command event to client
                  this.sendJson(session.ws, {
                    type: 'session_stop_command',
                    transcription,
                    intent: intentResult.intent,
                    spokenResponse: intentResult.spokenResponse,
                    timestamp: Date.now(),
                  });

                  session.isProcessing = false;
                  return; // Don't send transcription - stop command was handled
                }
                break;

              case 'ignore':
                // Noise/gibberish - discard silently
                voiceLog(
                  `🎤 [VoiceWS] Ignoring noise/gibberish: "${transcription.substring(0, 30)}..."`
                );
                session.isProcessing = false;
                return; // Don't send - this is noise

              case 'message':
              default:
                // During TTS playback, ignore non-command transcriptions (likely echo/bleedthrough)
                if (session.ttsPlaying && wasFromInterrupt) {
                  voiceLog(
                    `🎤 [VoiceWS] Ignoring non-command transcription during TTS: "${transcription.substring(0, 30)}..."`
                  );
                  session.isProcessing = false;
                  return; // Don't send - this is probably TTS echo, not user speech
                }
                // When awaiting wake word, ignore regular messages UNLESS we're in conversation grace period
                // Grace period allows follow-up questions without wake word for 10 seconds after TTS ends
                const inGracePeriod = session.conversationGraceUntil > Date.now();
                if (session.awaitingWakeWord && !inGracePeriod) {
                  console.log(
                    `🎤 [VoiceWS] Awaiting wake word - ignoring: "${transcription.substring(0, 50)}..."`
                  );
                  session.isProcessing = false;
                  return; // Don't send - waiting for wake word
                }
                if (inGracePeriod) {
                  voiceLog(
                    `💬 [VoiceWS] In conversation grace period - allowing message without wake word`
                  );
                  // Reset grace period after processing (one follow-up per response)
                  session.conversationGraceUntil = 0;
                }
                // Regular message - fall through to send transcription
                voiceLog(`🎤 [VoiceWS] Regular message, falling through to transcription`);
                break;
            }
          } catch (intentError) {
            voiceLog('⚠️ [VoiceWS] Error handling voice intent:', intentError);
            // Fall through to send transcription normally
          }
        }
      }

      // Send transcription with speaker segments if available
      this.sendJson(session.ws, {
        type: 'transcription',
        text: effectiveTranscription,
        originalText: effectiveTranscription !== transcription ? transcription : undefined,
        speakerCount: 1,
        timestamp: Date.now(),
      });

      voiceLog(
        `🎤 [VoiceWS] Transcription sent to client: "${effectiveTranscription}"` +
          (effectiveTranscription !== transcription ? ` (original: "${transcription}")` : '')
      );

      // If enabled, invoke the chat session server-side to avoid client round-trip.
      console.log(
        `🔄 [VoiceWS] Server loop check: serverLoop=${session.config.serverLoop}, chatSessionId=${chatSessionId}, agentId=${agentId}`
      );
      if (session.config.serverLoop && chatSessionId && agentId) {
        console.log(
          `🔄 [VoiceWS] Starting server-side invocation for: "${effectiveTranscription}"`
        );
        void this.startServerSideInvocation(
          session,
          effectiveTranscription,
          agentId,
          chatSessionId
        );
      }
    } catch (error: any) {
      voiceLog('❌ [VoiceWS] Processing error:', error);
      this.sendJson(session.ws, { type: 'error', message: error.message });
    } finally {
      session.isProcessing = false;
    }
  }

  /**
   * Process accumulated audio through STT
   */
  private async processAccumulatedAudio(session: VoiceSession): Promise<void> {
    if (session.isProcessing) {
      return;
    }

    if (session.audioBuffer.length === 0) {
      session.isSpeaking = false;
      this.cleanupStreamingSession(session);
      return;
    }

    session.isProcessing = true;
    session.isSpeaking = false;

    try {
      // Check if we have a streaming result already
      const streamingResult = session.lastPartialText?.trim();

      // Combine audio buffers
      const combinedAudio = Buffer.concat(session.audioBuffer);
      session.audioBuffer = [];
      session.totalAudioBytes = 0;

      const audioDuration = combinedAudio.length / (SAMPLE_RATE * BYTES_PER_SAMPLE);
      voiceLog(
        `🎤 [VoiceWS] Processing ${combinedAudio.length} bytes of audio (${audioDuration.toFixed(2)}s)`
      );

      // Check audio quality before transcription
      // Skip if audio is too quiet (likely noise/silence that slipped through VAD)
      const audioEnergy = this.calculateEnergy(combinedAudio);
      const MIN_AUDIO_ENERGY = 0.002; // Minimum RMS energy for valid speech (lowered to catch quiet mics)
      if (audioEnergy < MIN_AUDIO_ENERGY) {
        voiceLog(
          `🎤 [VoiceWS] Audio energy too low (${audioEnergy.toFixed(6)} < ${MIN_AUDIO_ENERGY}), skipping transcription`
        );
        this.cleanupStreamingSession(session);
        session.isProcessing = false;
        return;
      }
      voiceLog(
        `🎤 [VoiceWS] Audio energy: ${audioEnergy.toFixed(6)} (threshold: ${MIN_AUDIO_ENERGY})`
      );

      // Trim leading AND trailing silence for better transcription
      const chunkSize = SAMPLE_RATE * BYTES_PER_SAMPLE * 0.25; // 250ms chunks
      const silenceThreshold = 0.01; // Threshold for silence detection (higher = more aggressive trimming)
      const minAudioDurationBytes = SAMPLE_RATE * BYTES_PER_SAMPLE * 0.5; // Keep at least 0.5s of audio

      // Find first chunk with speech (trim leading silence)
      let trimStart = 0;
      for (let i = 0; i < combinedAudio.length - chunkSize; i += chunkSize) {
        const chunk = combinedAudio.subarray(i, i + chunkSize);
        const chunkEnergy = this.calculateEnergy(chunk);
        if (chunkEnergy > silenceThreshold) {
          // Found speech - back up 250ms to not cut off the start
          trimStart = Math.max(0, i - chunkSize);
          break;
        }
      }

      // Find last chunk with speech (trim trailing silence)
      let trimEnd = combinedAudio.length;
      for (let i = combinedAudio.length - chunkSize; i >= trimStart; i -= chunkSize) {
        const chunk = combinedAudio.subarray(i, Math.min(i + chunkSize, combinedAudio.length));
        const chunkEnergy = this.calculateEnergy(chunk);
        if (chunkEnergy > silenceThreshold) {
          // Found speech - add 250ms buffer after
          trimEnd = Math.min(combinedAudio.length, i + chunkSize * 2);
          break;
        }
      }

      // Apply trimming
      let trimmedAudio = combinedAudio.subarray(trimStart, trimEnd);

      // Don't trim if it would leave less than minimum duration
      if (
        trimmedAudio.length < minAudioDurationBytes &&
        combinedAudio.length >= minAudioDurationBytes
      ) {
        voiceLog(
          `🎤 [VoiceWS] Skipping trim - would leave only ${(trimmedAudio.length / (SAMPLE_RATE * BYTES_PER_SAMPLE)).toFixed(2)}s`
        );
        trimmedAudio = combinedAudio;
      } else if (trimStart > 0 || trimEnd < combinedAudio.length) {
        const leadingMs = (trimStart / (SAMPLE_RATE * BYTES_PER_SAMPLE)) * 1000;
        const trailingMs =
          ((combinedAudio.length - trimEnd) / (SAMPLE_RATE * BYTES_PER_SAMPLE)) * 1000;
        const finalDuration = (trimmedAudio.length / (SAMPLE_RATE * BYTES_PER_SAMPLE)).toFixed(2);
        voiceLog(
          `🎤 [VoiceWS] Trimmed ${leadingMs.toFixed(0)}ms leading + ${trailingMs.toFixed(0)}ms trailing silence → ${finalDuration}s`
        );
      }

      // If we have a good streaming result, use it directly (faster!)
      if (streamingResult && streamingResult.length > 0 && session.streamingSession) {
        voiceLog(`🎤 [VoiceWS] Using streaming result: "${streamingResult}"`);
        this.cleanupStreamingSession(session);

        // Send final transcription
        this.sendJson(session.ws, {
          type: 'transcription',
          text: streamingResult,
          speakerCount: 0,
        });

        // Clean up temp file not needed
        session.isProcessing = false;
        return;
      }

      // Clean up streaming session if we didn't use its result
      this.cleanupStreamingSession(session);

      // Transcribe with Whisper (with or without diarization)
      this.sendJson(session.ws, { type: 'processing', stage: 'stt' });

      const transcribeOptions: TranscribeOptions = {
        model: LOW_LATENCY_STT ? 'tiny' : VOICE_WHISPER_MODEL,
        language: session.config.language,
      };

      console.log(
        `🎤 [VoiceWS] Transcribe options - model: ${VOICE_WHISPER_MODEL}, language: ${session.config.language ?? 'AUTO-DETECT'}`
      );

      let transcription = '';
      let speakerSegments: SpeakerTranscription[] = [];

      // For diarization or streaming STT, we need file I/O
      // For basic transcription, use direct buffer (faster, no file I/O)
      const streamingEnabled = STREAMING_STT_ENABLED && !LOW_LATENCY_STT;
      const needsFileIO = session.config.diarize || streamingEnabled;
      let audioPath: string | null = null;

      if (needsFileIO) {
        // Remove clipping artifacts (mic pops) before writing to file
        const processedAudio = this.removeClipping(trimmedAudio);

        // Write to temp WAV file for diarization/streaming
        const tempDir = os.tmpdir();
        const timestamp = Date.now();
        audioPath = path.join(tempDir, `voice-ws-${session.id}-${timestamp}.wav`);
        await this.writeWavFile(
          audioPath,
          processedAudio,
          session.config.sampleRate || SAMPLE_RATE
        );

        // Debug: Save a copy for analysis
        const isDev = process.env.NODE_ENV !== 'production' && !process.env.AGLIT_IS_PACKAGED;
        const saveDebugAudio =
          process.env.AGLIT_SAVE_VOICE_DEBUG === '1' ||
          (isDev && process.env.AGLIT_SAVE_VOICE_DEBUG !== '0');
        if (saveDebugAudio) {
          try {
            const baseDir = isDev ? '.aglit-ai-dev' : '.aglit-ai';
            const debugAudioDir = path.join(os.homedir(), baseDir, 'logs', 'voice-debug');
            fs.mkdirSync(debugAudioDir, { recursive: true });
            const debugPath = path.join(debugAudioDir, `voice-${timestamp}.wav`);
            fs.copyFileSync(audioPath, debugPath);
            voiceLog(`🎤 [VoiceWS] Saved debug audio: ${debugPath}`);
          } catch (e) {
            // Ignore debug save errors
          }
        }
      }

      if (!session.config.diarize && streamingEnabled && audioPath) {
        const collectedSegments: string[] = [];
        const streamResult = await transcribeAudioStreaming(audioPath, transcribeOptions, {
          onSegment: segment => {
            if (segment.text && typeof segment.text === 'string') {
              collectedSegments.push(segment.text.trim());
              const partialText = collectedSegments.join(' ').trim();
              if (partialText.length > 0) {
                this.sendJson(session.ws, {
                  type: 'transcription_partial',
                  text: partialText,
                  timestamp: Date.now(),
                });
              }
            }
          },
        });
        if (streamResult.error) {
          this.sendJson(session.ws, { type: 'error', message: streamResult.error });
        }
        transcription = collectedSegments.join(' ').trim();

        // Fallback: If streaming returned no segments, try batch transcription
        if (!transcription && !streamResult.error) {
          const batchResult = await transcribeAudio(audioPath, transcribeOptions);
          if (batchResult.data?.text) {
            transcription = batchResult.data.text.trim();
          }
        }
      } else if (session.config.diarize && audioPath) {
        // Use diarization to identify speakers
        const result = await transcribeAudioWithDiarization(audioPath, transcribeOptions);

        if (result.error) {
          // Fallback to regular transcription if diarization fails
          console.warn(
            '⚠️ [VoiceWS] Diarization failed, falling back to basic transcription:',
            result.error
          );
          const fallbackResult = await transcribeAudio(audioPath, transcribeOptions);
          if (fallbackResult.data?.text) {
            transcription = fallbackResult.data.text.trim();
          }
        } else if (result.data) {
          // Parse diarized result
          transcription = result.data.text?.trim() || '';
          speakerSegments = (result.data.segments || []).map((seg: WhisperSpeakerSegment) => ({
            speaker: seg.speaker,
            text: seg.text,
            start: seg.start,
            end: seg.end,
          }));

          console.log(`🎤 [VoiceWS] Diarization found ${result.data.speaker_count} speakers`);
        }
      } else {
        // Basic transcription - use direct buffer (fastest path, no file I/O)
        // Normalize audio before transcription
        const normalizedAudio = this.normalizeAudio(trimmedAudio);
        const result = await transcribeAudioBuffer(normalizedAudio, transcribeOptions);
        voiceLog(
          `🎤 [VoiceWS] Direct buffer result:`,
          JSON.stringify(result.data),
          'error:',
          result.error
        );
        if (result.data?.text) {
          transcription = result.data.text.trim();
        } else if (result.error) {
          this.sendJson(session.ws, { type: 'error', message: result.error });
          session.isProcessing = false;
          return;
        }
      }

      // Clean up temp file if we created one
      if (audioPath) {
        try {
          fs.unlinkSync(audioPath);
        } catch (e) {
          // Ignore
        }
      }

      // Filter out empty transcriptions only - allow single characters like "no", letters, etc.
      if (!transcription || transcription.trim().length === 0) {
        voiceLog(
          '🎤 [VoiceWS] Empty transcription after fallback, skipping:',
          JSON.stringify(transcription)
        );
        session.isProcessing = false;
        return;
      }

      // Filter out gibberish transcriptions (filler words, repeated syllables, etc.)
      const gibberishResult = filterGibberish(transcription);
      if (gibberishResult.isGibberish && gibberishResult.confidence === 'high') {
        voiceLog(`🎤 [VoiceWS] Gibberish filtered (${gibberishResult.reason}): "${transcription}"`);
        session.isProcessing = false;
        return;
      }

      // ============================================================
      // UTTERANCE BUFFERING: Accumulate segments and check completeness
      // ============================================================

      // Add transcription to utterance buffer
      const combinedText = this.addToUtteranceBuffer(session, transcription);
      voiceLog(
        `🎤 [VoiceWS] Utterance buffer: "${combinedText}" (${session.utteranceBuffer.length} segments)`
      );

      // Check if the combined utterance appears complete
      const completeness = checkCompleteness(combinedText);
      const maxDurationExceeded = this.isUtteranceMaxDurationExceeded(session);

      voiceLog(
        `🎤 [VoiceWS] Completeness check: ${completeness}, maxDuration: ${maxDurationExceeded}`
      );

      if (completeness === 'complete' || maxDurationExceeded) {
        // Utterance is complete - flush buffer and process
        const reason = maxDurationExceeded ? 'max_duration' : 'complete';
        await this.flushUtteranceBuffer(session, reason);
        return;
      }

      // Utterance appears incomplete - keep buffering
      // Send partial update to UI so user sees their speech accumulating
      this.sendJson(session.ws, {
        type: 'transcription_partial',
        text: combinedText,
        completeness,
        segmentCount: session.utteranceBuffer.length,
        timestamp: Date.now(),
      });

      voiceLog(`🎤 [VoiceWS] Incomplete utterance, waiting for more: "${combinedText}"`);

      // Start/restart the utterance timeout - will flush after UTTERANCE_TIMEOUT_MS of silence
      this.startUtteranceTimeout(session);

      // Reset processing flag so we can receive more audio segments
      session.isProcessing = false;
    } catch (error: any) {
      voiceLog('❌ [VoiceWS] Processing error:', error);
      this.sendJson(session.ws, { type: 'error', message: error.message });
      this.clearUtteranceBuffer(session);
    } finally {
      // Note: isProcessing is set to false inside flushUtteranceBuffer for complete utterances
      // For incomplete utterances, we set it to false above to allow receiving more segments
    }
  }

  /**
   * Handle WebSocket disconnect
   */
  private handleDisconnect(session: VoiceSession): void {
    console.log(`🎤 [VoiceWS] Disconnected: ${session.id}`);

    this.clearProviderSubscription(session);
    this.stopSilenceCheck(session);
    this.clearUtteranceBuffer(session);
    this.stopWakeWordListening(session);

    // Clean up global session event subscription
    if (session.globalSessionSubscriber) {
      unsubscribeFromGlobalSessionEvents(session.globalSessionSubscriber);
      session.globalSessionSubscriber = undefined;
    }

    // Clear audio buffers to prevent memory leaks
    session.audioBuffer = [];
    session.interruptBuffer = [];
    session.preSpeechBuffer = [];
    session.wakeWordAudioBuffer = [];
    session.ttsBuffer = '';

    // Destroy streaming session if exists
    if (session.streamingSession?.destroy) {
      try {
        session.streamingSession.destroy();
      } catch (e) {
        // Ignore cleanup errors
      }
    }

    this.sessions.delete(session.id);
    if (session.config.sessionId) {
      const mapped = this.chatSessionIndex.get(session.config.sessionId);
      if (mapped === session.id) {
        this.chatSessionIndex.delete(session.config.sessionId);
      }
      if (this.activeTtsStreams.has(session.config.sessionId)) {
        this.activeTtsStreams.delete(session.config.sessionId);
      }
    }
  }

  /**
   * Send JSON message to client
   */
  private sendJson(ws: WebSocket, data: any): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  private clearProviderSubscription(session: VoiceSession): void {
    if (session.activeStreamId && session.streamSubscriber) {
      removeSubscriber(session.activeStreamId, session.streamSubscriber);
    }
    session.activeStreamId = undefined;
    session.streamSubscriber = undefined;
    session.ttsBuffer = '';
    session.ttsQueue = [];
    session.ttsDisabled = false;
    session.ttsGenerationId = (session.ttsGenerationId ?? 0) + 1;
  }

  private extractSpeakableChunk(text: string): { chunk?: string; rest: string } {
    const trimmed = text.trimStart();
    if (trimmed.length === 0) {
      return { rest: '' };
    }

    const boundaryRegex = /[.!?](?=\s)/g;
    let lastBoundary = -1;
    let match: RegExpExecArray | null = null;
    while ((match = boundaryRegex.exec(trimmed)) !== null) {
      lastBoundary = match.index;
    }

    if (lastBoundary >= 0 && lastBoundary + 1 >= 30) {
      const chunk = trimmed.slice(0, lastBoundary + 1);
      const rest = trimmed.slice(lastBoundary + 1).trimStart();
      return { chunk, rest };
    }

    if (trimmed.length >= 220) {
      const cutoff = trimmed.lastIndexOf(' ', 220);
      const splitIndex = cutoff > 40 ? cutoff : 220;
      const chunk = trimmed.slice(0, splitIndex).trim();
      const rest = trimmed.slice(splitIndex).trimStart();
      return { chunk, rest };
    }

    return { rest: trimmed };
  }

  private queueTTSSegment(session: VoiceSession, segment: string): void {
    const cleaned = segment.trim();
    if (!cleaned || session.ttsDisabled) {
      return;
    }

    if (!session.ttsQueue) {
      session.ttsQueue = [];
    }

    session.ttsQueue.push(cleaned);
    void this.processTTSQueue(session, session.ttsGenerationId ?? 0);
  }

  private async processTTSQueue(session: VoiceSession, generationId: number): Promise<void> {
    if (session.ttsActive || !session.ttsQueue || session.ttsQueue.length === 0) {
      return;
    }

    const chatSessionId = session.config.sessionId;
    if (!chatSessionId) {
      session.ttsQueue = [];
      return;
    }

    session.ttsActive = true;

    while (session.ttsQueue.length > 0) {
      if (session.ttsDisabled || generationId !== (session.ttsGenerationId ?? 0)) {
        break;
      }

      const next = session.ttsQueue.shift();
      if (!next) {
        continue;
      }

      const { voice, lang } = getVoiceForLanguage(session.config.language || 'en');
      const started = this.startTTSStream(chatSessionId, 'wav');
      if (!started) {
        continue;
      }

      const streamResult = await speakStreaming(
        {
          text: next,
          voice,
          lang,
          speed: 1.05,
        },
        {
          onChunk: chunk => {
            if (!session.ttsDisabled && generationId === (session.ttsGenerationId ?? 0)) {
              this.sendTTSChunk(chatSessionId, chunk);
            }
          },
        }
      );

      this.endTTSStream(chatSessionId, 'wav');
      if (streamResult.error) {
        break;
      }
    }

    session.ttsActive = false;
  }

  private async waitForStreamRegistration(
    streamId: string,
    sessionId: string,
    timeoutMs: number = 2000
  ): Promise<string | null> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const entry = getActiveProviderInvocations().find(
        inv => inv.streamId === streamId || inv.sessionId === sessionId
      );
      if (entry) {
        return entry.streamId;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  }

  /**
   * Get filler phrases for an agent - uses agent's custom phrases or falls back to root agent defaults.
   */
  private async getFillerPhrases(agentId: string): Promise<string[]> {
    try {
      const AgentManagementService = container.resolve('AgentManagementService') as {
        getAgent: (id: string) => Promise<{ fillerPhrases?: string[] } | null>;
      };
      const agent = await AgentManagementService.getAgent(agentId);
      if (agent?.fillerPhrases && agent.fillerPhrases.length > 0) {
        return agent.fillerPhrases;
      }
    } catch (error) {
      voiceLog(`⚠️ [VoiceWS] Failed to get agent filler phrases: ${error}`);
    }
    // Fall back to root agent filler phrases (canonical source)
    return ROOT_AGENT_FILLER_PHRASES;
  }

  /**
   * Speak a filler phrase via TTS and stream to the client.
   * This reduces perceived latency by giving immediate audio feedback.
   */
  private async speakFiller(session: VoiceSession, text: string, language: string): Promise<void> {
    const startTime = Date.now();
    const chatSessionId = session.config.sessionId;

    console.log(`🗣️ [VoiceWS] speakFiller called: "${text}", sessionId=${chatSessionId}`);

    if (!chatSessionId || session.ws.readyState !== WebSocket.OPEN) {
      console.log(`🗣️ [VoiceWS] speakFiller SKIPPED: no sessionId or ws not open`);
      return;
    }

    try {
      const { voice, lang } = getVoiceForLanguage(language);
      console.log(`🗣️ [VoiceWS] Speaking filler: "${text}" with voice ${voice}, lang=${lang}`);

      // Start TTS stream to client
      const streamStarted = this.startTTSStream(chatSessionId, 'wav');
      console.log(`🗣️ [VoiceWS] TTS stream started: ${streamStarted}`);

      await speakStreaming(
        { text, voice, lang, speed: 1.4 }, // Slightly faster for filler
        {
          onChunk: (chunk: Buffer) => {
            const sent = this.sendTTSChunk(chatSessionId, chunk);
            if (!sent) {
              console.warn(`🗣️ [VoiceWS] Failed to send TTS chunk`);
            }
          },
          onDone: () => {
            this.endTTSStream(chatSessionId);
            const elapsed = Date.now() - startTime;
            console.log(`🗣️ [VoiceWS] Filler TTS complete in ${elapsed}ms`);
          },
          onError: (message: string) => {
            console.error(`⚠️ [VoiceWS] Filler TTS error: ${message}`);
            this.endTTSStream(chatSessionId);
          },
          chunkMs: 100, // Smaller chunks for faster perceived start
        }
      );
    } catch (error) {
      console.error(`⚠️ [VoiceWS] speakFiller error:`, error);
      this.endTTSStream(chatSessionId);
    }
  }

  private async startServerSideInvocation(
    session: VoiceSession,
    text: string,
    agentId: string,
    chatSessionId: string
  ): Promise<void> {
    const invocationStartTime = Date.now();
    voiceLog(`⏱️ [VoiceWS] startServerSideInvocation BEGIN: "${text.slice(0, 50)}..."`);

    if (!text || !text.trim()) {
      return;
    }

    // Immediately send a filler phrase to reduce perceived latency
    // The filler is both shown in dialog (llm_chunk) and spoken (TTS)
    const fillerPhrases = await this.getFillerPhrases(agentId);
    const filler = fillerPhrases[Math.floor(Math.random() * fillerPhrases.length)];
    console.log(`🗣️ [VoiceWS] Sending filler phrase: "${filler}"`);

    // Send filler to dialog immediately
    this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
    this.sendJson(session.ws, { type: 'llm_chunk', text: filler, timestamp: Date.now() });

    // Generate and stream filler TTS in background (don't await - let invocation proceed)
    void this.speakFiller(session, filler, session.config.language || 'en');

    // Session is created lazily by invokeSession when the first message is sent
    // No explicit session creation needed - the session ID is just an identifier

    const existing = getActiveProviderInvocations().find(
      entry => entry.sessionId === chatSessionId && entry.status === 'active'
    );
    if (existing) {
      this.sendJson(session.ws, {
        type: 'warning',
        message: 'Session already active; skipping server-side voice invocation.',
        timestamp: Date.now(),
      });
      return;
    }

    this.clearProviderSubscription(session);

    const streamId = `voice-${chatSessionId}-${Date.now()}`;
    const ws = session.ws;
    let llmStarted = false;

    const subscriber = (event: Record<string, unknown>) => {
      if (ws.readyState !== WebSocket.OPEN) {
        return;
      }

      const type = event.type as string | undefined;
      if (type && type.startsWith('tool_')) {
        voiceLog(`⏱️ [VoiceWS] Tool event: ${type} (+${Date.now() - invocationStartTime}ms)`);

        // Extract speak text from avatar speak tool to show in chat dialog
        // This ensures the user sees what the assistant said in voice mode
        const data = event.data as Record<string, unknown> | undefined;
        const toolName = (data?.toolName as string) || (data?.name as string) || '';
        const args = data?.arguments as Record<string, unknown> | undefined;
        const isAvatarSpeak =
          (toolName === 'p1_avatar' || toolName === 'p1_system_speak') &&
          args?.action === 'speak' &&
          typeof args?.text === 'string';

        if (isAvatarSpeak && type === 'tool_start') {
          const speakText = args?.text as string;
          voiceLog(`🗣️ [VoiceWS] Avatar speak detected: "${speakText.slice(0, 50)}..."`);
          // Send the speak text as llm response so it appears in chat dialog
          if (!llmStarted) {
            llmStarted = true;
            this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
          }
          this.sendJson(ws, { type: 'llm_chunk', text: speakText, timestamp: Date.now() });
        }

        session.ttsDisabled = true;
        session.ttsBuffer = '';
        session.ttsQueue = [];
        return;
      }
      if (type === 'message_start') {
        if (!llmStarted) {
          llmStarted = true;
          voiceLog(`⏱️ [VoiceWS] LLM FIRST TOKEN: +${Date.now() - invocationStartTime}ms`);
          this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
        }
        session.ttsDisabled = false;
        session.ttsBuffer = '';
        session.ttsQueue = [];
        session.ttsGenerationId = (session.ttsGenerationId ?? 0) + 1;
        return;
      }
      if (type === 'text_delta') {
        const delta = (event as { delta?: string }).delta;
        if (typeof delta === 'string' && delta.length > 0) {
          if (!llmStarted) {
            llmStarted = true;
            this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
          }
          this.sendJson(ws, { type: 'llm_chunk', text: delta, timestamp: Date.now() });
          if (!session.ttsDisabled) {
            const updated = `${session.ttsBuffer ?? ''}${delta}`;
            const extracted = this.extractSpeakableChunk(updated);
            // Cap ttsBuffer size to prevent memory leaks (10KB max)
            const MAX_TTS_BUFFER_SIZE = 10000;
            session.ttsBuffer =
              extracted.rest.length > MAX_TTS_BUFFER_SIZE
                ? extracted.rest.slice(-MAX_TTS_BUFFER_SIZE)
                : extracted.rest;
            if (extracted.chunk) {
              this.queueTTSSegment(session, extracted.chunk);
            }
          }
        }
        return;
      }
      if (type === 'message_added') {
        const message = (event as { message?: { content?: string } }).message;
        if (message?.content) {
          this.sendJson(ws, { type: 'llm_end', text: message.content, timestamp: Date.now() });
          if (!session.ttsDisabled) {
            const combined = `${session.ttsBuffer ?? ''} ${message.content}`.trim();
            session.ttsBuffer = '';
            if (combined) {
              this.queueTTSSegment(session, combined);
            }
          }
        }
        return;
      }
      if (type === 'session_stop') {
        this.clearProviderSubscription(session);
      }
      // Handle session_pause or paused_action_created (tool requiring approval)
      // Notify client so voice mode can show approval UI or exit gracefully
      if (type === 'session_pause' || type === 'paused_action_created') {
        const reason = (event as { reason?: string }).reason || 'pending_approval';
        voiceLog(`⏸️ [VoiceWS] Session paused (${type}): ${reason}`);
        this.sendJson(ws, {
          type: 'session_paused',
          reason: reason || 'pending_approval',
          timestamp: Date.now(),
        });
        // Clear TTS state since we're waiting for user approval
        session.ttsDisabled = true;
        session.ttsBuffer = '';
        session.ttsQueue = [];
      }
    };

    session.activeStreamId = streamId;
    session.streamSubscriber = subscriber;

    voiceLog(`⏱️ [VoiceWS] Calling invokeSession... (+${Date.now() - invocationStartTime}ms)`);
    const invokeStart = Date.now();
    const invocationPromise = invokeSession({
      agentId,
      sessionId: chatSessionId,
      query: text,
      voiceMode: true, // Enable voice mode so LLM uses speak tool for responses
      streamId,
    })
      .then(invocationStarted => {
        voiceLog(
          `⏱️ [VoiceWS] invokeSession returned: ${invocationStarted} (${
            Date.now() - invokeStart
          }ms)`
        );
        if (!invocationStarted) {
          this.clearProviderSubscription(session);
        }
        return invocationStarted;
      })
      .catch(error => {
        voiceLog('❌ [VoiceWS] invokeSession error:', error);
        this.clearProviderSubscription(session);
        return false;
      });

    const waitStart = Date.now();
    const registeredStreamId = await this.waitForStreamRegistration(streamId, chatSessionId);
    voiceLog(`⏱️ [VoiceWS] waitForStreamRegistration: ${Date.now() - waitStart}ms`);
    if (!registeredStreamId) {
      this.clearProviderSubscription(session);
      return;
    }

    if (registeredStreamId !== session.activeStreamId) {
      this.clearProviderSubscription(session);
      session.activeStreamId = registeredStreamId;
      session.streamSubscriber = subscriber;
    }

    const subscribed = addSubscriber(registeredStreamId, subscriber);
    if (!subscribed) {
      this.clearProviderSubscription(session);
    }

    // Fire-and-forget: we already subscribed; log final status when ready
    void invocationPromise;
  }

  /**
   * Write PCM audio to WAV file
   */
  private async writeWavFile(filePath: string, pcmData: Buffer, sampleRate: number): Promise<void> {
    const numChannels = 1;
    const bitsPerSample = 16;
    const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const durationSeconds = pcmData.length / (sampleRate * numChannels * (bitsPerSample / 8));

    // Normalize audio to boost quiet microphone input for better transcription
    // Testing showed Moonshine needs RMS ~0.1 for reliable transcription
    const normalizedData = this.normalizeAudio(pcmData);

    // WAV header (44 bytes)
    const header = Buffer.alloc(44);

    // RIFF chunk
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + normalizedData.length, 4);
    header.write('WAVE', 8);

    // fmt chunk
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);

    // data chunk
    header.write('data', 36);
    header.writeUInt32LE(normalizedData.length, 40);

    fs.writeFileSync(filePath, Buffer.concat([header, normalizedData]));
  }

  /**
   * Detect and remove clipped regions (mic pops, artifacts) from audio.
   * Clipping appears as many consecutive samples at or near max amplitude.
   * These artifacts confuse speech recognition models.
   */
  private removeClipping(pcmData: Buffer): Buffer {
    const samples = pcmData.length / 2;
    const CLIP_THRESHOLD = 32000; // Samples at or above this are considered clipped
    const MIN_CLIP_RUN = 10; // Need at least this many consecutive clipped samples
    const FADE_SAMPLES = 50; // Fade in/out around clipped regions

    // Find clipped regions
    const clippedRegions: Array<{ start: number; end: number }> = [];
    let clipStart = -1;

    for (let i = 0; i < samples; i++) {
      const sample = Math.abs(pcmData.readInt16LE(i * 2));
      const isClipped = sample >= CLIP_THRESHOLD;

      if (isClipped && clipStart === -1) {
        clipStart = i;
      } else if (!isClipped && clipStart !== -1) {
        const runLength = i - clipStart;
        if (runLength >= MIN_CLIP_RUN) {
          clippedRegions.push({ start: clipStart, end: i });
        }
        clipStart = -1;
      }
    }

    // Handle case where clipping extends to end
    if (clipStart !== -1 && samples - clipStart >= MIN_CLIP_RUN) {
      clippedRegions.push({ start: clipStart, end: samples });
    }

    if (clippedRegions.length === 0) {
      return pcmData;
    }

    voiceLog(
      `🔊 [VoiceWS] Detected ${clippedRegions.length} clipped region(s), removing artifacts`
    );

    // Create output buffer and zero out clipped regions with fade
    const outputBuffer = Buffer.from(pcmData);
    for (const region of clippedRegions) {
      // Expand region slightly to catch the full artifact
      const expandedStart = Math.max(0, region.start - FADE_SAMPLES);
      const expandedEnd = Math.min(samples, region.end + FADE_SAMPLES);

      // Zero out the clipped region
      for (let i = expandedStart; i < expandedEnd; i++) {
        outputBuffer.writeInt16LE(0, i * 2);
      }

      // Apply fade-in after the zeroed region
      const fadeEnd = Math.min(samples, expandedEnd + FADE_SAMPLES);
      for (let i = expandedEnd; i < fadeEnd; i++) {
        const fadeRatio = (i - expandedEnd) / FADE_SAMPLES;
        const sample = pcmData.readInt16LE(i * 2);
        outputBuffer.writeInt16LE(Math.round(sample * fadeRatio), i * 2);
      }

      // Apply fade-out before the zeroed region
      const fadeStart = Math.max(0, expandedStart - FADE_SAMPLES);
      for (let i = fadeStart; i < expandedStart; i++) {
        const fadeRatio = (expandedStart - i) / FADE_SAMPLES;
        const sample = pcmData.readInt16LE(i * 2);
        outputBuffer.writeInt16LE(Math.round(sample * (1 - fadeRatio)), i * 2);
      }
    }

    return outputBuffer;
  }

  /**
   * Normalize audio PCM data to target peak level for better transcription.
   * Also removes clipping artifacts before normalization.
   * Target: -3dB (about 23000 out of 32767 max for 16-bit audio)
   */
  private normalizeAudio(pcmData: Buffer): Buffer {
    // First remove any clipping artifacts (mic pops)
    const declippedData = this.removeClipping(pcmData);

    const samples = declippedData.length / 2; // 16-bit samples
    const TARGET_PEAK = 23000; // -3dB
    const MIN_PEAK = 50; // Below this, audio is essentially silence (lowered from 500 to catch quiet mics)
    const MAX_GAIN = 50; // Increased from 20 to handle very quiet microphones

    // Find current peak
    let maxAbsSample = 0;
    for (let i = 0; i < samples; i++) {
      const sample = declippedData.readInt16LE(i * 2);
      maxAbsSample = Math.max(maxAbsSample, Math.abs(sample));
    }

    voiceLog(
      `🔊 [VoiceWS] Audio peak: ${maxAbsSample} (${(20 * Math.log10(maxAbsSample / 32767)) | 0}dB)`
    );

    // If audio is already loud enough, return as-is
    if (maxAbsSample >= TARGET_PEAK) {
      return declippedData;
    }
    // Only skip if audio is essentially silence (peak < 50, about -56dB)
    if (maxAbsSample < MIN_PEAK) {
      voiceLog(`🔊 [VoiceWS] Audio is silence (peak=${maxAbsSample}), skipping normalization`);
      return declippedData;
    }

    // Calculate gain factor with maximum limit
    let gain = TARGET_PEAK / maxAbsSample;
    if (gain > MAX_GAIN) {
      voiceLog(`🔊 [VoiceWS] Capping gain from ${gain.toFixed(1)}x to ${MAX_GAIN}x`);
      gain = MAX_GAIN;
    }
    voiceLog(`🔊 [VoiceWS] Normalizing audio: peak=${maxAbsSample}, gain=${gain.toFixed(2)}x`);

    // Apply gain with clipping protection
    const normalizedBuffer = Buffer.alloc(declippedData.length);
    for (let i = 0; i < samples; i++) {
      const sample = declippedData.readInt16LE(i * 2);
      let amplified = Math.round(sample * gain);
      // Clip to 16-bit range
      amplified = Math.max(-32768, Math.min(32767, amplified));
      normalizedBuffer.writeInt16LE(amplified, i * 2);
    }

    return normalizedBuffer;
  }

  /**
   * Stream TTS audio to a connected voice session by chat session ID.
   */
  streamTTSAudio(chatSessionId: string, audioData: Buffer, format: string = 'wav'): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      return false;
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    this.sendJson(session.ws, { type: 'tts_start', format });
    // Encrypt audio if E2E is enabled
    const dataToSend =
      session.e2eEnabled && session.encryptionKey
        ? this.encryptBinary(session.encryptionKey, audioData)
        : audioData;
    session.ws.send(dataToSend);
    this.sendJson(session.ws, { type: 'tts_end', format });
    // Start conversation grace period - allow speaking without wake word for 10 seconds
    this.startConversationGracePeriod(session);
    return true;
  }

  /**
   * Start conversation grace period after TTS ends.
   * During this period, user can speak without needing to say the wake word.
   */
  private startConversationGracePeriod(session: VoiceSession, durationMs: number = 10000): void {
    session.conversationGraceUntil = Date.now() + durationMs;
    voiceLog(
      `💬 [VoiceWS] Conversation grace period started - ${durationMs / 1000}s to respond without wake word`
    );
  }

  /**
   * Stream TTS audio chunks to a connected voice session by chat session ID.
   */
  streamTTSChunks(chatSessionId: string, chunks: Buffer[], format: string = 'wav'): boolean {
    if (chunks.length === 0) {
      return false;
    }
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      return false;
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      return false;
    }

    this.sendJson(session.ws, { type: 'tts_start', format, chunks: chunks.length });
    for (const chunk of chunks) {
      // Encrypt chunk if E2E is enabled
      const dataToSend =
        session.e2eEnabled && session.encryptionKey
          ? this.encryptBinary(session.encryptionKey, chunk)
          : chunk;
      session.ws.send(dataToSend);
    }
    this.sendJson(session.ws, { type: 'tts_end', format });
    // Start conversation grace period - allow speaking without wake word for 10 seconds
    this.startConversationGracePeriod(session);
    return true;
  }

  startTTSStream(chatSessionId: string, format: string = 'wav'): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      return false;
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (this.activeTtsStreams.has(chatSessionId)) {
      return true;
    }
    this.activeTtsStreams.add(chatSessionId);
    this.sendJson(session.ws, { type: 'tts_start', format });
    return true;
  }

  sendTTSChunk(chatSessionId: string, chunk: Buffer): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      return false;
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    // Encrypt chunk if E2E is enabled
    const dataToSend =
      session.e2eEnabled && session.encryptionKey
        ? this.encryptBinary(session.encryptionKey, chunk)
        : chunk;
    session.ws.send(dataToSend);
    return true;
  }

  endTTSStream(chatSessionId: string, format: string = 'wav'): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      return false;
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (this.activeTtsStreams.has(chatSessionId)) {
      this.activeTtsStreams.delete(chatSessionId);
    }
    this.sendJson(session.ws, { type: 'tts_end', format });
    // Start conversation grace period - allow speaking without wake word for 10 seconds
    this.startConversationGracePeriod(session);
    return true;
  }

  /**
   * Check if a voice session is connected for a chat session.
   */
  hasVoiceSession(chatSessionId: string): boolean {
    return this.chatSessionIndex.has(chatSessionId);
  }

  /**
   * Get active session count
   */
  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  // ─── Wake Word Detection ────────────────────────────────────────────────────

  /**
   * Build default wake words from agent name.
   * Uses the first word of the name as fallback when no wakeWords configured.
   */
  private buildDefaultWakeWords(agentName?: string): string[] {
    if (!agentName) {
      return [];
    }
    // Use first word of agent name (e.g., "Aglit" from "Aglit Assistant")
    const firstName = agentName.split(/\s+/)[0];
    return [firstName];
  }

  /**
   * Start wake word listening mode.
   * Uses VAD to detect complete utterances and transcribe them.
   */
  private startWakeWordListening(session: VoiceSession): void {
    // Clear any existing state
    this.stopWakeWordListening(session);

    // Reset wake word state
    session.rollingTextBuffer = '';
    session.wakeWordAudioBuffer = [];
    session.wakeWordDetected = false;
    session.wakeWordContext = null;
    session.lastSpeechTime = Date.now();

    // Reset VAD state for wake word
    session.wakeWordIsSpeaking = false;
    session.wakeWordSpeechStartTime = null;
    session.wakeWordPreSpeechBuffer = [];

    console.log(`👂 [WakeWord] Started VAD-based listening for: ${session.wakeWords.join(', ')}`);
    voiceLog(`👂 [WakeWord] Started listening for: ${session.wakeWords.join(', ')}`);
  }

  /**
   * Stop wake word listening mode.
   */
  private stopWakeWordListening(session: VoiceSession): void {
    if (session.wakeWordTranscribeInterval) {
      clearInterval(session.wakeWordTranscribeInterval);
      session.wakeWordTranscribeInterval = null;
    }
    session.wakeWordAudioBuffer = [];
    session.wakeWordDetected = false;
    session.wakeWordContext = null;
    // Reset VAD state
    session.wakeWordIsSpeaking = false;
    session.wakeWordSpeechStartTime = null;
    session.wakeWordPreSpeechBuffer = [];
    voiceLog(`👂 [WakeWord] Stopped listening`);
  }

  /**
   * Transcribe a complete VAD-detected utterance for wake word detection.
   * Called when silence is detected after speech ends.
   */
  private async transcribeWakeWordUtterance(session: VoiceSession): Promise<void> {
    // Skip if no audio accumulated or session closed
    if (session.wakeWordAudioBuffer.length === 0) return;
    if (session.ws.readyState !== WebSocket.OPEN) return;

    // Grab the accumulated audio and reset buffer
    const audioBuffer = Buffer.concat(session.wakeWordAudioBuffer);
    session.wakeWordAudioBuffer = [];

    // Skip if audio is too short (less than 200ms)
    const minBytes = 0.2 * SAMPLE_RATE * BYTES_PER_SAMPLE;
    if (audioBuffer.length < minBytes) {
      console.log(`👂 [WakeWord] Utterance too short (${audioBuffer.length} bytes), skipping`);
      return;
    }

    // Calculate audio duration for logging
    const audioDurationMs = (audioBuffer.length / BYTES_PER_SAMPLE / SAMPLE_RATE) * 1000;
    const energy = this.calculateEnergy(audioBuffer);

    console.log(
      `👂 [WakeWord] Processing utterance: ${audioDurationMs.toFixed(0)}ms, energy: ${energy.toFixed(4)}`
    );

    try {
      // Use small model for wake word detection (medium was too slow to load)
      // Force English to reduce hallucinations from multilingual model
      // Skip confidence filter - we tolerate lower confidence for wake word detection
      // because short phrases like "Hey Lucas" often have higher no_speech_prob
      const result = await transcribeAudioBuffer(audioBuffer, {
        model: 'small',
        language: 'en',
        skipConfidenceFilter: true,
      });

      if (result.error) {
        console.warn(`⚠️ [WakeWord] Transcription error: ${result.error}`);
        return;
      }

      if (result.data?.text) {
        const text = result.data.text.trim();
        if (text.length > 0) {
          console.log(
            `👂 [WakeWord] Heard: "${text}" (looking for: ${session.wakeWords.join(', ')})`
          );

          // Update rolling buffer with new text
          this.updateRollingTextBuffer(session, text);

          // Check for wake word in the transcription
          if (!session.wakeWordDetected) {
            this.checkForWakeWord(session, text);
          }
        }
      }

      // Set cooldown after processing to avoid continuous TV transcription
      // Only listen again after 3 seconds of silence
      session.wakeWordCooldownUntil = Date.now() + 3000;
      console.log(`👂 [WakeWord] Pausing wake word listening for 3s`);
    } catch (err) {
      console.error(`❌ [WakeWord] Utterance transcription error:`, err);
    }
  }

  /**
   * Update rolling text buffer, keeping last ~500 characters.
   */
  private updateRollingTextBuffer(session: VoiceSession, newText: string): void {
    session.rollingTextBuffer += ' ' + newText;
    // Keep last 500 characters
    if (session.rollingTextBuffer.length > 500) {
      session.rollingTextBuffer = session.rollingTextBuffer.slice(-500);
    }
  }

  /**
   * Check if any wake word appears in transcribed text.
   * Uses case-insensitive match with fuzzy phonetic matching for common mistranscriptions.
   */
  private checkForWakeWord(session: VoiceSession, newText: string): void {
    if (!session.wakeWords || session.wakeWords.length === 0) return;

    const searchText = newText.toLowerCase();

    // Common Whisper mistranscriptions of "Lucas" - add these as fallback matches
    const lucasFuzzyPatterns = [
      'lucas',
      'lukas',
      'luke',
      'luca',
      'hey lucas',
      'hey lukas',
      'hey luke',
      'look us',
      'look as',
      'lucas,',
      'dukka',
      'duka',
      'nuka',
      'ducas',
      'lookas',
    ];

    // Check each wake word variation (exact match first)
    for (const wakeWord of session.wakeWords) {
      const wakeWordLower = wakeWord.toLowerCase();
      const wakeWordIndex = searchText.indexOf(wakeWordLower);

      if (wakeWordIndex !== -1) {
        this.triggerWakeWordDetection(session, wakeWord, newText, wakeWordIndex);
        return;
      }
    }

    // Fuzzy match for Lucas variations if any wake word contains "lucas"
    const hasLucasWakeWord = session.wakeWords.some(w => w.toLowerCase().includes('lucas'));
    if (hasLucasWakeWord) {
      for (const pattern of lucasFuzzyPatterns) {
        const patternIndex = searchText.indexOf(pattern);
        if (patternIndex !== -1) {
          console.log(`👂 [WakeWord] Fuzzy match: "${pattern}" in "${newText}"`);
          this.triggerWakeWordDetection(session, pattern, newText, patternIndex);
          return;
        }
      }
    }
  }

  /**
   * Trigger wake word detection with the matched word.
   */
  private triggerWakeWordDetection(
    session: VoiceSession,
    matchedWord: string,
    fullText: string,
    matchIndex: number
  ): void {
    session.wakeWordDetected = true;
    session.wakeWordContext = {
      beforeText: session.rollingTextBuffer.slice(-500),
      afterText: fullText.slice(matchIndex + matchedWord.length),
      fullText: fullText,
      detectedAt: Date.now(),
    };

    console.log(`👂 [WakeWord] Detected "${matchedWord}" in "${fullText}" - capturing until pause`);
    voiceLog(
      `👂 [WakeWord] Detected "${matchedWord}" with context before:`,
      session.wakeWordContext.beforeText.slice(-100)
    );

    // Notify client
    this.sendJson(session.ws, {
      type: 'wake_word_detected',
      wakeWord: matchedWord,
      timestamp: Date.now(),
    });
  }

  /**
   * Check if we should flush wake word utterance (silence detected).
   * Called from VAD silence detection.
   */
  private checkWakeWordPauseFlush(session: VoiceSession, silenceDuration: number): void {
    if (!session.wakeWordDetected || !session.wakeWordContext) return;

    // Use same silence threshold as regular VAD
    if (silenceDuration >= VAD_SILENCE_DURATION_MS) {
      // Pause detected - flush the wake word utterance
      // Use full text including wake word (e.g., "Hey Lucas, what's the weather?")
      const userQuery = session.wakeWordContext.fullText.trim();

      console.log(
        `👂 [WakeWord] Pause detected - processing query (${userQuery.length} chars): "${userQuery.slice(0, 50)}..."`
      );
      voiceLog(`👂 [WakeWord] User query:`, userQuery);

      // Process the query (text after wake word) through normal pipeline
      void this.processWakeWordUtterance(session, userQuery);

      // Reset wake word state (but keep listening)
      session.wakeWordDetected = false;
      session.wakeWordContext = null;
    }
  }

  /**
   * Process complete wake word utterance.
   * Sends to the normal transcription pipeline.
   */
  private async processWakeWordUtterance(session: VoiceSession, text: string): Promise<void> {
    if (!text || text.trim().length === 0) return;

    const cleanText = text.trim();
    voiceLog(`👂 [WakeWord] Processing utterance:`, cleanText);

    // IMPORTANT: Keep awaitingWakeWord = true during processing!
    // Previously we set it to false here, which allowed regular transcription
    // path to process audio while invokeSession was running (10-20 seconds).
    // This caused multiple concurrent invocations and the "stuck" issue.
    // The wake word utterance is already being processed through this path,
    // so we don't need to disable wake word gating.
    voiceLog(`👂 [WakeWord] Processing utterance (awaitingWakeWord stays true to block noise)`);

    // Send transcription to client (same as regular transcription)
    this.sendJson(session.ws, {
      type: 'transcription',
      text: cleanText,
      timestamp: Date.now(),
      fromWakeWord: true, // Flag to indicate this came from wake word detection
    });

    // If server loop is enabled, invoke the session
    if (session.config.serverLoop) {
      try {
        const agentId = session.config.agentId || 'root-agent';
        const chatSessionId = session.config.sessionId;

        // Check for pending approvals before invoking
        // If there's a pending approval, notify the user instead of trying to invoke
        const { PausedToolService: PTS } = require('../agent/paused-tool-service');
        const pausedToolService = container.resolve(PTS) as any;
        const pendingApprovals =
          pausedToolService.getPendingApprovalsForSession?.(chatSessionId) || [];

        if (pendingApprovals.length > 0) {
          voiceLog(
            `⏸️ [WakeWord] Session has ${pendingApprovals.length} pending approval(s) - notifying user`
          );
          // Notify client that there's a pending approval
          this.sendJson(session.ws, {
            type: 'session_paused',
            reason: 'pending_approval',
            message: 'There is a pending tool approval. Please approve or reject it first.',
            timestamp: Date.now(),
          });
          // Send as LLM response so it shows in the dialog
          this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
          this.sendJson(session.ws, {
            type: 'llm_chunk',
            text: 'There is a pending approval. Please check the approval dialog.',
            timestamp: Date.now(),
          });
          this.sendJson(session.ws, {
            type: 'llm_end',
            text: 'There is a pending approval. Please check the approval dialog.',
            timestamp: Date.now(),
          });
          return;
        }

        const streamId = randomUUID();
        session.activeStreamId = streamId;

        await invokeSession({
          agentId,
          sessionId: chatSessionId,
          query: cleanText,
          voiceMode: true,
          streamId,
        });

        // Response complete - awaitingWakeWord is already true, just log
        voiceLog(`👂 [WakeWord] Response complete - continuing to await wake word`);

        // Notify client that we're ready for next wake word
        this.sendJson(session.ws, {
          type: 'wake_word_listening',
          active: true,
          wakeWords: session.wakeWords,
        });
      } catch (err) {
        voiceLog(`⚠️ [WakeWord] Failed to invoke session:`, err);
        // awaitingWakeWord is already true, just notify client
        this.sendJson(session.ws, {
          type: 'wake_word_listening',
          active: true,
          wakeWords: session.wakeWords,
        });
      }
    } else {
      // If not in server loop mode, client will handle the response
      // awaitingWakeWord stays true, notify client
      this.sendJson(session.ws, {
        type: 'wake_word_listening',
        active: true,
        wakeWords: session.wakeWords,
      });
    }
  }
}

// Singleton instance
export const voiceWebSocketService = new VoiceWebSocketService();
