/**
 * Voice Session Service
 *
 * Manages voice conversation sessions with:
 * - Client-side audio capture (browser MediaRecorder)
 * - Server-side VAD (Silero via Whisper's VAD)
 * - Server-side STT (Whisper)
 * - Server-side TTS (Kokoro)
 *
 * Audio flows:
 * 1. Client sends audio chunks via /voice/{id}/audio
 * 2. Server buffers audio, runs VAD to detect speech segments
 * 3. On speech end, server transcribes via Whisper
 * 4. Server sends transcription to LLM (via chat orchestrator)
 * 5. Server generates TTS audio and streams back via SSE
 */

import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { transcribeAudio, TranscribeOptions } from '../stt-bridge.js';
import {
  speak,
  getVoiceForLanguage,
} from '../tool/first-party-providers/system/tools/kokoro-bridge.js';

export type VoiceSessionState = 'idle' | 'listening' | 'processing' | 'speaking' | 'error';

export interface VoiceEvent {
  type:
    | 'state_change'
    | 'vad_start'
    | 'vad_end'
    | 'transcription'
    | 'llm_chunk'
    | 'llm_complete'
    | 'tts_audio_chunk'
    | 'tts_complete'
    | 'error';
  data?: any;
  timestamp: number;
}

export interface VoiceSession {
  id: string;
  chatSessionId: string;
  agentId: string;
  state: VoiceSessionState;
  sampleRate: number;
  language: string;
  audioBuffer: Buffer[];
  audioBufferDuration: number; // in seconds
  lastAudioTime: number;
  createdAt: number;
  emitter: EventEmitter;
}

interface CreateSessionParams {
  sessionId: string;
  agentId: string;
  sampleRate?: number;
  language?: string;
}

interface ProcessAudioResult {
  success: boolean;
  transcription?: string;
  error?: string;
}

// Configuration
const SILENCE_THRESHOLD_MS = 1500; // Wait 1.5s of silence before processing
const MAX_AUDIO_DURATION_S = 30; // Maximum recording duration
const MIN_AUDIO_DURATION_S = 0.5; // Minimum audio to process
const AUDIO_CHECK_INTERVAL_MS = 100; // How often to check for silence

class VoiceSessionService {
  private sessions = new Map<string, VoiceSession>();
  private silenceCheckIntervals = new Map<string, NodeJS.Timeout>();

  /**
   * Create a new voice session
   */
  async createSession(params: CreateSessionParams): Promise<VoiceSession> {
    const { sessionId, agentId, sampleRate = 16000, language = 'en' } = params;

    const voiceSessionId = randomUUID();

    const session: VoiceSession = {
      id: voiceSessionId,
      chatSessionId: sessionId,
      agentId,
      state: 'idle',
      sampleRate,
      language,
      audioBuffer: [],
      audioBufferDuration: 0,
      lastAudioTime: Date.now(),
      createdAt: Date.now(),
      emitter: new EventEmitter(),
    };

    this.sessions.set(voiceSessionId, session);

    console.log(`🎤 [VoiceSession] Created session ${voiceSessionId} for chat ${sessionId}`);

    return session;
  }

  /**
   * Get an existing session
   */
  getSession(voiceSessionId: string): VoiceSession | undefined {
    return this.sessions.get(voiceSessionId);
  }

  /**
   * Process incoming audio chunk
   */
  async processAudio(
    voiceSessionId: string,
    audioData: Buffer,
    isFinal: boolean = false
  ): Promise<ProcessAudioResult> {
    const session = this.sessions.get(voiceSessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    // Add audio to buffer
    session.audioBuffer.push(audioData);
    session.lastAudioTime = Date.now();

    // Calculate approximate duration (assuming 16-bit PCM at session sample rate)
    const bytesPerSample = 2; // 16-bit
    const durationSeconds = audioData.length / (session.sampleRate * bytesPerSample);
    session.audioBufferDuration += durationSeconds;

    // Update state if this is first audio
    if (session.state === 'idle') {
      this.updateState(session, 'listening');
      this.emitEvent(session, { type: 'vad_start', timestamp: Date.now() });
      this.startSilenceDetection(voiceSessionId);
    }

    // Check if max duration exceeded or marked as final
    if (session.audioBufferDuration >= MAX_AUDIO_DURATION_S || isFinal) {
      return await this.processBufferedAudio(voiceSessionId);
    }

    return { success: true };
  }

  /**
   * Start silence detection timer
   */
  private startSilenceDetection(voiceSessionId: string) {
    // Clear existing interval if any
    this.stopSilenceDetection(voiceSessionId);

    const interval = setInterval(async () => {
      const session = this.sessions.get(voiceSessionId);
      if (!session) {
        this.stopSilenceDetection(voiceSessionId);
        return;
      }

      const silenceDuration = Date.now() - session.lastAudioTime;

      // If enough silence and we have audio, process it
      if (
        silenceDuration >= SILENCE_THRESHOLD_MS &&
        session.audioBufferDuration >= MIN_AUDIO_DURATION_S
      ) {
        this.stopSilenceDetection(voiceSessionId);
        this.emitEvent(session, { type: 'vad_end', timestamp: Date.now() });
        await this.processBufferedAudio(voiceSessionId);
      }
    }, AUDIO_CHECK_INTERVAL_MS);

    this.silenceCheckIntervals.set(voiceSessionId, interval);
  }

  /**
   * Stop silence detection
   */
  private stopSilenceDetection(voiceSessionId: string) {
    const interval = this.silenceCheckIntervals.get(voiceSessionId);
    if (interval) {
      clearInterval(interval);
      this.silenceCheckIntervals.delete(voiceSessionId);
    }
  }

  /**
   * Process buffered audio through STT
   */
  private async processBufferedAudio(voiceSessionId: string): Promise<ProcessAudioResult> {
    const session = this.sessions.get(voiceSessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    if (session.audioBuffer.length === 0 || session.audioBufferDuration < MIN_AUDIO_DURATION_S) {
      // Not enough audio, reset and continue listening
      this.resetAudioBuffer(session);
      return { success: true };
    }

    this.updateState(session, 'processing');

    try {
      // Combine audio buffers
      const bufferedSeconds = session.audioBufferDuration;
      const combinedAudio = Buffer.concat(session.audioBuffer);
      this.resetAudioBuffer(session);

      // Write to temp file for Whisper
      const tempDir = os.tmpdir();
      const audioPath = path.join(
        tempDir,
        `voice-${session.chatSessionId}-${voiceSessionId}-${Date.now()}.wav`
      );

      // Create WAV file with proper header
      await this.writeWavFile(audioPath, combinedAudio, session.sampleRate);

      // Transcribe with Whisper
      const transcribeOptions: TranscribeOptions = {
        model: 'base', // Fast and accurate for real-time
        language: session.language,
      };

      const sttStartedAt = Date.now();
      console.log(
        `🎤 [VoiceLatency] ASR start session=${session.chatSessionId} voiceSessionId=${voiceSessionId} audioSeconds=${bufferedSeconds.toFixed(2)}`
      );
      const result = await transcribeAudio(audioPath, transcribeOptions);
      const sttElapsedMs = Date.now() - sttStartedAt;

      // Clean up temp file
      try {
        fs.unlinkSync(audioPath);
      } catch (e) {
        // Ignore cleanup errors
      }

      if (result.error) {
        console.log(
          `🎤 [VoiceLatency] ASR error session=${session.chatSessionId} voiceSessionId=${voiceSessionId} sttMs=${sttElapsedMs} error="${result.error}"`
        );
        this.emitEvent(session, {
          type: 'error',
          data: { message: result.error },
          timestamp: Date.now(),
        });
        this.updateState(session, 'listening');
        this.startSilenceDetection(voiceSessionId);
        return { success: false, error: result.error };
      }

      const transcription = result.data?.text?.trim() || '';
      console.log(
        `🎤 [VoiceLatency] ASR complete session=${session.chatSessionId} voiceSessionId=${voiceSessionId} sttMs=${sttElapsedMs} transcriptChars=${transcription.length}`
      );

      if (!transcription) {
        // Empty transcription, go back to listening
        this.updateState(session, 'listening');
        this.startSilenceDetection(voiceSessionId);
        return { success: true };
      }

      // Emit transcription event
      this.emitEvent(session, {
        type: 'transcription',
        data: { text: transcription },
        timestamp: Date.now(),
      });

      console.log(`🎤 [VoiceSession] Transcription: "${transcription}"`);

      // Return transcription - LLM response will be handled by the route handler
      // after receiving the transcription
      return { success: true, transcription };
    } catch (error: any) {
      console.error('❌ [VoiceSession] Failed to process audio:', error);
      this.emitEvent(session, {
        type: 'error',
        data: { message: error.message },
        timestamp: Date.now(),
      });
      this.updateState(session, 'error');
      return { success: false, error: error.message };
    }
  }

  /**
   * Generate TTS audio and stream to client
   */
  async generateTTSResponse(
    voiceSessionId: string,
    text: string
  ): Promise<{ success: boolean; error?: string }> {
    const session = this.sessions.get(voiceSessionId);
    if (!session) {
      return { success: false, error: 'Session not found' };
    }

    this.updateState(session, 'speaking');

    try {
      // Get voice settings for language
      const { voice, lang } = getVoiceForLanguage(session.language);

      // Generate TTS audio
      const ttsResult = await speak({
        text,
        voice,
        lang,
        speed: 1.1, // Slightly faster for natural conversation
      });

      if (ttsResult.error) {
        this.emitEvent(session, {
          type: 'error',
          data: { message: ttsResult.error },
          timestamp: Date.now(),
        });
        this.updateState(session, 'listening');
        this.startSilenceDetection(voiceSessionId);
        return { success: false, error: ttsResult.error };
      }

      // Read the WAV file and stream as base64 chunks
      if (ttsResult.outputPath && fs.existsSync(ttsResult.outputPath)) {
        const audioData = fs.readFileSync(ttsResult.outputPath);
        const base64Audio = audioData.toString('base64');

        // Send audio as a single chunk (could be chunked for longer audio)
        this.emitEvent(session, {
          type: 'tts_audio_chunk',
          data: {
            audio: base64Audio,
            format: 'wav',
            isLast: true,
          },
          timestamp: Date.now(),
        });

        // Clean up temp file
        try {
          fs.unlinkSync(ttsResult.outputPath);
        } catch (e) {
          // Ignore cleanup errors
        }
      }

      this.emitEvent(session, {
        type: 'tts_complete',
        timestamp: Date.now(),
      });

      // Go back to listening
      this.updateState(session, 'listening');
      this.startSilenceDetection(voiceSessionId);

      return { success: true };
    } catch (error: any) {
      console.error('❌ [VoiceSession] Failed to generate TTS:', error);
      this.emitEvent(session, {
        type: 'error',
        data: { message: error.message },
        timestamp: Date.now(),
      });
      this.updateState(session, 'error');
      return { success: false, error: error.message };
    }
  }

  /**
   * Emit an LLM response chunk (for streaming responses)
   */
  emitLLMChunk(voiceSessionId: string, chunk: string, isComplete: boolean = false) {
    const session = this.sessions.get(voiceSessionId);
    if (!session) return;

    this.emitEvent(session, {
      type: isComplete ? 'llm_complete' : 'llm_chunk',
      data: { text: chunk },
      timestamp: Date.now(),
    });
  }

  /**
   * Subscribe to session events
   */
  subscribe(voiceSessionId: string, callback: (event: VoiceEvent) => void): () => void {
    const session = this.sessions.get(voiceSessionId);
    if (!session) {
      return () => {};
    }

    session.emitter.on('event', callback);

    return () => {
      session.emitter.off('event', callback);
    };
  }

  /**
   * Stop and clean up a session
   */
  async stopSession(voiceSessionId: string): Promise<boolean> {
    const session = this.sessions.get(voiceSessionId);
    if (!session) {
      return false;
    }

    // Stop silence detection
    this.stopSilenceDetection(voiceSessionId);

    // Clean up
    session.emitter.removeAllListeners();
    this.sessions.delete(voiceSessionId);

    console.log(`🎤 [VoiceSession] Stopped session ${voiceSessionId}`);

    return true;
  }

  /**
   * Update session state and emit event
   */
  private updateState(session: VoiceSession, state: VoiceSessionState) {
    session.state = state;
    this.emitEvent(session, {
      type: 'state_change',
      data: { state },
      timestamp: Date.now(),
    });
  }

  /**
   * Emit an event to subscribers
   */
  private emitEvent(session: VoiceSession, event: VoiceEvent) {
    session.emitter.emit('event', event);
  }

  /**
   * Reset audio buffer
   */
  private resetAudioBuffer(session: VoiceSession) {
    session.audioBuffer = [];
    session.audioBufferDuration = 0;
  }

  /**
   * Write PCM audio data to WAV file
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
    header.writeUInt32LE(16, 16); // Subchunk1Size
    header.writeUInt16LE(1, 20); // AudioFormat (PCM)
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);

    // data chunk
    header.write('data', 36);
    header.writeUInt32LE(pcmData.length, 40);

    // Write file
    fs.writeFileSync(filePath, Buffer.concat([header, pcmData]));
  }
}

// Singleton instance
export const voiceSessionService = new VoiceSessionService();
