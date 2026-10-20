import { isAuthenticatedLocalSdkRequest } from '../sdk/local-sdk-authorization';
import { createAuthenticatedUserAuthor } from '../chat/message-sender-context';
import type { AcceptedChatRequest } from '../task/chat-aide-admission-service';
import { ChatAideAdmissionService, isChatControlTurn } from '../task/chat-aide-admission-service';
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
import { createEndpointVoiceChannel, requireRemoteVoiceEncryption } from './voice-transport-security';
import { IncomingMessage } from 'http';
import {
  WELL_KNOWN_APP_IDS,
  isHiddenAgentId,
  type LiveStream,
  type VisualFrame,
} from '@aglit-ai/types';
import {
  invokeSession,
  addSubscriber,
  removeSubscriber,
  getActiveProviderInvocations,
  setSessionHiddenUntilUserMessage,
  subscribeToGlobalSessionEvents,
  unsubscribeFromGlobalSessionEvents,
  GlobalSessionEventSubscriber,
} from '../chat/chat-orchestrator-service';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import {
  stripNamespaceMarkers,
  substituteVariables,
} from '../tool/first-party-providers/system/tools/avatar-tool';
import { container } from 'tsyringe';
import type { VoiceInterruptHandler } from './voice-interrupt-handler';
import type { VoiceIntentClassifier } from './voice-intent-classifier';
import { checkCompleteness } from './voice-intent-classifier';
import {
  ROOT_AGENT_FILLER_PHRASES,
  ROOT_AGENT_QUEUED_MESSAGE_PHRASES,
} from '../agent/system/root-agent';
import { emitEventToSession } from '../chat/chat-orchestrator-service';
import { AgentManagementService } from '../agent/agent-management-service';
import { AgentLearningService } from '../agent/agent-learning-service';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import { ChatHistoryService, updateSessionPrewarmState } from '../chat/chat-history-service';
import { readRecentSessionTimelineEntries } from '../chat/session-timeline-log';
import { initializeAgentSession } from '../chat/session-init-service';
import { PathManager } from '../../utils/path-manager';
import type { FileStorageManager } from '../core/file-storage-manager';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { inferMimeTypeFromPath } from '../tool/first-party-providers/file/file-tool-service';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../config/app-scheme';
import { SystemSettingsService } from '../system-settings-service';
import { shouldEmitWakeWordSignal, shouldRecordLearningFrameSignature } from './voice-dedupe-utils';
// ─── Modular Services ─────────────────────────────────────────────────────────
import { voiceTTSService, SpeechQueueItem, prewarmTTSCache } from './voice-tts-service';

function normalizeSpokenText(text: string): string {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}\s'".,!?-]/gu, ''); // drop control chars/odd markers
}

function sanitizeStreamSegment(value: string): string {
  return String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, 120);
}
import {
  voiceSTTService,
  VAD_CONFIG,
  VAD_TIMING_CONFIG,
  MAX_AUDIO_BUFFER_BYTES,
  DEFAULT_STT_MODEL,
  calculateEnergy,
  calculateSpeechActivity,
  calculateVADEnergy,
  SpeakerSegment,
  writeWavFile,
  trimSilence,
  filterGibberish,
} from './voice-stt-service';
import { CARTESIA_DEFAULT_VOICE_ID, prewarmCartesiaSpeech } from './cartesia-speech-service';
import { voiceWakeWordService } from './voice-wake-word-service';
import type {
  ToolStartEventPayload,
  P1SystemInput,
  SystemFinalizeArguments,
} from '@aglit-ai/types';

// Voice logging - enabled for debugging
// Set AGLIT_VOICE_LOG_INTENTS=1 to log only real intents (not noise/messages)
const VOICE_DEBUG_ENABLED = true;
const VOICE_CONSOLE_ENABLED = true;
const VOICE_LOG_INTENTS = process.env.AGLIT_VOICE_LOG_INTENTS === '1';
// Strict mode: only process user speech after explicit wake-word detection.
// Set AGLIT_STRICT_WAKE_WORD_ONLY=0 to restore legacy grace-period behavior.
const STRICT_WAKE_WORD_ONLY = process.env.AGLIT_STRICT_WAKE_WORD_ONLY !== '0';
// Debug mode only: surface display-only transcripts while awaiting wake word.
const EMIT_AWAITING_WAKE_WORD_TRANSCRIPTS =
  process.env.AGLIT_EMIT_AWAITING_WAKE_WORD_TRANSCRIPTS === '1';
const VOICE_LOG_PATH = path.join(PathManager.getUserDataPath(), 'logs', 'voice-ws.log');
const APPROVAL_PROMPT_COOLDOWN_MS = 8000;
const VOICE_EVENT_DEDUPE_WINDOW_MS = 10_000;
const VOICE_EVENT_DEDUPE_MAX_ENTRIES = 512;
const VOICE_EVENT_DEDUPE_TYPES = new Set([
  'tool_start',
  'tool_started',
  'tool_complete',
  'tool_error',
  'paused_action_created',
  'paused_action_resolved',
  'message_start',
  'message_added',
  'provider_error',
  'provider_quota_exceeded',
  'providerError',
  'session_stop',
  'stopped',
]);
const GLOBAL_EVENTS_HANDLED_BY_STREAM = new Set([
  'tool_start',
  'tool_started',
  'tool_complete',
  'tool_error',
  'paused_action_created',
  'paused_action_resolved',
  'message_start',
  'text_delta',
  'message_added',
  'provider_error',
  'provider_quota_exceeded',
  'providerError',
  'session_stop',
  'stopped',
]);

function voiceLog(..._args: any[]) {
  if (!VOICE_DEBUG_ENABLED) return;
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] ${_args.map(a => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')}\n`;
  // Use async write to avoid blocking event loop
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

function voiceConsoleLog(..._args: any[]) {
  if (!VOICE_CONSOLE_ENABLED) return;
  console.log(..._args);
}

// Intent-only logging - logs real voice commands (approve, reject, stop, etc.)
// Skips noise ('ignore') and regular messages ('message') to reduce log volume
function intentLog(intent: string, transcription: string, confidence?: string, extra?: string) {
  if (!VOICE_LOG_INTENTS) return;
  if (intent === 'ignore' || intent === 'message') return; // Skip noise and regular messages
  const timestamp = new Date().toISOString();
  const message = `[${timestamp}] INTENT: ${intent} (${confidence ?? 'n/a'}) - "${transcription}"${extra ? ` - ${extra}` : ''}\n`;
  fs.appendFile(VOICE_LOG_PATH, message, () => {});
}

function isReplayRequest(text: string): boolean {
  const lower = text.trim().toLowerCase();
  return (
    /\b(replay|play\s*back|playback|repeat)\b/.test(lower) &&
    /\b(audio|recording|voice|what i (just )?said)\b/.test(lower)
  );
}

/**
 * Check if transcription is likely TTS echo by comparing word overlap.
 * Returns true if > 40% of words in transcription appear in TTS text.
 */
function isTTSEcho(transcription: string, ttsText: string): boolean {
  if (!transcription || !ttsText) return false;

  const normalizeWords = (text: string): Set<string> => {
    return new Set(
      text
        .toLowerCase()
        .replace(/[^\w\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length > 2) // Skip short words like "a", "is", "to"
    );
  };

  const transcriptionWords = normalizeWords(transcription);
  const ttsWords = normalizeWords(ttsText);

  if (transcriptionWords.size === 0) return false;

  let matchCount = 0;
  for (const word of transcriptionWords) {
    if (ttsWords.has(word)) matchCount++;
  }

  const overlapRatio = matchCount / transcriptionWords.size;
  return overlapRatio > 0.4; // 40% overlap threshold
}

function updateAmbientNoiseFloor(session: VoiceSession, energy: number): number {
  const previous = session.ambientNoiseFloor ?? Math.min(energy, AMBIENT_NOISE_FLOOR_MAX);
  const clampedEnergy = Math.min(energy, AMBIENT_NOISE_FLOOR_MAX);
  const shouldAdapt =
    energy <= Math.max(VAD_SPEECH_THRESHOLD, previous + AMBIENT_NOISE_MARGIN) ||
    !session.isSpeaking;

  if (shouldAdapt) {
    session.ambientNoiseFloor =
      previous === 0
        ? clampedEnergy
        : previous + (clampedEnergy - previous) * AMBIENT_NOISE_FLOOR_ALPHA;
  }

  return session.ambientNoiseFloor ?? previous;
}

function getAdaptiveSpeechThreshold(noiseFloor: number | undefined): number {
  if (!Number.isFinite(noiseFloor) || !noiseFloor || noiseFloor <= 0) {
    return VAD_SPEECH_THRESHOLD;
  }
  return Math.max(
    VAD_SPEECH_THRESHOLD,
    noiseFloor + AMBIENT_NOISE_MARGIN,
    noiseFloor * AMBIENT_NOISE_MULTIPLIER
  );
}

// ─── VAD Constants (from voice-stt-service) ───────────────────────────────────
// These are re-exported aliases for backward compatibility within this file
const VAD_SILENCE_THRESHOLD = VAD_CONFIG.silenceThreshold;
const VAD_SPEECH_THRESHOLD = VAD_CONFIG.speechThreshold;
// Require MUCH clearer speech during TTS to avoid echo-triggered barge-in.
// TTS echo typically has energy 0.02-0.08, real speech directly into mic is 0.1+
const BARGE_IN_SPEECH_THRESHOLD = Number(process.env.AGLIT_BARGE_IN_THRESHOLD) || 0.08;
const BARGE_IN_MIN_DURATION_MS = 300;
const BARGE_IN_SILENCE_MS = 1200;
// Increased from 5s to 30s - rely on silence detection rather than hard cutoff
// This allows users to speak longer sentences during barge-in
const BARGE_IN_MAX_DURATION_MS = 30000;
const VAD_SILENCE_DURATION_MS = VAD_CONFIG.silenceDurationMs;
const VAD_SILENCE_AFTER_WAKE_WORD_MS = VAD_CONFIG.silenceAfterWakeWordMs;
const VAD_MIN_SPEECH_DURATION_MS = VAD_CONFIG.minSpeechDurationMs;
const SAMPLE_RATE = VAD_CONFIG.sampleRate;
const BYTES_PER_SAMPLE = VAD_CONFIG.bytesPerSample;
const UTTERANCE_TIMEOUT_MS = VAD_TIMING_CONFIG.utteranceTimeoutMs;
const UTTERANCE_MAX_DURATION_MS = VAD_TIMING_CONFIG.utteranceMaxDurationMs;
const VOICE_STT_MODEL = DEFAULT_STT_MODEL;
const AMBIENT_NOISE_FLOOR_ALPHA = Number(process.env.AGLIT_VAD_NOISE_FLOOR_ALPHA) || 0.04;
const AMBIENT_NOISE_FLOOR_MAX = Number(process.env.AGLIT_VAD_NOISE_FLOOR_MAX) || 0.012;
const AMBIENT_NOISE_MARGIN = Number(process.env.AGLIT_VAD_NOISE_MARGIN) || 0.004;
const AMBIENT_NOISE_MULTIPLIER = Number(process.env.AGLIT_VAD_NOISE_MULTIPLIER) || 1.6;
// Wake word VAD should allow longer pauses before cutting off.
// Increased from 1200ms to 1800ms to reduce mid-sentence cutoffs (e.g. "roku" -> "ro-")
const WAKE_WORD_SILENCE_MS = Math.max(VAD_SILENCE_DURATION_MS, 1500);
const WAKE_WORD_MIN_SUSTAINED_DROP_MS = 1800;
// After wake word detected with no trailing content, keep listening for this long
const WAKE_WORD_POST_DETECT_TIMEOUT_MS =
  Number(process.env.AGLIT_WAKE_WORD_POST_DETECT_MS) || 10000;
// Keep wake-word duplicate suppression very short so barge-in remains responsive
// while still avoiding same-frame double triggers.
const WAKE_WORD_DETECTION_LATCH_MS = Number(process.env.AGLIT_WAKE_WORD_DETECTION_LATCH_MS) || 1200;
// Dedupes converging transport paths for a single utterance, while still allowing
// users to quickly repeat the same barge-in phrase if needed.
const WAKE_WORD_UTTERANCE_DEDUPE_MS =
  Number(process.env.AGLIT_WAKE_WORD_UTTERANCE_DEDUPE_MS) || 1500;

// E2E encryption constants (must match client)
const BINARY_JSON_MAX_BYTES = 8192;

function buildWavFromPCM(pcm: Buffer, sampleRate: number): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcm.length;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // audio format PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  pcm.copy(buffer, 44);
  return buffer;
}

export interface VoiceWebSocketConfig {
  /** Capture speech without creating or dispatching a chat (new-chat composer). */
  transcriptionOnly?: boolean;
  /** Chat session ID - required unless requesting server-side init */
  sessionId?: string;
  agentId?: string; // Optional - for context only, not used for LLM
  /** Active session to route wake-word invocations to */
  activeSessionId?: string;
  /** Active agent to route wake-word invocations to */
  activeAgentId?: string;
  /**
   * When true, persist captured user utterance clips to session assets.
   * Used by remote chat voice mode so later requests can reference the audio.
   */
  saveUserAudioClips?: boolean;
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
  /** TTS voice from agent settings. */
  ttsVoice?: string;
  /** TTS speed from agent settings */
  ttsSpeed?: number;
  /** True when session was summoned via wake word (suppress prewarm greeting). */
  summonedViaWakeWord?: boolean;
  /** Disable wake word gating for this session (used by offline tools/tests). */
  disableWakeWord?: boolean;
  /** Whether to speak reasoning text aloud via TTS (default: false) */
  speakReasoningEnabled?: boolean;
  /** Whether pending tool approvals can be resolved by voice (default: false) */
  voiceBasedApprovalsEnabled?: boolean;
}

/** Speaker segment from transcription */
export interface SpeakerTranscription {
  speaker: string; // e.g., "SPEAKER_00"
  text: string;
  start: number;
  end: number;
}

// NOTE: SpeechQueueItem is imported from voice-tts-service.ts
// Re-export for external consumers
export { SpeechQueueItem } from './voice-tts-service';

// Number of frames to keep in pre-speech buffer (captures audio just before speech is detected)
const PRE_SPEECH_BUFFER_FRAMES = 10; // ~2.5s at 4096 samples/frame @ 16kHz
// Pre-speech buffer for barge-in to capture the wake word even if speech ramps up slowly.
const BARGE_IN_PRE_SPEECH_FRAMES = 8; // ~2s at 4096 samples/frame @ 16kHz
const WAKE_WORD_ROLLING_SECONDS = Number(process.env.AGLIT_WAKE_WORD_ROLLING_S) || 30;
const WAKE_WORD_ROLLING_MAX_BYTES = Math.floor(
  WAKE_WORD_ROLLING_SECONDS * SAMPLE_RATE * BYTES_PER_SAMPLE
);

// Persisted voice clips (remote chat voice mode).
// Keep this bounded to avoid unbounded disk growth in long-running sessions.
const VOICE_CLIPS_MAX_PER_SESSION = Number(process.env.AGLIT_VOICE_CLIPS_MAX_PER_SESSION) || 200;

// Passive voice capture (wake-word listening before a concrete session exists).
// Default: retain for 1 day, prune opportunistically while writing.
const VOICE_CAPTURE_RETENTION_DAYS = Number(process.env.AGLIT_VOICE_CAPTURE_RETENTION_DAYS) || 1;
const VOICE_CAPTURE_RETENTION_MS = Math.max(0, VOICE_CAPTURE_RETENTION_DAYS) * 24 * 60 * 60 * 1000;
const VOICE_CAPTURE_MAX_FILES = Number(process.env.AGLIT_VOICE_CAPTURE_MAX_FILES) || 2000;
const VOICE_CAPTURE_PRUNE_INTERVAL_MS = 5 * 60 * 1000;

interface AcceptedAudioInput { agentId: string; sessionId: string; path: string; author?: AcceptedChatRequest['sender']; localSdkOperator?: boolean; expiresAt: number }

interface VoiceSession {
  id: string;
  ws: WebSocket;
  connectionKey?: string;
  authenticatedSenderEmail?: string;
  authenticatedLocalSdkOperator?: boolean;
  acceptedAudioInput?: AcceptedAudioInput;
  lastUserAudioAttachment?: { path: string; agentId: string; sessionId: string; capturedAt: number; transcription?: string };
  /** Request-scoped public auth token used to route remote voice turns through the model proxy. */
  requestScopedPublicApiToken?: string | null;
  /** True after a valid config message is processed for this websocket session. */
  isConfigured: boolean;
  config: VoiceWebSocketConfig;
  /** Track which chat session ID has been broadcast to the client */
  sessionCreatedNotifiedFor?: string;
  /** Most recent routed chat session for wake-word/server-loop invocations. */
  activeChatSessionId?: string;
  interactiveLearningEnabled: boolean;
  audioBuffer: Buffer[];
  totalAudioBytes: number;
  isSpeaking: boolean;
  speechStartTime: number | null;
  lastSpeechTime: number;
  silenceCheckInterval: NodeJS.Timeout | null;
  isProcessing: boolean;
  /** Pre-speech ring buffer - keeps last N frames before speech detected */
  preSpeechBuffer: Buffer[];
  /** Frame counter for debugging */
  frameCount?: number;
  /** Last frame count heartbeat logged for debugging long-running native transports. */
  lastFrameHeartbeatCount?: number;
  /** Last wall-clock frame heartbeat logged for debugging long-running native transports. */
  lastFrameHeartbeatAt?: number;
  /** Last energy level for debugging */
  lastEnergy?: number;
  /** Adaptive baseline for steady ambient noise before speech starts */
  ambientNoiseFloor?: number;
  /** Peak energy during current speech burst (for relative drop detection) */
  peakEnergy: number;
  /** When energy first dropped below threshold (for sustained drop detection) */
  energyDropStart: number | null;
  /** Whether the current audio buffer came from an interrupt */
  isFromInterrupt?: boolean;
  /** Whether E2E encryption is enabled for this session */
  e2eEnabled: boolean;
  /** Active provider stream ID for server-side loop */
  activeStreamId?: string;
  /** Active subscriber for provider events */
  streamSubscriber?: (event: Record<string, unknown>) => void;
  /** Buffered LLM output for chunked TTS */
  ttsBuffer?: string;
  /** Latest rolling-audio clip path for interactive learning */
  lastRollingAudioPath?: string;
  /** Rolling clip time range (ms since epoch) */
  lastRollingWindowStart?: number;
  lastRollingWindowEnd?: number;
  /** Pending TTS segments */
  ttsQueue?: string[];
  /** TTS worker active flag */
  ttsActive?: boolean;
  /** Incrementing token to cancel queued TTS */
  ttsGenerationId?: number;
  /** Mic is muted - skip audio processing */
  micMuted?: boolean;
  /** TTS is playing - suppress interrupt detection */
  ttsPlaying?: boolean;
  /** Current text being spoken by TTS (for echo detection) */
  currentTTSText?: string;
  /** Timestamp when TTS was last queued (ms since epoch) */
  lastTtsQueuedAt?: number;
  /** Last user audio buffer (PCM 16-bit mono) for replay */
  lastUserAudio?: Buffer;
  /** Sample rate for last user audio */
  lastUserAudioSampleRate?: number;
  /** Timestamp when last user audio was captured */
  lastUserAudioTimestamp?: number;
  /** Last user transcription text */
  lastUserTranscription?: string;
  /** Timestamp when last transcription was captured */
  lastUserTranscriptionTimestamp?: number;
  /** Tool execution IDs that were pending approval (skip repeating tool reason). */
  pendingApprovalToolIds?: Set<string>;
  /** Utterance buffer - accumulates transcription segments across pauses */
  utteranceBuffer: string[];
  /** When the first segment of the current utterance arrived */
  utteranceStartTime: number | null;
  /** When the last segment was added to the buffer */
  lastSegmentTime: number;
  /** Timer for utterance completion timeout */
  utteranceTimeoutId: NodeJS.Timeout | null;
  /** Whether we've already spoken the final message for this session */
  finalMessageSpoken?: boolean;
  /** Last avatar speak text (used to dedupe respond_to_user TTS) */
  lastAvatarSpeakText?: string;
  lastAvatarSpeakAt?: number;
  // ─── Wake Word Mode ───────────────────────────────────────────────────────
  /** Whether wake word detection is enabled */
  wakeWordEnabled: boolean;
  /** Wake words to detect (includes ASR variations) */
  wakeWords: string[];
  /** Rolling buffer of transcribed text for context before wake word */
  rollingTextBuffer: string;
  /** Audio buffer for current utterance (VAD-based) */
  wakeWordAudioBuffer: Buffer[];
  /** Rolling buffer for smart summons (last N seconds while awaiting wake word) */
  wakeWordRollingBuffer: Buffer[];
  wakeWordRollingBytes: number;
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
  /** Peak energy during current speech burst (for relative drop detection) */
  wakeWordPeakEnergy: number;
  /** When energy first dropped below threshold (for sustained drop detection) */
  wakeWordEnergyDropStart: number | null;
  /** Pre-speech buffer for wake word (captures audio before speech detected) */
  wakeWordPreSpeechBuffer: Buffer[];
  /** Cooldown until - don't listen for wake word until after this timestamp */
  wakeWordCooldownUntil: number;
  /** When true, system is waiting for wake word - ignores regular transcriptions until wake word is heard */
  awaitingWakeWord: boolean;
  /** Conversation grace period - timestamp until which wake word is not required after TTS ends */
  conversationGraceUntil: number;
  /** Flag set when audio comes from wake word path - signals processAccumulatedAudio to check for wake word */
  wakeWordPendingCheck?: boolean;
  /** Post-detect listening: wake word detected with no trailing content, waiting for follow-up speech */
  wakeWordPostDetectListening?: boolean;
  /** The matched wake word stored during post-detect listening */
  wakeWordPostDetectWord?: string;
  /** Timeout ID for post-detect listening deadline */
  wakeWordPostDetectTimeoutId?: NodeJS.Timeout | null;
  /** Short-lived latch to prevent duplicate wake-word triggers from the same burst */
  wakeWordDetectionLatchTimeoutId?: NodeJS.Timeout | null;
  /** Timestamp when current audio utterance started being collected (for stale age tracking) */
  audioCollectionStartTime?: number;
  /** Global session event subscriber */
  globalSessionSubscriber?: GlobalSessionEventSubscriber;
  // ─── Barge-in detection during TTS ───────────────────────────────────────
  /** Audio buffer for barge-in detection during TTS playback */
  bargeInBuffer?: Buffer[];
  /** Pre-speech buffer for barge-in (captures audio before speech detected) */
  bargeInPreSpeechBuffer?: Buffer[];
  /** When barge-in speech started */
  bargeInSpeechStart?: number | null;
  /** Last time barge-in speech energy was detected */
  bargeInLastSpeechTime?: number | null;
  /** Flag to prevent duplicate barge-in checks */
  bargeInChecking?: boolean;
  /** Flag indicating another barge-in flush request arrived while a check was in-flight */
  bargeInRecheckRequested?: boolean;
  /** Flag to prevent repeating the approval prompt */
  approvalPromptSpoken?: boolean;
  /** Last approval ID that triggered a spoken prompt */
  approvalPromptLastId?: string;
  /** Normalized approval prompt text used to dedupe repeated speech */
  approvalPromptLastMessage?: string;
  /** Timestamp of the last approval prompt */
  approvalPromptLastAt?: number;
  /** Most recent pending approval ID for reminder prompts */
  lastPendingApprovalId?: string;
  /** Flag indicating this is a prewarmed session (intro already spoken) */
  isPrewarmedSession?: boolean;
  /** Pending prewarm greeting waiting to be spoken (cleared if command arrives first) */
  pendingPrewarmGreeting?: string;
  /** Tracks whether the prewarm greeting has already been spoken */
  prewarmGreetingSpoken?: boolean;
  /** Tracks whether wake word summon visual context has been attached already */
  summonVisualContextUsed?: boolean;
  // NOTE: Speech queue management has been moved to voice-tts-service.ts
  // The voiceTTSService singleton manages queue state per chat session ID
}

class VoiceWebSocketService {
  private readonly acceptedAudioInputs = new Map<string, AcceptedAudioInput>();
  /** Backend-only provenance for the already authorized p1_chat audio input. */
  registerAudioInput(input: Omit<AcceptedAudioInput, 'expiresAt'>): string {
    for (const [key, value] of this.acceptedAudioInputs) if (value.expiresAt <= Date.now()) this.acceptedAudioInputs.delete(key);
    const id = randomUUID();
    this.acceptedAudioInputs.set(id, { ...input, expiresAt: Date.now() + 180000 });
    return id;
  }
  releaseAudioInput(id: string): void { this.acceptedAudioInputs.delete(id); }

  private sessions = new Map<string, VoiceSession>();
  private chatSessionIndex = new Map<string, string>();
  private connectionKeyIndex = new Map<string, string>();
  private voiceChannels = new WeakMap<WebSocket, ReturnType<typeof createEndpointVoiceChannel>>();
  private activeTtsStreams = new Set<string>();
  private wss: WebSocketServer | null = null;
  private warmupsStarted = false;
  private invocationInFlight = new Set<string>();
  private invocationStarting = new Set<string>();
  private _debugSampleCount = 0;
  private _lastCapturePruneAt = 0;
  private _voiceInterruptHandler: VoiceInterruptHandler | null = null;
  /** Track primed voices to avoid re-priming the same voice */
  private primedVoices = new Set<string>();
  /** Per-session dedup for processWakeWordUtterance to prevent duplicate messages
   *  from multiple callers (VAD, text_message, IPC forward) converging on same text. */
  private recentWakeWordProcessed = new Map<string, { text: string; timestamp: number }>();
  /** Per-session dedupe for wake_word_detected UI events. */
  private recentWakeWordSignals = new Map<string, { signature: string; timestamp: number }>();
  /** Dedupe noisy duplicate voice-learning frames (same clip logged twice). */
  private recentLearningFrameSignatures = new Map<string, number>();
  private speakerIdentityCache = new Map<
    string,
    {
      nextIndex: number;
      speakers: Map<string, { embedding: number[]; lastSeen: number }>;
    }
  >();

  private normalizeRequestScopedAccessToken(value: unknown): string | null {
    const raw = Array.isArray(value) ? value[0] : value;
    if (typeof raw !== 'string') {
      return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    return trimmed.replace(/^Bearer\s+/i, '');
  }

  private resolveRequestScopedPublicApiToken(req: IncomingMessage): string | null {
    let queryToken: string | null = null;
    if (typeof req.url === 'string' && req.url.trim().length > 0) {
      try {
        const url = new URL(req.url, 'http://localhost');
        queryToken = this.normalizeRequestScopedAccessToken(url.searchParams.get('token'));
      } catch {
        queryToken = null;
      }
    }

    return (
      this.normalizeRequestScopedAccessToken(req.headers['x-aglit-model-proxy-token']) ||
      this.normalizeRequestScopedAccessToken(req.headers['x-aglit-user-token']) ||
      this.normalizeRequestScopedAccessToken(req.headers.authorization) ||
      this.normalizeRequestScopedAccessToken(req.headers['x-aglit-authorization']) ||
      queryToken
    );
  }

  /**
   * Lazily resolve the voice interrupt handler.
   * Validates stop/cancel intents when users barge-in during TTS.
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
      // Services not yet available - this is expected during early initialization
      voiceLog('⚠️ [VoiceWS] Voice interrupt handler not available yet:', error);
      return null;
    }
  }

  private resolveApprovalPromptText(params: {
    args?: Record<string, unknown>;
    metadata?: Record<string, unknown> | null;
    approvalRequest?: string | null;
    toolReason?: string | null;
  }): string | null {
    const { args, metadata, approvalRequest, toolReason } = params;
    const requestFromParam = this.sanitizeToolReasonForVoice(approvalRequest ?? undefined);
    const requestFromArgs = this.sanitizeToolReasonForVoice(
      typeof args?.x_aglit_ai_approval_request === 'string'
        ? (args.x_aglit_ai_approval_request as string)
        : undefined
    );
    const requestFromMetadata = this.sanitizeToolReasonForVoice(
      typeof metadata?.approvalRequest === 'string'
        ? (metadata.approvalRequest as string)
        : typeof metadata?.x_aglit_ai_approval_request === 'string'
          ? (metadata.x_aglit_ai_approval_request as string)
          : undefined
    );
    const reasonFromArgs =
      this.sanitizeToolReasonForVoice(
        typeof args?.x_aglit_ai_tool_reason === 'string'
          ? (args.x_aglit_ai_tool_reason as string)
          : undefined
      ) ??
      this.sanitizeToolReasonForVoice(
        typeof metadata?.x_aglit_ai_tool_reason === 'string'
          ? (metadata.x_aglit_ai_tool_reason as string)
          : typeof metadata?.toolReason === 'string'
            ? (metadata.toolReason as string)
            : undefined
      ) ??
      this.sanitizeToolReasonForVoice(toolReason ?? undefined);
    return requestFromParam ?? requestFromArgs ?? requestFromMetadata ?? reasonFromArgs ?? null;
  }

  private resolvePausedApprovalPrompt(event: Record<string, unknown>): {
    approvalId: string | null;
    approvalMessage: string | null;
  } {
    const rawData =
      event?.data && typeof event.data === 'object'
        ? (event.data as Record<string, unknown>)
        : event;
    const toolPayload =
      rawData?.tool && typeof rawData.tool === 'object'
        ? (rawData.tool as Record<string, unknown>)
        : null;
    const argsFromTool =
      toolPayload?.arguments && typeof toolPayload.arguments === 'object'
        ? (toolPayload.arguments as Record<string, unknown>)
        : null;
    const argsFromRoot =
      rawData?.arguments && typeof rawData.arguments === 'object'
        ? (rawData.arguments as Record<string, unknown>)
        : null;
    const metadata =
      rawData?.metadata && typeof rawData.metadata === 'object'
        ? (rawData.metadata as Record<string, unknown>)
        : null;
    const toolReasonCandidate =
      (typeof rawData?.message === 'string' ? rawData.message : null) ??
      (typeof rawData?.toolReason === 'string' ? rawData.toolReason : null) ??
      (typeof rawData?.reason === 'string' ? rawData.reason : null);
    const approvalRequestCandidate =
      (typeof rawData?.approvalRequest === 'string' ? rawData.approvalRequest : null) ??
      (typeof rawData?.x_aglit_ai_approval_request === 'string'
        ? rawData.x_aglit_ai_approval_request
        : null);
    const approvalMessage = this.resolveApprovalPromptText({
      args: argsFromRoot ?? argsFromTool ?? undefined,
      metadata,
      approvalRequest: approvalRequestCandidate,
      toolReason: toolReasonCandidate,
    });
    const idCandidate =
      (typeof rawData?.id === 'string' ? rawData.id : null) ??
      (typeof rawData?.toolExecutionId === 'string' ? rawData.toolExecutionId : null) ??
      (typeof rawData?.pausedActionId === 'string' ? rawData.pausedActionId : null);
    const approvalId =
      typeof idCandidate === 'string' && idCandidate.trim().length > 0 ? idCandidate : null;
    return { approvalId, approvalMessage };
  }

  private clearPendingApproval(session: VoiceSession, approvalId?: string | null): void {
    const normalizedId = typeof approvalId === 'string' ? approvalId.trim() : '';
    if (!normalizedId) {
      return;
    }
    session.pendingApprovalToolIds?.delete(normalizedId);
  }

  private emitPendingApprovalPrompt(
    session: VoiceSession,
    params: {
      approvalId?: string | null;
      approvalMessage: string;
      sourceLabel: string;
      markLlmStarted?: () => void;
    }
  ): void {
    const { approvalId, approvalMessage, sourceLabel, markLlmStarted } = params;
    const normalizedApprovalId = typeof approvalId === 'string' ? approvalId.trim() : '';

    session.ttsBuffer = '';
    session.ttsQueue = [];
    this.clearSpeechQueue(session);

    if (normalizedApprovalId) {
      session.pendingApprovalToolIds?.add(normalizedApprovalId);
      session.lastPendingApprovalId = normalizedApprovalId;
    }

    markLlmStarted?.();
    this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
    this.sendJson(session.ws, {
      type: 'llm_chunk',
      text: approvalMessage,
      spoken: false,
      timestamp: Date.now(),
    });
    this.sendJson(session.ws, {
      type: 'llm_end',
      text: approvalMessage,
      timestamp: Date.now(),
    });

    if (
      this.shouldSpeakApprovalPrompt(session, {
        approvalId: normalizedApprovalId || null,
        approvalMessage,
      })
    ) {
      void this.speakFiller(
        session,
        `\${action:typing} ${approvalMessage}`,
        session.config.language || 'en',
        'approval'
      );
      return;
    }
    voiceLog(`🗣️ [VoiceWS] ${sourceLabel}: approval prompt skipped (recently spoken)`);
  }

  private shouldSpeakApprovalPrompt(
    session: VoiceSession,
    params: {
      approvalId?: string | null;
      approvalMessage?: string | null;
    }
  ): boolean {
    const { approvalId, approvalMessage } = params;
    const now = Date.now();
    const trimmedId = typeof approvalId === 'string' ? approvalId.trim() : '';
    const normalizedMessage =
      typeof approvalMessage === 'string' ? normalizeSpokenText(approvalMessage) : '';
    const lastAt = session.approvalPromptLastAt ?? 0;
    const lastId = session.approvalPromptLastId ?? '';
    const lastMessage = session.approvalPromptLastMessage ?? '';
    const isSameId = Boolean(trimmedId && trimmedId === lastId);
    const isSameMessage = Boolean(normalizedMessage && normalizedMessage === lastMessage);
    const withinCooldown = now - lastAt < APPROVAL_PROMPT_COOLDOWN_MS;

    if (withinCooldown && (isSameId || isSameMessage)) {
      return false;
    }

    session.approvalPromptLastAt = now;
    if (trimmedId) {
      session.approvalPromptLastId = trimmedId;
    }
    if (normalizedMessage) {
      session.approvalPromptLastMessage = normalizedMessage;
    }
    session.approvalPromptSpoken = true;
    return true;
  }

  private resetApprovalPromptState(session: VoiceSession): void {
    session.approvalPromptSpoken = false;
    session.approvalPromptLastId = undefined;
    session.approvalPromptLastMessage = undefined;
    session.approvalPromptLastAt = undefined;
    session.lastPendingApprovalId = undefined;
  }

  private getApprovalResultSummary(
    result: unknown,
    handled?: boolean
  ): { success: boolean; errorMessage?: string } {
    if (handled === false) {
      return { success: false };
    }
    if (!result || typeof result !== 'object') {
      return { success: true };
    }
    const typed = result as { isError?: boolean; content?: unknown };
    if (!typed.isError) {
      return { success: true };
    }
    const content = typed.content;
    if (Array.isArray(content)) {
      const first = content[0] as { type?: string; text?: string } | undefined;
      if (first?.type === 'text' && typeof first.text === 'string' && first.text.trim().length) {
        return { success: false, errorMessage: first.text.trim() };
      }
    }
    return { success: false };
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

    if (!this.warmupsStarted && process.env.AGLIT_ENABLE_VOICE_STARTUP === '1') {
      this.warmupsStarted = true;

      // Prewarm cloud speech path in the background when credentials are available.
      void prewarmCartesiaSpeech().catch(err => {
        voiceLog(`⚠️ [VoiceWS] Cartesia warmup failed: ${err}`);
      });

      // Prewarm TTS cache for filler phrases after Kokoro is ready (reduces first-speak latency)
      // Use root agent's configured voice for prewarming
      setTimeout(async () => {
        try {
          const agentService = container.resolve(AgentManagementService);
          const rootAgent = await agentService.getAgent('root-agent');
          const voiceConfig = rootAgent?.providerSettings?.ttsVoice
            ? {
                voice: rootAgent.providerSettings.ttsVoice,
                speed: rootAgent.providerSettings.ttsSpeed || 1.3,
                lang: 'en-us',
              }
            : undefined;
          await prewarmTTSCache(undefined, voiceConfig);
        } catch (err: any) {
          console.warn('⚠️ [VoiceWS] Failed to prewarm TTS cache:', err.message);
        }
      }, 5000);
    }

    voiceConsoleLog('🎤 [VoiceWS] WebSocket service initialized');
  }

  private getSpeakerCache(sessionId: string): {
    nextIndex: number;
    speakers: Map<string, { embedding: number[]; lastSeen: number }>;
  } {
    const existing = this.speakerIdentityCache.get(sessionId);
    if (existing) {
      return existing;
    }
    const created = { nextIndex: 0, speakers: new Map() };
    this.speakerIdentityCache.set(sessionId, created);
    return created;
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) {
      return -1;
    }
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i += 1) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    if (normA === 0 || normB === 0) {
      return -1;
    }
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  private mapSpeakersToPersistentIds(
    sessionId: string,
    speakerEmbeddings: Record<string, number[]> | undefined
  ): Record<string, string> {
    if (!speakerEmbeddings || Object.keys(speakerEmbeddings).length === 0) {
      return {};
    }

    const cache = this.getSpeakerCache(sessionId);
    const threshold = Number(process.env.AGLIT_DIARIZE_SPEAKER_MATCH_THRESHOLD) || 0.75;
    const maxSpeakers = Number(process.env.AGLIT_DIARIZE_SPEAKER_CACHE_MAX) || 8;
    const speakerPool = Array.from(
      { length: maxSpeakers },
      (_v, idx) => `SPEAKER_${String(idx).padStart(2, '0')}`
    );
    const now = Date.now();
    const mapping: Record<string, string> = {};
    let reusedIds = 0;
    let allocatedIds = 0;

    // Drop any cached speakers outside the pool to keep labels bounded.
    for (const cachedId of cache.speakers.keys()) {
      if (!speakerPool.includes(cachedId)) {
        cache.speakers.delete(cachedId);
      }
    }

    for (const [localSpeaker, embedding] of Object.entries(speakerEmbeddings)) {
      let bestId: string | null = null;
      let bestScore = -1;

      for (const [cachedId, cached] of cache.speakers.entries()) {
        const score = this.cosineSimilarity(embedding, cached.embedding);
        if (score > bestScore) {
          bestScore = score;
          bestId = cachedId;
        }
      }

      if (bestId && bestScore >= threshold) {
        mapping[localSpeaker] = bestId;
        reusedIds += 1;
        const cached = cache.speakers.get(bestId);
        if (cached) {
          const averaged = cached.embedding.map((value, idx) => (value + embedding[idx]) / 2);
          cache.speakers.set(bestId, { embedding: averaged, lastSeen: now });
        }
      } else {
        // Prefer unused IDs, otherwise reuse the least-recently-seen speaker.
        const usedIds = new Set(cache.speakers.keys());
        const availableIds = speakerPool.filter(id => !usedIds.has(id));
        let nextId: string;
        if (availableIds.length > 0) {
          nextId = availableIds[cache.nextIndex % availableIds.length];
        } else {
          const oldest = Array.from(cache.speakers.entries()).sort(
            (a, b) => a[1].lastSeen - b[1].lastSeen
          )[0];
          nextId = oldest?.[0] ?? speakerPool[0];
        }
        cache.nextIndex += 1;
        mapping[localSpeaker] = nextId;
        allocatedIds += 1;
        cache.speakers.set(nextId, { embedding: [...embedding], lastSeen: now });
      }
    }

    if (cache.speakers.size > maxSpeakers) {
      const entries = Array.from(cache.speakers.entries()).sort(
        (a, b) => a[1].lastSeen - b[1].lastSeen
      );
      const overflow = entries.length - maxSpeakers;
      for (let i = 0; i < overflow; i += 1) {
        cache.speakers.delete(entries[i][0]);
      }
    }

    voiceLog(
      `🎤 [VoiceWS] Speaker map: incoming=${Object.keys(speakerEmbeddings).length}, reused=${reusedIds}, new=${allocatedIds}, cache=${cache.speakers.size}`
    );
    return mapping;
  }

  private getUtteranceTimeoutMs(session: VoiceSession): number {
    if (!session.config.diarize) {
      return UTTERANCE_TIMEOUT_MS;
    }
    return (
      Number(process.env.AGLIT_DIARIZE_UTTERANCE_TIMEOUT_MS) || Math.min(1200, UTTERANCE_TIMEOUT_MS)
    );
  }

  private getUtteranceMaxDurationMs(session: VoiceSession): number {
    if (!session.config.diarize) {
      return UTTERANCE_MAX_DURATION_MS;
    }
    return (
      Number(process.env.AGLIT_DIARIZE_UTTERANCE_MAX_MS) ||
      Math.min(8000, UTTERANCE_MAX_DURATION_MS)
    );
  }

  /**
   * Handle new WebSocket connection
   */
  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const sessionId = randomUUID();
    console.log(`🎤 [VoiceWS] New connection: ${sessionId}`);
    voiceConsoleLog(`🎤 [VoiceWS] New connection: ${sessionId}`);

    // Check for E2E encryption flag in query params (passed by client)
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const remoteSessionKey = url.searchParams.get('session');
    const clientInstanceKey = url.searchParams.get('clientInstanceId');
    const connectionKey = remoteSessionKey || clientInstanceKey || undefined;
    const e2eEnabled = url.searchParams.get('e2e') === '1';

    // Detect if this is a remote session (requires E2E encryption)
    const isRemoteSession =
      url.pathname.startsWith('/remote-access/') || url.searchParams.has('session');

    // Only the endpoint upgrade verifier may install these process-local credentials.
    const encryptionKey = (req as any).__e2eEncryptionKey as Buffer | undefined;
    try {
      requireRemoteVoiceEncryption(isRemoteSession, e2eEnabled, encryptionKey);
      if (e2eEnabled) {
        if (!encryptionKey) throw new Error('Voice channel key unavailable');
        this.voiceChannels.set(ws, createEndpointVoiceChannel(encryptionKey,
          (req as any).__e2eRequestNonce, (req as any).__e2ePeerSigningFingerprint));
      }
    } catch {
      ws.close(4401, 'Authenticated encrypted voice channel required');
      return;
    }

    const existingConnection = connectionKey
      ? this.connectionKeyIndex.get(connectionKey)
      : undefined;
    if (connectionKey && existingConnection && existingConnection !== sessionId) {
      const existingSession = this.sessions.get(existingConnection);
      if (existingSession?.ws.readyState === WebSocket.OPEN) {
        voiceConsoleLog(
          `🎤 [VoiceWS] Replacing active connection for "${connectionKey}" (${existingConnection} -> ${sessionId})`
        );
        this.closeVoiceSocket(existingSession.ws, 4000, 'Replaced by new voice connection');
      } else if (existingSession) {
        this.sessions.delete(existingConnection);
      }
    }
    if (connectionKey) {
      this.connectionKeyIndex.set(connectionKey, sessionId);
    }

    const inputId = url.searchParams.get('acceptedAudioInput');
    const localConnection = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    const acceptedAudioInput = localConnection && inputId ? this.acceptedAudioInputs.get(inputId) : undefined;
    if (inputId) this.acceptedAudioInputs.delete(inputId);
    const authenticatedAuthor = createAuthenticatedUserAuthor((req as any).remoteUser?.email ?? (req as any).userEmail);
    const session: VoiceSession = {
      id: sessionId,
      authenticatedSenderEmail: authenticatedAuthor?.id,
      authenticatedLocalSdkOperator: isAuthenticatedLocalSdkRequest(req),
      ...(acceptedAudioInput && acceptedAudioInput.expiresAt > Date.now() ? { acceptedAudioInput } : {}),
      ws,
      connectionKey,
      requestScopedPublicApiToken: this.resolveRequestScopedPublicApiToken(req),
      isConfigured: false,
      config: {
        sessionId: '',
        agentId: '',
        language: undefined, // Allow Whisper to auto-detect language
        sampleRate: SAMPLE_RATE,
        diarize: false, // Disabled by default for faster response
      },
      interactiveLearningEnabled: false,
      audioBuffer: [],
      totalAudioBytes: 0,
      isSpeaking: false,
      speechStartTime: null,
      lastSpeechTime: 0,
      silenceCheckInterval: null,
      isProcessing: false,
      preSpeechBuffer: [],
      peakEnergy: 0,
      energyDropStart: null,
      e2eEnabled,
      ttsBuffer: '',
      ttsQueue: [],
      ttsActive: false,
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
      wakeWordRollingBuffer: [],
      wakeWordRollingBytes: 0,
      wakeWordTranscribeInterval: null,
      wakeWordDetected: false,
      wakeWordContext: null,
      // VAD state for wake word
      wakeWordIsSpeaking: false,
      wakeWordSpeechStartTime: null,
      wakeWordPeakEnergy: 0,
      wakeWordEnergyDropStart: null,
      wakeWordPreSpeechBuffer: [],
      wakeWordCooldownUntil: 0,
      awaitingWakeWord: false, // Will be set to true when wake words are configured
      conversationGraceUntil: 0, // Timestamp until which wake word is not required after TTS
      wakeWordDetectionLatchTimeoutId: null,
      bargeInPreSpeechBuffer: [],
      bargeInLastSpeechTime: null,
      bargeInChecking: false,
      bargeInRecheckRequested: false,
      pendingApprovalToolIds: new Set<string>(),
      // NOTE: Speech queue is managed by voiceTTSService (initialized in handleConfigMessage)
    };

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
      void this.handleMessage(session, processedData);
    });

    ws.on('close', (code: number, reasonBuffer: Buffer) => {
      try { this.voiceChannels.get(ws)?.assertReceiveComplete(); }
      catch { code = 4402; reasonBuffer = Buffer.from('Voice channel ended without authenticated completion'); }
      this.handleDisconnect(session, {
        source: 'close',
        code,
        reason: reasonBuffer && reasonBuffer.length > 0 ? reasonBuffer.toString('utf8') : undefined,
      });
    });

    ws.on('error', error => {
      console.error(`❌ [VoiceWS] WebSocket error for ${sessionId}:`, error);
      // Let the close event perform teardown when possible so we retain close code/reason.
      // If the socket is already closed/closing and no close event follows, clean up here.
      if (ws.readyState !== WebSocket.OPEN) {
        this.handleDisconnect(session, {
          source: 'error',
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    });

    // Send welcome message
    this.sendJson(ws, { type: 'connected', voiceSessionId: sessionId });
  }

  /**
   * Handle incoming message (binary audio or JSON config)
   */
  private async handleMessage(session: VoiceSession, data: Buffer | string): Promise<void> {
    try {
      const channel = this.voiceChannels.get(session.ws);
      if (session.e2eEnabled) {
        if (!channel) throw new Error('Voice channel unavailable');
        // Consume and verify all audio, including muted/unconfigured frames, before dispatch.
        const opened = await channel.open(data);
        if (opened.done) { this.closeVoiceSocket(session.ws, 1000, 'Voice channel complete'); return; }
        if (opened.audio) {
          if (session.isConfigured) this.handleAudioData(session, Buffer.from(opened.audio));
        } else {
          void this.handleJsonMessage(session, opened.payload as any);
        }
        return;
      }
      if (typeof data === 'string') { void this.handleJsonMessage(session, JSON.parse(data)); return; }
      const message = this.tryParseBinaryJsonMessage(data);
      if (message) { void this.handleJsonMessage(session, message); return; }
      if (session.isConfigured) this.handleAudioData(session, data);
    } catch {
      session.ws.close(4402, 'Voice message authentication failed');
    }
  }

  private tryParseBinaryJsonMessage(data: Buffer): Record<string, unknown> | null {
    if (data.length === 0 || data.length > BINARY_JSON_MAX_BYTES) {
      return null;
    }
    if (data[0] !== 0x7b) {
      return null;
    }
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(data.toString('utf8'));
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }
    const type = (parsed as { type?: unknown }).type;
    if (typeof type !== 'string') {
      return null;
    }
    switch (type) {
      case 'config':
      case 'stop':
      case 'ping':
      case 'mic_stop':
      case 'mic_start':
      case 'tts_start':
      case 'tts_stop':
      case 'text_message':
        return parsed;
      default:
        return null;
    }
  }

  /**
   * Handle JSON control message
   */
  private async handleJsonMessage(session: VoiceSession, msg: any): Promise<void> {
    if (
      session.config.transcriptionOnly === true &&
      (!['config', 'mic_start', 'mic_stop', 'stop', 'ping'].includes(msg.type) ||
        (msg.type === 'config' && msg.transcriptionOnly !== true))
    ) {
      this.sendJson(session.ws, {
        type: 'error',
        message: 'Transcription-only capture cannot dispatch a chat',
      });
      return;
    }
    switch (msg.type) {
      case 'config': {
        if (msg.transcriptionOnly === true) {
          // This connection has no chat identity. Silence/cancel must never initialize
          // a chat, prewarm a provider, subscribe to another chat, or resolve approvals.
          if (
            typeof msg.agentId !== 'string' ||
            !msg.agentId.trim() ||
            msg.sessionId ||
            msg.activeSessionId ||
            msg.serverLoop === true
          ) {
            this.sendJson(session.ws, {
              type: 'error',
              message: 'Transcription-only capture requires an agent and no chat session',
            });
            return;
          }
          if (session.isConfigured && session.config.transcriptionOnly !== true) {
            this.sendJson(session.ws, {
              type: 'error',
              message: 'Start a separate connection for transcription-only capture',
            });
            return;
          }
          session.config = {
            transcriptionOnly: true,
            agentId: msg.agentId,
            sampleRate: msg.sampleRate || SAMPLE_RATE,
            language: msg.language,
            serverLoop: false,
            saveUserAudioClips: false,
            diarize: false,
          };
          session.interactiveLearningEnabled = false;
          session.wakeWordEnabled = false;
          session.awaitingWakeWord = false;
          session.wakeWords = [];
          this.stopWakeWordListening(session);
          session.isConfigured = true;
          this.sendJson(session.ws, { type: 'config_ack', config: session.config });
          return;
        }
        session.lastUserAudioAttachment = undefined;
        let newSessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
        const isHiddenSessionId = newSessionId.toLowerCase() === 'hidden';
        let createdSessionWasPrewarmed = false;
        if (!newSessionId || isHiddenSessionId) {
          if (!msg.agentId) {
            console.warn(`⚠️ [VoiceWS] Rejecting config: agentId is required without sessionId`);
            this.sendJson(session.ws, {
              type: 'error',
              message: 'agentId is required to initialize a voice session',
            });
            return;
          }
          try {
            const agentManagementService = container.resolve(AgentManagementService);
            const systemSettingsService = container.resolve(SystemSettingsService);
            const storageManager = container.resolve<FileStorageManager>('StorageManager');
            const pendingUserMessageService = container.resolve(PendingUserMessageService);
            const agentLearningService = container.resolve(AgentLearningService);
            const initResult = await initializeAgentSession(
              { agentId: msg.agentId, userInitiated: true },
              {
                agentManagementService,
                systemSettingsService,
                storageManager,

                pendingUserMessageService,
                agentLearningService,
              }
            );
            const createdSessionId =
              typeof initResult.body?.sessionId === 'string' ? initResult.body.sessionId : null;
            if (initResult.status !== 200 || !createdSessionId) {
              console.warn(`⚠️ [VoiceWS] Failed to initialize session for voice`, initResult.body);
              this.sendJson(session.ws, {
                type: 'error',
                message: initResult.body?.error || 'Failed to initialize voice session',
              });
              return;
            }
            newSessionId = createdSessionId;
            createdSessionWasPrewarmed = initResult.body?.prewarmed === true;
          } catch (error) {
            console.warn(`⚠️ [VoiceWS] Failed to initialize session for voice:`, error);
            this.sendJson(session.ws, {
              type: 'error',
              message: 'Failed to initialize voice session',
            });
            return;
          }
        }

        // DEDUPLICATION: If a different voice session exists for this chat session,
        // close the OLD session and let the new one take over. This handles page
        // refreshes, reconnections, and multi-window scenarios gracefully.
        const existingVoiceSessionId = this.chatSessionIndex.get(newSessionId);
        if (existingVoiceSessionId && existingVoiceSessionId !== session.id) {
          const existingSession = this.sessions.get(existingVoiceSessionId);
          if (existingSession) {
            voiceConsoleLog(
              `🎤 [VoiceWS] Session ${newSessionId} already active on ${existingVoiceSessionId} - closing old session, new one takes over`
            );
            if (existingSession.globalSessionSubscriber) {
              unsubscribeFromGlobalSessionEvents(existingSession.globalSessionSubscriber);
              existingSession.globalSessionSubscriber = undefined;
            }
            if (existingSession.ws.readyState === 1 /* OPEN */) {
              this.sendJson(existingSession.ws, {
                type: 'session_replaced',
                message: 'Voice session moved to another window.',
              });
              this.closeVoiceSocket(existingSession.ws, 4001, 'Session replaced by new connection');
            }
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
          session.summonVisualContextUsed = false;
          session.config.summonedViaWakeWord = false;
        }

        // Reserve the session ID immediately to avoid race conditions with parallel config messages.
        this.chatSessionIndex.set(newSessionId, session.id);

        // PRIORITY DEDUPLICATION: When a serverLoop=true session connects,
        // close the wake-word-listener session to prevent audio capture conflicts.
        // A real voice session takes priority over the passive listener.
        if (msg.serverLoop === true) {
          const listenerSessionId = this.chatSessionIndex.get('wake-word-summon-listener');
          if (listenerSessionId && listenerSessionId !== session.id) {
            const listenerSession = this.sessions.get(listenerSessionId);
            if (listenerSession) {
              voiceConsoleLog(
                `🎤 [VoiceWS] Closing wake-word-listener session ${listenerSessionId} - voice session taking priority`
              );
              if (listenerSession.globalSessionSubscriber) {
                unsubscribeFromGlobalSessionEvents(listenerSession.globalSessionSubscriber);
                listenerSession.globalSessionSubscriber = undefined;
              }
              this.closeVoiceSocket(listenerSession.ws, 4001, 'Voice session taking priority');
              this.sessions.delete(listenerSessionId);
            }
            this.chatSessionIndex.delete('wake-word-summon-listener');
          }
        }

        // Get agent's TTS settings if not provided in config
        // Skip for wake-word-summon-listener since it's not a real agent
        let ttsVoice = msg.ttsVoice;
        let ttsSpeed = msg.ttsSpeed;
        if (
          (!ttsVoice || !ttsSpeed) &&
          msg.agentId &&
          msg.agentId !== 'wake-word-summon-listener'
        ) {
          try {
            const agentService = container.resolve(AgentManagementService);
            const agent = await agentService.getAgent(msg.agentId);
            if (agent?.providerSettings) {
              ttsVoice = ttsVoice || agent.providerSettings.ttsVoice;
              ttsSpeed = ttsSpeed ?? agent.providerSettings.ttsSpeed;
              voiceLog(`🎤 [VoiceWS] Agent TTS config: voice=${ttsVoice}, speed=${ttsSpeed}`);
            }
          } catch (err) {
            console.warn(`⚠️ [VoiceWS] Failed to get agent TTS settings:`, err);
          }
        }

        const previousSessionId = session.config.sessionId;
        const previousAgentId = session.config.agentId;
        const previousServerLoop = session.config.serverLoop === true;
        const previousSummon =
          session.config.sessionId === newSessionId && session.config.summonedViaWakeWord === true;
        const summonedViaWakeWord = msg.summonedViaWakeWord === true || previousSummon;

        const baseWakeWords = msg.wakeWords?.length ? msg.wakeWords : [];
        const expandedWakeWords = voiceWakeWordService.expandWakeWordsForLocale(
          baseWakeWords,
          msg.language
        );

        session.config = {
          sessionId: newSessionId,
          agentId: msg.agentId || session.config.agentId,
          // Use explicit check so null can clear the value (|| would preserve old value)
          activeSessionId:
            msg.activeSessionId !== undefined
              ? msg.activeSessionId
              : session.config.activeSessionId,
          activeAgentId:
            msg.activeAgentId !== undefined ? msg.activeAgentId : session.config.activeAgentId,
          saveUserAudioClips: msg.saveUserAudioClips === true,
          agentName: msg.agentName || session.config.agentName,
          language: msg.language, // Allow Whisper to auto-detect if not specified
          sampleRate: msg.sampleRate || SAMPLE_RATE,
          diarize: msg.diarize === true, // Default to false for faster response
          enableIntentClassification: msg.enableIntentClassification === true,
          serverLoop: msg.serverLoop === true,
          // Use only explicitly configured wake words from config
          wakeWords: expandedWakeWords,
          ttsVoice,
          ttsSpeed,
          summonedViaWakeWord,
          speakReasoningEnabled: false,
          voiceBasedApprovalsEnabled: msg.voiceBasedApprovalsEnabled === true,
        };
        session.activeChatSessionId =
          (typeof session.config.activeSessionId === 'string' &&
          session.config.activeSessionId.trim().length > 0
            ? session.config.activeSessionId.trim()
            : null) ??
          (typeof session.config.sessionId === 'string' &&
          session.config.sessionId.trim().length > 0
            ? session.config.sessionId.trim()
            : undefined);

        if (newSessionId && session.sessionCreatedNotifiedFor !== newSessionId) {
          this.sendJson(session.ws, {
            type: 'session_created',
            sessionId: newSessionId,
            agentId: msg.agentId || session.config.agentId,
            timestamp: Date.now(),
            ...(createdSessionWasPrewarmed ? { prewarmed: true } : {}),
          });
          session.sessionCreatedNotifiedFor = newSessionId;
        }

        voiceLog('🎤 [VoiceWS] Config updated:', {
          sessionId: session.config.sessionId,
          activeSessionId: session.config.activeSessionId,
          activeAgentId: session.config.activeAgentId,
          serverLoop: session.config.serverLoop,
          msgActiveSessionId: msg.activeSessionId,
          ttsVoice: session.config.ttsVoice,
          wakeWordsCount: session.config.wakeWords?.length || 0,
          wakeWordsSample: session.config.wakeWords?.slice(0, 5)?.join(', ') || '(none)',
          summonedViaWakeWord: session.config.summonedViaWakeWord,
        });

        // Emit session_created for wake word summons with existing session ID
        // (the initializeAgentSession path already emits this for new sessions)
        if (summonedViaWakeWord && newSessionId && msg.sessionId) {
          this.sendJson(session.ws, {
            type: 'session_created',
            sessionId: newSessionId,
            agentId: msg.agentId,
            timestamp: Date.now(),
            prewarmed: true,
          });
        }

        // Prime Cartesia in the background to reduce first-utterance latency.
        if (ttsVoice && session.config.serverLoop && !this.primedVoices.has(ttsVoice)) {
          this.primedVoices.add(ttsVoice);
          voiceLog(`🔊 [VoiceWS] Priming voice: ${ttsVoice}`);
          void prewarmCartesiaSpeech().catch(err => {
            voiceLog(`⚠️ [VoiceWS] Voice priming failed: ${err}`);
            this.primedVoices.delete(ttsVoice!);
          });
        }

        if (typeof msg.interactiveLearningEnabled === 'boolean') {
          session.interactiveLearningEnabled = msg.interactiveLearningEnabled === true;
        } else {
          try {
            const SystemSettingsService = container.resolve('SystemSettingsService') as any;
            const settings = await SystemSettingsService.getSettings();
            session.interactiveLearningEnabled = settings?.interactiveLearningEnabled === true;
          } catch (err) {
            console.warn('⚠️ [VoiceWS] Failed to load interactive learning setting:', err);
          }
        }

        const newWakeWords = session.config.wakeWords?.length
          ? voiceWakeWordService.expandWakeWordsForLocale(
              session.config.wakeWords,
              session.config.language
            )
          : [];

        // ─── Wake Word Mode (always on for voice unless disabled) ──────────────
        const isSummonListener = session.config.agentId === 'wake-word-summon-listener';
        const noWakeWordsForServerLoop =
          session.config.serverLoop === true && !isSummonListener && newWakeWords.length === 0;
        const disableWakeWord = msg.disableWakeWord === true || noWakeWordsForServerLoop;
        if (disableWakeWord) {
          voiceConsoleLog(
            `🎤 [VoiceWS] Config: disableWakeWord=true, sessionId=${session.config.sessionId}, wsSession=${session.id}, agentName="${session.config.agentName ?? ''}", wakeWords=none, reason=${msg.disableWakeWord === true ? 'client' : 'no-wake-words'}`
          );
          session.wakeWordEnabled = false;
          session.awaitingWakeWord = false;
          session.wakeWords = [];
          this.stopWakeWordListening(session);
          this.sendJson(session.ws, {
            type: 'wake_word_listening',
            active: false,
            wakeWords: [],
          });
        } else {
          // Voice mode always uses wake word detection to filter noise
          // Use wake words from config - this should be set by the UI from agent settings
          const wakeWordsChanged = !this.areWakeWordsEqual(session.wakeWords, newWakeWords);
          const wakeWordContextChanged =
            previousSessionId !== session.config.sessionId ||
            previousServerLoop !== (session.config.serverLoop === true) ||
            previousAgentId !== session.config.agentId;
          const shouldResetWakeWordState =
            !session.wakeWordEnabled || wakeWordsChanged || wakeWordContextChanged;
          voiceLog(
            `🎤 [VoiceWS] Config: disableWakeWord=false, sessionId=${session.config.sessionId}, wsSession=${session.id}, agentName="${session.config.agentName ?? ''}", wakeWords=${newWakeWords.join(', ')}`
          );
          session.wakeWordEnabled = true; // Always enabled for voice mode
          session.wakeWords = newWakeWords;
          if (shouldResetWakeWordState) {
            // Start awaiting wake word after initial enable or when wake words change.
            // Keep current state for no-op config refreshes to avoid dropping in-flight audio.
            session.awaitingWakeWord = true;
          }

          if (shouldResetWakeWordState) {
            // Start/restart wake word listening
            voiceLog(
              `👂 [VoiceWS] Voice mode active - sessionId=${session.config.sessionId}, wsSession=${session.id}, awaitingWakeWord=${session.awaitingWakeWord}, agentName="${session.config.agentName}", wakeWords=${session.wakeWords.join(', ')}`
            );
            if (wakeWordContextChanged) {
              // Reset frame diagnostics and give newly-activated sessions a short no-wake-word
              // grace period so the first user utterance is not silently dropped.
              session.frameCount = 0;
              if (
                session.config.serverLoop &&
                session.config.sessionId !== 'wake-word-summon-listener'
              ) {
                this.startConversationGracePeriod(session, 15000);
              }
            }
            this.startWakeWordListening(session);
            this.sendJson(session.ws, {
              type: 'wake_word_listening',
              active: true,
              wakeWords: session.wakeWords,
            });
          } else {
            voiceLog(
              `👂 [VoiceWS] Wake-word config unchanged - keeping current listener state for wsSession=${session.id}`
            );
          }
        }

        // Initialize TTS service session with callbacks and voice config for WebSocket streaming
        const ttsSessionId = session.config.sessionId;
        if (ttsSessionId) {
          voiceTTSService.initSession(
            ttsSessionId,
            {
              startStream: (format: string) => this.startTTSStream(ttsSessionId, format),
              sendChunk: (chunk: Buffer) => this.sendTTSChunk(ttsSessionId, chunk),
              endStream: (format: string) => this.endTTSStream(ttsSessionId, format),
              isDisabled: () => false,
              sendText: (text: string) => this.sendTextToDialog(ttsSessionId, text),
            },
            {
              voice: session.config.ttsVoice || '',
              lang: session.config.language || 'en',
              speed: session.config.ttsSpeed || 1.3,
              language: session.config.language,
              ttsVoice: session.config.ttsVoice,
              ttsSpeed: session.config.ttsSpeed,
            }
          );
        }

        // Subscribe to global session events to receive events even before stream subscriber is ready
        // This ensures we get notified immediately when events arrive, avoiding race conditions
        if (session.globalSessionSubscriber) {
          unsubscribeFromGlobalSessionEvents(session.globalSessionSubscriber);
        }
        const matchesSessionRoute = (eventSessionId: string): boolean => {
          const normalizedEventSessionId =
            typeof eventSessionId === 'string' ? eventSessionId.trim() : '';
          if (!normalizedEventSessionId) {
            return false;
          }
          if (this.chatSessionIndex.get(normalizedEventSessionId) === session.id) {
            return true;
          }
          const configuredSessionId =
            typeof session.config.sessionId === 'string' ? session.config.sessionId.trim() : '';
          if (configuredSessionId && configuredSessionId === normalizedEventSessionId) {
            return true;
          }
          const configuredActiveSessionId =
            typeof session.config.activeSessionId === 'string'
              ? session.config.activeSessionId.trim()
              : '';
          if (configuredActiveSessionId && configuredActiveSessionId === normalizedEventSessionId) {
            return true;
          }
          const routedSessionId =
            typeof session.activeChatSessionId === 'string'
              ? session.activeChatSessionId.trim()
              : '';
          return routedSessionId.length > 0 && routedSessionId === normalizedEventSessionId;
        };
        const resolveRoutingSessionId = (): string | null => {
          const routedSessionId =
            typeof session.activeChatSessionId === 'string'
              ? session.activeChatSessionId.trim()
              : '';
          if (routedSessionId) {
            return routedSessionId;
          }
          const configuredActiveSessionId =
            typeof session.config.activeSessionId === 'string'
              ? session.config.activeSessionId.trim()
              : '';
          if (configuredActiveSessionId) {
            return configuredActiveSessionId;
          }
          const configuredSessionId =
            typeof session.config.sessionId === 'string' ? session.config.sessionId.trim() : '';
          return configuredSessionId || null;
        };
        let globalLlmStarted = false;
        const toolEventDedupes = new Map<string, number>();
        const globalEventDedupes = new Map<string, number>();
        const TOOL_EVENT_DEDUPE_WINDOW_MS = 10_000;
        const isDuplicateToolEvent = (executionId?: string): boolean => {
          if (!executionId) return false;
          const now = Date.now();
          const lastSeen = toolEventDedupes.get(executionId);
          if (lastSeen && now - lastSeen < TOOL_EVENT_DEDUPE_WINDOW_MS) {
            return true;
          }
          toolEventDedupes.set(executionId, now);
          // Best-effort cleanup to avoid unbounded growth.
          for (const [id, seenAt] of toolEventDedupes.entries()) {
            if (now - seenAt > TOOL_EVENT_DEDUPE_WINDOW_MS) {
              toolEventDedupes.delete(id);
            }
          }
          return false;
        };
        session.globalSessionSubscriber = (
          eventSessionId: string,
          _agentId: string | undefined,
          event: Record<string, unknown>
        ) => {
          if (!matchesSessionRoute(eventSessionId)) return;
          const routingSessionId = resolveRoutingSessionId();
          const type = event.type as string;
          const streamActive = Boolean(session.activeStreamId && session.streamSubscriber);
          if (streamActive && GLOBAL_EVENTS_HANDLED_BY_STREAM.has(type)) {
            return;
          }
          if (
            this.shouldSkipDuplicateSessionEvent(
              globalEventDedupes,
              event,
              `Global ${type || 'event'}`
            )
          ) {
            return;
          }

          if (type === 'paused_action_created') {
            const { approvalId, approvalMessage } = this.resolvePausedApprovalPrompt(event);
            if (!approvalMessage) {
              return;
            }
            this.emitPendingApprovalPrompt(session, {
              approvalId,
              approvalMessage,
              sourceLabel: 'Global',
            });
            return;
          }

          if (type === 'paused_action_resolved') {
            const { approvalId } = this.resolvePausedApprovalPrompt(event);
            this.clearPendingApproval(session, approvalId);
            return;
          }

          // Handle text_delta - send as llm_chunk for dialog updates
          if (type === 'text_delta') {
            if (streamActive) {
              return;
            }
            const delta = (event as { delta?: string }).delta;
            if (typeof delta === 'string' && delta.length > 0) {
              // Filter out provider interruption markers (e.g., "[Request interrupted by user]")
              // that leak into the stream when an LLM request is cancelled mid-generation
              if (delta.includes('[Request interrupted')) {
                return;
              }
              if (!globalLlmStarted) {
                globalLlmStarted = true;
                this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
              }
              this.sendJson(session.ws, { type: 'llm_chunk', text: delta, timestamp: Date.now() });
            }
            return;
          }

          // Handle tool lifecycle events - queue tool reason and handle voice output
          if (type === 'tool_start' || type === 'tool_started' || type === 'tool_complete') {
            const data = event.data as Partial<ToolStartEventPayload> | undefined;
            const toolName = data?.toolName || '';
            const executionId = data?.id;
            const args = data?.arguments as Record<string, unknown> | undefined;
            const metadata =
              data?.metadata && typeof data.metadata === 'object'
                ? (data.metadata as Record<string, unknown>)
                : null;
            const metadataReason = (() => {
              if (!data?.metadata || typeof data.metadata !== 'object') {
                return null;
              }
              const meta = data.metadata as Record<string, unknown>;
              const candidates = [
                meta.x_aglit_ai_tool_reason,
                meta.toolReason,
                meta.reason,
                meta.description,
                meta.note,
              ];
              for (const candidate of candidates) {
                if (typeof candidate === 'string') {
                  const sanitized = this.sanitizeToolReasonForVoice(candidate);
                  if (sanitized) {
                    return sanitized;
                  }
                }
              }
              return null;
            })();
            const explicitToolReason =
              this.sanitizeToolReasonForVoice(args?.x_aglit_ai_tool_reason as string | undefined) ??
              this.sanitizeToolReasonForVoice(
                typeof (data as Record<string, unknown> | undefined)?.x_aglit_ai_tool_reason ===
                  'string'
                  ? ((data as Record<string, unknown>).x_aglit_ai_tool_reason as string)
                  : undefined
              ) ??
              metadataReason;
            const toolReason =
              explicitToolReason ??
              this.buildApprovalReasonFallback(toolName, args) ??
              (typeof data?.displayName === 'string' ? data.displayName : null);

            // Check if this is a speech tool - these have their own content, don't speak tool_reason
            const isAvatarSpeakAttempt = (() => {
              if (toolName === 'p1_system') {
                const speakArgs = (args ?? {}) as { action?: string; text?: unknown };
                return speakArgs?.action === 'speak' && typeof speakArgs?.text === 'string';
              }
              return false;
            })();
            const isAvatarSpeak = isAvatarSpeakAttempt && this.hasValidAvatarSpeakArgs(args);
            if (isAvatarSpeakAttempt && !isAvatarSpeak) {
              voiceLog(`🗣️ [VoiceWS] Global: ignoring avatar speak with incomplete args`);
            }

            const isRespondToUserMessage = (() => {
              if (toolName === 'p1_system') {
                const systemArgs = (args ?? {}) as Partial<P1SystemInput> & { action?: string };
                return systemArgs.action === 'respond_to_user';
              }
              return false;
            })();

            const normalizedApprovalStatus =
              typeof metadata?.approvalStatus === 'string'
                ? metadata.approvalStatus.trim().toLowerCase()
                : '';
            const requiresRuntimeApproval =
              (data as Record<string, unknown> | undefined)?.requiresApproval === true ||
              metadata?.requiresApproval === true;
            const hasMetadataApprovalRequest =
              typeof metadata?.approvalRequest === 'string' &&
              metadata.approvalRequest.trim().length > 0;
            const wasPendingApproval =
              typeof executionId === 'string' &&
              executionId.length > 0 &&
              session.pendingApprovalToolIds?.has(executionId);
            const hasApprovalRequest =
              hasMetadataApprovalRequest ||
              (typeof args?.x_aglit_ai_approval_request === 'string' &&
                args.x_aglit_ai_approval_request.trim().length > 0);
            const hasResolvedApprovalStatus =
              normalizedApprovalStatus === 'approved' ||
              normalizedApprovalStatus === 'rejected' ||
              normalizedApprovalStatus === 'not_required';
            const isApprovalPending =
              normalizedApprovalStatus === 'pending' ||
              (!hasResolvedApprovalStatus && (hasApprovalRequest || requiresRuntimeApproval));

            const duplicateToolEvent = isDuplicateToolEvent(
              typeof executionId === 'string' ? executionId : undefined
            );

            if (isApprovalPending) {
              if (wasPendingApproval && executionId) {
                voiceLog(
                  `🧹 [VoiceWS] Skipping duplicate tool_start approval event: ${executionId}`
                );
                return;
              }

              voiceLog(`⏸️ [VoiceWS] Approval pending (tool_start metadata)`);

              const approvalMessage = this.resolveApprovalPromptText({
                args,
                metadata,
                approvalRequest:
                  typeof metadata?.approvalRequest === 'string'
                    ? (metadata.approvalRequest as string)
                    : null,
                toolReason: explicitToolReason,
              });
              if (!approvalMessage) {
                voiceLog(`⏸️ [VoiceWS] Approval pending with no tool reason text`);
                return;
              }

              this.emitPendingApprovalPrompt(session, {
                approvalId: executionId ?? null,
                approvalMessage,
                sourceLabel: 'Global',
              });
              return;
            }

            if (duplicateToolEvent) {
              voiceLog(`🗣️ [VoiceWS] Duplicate tool event skipped: ${executionId ?? toolName}`);
              return;
            }

            if (wasPendingApproval && executionId) {
              this.clearPendingApproval(session, executionId);
            }

            // Skip tool_reason for tools that have their own speech content or were pending approval
            const skipToolReason =
              isAvatarSpeak ||
              isRespondToUserMessage ||
              wasPendingApproval ||
              hasApprovalRequest;

            // Also skip tool reason if the LLM just output text explaining what it's doing
            // This prevents redundant speech like "I'll check the markets" + "Opening a web page"
            const recentTtsThreshold = 3000; // 3 seconds
            const lastTtsTime = session.lastTtsQueuedAt ?? 0;
            const timeSinceLastTts = Date.now() - lastTtsTime;
            const skipDueToRecentTts = timeSinceLastTts < recentTtsThreshold;

            // Tool reasons are NOT spoken at tool_start - they're only spoken as part of
            // approval prompts for tools that need user approval.
            // This keeps voice output focused on: avatar speak, respond_to_user messages, and approval prompts.
            if (toolReason && !skipToolReason) {
              // Send tool reason to thought bubble instead of speaking
              voiceLog(`💭 [VoiceWS] Tool reason to thought bubble: "${toolReason}"`);
              this.sendJson(session.ws, {
                type: 'reasoning_text',
                text: toolReason,
                spoken: false,
                timestamp: Date.now(),
              });
            }

            if (isAvatarSpeak) {
              const speakText = args?.text as string;
              if (this.shouldSkipAvatarSpeakRetry(session, speakText)) {
                voiceLog(`🗣️ [VoiceWS] Global: duplicate avatar speak retry skipped`);
                return;
              }
              // Always record the last avatar speak text for exact duplicate suppression, even when
              // the active stream subscriber is handling UI updates.
              session.lastAvatarSpeakText = typeof speakText === 'string' ? speakText : undefined;
              session.lastAvatarSpeakAt = Date.now();
              if (streamActive) {
                return;
              }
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
                spoken: true,
                timestamp: Date.now(),
              });
              // Queue TTS for avatar speak — without a stream subscriber (e.g. prewarm-resume),
              // the avatar tool sets streamed=true expecting the voice WS to handle TTS.
              if (routingSessionId && speakText) {
                voiceLog(
                  `🗣️ [VoiceWS] Global: Queueing TTS for avatar speak: "${speakText.slice(0, 50)}..."`
                );
                void this.queueSpeech(routingSessionId, `\${action:idle} ${speakText}`, 'speak');
              }
            }

            // Handle respond_to_user message - queue finalMessage for speech with idle animation
            if (isRespondToUserMessage && routingSessionId) {
              const responseArgs = args as Partial<SystemFinalizeArguments> | undefined;
              const finalMessage = responseArgs?.finalMessage;
              if (typeof finalMessage === 'string' && finalMessage.trim().length > 0) {
                if (session.finalMessageSpoken) {
                  voiceLog(
                    `🗣️ [VoiceWS] Response already spoken for ${routingSessionId} - skipping repeat`
                  );
                  return;
                }

                // Dedupe only exact duplicates: if the agent already used p1_system speak with
                // exactly the same text, don't speak it again.
                try {
                  const lastSpeakAt = session.lastAvatarSpeakAt ?? 0;
                  const withinWindow = Date.now() - lastSpeakAt < 2 * 60 * 1000; // 2 minutes
                  const lastSpeak = session.lastAvatarSpeakText ?? '';
                  const finalNormalized = normalizeSpokenText(finalMessage);
                  const lastSpeakNormalized = normalizeSpokenText(lastSpeak);
                  const isExactDuplicate =
                    lastSpeakNormalized.length > 0 && lastSpeakNormalized === finalNormalized;
                  if (withinWindow && isExactDuplicate) {
                    voiceLog(
                      `🗣️ [VoiceWS] respond_to_user duplicates recent avatar speak for ${routingSessionId} - skipping TTS`
                    );
                    session.finalMessageSpoken = true;
                  } else {
                    // Prepend idle animation so avatar returns to idle pose while speaking
                    const finalMessageWithIdle = `\${action:idle} ${finalMessage}`;
                    voiceLog(
                      `🗣️ [VoiceWS] respond_to_user: Queueing finalMessage: "${finalMessage.slice(0, 50)}..."`
                    );
                    void this.queueSpeech(routingSessionId, finalMessageWithIdle, 'reply');
                    session.finalMessageSpoken = true;
                  }
                } catch {
                  // Prepend idle animation so avatar returns to idle pose while speaking
                  const finalMessageWithIdle = `\${action:idle} ${finalMessage}`;
                  voiceLog(
                    `🗣️ [VoiceWS] respond_to_user: Queueing finalMessage: "${finalMessage.slice(0, 50)}..."`
                  );
                  void this.queueSpeech(routingSessionId, finalMessageWithIdle, 'reply');
                  session.finalMessageSpoken = true;
                }

                // Send as llm_chunk for dialog display
                if (!globalLlmStarted) {
                  globalLlmStarted = true;
                  this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
                }
                this.sendJson(session.ws, {
                  type: 'llm_chunk',
                  text: finalMessage,
                  spoken: true,
                  timestamp: Date.now(),
                });
                // Signal completion so UI clears streaming/loading state.
                this.sendJson(session.ws, {
                  type: 'llm_end',
                  text: finalMessage,
                  timestamp: Date.now(),
                });
                this.startConversationGracePeriod(session);
              }
            }

            return;
          }

          // Handle message_start - signal LLM is starting to respond
          if (type === 'message_start') {
            if (streamActive) {
              return;
            }
            if (!globalLlmStarted) {
              globalLlmStarted = true;
              this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
            }
            return;
          }

          if (type === 'session_finalized' && event.source === 'aide-controller' && typeof event.finalMessage === 'string') {
            this.sendJson(session.ws, { type: 'llm_end', text: event.finalMessage, timestamp: Date.now() });
            if (routingSessionId) void this.queueSpeech(routingSessionId, event.finalMessage);
            this.startConversationGracePeriod(session);
            return;
          }

          // Handle message_added - signal LLM response complete or reasoning text
          if (type === 'message_added') {
            if (streamActive) {
              return;
            }
            const message = (event as { message?: { content?: string; isReasoning?: boolean } })
              .message;
            if (message?.content) {
              // Send reasoning text for thought bubble display.
              // Do NOT emit llm_end from generic message_added events in voice mode:
              // the final assistant response should be driven by explicit respond_to_user.
              // Otherwise intermediate tool/planning text can be misclassified as final output.
              if (message.isReasoning) {
                const speakReasoning = session.config.speakReasoningEnabled === true;
                this.sendJson(session.ws, {
                  type: 'reasoning_text',
                  text: message.content,
                  spoken: speakReasoning,
                  timestamp: Date.now(),
                });
                // Queue TTS for reasoning text when speak reasoning is enabled
                if (speakReasoning && routingSessionId && message.content) {
                  this.queueTTSSegment(session, message.content);
                }
                return;
              }
              this.sendJson(session.ws, {
                type: 'reasoning_text',
                text: message.content,
                spoken: false,
                timestamp: Date.now(),
              });
            }
            return;
          }

          // Handle provider errors (quota exceeded, etc.) - speak the error
          if (
            type === 'provider_error' ||
            type === 'provider_quota_exceeded' ||
            type === 'providerError'
          ) {
            const payload = event as {
              message?: string;
              provider?: string;
            };
            const providerLabel =
              typeof payload.provider === 'string' && payload.provider.trim().length > 0
                ? payload.provider.trim()
                : 'Provider';
            const spokenMessage =
              type === 'provider_quota_exceeded'
                ? `${providerLabel} hit its usage limits. Try again or switch providers.`
                : `${providerLabel} encountered an error. Please try again.`;

            if (!globalLlmStarted) {
              globalLlmStarted = true;
              this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
            }
            this.sendJson(session.ws, {
              type: 'llm_end',
              text: spokenMessage,
              timestamp: Date.now(),
            });

            // Speak the error message
            if (routingSessionId) {
              voiceLog(`⚠️ [VoiceWS] Global: Provider error; speaking: "${spokenMessage}"`);
              void this.queueSpeech(routingSessionId, spokenMessage);
            }
            this.startConversationGracePeriod(session);
            return;
          }

          // Handle session_stop - clear LLM state for next turn
          if (type === 'session_stop' || type === 'stopped') {
            globalLlmStarted = false;
            return;
          }
        };
        subscribeToGlobalSessionEvents(session.globalSessionSubscriber);
        const subscribedSessionId = resolveRoutingSessionId() ?? '(unknown)';
        voiceLog(`📡 [VoiceWS] Subscribed to global session events for ${subscribedSessionId}`);

        session.isConfigured = true;
        this.sendJson(session.ws, { type: 'config_ack', config: session.config });

        // Check if this is a prewarmed session awaiting user message
        // If so, notify the frontend to show the pause state (play button)
        if (session.config.sessionId && session.config.agentId) {
          void this.checkPrewarmedSessionState(session);
        }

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
        session.wakeWordRollingBuffer = [];
        session.wakeWordRollingBytes = 0;
        this.clearWakeWordDetectionLatch(session, 'mic_stop');
        session.wakeWordContext = null;
        // Clear post-detect state
        if (session.wakeWordPostDetectTimeoutId) {
          clearTimeout(session.wakeWordPostDetectTimeoutId);
          session.wakeWordPostDetectTimeoutId = null;
        }
        session.wakeWordPostDetectListening = false;
        session.wakeWordPostDetectWord = undefined;
        this.sendJson(session.ws, { type: 'mic_stop_ack' });
        break;

      case 'mic_start':
        // Client unmuted mic - resume processing
        session.micMuted = false;
        this.sendJson(session.ws, { type: 'mic_start_ack' });
        break;

      case 'tts_start':
        // Client started TTS playback - enable barge-in detection
        voiceConsoleLog(
          `🔊 [VoiceWS] Received tts_start from client - enabling barge-in detection`
        );
        session.ttsPlaying = true;
        // Reset barge-in state for fresh detection
        session.bargeInBuffer = [];
        session.bargeInPreSpeechBuffer = [];
        session.bargeInSpeechStart = null;
        session.bargeInLastSpeechTime = null;
        session.bargeInChecking = false;
        session.bargeInRecheckRequested = false;
        this.sendJson(session.ws, { type: 'tts_start_ack' });
        break;

      case 'tts_stop':
        // Client stopped TTS playback - resume normal detection
        voiceConsoleLog(
          `🔊 [VoiceWS] Received tts_stop from client - disabling barge-in detection`
        );
        session.ttsPlaying = false;
        session.currentTTSText = undefined; // Clear echo detection text
        // If we captured speech during TTS, transcribe it after a pause, not immediately.
        const hasBargeInBuffer = (session.bargeInBuffer?.length ?? 0) > 0;
        const bargeInActive = session.bargeInSpeechStart !== null;
        const timeSinceBargeSpeech = session.bargeInLastSpeechTime
          ? Date.now() - session.bargeInLastSpeechTime
          : null;
        if (
          hasBargeInBuffer &&
          bargeInActive &&
          timeSinceBargeSpeech !== null &&
          timeSinceBargeSpeech >= BARGE_IN_SILENCE_MS
        ) {
          void this.checkBargeIn(session);
        } else if (!hasBargeInBuffer) {
          session.bargeInBuffer = [];
          session.bargeInPreSpeechBuffer = [];
          session.bargeInSpeechStart = null;
          session.bargeInLastSpeechTime = null;
          session.bargeInChecking = false;
          session.bargeInRecheckRequested = false;
        }
        // Reset wake word state to start fresh (discard any echo that was buffered)
        const keepWakeWordBuffers =
          session.wakeWordIsSpeaking || (session.wakeWordAudioBuffer?.length ?? 0) > 0;
        if (!keepWakeWordBuffers) {
          session.wakeWordIsSpeaking = false;
          session.wakeWordAudioBuffer = [];
          session.wakeWordPreSpeechBuffer = [];
          session.wakeWordRollingBuffer = [];
          session.wakeWordRollingBytes = 0;
        }
        this.sendJson(session.ws, { type: 'tts_stop_ack' });
        break;

      case 'text_message': {
        console.log('🎤 [VoiceWS] Received text_message:', {
          text: msg.text?.slice?.(0, 50),
          agentId: msg.agentId,
          sessionId: msg.sessionId,
        });
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (!text) {
          this.sendJson(session.ws, { type: 'error', message: 'text_message requires text' });
          return;
        }
        // NOTE: Do NOT echo wake_word_detected back to the client here.
        // processWakeWordUtterance already sends a transcription event which
        // provides UI feedback. Echoing wake_word_detected creates a dispatch
        // loop where the client re-sends text_message via sessionEventsManager
        // or overlay IPC forwarding, causing duplicate messages.
        const route = this.resolveInvocationRoute(session, {
          suggestedSessionId: typeof msg.sessionId === 'string' ? msg.sessionId : undefined,
          suggestedAgentId: typeof msg.agentId === 'string' ? msg.agentId : undefined,
        });
        console.log('🎤 [VoiceWS] text_message route:', route);
        // Force server loop for explicit text messages to ensure filler phrases are spoken
        await this.processWakeWordUtterance(session, text, route ?? undefined, {
          forceServerLoop: true,
        });
        console.log('🎤 [VoiceWS] text_message processWakeWordUtterance completed');
        break;
      }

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

    const decryptedData = audioData;

    // Track frames received for debugging
    if (!session.frameCount) session.frameCount = 0;
    session.frameCount++;

    // Calculate audio energy for VAD
    const energy = calculateEnergy(decryptedData);
    session.lastEnergy = energy; // Store for silence check interval
    const ambientNoiseFloor =
      !session.isSpeaking && !session.wakeWordIsSpeaking && !session.ttsPlaying
        ? updateAmbientNoiseFloor(session, energy)
        : session.ambientNoiseFloor;
    const adaptiveSpeechThreshold = getAdaptiveSpeechThreshold(ambientNoiseFloor);
    const lastFrameHeartbeatAt = session.lastFrameHeartbeatAt ?? 0;
    const framesSinceHeartbeat = session.frameCount - (session.lastFrameHeartbeatCount ?? 0);
    if (
      !session.micMuted &&
      (framesSinceHeartbeat >= 250 || Date.now() - lastFrameHeartbeatAt >= 10_000)
    ) {
      session.lastFrameHeartbeatAt = Date.now();
      session.lastFrameHeartbeatCount = session.frameCount;
      voiceLog(
        `🎤 [VoiceWS] Audio frame heartbeat sessionId=${session.config.sessionId} frames=${session.frameCount} bytes=${decryptedData.length} energy=${energy.toFixed(6)} noiseFloor=${(ambientNoiseFloor ?? 0).toFixed(6)} speechThreshold=${adaptiveSpeechThreshold.toFixed(6)} speaking=${session.isSpeaking} awaitingWakeWord=${session.awaitingWakeWord}`
      );
    }
    const isSpeech = energy > adaptiveSpeechThreshold;
    const isBargeInSpeech = energy > BARGE_IN_SPEECH_THRESHOLD;

    // Track peak energy during speech (for relative energy drop detection)
    if (isSpeech && session.isSpeaking) {
      if (energy > session.peakEnergy) {
        session.peakEnergy = energy;
      }
    }

    const now = Date.now();

    // ─── Standard VAD (no wake word) ────────────────────────────────────────
    if (!session.wakeWordEnabled) {
      if (isSpeech) {
        if (!session.isSpeaking) {
          session.isSpeaking = true;
          session.speechStartTime = now;
          session.lastSpeechTime = now;
          session.peakEnergy = energy;
          session.audioBuffer = [];
          session.totalAudioBytes = 0;
          this.startSilenceCheck(session);
          this.sendJson(session.ws, { type: 'vad_start', timestamp: Date.now() });
        }
        session.audioBuffer.push(decryptedData);
        session.totalAudioBytes += decryptedData.length;
        session.lastSpeechTime = now;
      }
      return;
    }

    // ─── VAD-based Wake Word Detection ──────────────────────────────────────
    // Instead of fixed intervals, use VAD to detect complete utterances:
    // 1. Keep a pre-speech buffer (last ~250ms before speech)
    // 2. When speech starts, buffer audio
    // 3. When silence detected after speech, transcribe complete utterance
    // 4. Check for wake word in transcription
    // 5. After processing, pause listening briefly to avoid continuous TV transcription

    // Barge-in detection during TTS - buffer speech and only interrupt on wake word
    // Avoid stopping TTS on raw energy to prevent noise-triggered interrupts.
    if (session.ttsPlaying && session.wakeWordEnabled) {
      if (!session.bargeInPreSpeechBuffer) {
        session.bargeInPreSpeechBuffer = [];
      }
      session.bargeInPreSpeechBuffer.push(decryptedData);
      if (session.bargeInPreSpeechBuffer.length > BARGE_IN_PRE_SPEECH_FRAMES) {
        session.bargeInPreSpeechBuffer.shift();
      }
      if (isBargeInSpeech) {
        if (!session.bargeInBuffer) {
          session.bargeInBuffer = [];
        }
        if (session.bargeInBuffer.length === 0 || session.bargeInSpeechStart == null) {
          session.bargeInSpeechStart = now;
        }
        if (session.bargeInBuffer.length === 0 && session.bargeInPreSpeechBuffer.length > 0) {
          session.bargeInBuffer.push(...session.bargeInPreSpeechBuffer);
        }
        session.bargeInBuffer.push(decryptedData);
        session.bargeInLastSpeechTime = now;
      } else if (session.bargeInBuffer && session.bargeInBuffer.length > 0) {
        const speechDuration = session.bargeInSpeechStart ? now - session.bargeInSpeechStart : 0;
        const timeSinceSpeech = session.bargeInLastSpeechTime
          ? now - session.bargeInLastSpeechTime
          : 0;
        const shouldFlush =
          (speechDuration >= BARGE_IN_MIN_DURATION_MS && timeSinceSpeech >= BARGE_IN_SILENCE_MS) ||
          speechDuration >= BARGE_IN_MAX_DURATION_MS;
        if (shouldFlush) {
          void this.checkBargeIn(session);
        }
      }
    } else if (!session.ttsPlaying && session.bargeInBuffer && session.bargeInBuffer.length > 0) {
      // TTS stopped and we have buffered audio - continue capturing or transcribe on silence
      if (isSpeech) {
        if (session.bargeInSpeechStart == null) {
          session.bargeInSpeechStart = now;
        }
        session.bargeInBuffer.push(decryptedData);
        session.bargeInLastSpeechTime = now;
      } else {
        const speechDuration = session.bargeInSpeechStart ? now - session.bargeInSpeechStart : 0;
        const timeSinceSpeech = session.bargeInLastSpeechTime
          ? now - session.bargeInLastSpeechTime
          : 0;
        const shouldFlush =
          (speechDuration >= BARGE_IN_MIN_DURATION_MS && timeSinceSpeech >= BARGE_IN_SILENCE_MS) ||
          speechDuration >= BARGE_IN_MAX_DURATION_MS;
        if (shouldFlush) {
          void this.checkBargeIn(session);
        }
      }
      if (session.bargeInPreSpeechBuffer) {
        session.bargeInPreSpeechBuffer = [];
      }
    }

    const canRunWakeWord =
      session.wakeWordEnabled && !session.wakeWordDetected && now >= session.wakeWordCooldownUntil;

    if (session.wakeWordEnabled && session.awaitingWakeWord && !session.wakeWordDetected) {
      session.wakeWordRollingBuffer.push(decryptedData);
      session.wakeWordRollingBytes += decryptedData.length;
      while (session.wakeWordRollingBytes > WAKE_WORD_ROLLING_MAX_BYTES) {
        const removed = session.wakeWordRollingBuffer.shift();
        if (removed) {
          session.wakeWordRollingBytes -= removed.length;
        } else {
          session.wakeWordRollingBytes = 0;
          break;
        }
      }
    }

    // Run wake-word VAD even while TTS is playing so barge-in works; downstream checks
    // still rely on silence/energy drop, so echo from TTS should not trigger by itself.
    if (canRunWakeWord) {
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
          session.audioCollectionStartTime = Date.now(); // Track for stale age
          session.wakeWordPeakEnergy = energy;
          session.wakeWordAudioBuffer = [...session.wakeWordPreSpeechBuffer];
        } else {
          // Track peak energy during speech burst
          if (energy > session.wakeWordPeakEnergy) {
            session.wakeWordPeakEnergy = energy;
          }
        }
        // Add current frame to buffer
        session.wakeWordAudioBuffer.push(decryptedData);
      } else if (session.wakeWordIsSpeaking) {
        // Not effective speech but was speaking - check if we should end
        session.wakeWordAudioBuffer.push(decryptedData);

        const silenceDuration = Date.now() - session.lastSpeechTime;
        const speechDuration = session.wakeWordSpeechStartTime
          ? Date.now() - session.wakeWordSpeechStartTime
          : 0;

        // Force flush after max duration (prevents infinite buffering with background noise)
        const MAX_WAKE_WORD_DURATION_MS = 8000; // 8 seconds max
        const shouldForceFlush = speechDuration > MAX_WAKE_WORD_DURATION_MS;

        // Check for RELATIVE energy drop (smarter than absolute silence)
        // Require 85% drop (ratio < 0.15) instead of 70% for less aggressive cutoff
        const energyDropRatio =
          session.wakeWordPeakEnergy > 0 ? energy / session.wakeWordPeakEnergy : 1;
        const ENERGY_DROP_THRESHOLD = 0.08; // Require 92% energy drop for more conservative cutoff
        const MIN_SUSTAINED_DROP_MS = WAKE_WORD_MIN_SUSTAINED_DROP_MS;

        const isDropped =
          energyDropRatio < ENERGY_DROP_THRESHOLD && session.wakeWordPeakEnergy > 0.01;

        // Track sustained energy drop - only trigger if drop persists
        if (isDropped) {
          if (session.wakeWordEnergyDropStart === null) {
            session.wakeWordEnergyDropStart = Date.now();
          }
        } else {
          // Energy recovered, reset drop tracking
          session.wakeWordEnergyDropStart = null;
        }

        const sustainedDropDuration =
          session.wakeWordEnergyDropStart !== null
            ? Date.now() - session.wakeWordEnergyDropStart
            : 0;
        const hasSustainedEnergyDrop = isDropped && sustainedDropDuration >= MIN_SUSTAINED_DROP_MS;

        // End speech if:
        // 1. Force flush (max duration), OR
        // 2. Sustained energy drop detected (drop persisted for MIN_SUSTAINED_DROP_MS), OR
        // 3. Absolute silence for 800ms (fallback)
        const shouldEnd =
          shouldForceFlush ||
          (speechDuration > VAD_MIN_SPEECH_DURATION_MS &&
            (hasSustainedEnergyDrop || silenceDuration > WAKE_WORD_SILENCE_MS));

        if (shouldEnd) {
          const reason = shouldForceFlush
            ? 'FORCE FLUSH'
            : hasSustainedEnergyDrop
              ? `sustained energy drop ${((1 - energyDropRatio) * 100).toFixed(0)}% for ${sustainedDropDuration}ms`
              : `silence ${silenceDuration}ms`;
          session.wakeWordIsSpeaking = false;
          session.wakeWordSpeechStartTime = null;
          session.wakeWordPeakEnergy = 0;
          session.wakeWordEnergyDropStart = null;
          // Transcribe the complete utterance
          void this.transcribeWakeWordUtterance(session);
        }
      }
    }

    // Track last speech time for pause detection
    if (isSpeech) {
      session.lastSpeechTime = Date.now();
    }

    // NOTE: TTS interruption is handled by the intent classifier, not by audio energy.
    // When user speaks during TTS, the transcription flow detects "stop" intent or
    // wake word, which triggers barge-in via triggerBargeIn().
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

      // Check for RELATIVE energy drop (smarter than absolute silence)
      // Require 85% drop (ratio < 0.15) instead of 70% for less aggressive cutoff
      const currentEnergy = session.lastEnergy ?? 0;
      const energyDropRatio = session.peakEnergy > 0 ? currentEnergy / session.peakEnergy : 1;
      const ENERGY_DROP_THRESHOLD = 0.08; // Require 92% energy drop for more conservative cutoff
      const MIN_SUSTAINED_DROP_MS = 1000; // Drop must persist for 1s

      const isDropped = energyDropRatio < ENERGY_DROP_THRESHOLD && session.peakEnergy > 0.01;

      // Track sustained energy drop - only trigger if drop persists
      if (isDropped) {
        if (session.energyDropStart === null) {
          session.energyDropStart = Date.now();
        }
      } else {
        // Energy recovered, reset drop tracking
        session.energyDropStart = null;
      }

      const sustainedDropDuration =
        session.energyDropStart !== null ? Date.now() - session.energyDropStart : 0;
      const hasSustainedEnergyDrop = isDropped && sustainedDropDuration >= MIN_SUSTAINED_DROP_MS;

      // End speech if:
      // 1. Sustained energy drop detected (drop persisted for MIN_SUSTAINED_DROP_MS), OR
      // 2. Absolute silence for 800ms (fallback)
      const shouldEnd =
        speechDuration >= VAD_MIN_SPEECH_DURATION_MS &&
        (hasSustainedEnergyDrop || silenceDuration >= VAD_SILENCE_DURATION_MS);

      if (shouldEnd) {
        const reason = hasSustainedEnergyDrop
          ? `sustained energy drop ${((1 - energyDropRatio) * 100).toFixed(0)}% for ${sustainedDropDuration}ms`
          : `silence ${silenceDuration}ms`;
        voiceConsoleLog(`🎤 [VoiceWS] Speech ended after ${speechDuration}ms (${reason})`);

        // Reset peak energy and drop tracking for next speech burst
        session.peakEnergy = 0;
        session.energyDropStart = null;

        this.sendJson(session.ws, { type: 'vad_end', timestamp: Date.now() });
        this.processAccumulatedAudio(session);
        this.stopSilenceCheck(session);
      } else if (
        silenceDuration >= VAD_SILENCE_DURATION_MS &&
        speechDuration < VAD_MIN_SPEECH_DURATION_MS
      ) {
        // Too short, discard
        session.isSpeaking = false;
        session.audioBuffer = [];
        session.totalAudioBytes = 0;
        session.peakEnergy = 0;
        session.energyDropStart = null;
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
   * Trigger barge-in: Stop TTS playback and notify client.
   * Used when user interrupts via wake word or valid speech.
   */
  private triggerBargeIn(session: VoiceSession, reason: string): void {
    voiceLog(`🎤 [VoiceWS] Barge-in: ${reason}`);
    // Always notify client to stop playback, even if our ttsPlaying flag is stale
    this.sendJson(session.ws, { type: 'interrupt', timestamp: Date.now() });
    this.sendJson(session.ws, { type: 'tts_stop', timestamp: Date.now() });
    session.ttsPlaying = false;
    session.ttsBuffer = '';
    session.ttsQueue = [];
    this.clearSpeechQueue(session);
    this.startConversationGracePeriod(session, 4000);
  }

  /**
   * Replay the last captured user audio (or last transcription if audio unavailable).
   */
  private async handleReplayLastAudio(session: VoiceSession): Promise<void> {
    const chatSessionId = session.config.sessionId;
    const lang = session.config.language || 'en';

    if (chatSessionId && session.lastUserAudio && session.lastUserAudio.length > 0) {
      const sampleRate = session.lastUserAudioSampleRate || SAMPLE_RATE;
      const wav = buildWavFromPCM(session.lastUserAudio, sampleRate);
      const message = 'Replaying your last message.';
      this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
      this.sendJson(session.ws, {
        type: 'llm_chunk',
        text: message,
        spoken: true,
        timestamp: Date.now(),
      });
      this.sendJson(session.ws, { type: 'llm_end', text: message, timestamp: Date.now() });
      this.streamTTSAudio(chatSessionId, wav, 'wav');
      return;
    }

    if (session.lastUserTranscription) {
      const message = `I don't have the raw audio, but you said: "${session.lastUserTranscription}".`;
      this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
      this.sendJson(session.ws, {
        type: 'llm_chunk',
        text: message,
        spoken: true,
        timestamp: Date.now(),
      });
      this.sendJson(session.ws, { type: 'llm_end', text: message, timestamp: Date.now() });
      void this.speakFiller(session, message, lang).catch(err =>
        console.error(`🗣️ [VoiceWS] Failed to speak replay fallback:`, err)
      );
      return;
    }

    const message = "I don't have a previous recording to replay yet.";
    this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
    this.sendJson(session.ws, {
      type: 'llm_chunk',
      text: message,
      spoken: true,
      timestamp: Date.now(),
    });
    this.sendJson(session.ws, { type: 'llm_end', text: message, timestamp: Date.now() });
    void this.speakFiller(session, message, lang).catch(err =>
      console.error(`🗣️ [VoiceWS] Failed to speak replay unavailable message:`, err)
    );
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

    const timeoutMs = this.getUtteranceTimeoutMs(session);
    session.utteranceTimeoutId = setTimeout(() => {
      if (session.utteranceBuffer.length > 0) {
        voiceLog(
          `🎤 [VoiceWS] Utterance timeout - flushing buffer: "${this.getUtteranceBufferText(session)}"`
        );
        void this.flushUtteranceBuffer(session, 'timeout');
      }
    }, timeoutMs);
  }

  /**
   * Check if utterance has exceeded max duration.
   */
  private isUtteranceMaxDurationExceeded(session: VoiceSession): boolean {
    if (session.utteranceStartTime === null) return false;
    return Date.now() - session.utteranceStartTime >= this.getUtteranceMaxDurationMs(session);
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
    await this.processCompleteUtterance(session, combinedText, reason);
  }

  /**
   * Process a complete utterance and send to client.
   * Intent classification is ONLY used for tool approval commands (approve/reject).
   * Regular messages go directly to the main LLM which handles garbled transcriptions.
   */
  private async processCompleteUtterance(
    session: VoiceSession,
    transcription: string,
    reason: 'complete' | 'timeout' | 'max_duration'
  ): Promise<void> {
    try {
      if (session.config.transcriptionOnly === true) {
        const text = transcription.trim();
        if (text) {
          this.sendJson(session.ws, { type: 'transcription', text, timestamp: Date.now() });
        }
        session.isProcessing = false;
        return;
      }
      const filtered = filterGibberish(transcription);
      if (filtered.isGibberish && filtered.confidence === 'high') {
        session.isProcessing = false;
        return;
      }
      // Resolve routing through the shared route selector so wake-word listener
      // sessions can still target active chat sessions (e.g. pending approvals).
      const resolvedRoute = this.resolveInvocationRoute(session);
      const chatSessionId = resolvedRoute?.sessionId;
      const agentId =
        resolvedRoute?.agentId || session.config.activeAgentId || session.config.agentId;
      if (chatSessionId) {
        if (session.activeChatSessionId && session.activeChatSessionId !== chatSessionId) session.lastUserAudioAttachment = undefined;
    session.activeChatSessionId = chatSessionId;
      }

      // Basic filtering: skip very short or empty transcriptions
      const trimmed = transcription.trim();
      if (!trimmed || trimmed.length < 2) {
        voiceLog(`🎤 [VoiceWS] Filtered (too short): "${transcription}"`);
        session.isProcessing = false;
        return;
      }
      const normalizedTranscription = this.normalizeWakeWordText(session, trimmed);
      voiceConsoleLog(
        `🎤 [VoiceWS:STT] Utterance received session=${chatSessionId ?? 'unknown'} agent=${agentId ?? 'unknown'} reason=${reason} len=${trimmed.length} awaitingWakeWord=${session.awaitingWakeWord} ttsPlaying=${session.ttsPlaying} text="${trimmed.slice(0, 120)}"`
      );
      if (resolvedRoute) {
        voiceConsoleLog(
          `🎤 [VoiceWS:STT] Route resolved session=${resolvedRoute.sessionId} agent=${resolvedRoute.agentId ?? 'unknown'}`
        );
      }
      voiceLog(
        `🎤 [VoiceLatency] WS transcription session=${chatSessionId ?? 'unknown'} chars=${normalizedTranscription.length} reason=${reason}`
      );
      // Remember last transcription for replay fallbacks
      session.lastUserTranscription = normalizedTranscription;
      if (session.lastUserAudioAttachment) session.lastUserAudioAttachment.transcription = normalizedTranscription;
      session.lastUserTranscriptionTimestamp = Date.now();
      const completeness = checkCompleteness(normalizedTranscription);
      const inGracePeriod = session.conversationGraceUntil > Date.now();
      const shouldQueuePotentialContinuation =
        chatSessionId &&
        reason !== 'complete' &&
        completeness !== 'complete' &&
        (!session.awaitingWakeWord || inGracePeriod);
      const continuationRequest =
        voiceWakeWordService.stripWakeWordPrefix(normalizedTranscription, session.wakeWords) ||
        normalizedTranscription;
      if (shouldQueuePotentialContinuation && !isChatControlTurn(continuationRequest) &&
          !isReplayRequest(continuationRequest)) {
        try {
          const pendingService = container.resolve(PendingUserMessageService);
          pendingService.queue(chatSessionId, normalizedTranscription);
          voiceLog(
            `🧩 [VoiceWS] Queued potential continuation (reason=${reason}, completeness=${completeness})`
          );
        } catch (error) {
          voiceLog('⚠️ [VoiceWS] Failed to queue continuation message:', error);
        }
      } else if (chatSessionId && reason !== 'complete' && completeness !== 'complete') {
        voiceLog(
          `🧩 [VoiceWS] Skipped queuing continuation while awaiting wake word (reason=${reason}, completeness=${completeness})`
        );
        voiceConsoleLog(
          `🎤 [VoiceWS:STT] Skipped continuation queue while awaiting wake word session=${chatSessionId} reason=${reason} completeness=${completeness}`
        );
      }

      // If TTS is playing and the transcription already contains a wake word,
      // treat it as barge-in immediately to stop audio even if the VAD barge-in path missed it.
      if (session.ttsPlaying) {
        const bargeResult = voiceWakeWordService.checkForBargeIn(session.wakeWords, trimmed);
        if (bargeResult.shouldBargeIn) {
          this.triggerBargeIn(
            session,
            `wake word "${bargeResult.matchedKeyword || 'wake word'}" detected in transcription`
          );
        }
      }

      // Apply STT corrections for common mishearings
      const { sttCorrectionsService } = await import('./stt-corrections-service');
      const correctionResult = await sttCorrectionsService.applyCorrections(
        normalizedTranscription,
        agentId || 'root-agent'
      );
      if (correctionResult.corrected) {
        voiceLog(
          `🔧 [VoiceWS] Applied STT corrections: "${normalizedTranscription}" -> "${correctionResult.text}"`,
          correctionResult.corrections
        );
      }

      // The main LLM handles transcription interpretation with full context.
      // We use the unified voice intent handler for approvals, interrupts, and other commands.
      const effectiveTranscription = correctionResult.text;

      // Reset interrupt marker now that we are processing this utterance.
      session.isFromInterrupt = false;

      // Route pending approvals through the shared approval-message resolver.
      // This keeps text and voice behavior identical.
      let hasPendingApprovals = false;
      if (chatSessionId) {
        const { PausedToolService: PTS } = require('../agent/paused-tool-service');
        const pausedToolService = container.resolve(PTS) as any;
        const pendingApprovals =
          pausedToolService.listPendingApprovalsForSession?.(chatSessionId) || [];
        hasPendingApprovals = pendingApprovals.length > 0;
        voiceConsoleLog(
          `🎤 [VoiceWS:STT] Pending approval lookup session=${chatSessionId} count=${pendingApprovals.length}`
        );
        // Debug logging for voice approval issues
        if (pendingApprovals.length > 0) {
          voiceLog(
            `🔍 [VoiceWS] Found ${pendingApprovals.length} pending approvals for session ${chatSessionId}`
          );
        }
        // Also log all pending approvals for debugging session ID mismatches
        if (hasPendingApprovals === false) {
          const allPending =
            pausedToolService.listPendingApprovalsForSession?.('*') ||
            Array.from(pausedToolService.pendingApprovals?.values?.() || []);
          if (allPending.length > 0) {
            voiceLog(
              `⚠️ [VoiceWS] No approvals for session ${chatSessionId}, but ${allPending.length} total pending: ${allPending.map((p: any) => p.sessionId).join(', ')}`
            );
          }
        }
      } else {
        voiceLog(`⚠️ [VoiceWS] No chatSessionId set for voice session - approvals will not work`);
        voiceConsoleLog(
          `⚠️ [VoiceWS:STT] Missing chatSessionId for utterance: "${normalizedTranscription.slice(0, 120)}"`
        );
      }

      if (chatSessionId && hasPendingApprovals) {
        await this.clearPrewarmAwaitingState(
          chatSessionId,
          agentId || session.config.activeAgentId || session.config.agentId,
          'transcription_pending_approval'
        );
        const handledPendingApproval = await this.handlePendingApprovalUtterance(
          session,
          effectiveTranscription,
          chatSessionId
        );
        if (handledPendingApproval) {
          voiceConsoleLog(
            `🎤 [VoiceWS:STT] Pending approval utterance handled session=${chatSessionId} text="${effectiveTranscription.slice(0, 120)}"`
          );
          if (session.wakeWordEnabled) {
            session.awaitingWakeWord = true;
          }
          this.emitWakeWordListeningState(session);
          session.isProcessing = false;
          return;
        }
        voiceLog(
          `🎤 [VoiceWS] Pending approval utterance unresolved; continuing through normal intent flow`
        );
        voiceConsoleLog(
          `🎤 [VoiceWS:STT] Pending approval utterance unresolved session=${chatSessionId} text="${effectiveTranscription.slice(0, 120)}"`
        );
      }

      const stillInGracePeriod = session.conversationGraceUntil > Date.now();
      if (session.awaitingWakeWord && !stillInGracePeriod) {
        voiceConsoleLog(
          `🎤 [VoiceWS] Awaiting wake word (no intent check) - ignoring: "${transcription.substring(0, 50)}..."`
        );
        session.isProcessing = false;
        return;
      }
      if (stillInGracePeriod) {
        voiceLog(`💬 [VoiceWS] In conversation grace period - allowing message without wake word`);
        // Reset grace period after processing (one follow-up per response)
        session.conversationGraceUntil = 0;
      }

      // Send transcription with speaker segments if available
      this.sendJson(session.ws, {
        type: 'transcription',
        text: effectiveTranscription,
        originalText: effectiveTranscription !== transcription ? transcription : undefined,
        speakerCount: 1,
        timestamp: Date.now(),
      });
      voiceConsoleLog(
        `🎤 [VoiceWS:STT] Emitted transcription event session=${chatSessionId ?? 'unknown'} text="${effectiveTranscription.slice(0, 120)}"`
      );

      voiceLog(
        `🎤 [VoiceWS] Transcription sent to client: "${effectiveTranscription}"` +
          (effectiveTranscription !== transcription ? ` (original: "${transcription}")` : '')
      );

      // If enabled, invoke the chat session server-side to avoid client round-trip.
      voiceConsoleLog(
        `🔄 [VoiceWS] Server loop check: serverLoop=${session.config.serverLoop}, chatSessionId=${chatSessionId}, agentId=${agentId}`
      );
      if (session.config.serverLoop && chatSessionId && agentId) {
        voiceConsoleLog(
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
      return;
    }

    session.isProcessing = true;
    session.isSpeaking = false;

    try {
      // Combine audio buffers
      const combinedAudio = Buffer.concat(session.audioBuffer);
      session.audioBuffer = [];
      session.totalAudioBytes = 0;

      const audioDurationSec = combinedAudio.length / (SAMPLE_RATE * BYTES_PER_SAMPLE);
      const audioDurationMs = Math.round(audioDurationSec * 1000);
      // Stale age = time from END of audio clip to now (processing delay)
      const audioEndTime = session.audioCollectionStartTime
        ? session.audioCollectionStartTime + audioDurationMs
        : Date.now();
      const staleAgeMs = Date.now() - audioEndTime;
      voiceLog(
        `🎤 [VoiceWS] Processing ${combinedAudio.length} bytes (${audioDurationMs}ms audio, ${staleAgeMs}ms stale)`
      );

      // Check audio quality before transcription
      // Skip if audio is too quiet (likely noise/silence that slipped through VAD)
      const activitySpeechThreshold = getAdaptiveSpeechThreshold(session.ambientNoiseFloor);
      const activity = calculateSpeechActivity(combinedAudio, {
        speechThreshold: activitySpeechThreshold,
        minActiveMs: session.wakeWordPendingCheck ? 140 : undefined,
        minAverageEnergy: session.wakeWordPendingCheck ? 0.002 : undefined,
        minPeakEnergy: session.wakeWordPendingCheck ? 0.005 : undefined,
      });
      if (!activity.isLikelySpeech) {
        voiceLog(
          `🎤 [VoiceWS] Audio activity too low (energy=${activity.energy.toFixed(6)}, peak=${activity.peakEnergy.toFixed(6)}, activeMs=${activity.activeMs.toFixed(0)}, durationMs=${activity.durationMs.toFixed(0)}), skipping transcription`
        );
        session.isProcessing = false;
        return;
      }
      voiceLog(
        `🎤 [VoiceWS] Audio activity: energy=${activity.energy.toFixed(6)}, peak=${activity.peakEnergy.toFixed(6)}, activeMs=${activity.activeMs.toFixed(0)}, speechThreshold=${activitySpeechThreshold.toFixed(6)}`
      );

      // Store last user audio for replay (PCM buffer)
      session.lastUserAudio = Buffer.from(combinedAudio);
      session.lastUserAudioSampleRate = session.config.sampleRate || SAMPLE_RATE;
      session.lastUserAudioTimestamp = Date.now();

      // Trim leading/trailing silence; use a lower threshold + smaller chunks for wake word capture.
      const trimSilenceThreshold = session.wakeWordPendingCheck ? 0.003 : 0.01;
      const trimChunkSizeMs = session.wakeWordPendingCheck ? 125 : 250;
      const trimmedAudio = trimSilence(combinedAudio, {
        silenceThreshold: trimSilenceThreshold,
        chunkSizeMs: trimChunkSizeMs,
        minDurationMs: 500,
      });
      const trimmedActivity = calculateSpeechActivity(trimmedAudio, {
        speechThreshold: activitySpeechThreshold,
        minActiveMs: session.wakeWordPendingCheck ? 120 : undefined,
        minAverageEnergy: session.wakeWordPendingCheck ? 0.002 : undefined,
        minPeakEnergy: session.wakeWordPendingCheck ? 0.005 : undefined,
      });
      if (!trimmedActivity.isLikelySpeech) {
        voiceLog(
          `🎤 [VoiceWS] Trimmed audio activity too low (energy=${trimmedActivity.energy.toFixed(6)}, peak=${trimmedActivity.peakEnergy.toFixed(6)}, activeMs=${trimmedActivity.activeMs.toFixed(0)}), skipping transcription`
        );
        session.isProcessing = false;
        return;
      }
      // Save exactly one persisted clip:
      // - If session clip saving is enabled, use that as the canonical file path.
      // - Otherwise (dev-only debugging), fall back to voice-debug.
      const captureRoute = this.resolveInvocationRoute(session);
      const captureAgentId = captureRoute?.agentId || session.config.activeAgentId || session.config.agentId;
      const sessionAudioPath = this.saveSessionAudioClip(session, trimmedAudio);
      session.lastUserAudioAttachment = sessionAudioPath && captureAgentId && captureRoute?.sessionId
        ? { path: sessionAudioPath, agentId: captureAgentId, sessionId: captureRoute.sessionId, capturedAt: Date.now() } : undefined;
      const debugAudioPath = sessionAudioPath ?? this.saveDebugAudioClip(session, trimmedAudio);

      // Transcribe with configured STT provider.
      this.sendJson(session.ws, { type: 'processing', stage: 'stt' });

      const isWakeWordCheck =
        session.wakeWordPendingCheck === true || session.awaitingWakeWord === true;

      let transcription = '';
      let speakerSegments: SpeakerTranscription[] = [];
      const result = await voiceSTTService.transcribe(trimmedAudio, {
        model: VOICE_STT_MODEL,
        language: session.config.language,
        diarize: session.config.diarize,
        skipConfidenceFilter: isWakeWordCheck,
        sampleRate: session.config.sampleRate || SAMPLE_RATE,
      });
      if (result.error) {
        this.sendJson(session.ws, { type: 'error', message: result.error });
        session.isProcessing = false;
        return;
      }
      transcription = result.text.trim();
      speakerSegments = (result.speakers || []).map(seg => ({
        speaker: seg.speaker,
        text: seg.text,
        start: seg.start,
        end: seg.end,
      }));

      // Filter out empty transcriptions only - allow single characters like "no", letters, etc.
      if (!transcription || transcription.trim().length === 0) {
        voiceLog(
          '🎤 [VoiceWS] Empty transcription after fallback, skipping:',
          JSON.stringify(transcription)
        );
        if (debugAudioPath) {
          this.appendLearningFrame(session, transcription, debugAudioPath, {
            staleAgeMs,
            audioDurationMs,
            speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
          });
        }
        if (session.wakeWordPendingCheck) {
          session.wakeWordPendingCheck = false;
          // Skip fallback wake word detection if in post-detect mode (wake word already found)
          if (!session.wakeWordPostDetectListening) {
            const fallbackDetection = await this.detectWakeWordInLeadingAudio(
              session,
              combinedAudio,
              ''
            );
            if (fallbackDetection) {
              this.triggerWakeWordDetection(
                session,
                fallbackDetection.matchedWord,
                fallbackDetection.combinedText,
                0
              );
            }
          }
        }
        session.isProcessing = false;
        return;
      }

      // Filter out gibberish transcriptions (filler words, repeated syllables, etc.)
      const gibberishResult = filterGibberish(transcription);
      if (gibberishResult.isGibberish && gibberishResult.confidence === 'high') {
        voiceLog(`🎤 [VoiceWS] Gibberish filtered (${gibberishResult.reason}): "${transcription}"`);
        session.isProcessing = false;
        session.wakeWordPendingCheck = false;
        if (debugAudioPath) {
          this.appendLearningFrame(session, transcription, debugAudioPath, {
            staleAgeMs,
            audioDurationMs,
            speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
          });
        }
        return;
      }

      let wakeWordFrameLogged = false;

      // ============================================================
      // WAKE WORD CHECK: If audio came from wake word path, check transcription
      // CONSOLIDATED: Single STT path - wake word service does string matching only
      // ============================================================
      if (session.wakeWordPendingCheck) {
        session.wakeWordPendingCheck = false;

        // POST-DETECT: Wake word was already detected, this is follow-up content
        if (session.wakeWordPostDetectListening && session.wakeWordPostDetectWord) {
          const postDetectWord = session.wakeWordPostDetectWord;
          const contentText = transcription.trim();
          const combinedText = `${postDetectWord} ${contentText}`.trim();
          voiceConsoleLog(
            `👂 [WakeWord] Post-detect content captured: "${contentText}" → "${combinedText}"`
          );
          if (debugAudioPath) {
            this.appendLearningFrame(session, transcription, debugAudioPath, {
              source: 'wake_word',
              staleAgeMs,
              audioDurationMs,
              speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
            });
            wakeWordFrameLogged = true;
          }
          this.finalizePostDetect(session, postDetectWord, combinedText);
          session.isProcessing = false;
          return;
        }

        const rawText = transcription.trim();
        const wakeWordDetection = await this.resolveWakeWordDetection(
          session,
          rawText,
          combinedAudio,
          'stt'
        );
        const text = wakeWordDetection.text;

        // Update rolling buffer
        this.updateRollingTextBuffer(session, text);

        if (wakeWordDetection.detected && wakeWordDetection.matchedWord) {
          // Wake word detected - trigger the handler.
          this.triggerWakeWordDetection(
            session,
            wakeWordDetection.matchedWord,
            text,
            wakeWordDetection.matchIndex
          );
          if (debugAudioPath) {
            this.appendLearningFrame(session, rawText, debugAudioPath, {
              source: 'wake_word',
              staleAgeMs,
              audioDurationMs,
              speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
            });
            wakeWordFrameLogged = true;
          }
          session.isProcessing = false;
          return;
        }

        // No wake word detected while awaiting - ignore
        if (session.awaitingWakeWord) {
          if (debugAudioPath) {
            this.appendLearningFrame(session, rawText, debugAudioPath, {
              source: 'wake_word',
              staleAgeMs,
              audioDurationMs,
              speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
            });
            wakeWordFrameLogged = true;
          }
          // Do not return early: we still want to buffer the utterance and emit transcription
          // events so the UI can show what the user said (even though we won't invoke the LLM).
        }
      }

      // ============================================================
      // UTTERANCE BUFFERING: Accumulate segments and check completeness
      // ============================================================
      if (debugAudioPath && !wakeWordFrameLogged) {
        this.appendLearningFrame(session, transcription, debugAudioPath, {
          staleAgeMs,
          audioDurationMs,
          speakers: speakerSegments.length > 0 ? speakerSegments : undefined,
        });
      }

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
      const normalizedPartial = this.normalizeWakeWordText(session, combinedText);
      const inGracePeriod = session.conversationGraceUntil > Date.now();
      const displayOnlyWhileAwaitingWakeWord = session.awaitingWakeWord && !inGracePeriod;
      if (!displayOnlyWhileAwaitingWakeWord || EMIT_AWAITING_WAKE_WORD_TRANSCRIPTS) {
        this.sendJson(session.ws, {
          type: 'transcription_partial',
          text: normalizedPartial,
          completeness,
          segmentCount: session.utteranceBuffer.length,
          // While awaiting the wake word (outside the grace period), partials are display-only.
          // The ChatDialog uses partials for "early commit" sending, so marking these as resolved
          // (and having the client treat them as such) prevents background speech from being sent.
          ...(displayOnlyWhileAwaitingWakeWord
            ? { intentResolved: true, reason: 'awaiting_wake_word' }
            : {}),
          timestamp: Date.now(),
        });
      }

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
  private handleDisconnect(
    session: VoiceSession,
    details?: { source?: 'close' | 'error'; code?: number; reason?: string }
  ): void {
    // Idempotency: close + error can both fire; only clean up once.
    if (!this.sessions.has(session.id)) {
      return;
    }

    const closeSource = details?.source ?? 'close';
    const closeCode = typeof details?.code === 'number' ? details.code : null;
    const closeReason =
      typeof details?.reason === 'string' && details.reason.trim().length > 0
        ? details.reason.trim()
        : null;
    const chatSessionId =
      (typeof session.config.activeSessionId === 'string' && session.config.activeSessionId) ||
      (typeof session.config.sessionId === 'string' && session.config.sessionId) ||
      'unknown';
    const remainingSessions = this.sessions.size - 1;
    console.log(
      `🎤 [VoiceWS] Disconnected: ${session.id} source=${closeSource} code=${closeCode ?? 'n/a'} reason=${closeReason ?? 'n/a'} chatSession=${chatSessionId} (${remainingSessions} sessions remaining)`
    );
    voiceConsoleLog(
      `🎤 [VoiceWS] Disconnected wsSession=${session.id} source=${closeSource} code=${closeCode ?? 'n/a'} reason=${closeReason ?? 'n/a'} chatSession=${chatSessionId}`
    );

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
    session.preSpeechBuffer = [];
    session.wakeWordAudioBuffer = [];
    session.wakeWordRollingBuffer = [];
    session.wakeWordRollingBytes = 0;
    session.ttsBuffer = '';

    this.sessions.delete(session.id);
    if (session.connectionKey) {
      const mapped = this.connectionKeyIndex.get(session.connectionKey);
      if (mapped === session.id) {
        this.connectionKeyIndex.delete(session.connectionKey);
      }
    }
    if (session.config.sessionId) {
      const mapped = this.chatSessionIndex.get(session.config.sessionId);
      if (mapped === session.id) {
        this.chatSessionIndex.delete(session.config.sessionId);
      }
      if (this.activeTtsStreams.has(session.config.sessionId)) {
        this.activeTtsStreams.delete(session.config.sessionId);
      }
      // Clean up TTS session
      voiceTTSService.removeSession(session.config.sessionId);
    }
    if (session.activeChatSessionId) {
      const mapped = this.chatSessionIndex.get(session.activeChatSessionId);
      if (mapped === session.id) {
        this.chatSessionIndex.delete(session.activeChatSessionId);
      }
    }
  }

  /**
   * Send JSON message to client
   */
  private sendJson(ws: WebSocket, data: any): void {
    if (ws.readyState === WebSocket.OPEN) {
      let payload = data;
      if (data && typeof data === 'object' && !Array.isArray(data) && data.sessionId == null) {
        const session = Array.from(this.sessions.values()).find(item => item.ws === ws);
        const fallbackSessionId =
          (typeof session?.activeChatSessionId === 'string' &&
          session.activeChatSessionId.trim().length > 0
            ? session.activeChatSessionId.trim()
            : null) ??
          (typeof session?.config.activeSessionId === 'string' &&
          session.config.activeSessionId.trim().length > 0
            ? session.config.activeSessionId.trim()
            : null) ??
          (typeof session?.config.sessionId === 'string' &&
          session.config.sessionId.trim().length > 0
            ? session.config.sessionId.trim()
            : null);
        if (fallbackSessionId) {
          payload = { ...data, sessionId: fallbackSessionId };
        }
      }
      const channel = this.voiceChannels.get(ws);
      if (channel) {
        void channel.sealJson(payload).then(wire => { if (ws.readyState === WebSocket.OPEN) ws.send(wire); })
          .catch(() => ws.close(4402, 'Voice message encryption failed'));
      } else {
        ws.send(JSON.stringify(payload));
      }
    }
  }

  private sendAudio(session: VoiceSession, audio: Buffer): void {
    const channel = this.voiceChannels.get(session.ws);
    if (channel) {
      void channel.sealAudio(audio).then(wire => {
        if (session.ws.readyState === WebSocket.OPEN) session.ws.send(wire);
      }).catch(() => session.ws.close(4402, 'Voice audio encryption failed'));
    } else if (!session.e2eEnabled) {
      session.ws.send(audio);
    } else {
      session.ws.close(4402, 'Voice channel unavailable');
    }
  }

  private closeVoiceSocket(ws: WebSocket, code: number, reason: string): void {
    const channel = this.voiceChannels.get(ws);
    if (!channel) { ws.close(code, reason); return; }
    void channel.closeSend().then(wire => {
      if (ws.readyState === WebSocket.OPEN) ws.send(wire);
      ws.close(code, reason);
    }).catch(() => ws.close(4402, 'Voice channel completion failed'));
  }

  private clearProviderSubscription(session: VoiceSession): void {
    if (session.activeStreamId && session.streamSubscriber) {
      removeSubscriber(session.activeStreamId, session.streamSubscriber);
    }
    session.activeStreamId = undefined;
    session.streamSubscriber = undefined;
    session.ttsBuffer = '';
    session.ttsQueue = [];
    session.finalMessageSpoken = false;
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

  /**
   * Queue a TTS segment from streaming LLM response.
   * Delegates to centralized voiceTTSService for consistent voice handling.
   */
  private queueTTSSegment(session: VoiceSession, segment: string): void {
    const cleaned = segment.trim();
    if (!cleaned) {
      return;
    }

    const ttsSessionId =
      (typeof session.activeChatSessionId === 'string' &&
      session.activeChatSessionId.trim().length > 0
        ? session.activeChatSessionId.trim()
        : null) ??
      (typeof session.config.activeSessionId === 'string' &&
      session.config.activeSessionId.trim().length > 0
        ? session.config.activeSessionId.trim()
        : null) ??
      (typeof session.config.sessionId === 'string' && session.config.sessionId.trim().length > 0
        ? session.config.sessionId.trim()
        : null);
    if (!ttsSessionId) {
      return;
    }

    this.ensureTtsRouting(session, ttsSessionId);

    // Delegate to centralized TTS service
    // Config is stored per session in voiceTTSService, so no need to pass it
    voiceLog(`🔊 [VoiceWS] TTS queued via service: "${cleaned.slice(0, 50)}..."`);
    void voiceTTSService.queueSpeech(ttsSessionId, cleaned);
  }

  // ─── Consolidated Speech Queue ─────────────────────────────────────────────
  // All TTS goes through this queue for proper ordering (tool_reason before speech)

  /**
   * Queue speech for TTS playback. Returns a promise that resolves when the speech is complete.
   */
  public queueSpeech(
    chatSessionId: string,
    text: string,
    intent: 'speak' | 'reply' | 'approval' | 'filler' | 'progress' = 'progress'
  ): Promise<void> {
    // Conversation actions and brief automatic fillers may produce audio.
    // Ordinary tool progress, errors and reasoning remain visible in chat.
    if (intent === 'progress') return Promise.resolve();
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      voiceConsoleLog(
        `🗣️ [VoiceWS] queueSpeech SKIPPED: no voiceSessionId for chatSessionId=${chatSessionId}`
      );
      return Promise.resolve(); // No voice session, skip silently
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      voiceConsoleLog(
        `🗣️ [VoiceWS] queueSpeech SKIPPED: no session or ws not open for voiceSessionId=${voiceSessionId}`
      );
      return Promise.resolve();
    }

    this.ensureTtsRouting(session, chatSessionId);

    // Track when TTS was queued (used to skip redundant tool reasons)
    session.lastTtsQueuedAt = Date.now();

    // Delegate to voiceTTSService - config is stored per session
    voiceLog(`🗣️ [VoiceWS] Queued speech: "${text.slice(0, 50)}..."`);
    voiceConsoleLog(
      `🗣️ [VoiceWS] queueSpeech delegating to TTS service: "${text.slice(0, 50)}..."`
    );
    return voiceTTSService.queueSpeech(chatSessionId, text);
  }

  /**
   * Check if a voice session exists for a chat session.
   */
  public hasVoiceSession(chatSessionId: string): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) return false;
    const session = this.sessions.get(voiceSessionId);
    return !!session && session.ws.readyState === WebSocket.OPEN;
  }

  /**
   * Send text immediately to a voice session's dialog.
   * Used for 1:1 sync between speech and displayed text - shows exactly what's being spoken.
   */
  public sendTextToDialog(chatSessionId: string, text: string): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) return false;
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) return false;

    // Track current TTS text for echo detection
    session.currentTTSText = text;

    // Use 'speak_text' type for 1:1 sync - replaces dialog text with current sentence being spoken
    this.sendJson(session.ws, { type: 'speak_text', text, spoken: true, timestamp: Date.now() });
    return true;
  }

  /**
   * Clear the speech queue (e.g., on barge-in or session stop).
   */
  private clearSpeechQueue(session: VoiceSession): void {
    const chatSessionId = session.config.sessionId;
    if (chatSessionId) {
      voiceTTSService.clearQueue(chatSessionId);
    }
  }

  private async waitForStreamRegistration(
    streamId: string,
    sessionId: string,
    timeoutMs: number = 8000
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
    voiceLog(
      `⚠️ [VoiceWS] waitForStreamRegistration timed out after ${timeoutMs}ms for session ${sessionId}`
    );
    return null;
  }

  /**
   * Get filler phrases for an agent.
   * Falls back to root-agent default phrases when unset.
   */
  private async getFillerPhrases(agentId: string): Promise<string[]> {
    try {
      const AgentManagementService = container.resolve('AgentManagementService') as {
        getAgent: (id: string) => Promise<{ fillerPhrases?: string[] } | null>;
      };
      const agent = await AgentManagementService.getAgent(agentId);
      const configured = Array.isArray(agent?.fillerPhrases)
        ? agent.fillerPhrases
            .filter((phrase): phrase is string => typeof phrase === 'string')
            .map(phrase => phrase.trim())
            .filter(phrase => phrase.length > 0)
        : [];
      return configured.length > 0 ? configured : ROOT_AGENT_FILLER_PHRASES;
    } catch (error) {
      voiceLog(`⚠️ [VoiceWS] Failed to get agent filler phrases: ${error}`);
    }
    return ROOT_AGENT_FILLER_PHRASES;
  }

  private async resolveSessionChatProvider(
    agentId: string,
    chatSessionId: string
  ): Promise<string | null> {
    try {
      const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
      const sessionPath = storageManager.getFullFilePath(['sessions', chatSessionId], {
        ensureParent: false,
      });
      const configPath = path.join(sessionPath, 'session-config.json');
      if (!fs.existsSync(configPath)) {
        return null;
      }
      const raw = await fs.promises.readFile(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as {
        provider?: string;
        providerSettings?: { chatProvider?: string };
      };
      const provider =
        typeof parsed.providerSettings?.chatProvider === 'string'
          ? parsed.providerSettings.chatProvider
          : typeof parsed.provider === 'string'
            ? parsed.provider
            : null;
      return provider?.trim().toLowerCase() || null;
    } catch (error) {
      voiceLog(`⚠️ [VoiceWS] Failed to resolve session chat provider: ${error}`);
      return null;
    }
  }

  private async shouldUseVoiceFiller(agentId: string, chatSessionId: string): Promise<boolean> {
    const provider = await this.resolveSessionChatProvider(agentId, chatSessionId);
    if (provider?.includes('gemini')) {
      return false;
    }
    // Called once before a new invocation starts. Previous-turn assistant
    // messages must not suppress this turn's short spoken acknowledgement.
    return true;
  }

  /**
   * Get queued message phrases for an agent - used when user sends a message while session is active.
   */
  private async getQueuedMessagePhrases(agentId: string): Promise<string[]> {
    try {
      const AgentManagementService = container.resolve('AgentManagementService') as {
        getAgent: (id: string) => Promise<{ queuedMessagePhrases?: string[] } | null>;
      };
      const agent = await AgentManagementService.getAgent(agentId);
      if (agent?.queuedMessagePhrases && agent.queuedMessagePhrases.length > 0) {
        return agent.queuedMessagePhrases;
      }
    } catch (error) {
      voiceLog(`⚠️ [VoiceWS] Failed to get agent queued message phrases: ${error}`);
    }
    // Fall back to root agent queued message phrases
    return ROOT_AGENT_QUEUED_MESSAGE_PHRASES;
  }

  /**
   * Speak a filler phrase via TTS - uses the consolidated speech queue.
   * Filler has highest priority (0) so it plays before tool_reason and speech.
   */
  private async speakFiller(
    session: VoiceSession,
    text: string,
    _language: string,
    intent: 'approval' | 'filler' = 'filler'
  ): Promise<void> {
    const chatSessionId = session.config.sessionId;

    voiceConsoleLog(`🗣️ [VoiceWS] speakFiller called: "${text}", sessionId=${chatSessionId}`);

    if (!chatSessionId || session.ws.readyState !== WebSocket.OPEN) {
      voiceConsoleLog(`🗣️ [VoiceWS] speakFiller SKIPPED: no sessionId or ws not open`);
      return;
    }

    // Use the consolidated speech queue - filler has highest priority
    // This prevents race conditions with tool_reason and speech TTS
    void this.queueSpeech(chatSessionId, text, intent);
  }

  private sanitizeToolReasonForVoice(reason?: string | null): string | null {
    if (typeof reason !== 'string') {
      return null;
    }
    const trimmed = reason.trim();
    if (!trimmed) {
      return null;
    }
    const prefixMatch = trimmed.match(/^(ui|mcp|mcp-sse|remote):\s*/i);
    if (prefixMatch) {
      const stripped = trimmed.slice(prefixMatch[0].length).trim();
      const strippedCompositeIndex = stripped.indexOf(' | ');
      if (strippedCompositeIndex > 0) {
        const parentOnly = stripped.slice(0, strippedCompositeIndex).trim();
        return parentOnly || stripped || trimmed;
      }
      return stripped || trimmed;
    }
    const compositeIndex = trimmed.indexOf(' | ');
    if (compositeIndex > 0) {
      const parentOnly = trimmed.slice(0, compositeIndex).trim();
      return parentOnly || trimmed;
    }
    return trimmed;
  }

  private buildApprovalReasonFallback(
    toolName: string | undefined,
    toolArgs?: Record<string, unknown> | null
  ): string | null {
    const normalized = (toolName || '').toLowerCase();
    const action = typeof toolArgs?.action === 'string' ? toolArgs.action.toLowerCase() : '';

    if (normalized === 'p1_codex_browser' || normalized === 'p1_browser' || normalized.startsWith('p1_browser')) {
      const url = typeof toolArgs?.url === 'string' ? toolArgs.url.trim() : '';
      if (action === 'navigate' && url) {
        try {
          const host = new URL(url).host;
          return host ? `Open ${host}` : 'Open a web page';
        } catch {
          return 'Open a web page';
        }
      }
      if (action === 'execute_javascript') {
        return 'Read the current page';
      }
      return action ? `Use the browser (${action.replace(/_/g, ' ')})` : 'Use the browser';
    }

    if (normalized === 'p1_terminal' || normalized.startsWith('p1_terminal')) {
      const rawCommand = typeof toolArgs?.command === 'string' ? toolArgs.command.trim() : '';
      const rawText = typeof toolArgs?.text === 'string' ? toolArgs.text.trim() : '';
      const command = rawCommand || rawText;
      if (command) {
        const firstLine = command.split('\n')[0]?.trim() ?? '';
        // Extract the executable name for a human-readable description
        const exe = firstLine.split(/\s/)[0]?.replace(/^.*\//, '') ?? '';
        const exeLower = exe.toLowerCase();
        const friendlyCmd: Record<string, string> = {
          python: 'a Python command',
          python3: 'a Python command',
          pip: 'a pip command',
          pip3: 'a pip command',
          node: 'a Node command',
          npm: 'an npm command',
          npx: 'an npx command',
          pnpm: 'a pnpm command',
          yarn: 'a yarn command',
          bun: 'a Bun command',
          git: 'a git command',
          gh: 'a GitHub CLI command',
          docker: 'a Docker command',
          'docker-compose': 'a Docker Compose command',
          brew: 'a Homebrew command',
          apt: 'an apt command',
          'apt-get': 'an apt command',
          cargo: 'a Cargo command',
          rustup: 'a Rust command',
          go: 'a Go command',
          make: 'a build command',
          cmake: 'a build command',
          ls: 'list directory contents',
          cat: 'read a file',
          rm: 'delete a file',
          mv: 'move a file',
          cp: 'copy a file',
          mkdir: 'create a directory',
          curl: 'a network request',
          wget: 'a download',
          ssh: 'an SSH connection',
          kubectl: 'a Kubernetes command',
          terraform: 'a Terraform command',
          aws: 'an AWS command',
          gcloud: 'a Google Cloud command',
        };
        const friendly = friendlyCmd[exeLower];
        if (friendly) {
          // Some are already noun phrases (e.g. "list directory contents")
          const startsWithVerb = /^(list|read|delete|move|copy|create)/.test(friendly);
          return startsWithVerb
            ? friendly.charAt(0).toUpperCase() + friendly.slice(1)
            : `Run ${friendly}`;
        }
        // Unknown executable — use generic description
        return 'Run a terminal command';
      }
      if (action === 'open') return 'Open a terminal';
      if (action === 'type') return 'Run a terminal command';
      return 'Use the terminal';
    }

    if (normalized === 'p1_file' || normalized.startsWith('p1_file')) {
      if (action === 'view' || action === 'read') return 'Read a file';
      if (
        action === 'write' ||
        action === 'update' ||
        action === 'patch' ||
        action === 'append' ||
        action === 'revert'
      )
        return 'Save a file';
      if (action === 'delete') return 'Delete a file';
      return 'Work with files';
    }

    if (normalized === 'p1_codex_computer' || normalized === 'p1_desktop' || normalized.startsWith('p1_desktop')) {
      const appName = typeof toolArgs?.appName === 'string' ? toolArgs.appName.trim() : '';
      if ((action === 'focus' || action === 'open') && appName) return `Open ${appName}`;
      if (action === 'focus') return 'Switch to an app';
      if (action === 'open') return 'Open an app';
      if (action === 'click') return 'Click on the screen';
      if (action === 'type') return 'Type on the screen';
      if (action === 'scroll') return 'Scroll on the screen';
      if (action === 'drag') return 'Drag on the screen';
      if (action === 'close') return 'Close a window';
      if (action === 'select_menu') return 'Select a menu item';
      if (action === 'start_recording') return 'Start screen recording';
      if (action === 'stop_recording') return 'Stop screen recording';
      return 'Work on the desktop';
    }

    if (normalized === 'p1_system' || normalized.startsWith('p1_system')) {
      if (action === 'respond_to_user') return 'Wrap up the response';
      return 'Use system tools';
    }

    return null;
  }

  private hasValidAvatarSpeakArgs(args?: Record<string, unknown>): boolean {
    if (!args || args.action !== 'speak') {
      return false;
    }
    const speakText = typeof args.text === 'string' ? args.text.trim() : '';
    return speakText.length > 0;
  }

  private shouldSkipAvatarSpeakRetry(session: VoiceSession, speakText: string): boolean {
    const normalizedSpeak = normalizeSpokenText(speakText);
    if (!normalizedSpeak) {
      return false;
    }
    const lastSpeakAt = session.lastAvatarSpeakAt ?? 0;
    const elapsed = Date.now() - lastSpeakAt;
    const previousSpeak = session.lastAvatarSpeakText ?? '';
    const normalizedPreviousSpeak = normalizeSpokenText(previousSpeak);
    if (normalizedPreviousSpeak.length > 0 && normalizedPreviousSpeak === normalizedSpeak) {
      return elapsed <= 8000;
    }
    return false;
  }

  private buildSessionEventDedupeSignature(event: Record<string, unknown>): string | null {
    const type = typeof event.type === 'string' ? event.type : '';
    if (!type || !VOICE_EVENT_DEDUPE_TYPES.has(type)) {
      return null;
    }
    const data =
      event.data && typeof event.data === 'object' ? (event.data as Record<string, unknown>) : {};
    const message =
      event.message && typeof event.message === 'object'
        ? (event.message as Record<string, unknown>)
        : {};
    const eventTimestamp =
      typeof event.timestamp === 'number' || typeof event.timestamp === 'string'
        ? String(event.timestamp)
        : '';
    const dataTimestamp =
      typeof data.timestamp === 'number' || typeof data.timestamp === 'string'
        ? String(data.timestamp)
        : '';
    const executionId = typeof data.id === 'string' ? data.id : '';
    const toolName =
      typeof data.toolName === 'string'
        ? data.toolName
        : typeof data.name === 'string'
          ? data.name
          : '';
    const status =
      typeof data.status === 'string'
        ? data.status
        : data.isExecuting === true
          ? 'running'
          : data.isExecuting === false
            ? 'done'
            : '';
    const reason = typeof event.reason === 'string' ? event.reason : '';
    const delta =
      typeof event.delta === 'string' && type === 'text_delta' ? event.delta.slice(0, 160) : '';
    const messageContent = typeof message.content === 'string' ? message.content.slice(0, 160) : '';
    return [
      type,
      eventTimestamp || dataTimestamp,
      executionId,
      toolName,
      status,
      reason,
      delta,
      messageContent,
    ]
      .filter(Boolean)
      .join('|');
  }

  private shouldSkipDuplicateSessionEvent(
    dedupeMap: Map<string, number>,
    event: Record<string, unknown>,
    context: string
  ): boolean {
    const signature = this.buildSessionEventDedupeSignature(event);
    if (!signature) {
      return false;
    }
    const now = Date.now();
    const seenAt = dedupeMap.get(signature);
    if (seenAt && now - seenAt < VOICE_EVENT_DEDUPE_WINDOW_MS) {
      voiceLog(`🧹 [VoiceWS] ${context}: duplicate skipped`);
      return true;
    }
    dedupeMap.set(signature, now);
    if (dedupeMap.size > VOICE_EVENT_DEDUPE_MAX_ENTRIES) {
      for (const [key, timestamp] of dedupeMap.entries()) {
        if (now - timestamp > VOICE_EVENT_DEDUPE_WINDOW_MS) {
          dedupeMap.delete(key);
        }
      }
      if (dedupeMap.size > VOICE_EVENT_DEDUPE_MAX_ENTRIES) {
        const oldestKey = dedupeMap.keys().next().value as string | undefined;
        if (oldestKey) {
          dedupeMap.delete(oldestKey);
        }
      }
    }
    return false;
  }

  private resolveSessionAssetPath(
    assetPath: string,
    agentId: string,
    sessionId: string
  ): string | null {
    const trimmed = assetPath.trim();
    if (!trimmed) {
      return null;
    }
    if (isAnySessionAssetUri(trimmed)) {
      const stripped = stripAnySessionAssetScheme(trimmed);
      if (stripped) {
        const match = stripped.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
        if (match) {
          const [, resolvedAgentId, resolvedSessionId, rest] = match;
          return path.join(
            PathManager.getUserDataPath(),
            'agents',
            resolvedAgentId,
            'sessions',
            resolvedSessionId,
            rest
          );
        }
      }
    }

    const sessionAssetsPrefix = `/session-assets/sessions/${sessionId}/`;
    if (trimmed.startsWith(sessionAssetsPrefix)) {
      const rest = trimmed.slice(sessionAssetsPrefix.length);
      return path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId,
        rest
      );
    }

    if (path.isAbsolute(trimmed)) {
      return trimmed;
    }

    return null;
  }

  private resolveLatestVisualAttachment(
    agentId: string,
    sessionId: string
  ): { path: string; mimeType: string } | null {
    let liveStreamController: LiveStreamControllerService;
    try {
      liveStreamController = container.resolve(LiveStreamControllerService);
    } catch {
      return null;
    }

    const streamState = liveStreamController.getStreamState(agentId, sessionId);
    let latest: { path: string; timestamp: number } | null = null;

    for (const entry of Object.values(streamState)) {
      const frames = (entry as { frames?: unknown })?.frames;
      if (!Array.isArray(frames)) {
        continue;
      }
      for (let i = frames.length - 1; i >= 0; i -= 1) {
        const frame = frames[i] as { type?: string; path?: string; timestamp?: number };
        if (frame?.type === 'visual' && typeof frame.path === 'string') {
          const fallbackTimestamp =
            typeof (entry as { updatedAt?: number }).updatedAt === 'number'
              ? (entry as { updatedAt?: number }).updatedAt!
              : 0;
          const timestamp =
            typeof frame.timestamp === 'number' ? frame.timestamp : fallbackTimestamp;
          if (!latest || timestamp > latest.timestamp) {
            latest = { path: frame.path, timestamp };
          }
          break;
        }
      }
    }

    if (!latest) {
      return null;
    }

    const localPath = this.resolveSessionAssetPath(latest.path, agentId, sessionId);
    if (!localPath || !fs.existsSync(localPath)) {
      return null;
    }

    return {
      path: localPath,
      mimeType: inferMimeTypeFromPath(localPath) ?? 'image/png',
    };
  }

  private pickRandom<T>(options: T[]): T {
    return options[Math.floor(Math.random() * options.length)];
  }

  private buildQueuedAck(): string {
    const variants = [
      'Got it, adding that now.',
      'Okay, I will include that.',
      'Understood. I will add it in.',
      'Got it. I will keep that in mind.',
      'Noted. I will add that to the request.',
      'Thanks, adding that now.',
    ];
    return this.pickRandom(variants);
  }

  private shouldForceLiveAudioCaptureFlow(text: string): boolean {
    const normalized = text.trim().toLowerCase();
    if (!normalized) {
      return false;
    }
    if (/\bstop recording\b/.test(normalized)) {
      return false;
    }
    if (
      /\/session-assets\/|aglit-ai(?:-dev)?:\/\/|\.wav\b|\.mp3\b|\.m4a\b|\.flac\b|audioPath\b/.test(
        normalized
      )
    ) {
      return false;
    }

    const refersToAmbiguousAudio =
      /\b(this audio|that audio|this song|that song|my humming|my recording|the recording)\b/.test(
        normalized
      );
    const asksForAudioUse =
      /\b(make|turn|remix|version|convert|use|listen|edm|song|beat|melody)\b/.test(normalized);

    return refersToAmbiguousAudio && asksForAudioUse;
  }

  private buildVoiceInvocationQuery(text: string): string {
    const trimmed = text.trim();
    if (!this.shouldForceLiveAudioCaptureFlow(trimmed)) {
      return trimmed;
    }

    return (
      `[INSTRUCTIONS]\n` +
      `The user is referring to ambiguous live audio (for example "this audio" / "this song").\n` +
      `After the required initial avatar acknowledgement, you MUST run this exact flow before using prior clips:\n` +
      `1) Call p1_system action="start_audio_recording" (captureMicrophoneAudio=true, captureSpeakerAudio=false).\n` +
      `2) Call p1_system action="request_clarification" and ask the user to perform/play the audio now and say "stop recording" when done.\n` +
      `3) When the user's reply resumes the session and indicates stop recording, call p1_system action="end_audio_recording".\n` +
      `4) Use that newly recorded outputPath/sessionAssetUri as the source audio and continue.\n` +
      `Do NOT choose older speech clips as the primary source unless the user explicitly asks.\n\n` +
      `[USER MESSAGE] ${trimmed}`
    );
  }

  private async admitVoiceRequest(session: VoiceSession, text: string, agentId: string | undefined, chatSessionId: string): Promise<boolean> {
    if (!agentId) return false;
    const input = session.acceptedAudioInput;
    if (input && (input.agentId !== agentId || input.sessionId !== chatSessionId))
      throw new Error('Authorized audio input route changed');
    // A tool's signed agent sender does not become a human through the voice bridge.
    if (input?.author?.kind === 'agent' && !(input.localSdkOperator === true && input.author.id === 'local-sdk-operator')) return false;
    const sender = input?.author ?? createAuthenticatedUserAuthor(session.authenticatedSenderEmail) ??
      (session.authenticatedLocalSdkOperator ? { kind: 'agent' as const, id: 'local-sdk-operator', role: 'operator', displayName: 'Local SDK operator' } : { kind: 'unknown' as const });
    const spokenRequest = voiceWakeWordService.stripWakeWordPrefix(text, session.wakeWords) || text;
    if (isReplayRequest(spokenRequest) || !await container.resolve(ChatAideAdmissionService).willControl(agentId, chatSessionId)) return false;
    const messageId = `voice:${session.id}:${randomUUID()}`;
    const clip = session.lastUserAudioAttachment;
    const scopedClip = clip && clip.agentId === agentId && clip.sessionId === chatSessionId &&
      Date.now() - clip.capturedAt < 30000 && this.normalizeWakeWordText(session, text) === clip.transcription;
    // A clip is consumed by its own accepted utterance, never by a later route.
    session.lastUserAudioAttachment = undefined;
    const admission = await container.resolve(ChatAideAdmissionService).accept({
      agentId, sessionId: chatSessionId, messageId, message: spokenRequest,
      attachments: isChatControlTurn(spokenRequest) ? [] : input ? [{ type: 'audio', path: input.path }]
        : scopedClip ? [{ type: 'audio', path: clip.path }] : [],
      sender, ...(sender.kind === 'user' && sender.id ? { requestedByEmail: sender.id } : {}),
    });
    if (!admission) return false;
    await container.resolve(ChatHistoryService).logUserMessage(chatSessionId, agentId, {
      content: text, timestamp: new Date(), metadata: { messageId, source: 'voice_user_message', author: sender.kind === 'unknown' ? undefined : sender },
    });
    container.resolve(ChatAideAdmissionService).attachStream(admission, agentId);
    this.ensureTtsRouting(session, chatSessionId);
    this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
    this.sendJson(session.ws, { type: 'llm_chunk', text: admission.message, timestamp: Date.now() });
    return true;
  }

  private async startServerSideInvocation(
    session: VoiceSession,
    text: string,
    agentId: string,
    chatSessionId: string
  ): Promise<boolean> {
    const invocationStartTime = Date.now();
    voiceLog(`⏱️ [VoiceWS] startServerSideInvocation BEGIN: "${text.slice(0, 50)}..."`);

    if (!text || !text.trim()) {
      return false;
    }

    if (await this.admitVoiceRequest(session, text, agentId, chatSessionId)) return true;

    const invocationQuery = this.buildVoiceInvocationQuery(text);

    if (this.invocationInFlight.has(chatSessionId)) {
      voiceLog(
        `⏱️ [VoiceWS] startServerSideInvocation skipped: already in flight for ${chatSessionId}`
      );
      return false;
    }

    // Include hidden sessions (prewarm sessions have hiddenUntilUserMessage: true)
    // so we can queue messages to them via PendingUserMessageService
    const existing = getActiveProviderInvocations(true).find(
      entry => entry.sessionId === chatSessionId && entry.status === 'active'
    );
    if (existing) {
      try {
        const pendingService = container.resolve(PendingUserMessageService);
        const deliveredToWaiter = pendingService.tryDeliverToWaiter(chatSessionId, invocationQuery);
        if (deliveredToWaiter) {
          await this.clearPrewarmAwaitingState(
            chatSessionId,
            agentId,
            'start_server_side_invocation_waiter_delivery'
          );
          setSessionHiddenUntilUserMessage(chatSessionId, false);
          voiceLog(
            `⏱️ [VoiceWS] Delivered follow-up message directly to waiter for active session ${chatSessionId}`
          );
          return true;
        }

        if (existing.prewarm === true) {
          // Queue a follow-up while the prewarmed provider is still registering.
          pendingService.queue(chatSessionId, invocationQuery);
          await this.clearPrewarmAwaitingState(
            chatSessionId,
            agentId,
            'start_server_side_invocation_prewarm_queue'
          );
          setSessionHiddenUntilUserMessage(chatSessionId, false);
          voiceLog(`⏱️ [VoiceWS] Queued follow-up message for prewarm session ${chatSessionId}`);
          return true;
        }

        const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
        const sessionPath = storageManager.getFullFilePath(['sessions', chatSessionId], {
          ensureParent: false,
        });
        const configPath = path.join(sessionPath, 'session-config.json');
        if (fs.existsSync(configPath)) {
          const rawConfig = fs.readFileSync(configPath, 'utf-8');
          const parsedConfig = JSON.parse(rawConfig) as { awaitingUserMessage?: boolean };
          if (parsedConfig.awaitingUserMessage === true) {
            pendingService.queue(chatSessionId, invocationQuery);
            await updateSessionPrewarmState(sessionPath, {
              hiddenUntilUserMessage: false,
              awaitingUserMessage: false,
              context: null,
            });
            setSessionHiddenUntilUserMessage(chatSessionId, false);
            voiceLog(`⏱️ [VoiceWS] Queued follow-up message for awaiting session ${chatSessionId}`);
            return true;
          }
        }
      } catch (error) {
        voiceLog(`⚠️ [VoiceWS] Failed to queue follow-up for ${chatSessionId}: ${error}`);
      }

      this.sendJson(session.ws, {
        type: 'warning',
        message: 'Session already active; skipping server-side voice invocation.',
        timestamp: Date.now(),
      });
      return false;
    }

    await this.clearPrewarmAwaitingState(chatSessionId, agentId, 'start_server_side_invocation');
    this.invocationInFlight.add(chatSessionId);
    this.ensureTtsRouting(session, chatSessionId);

    try {
      // Optionally send a filler phrase to reduce perceived latency (if agent has filler phrases configured)
      // The filler is both shown in dialog (llm_chunk) and spoken (TTS)
      const canUseFiller = await this.shouldUseVoiceFiller(agentId, chatSessionId);
      const fillerPhrases = canUseFiller ? await this.getFillerPhrases(agentId) : [];
      if (fillerPhrases.length > 0) {
        const filler = fillerPhrases[Math.floor(Math.random() * fillerPhrases.length)];
        voiceConsoleLog(
          `🗣️ [VoiceWS] FILLER: Sending "${filler}" (${fillerPhrases.length} phrases available)`
        );
        voiceLog(`🗣️ [VoiceWS] FILLER: Sending "${filler}"`);

        // Send filler to dialog immediately (strip action markers for display)
        const fillerDisplay = stripNamespaceMarkers(filler);
        this.sendJson(session.ws, { type: 'llm_start', timestamp: Date.now() });
        this.sendJson(session.ws, {
          type: 'llm_chunk',
          text: fillerDisplay,
          spoken: true,
          timestamp: Date.now(),
        });
        voiceConsoleLog(`🗣️ [VoiceWS] FILLER: Sent llm_start and llm_chunk to client`);

        // Generate and stream filler TTS in background (don't await - let invocation proceed)
        // NOTE: speakFiller is called but not awaited - TTS plays while invocation proceeds
        const fillerPromise = this.speakFiller(session, filler, session.config.language || 'en');
        fillerPromise.catch(err => console.error(`🗣️ [VoiceWS] FILLER TTS error:`, err));
      } else {
        voiceLog(
          canUseFiller
            ? `🗣️ [VoiceWS] FILLER: No filler phrases configured, skipping`
            : `🗣️ [VoiceWS] FILLER: disabled for Gemini provider session`
        );
      }

      // Session is created lazily by invokeSession when the first message is sent
      // No explicit session creation needed - the session ID is just an identifier

      this.clearProviderSubscription(session);

      const streamId = `voice-${chatSessionId}-${Date.now()}`;
      const ws = session.ws;
      let llmStarted = false;
      let llmCompleted = false;
      let providerErrorHandled = false;
      // Track tool executions that have already had TTS queued to prevent duplicates
      const ttsQueuedForExecution = new Set<string>();
      const streamEventDedupes = new Map<string, number>();
      const streamToolEventDedupes = new Map<string, number>();
      const TOOL_EVENT_DEDUPE_WINDOW_MS = 10_000;
      const isDuplicateStreamToolEvent = (executionId?: string): boolean => {
        if (!executionId) return false;
        const now = Date.now();
        const lastSeen = streamToolEventDedupes.get(executionId);
        if (lastSeen && now - lastSeen < TOOL_EVENT_DEDUPE_WINDOW_MS) {
          return true;
        }
        streamToolEventDedupes.set(executionId, now);
        for (const [id, seenAt] of streamToolEventDedupes.entries()) {
          if (now - seenAt > TOOL_EVENT_DEDUPE_WINDOW_MS) {
            streamToolEventDedupes.delete(id);
          }
        }
        return false;
      };

      const subscriber = (event: Record<string, unknown>) => {
        if (ws.readyState !== WebSocket.OPEN) {
          return;
        }

        const type = event.type as string | undefined;
        if (
          this.shouldSkipDuplicateSessionEvent(
            streamEventDedupes,
            event,
            `Stream ${type || 'event'}`
          )
        ) {
          return;
        }
        if (type === 'live_stream_event') {
          const liveStreamPayload = event as {
            sessionId?: string;
            agentId?: string;
            event?: unknown;
          };
          if (liveStreamPayload.event) {
            this.sendJson(ws, {
              type: 'live_stream_event',
              sessionId:
                typeof liveStreamPayload.sessionId === 'string' &&
                liveStreamPayload.sessionId.trim().length > 0
                  ? liveStreamPayload.sessionId
                  : chatSessionId,
              agentId:
                typeof liveStreamPayload.agentId === 'string' &&
                liveStreamPayload.agentId.trim().length > 0
                  ? liveStreamPayload.agentId
                  : agentId,
              event: liveStreamPayload.event,
              timestamp: Date.now(),
            });
          }
          return;
        }
        if (type === 'paused_action_created') {
          const { approvalId, approvalMessage } = this.resolvePausedApprovalPrompt(event);
          if (!approvalMessage) {
            return;
          }
          this.emitPendingApprovalPrompt(session, {
            approvalId,
            approvalMessage,
            sourceLabel: 'Stream',
            markLlmStarted: () => {
              llmStarted = true;
            },
          });
          return;
        }
        if (type === 'paused_action_resolved') {
          const { approvalId } = this.resolvePausedApprovalPrompt(event);
          this.clearPendingApproval(session, approvalId);
          return;
        }
        if (type && type.startsWith('tool_')) {
          voiceLog(`⏱️ [VoiceWS] Tool event: ${type} (+${Date.now() - invocationStartTime}ms)`);

          // Extract speak text from avatar speak tool to show in chat dialog
          // This ensures the user sees what the assistant said in voice mode
          const data = event.data as Record<string, unknown> | undefined;
          const toolName = (data?.toolName as string) || (data?.name as string) || '';
          const args = data?.arguments as Record<string, unknown> | undefined;
          const executionId = data?.id as string | undefined;
          const metadata =
            data?.metadata && typeof data.metadata === 'object'
              ? (data.metadata as Record<string, unknown>)
              : null;
          const normalizedApprovalStatus =
            typeof metadata?.approvalStatus === 'string'
              ? metadata.approvalStatus.trim().toLowerCase()
              : '';
          const requiresRuntimeApproval =
            (data as Record<string, unknown> | undefined)?.requiresApproval === true ||
            metadata?.requiresApproval === true;
          const hasApprovalRequest =
            typeof args?.x_aglit_ai_approval_request === 'string' &&
            args.x_aglit_ai_approval_request.trim().length > 0;
          const hasResolvedApprovalStatus =
            normalizedApprovalStatus === 'approved' ||
            normalizedApprovalStatus === 'rejected' ||
            normalizedApprovalStatus === 'not_required';
          const isApprovalPending =
            normalizedApprovalStatus === 'pending' ||
            (!hasResolvedApprovalStatus && (hasApprovalRequest || requiresRuntimeApproval));
          const wasPendingApproval =
            typeof executionId === 'string' &&
            executionId.length > 0 &&
            session.pendingApprovalToolIds?.has(executionId);
          const metadataReason = (() => {
            if (!metadata || typeof metadata !== 'object') {
              return null;
            }
            const candidates = [
              metadata.x_aglit_ai_tool_reason,
              metadata.toolReason,
              metadata.reason,
              metadata.description,
              metadata.note,
            ];
            for (const candidate of candidates) {
              if (typeof candidate === 'string') {
                const sanitized = this.sanitizeToolReasonForVoice(candidate);
                if (sanitized) {
                  return sanitized;
                }
              }
            }
            return null;
          })();
          const explicitToolReason =
            this.sanitizeToolReasonForVoice(
              typeof args?.x_aglit_ai_tool_reason === 'string'
                ? (args.x_aglit_ai_tool_reason as string)
                : undefined
            ) ?? metadataReason;
          const toolReason = explicitToolReason ?? this.buildApprovalReasonFallback(toolName, args);

          const duplicateToolEvent = isDuplicateStreamToolEvent(executionId);

          if (isApprovalPending && (type === 'tool_start' || type === 'tool_started')) {
            if (wasPendingApproval && executionId) {
              voiceLog(`🧹 [VoiceWS] Stream: duplicate approval event skipped: ${executionId}`);
              return;
            }

            const approvalMessage = this.resolveApprovalPromptText({
              args,
              metadata,
              approvalRequest:
                typeof metadata?.approvalRequest === 'string'
                  ? (metadata.approvalRequest as string)
                  : null,
              toolReason: explicitToolReason,
            });
            if (!approvalMessage) {
              voiceLog(`⏸️ [VoiceWS] Stream: approval pending with no tool reason text`);
              return;
            }

            this.emitPendingApprovalPrompt(session, {
              approvalId: executionId ?? null,
              approvalMessage,
              sourceLabel: 'Stream',
              markLlmStarted: () => {
                llmStarted = true;
              },
            });
            return;
          }

          if (
            duplicateToolEvent &&
            type !== 'tool_complete' &&
            type !== 'tool_error' &&
            !isApprovalPending
          ) {
            voiceLog(`🧹 [VoiceWS] Stream: duplicate tool event skipped: ${executionId}`);
            return;
          }

          if (
            (type === 'tool_complete' || type === 'tool_error') &&
            wasPendingApproval &&
            executionId
          ) {
            this.clearPendingApproval(session, executionId);
          }

          const isAvatarSpeakAttempt =
            toolName === 'p1_system' && args?.action === 'speak' && typeof args?.text === 'string';
          const isAvatarSpeak = isAvatarSpeakAttempt && this.hasValidAvatarSpeakArgs(args);
          if (
            isAvatarSpeakAttempt &&
            !isAvatarSpeak &&
            (type === 'tool_start' || type === 'tool_started')
          ) {
            voiceLog(`🗣️ [VoiceWS] Ignoring avatar speak tool_start with incomplete args`);
          }

          if (isAvatarSpeak && (type === 'tool_start' || type === 'tool_started')) {
            const speakText = args?.text as string;
            if (this.shouldSkipAvatarSpeakRetry(session, speakText)) {
              voiceLog(`🗣️ [VoiceWS] Duplicate avatar speak retry skipped`);
              return;
            }
            const ttsKey = executionId || speakText;
            if (ttsQueuedForExecution.has(ttsKey)) {
              voiceLog(`🔊 [VoiceWS] TTS skipped (duplicate): "${speakText.slice(0, 50)}..."`);
              return;
            }
            ttsQueuedForExecution.add(ttsKey);
            voiceLog(`🗣️ [VoiceWS] Avatar speak detected: "${speakText.slice(0, 50)}..."`);
            session.lastAvatarSpeakText = speakText;
            session.lastAvatarSpeakAt = Date.now();

            // Send llm_start immediately (synchronously) to clear any filler text from the UI
            // This prevents "dangling ellipses" from filler phrases like "Let me think about that..."
            if (!llmStarted) {
              llmStarted = true;
              this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
            }

            // Process text: substitute variables (e.g. ${knowledge:currentTime}) then strip markers for display
            // Don't await - send display text async to avoid blocking the event handler
            void substituteVariables(speakText)
              .then(processedText => {
                const displayText = stripNamespaceMarkers(processedText);
                // Send the processed text as llm response so it appears in chat dialog
                this.sendJson(ws, {
                  type: 'llm_chunk',
                  text: displayText,
                  spoken: true,
                  timestamp: Date.now(),
                });
              })
              .catch(err => {
                console.error('[VoiceWS] Error in substituteVariables:', err);
              });

            // Queue TTS synthesis for the speak text (TTS will also process variables).
            // Dedup is handled above so duplicated tool_start/tool_started events don't
            // repeat either speech or dialog text.
            voiceLog(`🔊 [VoiceWS] TTS queued for speak tool: "${speakText.slice(0, 50)}..."`);
            this.queueTTSSegment(session, speakText);
          }

          const isRespondToUserMessage =
            toolName === 'p1_system' &&
            args?.action === 'respond_to_user' &&
            (type === 'tool_start' || type === 'tool_started' || type === 'tool_complete');
          if (isRespondToUserMessage && chatSessionId) {
            const finalMessage = args?.finalMessage;
            if (typeof finalMessage === 'string' && finalMessage.trim().length > 0) {
              if (!session.finalMessageSpoken) {
                const finalMessageWithIdle = `\${action:idle} ${finalMessage}`;
                voiceLog(
                  `🗣️ [VoiceWS] Stream respond_to_user: queueing final message: "${finalMessage.slice(0, 50)}..."`
                );
                void this.queueSpeech(chatSessionId, finalMessageWithIdle, 'reply');
                session.finalMessageSpoken = true;
              } else {
                voiceLog(`🗣️ [VoiceWS] Stream respond_to_user: final message already spoken`);
              }

              if (!llmStarted) {
                llmStarted = true;
                this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
              }
              this.sendJson(ws, {
                type: 'llm_chunk',
                text: finalMessage,
                spoken: true,
                timestamp: Date.now(),
              });
              this.sendJson(ws, {
                type: 'llm_end',
                text: finalMessage,
                timestamp: Date.now(),
              });
              this.startConversationGracePeriod(session);
            }
          }

          // Clear pending text buffer on tool_start (the tool will generate its own output)
          // NOTE: Don't clear queued audio here - let filler phrases play to completion
          // Only barge-in (user interrupt) should stop currently playing audio
          if (type === 'tool_start') {
            session.ttsBuffer = '';
          }
          return;
        }
        if (type === 'message_start') {
          voiceLog(
            `📝 [VoiceWS] message_start: enabling TTS (+${Date.now() - invocationStartTime}ms)`
          );
          if (!llmStarted) {
            llmStarted = true;
            voiceLog(`⏱️ [VoiceWS] LLM FIRST TOKEN: +${Date.now() - invocationStartTime}ms`);
            this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
          }
          session.ttsBuffer = '';
          // NOTE: Do NOT clear ttsQueue or increment ttsGenerationId here!
          // Filler phrases and other queued audio should continue playing to completion.
          // Only barge-in (user interrupt) should stop queued audio.
          return;
        }
        if (type === 'text_delta') {
          const delta = (event as { delta?: string }).delta;
          if (typeof delta === 'string' && delta.length > 0) {
            if (!llmStarted) {
              llmStarted = true;
              this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
            }
            // text_delta = LLM streaming text (tool reasons, thinking) — never spoken.
            // Only explicit isReasoning messages and avatar speak are spoken.
            this.sendJson(ws, {
              type: 'reasoning_text',
              text: delta,
              spoken: false,
              timestamp: Date.now(),
            });
          }
          return;
        }
        if (type === 'message_added') {
          const message = (event as { message?: { content?: string; isReasoning?: boolean } })
            .message;
          if (message?.content) {
            // Only speak explicit reasoning (isReasoning) when speakReasoningEnabled.
            // Regular message text is thinking/tool output — not spoken here.
            const isReasoning = message.isReasoning === true;
            const speakReasoning = isReasoning && session.config.speakReasoningEnabled === true;
            this.sendJson(ws, {
              type: 'reasoning_text',
              text: message.content,
              spoken: speakReasoning,
              timestamp: Date.now(),
            });
            llmCompleted = true;
            // Queue TTS for reasoning messages when speak reasoning is enabled
            if (speakReasoning && chatSessionId) {
              this.queueTTSSegment(session, message.content);
            }
            session.ttsBuffer = '';
            this.startConversationGracePeriod(session);
          }
          return;
        }
        if (
          type === 'provider_error' ||
          type === 'provider_quota_exceeded' ||
          type === 'providerError'
        ) {
          if (providerErrorHandled) {
            return;
          }
          providerErrorHandled = true;
          const payload = event as {
            message?: string;
            provider?: string;
            details?: { isUnexpectedCrash?: boolean };
          };
          const isUnexpectedCrash = payload.details?.isUnexpectedCrash === true;
          const providerLabel =
            typeof payload.provider === 'string' && payload.provider.trim().length > 0
              ? payload.provider.trim()
              : 'Provider';
          const fallbackText =
            type === 'provider_quota_exceeded'
              ? `${providerLabel} hit its usage limits. Try again later or switch providers.`
              : `${providerLabel} encountered an error and stopped responding.`;
          const displayMessage =
            typeof payload.message === 'string' && payload.message.trim().length > 0
              ? payload.message.trim()
              : fallbackText;
          const spokenMessage =
            type === 'provider_quota_exceeded'
              ? `${providerLabel} hit its usage limits. Try again or switch providers.`
              : `${providerLabel} encountered an error. Please try again.`;

          if (!llmStarted) {
            llmStarted = true;
            this.sendJson(ws, { type: 'llm_start', timestamp: Date.now() });
          }
          if (!llmCompleted) {
            this.sendJson(ws, { type: 'llm_end', text: displayMessage, timestamp: Date.now() });
            llmCompleted = true;
          }

          session.ttsBuffer = '';
          if (isUnexpectedCrash) {
            voiceLog(`🛑 [VoiceWS] Provider crash; speaking fallback message`);
          } else {
            voiceLog(`⚠️ [VoiceWS] Provider error; speaking fallback message`);
          }
          void this.queueSpeech(chatSessionId, spokenMessage);

          this.startConversationGracePeriod(session);
          return;
        }
        if (type === 'session_stop') {
          this.clearProviderSubscription(session);
        }
        // Tool lifecycle events are the source of truth for UI state.
      };

      session.activeStreamId = streamId;
      session.streamSubscriber = subscriber;

      const attachVisualContext =
        session.config.summonedViaWakeWord === true && session.summonVisualContextUsed !== true;
      const imageAttachment = attachVisualContext
        ? this.resolveLatestVisualAttachment(agentId, chatSessionId)
        : null;
      if (attachVisualContext) {
        session.summonVisualContextUsed = true;
      }
      if (imageAttachment) {
        voiceLog(`🖼️ [VoiceWS] Attaching latest visual frame for ${chatSessionId}`);
      }

      voiceLog(`⏱️ [VoiceWS] Calling invokeSession... (+${Date.now() - invocationStartTime}ms)`);
      const invokeStart = Date.now();
      const invocationPromise = invokeSession({
        agentId,
        sessionId: chatSessionId,
        query: invocationQuery,
        voiceMode: true, // Enable voice mode so LLM uses speak tool for responses
        streamId,
        requestScopedPublicApiToken: session.requestScopedPublicApiToken ?? null,
        ...(imageAttachment ? { imageAttachment } : {}),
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
        return false;
      }

      if (registeredStreamId !== session.activeStreamId) {
        this.clearProviderSubscription(session);
        session.activeStreamId = registeredStreamId;
        session.streamSubscriber = subscriber;
      }

      const subscribed = addSubscriber(registeredStreamId, subscriber);
      if (!subscribed) {
        this.clearProviderSubscription(session);
        return false;
      }

      // Fire-and-forget: we already subscribed; log final status when ready
      void invocationPromise;
      return await invocationPromise;
    } finally {
      this.invocationInFlight.delete(chatSessionId);
    }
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
    this.sendAudio(session, audioData);
    this.sendJson(session.ws, { type: 'tts_end', format });
    return true;
  }

  /**
   * Start conversation grace period after a response completes.
   * During this period, user can speak without needing to say the wake word.
   */
  private startConversationGracePeriod(
    session: VoiceSession,
    durationMs: number = 3000,
    force: boolean = false
  ): void {
    if (
      !force &&
      STRICT_WAKE_WORD_ONLY &&
      session.wakeWordEnabled &&
      session.config.disableWakeWord !== true
    ) {
      session.conversationGraceUntil = 0;
      voiceLog('💬 [VoiceWS] Strict wake-word mode active - skipping grace period');
      return;
    }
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
      this.sendAudio(session, chunk);
    }
    this.sendJson(session.ws, { type: 'tts_end', format });
    return true;
  }

  startTTSStream(chatSessionId: string, format: string = 'wav'): boolean {
    const voiceSessionId = this.chatSessionIndex.get(chatSessionId);
    if (!voiceSessionId) {
      voiceConsoleLog(
        `🔊 [VoiceWS] startTTSStream: No voice session mapping for chat ${chatSessionId}`
      );
      return false;
    }
    const session = this.sessions.get(voiceSessionId);
    if (!session || session.ws.readyState !== WebSocket.OPEN) {
      voiceConsoleLog(
        `🔊 [VoiceWS] startTTSStream: Session not found or WS not open for voice ${voiceSessionId}`
      );
      return false;
    }
    if (this.activeTtsStreams.has(chatSessionId)) {
      voiceConsoleLog(
        `🔊 [VoiceWS] TTS stream already active for ${chatSessionId}, skipping tts_start`
      );
      return true;
    }
    this.activeTtsStreams.add(chatSessionId);
    // NOTE: Do NOT set ttsPlaying here - the CLIENT controls this flag.
    // Client sends 'tts_start' when it actually starts playback and 'tts_stop' when its queue empties.
    // Setting it here causes race conditions: server thinks TTS ended when done sending, but client is still playing.
    voiceConsoleLog(`🔊 [VoiceWS] Sending tts_start to client for session ${chatSessionId}`);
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
    this.sendAudio(session, chunk);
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
    // NOTE: Do NOT set ttsPlaying = false here - the CLIENT controls this flag.
    // Client sends 'tts_stop' when its playback queue empties.
    // Only clear wake word buffers here to discard any echo captured while TTS was playing.
    session.wakeWordIsSpeaking = false;
    session.wakeWordAudioBuffer = [];
    session.wakeWordPreSpeechBuffer = [];
    session.wakeWordRollingBuffer = [];
    session.wakeWordRollingBytes = 0;
    this.sendJson(session.ws, { type: 'tts_end', format });
    // NOTE: Grace period now starts when client sends 'tts_stop' (see case 'tts_stop' handler)
    return true;
  }

  // NOTE: hasVoiceSession is defined earlier in the class (near speech queue methods)
  // It checks chatSessionIndex, sessions map, and WebSocket readyState.

  /**
   * Get active session count
   */
  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  // ─── Wake Word Detection ────────────────────────────────────────────────────

  /**
   * Build default wake words from agent name.
   * Delegates to voiceWakeWordService.
   */
  private areWakeWordsEqual(previous: string[] | undefined, next: string[] | undefined): boolean {
    const normalize = (value: string[] | undefined): string[] => {
      if (!Array.isArray(value) || value.length === 0) {
        return [];
      }
      const unique = new Set<string>();
      for (const word of value) {
        const normalized = word.trim().toLowerCase();
        if (!normalized) continue;
        unique.add(normalized);
      }
      return Array.from(unique).sort();
    };

    const left = normalize(previous);
    const right = normalize(next);
    if (left.length !== right.length) {
      return false;
    }
    for (let i = 0; i < left.length; i += 1) {
      if (left[i] !== right[i]) {
        return false;
      }
    }
    return true;
  }

  private clearWakeWordDetectionLatch(session: VoiceSession, reason?: string): void {
    if (session.wakeWordDetectionLatchTimeoutId) {
      clearTimeout(session.wakeWordDetectionLatchTimeoutId);
      session.wakeWordDetectionLatchTimeoutId = null;
    }
    if (session.wakeWordDetected) {
      voiceLog(`👂 [WakeWord] Detection latch cleared${reason ? ` (${reason})` : ''}`);
    }
    session.wakeWordDetected = false;
  }

  private armWakeWordDetectionLatch(
    session: VoiceSession,
    matchedWord: string,
    context: 'trigger' | 'post-detect'
  ): void {
    if (session.wakeWordDetectionLatchTimeoutId) {
      clearTimeout(session.wakeWordDetectionLatchTimeoutId);
      session.wakeWordDetectionLatchTimeoutId = null;
    }

    session.wakeWordDetected = true;
    session.wakeWordDetectionLatchTimeoutId = setTimeout(() => {
      if (session.wakeWordDetected) {
        voiceLog(
          `👂 [WakeWord] Auto-clearing detection latch after ${WAKE_WORD_DETECTION_LATCH_MS}ms (${context}, "${matchedWord}")`
        );
      }
      session.wakeWordDetected = false;
      session.wakeWordDetectionLatchTimeoutId = null;
    }, WAKE_WORD_DETECTION_LATCH_MS);
  }

  private dispatchWakeWordUtterance(
    session: VoiceSession,
    matchedWord: string,
    fullText: string,
    source: 'direct' | 'post-detect'
  ): void {
    const reason =
      source === 'post-detect'
        ? `wake word "${matchedWord}" detected (post-detect)`
        : `wake word "${matchedWord}" detected`;
    this.triggerBargeIn(session, reason);

    if (!this.emitWakeWordDetected(session, matchedWord, fullText)) {
      voiceLog(`👂 [WakeWord] Duplicate wake_word_detected event suppressed`);
    }

    if (this.isWakeWordSummonListenerSession(session)) {
      voiceLog(
        `👂 [WakeWord] Summon-listener ${source} detection; deferring utterance processing to summoned session`
      );
      this.clearWakeWordDetectionLatch(session, 'summon-listener defer');
      this.sendJson(session.ws, {
        type: 'wake_word_listening',
        active: true,
        wakeWords: session.wakeWords,
      });
      return;
    }

    const route = this.resolveInvocationRoute(session);
    void this.processWakeWordUtterance(session, fullText.trim(), route ?? undefined);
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
    session.wakeWordRollingBuffer = [];
    session.wakeWordRollingBytes = 0;
    this.clearWakeWordDetectionLatch(session, 'start listening');
    session.wakeWordContext = null;
    session.lastSpeechTime = Date.now();

    // Reset VAD state for wake word
    session.wakeWordIsSpeaking = false;
    session.wakeWordSpeechStartTime = null;
    session.wakeWordPreSpeechBuffer = [];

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
    session.wakeWordRollingBuffer = [];
    session.wakeWordRollingBytes = 0;
    this.clearWakeWordDetectionLatch(session, 'stop listening');
    session.wakeWordContext = null;
    // Reset VAD state
    session.wakeWordIsSpeaking = false;
    session.wakeWordSpeechStartTime = null;
    session.wakeWordPreSpeechBuffer = [];
    // Clear post-detect state
    if (session.wakeWordPostDetectTimeoutId) {
      clearTimeout(session.wakeWordPostDetectTimeoutId);
      session.wakeWordPostDetectTimeoutId = null;
    }
    session.wakeWordPostDetectListening = false;
    session.wakeWordPostDetectWord = undefined;
    voiceLog(`👂 [WakeWord] Stopped listening`);
  }

  /**
   * Check for barge-in during TTS playback.
   * Transcribes audio captured during TTS and looks for wake words.
   */
  private async checkBargeIn(session: VoiceSession): Promise<void> {
    // Prevent duplicate checks, but remember that we owe a replay.
    if (session.bargeInChecking) {
      session.bargeInRecheckRequested = true;
      voiceConsoleLog(
        `🛑 [BargeIn] Check already running; queued replay (bufferFrames=${session.bargeInBuffer?.length ?? 0})`
      );
      return;
    }
    if (!session.bargeInBuffer || session.bargeInBuffer.length === 0) {
      return;
    }

    session.bargeInChecking = true;
    session.bargeInRecheckRequested = false;

    try {
      const audioBuffer = Buffer.concat(session.bargeInBuffer);
      session.bargeInBuffer = [];
      session.bargeInSpeechStart = null;
      session.bargeInLastSpeechTime = null;

      // Skip if too short (200ms minimum)
      const minBytes = 0.2 * SAMPLE_RATE * BYTES_PER_SAMPLE;
      if (audioBuffer.length < minBytes) {
        return;
      }

      // Check audio energy before attempting transcription using standard speech threshold
      const energy = calculateEnergy(audioBuffer);
      if (energy < BARGE_IN_SPEECH_THRESHOLD) {
        voiceConsoleLog(
          `🛑 [BargeIn] Low-energy audio (energy=${energy.toFixed(4)}, threshold=${BARGE_IN_SPEECH_THRESHOLD}) - attempting transcription anyway`
        );
      }

      const audioDurationMs = (audioBuffer.length / BYTES_PER_SAMPLE / SAMPLE_RATE) * 1000;
      voiceConsoleLog(
        `🛑 [BargeIn] Checking barge-in audio: ${audioDurationMs.toFixed(0)}ms, energy=${energy.toFixed(4)}`
      );

      // Quick transcription using wake word service
      const transcription = await voiceWakeWordService.transcribeForWakeWord(audioBuffer, {
        model: voiceWakeWordService.getSTTModel(),
        language: session.config.language || 'en',
      });

      const rawText = transcription.text?.trim() ?? '';
      if (transcription.error && !rawText) {
        const fallbackDetection = await this.detectWakeWordInLeadingAudio(session, audioBuffer, '');
        if (fallbackDetection) {
          this.triggerWakeWordDetection(
            session,
            fallbackDetection.matchedWord,
            fallbackDetection.combinedText,
            0
          );
        }
        return;
      }

      if (!rawText) {
        const fallbackDetection = await this.detectWakeWordInLeadingAudio(session, audioBuffer, '');
        if (fallbackDetection) {
          this.triggerWakeWordDetection(
            session,
            fallbackDetection.matchedWord,
            fallbackDetection.combinedText,
            0
          );
        }
        return;
      }

      const normalizedForEcho = voiceWakeWordService.normalizeWakeWordTranscription(
        rawText,
        session.wakeWords
      );
      const text = normalizedForEcho.text;
      voiceConsoleLog(`🛑 [BargeIn] Transcribed after barge-in: "${text}"`);

      // Echo detection: skip if transcription matches current TTS output
      if (session.currentTTSText && isTTSEcho(text, session.currentTTSText)) {
        voiceConsoleLog(
          `🔇 [BargeIn] Detected TTS echo - discarding transcription: "${text.slice(0, 50)}..."`
        );
        return;
      }

      const wakeWordDetection = await this.resolveWakeWordDetection(
        session,
        rawText,
        audioBuffer,
        'barge-in'
      );
      if (wakeWordDetection.detected && wakeWordDetection.matchedWord) {
        voiceConsoleLog(`🛑 [BargeIn] Wake word detected: "${wakeWordDetection.matchedWord}"`);
        this.triggerWakeWordDetection(
          session,
          wakeWordDetection.matchedWord,
          wakeWordDetection.text,
          wakeWordDetection.matchIndex
        );
      }
      // Keep barge-in behavior strict: no wake word, no action.
      voiceConsoleLog(`🛑 [BargeIn] No wake word detected - ignoring barge-in text`);
      return;
    } catch (err) {
      console.error(`❌ [BargeIn] Error:`, err);
    } finally {
      session.bargeInChecking = false;
      const shouldReplayCheck =
        Boolean(session.bargeInRecheckRequested) && (session.bargeInBuffer?.length ?? 0) > 0;
      session.bargeInRecheckRequested = false;
      if (shouldReplayCheck) {
        voiceConsoleLog(
          `🛑 [BargeIn] Replaying queued check (bufferFrames=${session.bargeInBuffer?.length ?? 0})`
        );
        void this.checkBargeIn(session);
      }
    }
  }

  /**
   * Check if this is a prewarmed session awaiting user message.
   * If so, keep voice-side state aligned for greeting/replay behavior.
   */
  private async checkPrewarmedSessionState(session: VoiceSession): Promise<void> {
    const { sessionId, agentId } = session.config;
    if (!sessionId || !agentId) {
      return;
    }

    try {
      const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
      const sessionPath = storageManager.getFullFilePath(['sessions', sessionId], {
        ensureParent: false,
      });
      const configPath = path.join(sessionPath, 'session-config.json');

      if (!fs.existsSync(configPath)) {
        return;
      }

      const rawConfig = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(rawConfig) as {
        awaitingUserMessage?: boolean;
        hiddenUntilUserMessage?: boolean;
        prewarmGreeting?: string | null;
      };

      if (parsed.awaitingUserMessage === true) {
        voiceLog(`⏸️ [VoiceWS] Prewarmed session detected - awaiting user message: ${sessionId}`);

        // Mark session as prewarmed so we don't repeat intro
        session.isPrewarmedSession = true;

        // Extract the prewarmed greeting from the session timeline
        // The prewarm invocation called respond_to_user which stored the greeting
        let prewarmGreeting: string | null =
          typeof parsed.prewarmGreeting === 'string' && parsed.prewarmGreeting.trim().length > 0
            ? parsed.prewarmGreeting.trim()
            : null;
        try {
          const recentEntries = readRecentSessionTimelineEntries(sessionPath, {
            limit: 20,
            newestFirst: true,
          });
          for (const entry of recentEntries) {
            if (
              entry.role === 'assistant' &&
              typeof entry.content === 'string' &&
              entry.content.trim().length > 0
            ) {
              prewarmGreeting = entry.content.trim();
              break;
            }
          }
        } catch (err) {
          voiceLog(`⚠️ [VoiceWS] Failed to read prewarm greeting: ${err}`);
        }

        // UI state is derived from tool events and hydrated session context.

        // Only disable wake word if explicitly configured to do so
        if (session.config.disableWakeWord === true) {
          session.awaitingWakeWord = false;
        }

        // Clear any stale TTS state from prewarm before speaking greeting
        session.ttsBuffer = '';
        session.ttsQueue = [];

        // Speak the prewarmed greeting via TTS — but only if no user command arrives first.
        // For smart summons ("Hey Lucas, make a bear"), skip the greeting and let the
        // command be processed directly. Wait briefly to see if a message arrives.
        if (
          prewarmGreeting &&
          session.config.summonedViaWakeWord !== true &&
          session.prewarmGreetingSpoken !== true
        ) {
          session.pendingPrewarmGreeting = prewarmGreeting;
          const greetingSessionId = sessionId;
          setTimeout(() => {
            // If a user message was already delivered (smart summons with command),
            // skip the greeting entirely.
            if (session.pendingPrewarmGreeting !== prewarmGreeting) {
              voiceLog(`🗣️ [VoiceWS] Prewarmed greeting suppressed (command arrived)`);
              return;
            }
            // Also check if the session moved on (invocation started, etc.)
            const pendingService = container.resolve(PendingUserMessageService);
            if (pendingService.hasPending(greetingSessionId)) {
              voiceLog(`🗣️ [VoiceWS] Prewarmed greeting suppressed (queued message found)`);
              session.pendingPrewarmGreeting = undefined;
              return;
            }
            // No command arrived — speak the greeting
            session.pendingPrewarmGreeting = undefined;
            session.prewarmGreetingSpoken = true;
            voiceLog(
              `🗣️ [VoiceWS] Speaking prewarmed greeting: "${prewarmGreeting.slice(0, 60)}..."`
            );
            this.sendJson(session.ws, {
              type: 'llm_chunk',
              text: prewarmGreeting,
              spoken: true,
              timestamp: Date.now(),
            });
            void this.speakFiller(
              session,
              `\${action:idle} ${prewarmGreeting}`,
              session.config.language || 'en'
            );
          }, 1500); // 1.5s grace period for wake word + command to arrive
        } else if (prewarmGreeting && session.config.summonedViaWakeWord === true) {
          voiceLog(`🗣️ [VoiceWS] Prewarmed greeting skipped (wake word summon)`);
          session.pendingPrewarmGreeting = undefined;
        }
      }
    } catch (error) {
      voiceLog(`⚠️ [VoiceWS] Failed to check prewarmed session state: ${error}`);
    }
  }

  /**
   * Route wake word utterance to the main transcription path.
   * CONSOLIDATED: No longer does its own STT - routes through processAccumulatedAudio()
   * which handles wake word detection after transcription.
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
      return;
    }

    // Calculate audio duration for internal metrics
    const audioDurationMs = (audioBuffer.length / BYTES_PER_SAMPLE / SAMPLE_RATE) * 1000;
    const energy = calculateEnergy(audioBuffer);

    // Save rolling window for smart summons analysis (captures pre-speech + trailing context).
    const isDev = process.env.NODE_ENV !== 'production' && !process.env.AGLIT_IS_PACKAGED;
    const saveDebugAudio =
      process.env.AGLIT_SAVE_VOICE_DEBUG === '1' ||
      (isDev && process.env.AGLIT_SAVE_VOICE_DEBUG !== '0');
    const saveRollingAudio = process.env.AGLIT_SAVE_VOICE_ROLLING_DEBUG === '1';
    if (
      saveDebugAudio &&
      saveRollingAudio &&
      session.awaitingWakeWord &&
      session.wakeWordRollingBuffer.length > 0
    ) {
      try {
        const logsDir = this.resolveLogsRoot();
        const debugAudioDir = path.join(logsDir, 'voice-debug');
        fs.mkdirSync(debugAudioDir, { recursive: true });
        const chatSessionId = session.config.sessionId || 'unknown';
        const rollingAudio = Buffer.concat(session.wakeWordRollingBuffer);
        const rollingDurationMs = (rollingAudio.length / BYTES_PER_SAMPLE / SAMPLE_RATE) * 1000;
        const debugPath = path.join(
          debugAudioDir,
          `rolling-voice-${chatSessionId}-${Date.now()}.wav`
        );
        writeWavFile(debugPath, rollingAudio, session.config.sampleRate || SAMPLE_RATE);
        voiceLog(`🎤 [VoiceWS] Saved rolling wake word audio: ${debugPath}`);
        const endTime = Date.now();
        session.lastRollingAudioPath = debugPath;
        session.lastRollingWindowEnd = endTime;
        session.lastRollingWindowStart = endTime - rollingDurationMs;
      } catch (error) {
        console.warn('⚠️ [VoiceWS] Failed to save rolling wake word audio:', error);
      }
    }

    // CONSOLIDATED: Route to main transcription path instead of duplicate STT call
    // Transfer audio to the main buffer and let processAccumulatedAudio handle it
    session.audioBuffer = [audioBuffer];
    session.totalAudioBytes = audioBuffer.length;

    // Mark that this came from wake word path so processAccumulatedAudio knows to check for wake word
    session.wakeWordPendingCheck = true;

    // Process through the single STT path
    void this.processAccumulatedAudio(session);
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

  private normalizeWakeWordText(session: VoiceSession, text: string): string {
    if (!text) {
      return text;
    }
    return voiceWakeWordService.normalizeWakeWordTranscription(text, session.wakeWords).text;
  }

  private async resolveWakeWordDetection(
    session: VoiceSession,
    rawText: string,
    audioBuffer: Buffer,
    source: 'stt' | 'barge-in'
  ): Promise<{
    text: string;
    detected: boolean;
    matchedWord?: string;
    matchIndex: number;
  }> {
    const wakeWordAgentId = session.config.agentId || 'root-agent';
    const wakeWordResult =
      await voiceWakeWordService.processTranscriptionForWakeWordWithCorrections(
        rawText,
        session.wakeWords,
        session.awaitingWakeWord,
        wakeWordAgentId
      );
    const correctedText = wakeWordResult.correctedText ?? rawText;
    const normalizedWakeWord = voiceWakeWordService.normalizeWakeWordTranscription(
      correctedText,
      session.wakeWords
    );
    const text = normalizedWakeWord.text;

    voiceConsoleLog(
      `👂 [WakeWord] ${source} check session=${session.config.sessionId || 'unknown'} ` +
        `raw="${rawText.slice(0, 80)}" corrected="${correctedText.slice(0, 80)}" ` +
        `action=${wakeWordResult.action} matched=${wakeWordResult.matchedWord || 'none'} ` +
        `awaiting=${session.awaitingWakeWord}`
    );

    if (wakeWordResult.action === 'wake_word' && wakeWordResult.matchedWord) {
      return {
        text,
        detected: true,
        matchedWord: normalizedWakeWord.canonicalWord || wakeWordResult.matchedWord,
        matchIndex: wakeWordResult.matchIndex || 0,
      };
    }

    const fallbackDetection = await this.detectWakeWordInLeadingAudio(
      session,
      audioBuffer,
      rawText
    );
    if (fallbackDetection) {
      return {
        text: fallbackDetection.combinedText,
        detected: true,
        matchedWord: fallbackDetection.matchedWord,
        matchIndex: 0,
      };
    }

    return {
      text,
      detected: false,
      matchIndex: 0,
    };
  }

  private async detectWakeWordInLeadingAudio(
    session: VoiceSession,
    audioBuffer: Buffer,
    fallbackText: string
  ): Promise<{ matchedWord: string; combinedText: string } | null> {
    if (!audioBuffer || audioBuffer.length === 0 || session.wakeWords.length === 0) {
      return null;
    }

    const maxLeadingMs = 2200;
    const maxLeadingBytes = Math.min(
      audioBuffer.length,
      Math.floor((SAMPLE_RATE * BYTES_PER_SAMPLE * maxLeadingMs) / 1000)
    );
    if (maxLeadingBytes <= 0) {
      return null;
    }

    const leadingAudio = audioBuffer.subarray(0, maxLeadingBytes);
    const transcription = await voiceWakeWordService.transcribeForWakeWord(leadingAudio, {
      model: voiceWakeWordService.getSTTModel(),
      language: session.config.language || 'en',
    });

    if (transcription.error || !transcription.text) {
      return null;
    }

    const normalized = voiceWakeWordService.normalizeWakeWordTranscription(
      transcription.text,
      session.wakeWords
    );
    const wakeWordMatch = voiceWakeWordService.checkForWakeWord(session.wakeWords, normalized.text);
    if (!wakeWordMatch.detected || !wakeWordMatch.matchedWord) {
      return null;
    }

    const canonicalWord = normalized.canonicalWord || wakeWordMatch.matchedWord;
    const tail = fallbackText.trim();
    const combinedText =
      tail && !tail.toLowerCase().startsWith(canonicalWord.toLowerCase())
        ? `${canonicalWord} ${tail}`
        : tail || normalized.text.trim();

    voiceLog(
      `👂 [WakeWord] Leading-audio match: "${canonicalWord}" in "${normalized.text.slice(0, 50)}..."`
    );

    return { matchedWord: canonicalWord, combinedText };
  }

  private saveDebugAudioClip(session: VoiceSession, audio: Buffer): string | null {
    const isDev = process.env.NODE_ENV !== 'production' && !process.env.AGLIT_IS_PACKAGED;
    const saveDebugAudio =
      process.env.AGLIT_SAVE_VOICE_DEBUG === '1' ||
      (isDev && process.env.AGLIT_SAVE_VOICE_DEBUG !== '0');
    if (!saveDebugAudio) return null;

    try {
      const logsDir = this.resolveLogsRoot();
      const debugAudioDir = path.join(logsDir, 'voice-debug');
      fs.mkdirSync(debugAudioDir, { recursive: true });
      const chatSessionId = session.config.sessionId || 'unknown';
      const debugPath = path.join(debugAudioDir, `voice-${chatSessionId}-${Date.now()}.wav`);
      writeWavFile(debugPath, audio, session.config.sampleRate || SAMPLE_RATE);
      voiceLog(`🎤 [VoiceWS] Saved debug audio: ${debugPath}`);
      return debugPath;
    } catch (error) {
      console.warn('⚠️ [VoiceWS] Failed to save debug audio:', error);
      return null;
    }
  }

  private savePassiveAudioClip(session: VoiceSession, audio: Buffer): string | null {
    try {
      const logsDir = this.resolveLogsRoot();
      const captureDir = path.join(logsDir, 'voice-capture');
      fs.mkdirSync(captureDir, { recursive: true });

      const now = Date.now();
      if (
        VOICE_CAPTURE_RETENTION_MS > 0 &&
        now - this._lastCapturePruneAt > VOICE_CAPTURE_PRUNE_INTERVAL_MS
      ) {
        this._lastCapturePruneAt = now;
        try {
          const files = fs
            .readdirSync(captureDir)
            .filter(f => f.toLowerCase().endsWith('.wav'))
            .map(name => {
              try {
                const stat = fs.statSync(path.join(captureDir, name));
                return { name, mtimeMs: stat.mtimeMs };
              } catch {
                return null;
              }
            })
            .filter((entry): entry is { name: string; mtimeMs: number } => Boolean(entry));

          const cutoff = now - VOICE_CAPTURE_RETENTION_MS;
          for (const f of files) {
            if (f.mtimeMs < cutoff) {
              try {
                fs.unlinkSync(path.join(captureDir, f.name));
              } catch {
                // ignore
              }
            }
          }

          if (VOICE_CAPTURE_MAX_FILES > 0 && files.length > VOICE_CAPTURE_MAX_FILES) {
            files.sort((a, b) => a.mtimeMs - b.mtimeMs);
            const removeCount = files.length - VOICE_CAPTURE_MAX_FILES;
            for (let i = 0; i < removeCount; i += 1) {
              try {
                fs.unlinkSync(path.join(captureDir, files[i].name));
              } catch {
                // ignore
              }
            }
          }
        } catch {
          // ignore pruning failures
        }
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const clipId = randomUUID().slice(0, 8);
      const filename = `voice-${timestamp}-${clipId}.wav`;
      const localPath = path.join(captureDir, filename);
      writeWavFile(localPath, audio, session.config.sampleRate || SAMPLE_RATE);
      return localPath;
    } catch (error) {
      console.warn('⚠️ [VoiceWS] Failed to save passive audio clip:', error);
      return null;
    }
  }

  private saveSessionAudioClip(session: VoiceSession, audio: Buffer): string | null {
    if (session.config.saveUserAudioClips !== true) {
      return null;
    }

    // Resolve the session/agent the UI is actually interacting with (overlay can change these).
    const chatSessionId = session.config.activeSessionId?.trim() || session.config.sessionId;
    const agentId = session.config.activeAgentId || session.config.agentId;
    if (!chatSessionId || !agentId || agentId === 'wake-word-summon-listener') {
      const localPath = this.savePassiveAudioClip(session, audio);
      if (localPath && session.ws.readyState === WebSocket.OPEN) {
        this.sendJson(session.ws, {
          type: 'voice_clip_saved',
          sessionId: chatSessionId || session.config.sessionId,
          agentId: agentId || session.config.agentId,
          path: localPath,
          scope: 'local',
          timestamp: Date.now(),
        });
      }
      return localPath;
    }

    try {
      const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
      const clipsDir = storageManager.getFullFilePath(
        ['sessions', chatSessionId, 'artifacts', 'voice-clips'],
        { ensureDirectory: true }
      );

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const clipId = randomUUID().slice(0, 8);
      const filename = `voice-${timestamp}-${clipId}.wav`;
      const localPath = path.join(clipsDir, filename);

      writeWavFile(localPath, audio, session.config.sampleRate || SAMPLE_RATE);

      // Build a session-assets path (works in desktop + remote chat).
      const sessionAssetPath = `/session-assets/sessions/${encodeURIComponent(
        chatSessionId
      )}/artifacts/voice-clips/${encodeURIComponent(filename)}`;

      // Best-effort pruning to keep disk bounded.
      if (VOICE_CLIPS_MAX_PER_SESSION > 0) {
        try {
          const files = fs
            .readdirSync(clipsDir)
            .filter(f => f.toLowerCase().endsWith('.wav'))
            .map(name => {
              try {
                const stat = fs.statSync(path.join(clipsDir, name));
                return { name, mtimeMs: stat.mtimeMs };
              } catch {
                return null;
              }
            })
            .filter((entry): entry is { name: string; mtimeMs: number } => Boolean(entry));

          if (files.length > VOICE_CLIPS_MAX_PER_SESSION) {
            files.sort((a, b) => a.mtimeMs - b.mtimeMs);
            const removeCount = files.length - VOICE_CLIPS_MAX_PER_SESSION;
            for (let i = 0; i < removeCount; i += 1) {
              try {
                fs.unlinkSync(path.join(clipsDir, files[i].name));
              } catch {
                // Ignore cleanup failures.
              }
            }
          }
        } catch {
          // Ignore pruning failures.
        }
      }

      // Optional: UI can surface this later; clients that don't recognize it will ignore.
      if (session.ws.readyState === WebSocket.OPEN) {
        this.sendJson(session.ws, {
          type: 'voice_clip_saved',
          sessionId: chatSessionId,
          agentId,
          path: sessionAssetPath,
          timestamp: Date.now(),
        });
      }

      // Return local filesystem path so local debugging/learning UIs can read the file directly.
      return localPath;
    } catch (error) {
      console.warn('⚠️ [VoiceWS] Failed to save session audio clip:', error);
      return null;
    }
  }

  private appendLearningFrame(
    session: VoiceSession,
    transcription: string,
    audioPath: string,
    opts?: {
      source?: 'wake_word' | 'voice';
      staleAgeMs?: number;
      audioDurationMs?: number;
      speakers?: SpeakerTranscription[];
    }
  ): void {
    try {
      const sessionKey = session.config.sessionId || session.id || 'unknown';
      const normalizedTranscript = normalizeSpokenText(String(transcription || ''));
      const frameSignature = `${sessionKey}|${audioPath}|${normalizedTranscript}`;
      const now = Date.now();
      if (
        !shouldRecordLearningFrameSignature(this.recentLearningFrameSignatures, frameSignature, now)
      ) {
        return;
      }

      const logsDir = this.resolveLogsRoot();
      const framesDir = path.join(logsDir, 'voice-learning');
      fs.mkdirSync(framesDir, { recursive: true });
      const framesPath = path.join(framesDir, 'frames.jsonl');
      const isWakeWord = opts?.source === 'wake_word';
      const payload = {
        timestamp: now,
        sessionId: sessionKey,
        transcript: transcription,
        audioPath,
        rollingAudioPath: isWakeWord ? session.lastRollingAudioPath : undefined,
        source: opts?.source ?? (session.wakeWordPendingCheck ? 'wake_word' : 'voice'),
        rangeStart: isWakeWord ? session.lastRollingWindowStart : undefined,
        rangeEnd: isWakeWord ? session.lastRollingWindowEnd : undefined,
        staleAgeMs: opts?.staleAgeMs,
        audioDurationMs: opts?.audioDurationMs,
        speakers: opts?.speakers?.length ? opts.speakers : undefined,
      };
      fs.appendFileSync(framesPath, `${JSON.stringify(payload)}\n`, 'utf8');
      if (isWakeWord && session.lastRollingAudioPath) {
        session.lastRollingAudioPath = undefined;
        session.lastRollingWindowStart = undefined;
        session.lastRollingWindowEnd = undefined;
      }
    } catch (error) {
      console.warn('⚠️ [VoiceWS] Failed to append learning frame:', error);
    }
  }

  private expandUserPath(inputPath: string): string {
    if (inputPath.startsWith('~/')) {
      return path.join(os.homedir(), inputPath.slice(2));
    }
    return inputPath;
  }

  private resolveLogsRoot(): string {
    return path.join(PathManager.getUserDataPath(), 'logs');
  }

  /**
   * Check if any wake word appears in transcribed text.
   * Delegates to voiceWakeWordService for pattern matching.
   */
  private checkForWakeWord(session: VoiceSession, newText: string): void {
    if (!session.wakeWords || session.wakeWords.length === 0) return;

    const result = voiceWakeWordService.checkForWakeWord(session.wakeWords, newText);
    if (result.detected && result.matchedWord) {
      this.triggerWakeWordDetection(session, result.matchedWord, newText, result.matchIndex || 0);
    }
  }

  /**
   * Trigger wake word detection with the matched word.
   * SIMPLIFIED: Process immediately - no second phase needed.
   * The transcription already contains the complete utterance.
   */
  private triggerWakeWordDetection(
    session: VoiceSession,
    matchedWord: string,
    fullText: string,
    _matchIndex: number
  ): void {
    if (session.wakeWordDetected) {
      voiceLog(`👂 [WakeWord] Duplicate detection ignored: "${matchedWord}"`);
      return;
    }

    this.armWakeWordDetectionLatch(session, matchedWord, 'trigger');
    voiceConsoleLog(
      `👂 [WakeWord] Detected "${matchedWord}" - processing: "${fullText.slice(0, 60)}..."`
    );
    voiceLog(`👂 [WakeWord] Detected "${matchedWord}" in:`, fullText);

    // Check if there is content after the wake word
    const strippedContent = voiceWakeWordService
      .stripWakeWordPrefix(fullText, session.wakeWords)
      .trim();

    if (!strippedContent) {
      // No content after wake word - enter post-detect listening mode.
      // Continue the wake word VAD for up to 10 seconds to capture follow-up speech.
      voiceConsoleLog(
        `👂 [WakeWord] No content after "${matchedWord}", listening for ${WAKE_WORD_POST_DETECT_TIMEOUT_MS}ms`
      );
      voiceLog(
        `👂 [WakeWord] Post-detect listening started for ${WAKE_WORD_POST_DETECT_TIMEOUT_MS}ms`
      );

      session.wakeWordPostDetectListening = true;
      session.wakeWordPostDetectWord = matchedWord;
      // Allow VAD to continue capturing speech
      this.clearWakeWordDetectionLatch(session, 'post-detect listening');
      // Reset VAD state so it can capture fresh speech
      session.wakeWordIsSpeaking = false;
      session.wakeWordSpeechStartTime = null;
      session.wakeWordPeakEnergy = 0;
      session.wakeWordEnergyDropStart = null;
      session.wakeWordAudioBuffer = [];
      session.wakeWordPreSpeechBuffer = [];

      // Set timeout - when it fires, send the wake_word_detected event with no content
      if (session.wakeWordPostDetectTimeoutId) {
        clearTimeout(session.wakeWordPostDetectTimeoutId);
      }
      session.wakeWordPostDetectTimeoutId = setTimeout(() => {
        if (!session.wakeWordPostDetectListening) return;
        voiceConsoleLog(`👂 [WakeWord] Post-detect timeout, processing without content`);
        const storedWord = session.wakeWordPostDetectWord || matchedWord;
        this.finalizePostDetect(session, storedWord, storedWord);
      }, WAKE_WORD_POST_DETECT_TIMEOUT_MS);

      return;
    }

    this.dispatchWakeWordUtterance(session, matchedWord, fullText, 'direct');
  }

  /**
   * Finalize post-detect listening mode.
   * Called when follow-up speech is captured after wake word, or when the timeout fires.
   * Sends the wake_word_detected event and routes to the normal processing pipeline.
   */
  private finalizePostDetect(session: VoiceSession, matchedWord: string, fullText: string): void {
    // Clear post-detect state
    session.wakeWordPostDetectListening = false;
    session.wakeWordPostDetectWord = undefined;
    if (session.wakeWordPostDetectTimeoutId) {
      clearTimeout(session.wakeWordPostDetectTimeoutId);
      session.wakeWordPostDetectTimeoutId = null;
    }
    this.armWakeWordDetectionLatch(session, matchedWord, 'post-detect');

    voiceConsoleLog(
      `👂 [WakeWord] Post-detect finalized: "${matchedWord}" + "${fullText.slice(0, 60)}"`
    );
    this.dispatchWakeWordUtterance(session, matchedWord, fullText, 'post-detect');
  }

  private isWakeWordSummonListenerSession(session: VoiceSession): boolean {
    const sessionId = (session.config.sessionId || '').trim().toLowerCase();
    const agentId = (session.config.agentId || '').trim().toLowerCase();
    return sessionId === 'wake-word-summon-listener' || agentId === 'wake-word-summon-listener';
  }

  private emitWakeWordDetected(
    session: VoiceSession,
    matchedWord: string,
    fullText: string
  ): boolean {
    const sessionKey = session.config.sessionId || session.id || 'unknown';
    const normalized = normalizeSpokenText(fullText || '');
    const signature = `${matchedWord.toLowerCase()}|${normalized}`;
    const now = Date.now();
    if (!shouldEmitWakeWordSignal(this.recentWakeWordSignals, sessionKey, signature, now)) {
      return false;
    }

    this.sendJson(session.ws, {
      type: 'wake_word_detected',
      wakeWord: matchedWord,
      text: fullText,
      sessionId: session.config.sessionId,
      agentId: session.config.agentId,
      timestamp: now,
    });
    return true;
  }

  private emitWakeWordListeningState(session: VoiceSession): void {
    const active = session.wakeWordEnabled === true;
    this.sendJson(session.ws, {
      type: 'wake_word_listening',
      active,
      wakeWords: active ? session.wakeWords : [],
    });
  }

  /**
   * Process complete wake word utterance.
   * Sends to the normal transcription pipeline.
   */
  private resolveInvocationRoute(
    session: VoiceSession,
    opts?: {
      suggestedSessionId?: string;
      suggestedAgentId?: string;
    }
  ): { sessionId: string; agentId?: string } | null {
    const isWakeWordSummonListener = this.isWakeWordSummonListenerSession(session);

    // Wake-word summon listener must claim an awaiting prewarmed session.
    // Do not trust client-suggested session IDs for this path.
    if (isWakeWordSummonListener) {
      const summonPrewarmRoute = this.resolveAwaitingPrewarmRoute(session, {
        preferredAgentId: opts?.suggestedAgentId,
      });
      if (summonPrewarmRoute) {
        return summonPrewarmRoute;
      }
      voiceLog(
        `[WakeWord] No awaiting prewarm route available for summon-listener (agent=${
          opts?.suggestedAgentId ||
          session.config.activeAgentId ||
          session.config.agentId ||
          'unknown'
        })`
      );
      return null;
    }

    const sanitizeSessionId = (value?: string | null): string | null => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) {
        return null;
      }
      const normalized = trimmed.toLowerCase();
      if (normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
        return null;
      }
      return trimmed;
    };
    const suggestedSessionId = sanitizeSessionId(opts?.suggestedSessionId);
    if (suggestedSessionId) {
      return {
        sessionId: suggestedSessionId,
        agentId: opts?.suggestedAgentId || session.config.activeAgentId || session.config.agentId,
      };
    }

    const activeSessionId = sanitizeSessionId(session.config.activeSessionId);
    if (activeSessionId) {
      return {
        sessionId: activeSessionId,
        agentId: session.config.activeAgentId || session.config.agentId,
      };
    }

    const fallbackSessionId = sanitizeSessionId(session.config.sessionId);
    if (fallbackSessionId) {
      return { sessionId: fallbackSessionId, agentId: session.config.agentId };
    }

    const prewarmFallbackRoute = this.resolveAwaitingPrewarmRoute(session);
    if (prewarmFallbackRoute) {
      return prewarmFallbackRoute;
    }

    const pendingApprovalRoute = this.resolvePendingApprovalRoute(session);
    if (pendingApprovalRoute) {
      return pendingApprovalRoute;
    }

    return null;
  }

  private resolveAwaitingPrewarmRoute(
    session: VoiceSession,
    opts?: { preferredAgentId?: string }
  ): { sessionId: string; agentId?: string } | null {
    const sanitizeAgentId = (value?: string | null): string | null => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) {
        return null;
      }
      const normalized = trimmed.toLowerCase();
      if (normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
        return null;
      }
      return trimmed;
    };

    const preferredAgentId =
      sanitizeAgentId(opts?.preferredAgentId) ||
      sanitizeAgentId(session.config.activeAgentId) ||
      sanitizeAgentId(session.config.agentId);

    try {
      const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
      const candidates: Array<{
        agentId: string;
        sessionId: string;
        claimedAtMs: number;
        updatedAtMs: number;
      }> = [];

      const scanAgentSessions = (agentId: string): void => {
        const sessionsRoot = storageManager.getFullFilePath(['sessions'], {
          ensureParent: false,
        });
        if (!fs.existsSync(sessionsRoot)) {
          return;
        }

        for (const entry of fs.readdirSync(sessionsRoot, { withFileTypes: true })) {
          if (!entry.isDirectory()) {
            continue;
          }
          const sessionId = entry.name?.trim();
          if (!sessionId || sessionId.toLowerCase() === 'wake-word-summon-listener') {
            continue;
          }
          const configPath = path.join(sessionsRoot, sessionId, 'session-config.json');
          if (!fs.existsSync(configPath)) {
            continue;
          }

          try {
            const rawConfig = fs.readFileSync(configPath, 'utf-8');
            const parsedConfig = JSON.parse(rawConfig) as {
              awaitingUserMessage?: boolean;
              hiddenUntilUserMessage?: boolean;
              prewarmClaimedAt?: string;
              updatedAt?: string;
            };
            const awaitingPrewarm =
              parsedConfig.awaitingUserMessage === true ||
              parsedConfig.hiddenUntilUserMessage === true;
            if (!awaitingPrewarm) {
              continue;
            }
            const claimedAtMs = Date.parse(parsedConfig.prewarmClaimedAt || '');
            const updatedAtMs = Date.parse(parsedConfig.updatedAt || '');
            candidates.push({
              agentId,
              sessionId,
              claimedAtMs: Number.isNaN(claimedAtMs) ? 0 : claimedAtMs,
              updatedAtMs: Number.isNaN(updatedAtMs) ? 0 : updatedAtMs,
            });
          } catch {
            continue;
          }
        }
      };

      if (preferredAgentId) {
        scanAgentSessions(preferredAgentId);
      } else {
        const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
        if (fs.existsSync(agentsRoot)) {
          for (const agentEntry of fs.readdirSync(agentsRoot, { withFileTypes: true })) {
            if (!agentEntry.isDirectory()) {
              continue;
            }
            const agentId = sanitizeAgentId(agentEntry.name);
            if (!agentId || isHiddenAgentId(agentId)) {
              continue;
            }
            scanAgentSessions(agentId);
          }
        }
      }

      if (candidates.length === 0) {
        return null;
      }

      candidates.sort((a, b) => {
        if (a.updatedAtMs !== b.updatedAtMs) {
          return b.updatedAtMs - a.updatedAtMs;
        }
        return b.claimedAtMs - a.claimedAtMs;
      });

      const selected = candidates[0];
      voiceLog(
        `[WakeWord] Using awaiting-prewarm fallback route for ${selected.agentId}: ${selected.sessionId}`
      );
      return {
        sessionId: selected.sessionId,
        agentId: selected.agentId,
      };
    } catch (error) {
      voiceLog(`[WakeWord] Failed to resolve awaiting-prewarm route:`, error);
      return null;
    }
  }

  private resolvePendingApprovalRoute(
    session: VoiceSession
  ): { sessionId: string; agentId?: string } | null {
    const sanitizeSessionId = (value?: string | null): string | null => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) {
        return null;
      }
      const normalized = trimmed.toLowerCase();
      if (normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
        return null;
      }
      return trimmed;
    };
    const sanitizeAgentId = (value?: string | null): string | null => {
      const trimmed = typeof value === 'string' ? value.trim() : '';
      if (!trimmed) {
        return null;
      }
      const normalized = trimmed.toLowerCase();
      if (normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
        return null;
      }
      return trimmed;
    };

    try {
      const { PausedToolService: PTS } = require('../agent/paused-tool-service');
      const pausedToolService = container.resolve(PTS) as any;
      const allPending: Array<{
        id?: string;
        sessionId?: string;
        agentId?: string;
        requestedAt?: string;
      }> = pausedToolService.listAllPendingApprovals?.() || [];
      if (!Array.isArray(allPending) || allPending.length === 0) {
        return null;
      }

      const lastPendingApprovalId =
        typeof session.lastPendingApprovalId === 'string'
          ? session.lastPendingApprovalId.trim()
          : '';
      if (lastPendingApprovalId) {
        const exactMatch = allPending.find(entry => {
          if (!entry || entry.id !== lastPendingApprovalId) {
            return false;
          }
          return !!sanitizeSessionId(entry.sessionId);
        });
        if (exactMatch) {
          const sessionId = sanitizeSessionId(exactMatch.sessionId);
          if (sessionId) {
            return {
              sessionId,
              agentId:
                sanitizeAgentId(exactMatch.agentId) ||
                sanitizeAgentId(session.config.activeAgentId) ||
                sanitizeAgentId(session.config.agentId) ||
                undefined,
            };
          }
        }
      }

      const preferredAgentId =
        sanitizeAgentId(session.config.activeAgentId) || sanitizeAgentId(session.config.agentId);
      const candidates = allPending.filter(entry => {
        const sessionId = sanitizeSessionId(entry?.sessionId);
        if (!sessionId) {
          return false;
        }
        if (!preferredAgentId) {
          return true;
        }
        return typeof entry?.agentId === 'string' && entry.agentId.trim() === preferredAgentId;
      });
      if (candidates.length === 0) {
        return null;
      }

      const preferredSessionHints = new Set<string>(
        [
          sanitizeSessionId(session.config.activeSessionId),
          sanitizeSessionId(session.config.sessionId),
        ].filter((value): value is string => Boolean(value))
      );

      const scoredCandidates = candidates
        .map(entry => {
          const sessionId = sanitizeSessionId(entry.sessionId);
          if (!sessionId) {
            return null;
          }
          const requestedAtMs = Date.parse(entry.requestedAt || '');
          return {
            entry,
            sessionId,
            preferredSession: preferredSessionHints.has(sessionId),
            requestedAtMs: Number.isNaN(requestedAtMs) ? 0 : requestedAtMs,
          };
        })
        .filter(
          (
            value
          ): value is {
            entry: { agentId?: string };
            sessionId: string;
            preferredSession: boolean;
            requestedAtMs: number;
          } => Boolean(value)
        )
        .sort((a, b) => {
          if (a.preferredSession !== b.preferredSession) {
            return a.preferredSession ? -1 : 1;
          }
          return b.requestedAtMs - a.requestedAtMs;
        });

      if (scoredCandidates.length === 0) {
        return null;
      }

      const target = scoredCandidates[0];
      return {
        sessionId: target.sessionId,
        agentId: sanitizeAgentId(target.entry.agentId) || preferredAgentId || undefined,
      };
    } catch (error) {
      voiceLog('⚠️ [WakeWord] Failed to resolve pending-approval fallback route:', error);
      return null;
    }
  }

  private async clearPrewarmAwaitingState(
    chatSessionId: string,
    agentId: string | undefined,
    reason: string
  ): Promise<void> {
    if (!chatSessionId || !agentId) {
      return;
    }

    try {
      const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
      const sessionPath = storageManager.getFullFilePath(['sessions', chatSessionId], {
        ensureParent: false,
      });
      const configPath = path.join(sessionPath, 'session-config.json');
      if (!fs.existsSync(configPath)) {
        return;
      }

      const rawConfig = fs.readFileSync(configPath, 'utf-8');
      const parsedConfig = JSON.parse(rawConfig) as {
        awaitingUserMessage?: boolean;
        hiddenUntilUserMessage?: boolean;
      };
      const shouldClear =
        parsedConfig.awaitingUserMessage === true || parsedConfig.hiddenUntilUserMessage === true;
      if (!shouldClear) {
        return;
      }

      await updateSessionPrewarmState(sessionPath, {
        hiddenUntilUserMessage: false,
        awaitingUserMessage: false,
        context: null,
      });
      setSessionHiddenUntilUserMessage(chatSessionId, false);
      voiceLog(
        `🧹 [WakeWord] Cleared awaiting-user-message state for ${chatSessionId} (${reason})`
      );
    } catch (error) {
      voiceLog(
        `⚠️ [WakeWord] Failed to clear awaiting-user-message state for ${chatSessionId}:`,
        error
      );
    }
  }

  private ensureTtsRouting(session: VoiceSession, chatSessionId: string): void {
    if (!chatSessionId) {
      return;
    }

    session.activeChatSessionId = chatSessionId;

    if (this.chatSessionIndex.get(chatSessionId) !== session.id) {
      this.chatSessionIndex.set(chatSessionId, session.id);
    }

    const callbacks = {
      startStream: (format: string) => this.startTTSStream(chatSessionId, format),
      sendChunk: (chunk: Buffer) => this.sendTTSChunk(chatSessionId, chunk),
      endStream: (format: string) => this.endTTSStream(chatSessionId, format),
      isDisabled: () => false,
      sendText: (text: string) => this.sendTextToDialog(chatSessionId, text),
    };

    const lang = session.config.language || 'en';
    const effectiveVoice = session.config.ttsVoice || CARTESIA_DEFAULT_VOICE_ID;

    const config = {
      voice: effectiveVoice,
      lang,
      speed: session.config.ttsSpeed || 1.2,
      language: session.config.language,
      ttsVoice: effectiveVoice,
      ttsSpeed: session.config.ttsSpeed,
    };

    if (voiceTTSService.hasSession(chatSessionId)) {
      voiceTTSService.updateCallbacks(chatSessionId, callbacks);
      voiceTTSService.updateConfig(chatSessionId, config);
      return;
    }

    voiceTTSService.initSession(chatSessionId, callbacks, config);
  }

  private async processWakeWordUtterance(
    session: VoiceSession,
    text: string,
    route?: { sessionId: string; agentId?: string },
    options?: { forceServerLoop?: boolean }
  ): Promise<void> {
    const effectiveServerLoop = options?.forceServerLoop || session.config.serverLoop;
    console.log('🎤 [VoiceWS:processWakeWordUtterance] Entry:', {
      text: text?.slice(0, 50),
      route,
      serverLoop: session.config.serverLoop,
      forceServerLoop: options?.forceServerLoop,
      effectiveServerLoop,
    });
    if (!text || text.trim().length === 0) {
      console.log('🎤 [VoiceWS:processWakeWordUtterance] Empty text, returning');
      this.clearWakeWordDetectionLatch(session, 'empty utterance');
      return;
    }

    const cleanText = text.trim();
    const explicitWakeWordMatch = voiceWakeWordService.checkForWakeWord(
      session.wakeWords,
      cleanText
    );
    const hasWakeWordInUtterance = explicitWakeWordMatch.detected === true;
    const hasExplicitWakeWordInUtterance =
      explicitWakeWordMatch.detected && explicitWakeWordMatch.isFuzzyMatch !== true;

    // Strip wake word FIRST before normalization for consistent debounce comparison.
    // This ensures both calls (with or without wake word) produce the same text.
    const strippedText = voiceWakeWordService.stripWakeWordPrefix(cleanText, session.wakeWords);

    // Use stripped text for normalization - this is what we compare for debounce
    const normalizedText = this.normalizeWakeWordText(session, strippedText || cleanText);
    console.log('🎤 [VoiceWS:processWakeWordUtterance] Normalized:', normalizedText?.slice(0, 50));
    voiceLog(`👂 [WakeWord] Processing utterance:`, normalizedText);

    // displayText is the same as normalizedText since we already stripped the wake word
    const displayText = normalizedText;

    // If this is a smart summons with a trailing command (not just "Hey Lucas"),
    // suppress the pending prewarm greeting so the command is handled directly.
    if (strippedText && strippedText.trim().length > 0 && session.pendingPrewarmGreeting) {
      voiceLog(`👂 [WakeWord] Smart summons with command — suppressing prewarm greeting`);
      session.pendingPrewarmGreeting = undefined;
    }

    // Resolve route early; used by pending-approval handling and duplicate suppression.
    const resolvedRoute = route ?? this.resolveInvocationRoute(session);
    const chatSessionId = resolvedRoute?.sessionId;

    // Prioritize pending-approval handling before any "invocation in flight" queueing.
    // Without this, wake-word barge-ins like "no, it's on Facebook" can be queued as
    // regular follow-up text and never resolve the active approval.
    if (chatSessionId && normalizedText.length > 0) {
      try {
        const { PausedToolService: PTS } = require('../agent/paused-tool-service');
        const pausedToolService = container.resolve(PTS) as any;
        const pendingApprovals =
          pausedToolService.listPendingApprovalsForSession?.(chatSessionId) || [];
        if (pendingApprovals.length > 0) {
          await this.clearPrewarmAwaitingState(
            chatSessionId,
            resolvedRoute?.agentId || session.config.activeAgentId || session.config.agentId,
            'pending_approval_utterance'
          );
          voiceLog(
            `🛑 [WakeWord] Pending approval(s) (${pendingApprovals.length}) detected for ${chatSessionId}; routing utterance to approval handler first`
          );
          const handledPendingApproval = await this.handlePendingApprovalUtterance(
            session,
            normalizedText,
            chatSessionId,
            {
              wakeWordDetected: hasWakeWordInUtterance,
              wakeWordExplicitlyDetected: hasExplicitWakeWordInUtterance,
            }
          );
          if (handledPendingApproval) {
            // Mark this utterance as consumed so overlay echo/path-duplicate messages
            // (e.g. text_message forwarding) do not re-enter normal invocation flow.
            this.recentWakeWordProcessed.set(chatSessionId, {
              text: normalizedText,
              timestamp: Date.now(),
            });
            this.sendJson(session.ws, {
              type: 'wake_word_listening',
              active: true,
              wakeWords: session.wakeWords,
            });
            return;
          }
        }
      } catch (approvalRouteError) {
        voiceLog(`⚠️ [WakeWord] Failed pending-approval routing:`, approvalRouteError);
      }
    }

    // Early guard: dedup identical text arriving within a short burst window
    // for the same session.
    // Multiple paths (VAD, text_message WS, IPC forward) can converge here with the
    // same utterance; this single check prevents duplicate invocation processing.
    if (chatSessionId && normalizedText) {
      const now = Date.now();
      const recent = this.recentWakeWordProcessed.get(chatSessionId);
      if (
        recent &&
        recent.text === normalizedText &&
        now - recent.timestamp < WAKE_WORD_UTTERANCE_DEDUPE_MS
      ) {
        voiceLog(
          `⚡ [WakeWord] Skipping duplicate processWakeWordUtterance for: "${normalizedText.slice(0, 50)}"`
        );
        console.log(
          `🎤 [VoiceWS:processWakeWordUtterance] Duplicate text within ${WAKE_WORD_UTTERANCE_DEDUPE_MS}ms, skipping`
        );
        return;
      }
      this.recentWakeWordProcessed.set(chatSessionId, { text: normalizedText, timestamp: now });
    }

    if (chatSessionId && await this.admitVoiceRequest(session, cleanText,
      resolvedRoute?.agentId || session.config.activeAgentId || session.config.agentId, chatSessionId)) return;

    // Early guard: if invocation is already in flight for this session, queue as follow-up text.
    if (chatSessionId) {
      const hasActiveInvocation = getActiveProviderInvocations(true).some(
        entry => entry.sessionId === chatSessionId && entry.status === 'active'
      );
      if (
        !hasActiveInvocation &&
        (this.invocationInFlight.has(chatSessionId) || this.invocationStarting.has(chatSessionId))
      ) {
        voiceLog(`⚠️ [WakeWord] Clearing stale invocation flags for ${chatSessionId}`);
        this.invocationInFlight.delete(chatSessionId);
        this.invocationStarting.delete(chatSessionId);
      }
    }
    if (
      chatSessionId &&
      (this.invocationInFlight.has(chatSessionId) || this.invocationStarting.has(chatSessionId))
    ) {
      console.log('🎤 [VoiceWS:processWakeWordUtterance] Invocation already in flight');
      voiceLog(`👂 [WakeWord] Invocation in flight for ${chatSessionId}; queueing message`);

      if (displayText.length > 0) {
        let deliveredToWaiter = false;
        try {
          const pendingService = container.resolve(PendingUserMessageService);
          deliveredToWaiter = pendingService.tryDeliverToWaiter(chatSessionId, displayText);
          if (!deliveredToWaiter) {
            pendingService.queue(chatSessionId, displayText);
          }
          if (deliveredToWaiter) {
            setSessionHiddenUntilUserMessage(chatSessionId, false);
          }

          const agentId = resolvedRoute?.agentId || session.config.agentId || 'root-agent';
          try {
            const chatHistoryService = container.resolve(ChatHistoryService);
            await chatHistoryService.logUserMessage(chatSessionId, agentId, {
              content: displayText,
              timestamp: new Date(),
              metadata: {
                source: 'queued_user_message',
                sourceDetail: 'voice_barge_in',
              },
            });
          } catch (logError) {
            voiceLog('⚠️ [WakeWord] Failed to log barge-in message:', logError);
          }
          try {
            const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
            const sessionPath = storageManager.getFullFilePath(['sessions', chatSessionId], {
              ensureParent: false,
            });
            const configPath = path.join(sessionPath, 'session-config.json');
            if (fs.existsSync(configPath)) {
              const rawConfig = fs.readFileSync(configPath, 'utf-8');
              const parsedConfig = JSON.parse(rawConfig) as {
                awaitingUserMessage?: boolean;
                hiddenUntilUserMessage?: boolean;
              };
              if (parsedConfig.awaitingUserMessage || parsedConfig.hiddenUntilUserMessage) {
                await updateSessionPrewarmState(sessionPath, {
                  hiddenUntilUserMessage: false,
                  awaitingUserMessage: false,
                  context: null,
                });
                setSessionHiddenUntilUserMessage(chatSessionId, false);
              }
            }
          } catch (error) {
            voiceLog(`⚠️ [WakeWord] Failed to update prewarm state: ${error}`);
          }
        } catch (error) {
          voiceLog('⚠️ [WakeWord] Failed to queue wake-word message:', error);
        }

        this.sendJson(session.ws, {
          type: 'queued_message',
          text: displayText,
          timestamp: Date.now(),
        });
        if (!deliveredToWaiter) {
          this.sendJson(session.ws, {
            type: 'warning',
            message: 'Session already active; message queued for follow-up.',
            timestamp: Date.now(),
          });
        }
      }
      this.sendJson(session.ws, {
        type: 'wake_word_listening',
        active: true,
        wakeWords: session.wakeWords,
      });
      return;
    }

    // NOTE: No text debounce here - the getActiveProviderInvocations() check later
    // handles concurrent invocations. Debouncing by text was breaking the flow where
    // first call (serverLoop=false) sets text, then second call (forceServerLoop=true)
    // gets incorrectly debounced even though LLM wasn't invoked yet.

    // IMPORTANT: Keep awaitingWakeWord = true during processing!
    // Previously we set it to false here, which allowed regular transcription
    // path to process audio while invokeSession was running (10-20 seconds).
    // This caused multiple concurrent invocations and the "stuck" issue.
    // The wake word utterance is already being processed through this path,
    // so we don't need to disable wake word gating.
    voiceConsoleLog(
      `👂 [WakeWord] Processing: "${normalizedText.slice(0, 50)}..." serverLoop=${session.config.serverLoop}`
    );

    const resetWakeWordLatch = () => {
      this.clearWakeWordDetectionLatch(session, 'utterance processed');
    };

    try {
      const target = route || this.resolveInvocationRoute(session);
      console.log('🎤 [VoiceWS:processWakeWordUtterance] Resolved target:', target);
      if (!target?.sessionId) {
        if (session.config.sessionId === 'wake-word-summon-listener') {
          voiceLog(`👂 [WakeWord] Summon-listener wake word handled without invocation target`);
          this.sendJson(session.ws, {
            type: 'wake_word_listening',
            active: true,
            wakeWords: session.wakeWords,
          });
          return;
        }
        console.warn('🎤 [VoiceWS:processWakeWordUtterance] No target session, skipping invoke');
        voiceLog(`⚠️ [WakeWord] No target session for wake-word utterance; skipping invoke`);
        return;
      }

      await this.clearPrewarmAwaitingState(
        target.sessionId,
        target.agentId || session.config.activeAgentId || session.config.agentId,
        'wake_word_utterance'
      );
      this.ensureTtsRouting(session, target.sessionId);

      // Send transcription to client for UI display (includes wake word for user visibility)
      // Only send if there's actual content
      if (normalizedText.length > 0) {
        this.sendJson(session.ws, {
          type: 'transcription',
          text: normalizedText,
          timestamp: Date.now(),
          fromWakeWord: true, // Flag to indicate this came from wake word detection
        });
      }

      // Replay request handling - do not invoke LLM, just replay last audio/transcription
      if (isReplayRequest(normalizedText)) {
        await this.handleReplayLastAudio(session);
        return;
      }

      // If server loop is enabled (or forced for text_message), invoke the session
      console.log('🎤 [VoiceWS:processWakeWordUtterance] serverLoop check:', {
        serverLoop: session.config.serverLoop,
        effectiveServerLoop,
        targetSessionId: target?.sessionId,
        targetAgentId: target?.agentId,
      });
      if (effectiveServerLoop) {
        try {
          const agentId = target.agentId || 'root-agent';
          const chatSessionId = target.sessionId;
          console.log(
            '🎤 [VoiceWS:processWakeWordUtterance] Server loop enabled, checking for existing invocations'
          );

          const existing = getActiveProviderInvocations().find(
            entry => entry.sessionId === chatSessionId && entry.status === 'active'
          );
          if (existing) {
            console.log('🎤 [VoiceWS:processWakeWordUtterance] Session already active');
            console.log(
              '🎤 [VoiceWS:processWakeWordUtterance] Session still active, queueing message'
            );
            if (displayText.length > 0) {
              try {
                // Queue for x_aglit_user_msg injection on the next tool response.
                const pendingService = container.resolve(PendingUserMessageService);
                const deliveredToWaiter = pendingService.tryDeliverToWaiter(
                  chatSessionId,
                  displayText
                );
                if (!deliveredToWaiter) {
                  pendingService.queue(chatSessionId, displayText);
                }
                voiceLog(`🧩 [WakeWord] Queued barge-in message for next tool response`);
                try {
                  const chatHistoryService = container.resolve(ChatHistoryService);
                  await chatHistoryService.logUserMessage(chatSessionId, agentId, {
                    content: displayText,
                    timestamp: new Date(),
                    metadata: {
                      source: 'queued_user_message',
                      sourceDetail: 'voice_barge_in',
                    },
                  });
                } catch (logError) {
                  voiceLog('⚠️ [WakeWord] Failed to log barge-in message:', logError);
                }
              } catch (error) {
                voiceLog('⚠️ [WakeWord] Failed to queue barge-in message:', error);
              }
            }

            // Send queued_message event to client for UI display (without speaking)
            this.sendJson(session.ws, {
              type: 'queued_message',
              text: displayText, // Show what the user said, not a generic phrase
              timestamp: Date.now(),
            });
            if (chatSessionId) {
              emitEventToSession(chatSessionId, {
                type: 'queued_message',
                text: displayText,
                timestamp: Date.now(),
              });
            }

            this.sendJson(session.ws, {
              type: 'warning',
              message: 'Session already active; message queued for follow-up.',
              timestamp: Date.now(),
            });
            this.sendJson(session.ws, {
              type: 'wake_word_listening',
              active: true,
              wakeWords: session.wakeWords,
            });
            return;
          }

          let reservedInvocation = false;
          if (chatSessionId) {
            this.invocationStarting.add(chatSessionId);
            reservedInvocation = true;
          }

          // Check for pending approvals before invoking.
          // Resolve with the same shared text/voice rule: explicit approve -> approve, otherwise reject.
          const { PausedToolService: PTS } = require('../agent/paused-tool-service');
          const pausedToolService = container.resolve(PTS) as any;
          const pendingApprovals =
            pausedToolService.listPendingApprovalsForSession?.(chatSessionId) || [];

          if (pendingApprovals.length > 0) {
            const handledPendingApproval = await this.handlePendingApprovalUtterance(
              session,
              normalizedText,
              chatSessionId,
              {
                wakeWordDetected: hasWakeWordInUtterance,
                wakeWordExplicitlyDetected: hasExplicitWakeWordInUtterance,
              }
            );
            if (reservedInvocation) {
              this.invocationStarting.delete(chatSessionId);
            }

            if (handledPendingApproval) {
              this.sendJson(session.ws, {
                type: 'wake_word_listening',
                active: true,
                wakeWords: session.wakeWords,
              });
              return;
            }
            voiceLog(
              `🎤 [WakeWord] Pending approval utterance unresolved; continuing through normal wake-word flow`
            );
          }

          console.log('🎤 [VoiceWS:processWakeWordUtterance] Starting server-side invocation:', {
            agentId,
            chatSessionId,
            textPreview: normalizedText?.slice(0, 50),
          });
          try {
            await this.startServerSideInvocation(session, normalizedText, agentId, chatSessionId);
          } finally {
            if (reservedInvocation) {
              this.invocationStarting.delete(chatSessionId);
            }
          }
          console.log('🎤 [VoiceWS:processWakeWordUtterance] Server-side invocation completed');

          // Response complete - awaitingWakeWord is already true, just log
          voiceLog(`👂 [WakeWord] Response complete - continuing to await wake word`);

          // Notify client that we're ready for next wake word
          this.sendJson(session.ws, {
            type: 'wake_word_listening',
            active: true,
            wakeWords: session.wakeWords,
          });
        } catch (err) {
          console.error('🎤 [VoiceWS:processWakeWordUtterance] Failed to invoke session:', err);
          voiceLog(`⚠️ [WakeWord] Failed to invoke session:`, err);
          // awaitingWakeWord is already true, just notify client
          this.sendJson(session.ws, {
            type: 'wake_word_listening',
            active: true,
            wakeWords: session.wakeWords,
          });
        }
      } else {
        console.log(
          '🎤 [VoiceWS:processWakeWordUtterance] Server loop NOT enabled, client handles response'
        );
        // If not in server loop mode, client will handle the response
        // awaitingWakeWord stays true, notify client
        this.sendJson(session.ws, {
          type: 'wake_word_listening',
          active: true,
          wakeWords: session.wakeWords,
        });
      }
    } finally {
      resetWakeWordLatch();
    }
  }

  /**
   * Handle utterance when there's a pending approval.
   * Uses the shared approval-message resolver so text/voice follow the same rules:
   * regex fast path for explicit approve/reject, then LLM fallback for ambiguous phrasing.
   */
  private async handlePendingApprovalUtterance(
    session: VoiceSession,
    text: string,
    chatSessionId: string,
    options?: { wakeWordDetected?: boolean; wakeWordExplicitlyDetected?: boolean }
  ): Promise<boolean> {
    const normalizedText = (text || '').trim();
    if (!normalizedText) {
      return false;
    }

    if (session.config.voiceBasedApprovalsEnabled !== true) {
      const errorMessage = 'Voice-based approvals are disabled. Enable them in Accessibility.';
      const spokenResponse = '${action:typing} Voice approvals are off. Use the approval buttons.';

      this.sendJson(session.ws, {
        type: 'voice_approval_result',
        sessionId: chatSessionId,
        agentId: session.config.activeAgentId || session.config.agentId || undefined,
        action: 'reject',
        success: false,
        errorMessage,
        spokenResponse,
        originalTranscription: normalizedText,
        timestamp: Date.now(),
      });

      if (/[a-z0-9]/i.test(spokenResponse.replace(/\$\{action:[^}]+\}/g, ''))) {
        void this.speakFiller(session, spokenResponse, session.config.language || 'en', 'approval');
      }
      return true;
    }

    const wakeWordRequired = session.wakeWordEnabled && session.wakeWords.length > 0;
    const wakeWordCheck = wakeWordRequired
      ? voiceWakeWordService.checkForWakeWord(session.wakeWords, normalizedText)
      : null;
    const wakeWordDetected =
      options?.wakeWordDetected === true ||
      options?.wakeWordExplicitlyDetected === true ||
      wakeWordCheck?.detected === true;
    const textWithoutWakeWord = wakeWordDetected
      ? voiceWakeWordService.stripWakeWordPrefix(normalizedText, session.wakeWords) ||
        normalizedText
      : normalizedText;
    if (wakeWordRequired && !wakeWordDetected) {
      voiceLog(
        `🎤 [VoiceWS] Pending approval utterance ignored (wake word not detected): "${normalizedText}"`
      );
      voiceConsoleLog(
        `🎤 [VoiceWS:STT] Approval ignored session=${chatSessionId} wakeWordRequired=true wakeWordDetected=false raw="${normalizedText.slice(0, 120)}"`
      );
      return false;
    }

    const approvalText = textWithoutWakeWord.trim();
    if (!approvalText) {
      return false;
    }

    voiceConsoleLog(`🎤 [VoiceWS] Resolving pending approval from utterance: "${approvalText}"`);
    voiceConsoleLog(
      `🎤 [VoiceWS:STT] Approval utterance session=${chatSessionId} wakeWordRequired=${wakeWordRequired} wakeWordDetected=${wakeWordDetected} raw="${normalizedText.slice(0, 120)}" approvalText="${approvalText.slice(0, 120)}"`
    );

    try {
      const agentService = container.resolve(AgentManagementService);
      const resolution = await agentService.resolvePendingApprovalFromUserMessage({
        sessionId: chatSessionId,
        message: approvalText,
        language: session.config.language,
      });
      voiceLog(
        `🎤 [VoiceWS] Pending approval classifier result: handled=${resolution.handled} action=${resolution.action ?? 'none'} success=${resolution.success}`
      );
      voiceConsoleLog(
        `🎤 [VoiceWS:STT] Approval classifier session=${chatSessionId} handled=${resolution.handled} action=${resolution.action ?? 'none'} success=${resolution.success}`
      );

      if (!resolution.handled) {
        voiceLog(
          `🎤 [VoiceWS] Pending approval utterance not resolved; routing through normal intent flow`
        );
        return false;
      }

      this.clearSpeechQueue(session);
      session.ttsBuffer = '';
      session.ttsQueue = [];
      session.ttsPlaying = false;

      const approvalSummary = this.getApprovalResultSummary(resolution.result, resolution.success);
      const action = resolution.action || 'reject';
      const operationSucceeded = resolution.success && approvalSummary.success;
      const spokenResponse =
        action === 'approve'
          ? operationSucceeded
            ? '${action:head_nod_yes} Tool approved. Proceeding now.'
            : '${action:shake_head_no} Approval not confirmed.'
          : '';

      if (operationSucceeded) {
        const resolvedApprovalId =
          resolution.toolExecutionId || session.lastPendingApprovalId || undefined;
        if (resolvedApprovalId) {
          this.clearPendingApproval(session, resolvedApprovalId);
        } else {
          session.pendingApprovalToolIds?.clear();
        }
      }

      this.sendJson(session.ws, {
        type: 'voice_approval_result',
        sessionId: chatSessionId,
        agentId: session.config.activeAgentId || session.config.agentId || undefined,
        action,
        success: operationSucceeded,
        ...(resolution.toolExecutionId ? { toolExecutionId: resolution.toolExecutionId } : {}),
        ...(approvalSummary.errorMessage ? { errorMessage: approvalSummary.errorMessage } : {}),
        ...(resolution.error ? { errorMessage: resolution.error } : {}),
        spokenResponse,
        result: resolution.result,
        originalTranscription: normalizedText,
        timestamp: Date.now(),
      });
      voiceConsoleLog(
        `🎤 [VoiceWS:STT] Emitted voice_approval_result session=${chatSessionId} action=${action} success=${operationSucceeded} toolExecutionId=${resolution.toolExecutionId ?? 'none'}`
      );

      if (/[a-z0-9]/i.test(spokenResponse.replace(/\$\{action:[^}]+\}/g, ''))) {
        void this.speakFiller(session, spokenResponse, session.config.language || 'en', 'approval');
      }

      intentLog(action, approvalText, 'high', operationSucceeded ? 'handled' : 'failed');
      this.resetApprovalPromptState(session);
      if (session.wakeWordEnabled) {
        session.awaitingWakeWord = true;
      }
      return true;
    } catch (error) {
      console.error(`❌ [VoiceWS] Error handling pending approval utterance:`, error);
      return false;
    }
  }
}

// Singleton instance
export const voiceWebSocketService = new VoiceWebSocketService();
