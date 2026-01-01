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
import { warmupKokoroEnvironment } from '../tool/first-party-providers/system/tools/kokoro-bridge';
import { prewarmWhisper } from '../stt-bridge';
import { container } from 'tsyringe';
import type { VoiceApprovalHandler } from './voice-approval-handler';
import type { VoiceInterruptHandler } from './voice-interrupt-handler';
import type { VoiceIntentClassifier } from './voice-intent-classifier';
import { filterGibberish } from './gibberish-filter';
import { loadConversationHistory } from '../tool/first-party-providers/system/tools/chat-history-service';

// Debug file logging for voice websocket
const VOICE_LOG_PATH = path.join(os.homedir(), '.aglit-ai-dev', 'logs', 'voice-ws.log');
function voiceLog(...args: any[]) {
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  console.log(...args);
  try {
    fs.mkdirSync(path.dirname(VOICE_LOG_PATH), { recursive: true });
    fs.appendFileSync(VOICE_LOG_PATH, message);
  } catch (e) {
    // Ignore file write errors
  }
}

// VAD Configuration (can be tuned via environment variables)
// Energy thresholds: Higher = less sensitive to noise, lower = more sensitive
const VAD_SILENCE_THRESHOLD = Number(process.env.AGLIT_VAD_SILENCE_THRESHOLD) || 0.012; // Energy below this = silence
const VAD_SPEECH_THRESHOLD = Number(process.env.AGLIT_VAD_SPEECH_THRESHOLD) || 0.03; // Energy above this = speech
const VAD_SILENCE_DURATION_MS = Number(process.env.AGLIT_VAD_SILENCE_MS) || 700; // Wait 0.7s of silence before processing (was 1.5s)
const VAD_MIN_SPEECH_DURATION_MS = Number(process.env.AGLIT_VAD_MIN_SPEECH_MS) || 250; // Minimum 0.25s of speech to process (was 0.5s)
const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2; // 16-bit PCM
// Max audio duration before forcing a flush (shorter = faster transcription, longer = better context)
const MAX_AUDIO_DURATION_SECONDS = Number(process.env.AGLIT_VAD_MAX_DURATION_S) || 10; // Allow longer utterances
const MAX_AUDIO_BUFFER_BYTES = MAX_AUDIO_DURATION_SECONDS * SAMPLE_RATE * BYTES_PER_SAMPLE; // e.g., 10s = 320,000 bytes
const VOICE_WHISPER_MODEL = (() => {
  const allowed = ['tiny', 'base', 'small', 'medium', 'large', 'turbo'] as const;
  const raw = process.env.AGLIT_VOICE_WHISPER_MODEL;
  if (raw && allowed.includes(raw as (typeof allowed)[number])) {
    return raw as (typeof allowed)[number];
  }
  return 'base'; // Use base model for better accuracy
})();
// Disable streaming STT by default - it spawns new processes and is slow
// Use the persistent MoonshineServer via transcribeAudio instead
const STREAMING_STT_ENABLED = process.env.AGLIT_VOICE_STREAMING_STT === '1';

// E2E encryption constants (must match client)
const AES_GCM_NONCE_LENGTH = 12;
const AES_GCM_TAG_LENGTH = 16;

export interface VoiceWebSocketConfig {
  /** Chat session ID - REQUIRED for voice approval and context */
  sessionId: string;
  agentId?: string; // Optional - for context only, not used for LLM
  language?: string;
  sampleRate?: number;
  /** Enable speaker diarization (default: false for faster response) */
  diarize?: boolean;
  /** Enable continuous listening mode with intent classification */
  continuousListening?: boolean;
  /** Agent name for intent classification (helps detect direct address) */
  agentName?: string;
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
}

class VoiceWebSocketService {
  private sessions = new Map<string, VoiceSession>();
  private chatSessionIndex = new Map<string, string>();
  private activeTtsStreams = new Set<string>();
  private wss: WebSocketServer | null = null;
  private _debugSampleCount = 0;
  private _voiceApprovalHandler: VoiceApprovalHandler | null = null;

  /**
   * Lazily resolve the voice approval handler.
   * This avoids circular dependencies during module initialization.
   */
  private getVoiceApprovalHandler(): VoiceApprovalHandler | null {
    if (this._voiceApprovalHandler) {
      return this._voiceApprovalHandler;
    }

    try {
      // Dynamically import to avoid circular dependencies
      const { VoiceApprovalHandler: Handler } = require('./voice-approval-handler');
      const { ToolApprovalService: TAS } = require('../agent/tool-approval-service');
      const AgentManagementService = container.resolve('AgentManagementService') as any;
      const ToolApprovalServiceInstance = container.resolve(TAS) as any;
      const ToolsProviderService = container.resolve('ToolsProviderService') as any;

      this._voiceApprovalHandler = new Handler(
        AgentManagementService,
        ToolApprovalServiceInstance,
        ToolsProviderService
      );
      return this._voiceApprovalHandler;
    } catch (error) {
      // Services not yet available - this is expected during early initialization
      voiceLog('⚠️ [VoiceWS] Voice approval handler not available yet:', error);
      return null;
    }
  }

  private _voiceInterruptHandler: VoiceInterruptHandler | null = null;

  /**
   * Lazily resolve the voice interrupt handler.
   * Used to validate if an interrupt transcription is a real stop command.
   */
  private getVoiceInterruptHandler(): VoiceInterruptHandler | null {
    if (this._voiceInterruptHandler) {
      return this._voiceInterruptHandler;
    }

    try {
      const { VoiceInterruptHandler: Handler } = require('./voice-interrupt-handler');
      const AgentManagementService = container.resolve('AgentManagementService') as any;
      const ToolsProviderService = container.resolve('ToolsProviderService') as any;

      this._voiceInterruptHandler = new Handler(AgentManagementService, ToolsProviderService);
      return this._voiceInterruptHandler;
    } catch (error) {
      voiceLog('⚠️ [VoiceWS] Voice interrupt handler not available yet:', error);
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
        language: 'en',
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
      // Log first few binary messages to verify audio is arriving
      if (!session.frameCount || session.frameCount < 3) {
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
          language: msg.language || 'en',
          sampleRate: msg.sampleRate || SAMPLE_RATE,
          diarize: msg.diarize === true, // Default to false for faster response
          continuousListening: msg.continuousListening === true, // Enable intent classification
        };
        this.chatSessionIndex.set(session.config.sessionId, session.id);
        console.log(`🎤 [VoiceWS] Config updated:`, session.config);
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

      default:
        console.warn(`⚠️ [VoiceWS] Unknown message type: ${msg.type}`);
    }
  }

  /**
   * Handle incoming audio data with VAD
   * Supports continuous listening and interruption (barge-in)
   */
  private handleAudioData(session: VoiceSession, audioData: Buffer): void {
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

    // Debug: Log energy levels periodically
    if (!session.lastEnergy) session.lastEnergy = 0;
    if (session.frameCount && session.frameCount % 50 === 0) {
      console.log(
        `🎤 [VoiceWS] Energy: ${energy.toFixed(4)} | Speech threshold: ${VAD_SPEECH_THRESHOLD} | isSpeech: ${isSpeech} | frames: ${session.frameCount}`
      );
    }
    session.lastEnergy = energy;

    // Handle interruption: user speaking while STT is processing
    // Note: Client tracks if assistant is speaking (TTS playing) and should
    // send 'interrupt' command or stop sending audio during TTS playback
    if (isSpeech && session.isProcessing) {
      // Collect interrupt audio
      session.interruptBuffer.push(decryptedData);

      // If we have significant speech during processing, trigger interrupt
      if (session.interruptBuffer.length > 5) {
        // ~100ms of speech
        console.log(`🎤 [VoiceWS] Interrupt detected! User speaking during processing`);
        this.sendJson(session.ws, { type: 'interrupt', timestamp: Date.now() });

        // Mark this audio as coming from an interrupt for later intent validation
        session.isFromInterrupt = true;

        // Move interrupt buffer to main buffer for processing
        session.audioBuffer = [...session.interruptBuffer];
        session.totalAudioBytes = session.audioBuffer.reduce((sum, buf) => sum + buf.length, 0);
        session.interruptBuffer = [];
        session.isSpeaking = true;
        session.speechStartTime = Date.now();
        session.lastSpeechTime = Date.now();
        // Note: isProcessing will be handled by the current processing completing

        // Start silence checking for the new utterance
        this.startSilenceCheck(session);
      }
      return;
    }

    // Clear interrupt buffer if no speech detected
    if (isSilence && session.interruptBuffer.length > 0) {
      session.interruptBuffer = [];
    }

    // State machine for VAD
    if (!session.isSpeaking && isSpeech) {
      // Speech started
      session.isSpeaking = true;
      session.speechStartTime = Date.now();
      session.lastSpeechTime = Date.now();
      session.lastPartialText = '';

      // Include pre-speech buffer to capture audio just before speech was detected
      // This prevents cutting off the beginning of words
      session.audioBuffer = [...session.preSpeechBuffer];
      session.totalAudioBytes = session.audioBuffer.reduce((sum, buf) => sum + buf.length, 0);
      session.preSpeechBuffer = []; // Clear the ring buffer

      this.sendJson(session.ws, { type: 'vad_start', timestamp: Date.now() });
      voiceLog(
        `🎤 [VoiceWS] *** SPEECH STARTED *** (energy: ${energy.toFixed(6)}, threshold: ${VAD_SPEECH_THRESHOLD}, pre-buffer: ${session.audioBuffer.length} frames)`
      );

      // Create streaming STT session for real-time partial transcriptions
      if (STREAMING_STT_ENABLED && isStreamingAvailable()) {
        this.startStreamingSession(session);
        // Send pre-buffered audio to streaming STT
        for (const buf of session.audioBuffer) {
          session.streamingSession?.send(buf);
        }
      }

      // Start silence checking
      this.startSilenceCheck(session);
    }

    if (session.isSpeaking) {
      // Accumulate audio
      session.audioBuffer.push(decryptedData);
      session.totalAudioBytes += decryptedData.length;

      // Send audio to streaming STT for partial results
      if (session.streamingSession) {
        session.streamingSession.send(decryptedData);
      }

      // Only count actual speech (above speech threshold) for silence detection
      // This prevents fan noise (between silence and speech thresholds) from
      // keeping the speech session alive forever
      if (isSpeech) {
        session.lastSpeechTime = Date.now();
      }

      // Force flush if buffer exceeds max duration (Moonshine works best with shorter chunks)
      if (session.totalAudioBytes >= MAX_AUDIO_BUFFER_BYTES && !session.isProcessing) {
        const duration = session.totalAudioBytes / (SAMPLE_RATE * BYTES_PER_SAMPLE);
        voiceLog(
          `🎤 [VoiceWS] Buffer at ${duration.toFixed(1)}s - forcing intermediate transcription`
        );

        // End current streaming session to finalize
        if (session.streamingSession) {
          session.streamingSession.end();
        }

        // Process what we have so far
        this.sendJson(session.ws, { type: 'vad_end', timestamp: Date.now() });
        void this.processAccumulatedAudio(session);

        // If still receiving audio, restart speaking state after a small delay
        // to let the processing start and clear the buffer
        if (!isSilence) {
          setTimeout(() => {
            if (!session.isSpeaking && !session.isProcessing) {
              session.isSpeaking = true;
              session.speechStartTime = Date.now();
              session.lastSpeechTime = Date.now();
              this.startSilenceCheck(session);
              if (STREAMING_STT_ENABLED && isStreamingAvailable()) {
                this.startStreamingSession(session);
              }
            }
          }, 100);
        }
      }
    } else {
      // Not speaking - maintain a rolling buffer of recent audio
      // This captures audio just before speech is detected
      session.preSpeechBuffer.push(decryptedData);
      if (session.preSpeechBuffer.length > PRE_SPEECH_BUFFER_FRAMES) {
        session.preSpeechBuffer.shift(); // Remove oldest frame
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
          console.log(
            `🎤 [VoiceWS] Speech ended (duration: ${speechDuration}ms, silence: ${silenceDuration}ms)`
          );
          this.processAccumulatedAudio(session);
        } else {
          // Too short, discard
          console.log(`🎤 [VoiceWS] Speech too short (${speechDuration}ms), discarding`);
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

  /**
   * Process accumulated audio through STT
   */
  private async processAccumulatedAudio(session: VoiceSession): Promise<void> {
    if (session.isProcessing) {
      console.log('⚠️ [VoiceWS] Already processing, skipping');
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
      const MIN_AUDIO_ENERGY = 0.005; // Minimum RMS energy for valid speech (lowered for natural audio without AGC)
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
        model: VOICE_WHISPER_MODEL,
        language: session.config.language,
      };

      let transcription = '';
      let speakerSegments: SpeakerTranscription[] = [];

      // For diarization or streaming STT, we need file I/O
      // For basic transcription, use direct buffer (faster, no file I/O)
      const needsFileIO = session.config.diarize || STREAMING_STT_ENABLED;
      let audioPath: string | null = null;

      if (needsFileIO) {
        // Write to temp WAV file for diarization/streaming
        const tempDir = os.tmpdir();
        const timestamp = Date.now();
        audioPath = path.join(tempDir, `voice-ws-${session.id}-${timestamp}.wav`);
        await this.writeWavFile(audioPath, trimmedAudio, session.config.sampleRate || SAMPLE_RATE);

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

      if (!session.config.diarize && STREAMING_STT_ENABLED && audioPath) {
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
        voiceLog('🎤 [VoiceWS] Empty transcription, skipping:', JSON.stringify(transcription));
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

      // Get session IDs for later use
      const chatSessionId = session.config.sessionId;
      const agentId = session.config.agentId;

      // Continuous listening mode: Classify intent to filter noise/background speech
      let effectiveTranscription = transcription;
      if (session.config.continuousListening && chatSessionId && agentId) {
        const intentClassifier = this.getVoiceIntentClassifier();
        if (intentClassifier) {
          try {
            // Load conversation history for context
            const conversationHistory = loadConversationHistory({
              agentId,
              sessionId: chatSessionId,
              limit: 20, // Last 20 messages for classification context
            });

            const classificationResult = await intentClassifier.classifyIntent({
              transcription,
              conversationHistory,
              sessionId: chatSessionId,
              agentId,
              agentName: session.config.agentName,
            });

            if (!classificationResult.shouldProcess) {
              // Speech should be filtered (noise, background, talking to someone else)
              voiceLog(
                `🎤 [VoiceWS] Intent filtered (${classificationResult.intent}, ${classificationResult.latencyMs}ms): "${transcription}" - ${classificationResult.reason}`
              );

              // Send filtered event to client for logging/UI feedback
              this.sendJson(session.ws, {
                type: 'transcription_filtered',
                text: transcription,
                intent: classificationResult.intent,
                confidence: classificationResult.confidence,
                reason: classificationResult.reason,
                latencyMs: classificationResult.latencyMs,
                timestamp: Date.now(),
              });

              session.isProcessing = false;
              return;
            }

            // Use corrected text if ASR error was detected
            if (classificationResult.correctedText) {
              voiceLog(
                `🎤 [VoiceWS] ASR corrected: "${transcription}" → "${classificationResult.correctedText}"`
              );
              effectiveTranscription = classificationResult.correctedText;
            }

            voiceLog(
              `🎤 [VoiceWS] Intent classified (${classificationResult.intent}, ${classificationResult.latencyMs}ms): "${transcription}" - PROCESS`
            );
          } catch (classifyError) {
            // On classification error, default to processing (fail open)
            voiceLog(
              '⚠️ [VoiceWS] Intent classification failed, processing anyway:',
              classifyError
            );
          }
        }
      }

      // Check for pending tool approvals - route to voice approval handler if present

      // Debug logging for voice approval flow
      voiceLog(
        `🔍 [VoiceWS] Voice approval check: sessionId=${chatSessionId || 'MISSING'}, agentId=${agentId || 'MISSING'}, transcription="${transcription.substring(0, 50)}"`
      );

      if (chatSessionId && agentId) {
        const approvalHandler = this.getVoiceApprovalHandler();
        const hasPending = approvalHandler?.hasPendingApprovals(chatSessionId);
        voiceLog(
          `🔍 [VoiceWS] Approval handler: available=${!!approvalHandler}, hasPendingApprovals=${hasPending}`
        );

        if (approvalHandler && hasPending) {
          voiceLog(
            `🎤 [VoiceWS] Pending approvals detected for session ${chatSessionId}, routing to approval handler`
          );

          try {
            const approvalResult = await approvalHandler.handleVoiceApproval(
              session.id,
              transcription,
              chatSessionId,
              agentId
            );

            if (approvalResult.handled) {
              // Send approval result to client instead of transcription
              this.sendJson(session.ws, {
                type: 'voice_approval_result',
                action: approvalResult.action,
                spokenResponse: approvalResult.spokenResponse,
                result: approvalResult.result,
                originalTranscription: transcription,
                timestamp: Date.now(),
              });

              voiceLog(
                `🎤 [VoiceWS] Voice approval handled: ${approvalResult.action}`,
                approvalResult.spokenResponse
              );

              // Note: The spokenResponse is sent to the client via the voice_approval_result event.
              // The client can use p1_system speak tool to speak the response if desired.
              // We don't stream TTS here to keep the voice approval flow simple.

              return; // Don't send transcription to client - approval was handled
            } else {
              voiceLog(
                `🎤 [VoiceWS] Voice approval not handled, falling through to normal transcription`
              );
              // Fall through to send transcription normally
            }
          } catch (approvalError) {
            voiceLog('⚠️ [VoiceWS] Error handling voice approval:', approvalError);
            // Fall through to send transcription normally
          }
        }
      }

      // Check if this transcription came from an interrupt
      // If so, validate in background if it's a real stop command
      const wasFromInterrupt = session.isFromInterrupt;
      session.isFromInterrupt = false; // Reset flag

      if (wasFromInterrupt && chatSessionId) {
        const interruptHandler = this.getVoiceInterruptHandler();
        if (interruptHandler) {
          // Run interrupt validation in background - don't block
          interruptHandler
            .validateInterrupt(transcription, chatSessionId)
            .then(result => {
              if (result.isInterrupt && result.confidence === 'high') {
                voiceLog(
                  `🎤 [VoiceWS] Interrupt validated as STOP command: "${transcription}" (intent: ${result.intent})`
                );
                // Send stop command event to client
                this.sendJson(session.ws, {
                  type: 'session_stop_command',
                  transcription,
                  intent: result.intent,
                  timestamp: Date.now(),
                });
              } else {
                voiceLog(
                  `🎤 [VoiceWS] Interrupt NOT a stop command: "${transcription}" (intent: ${result.intent || 'other'})`
                );
                // Not a stop command - transcription already sent, will be processed as normal message
              }
            })
            .catch(err => {
              voiceLog('⚠️ [VoiceWS] Interrupt validation failed:', err);
              // On error, don't stop - let the session continue
            });
        }
      }

      // Send transcription with speaker segments if available
      // Client will handle sending this to the chat API
      // Use effectiveTranscription if ASR correction was applied
      this.sendJson(session.ws, {
        type: 'transcription',
        text: effectiveTranscription,
        originalText: effectiveTranscription !== transcription ? transcription : undefined,
        speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
        speakerCount:
          speakerSegments.length > 0 ? new Set(speakerSegments.map(s => s.speaker)).size : 1,
        timestamp: Date.now(),
      });

      voiceLog(
        `🎤 [VoiceWS] Transcription sent to client: "${effectiveTranscription}"` +
          (effectiveTranscription !== transcription ? ` (original: "${transcription}")` : '')
      );
      // Client will now call the chat API with this transcription
      // LLM response streaming and TTS via p1_system speak tool are handled client-side
    } catch (error: any) {
      voiceLog('❌ [VoiceWS] Processing error:', error);
      this.sendJson(session.ws, { type: 'error', message: error.message });
    } finally {
      session.isProcessing = false;
    }
  }

  /**
   * Handle WebSocket disconnect
   */
  private handleDisconnect(session: VoiceSession): void {
    console.log(`🎤 [VoiceWS] Disconnected: ${session.id}`);

    this.stopSilenceCheck(session);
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
   * Normalize audio PCM data to target peak level for better transcription
   * Target: -3dB (about 23000 out of 32767 max for 16-bit audio)
   */
  private normalizeAudio(pcmData: Buffer): Buffer {
    const samples = pcmData.length / 2; // 16-bit samples
    const TARGET_PEAK = 23000; // -3dB
    const MIN_PEAK = 50; // Below this, audio is essentially silence (lowered from 500 to catch quiet mics)
    const MAX_GAIN = 50; // Increased from 20 to handle very quiet microphones

    // Find current peak
    let maxAbsSample = 0;
    for (let i = 0; i < samples; i++) {
      const sample = pcmData.readInt16LE(i * 2);
      maxAbsSample = Math.max(maxAbsSample, Math.abs(sample));
    }

    voiceLog(
      `🔊 [VoiceWS] Audio peak: ${maxAbsSample} (${(20 * Math.log10(maxAbsSample / 32767)) | 0}dB)`
    );

    // If audio is already loud enough, return as-is
    if (maxAbsSample >= TARGET_PEAK) {
      return pcmData;
    }
    // Only skip if audio is essentially silence (peak < 50, about -56dB)
    if (maxAbsSample < MIN_PEAK) {
      voiceLog(`🔊 [VoiceWS] Audio is silence (peak=${maxAbsSample}), skipping normalization`);
      return pcmData;
    }

    // Calculate gain factor with maximum limit
    let gain = TARGET_PEAK / maxAbsSample;
    if (gain > MAX_GAIN) {
      voiceLog(`🔊 [VoiceWS] Capping gain from ${gain.toFixed(1)}x to ${MAX_GAIN}x`);
      gain = MAX_GAIN;
    }
    voiceLog(`🔊 [VoiceWS] Normalizing audio: peak=${maxAbsSample}, gain=${gain.toFixed(2)}x`);

    // Apply gain with clipping protection
    const normalizedBuffer = Buffer.alloc(pcmData.length);
    for (let i = 0; i < samples; i++) {
      const sample = pcmData.readInt16LE(i * 2);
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
    return true;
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
}

// Singleton instance
export const voiceWebSocketService = new VoiceWebSocketService();
