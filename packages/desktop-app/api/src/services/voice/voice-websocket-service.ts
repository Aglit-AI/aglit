/**
 * Voice WebSocket Service
 *
 * Real-time bidirectional voice streaming over WebSocket.
 *
 * Protocol:
 * - Client sends: Binary audio frames (PCM 16-bit, mono, 16kHz)
 * - Server sends: JSON messages for events + binary for TTS audio
 *
 * Message types (JSON):
 * - { type: 'config', sampleRate: 16000, language: 'en', sessionId: '...', agentId: '...', diarize: true }
 * - { type: 'vad_start' } - Speech detected
 * - { type: 'vad_end' } - Speech ended
 * - { type: 'transcription', text: '...', speakers?: SpeakerTranscription[], speakerCount: number }
 *   - speakers: Array of { speaker: 'SPEAKER_00', text: '...', start: 0.0, end: 1.5 }
 * - { type: 'llm_start' }
 * - { type: 'llm_chunk', text: '...' }
 * - { type: 'llm_end', text: '...' }
 * - { type: 'tts_start' }
 * - { type: 'tts_end' }
 * - { type: 'error', message: '...' }
 *
 * Binary messages:
 * - Client → Server: Raw PCM audio
 * - Server → Client: WAV audio chunks for TTS playback
 */

import { WebSocket, WebSocketServer } from 'ws';
import { IncomingMessage } from 'http';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { container } from 'tsyringe';
import {
  transcribeAudio,
  transcribeAudioWithDiarization,
  TranscribeOptions,
  WhisperSpeakerSegment,
} from '../whisper-bridge.js';
import {
  speak,
  speakAndPlay,
  getVoiceForLanguage,
} from '../tool/first-party-providers/system/tools/kokoro-bridge.js';
import { invokeSession, InvokeSessionOptions } from '../chat/chat-orchestrator-service.js';
import { loadConversationHistory } from '../tool/first-party-providers/system/tools/chat-history-service.js';
import { AgentManagementService } from '../agent/agent-management-service.js';
import { ROOT_AGENT_ID, ROOT_AGENT_INTRODUCTION_PHRASES } from '../agent/system/root-agent.js';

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

// VAD Configuration
const VAD_SILENCE_THRESHOLD = 0.03; // Energy threshold for silence detection (increased to reduce noise triggers)
const VAD_SPEECH_THRESHOLD = 0.05; // Energy threshold for speech detection (increased to reduce noise triggers)
const VAD_SILENCE_DURATION_MS = 700; // How long to wait after speech stops (reduced for faster response)
const VAD_MIN_SPEECH_DURATION_MS = 400; // Minimum speech to consider valid (increased for better transcription)
const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2; // 16-bit PCM

export interface VoiceWebSocketConfig {
  sessionId?: string; // Optional - will be created lazily on first transcription
  agentId: string;
  language?: string;
  sampleRate?: number;
  /** Enable speaker diarization (default: true) */
  diarize?: boolean;
}

/** Speaker segment from transcription */
export interface SpeakerTranscription {
  speaker: string; // e.g., "SPEAKER_00"
  text: string;
  start: number;
  end: number;
}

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
  /** Chat session ID for LLM context - generated lazily on first transcription */
  chatSessionId: string | null;
  /** Whether assistant is currently speaking (TTS playing) */
  isAssistantSpeaking: boolean;
  /** Buffer for interrupt audio (collected while processing) */
  interruptBuffer: Buffer[];
  /** Whether an introduction phrase has been sent */
  introSent: boolean;
}

class VoiceWebSocketService {
  private sessions = new Map<string, VoiceSession>();
  private wss: WebSocketServer | null = null;

  /**
   * Initialize WebSocket server
   */
  initialize(wss: WebSocketServer): void {
    this.wss = wss;

    wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
      this.handleConnection(ws, req);
    });

    console.log('🎤 [VoiceWS] WebSocket service initialized');
  }

  /**
   * Handle new WebSocket connection
   */
  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const sessionId = randomUUID();
    console.log(`🎤 [VoiceWS] New connection: ${sessionId}`);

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
      chatSessionId: null,
      isAssistantSpeaking: false,
      interruptBuffer: [],
      introSent: false,
    };

    this.sessions.set(sessionId, session);

    ws.on('message', (data: Buffer | string) => {
      this.handleMessage(session, data);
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
      this.handleAudioData(session, data);
    }
  }

  /**
   * Handle JSON control message
   */
  private handleJsonMessage(session: VoiceSession, msg: any): void {
    switch (msg.type) {
      case 'config':
        session.config = {
          sessionId: msg.sessionId || session.config.sessionId,
          agentId: msg.agentId || session.config.agentId,
          language: msg.language || 'en',
          sampleRate: msg.sampleRate || SAMPLE_RATE,
          diarize: msg.diarize === true, // Default to false for faster response
        };
        console.log(`🎤 [VoiceWS] Config updated:`, session.config);

        // Warn if no agentId is configured
        if (!session.config.agentId || session.config.agentId.trim().length === 0) {
          console.warn('⚠️ [VoiceWS] No agentId provided in config - LLM responses will fail');
          this.sendJson(session.ws, {
            type: 'warning',
            message:
              'No agent ID configured. Voice transcription will work but LLM responses will fail.',
          });
        }

        this.sendJson(session.ws, { type: 'config_ack', config: session.config });
        void this.maybeSendIntroduction(session);
        break;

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
    // Calculate audio energy for VAD
    const energy = this.calculateEnergy(audioData);
    const isSpeech = energy > VAD_SPEECH_THRESHOLD;
    const isSilence = energy < VAD_SILENCE_THRESHOLD;

    // Handle interruption: user speaking while assistant is speaking/processing
    if (isSpeech && (session.isProcessing || session.isAssistantSpeaking)) {
      // Collect interrupt audio
      session.interruptBuffer.push(audioData);

      // If we have significant speech during assistant turn, trigger interrupt
      if (session.interruptBuffer.length > 5) {
        // ~100ms of speech
        console.log(`🎤 [VoiceWS] Interrupt detected! User speaking over assistant`);
        this.sendJson(session.ws, { type: 'interrupt', timestamp: Date.now() });

        // Move interrupt buffer to main buffer for processing
        session.audioBuffer = [...session.interruptBuffer];
        session.totalAudioBytes = session.audioBuffer.reduce((sum, buf) => sum + buf.length, 0);
        session.interruptBuffer = [];
        session.isSpeaking = true;
        session.speechStartTime = Date.now();
        session.lastSpeechTime = Date.now();
        session.isAssistantSpeaking = false;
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
      session.audioBuffer = [];
      session.totalAudioBytes = 0;

      this.sendJson(session.ws, { type: 'vad_start', timestamp: Date.now() });
      console.log(`🎤 [VoiceWS] Speech started (energy: ${energy.toFixed(4)})`);

      // Start silence checking
      this.startSilenceCheck(session);
    }

    if (session.isSpeaking) {
      // Accumulate audio
      session.audioBuffer.push(audioData);
      session.totalAudioBytes += audioData.length;

      if (!isSilence) {
        session.lastSpeechTime = Date.now();
      }
    }
  }

  /**
   * Calculate RMS energy of audio buffer
   */
  private calculateEnergy(audioData: Buffer): number {
    if (audioData.length < 2) return 0;

    let sum = 0;
    const samples = audioData.length / BYTES_PER_SAMPLE;

    for (let i = 0; i < audioData.length - 1; i += BYTES_PER_SAMPLE) {
      // Read 16-bit signed integer (little-endian)
      const sample = audioData.readInt16LE(i);
      // Normalize to -1 to 1
      const normalized = sample / 32768;
      sum += normalized * normalized;
    }

    return Math.sqrt(sum / samples);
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
        }
        this.stopSilenceCheck(session);
      }
    }, 100);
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
   * Send transcription to LLM and get response
   */
  private async sendToLLM(session: VoiceSession, transcription: string): Promise<string | null> {
    const agentId = session.config.agentId;

    if (!agentId || agentId.trim().length === 0) {
      console.error('❌ [VoiceWS] No agentId configured - cannot send to LLM');
      this.sendJson(session.ws, {
        type: 'error',
        message: 'No agent ID configured. Please restart voice chat.',
      });
      return null;
    }

    // Lazily create chat session ID if not provided
    if (!session.chatSessionId) {
      session.chatSessionId = session.config.sessionId || `voice-${session.id}`;
      console.log(`🎤 [VoiceWS] Created chat session: ${session.chatSessionId}`);
    }

    try {
      this.sendJson(session.ws, { type: 'llm_start' });

      // Send to LLM via the chat orchestrator
      const invokeOptions: InvokeSessionOptions = {
        agentId,
        sessionId: session.chatSessionId,
        provider: 'claude', // Default provider - could be made configurable
        query: transcription,
        recordUserMessage: true,
        isSubInvocation: true, // Don't trigger notifications
      };

      voiceLog(
        `🎤 [VoiceWS] Sending to LLM: "${transcription.substring(0, 50)}..." with agentId: ${agentId}, sessionId: ${session.chatSessionId}`
      );

      const success = await invokeSession(invokeOptions);
      voiceLog(`🎤 [VoiceWS] invokeSession returned: ${success}`);

      if (!success) {
        voiceLog('❌ [VoiceWS] LLM invocation failed');
        this.sendJson(session.ws, { type: 'error', message: 'LLM invocation failed' });
        return null;
      }

      // Read the last assistant message from conversation history
      const history = loadConversationHistory({
        agentId,
        sessionId: session.chatSessionId,
        limit: 10,
      });

      // Find the last assistant message
      let llmResponse: string | null = null;
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i].role === 'assistant' && history[i].content?.trim()) {
          llmResponse = history[i].content.trim();
          break;
        }
      }

      if (!llmResponse) {
        voiceLog('⚠️ [VoiceWS] No assistant response found in history');
        this.sendJson(session.ws, { type: 'error', message: 'No response from LLM' });
        return null;
      }

      voiceLog(`🎤 [VoiceWS] LLM response: "${llmResponse.substring(0, 100)}..."`);

      // Send the full response
      this.sendJson(session.ws, {
        type: 'llm_end',
        text: llmResponse,
        timestamp: Date.now(),
      });

      return llmResponse;
    } catch (error: any) {
      voiceLog('❌ [VoiceWS] LLM error:', error);
      this.sendJson(session.ws, { type: 'error', message: `LLM error: ${error.message}` });
      return null;
    }
  }

  private async maybeSendIntroduction(session: VoiceSession): Promise<void> {
    if (session.introSent) {
      return;
    }
    const agentId = session.config.agentId;
    if (!agentId || agentId.trim().length === 0) {
      return;
    }

    let introductionPhrases: string[] = [];
    try {
      if (container.isRegistered('AgentManagementService')) {
        const agentService = container.resolve<AgentManagementService>('AgentManagementService');
        const agent = await agentService.getAgent(agentId).catch(() => null);
        const raw = (agent as { introductionPhrases?: unknown } | null)?.introductionPhrases;
        if (Array.isArray(raw)) {
          introductionPhrases = raw
            .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
            .filter(Boolean);
        }
      } else if (agentId === ROOT_AGENT_ID) {
        introductionPhrases = [...ROOT_AGENT_INTRODUCTION_PHRASES];
      }
    } catch (error) {
      console.warn('⚠️ [VoiceWS] Failed to resolve introduction phrases:', error);
      return;
    }

    if (introductionPhrases.length === 0) {
      return;
    }

    const phrase = introductionPhrases[Math.floor(Math.random() * introductionPhrases.length)];
    if (!phrase) {
      return;
    }

    session.introSent = true;
    this.sendJson(session.ws, { type: 'llm_start' });
    this.sendJson(session.ws, { type: 'llm_end', text: phrase, timestamp: Date.now() });
    await this.generateTTSResponse(session, phrase, { playLocally: true });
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
      return;
    }

    session.isProcessing = true;
    session.isSpeaking = false;

    try {
      // Combine audio buffers
      const combinedAudio = Buffer.concat(session.audioBuffer);
      session.audioBuffer = [];
      session.totalAudioBytes = 0;

      voiceLog(`🎤 [VoiceWS] Processing ${combinedAudio.length} bytes of audio`);

      // Write to temp WAV file
      const tempDir = os.tmpdir();
      const audioPath = path.join(tempDir, `voice-ws-${session.id}-${Date.now()}.wav`);
      await this.writeWavFile(audioPath, combinedAudio, session.config.sampleRate || SAMPLE_RATE);

      // Transcribe with Whisper (with or without diarization)
      this.sendJson(session.ws, { type: 'processing', stage: 'stt' });

      const transcribeOptions: TranscribeOptions = {
        model: 'base', // Use base model for better accuracy (tiny misses short phrases)
        language: session.config.language,
      };

      voiceLog(`🎤 [VoiceWS] Transcribing with options:`, transcribeOptions);

      let transcription = '';
      let speakerSegments: SpeakerTranscription[] = [];

      if (session.config.diarize) {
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
        // Basic transcription without diarization
        const result = await transcribeAudio(audioPath, transcribeOptions);
        voiceLog(
          `🎤 [VoiceWS] Whisper result:`,
          JSON.stringify(result.data),
          'error:',
          result.error
        );
        if (result.data?.text) {
          transcription = result.data.text.trim();
        } else if (result.error) {
          this.sendJson(session.ws, { type: 'error', message: result.error });
          session.isProcessing = false;
          // Clean up temp file
          try {
            fs.unlinkSync(audioPath);
          } catch (e) {
            /* Ignore */
          }
          return;
        }
      }

      // Clean up temp file
      try {
        fs.unlinkSync(audioPath);
      } catch (e) {
        // Ignore
      }

      if (!transcription) {
        voiceLog('🎤 [VoiceWS] Empty transcription, skipping');
        session.isProcessing = false;
        return;
      }

      // Send transcription with speaker segments if available
      this.sendJson(session.ws, {
        type: 'transcription',
        text: transcription,
        speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
        speakerCount:
          speakerSegments.length > 0 ? new Set(speakerSegments.map(s => s.speaker)).size : 1,
        timestamp: Date.now(),
      });

      voiceLog(`🎤 [VoiceWS] Transcription: "${transcription}"`);

      // Send transcription to LLM and get response
      voiceLog(`🎤 [VoiceWS] Sending to LLM...`);
      const llmResponse = await this.sendToLLM(session, transcription);
      voiceLog(
        `🎤 [VoiceWS] LLM response received: "${llmResponse?.substring(0, 100) || 'null'}..."`
      );

      if (llmResponse) {
        // Generate TTS from LLM response
        voiceLog(`🎤 [VoiceWS] Generating TTS...`);
        await this.generateTTSResponse(session, llmResponse);
        voiceLog(`🎤 [VoiceWS] TTS complete`);
      } else {
        voiceLog(`🎤 [VoiceWS] No LLM response, skipping TTS`);
      }
    } catch (error: any) {
      voiceLog('❌ [VoiceWS] Processing error:', error);
      this.sendJson(session.ws, { type: 'error', message: error.message });
    } finally {
      session.isProcessing = false;
    }
  }

  /**
   * Generate TTS audio and stream to client
   */
  private async generateTTSResponse(
    session: VoiceSession,
    text: string,
    options: { playLocally?: boolean } = {}
  ): Promise<void> {
    try {
      session.isAssistantSpeaking = true;
      this.sendJson(session.ws, { type: 'tts_start' });

      const { voice, lang } = getVoiceForLanguage(session.config.language || 'en');

      const ttsResult = await speak({
        text,
        voice,
        lang,
        speed: 1.1,
      });

      if (ttsResult.error) {
        voiceLog(`❌ [VoiceWS] TTS error: ${ttsResult.error}`);
        session.isAssistantSpeaking = false;
        this.sendJson(session.ws, { type: 'error', message: ttsResult.error });
        return;
      }

      // Read and send the WAV file as binary
      if (ttsResult.outputPath && fs.existsSync(ttsResult.outputPath)) {
        const audioData = fs.readFileSync(ttsResult.outputPath);

        // Send as binary WebSocket message
        if (session.ws.readyState === WebSocket.OPEN) {
          session.ws.send(audioData);
        }

        // Clean up
        try {
          fs.unlinkSync(ttsResult.outputPath);
        } catch (e) {
          // Ignore
        }
      }

      this.sendJson(session.ws, { type: 'tts_end' });

      if (options.playLocally) {
        void speakAndPlay({ text, voice, lang, speed: 1.1 }).catch(error => {
          console.warn('⚠️ [VoiceWS] Local speak failed:', error);
        });
      }
    } catch (error: any) {
      console.error('❌ [VoiceWS] TTS error:', error);
      this.sendJson(session.ws, { type: 'error', message: error.message });
    } finally {
      session.isAssistantSpeaking = false;
    }
  }

  /**
   * Handle WebSocket disconnect
   */
  private handleDisconnect(session: VoiceSession): void {
    console.log(`🎤 [VoiceWS] Disconnected: ${session.id}`);

    this.stopSilenceCheck(session);
    this.sessions.delete(session.id);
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

    // WAV header (44 bytes)
    const header = Buffer.alloc(44);

    // RIFF chunk
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcmData.length, 4);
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
    header.writeUInt32LE(pcmData.length, 40);

    fs.writeFileSync(filePath, Buffer.concat([header, pcmData]));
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
