import { createCustomerHostVoiceSocket } from '../api/customer-host-voice';
import { isCustomerHostGuestView } from '../api/customer-host-transport';
/**
 * Singleton Voice Service Store
 *
 * Manages a SINGLE WebSocket connection for the entire app.
 * All voice functionality (wake word detection, transcription, TTS)
 * flows through this single connection.
 *
 * Architecture:
 * - Main window: Owns the WebSocket, forwards events to overlay via IPC
 * - Overlay window: IPC bridge mode - no WebSocket, receives events via IPC
 *
 * Routing logic:
 * 1. Wake word detected → find matching agent(s)
 * 2. If multiple agents match → route to frontmost window's agent
 * 3. Route transcription to that agent's session
 */

import { create } from 'zustand';
import { subscribeWithSelector } from 'zustand/middleware';
import { CARTESIA_VOICE_AGENT_VOICE_IDS } from '@aglit-ai/types';
import { runtimeAPI } from '../api/runtime-api';
import { encryptVoiceSocketMessages } from '../utils/encrypted-voice-socket';
import {
  getRemoteSessionClientId, getRemoteSessionToken, getAccessTokenFromCookie, getRemoteUserToken, } from '../config/api';
import { voiceWebSocketProtocols } from '../config/voice-websocket-auth';
import { useProviderSettingsStore } from './providerSettingsStore';

// Re-export types for consumers
export type { VoiceEvent, SpeakerSegment } from '../hooks/useAudioRecorder';
import type { VoiceEvent, SpeakerSegment } from '../hooks/useAudioRecorder';

interface MobileNativeVoiceTransport {
  isAvailable?: boolean;
  supportsVoiceHeaders?: boolean;
  start: (payload: {
    wsUrl: string;
    configJson: string;
    aesKeyBase64?: string | null;
    employeeId?: string | null;
    sessionId?: string | null;
    title?: string | null;
  }) => Promise<unknown>;
  stop: () => Promise<unknown>;
  sendMessage?: (messageJson: string) => boolean;
}

function getMobileNativeVoiceTransport(): MobileNativeVoiceTransport | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const transport = (window as Window & { __AGLIT_NATIVE_VOICE_TRANSPORT__?: unknown })
    .__AGLIT_NATIVE_VOICE_TRANSPORT__;
  if (!transport || typeof transport !== 'object') {
    return null;
  }
  const candidate = transport as Partial<MobileNativeVoiceTransport>;
  if (typeof candidate.start !== 'function' || typeof candidate.stop !== 'function') {
    return null;
  }
  return candidate as MobileNativeVoiceTransport;
}

function isSecondaryElectronWindow(): boolean {
  if (typeof window === 'undefined') return false;
  const role = (window as { __AGLIT_WINDOW_ROLE__?: string }).__AGLIT_WINDOW_ROLE__;
  if (role && role !== 'main') {
    return true;
  }
  return false;
}

// ─── Types ────────────────────────────────────────────────────────────────────

type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

/**
 * Reasons why the voice service should be connected.
 * The service connects when any reason is active, disconnects when none are.
 */
export type ConnectionReason = 'interactiveLearning' | 'wakeWordSummon' | 'voiceChat';

interface AgentSubscription {
  employeeId: string;
  agentName?: string;
  sessionId: string;
  wakeWords: string[];
  serverLoop: boolean;
  summonedViaWakeWord?: boolean;
  ttsVoice?: string | null;
  ttsSpeed?: number | null;
  /** Callback when this agent should handle a transcription */
  onTranscription?: (text: string, speakers?: SpeakerSegment[]) => void;
  /** Callback for voice events routed to this agent */
  onEvent?: (event: VoiceEvent) => void;
  /** Callback for TTS audio */
  onTTSAudio?: (audioData: ArrayBuffer) => void;
}

interface PendingTextMessage {
  id: string;
  text: string;
  employeeId: string;
  sessionId: string;
  enqueuedAt: number;
}

const DEFAULT_TTS_VOICE = CARTESIA_VOICE_AGENT_VOICE_IDS.masculine;
const DEFAULT_TTS_SPEED = 1.2;

const canonicalizeWakeWords = (wakeWords: string[]): string[] => {
  const seen = new Set<string>();
  const canonical: string[] = [];
  for (const wakeWord of wakeWords) {
    const normalized = normalizeWakeWord(wakeWord);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    canonical.push(normalized);
  }
  canonical.sort();
  return canonical;
};

const buildConfigPayload = (
  state: VoiceServiceState,
  primarySub: AgentSubscription,
  wakeWords: string[]
): Record<string, unknown> => {
  const isWakeWordSummonListener = primarySub.employeeId === 'wake-word-summon-listener';
  const shouldDisableWakeWord =
    !isWakeWordSummonListener &&
    primarySub.serverLoop &&
    state.connectionReasons.has('voiceChat');

  return {
    // Persist user utterance clips when the user has explicitly enabled continuous
    // listening (wake word summon) or explicitly opened voice chat.
    //
    // This does not change wake word/VAD behavior; it only enables server-side
    // audio persistence for each VAD-delimited utterance.
    saveUserAudioClips:
      state.connectionReasons.has('voiceChat') || state.connectionReasons.has('wakeWordSummon'),
    type: 'config',
    sessionId: primarySub.sessionId,
    employeeId: primarySub.employeeId,
    agentName: primarySub.agentName,
    wakeWords: canonicalizeWakeWords(wakeWords),
    serverLoop: primarySub.serverLoop,
    summonedViaWakeWord: primarySub.summonedViaWakeWord === true,
    // Keep summon-listener wake-word gating enabled, but disable it for active
    // server-loop voice chats so users can speak immediately in both dev/prod.
    disableWakeWord: shouldDisableWakeWord,
    interactiveLearningEnabled: state.interactiveLearningEnabled,
    diarize: state.interactiveLearningDiarizationEnabled,
    sampleRate: state.sampleRate,
    // Send null explicitly to clear (don't use ?? undefined which omits the key)
    activeSessionId: state.activeSessionId,
    activeEmployeeId: state.activeEmployeeId,
    ttsVoice: isWakeWordSummonListener ? undefined : (primarySub.ttsVoice ?? DEFAULT_TTS_VOICE),
    ttsSpeed: isWakeWordSummonListener ? undefined : (primarySub.ttsSpeed ?? DEFAULT_TTS_SPEED),
    speakReasoningEnabled: useProviderSettingsStore.getState().speakReasoningEnabled,
    voiceBasedApprovalsEnabled: useProviderSettingsStore.getState().voiceBasedApprovalsEnabled,
  };
};

const normalizeVoiceSessionId = (sessionId?: string | null): string => {
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : '';
  const normalized = trimmed.toLowerCase();
  if (!trimmed || normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
    return '';
  }
  return trimmed;
};

const prepareConfigSubscription = (
  subscription: AgentSubscription
): {
  subscription: AgentSubscription;
  sessionId: string;
  shouldRequestInit: boolean;
} => {
  const rawSessionId =
    typeof subscription.sessionId === 'string' ? subscription.sessionId.trim() : '';
  const isWakeWordSummonListener = subscription.employeeId === 'wake-word-summon-listener';
  // Preserve the wake-word listener sentinel session id for backend config/dedup.
  const sessionId = isWakeWordSummonListener
    ? rawSessionId || 'wake-word-summon-listener'
    : normalizeVoiceSessionId(rawSessionId);
  const shouldRequestInit = !sessionId && subscription.serverLoop && !isWakeWordSummonListener;
  return {
    subscription: sessionId ? { ...subscription, sessionId } : { ...subscription, sessionId: '' },
    sessionId,
    shouldRequestInit,
  };
};

const selectPrimaryConfigSubscription = (
  state: Pick<VoiceServiceState, 'activeEmployeeId' | 'connectionReasons'>,
  subscriptions: Map<string, AgentSubscription>,
  preferredEmployeeId?: string | null
): AgentSubscription | undefined => {
  const preferredSub = preferredEmployeeId ? subscriptions.get(preferredEmployeeId) : undefined;

  if (
    preferredSub &&
    preferredSub.employeeId !== 'wake-word-summon-listener' &&
    preferredSub.serverLoop
  ) {
    return preferredSub;
  }

  const voiceChatReasonActive = state.connectionReasons.has('voiceChat');
  if (voiceChatReasonActive) {
    const activeSub = state.activeEmployeeId ? subscriptions.get(state.activeEmployeeId) : undefined;
    if (
      activeSub &&
      activeSub.employeeId !== 'wake-word-summon-listener' &&
      activeSub.serverLoop &&
      normalizeVoiceSessionId(activeSub.sessionId)
    ) {
      return activeSub;
    }

    const anyActiveVoiceChatSub = Array.from(subscriptions.values()).find(
      sub =>
        sub.employeeId !== 'wake-word-summon-listener' &&
        sub.serverLoop &&
        normalizeVoiceSessionId(sub.sessionId)
    );
    if (anyActiveVoiceChatSub) {
      return anyActiveVoiceChatSub;
    }
  }

  if (preferredSub) {
    return preferredSub;
  }

  const serverLoopSub = Array.from(subscriptions.values()).find(
    sub => sub.serverLoop && sub.employeeId !== 'wake-word-summon-listener'
  );
  if (serverLoopSub) {
    return serverLoopSub;
  }

  const summonSub = subscriptions.get('wake-word-summon-listener');
  if (summonSub) {
    return summonSub;
  }

  return subscriptions.values().next().value;
};

interface VoiceServiceState {
  // Connection state
  connectionState: ConnectionState;
  error: string | null;

  // Connection reasons - service connects when any reason is active
  connectionReasons: Set<ConnectionReason>;

  // Audio state
  isCapturing: boolean;
  audioLevel: number;
  isSpeaking: boolean;
  isTTSPlaying: boolean;
  lastSpeakingDurationMs: number; // Duration of last speech segment (vad_start to vad_end)

  // Current active session (which agent is handling commands)
  activeEmployeeId: string | null;
  activeSessionId: string | null;

  // Subscribed agents (multiple can subscribe, routing determines which handles)
  subscriptions: Map<string, AgentSubscription>;

  // Settings
  interactiveLearningEnabled: boolean;
  interactiveLearningDiarizationEnabled: boolean;
  sampleRate: number;

  // Actions
  connect: () => Promise<void>;
  disconnect: () => void;
  startCapture: (deviceId?: string) => Promise<void>;
  stopCapture: () => void;
  subscribe: (subscription: AgentSubscription) => () => void;
  unsubscribe: (employeeId: string) => void;
  setActiveAgent: (employeeId: string, sessionId: string) => void;
  clearActiveAgent: () => void;
  sendTextMessage: (text: string, employeeId: string, sessionId: string) => void;
  setTTSPlaying: (playing: boolean) => void;
  setInteractiveLearningEnabled: (enabled: boolean) => void;
  setInteractiveLearningDiarizationEnabled: (enabled: boolean) => void;

  // Connection reason management - auto connects/disconnects based on active reasons
  registerConnectionReason: (reason: ConnectionReason) => void;
  unregisterConnectionReason: (reason: ConnectionReason) => void;
  hasConnectionReason: (reason: ConnectionReason) => boolean;

  // Internal
  _ws: WebSocket | null;
  _mediaStream: MediaStream | null;
  _audioContext: AudioContext | null;
  _workletNode: AudioWorkletNode | null;
  _analyser: AnalyserNode | null;
  _animationFrame: number | null;
  _workletBlobUrl: string | null;
  _e2eEnabled: boolean;
  _shouldReconnect: boolean;
  _reconnectAttempts: number;
  _reconnectTimeout: NodeJS.Timeout | null;
  _closedAt4000Timestamp: number | null; // Track when closed with code 4000 to enforce cooldown
  _connectionInProgress: boolean; // Track when a connection attempt is in progress
  _captureGeneration: number;
  _captureInProgress: boolean; // Track when audio capture is being started
  _ttsStartTime: number;
  _ttsEndTime: number;
  _ttsNoiseFloor: number;
  _bargeInSent: boolean;
  _bargeInSpeechStart: number | null;
  _vadStartTimestamp: number | null; // Track when speech started for duration calculation
  _handleVoiceEvent: (msg: VoiceEvent) => void;
  _pendingTextMessages: PendingTextMessage[];
  _hasConfigAck: boolean;
  _lastSentConfigPayload: string | null;
  _lastWakeWordEvent: { text: string; timestamp: number } | null;
  _ipcUnsubscribe: (() => void) | null; // IPC event listener cleanup for overlay mode
  _overlayCapturePending: boolean;
  _overlayCaptureUnsubscribe: (() => void) | null;
  _nativeVoiceTransportActive: boolean;
  _nativeVoiceTransportStarting: boolean;
  _transportGeneration: number;
  _nativeVoiceTransportUnsubscribe: (() => void) | null;
}

type VoiceRoutingState = Pick<
  VoiceServiceState,
  'subscriptions' | 'activeEmployeeId' | 'activeSessionId' | 'connectionReasons'
>;

function findSubscriptionBySession(
  subscriptions: Map<string, AgentSubscription>,
  sessionId?: string | null
): AgentSubscription | undefined {
  const normalizedSessionId = normalizeVoiceSessionId(sessionId);
  if (!normalizedSessionId) {
    return undefined;
  }
  return Array.from(subscriptions.values()).find(
    sub => normalizeVoiceSessionId(sub.sessionId) === normalizedSessionId
  );
}

function resolveVoiceEventSubscription(
  state: VoiceRoutingState,
  eventSessionId?: string | null,
  eventEmployeeId?: string | null
): AgentSubscription | undefined {
  const normalizedEventSessionId = normalizeVoiceSessionId(eventSessionId);
  const normalizedEventEmployeeId = (eventEmployeeId ?? '').trim();

  if (normalizedEventEmployeeId) {
    const byAgent = state.subscriptions.get(normalizedEventEmployeeId);
    if (byAgent) {
      const byAgentSessionId = normalizeVoiceSessionId(byAgent.sessionId);
      if (
        !normalizedEventSessionId ||
        !byAgentSessionId ||
        byAgentSessionId === normalizedEventSessionId
      ) {
        return byAgent;
      }
    }
  }

  const byEventSession = findSubscriptionBySession(state.subscriptions, normalizedEventSessionId);
  if (byEventSession) {
    return byEventSession;
  }

  const activeByAgent = state.activeEmployeeId
    ? state.subscriptions.get(state.activeEmployeeId)
    : undefined;
  if (activeByAgent) {
    return activeByAgent;
  }

  const activeBySession = findSubscriptionBySession(state.subscriptions, state.activeSessionId);
  if (activeBySession) {
    return activeBySession;
  }

  const voiceChatSub = Array.from(state.subscriptions.values()).find(
    sub =>
      sub.employeeId !== 'wake-word-summon-listener' &&
      sub.serverLoop &&
      state.connectionReasons.has('voiceChat') &&
      normalizeVoiceSessionId(sub.sessionId)
  );
  if (voiceChatSub) {
    return voiceChatSub;
  }

  const nonSummonServerLoopSub = Array.from(state.subscriptions.values()).find(
    sub => sub.employeeId !== 'wake-word-summon-listener' && sub.serverLoop
  );
  if (nonSummonServerLoopSub) {
    return nonSummonServerLoopSub;
  }

  const nonSummonSub = Array.from(state.subscriptions.values()).find(
    sub => sub.employeeId !== 'wake-word-summon-listener'
  );
  if (nonSummonSub) {
    return nonSummonSub;
  }

  return (
    state.subscriptions.get('wake-word-summon-listener') ??
    state.subscriptions.values().next().value
  );
}

function resolveVoiceForwardSessionId(
  state: VoiceRoutingState,
  eventSessionId?: string | null
): string {
  const normalizedEventSessionId = normalizeVoiceSessionId(eventSessionId);
  if (normalizedEventSessionId) {
    return normalizedEventSessionId;
  }

  const activeSessionId = normalizeVoiceSessionId(state.activeSessionId);
  if (activeSessionId) {
    return activeSessionId;
  }

  const preferred = selectPrimaryConfigSubscription(
    state,
    state.subscriptions,
    state.activeEmployeeId
  );
  const preferredSessionId = normalizeVoiceSessionId(preferred?.sessionId);
  if (preferredSessionId) {
    return preferredSessionId;
  }

  const anyTrackedSession = Array.from(state.subscriptions.values()).find(sub =>
    normalizeVoiceSessionId(sub.sessionId)
  );
  return normalizeVoiceSessionId(anyTrackedSession?.sessionId);
}

// ─── Constants ────────────────────────────────────────────────────────────────

const MAX_RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAY_MS = 1000;
const BARGE_IN_GRACE_PERIOD_MS = 400;
const BARGE_IN_MIN_ENERGY = 0.012;
const BARGE_IN_MIN_SUSTAIN_MS = 450;
const TTS_SEND_MIN_ENERGY = 0.003;
const TTS_NOISE_FLOOR_ALPHA = 0.08;
const TTS_NOISE_FLOOR_HEADROOM = 0.002;
const TTS_SEND_NOISE_MARGIN = 0.0035;
const BARGE_IN_NOISE_MARGIN = 0.006;
const POST_TTS_SILENCE_MIN_ENERGY = 0.008;
const POST_TTS_SILENCE_MS = 400;
const MAX_PENDING_TEXT_MESSAGES = 25;
const MAX_PENDING_TEXT_AGE_MS = 8000;
const TRANSIENT_CONNECTION_ERRORS = new Set([
  'connection failed',
  'connection timeout',
  'websocket error',
]);

function isTransientConnectionError(errorMessage?: string | null): boolean {
  const normalized = (errorMessage || '').trim().toLowerCase();
  if (!normalized) return false;
  return TRANSIENT_CONNECTION_ERRORS.has(normalized);
}

function flushPendingTextMessages(
  ws: WebSocket,
  pending: PendingTextMessage[]
): PendingTextMessage[] {
  if (pending.length === 0) {
    return pending;
  }

  const now = Date.now();
  const remaining: PendingTextMessage[] = [];

  for (const message of pending) {
    if (now - message.enqueuedAt > MAX_PENDING_TEXT_AGE_MS) {
      console.warn('🎤 [VoiceService] Dropping stale queued message', {
        id: message.id,
        sessionId: message.sessionId,
        employeeId: message.employeeId,
        ageMs: now - message.enqueuedAt,
      });
      continue;
    }

    try {
      ws.send(
        JSON.stringify({
          type: 'text_message',
          text: message.text,
          employeeId: message.employeeId,
          sessionId: message.sessionId,
        })
      );
      console.log('🎤 [VoiceService] Flushed queued message', {
        id: message.id,
        sessionId: message.sessionId,
        employeeId: message.employeeId,
      });
    } catch (error) {
      console.warn('🎤 [VoiceService] Failed to flush queued message', {
        id: message.id,
        sessionId: message.sessionId,
        employeeId: message.employeeId,
        error,
      });
      remaining.push(message);
    }
  }

  return remaining;
}

function sendConfigPayloadIfChanged({
  ws,
  payload,
  reason,
  set,
  get,
}: {
  ws: WebSocket;
  payload: string;
  reason: string;
  set: (partial: Partial<VoiceServiceState>) => void;
  get: () => VoiceServiceState;
}): void {
  const currentState = get();
  if (currentState._lastSentConfigPayload === payload) {
    console.log(`🎤 [VoiceService] Skipping duplicate config payload (${reason})`);
    return;
  }
  ws.send(payload);
  set({ _lastSentConfigPayload: payload });
}

// Audio worklet processor code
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

// Lucas fuzzy patterns for wake word matching
const LUCAS_FUZZY_PATTERNS = new Set([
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
  'can you kiss',
  'dukka',
  'duka',
  'nuka',
  'ducas',
  'lookas',
]);

// ─── Helper Functions ─────────────────────────────────────────────────────────

function computePcmEnergy(pcmData: Int16Array): number {
  let sumSquares = 0;
  for (let i = 0; i < pcmData.length; i++) {
    const sample = pcmData[i] / 32768;
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / pcmData.length);
}

async function getWebSocketConnection(options?: { e2eEnabled?: boolean }): Promise<{
  url: string;
  protocols: string[];
}> {
  if(isCustomerHostGuestView())return { url: 'native-guest-voice:', protocols: [] };
  // Build the WebSocket path based on context
  const wsPath = '/voice/ws';

  // Use runtimeAPI.getStreamUrl() which handles remote/local routing properly.
  const httpUrl = runtimeAPI.getStreamUrl(wsPath);
  const baseOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
  const baseUrl = new URL(httpUrl, baseOrigin);
  const isRemote = runtimeAPI.isRemote();
  const sessionToken = isRemote ? getRemoteSessionToken() : null;
  const accessToken = isRemote ? getAccessTokenFromCookie() || getRemoteUserToken() : null;
  if (isRemote) {
    if (options?.e2eEnabled) {
      baseUrl.searchParams.set('e2e', '1');
    }
    const clientInstanceId = getRemoteSessionClientId();
    if (clientInstanceId) {
      baseUrl.searchParams.set('clientInstanceId', clientInstanceId);
    }
  }

  const unsignedUrl = baseUrl.toString();
  const signedUrl = isRemote
    ? await runtimeAPI.signSecurityUrl(unsignedUrl)
    : unsignedUrl;
  return {
    url: signedUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:'),
    protocols: isRemote ? voiceWebSocketProtocols(sessionToken, accessToken) : [],
  };
}

function normalizeWakeWord(value: string): string {
  return value.trim().toLowerCase();
}

function matchWakeWord(text: string, wakeWords: string[]): string | null {
  const lowerText = text.toLowerCase();

  for (const wakeWord of wakeWords) {
    const normalized = normalizeWakeWord(wakeWord);
    if (lowerText.includes(normalized)) {
      return wakeWord;
    }
  }

  // Check Lucas fuzzy patterns if any wake word contains "lucas"
  const hasLucasWakeWord = wakeWords.some(w => normalizeWakeWord(w).includes('lucas'));
  if (hasLucasWakeWord) {
    for (const pattern of LUCAS_FUZZY_PATTERNS) {
      if (lowerText.includes(pattern)) {
        return pattern;
      }
    }
  }

  return null;
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const useVoiceServiceStore = create<VoiceServiceState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    connectionState: 'disconnected',
    error: null,
    connectionReasons: new Set<ConnectionReason>(),
    isCapturing: false,
    audioLevel: 0,
    isSpeaking: false,
    isTTSPlaying: false,
    lastSpeakingDurationMs: 0,
    activeEmployeeId: null,
    activeSessionId: null,
    subscriptions: new Map(),
    interactiveLearningEnabled: false,
    interactiveLearningDiarizationEnabled: false,
    sampleRate: 16000,

    // Internal refs (not reactive)
    _ws: null,
    _mediaStream: null,
    _audioContext: null,
    _workletNode: null,
    _analyser: null,
    _animationFrame: null,
    _workletBlobUrl: null,
    _e2eEnabled: false,
    _shouldReconnect: false,
    _reconnectAttempts: 0,
    _reconnectTimeout: null,
    _closedAt4000Timestamp: null,
    _connectionInProgress: false,
    _captureGeneration: 0,
    _captureInProgress: false,
    _ttsStartTime: 0,
    _ttsEndTime: 0,
    _ttsNoiseFloor: 0,
    _bargeInSent: false,
    _bargeInSpeechStart: null,
    _vadStartTimestamp: null,
    _pendingTextMessages: [],
    _hasConfigAck: false,
    _lastSentConfigPayload: null,
    _lastWakeWordEvent: null,
    _ipcUnsubscribe: null,
    _overlayCapturePending: false,
    _overlayCaptureUnsubscribe: null,
    _nativeVoiceTransportActive: false,
    _nativeVoiceTransportStarting: false,
    _transportGeneration: 0,
    _nativeVoiceTransportUnsubscribe: null,

    // ─── Actions ──────────────────────────────────────────────────────────────

    connect: async () => {
      const state = get();
      if (state._nativeVoiceTransportStarting || state._nativeVoiceTransportActive) {
        return;
      }

      if (isSecondaryElectronWindow()) {
        console.log('🎤 [VoiceService] Skipping WebSocket connect - not in main window context');
        return;
      }

      // ─── WebSocket Mode (Main Window) ───────────────────────────────────────
      if (state._ws?.readyState === WebSocket.OPEN) {
        console.log('🎤 [VoiceService] Already connected');
        return;
      }
      if (state._ws?.readyState === WebSocket.CONNECTING) {
        console.log('🎤 [VoiceService] Already connecting (WS state)');
        return;
      }

      // Prevent duplicate connection attempts when connect() is called multiple times
      // before the first call completes (race condition)
      if (state._connectionInProgress) {
        console.log('🎤 [VoiceService] Already connecting (in progress)');
        return;
      }

      // Enforce cooldown after close code 4000 (replaced by new connection)
      // This prevents rapid reconnection loops when wake-word listener
      // competes with voice chat sessions
      if (state._closedAt4000Timestamp) {
        const timeSinceClose = Date.now() - state._closedAt4000Timestamp;
        const cooldownMs = 5000;
        if (timeSinceClose < cooldownMs) {
          console.log(
            `🎤 [VoiceService] Skipping connect - within ${cooldownMs}ms cooldown after 4000 close (${timeSinceClose}ms elapsed)`
          );
          return;
        }
        // Cooldown expired, clear the timestamp
        set({ _closedAt4000Timestamp: null });
      }

      // Mark connection as in progress BEFORE any async operations
      const generation = state._transportGeneration;
      const isCurrentConnection = () => get()._transportGeneration === generation;
      set({ connectionState: 'connecting', error: null, _connectionInProgress: true });

      try {
        const isRemoteContext = runtimeAPI.isRemote();
        let e2eEnabled = false;
        if (isRemoteContext) {
          const encryptionStatus = await runtimeAPI.ensureRemoteSessionEncryptionReady({
            source: 'voice-service',
          });
          if (!isCurrentConnection()) return;
          if (!encryptionStatus.ready || !encryptionStatus.e2eEnabled) {
            set({
              error:
                encryptionStatus.reason === 'client_key_mismatch'
                  ? 'Voice encryption keys need to be re-verified. Please re-authenticate.'
                  : 'Voice encryption not ready. Approve the device to enable voice.',
              connectionState: 'error',
              _connectionInProgress: false,
            });
            return;
          }
          e2eEnabled = encryptionStatus.e2eEnabled;
        }

        const connection = await getWebSocketConnection({ e2eEnabled });
        const wsUrl = connection.url;
        if (!isCurrentConnection()) return;
        console.log('🎤 [VoiceService] Connecting encrypted voice transport');

        const capturedCrypto = e2eEnabled ? await runtimeAPI.captureRemoteChannelCrypto() : null;
        if (!isCurrentConnection()) return;
        if (e2eEnabled && !capturedCrypto) throw new Error('Voice encryption context unavailable');
        const ws = isCustomerHostGuestView()?createCustomerHostVoiceSocket():new WebSocket(wsUrl, connection.protocols);
        ws.binaryType = 'arraybuffer';
        const voiceChannel = capturedCrypto ? encryptVoiceSocketMessages(ws, {
          verifiedIdentityFingerprint: capturedCrypto.verifiedIdentityFingerprint,
          requestNonce: new URL(wsUrl).searchParams.get('_nonce') ?? '', role: 'initiator',
          crypto: { encrypt: capturedCrypto.encrypt, decrypt: capturedCrypto.decrypt },
        }, error => {
          console.warn('🎤 [VoiceService] Voice channel failed:', error);
          set({ error: 'Voice encryption failed. Please reconnect.', connectionState: 'error' });
        }) : null;
        // Publish pending ownership so native handoff/End can retire it before open.
        set({ _ws: ws });

        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => {
            ws.close();
            reject(new Error('Connection timeout'));
          }, 5000);

          ws.onopen = () => {
            clearTimeout(timeout);
            resolve();
          };

          ws.onerror = () => {
            clearTimeout(timeout);
            reject(new Error('Connection failed'));
          };
          ws.onclose = () => {
            clearTimeout(timeout);
            reject(new Error('Connection failed'));
          };
        });
        if (!isCurrentConnection()) {
          ws.close();
          return;
        }

        // Don't send initial config here - wait for subscribe() to send it
        // This ensures config is sent with proper wake words from subscriptions
        // If there are existing subscriptions, send config now
        const latestState = get();
        if (latestState.subscriptions.size > 0) {
          const allWakeWords = Array.from(latestState.subscriptions.values()).flatMap(
            sub => sub.wakeWords
          );
          const uniqueWakeWords = [...new Set(allWakeWords)];

          // Find the primary subscription (prefer serverLoop=true)
          const primarySub = selectPrimaryConfigSubscription(
            latestState,
            latestState.subscriptions
          );

          if (primarySub) {
            const prepared = prepareConfigSubscription(primarySub);
            if (!prepared.sessionId && !prepared.shouldRequestInit) {
              console.warn('🎤 [VoiceService] Skipping config after connect (missing sessionId)', {
                employeeId: primarySub.employeeId,
                serverLoop: primarySub.serverLoop,
              });
            } else {
              console.log('🎤 [VoiceService] Sending config after connect', {
                sessionId: prepared.sessionId || '(init)',
                employeeId: primarySub.employeeId,
                serverLoop: primarySub.serverLoop,
              });
              sendConfigPayloadIfChanged({
                ws,
                payload: JSON.stringify(
                  buildConfigPayload(latestState, prepared.subscription, uniqueWakeWords)
                ),
                reason: 'connect',
                set,
                get,
              });
            }
          }
        }

        let receivedVoiceMessages = Promise.resolve();
        ws.onmessage = event => {
          receivedVoiceMessages = receivedVoiceMessages.then(async () => {
            const currentState = get();
            if (currentState._ws !== ws) {
              return;
            }

            const opened = voiceChannel ? await voiceChannel.open(event.data) : null;
            if (opened?.done) { ws.close(1000, 'Voice channel complete'); return; }
            // Only authenticated audio reaches playback and IPC.
            if (opened?.audio || (!voiceChannel && (event.data instanceof ArrayBuffer || event.data instanceof Blob))) {
              const processAudio = async (audioData: ArrayBuffer) => {
                // Forward TTS audio to overlay via IPC (main window only)
                const latestState = get();
                const forwardSessionId = resolveVoiceForwardSessionId(latestState);

                const routingState = get();
                const sub = resolveVoiceEventSubscription(
                  routingState,
                  forwardSessionId,
                  routingState.activeEmployeeId
                );
                sub?.onTTSAudio?.(audioData);
              };

              if (opened?.audio) {
                await processAudio(Uint8Array.from(opened.audio).buffer);
              } else if (event.data instanceof Blob) {
                await processAudio(await event.data.arrayBuffer());
              } else {
                await processAudio(event.data);
              }
              return;
            }
            const msg = voiceChannel ? opened?.payload : JSON.parse(event.data);
            get()._handleVoiceEvent(msg as VoiceEvent);
          }).catch(error => {
            console.warn('🎤 [VoiceService] Voice message rejected:', error);
            set({ error: 'Voice encryption failed. Please reconnect.', connectionState: 'error' });
          });
        };

        ws.onclose = event => {
          // Wait for queued receive verification before treating a transport close as clean.
          if (voiceChannel) void receivedVoiceMessages.then(() => {
            try { voiceChannel.assertReceiveComplete(); } catch {
              set({ error: 'Voice connection ended before authenticated completion. Reconnect to continue.' });
            }
          });
          const latest = get();
          console.log('🎤 [VoiceService] WebSocket closed:', {
            code: event.code,
            reason: event.reason || null,
            activeEmployeeId: latest.activeEmployeeId,
            activeSessionId: latest.activeSessionId,
            subscriptions: Array.from(latest.subscriptions.values()).map(sub => ({
              employeeId: sub.employeeId,
              sessionId: sub.sessionId,
              serverLoop: sub.serverLoop === true,
            })),
          });
          const currentState = get();
          if (currentState._ws !== ws) {
            return;
          }
          set({
            connectionState: 'disconnected',
            _ws: null,
            _connectionInProgress: false,
            _lastSentConfigPayload: null,
          });

          if (event.code === 4402) {
            if (typeof window !== 'undefined' && runtimeAPI.isRemote()) {
              window.dispatchEvent(
                new CustomEvent('remoteSessionAuthRequired', {
                  detail: { source: 'voice-service', reason: 'e2e_decrypt_failed' },
                })
              );
            }
            set({
              error: 'Voice encryption failed. Please re-authenticate.',
              connectionState: 'error',
              _shouldReconnect: false,
            });
            return;
          }

          // Server close codes 4000-4001 indicate intentional replacement:
          // - 4000: Connection replaced by new connection with same sessionId
          // - 4001: Wake-word-listener closed because voice session took priority
          // Use a longer delay before reconnecting to avoid fighting with the active session.
          // After 5 seconds, the voice session is likely done or stable.
          if (event.code === 4000 || event.code === 4001) {
            // Set cooldown timestamp to prevent other code paths from reconnecting immediately
            // (e.g., registerConnectionReason, startCapture)
            set({ _closedAt4000Timestamp: Date.now() });

            // Only reconnect if we still have connection reasons (e.g., wake word listener)
            if (currentState.connectionReasons.size > 0) {
              console.log(
                `🎤 [VoiceService] Connection closed by server (code ${event.code}), will retry in 5s`
              );
              const timeout = setTimeout(() => {
                const state = get();
                // Clear cooldown timestamp before reconnecting
                set({ _closedAt4000Timestamp: null });
                // Only reconnect if still disconnected and have reasons
                if (state.connectionState === 'disconnected' && state.connectionReasons.size > 0) {
                  get().connect();
                }
              }, 5000); // 5 second delay to let voice session stabilize
              set({ _reconnectTimeout: timeout });
            }
            return;
          }

          if (
            currentState._shouldReconnect &&
            currentState._reconnectAttempts < MAX_RECONNECT_ATTEMPTS
          ) {
            set({ _reconnectAttempts: currentState._reconnectAttempts + 1 });
            const timeout = setTimeout(() => {
              if (get()._shouldReconnect) {
                get().connect();
              }
            }, RECONNECT_DELAY_MS);
            set({ _reconnectTimeout: timeout });
          }
        };

        ws.onerror = () => {
          const currentState = get();
          if (currentState._ws !== ws) {
            return;
          }
          set({ error: 'WebSocket error', connectionState: 'error' });
        };

        set({
          _ws: ws,
          _e2eEnabled: e2eEnabled,
          connectionState: 'connected',
          _shouldReconnect: true,
          _reconnectAttempts: 0,
          _closedAt4000Timestamp: null, // Clear cooldown on successful connection
          _connectionInProgress: false, // Clear in-progress flag on success
          _hasConfigAck: false,
          _lastSentConfigPayload: null,
        });

        console.log('🎤 [VoiceService] Connected');
      } catch (err: any) {
        if (!isCurrentConnection()) return;
        const message = err?.message || 'Connection failed';
        console.error('❌ [VoiceService] Connection failed:', err);
        const state = get();
        const shouldRetryTransient =
          isTransientConnectionError(message) &&
          state.connectionReasons.size > 0 &&
          state._reconnectAttempts < MAX_RECONNECT_ATTEMPTS;

        if (shouldRetryTransient) {
          const nextAttempt = state._reconnectAttempts + 1;
          console.warn(
            `⚠️ [VoiceService] Transient connect failure (${message}); retrying (${nextAttempt}/${MAX_RECONNECT_ATTEMPTS})`
          );
          const timeout = setTimeout(() => {
            const latest = get();
            if (latest.connectionReasons.size > 0 && latest.connectionState !== 'connected') {
              get().connect();
            }
          }, RECONNECT_DELAY_MS);
          set({
            error: null,
            connectionState: 'disconnected',
            _connectionInProgress: false,
            _shouldReconnect: true,
            _reconnectAttempts: nextAttempt,
            _reconnectTimeout: timeout,
          });
          return;
        }

        set({ error: message, connectionState: 'error', _connectionInProgress: false });
      }
    },

    disconnect: () => {
      const state = get();
      console.log('🎤 [VoiceService] Disconnecting');

      set({
        _shouldReconnect: false,
        _transportGeneration: state._transportGeneration + 1,
        _ws: null,
        _connectionInProgress: false,
        _reconnectTimeout: null,
      });

      if (state._reconnectTimeout) {
        clearTimeout(state._reconnectTimeout);
      }

      // IPC bridge mode cleanup
      if (state._ipcUnsubscribe) {
        state._ipcUnsubscribe();
        set({
          _ipcUnsubscribe: null,
          connectionState: 'disconnected',
          _hasConfigAck: false,
          _lastSentConfigPayload: null,
        });
        console.log('🎤 [VoiceService] IPC bridge disconnected');
        return;
      }

      if (state._nativeVoiceTransportActive || state._nativeVoiceTransportStarting) {
        void getMobileNativeVoiceTransport()?.stop().catch(error => {
          console.warn('🎤 [VoiceService] Native voice transport stop failed:', error);
        });
        state._nativeVoiceTransportUnsubscribe?.();
        set({
          _nativeVoiceTransportActive: false,
          _nativeVoiceTransportStarting: false,
          _captureInProgress: false,
          _nativeVoiceTransportUnsubscribe: null,
          connectionState: 'disconnected',
          isCapturing: false,
          audioLevel: 0,
          _hasConfigAck: false,
          _lastSentConfigPayload: null,
          _pendingTextMessages: [],
        });
        return;
      }

      // WebSocket mode cleanup
      if (state._ws) {
        state._ws.close();
      }

      // Stop capture
      get().stopCapture();

      set({
        _ws: null,
        connectionState: 'disconnected',
        _reconnectTimeout: null,
        _hasConfigAck: false,
        _lastSentConfigPayload: null,
        _pendingTextMessages: [],
      });
    },

    startCapture: async (deviceId?: string) => {
      const state = get();

      if (state.isCapturing) {
        console.log('🎤 [VoiceService] Already capturing');
        return;
      }

      // ─── WebSocket Mode (Main Window) ───────────────────────────────────────
      // Prevent duplicate capture attempts when startCapture() is called multiple times
      // before the first call completes (race condition)
      if (state._captureInProgress) {
        console.log('🎤 [VoiceService] Capture already in progress');
        return;
      }

      // Mark capture as in progress BEFORE any async operations
      const captureGeneration = state._captureGeneration + 1;
      set({ _captureInProgress: true, _captureGeneration: captureGeneration });

      const nativeTransport = getMobileNativeVoiceTransport();
      if (nativeTransport) {
        // Native owns capture, playback and reconnects while the WebView is suspended.
        // Retire browser ownership before awaiting auth or starting the native socket.
        const generation = state._transportGeneration + 1;
        if (state._reconnectTimeout) clearTimeout(state._reconnectTimeout);
        set({
          _transportGeneration: generation,
          _nativeVoiceTransportStarting: true,
          _ws: null,
          _shouldReconnect: false,
          _reconnectTimeout: null,
          _closedAt4000Timestamp: null,
          _connectionInProgress: false,
          _lastSentConfigPayload: null,
          _hasConfigAck: false,
        });
        state._ws?.close();
        const isCurrentTransport = () => get()._transportGeneration === generation;
        try {
          console.log('🎤 [VoiceService] Starting native mobile voice transport');
          set({ error: null, connectionState: 'connecting' });

          const isRemoteContext = runtimeAPI.isRemote();
          let e2eEnabled = false;
          let aesKeyBase64: string | null = null;
          if (isRemoteContext) {
            const encryptionStatus = await runtimeAPI.ensureRemoteSessionEncryptionReady({
              source: 'voice-service-native',
            });
            if (!isCurrentTransport()) return;
            if (!encryptionStatus.ready || !encryptionStatus.e2eEnabled) {
              set({
                error:
                  encryptionStatus.reason === 'client_key_mismatch'
                    ? 'Voice encryption keys need to be re-verified. Please re-authenticate.'
                    : 'Voice encryption not ready. Approve the device to enable voice.',
                connectionState: 'error',
                _captureInProgress: false,
              });
              return;
            }
            e2eEnabled = encryptionStatus.e2eEnabled;
            aesKeyBase64 = encryptionStatus.aesKeyBase64;
          }

          const latestState = get();
          const allWakeWords = Array.from(latestState.subscriptions.values()).flatMap(
            sub => sub.wakeWords
          );
          const uniqueWakeWords = [...new Set(allWakeWords)];
          const primarySub = selectPrimaryConfigSubscription(
            latestState,
            latestState.subscriptions,
            latestState.activeEmployeeId
          );
          if (!primarySub) {
            set({
              error: 'No voice subscription available for native voice transport.',
              connectionState: 'error',
              _captureInProgress: false,
            });
            return;
          }

          const prepared = prepareConfigSubscription(primarySub);
          if (!prepared.sessionId && !prepared.shouldRequestInit) {
            set({
              error: 'No session ID available for native voice transport.',
              connectionState: 'error',
              _captureInProgress: false,
            });
            return;
          }

          const configJson = JSON.stringify(
            buildConfigPayload(latestState, prepared.subscription, uniqueWakeWords)
          );
          if (isRemoteContext && nativeTransport.supportsVoiceHeaders !== true) {
            set({
              error: 'Update Aglit to use encrypted remote voice.',
              connectionState: 'error',
              _captureInProgress: false,
            });
            return;
          }
          const connection = await getWebSocketConnection({
            e2eEnabled,
          });
          const wsUrl = connection.url;
          if (!isCurrentTransport()) return;
          if (e2eEnabled && !aesKeyBase64) {
            set({
              error: 'Native voice encryption key is unavailable.',
              connectionState: 'error',
              _captureInProgress: false,
            });
            return;
          }

          latestState._nativeVoiceTransportUnsubscribe?.();
          const onNativeVoiceEvent = (event: Event) => {
            if (!isCurrentTransport()) return;
            const detail = (event as CustomEvent).detail as
              | {
                  type?: string;
                  payload?: VoiceEvent;
                  payloadJson?: string;
                  message?: string;
                  audioLevel?: number;
                }
              | undefined;
            if (!detail || typeof detail !== 'object') {
              return;
            }
            if (detail.type === 'json') {
              try {
                const payload =
                  detail.payload ??
                  (typeof detail.payloadJson === 'string'
                    ? (JSON.parse(detail.payloadJson) as VoiceEvent)
                    : null);
                if (payload) {
                  get()._handleVoiceEvent(payload);
                }
              } catch (error) {
                console.warn('🎤 [VoiceService] Failed to parse native voice event:', error);
              }
              return;
            }
            if (detail.type === 'error') {
              set({
                error: detail.message ?? 'Native voice transport error',
                connectionState: 'error',
              });
              return;
            }
            if (detail.type === 'audio_level' && typeof detail.audioLevel === 'number') {
              set({ audioLevel: Math.max(0, Math.min(1, detail.audioLevel)) });
            }
          };
          window.addEventListener('aglit-native-voice-transport-event', onNativeVoiceEvent);
          const unsubscribeNativeVoice = () => {
            window.removeEventListener('aglit-native-voice-transport-event', onNativeVoiceEvent);
          };
          set({ _nativeVoiceTransportUnsubscribe: unsubscribeNativeVoice });

          await nativeTransport.start({
            wsUrl,
            configJson,
            aesKeyBase64,
            employeeId: prepared.subscription.employeeId,
            sessionId: prepared.sessionId,
            title: prepared.subscription.agentName ?? null,
          });
          if (!isCurrentTransport()) {
            // Native startup may finish after End's first stop request. Stop it
            // again unless a newer native session now owns the bridge.
            const current = get();
            if (!current._nativeVoiceTransportStarting && !current._nativeVoiceTransportActive) {
              await nativeTransport.stop().catch(error => {
                console.warn('🎤 [VoiceService] Cancelled native startup cleanup failed:', error);
              });
            }
            return;
          }

          set({
            connectionState: 'connected',
            _e2eEnabled: e2eEnabled,
            _hasConfigAck: true,
            _lastSentConfigPayload: configJson,
            _nativeVoiceTransportActive: true,
            _nativeVoiceTransportUnsubscribe: unsubscribeNativeVoice,
            isCapturing: true,
            _captureInProgress: false,
            audioLevel: 0,
          });
          console.log('🎤 [VoiceService] Native mobile voice transport started');
          return;
        } catch (err: any) {
          if (!isCurrentTransport()) return;
          get()._nativeVoiceTransportUnsubscribe?.();
          await nativeTransport.stop().catch(error => {
            console.warn('🎤 [VoiceService] Native voice failure cleanup failed:', error);
          });
          if (!isCurrentTransport()) return;
          console.error('❌ [VoiceService] Native voice transport failed:', err);
          set({
            _nativeVoiceTransportUnsubscribe: null,
            error: err?.message || 'Native voice transport failed',
            connectionState: 'error',
            _captureInProgress: false,
            isCapturing: false,
          });
          return;
        } finally {
          if (isCurrentTransport()) set({ _nativeVoiceTransportStarting: false });
        }
      }

      if (state.connectionState !== 'connected') {
        await get().connect();
      }

      if (get().connectionState !== 'connected') {
        const waitStart = Date.now();
        while (true) {
          const latestState = get();
          if (
            latestState.connectionState === 'connected' &&
            latestState._ws?.readyState === WebSocket.OPEN
          ) {
            break;
          }
          if (latestState.connectionState === 'error') {
            console.error('🎤 [VoiceService] Connection error before capture');
            set({ _captureInProgress: false });
            return;
          }
          if (Date.now() - waitStart > 5000) {
            console.error('🎤 [VoiceService] Timed out waiting for WebSocket to open');
            set({ _captureInProgress: false });
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }

      if (get()._captureGeneration !== captureGeneration) return;
      const ws = get()._ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        console.error('🎤 [VoiceService] WebSocket not connected');
        set({ _captureInProgress: false });
        return;
      }

      try {
        console.log('🎤 [VoiceService] Starting audio capture');

        // Clear any stale error before attempting capture
        set({ error: null });

        let stream: MediaStream;
        try {
          console.log('🎤 [VoiceService] Requesting microphone access');
          if (!navigator.mediaDevices?.getUserMedia) {
            throw new Error('mediaDevices.getUserMedia is unavailable');
          }
          // Get microphone
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              deviceId: deviceId ? { exact: deviceId } : undefined,
              channelCount: 1,
              sampleRate: state.sampleRate,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (error) {
          console.error('❌ [VoiceService] getUserMedia failed:', error);
          const message =
            error instanceof Error && error.message ? error.message : 'Microphone access failed';
          set({ _captureInProgress: false, error: message });
          return;
        }

        if (get()._captureGeneration !== captureGeneration) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const tracks = stream.getAudioTracks();
        if (tracks.length === 0) {
          console.error('❌ [VoiceService] No audio tracks available from microphone');
        } else {
          console.log('🎤 [VoiceService] Microphone track acquired:', {
            label: tracks[0].label,
            enabled: tracks[0].enabled,
            muted: tracks[0].muted,
            readyState: tracks[0].readyState,
            settings: tracks[0].getSettings(),
          });
        }

        const audioContext = new AudioContext({ sampleRate: state.sampleRate });
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.12;

        const source = audioContext.createMediaStreamSource(stream);
        source.connect(analyser);

        // Setup AudioWorklet
        const blob = new Blob([AUDIO_WORKLET_CODE], { type: 'application/javascript' });
        const workletUrl = URL.createObjectURL(blob);

        await audioContext.audioWorklet.addModule(workletUrl);
        if (get()._captureGeneration !== captureGeneration) {
          stream.getTracks().forEach(track => track.stop());
          await audioContext.close();
          URL.revokeObjectURL(workletUrl);
          return;
        }
        const workletNode = new AudioWorkletNode(audioContext, 'pcm-processor');

        const overlayMode = false;

        // Frame counter for logging
        let framesSent = 0;
        let framesDropped = 0;
        let framesSuppressedDuringTTS = 0;
        let framesSuppressedPostTTS = 0;
        let framesSentDuringTTS = 0;
        let lastLogTime = Date.now();
        const LOG_INTERVAL_MS = 5000; // Log every 5 seconds

        workletNode.port.onmessage = (e: MessageEvent<ArrayBuffer>) => {
          const currentState = get();
          const currentWs = currentState._ws;
          if (!currentWs || currentWs.readyState !== WebSocket.OPEN) {
            framesDropped++;
            // Log occasionally when WebSocket is not ready
            const now = Date.now();
            if (now - lastLogTime > LOG_INTERVAL_MS) {
              console.log('🎤 [VoiceService] Audio frames dropped (WS not ready):', {
                framesDropped,
                framesSent,
                wsReady: currentWs?.readyState,
              });
              lastLogTime = now;
            }
            return;
          }

          const pcmData = new Int16Array(e.data);
          const energy = computePcmEnergy(pcmData);
          const now = Date.now();
          let shouldSend = true;

          // Filter during TTS
          if (currentState.isTTSPlaying) {
            const timeSinceTTSStart = now - currentState._ttsStartTime;
            const baseline = currentState._ttsNoiseFloor;
            const baselineBargeThreshold = Math.max(
              BARGE_IN_MIN_ENERGY,
              baseline + BARGE_IN_NOISE_MARGIN
            );

            if (energy <= baselineBargeThreshold + TTS_NOISE_FLOOR_HEADROOM) {
              const blended =
                baseline === 0 ? energy : baseline + (energy - baseline) * TTS_NOISE_FLOOR_ALPHA;
              set({ _ttsNoiseFloor: blended });
            }

            const updatedBaseline = get()._ttsNoiseFloor;
            const bargeInThreshold = Math.max(
              BARGE_IN_MIN_ENERGY,
              updatedBaseline + BARGE_IN_NOISE_MARGIN
            );
            const sendThreshold = Math.max(
              TTS_SEND_MIN_ENERGY,
              updatedBaseline + TTS_SEND_NOISE_MARGIN
            );

            if (timeSinceTTSStart >= BARGE_IN_GRACE_PERIOD_MS && energy >= bargeInThreshold) {
              // Barge-in detection
              const state = get();
              if (!state._bargeInSent) {
                if (state._bargeInSpeechStart === null) {
                  set({ _bargeInSpeechStart: now });
                } else if (now - state._bargeInSpeechStart >= BARGE_IN_MIN_SUSTAIN_MS) {
                  set({ _bargeInSent: true, _bargeInSpeechStart: null });
                  // Notify active agent of barge-in
                  if (state.activeEmployeeId) {
                    const sub = state.subscriptions.get(state.activeEmployeeId);
                    sub?.onEvent?.({ type: 'interrupt', timestamp: now });
                  }
                }
              }
            }

            if (!overlayMode && energy < sendThreshold) {
              shouldSend = false;
              framesSuppressedDuringTTS++;
            }
          }

          // Filter echo tail after TTS
          const ttsEnd = get()._ttsEndTime;
          if (ttsEnd > 0) {
            const timeSinceTTSEnd = now - ttsEnd;
            if (timeSinceTTSEnd < POST_TTS_SILENCE_MS) {
              if (!overlayMode && energy < POST_TTS_SILENCE_MIN_ENERGY) {
                shouldSend = false;
                framesSuppressedPostTTS++;
              }
            } else {
              set({ _ttsEndTime: 0 });
            }
          }

          if (!shouldSend) {
            framesDropped++;
            return;
          }

          // The socket's captured channel serializes and encrypts audio with controls.
          currentWs.send(pcmData.buffer);
          framesSent++;
          if (currentState.isTTSPlaying) framesSentDuringTTS++;

          // Update lastLogTime for internal tracking
          if (now - lastLogTime > LOG_INTERVAL_MS) {
            const liveState = get();
            console.log('🎤 [VoiceService] Audio pipeline stats:', {
              sessionId: liveState.activeSessionId,
              overlayMode,
              isTTSPlaying: liveState.isTTSPlaying,
              framesSent,
              framesDropped,
              framesSentDuringTTS,
              framesSuppressedDuringTTS,
              framesSuppressedPostTTS,
            });
            lastLogTime = now;
          }
        };

        source.connect(workletNode);

        // Start audio level visualization
        const updateLevel = () => {
          const currentAnalyser = get()._analyser;
          if (!currentAnalyser) {
            set({ audioLevel: 0 });
            return;
          }

          const dataArray = new Uint8Array(currentAnalyser.fftSize);
          currentAnalyser.getByteTimeDomainData(dataArray);

          let sumSquares = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const normalized = (dataArray[i] - 128) / 128;
            sumSquares += normalized * normalized;
          }
          const rms = Math.sqrt(sumSquares / dataArray.length);
          set({ audioLevel: Math.min(1, rms * 2.5) });

          if (get().isCapturing) {
            const frame = requestAnimationFrame(updateLevel);
            set({ _animationFrame: frame });
          }
        };

        const frame = requestAnimationFrame(updateLevel);

        set({
          _mediaStream: stream,
          _audioContext: audioContext,
          _workletNode: workletNode,
          _analyser: analyser,
          _workletBlobUrl: workletUrl,
          _animationFrame: frame,
          isCapturing: true,
          _captureInProgress: false, // Clear in-progress flag on success
        });

        console.log('🎤 [VoiceService] Audio capture started');
      } catch (err: any) {
        console.error('❌ [VoiceService] Failed to start capture:', err);
        set({ error: err.message, _captureInProgress: false });
      }
    },

    stopCapture: () => {
      const state = get();
      set({ _captureGeneration: state._captureGeneration + 1 });
      console.log('🎤 [VoiceService] Stopping audio capture');

      if (state._nativeVoiceTransportActive || state._nativeVoiceTransportStarting) {
        set({ _transportGeneration: state._transportGeneration + 1 });
        void getMobileNativeVoiceTransport()?.stop().catch(error => {
          console.warn('🎤 [VoiceService] Native voice transport stop failed:', error);
        });
        state._nativeVoiceTransportUnsubscribe?.();
        set({
          _nativeVoiceTransportActive: false,
          _nativeVoiceTransportStarting: false,
          _nativeVoiceTransportUnsubscribe: null,
          connectionState: 'disconnected',
          isCapturing: false,
          _captureInProgress: false,
          audioLevel: 0,
          _hasConfigAck: false,
          _lastSentConfigPayload: null,
        });
        return;
      }

      // ─── WebSocket Mode (Main Window) ───────────────────────────────────────
      if (state._animationFrame) {
        cancelAnimationFrame(state._animationFrame);
      }

      if (state._workletNode) {
        state._workletNode.disconnect();
      }

      if (state._mediaStream) {
        state._mediaStream.getTracks().forEach(track => track.stop());
      }

      if (state._audioContext) {
        state._audioContext.close().catch(() => {});
      }

      if (state._workletBlobUrl) {
        URL.revokeObjectURL(state._workletBlobUrl);
      }

      set({
        _mediaStream: null,
        _audioContext: null,
        _workletNode: null,
        _analyser: null,
        _animationFrame: null,
        _workletBlobUrl: null,
        isCapturing: false,
        _captureInProgress: false, // Also clear in-progress flag
        audioLevel: 0,
      });
    },

    subscribe: (subscription: AgentSubscription) => {
      const oldState = get();
      console.log(
        '🎤 [VoiceService] Agent subscribed:',
        subscription.employeeId,
        'sessionId:',
        subscription.sessionId,
        'serverLoop:',
        subscription.serverLoop,
        'wakeWords:',
        subscription.wakeWords
      );

      const newSubs = new Map(oldState.subscriptions);
      newSubs.set(subscription.employeeId, subscription);
      set({ subscriptions: newSubs });

      // If a server-loop subscription comes in before setActiveAgent, make it active
      const currentState = get();
      const activeSub = currentState.activeEmployeeId ? newSubs.get(currentState.activeEmployeeId) : null;
      if (subscription.serverLoop && (!activeSub || !activeSub.serverLoop)) {
        set({ activeEmployeeId: subscription.employeeId, activeSessionId: subscription.sessionId });
      }

      // Send config with aggregated wake words from all subscriptions
      // This ensures backend has correct wake words for detection
      // Get fresh state AFTER updating subscriptions to include any activeSessionId
      const state = get();
      const ws = state._ws;
      if (ws?.readyState === WebSocket.OPEN) {
        const allWakeWords = Array.from(newSubs.values()).flatMap(sub => sub.wakeWords);
        const uniqueWakeWords = [...new Set(allWakeWords)];

        const primarySub = selectPrimaryConfigSubscription(
          state,
          newSubs,
          subscription.serverLoop ? subscription.employeeId : null
        );
        if (!primarySub) {
          console.warn(
            '🎤 [VoiceService] Skipping config after subscribe (no primary subscription)'
          );
          return () => get().unsubscribe(subscription.employeeId);
        }
        const prepared = prepareConfigSubscription(primarySub);
        if (!prepared.sessionId && !prepared.shouldRequestInit) {
          console.warn('🎤 [VoiceService] Skipping config after subscribe (missing sessionId)', {
            primarySubId: primarySub.employeeId,
            primarySubServerLoop: primarySub.serverLoop,
            activeSessionId: state.activeSessionId,
            allSubscriptions: Array.from(newSubs.keys()),
          });
        } else {
          console.log('🎤 [VoiceService] Sending config after subscribe:', {
            primarySubId: primarySub.employeeId,
            primarySubSessionId: prepared.sessionId || '(init)',
            primarySubServerLoop: primarySub.serverLoop,
            activeSessionId: state.activeSessionId,
            allSubscriptions: Array.from(newSubs.keys()),
          });

          sendConfigPayloadIfChanged({
            ws,
            payload: JSON.stringify(
              buildConfigPayload(state, prepared.subscription, uniqueWakeWords)
            ),
            reason: 'subscribe',
            set,
            get,
          });
        }
      }

      // Return unsubscribe function
      return () => get().unsubscribe(subscription.employeeId);
    },

    unsubscribe: (employeeId: string) => {
      const state = get();
      console.log('🎤 [VoiceService] Agent unsubscribed:', employeeId, {
        wasActive: state.activeEmployeeId === employeeId,
        remainingSubscriptions: Array.from(state.subscriptions.keys()).filter(k => k !== employeeId),
      });

      const newSubs = new Map(state.subscriptions);
      newSubs.delete(employeeId);
      set({ subscriptions: newSubs });

      // Clear active agent if it was this one, but preserve activeSessionId
      // if another subscription still references the same session (e.g., overlay
      // lifecycle re-subscribing while the session is still active/paused).
      if (state.activeEmployeeId === employeeId) {
        const sessionStillTracked = Array.from(newSubs.values()).some(
          s => s.sessionId === state.activeSessionId
        );
        if (sessionStillTracked) {
          console.log(
            '🎤 [VoiceService] Clearing active agent but keeping activeSessionId (still tracked by another subscription)'
          );
          set({ activeEmployeeId: null });
        } else {
          console.log(
            '🎤 [VoiceService] Clearing active agent and session (no remaining subscriptions track it)'
          );
          set({ activeEmployeeId: null, activeSessionId: null });
        }
      }

      const ws = state._ws;
      if (ws?.readyState === WebSocket.OPEN && newSubs.size > 0) {
        const allWakeWords = Array.from(newSubs.values()).flatMap(sub => sub.wakeWords);
        const uniqueWakeWords = [...new Set(allWakeWords)];
        const primarySub = selectPrimaryConfigSubscription(state, newSubs);
        if (primarySub) {
          const prepared = prepareConfigSubscription(primarySub);
          if (!prepared.sessionId && !prepared.shouldRequestInit) {
            console.warn(
              '🎤 [VoiceService] Skipping config after unsubscribe (missing sessionId)',
              {
                primarySubId: primarySub.employeeId,
                primarySubServerLoop: primarySub.serverLoop,
              }
            );
          } else {
            sendConfigPayloadIfChanged({
              ws,
              payload: JSON.stringify(
                buildConfigPayload(state, prepared.subscription, uniqueWakeWords)
              ),
              reason: 'unsubscribe',
              set,
              get,
            });
          }
        }
      }
    },

    setActiveAgent: (employeeId: string, sessionId: string) => {
      console.log('🎤 [VoiceService] Setting active agent:', employeeId, sessionId);
      set({ activeEmployeeId: employeeId, activeSessionId: sessionId });

      // Update WebSocket config for this agent
      const state = get();
      const ws = state._ws;

      console.log('🎤 [VoiceService] setActiveAgent state:', {
        activeSessionId: state.activeSessionId,
        activeEmployeeId: state.activeEmployeeId,
        subscriptions: Array.from(state.subscriptions.entries()).map(([k, v]) => ({
          employeeId: k,
          sessionId: v.sessionId,
          serverLoop: v.serverLoop,
        })),
        wsOpen: ws?.readyState === WebSocket.OPEN,
      });

      if (ws?.readyState === WebSocket.OPEN && state.subscriptions.size > 0) {
        const allWakeWords = Array.from(state.subscriptions.values()).flatMap(sub => sub.wakeWords);
        const uniqueWakeWords = [...new Set(allWakeWords)];

        // Prefer the subscription matching the active agent, then any serverLoop=true, then any
        const primarySub = selectPrimaryConfigSubscription(state, state.subscriptions, employeeId);

        if (primarySub) {
          const prepared = prepareConfigSubscription(primarySub);
          if (!prepared.sessionId && !prepared.shouldRequestInit) {
            console.warn(
              '🎤 [VoiceService] Skipping config after setActiveAgent (missing sessionId)',
              {
                primarySubId: primarySub.employeeId,
                primarySubServerLoop: primarySub.serverLoop,
              }
            );
          } else {
            console.log('🎤 [VoiceService] setActiveAgent sending config:', {
              primarySubId: primarySub.employeeId,
              primarySubSessionId: prepared.sessionId || '(init)',
              activeSessionId: state.activeSessionId,
            });
            sendConfigPayloadIfChanged({
              ws,
              payload: JSON.stringify(
                buildConfigPayload(state, prepared.subscription, uniqueWakeWords)
              ),
              reason: 'setActiveAgent',
              set,
              get,
            });
          }
        }
      }
    },

    sendTextMessage: (text: string, employeeId: string, sessionId: string) => {

      const state = get();
      const ws = state._ws;
      if (state._nativeVoiceTransportActive) {
        const sent = getMobileNativeVoiceTransport()?.sendMessage?.(
          JSON.stringify({
            type: 'text_message',
            text,
            employeeId,
            sessionId,
          })
        );
        if (sent) {
          console.log('🎤 [VoiceService] Sent text message via native transport', {
            sessionId,
            employeeId,
          });
          return;
        }
      }
      if (!ws || ws.readyState !== WebSocket.OPEN || !state._hasConfigAck) {
        const queuedMessage: PendingTextMessage = {
          id: crypto.randomUUID(),
          text,
          employeeId,
          sessionId,
          enqueuedAt: Date.now(),
        };
        const nextQueue = [...state._pendingTextMessages, queuedMessage];
        const trimmedQueue =
          nextQueue.length > MAX_PENDING_TEXT_MESSAGES
            ? nextQueue.slice(nextQueue.length - MAX_PENDING_TEXT_MESSAGES)
            : nextQueue;
        if (nextQueue.length !== trimmedQueue.length) {
          console.warn('🎤 [VoiceService] Dropping oldest queued messages', {
            dropped: nextQueue.length - trimmedQueue.length,
          });
        }
        set({ _pendingTextMessages: trimmedQueue });
        console.warn('🎤 [VoiceService] Queued text message (awaiting WS/config)', {
          id: queuedMessage.id,
          sessionId,
          employeeId,
          queueSize: trimmedQueue.length,
          wsReady: ws?.readyState === WebSocket.OPEN,
          hasConfigAck: state._hasConfigAck,
        });
        return;
      }

      ws.send(
        JSON.stringify({
          type: 'text_message',
          text,
          employeeId,
          sessionId,
        })
      );
      console.log('🎤 [VoiceService] Sent text message', { sessionId, employeeId });
    },

    setTTSPlaying: (playing: boolean) => {
      const state = get();
      const wasTTSPlaying = state.isTTSPlaying;

      if (playing && !wasTTSPlaying) {
        set({
          isTTSPlaying: true,
          _ttsStartTime: Date.now(),
          _ttsEndTime: 0,
          _ttsNoiseFloor: 0,
          _bargeInSent: false,
          _bargeInSpeechStart: null,
        });

        const ws = state._ws;
        if (state._nativeVoiceTransportActive) {
          getMobileNativeVoiceTransport()?.sendMessage?.(JSON.stringify({ type: 'tts_start' }));
        }
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'tts_start' }));
        }
      } else if (!playing && wasTTSPlaying) {
        set({
          isTTSPlaying: false,
          _ttsEndTime: Date.now(),
          _ttsStartTime: 0,
          _ttsNoiseFloor: 0,
          _bargeInSent: false,
          _bargeInSpeechStart: null,
        });

        const ws = state._ws;
        if (state._nativeVoiceTransportActive) {
          getMobileNativeVoiceTransport()?.sendMessage?.(JSON.stringify({ type: 'tts_stop' }));
        }
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'tts_stop' }));
        }
      }
    },

    setInteractiveLearningEnabled: (enabled: boolean) => {
      set({ interactiveLearningEnabled: enabled });
    },

    setInteractiveLearningDiarizationEnabled: (enabled: boolean) => {
      set({ interactiveLearningDiarizationEnabled: enabled });
      const state = get();
      const ws = state._ws;
      if (!ws || ws.readyState !== WebSocket.OPEN || state.subscriptions.size === 0) {
        return;
      }

      const allWakeWords = Array.from(state.subscriptions.values()).flatMap(sub => sub.wakeWords);
      const uniqueWakeWords = [...new Set(allWakeWords)];
      const primarySub = selectPrimaryConfigSubscription(state, state.subscriptions);

      if (!primarySub) {
        return;
      }

      const prepared = prepareConfigSubscription(primarySub);
      if (!prepared.sessionId && !prepared.shouldRequestInit) {
        console.warn(
          '🎤 [VoiceService] Skipping config after setInteractiveLearningDiarizationEnabled (missing sessionId)',
          {
            primarySubId: primarySub.employeeId,
            primarySubServerLoop: primarySub.serverLoop,
          }
        );
        return;
      }

      sendConfigPayloadIfChanged({
        ws,
        payload: JSON.stringify(buildConfigPayload(state, prepared.subscription, uniqueWakeWords)),
        reason: 'setInteractiveLearningDiarizationEnabled',
        set,
        get,
      });
    },

    clearActiveAgent: () => {
      console.log('🎤 [VoiceService] Clearing active agent');
      set({ activeEmployeeId: null, activeSessionId: null });

      // Send config update to backend so it knows activeSessionId is cleared
      const state = get();
      const ws = state._ws;
      if (ws?.readyState === WebSocket.OPEN && state.subscriptions.size > 0) {
        const allWakeWords = Array.from(state.subscriptions.values()).flatMap(sub => sub.wakeWords);
        const uniqueWakeWords = [...new Set(allWakeWords)];
        const primarySub = selectPrimaryConfigSubscription(state, state.subscriptions);
        if (primarySub) {
          console.log('🎤 [VoiceService] Sending config after clearActiveAgent:', {
            primarySubId: primarySub.employeeId,
            activeSessionId: state.activeSessionId,
          });
          sendConfigPayloadIfChanged({
            ws,
            payload: JSON.stringify(buildConfigPayload(state, primarySub, uniqueWakeWords)),
            reason: 'clearActiveAgent',
            set,
            get,
          });
        }
      }
    },

    // ─── Connection Reason Management ────────────────────────────────────────────
    // The service auto-connects when any reason is registered
    // and auto-disconnects when all reasons are unregistered

    registerConnectionReason: (reason: ConnectionReason) => {
      const state = get();
      const newReasons = new Set(state.connectionReasons);
      const wasEmpty = newReasons.size === 0;
      newReasons.add(reason);
      set({ connectionReasons: newReasons });

      console.log(
        '🎤 [VoiceService] Registered connection reason:',
        reason,
        'total:',
        newReasons.size
      );

      // Auto-connect if this is the first reason and not already connected
      if (
        wasEmpty &&
        state.connectionState !== 'connected' &&
        state.connectionState !== 'connecting'
      ) {
        console.log('🎤 [VoiceService] Auto-connecting (first reason registered)');
        get()
          .connect()
          .catch(err => {
            console.error('❌ [VoiceService] Auto-connect failed:', err);
          });
      }
    },

    unregisterConnectionReason: (reason: ConnectionReason) => {
      const state = get();
      const newReasons = new Set(state.connectionReasons);
      newReasons.delete(reason);
      set({ connectionReasons: newReasons });

      console.log(
        '🎤 [VoiceService] Unregistered connection reason:',
        reason,
        'remaining:',
        newReasons.size
      );

      // Auto-disconnect if no reasons remain
      if (newReasons.size === 0 && state.connectionState !== 'disconnected') {
        console.log('🎤 [VoiceService] Auto-disconnecting (no reasons remaining)');
        get().disconnect();
      }
    },

    hasConnectionReason: (reason: ConnectionReason) => {
      return get().connectionReasons.has(reason);
    },

    // ─── Internal: Handle Voice Events ────────────────────────────────────────

    _handleVoiceEvent: (msg: VoiceEvent) => {
      const initialState = get();

      const eventSessionId =
        typeof (msg as { sessionId?: string }).sessionId === 'string'
          ? (msg as { sessionId?: string }).sessionId
          : typeof (msg as { data?: { sessionId?: string } }).data?.sessionId === 'string'
            ? (msg as { data?: { sessionId?: string } }).data?.sessionId
            : '';
      const eventEmployeeId =
        typeof (msg as { employeeId?: string }).employeeId === 'string'
          ? (msg as { employeeId?: string }).employeeId
          : typeof (msg as { data?: { employeeId?: string } }).data?.employeeId === 'string'
            ? (msg as { data?: { employeeId?: string } }).data?.employeeId
            : '';
      const normalizedEventEmployeeId = (eventEmployeeId ?? '').trim();
      const normalizedEventSessionId = normalizeVoiceSessionId(eventSessionId);

      if (msg.type === 'session_created' && normalizedEventSessionId) {
        const activeSessionId = normalizeVoiceSessionId(initialState.activeSessionId);
        const updates: Partial<VoiceServiceState> = {};
        if (!activeSessionId) {
          updates.activeSessionId = normalizedEventSessionId;
        }
        if (
          !initialState.activeEmployeeId &&
          normalizedEventEmployeeId &&
          normalizedEventEmployeeId !== 'wake-word-summon-listener'
        ) {
          updates.activeEmployeeId = normalizedEventEmployeeId;
        }
        if (Object.keys(updates).length > 0) {
          set(updates);
        }
        if (normalizedEventEmployeeId) {
          const existingSub = initialState.subscriptions.get(normalizedEventEmployeeId);
          if (existingSub && !normalizeVoiceSessionId(existingSub.sessionId)) {
            const updatedSubs = new Map(initialState.subscriptions);
            updatedSubs.set(normalizedEventEmployeeId, {
              ...existingSub,
              sessionId: normalizedEventSessionId,
            });
            set({ subscriptions: updatedSubs });
          }
        }
      }

      const state = get();
      const routedSub = resolveVoiceEventSubscription(
        state,
        normalizedEventSessionId,
        normalizedEventEmployeeId
      );
      const routedSubSessionId = normalizeVoiceSessionId(routedSub?.sessionId);
      const routedSubEmployeeId = routedSub?.employeeId ?? null;
      if (
        msg.type === 'transcription' ||
        msg.type === 'transcription_partial' ||
        msg.type === 'voice_approval_result'
      ) {
        console.log('🎤 [VoiceService:STT] Incoming voice event', {
          type: msg.type,
          eventSessionId: normalizedEventSessionId || null,
          eventEmployeeId: normalizedEventEmployeeId || null,
          routedEmployeeId: routedSubEmployeeId,
          routedSessionId: routedSubSessionId || null,
          hasRoutedSub: Boolean(routedSub),
          textPreview:
            typeof msg.text === 'string'
              ? msg.text.trim().slice(0, 120)
              : typeof msg.originalTranscription === 'string'
                ? msg.originalTranscription.trim().slice(0, 120)
                : null,
        });
      }

      switch (msg.type) {
        case 'vad_start':
          set({ isSpeaking: true, _vadStartTimestamp: msg.timestamp ?? Date.now() });
          break;

        case 'vad_end': {
          const vadStart = state._vadStartTimestamp;
          const vadEnd = msg.timestamp ?? Date.now();
          const durationMs = vadStart ? vadEnd - vadStart : 0;
          set({ isSpeaking: false, lastSpeakingDurationMs: durationMs, _vadStartTimestamp: null });
          break;
        }

        case 'wake_word_detected': {
          const wakeWord = msg.wakeWord || '';
          const text = msg.text || '';
          const sourceSessionIdRaw =
            typeof (msg as { sessionId?: string | null }).sessionId === 'string'
              ? (msg as { sessionId?: string }).sessionId!.trim()
              : '';
          const sourceEmployeeId = (msg as { employeeId?: string | null }).employeeId ?? null;

          console.log('🎤 [VoiceService] Wake word detected:', wakeWord, 'text:', text);

          const now = Date.now();
          const last = state._lastWakeWordEvent;
          if (last && last.text === text && now - last.timestamp < 1500) {
            console.log('🎤 [VoiceService] Skipping duplicate wake word event', {
              text,
              deltaMs: now - last.timestamp,
            });
            return;
          }
          set({ _lastWakeWordEvent: { text, timestamp: now } });

          const matchesWakeWord = (sub: AgentSubscription) =>
            matchWakeWord(wakeWord, sub.wakeWords) || matchWakeWord(text, sub.wakeWords);

          const activeSessionId = normalizeVoiceSessionId(state.activeSessionId);
          const activeSub = state.activeEmployeeId
            ? state.subscriptions.get(state.activeEmployeeId)
            : null;
          const activeSubSessionId = normalizeVoiceSessionId(activeSub?.sessionId);
          const hasActiveVoiceChatSession = Boolean(
            activeSub &&
            activeSub.employeeId !== 'wake-word-summon-listener' &&
            activeSub.serverLoop &&
            state.connectionReasons.has('voiceChat') &&
            activeSessionId &&
            activeSubSessionId &&
            activeSubSessionId === activeSessionId
          );
          const activeMatches = Boolean(
            activeSub && hasActiveVoiceChatSession && matchesWakeWord(activeSub)
          );
          const summonSub = state.subscriptions.get('wake-word-summon-listener');
          const summonMatches = Boolean(summonSub && matchesWakeWord(summonSub));
          const fromSummonListener =
            sourceSessionIdRaw.toLowerCase() === 'wake-word-summon-listener' ||
            sourceEmployeeId?.trim().toLowerCase() === 'wake-word-summon-listener';

          if (fromSummonListener && summonSub) {
            console.log('🎤 [VoiceService] Routing wake word from summon listener source');
            summonSub.onEvent?.(msg);
            return;
          }

          // Only route to an active chat when a real voice-chat session is active.
          if (activeSub && activeMatches) {
            console.log('🎤 [VoiceService] Routing wake word to active agent:', activeSub.employeeId);
            activeSub.onEvent?.(msg);
            return;
          }

          // Fall back to summon listener if no active chat matched.
          if (summonSub && summonMatches) {
            console.log('🎤 [VoiceService] Routing wake word to summon listener');
            summonSub.onEvent?.(msg);
            return;
          }

          // Last resort: prefer non-summon voice-chat subscriptions, then summon listener.
          const matchingSubs = Array.from(state.subscriptions.values()).filter(sub =>
            matchesWakeWord(sub)
          );
          const fallbackSub =
            matchingSubs.find(
              sub =>
                sub.employeeId !== 'wake-word-summon-listener' &&
                sub.serverLoop &&
                state.connectionReasons.has('voiceChat') &&
                normalizeVoiceSessionId(sub.sessionId)
            ) ??
            matchingSubs.find(
              sub =>
                sub.employeeId !== 'wake-word-summon-listener' &&
                normalizeVoiceSessionId(sub.sessionId)
            ) ??
            matchingSubs.find(sub => sub.employeeId === 'wake-word-summon-listener') ??
            matchingSubs[0];

          if (fallbackSub) {
            console.log('🎤 [VoiceService] Routing wake word to fallback subscription:', {
              employeeId: fallbackSub.employeeId,
              sessionId: fallbackSub.sessionId,
            });
            fallbackSub.onEvent?.(msg);
          }
          break;
        }
        case 'config_ack': {
          const ws = state._ws;
          set({ _hasConfigAck: true });
          if (ws?.readyState === WebSocket.OPEN && state._pendingTextMessages.length > 0) {
            const remaining = flushPendingTextMessages(ws, state._pendingTextMessages);
            set({ _pendingTextMessages: remaining });
          }
          break;
        }

        case 'transcription': {
          // While awaiting the wake word, the backend may still emit "display-only" transcriptions
          // for debugging/learning. These must NOT be routed into the active chat pipeline.
          const isDisplayOnlyAwaitingWakeWord =
            msg.intentResolved === true &&
            (msg as { reason?: string }).reason === 'awaiting_wake_word';
          if (isDisplayOnlyAwaitingWakeWord) {
            console.log(
              '🎤 [VoiceService:STT] Display-only final transcription (awaiting wake word)',
              {
                eventSessionId: normalizedEventSessionId || null,
                eventEmployeeId: normalizedEventEmployeeId || null,
                textPreview: (msg.text ?? '').trim().slice(0, 120),
              }
            );
            state.subscriptions.get('wake-word-summon-listener')?.onEvent?.(msg);
            break;
          }

          const transcriptionSub = routedSub;
          if (transcriptionSub) {
            // Fire onEvent first so consumers can see metadata (e.g. intentResolved) before deciding
            // whether to send the transcription to the conversation pipeline.
            transcriptionSub.onEvent?.(msg);
            transcriptionSub.onTranscription?.(msg.text || '', msg.speakers);
          } else {
            console.warn(
              '🎤 [VoiceService:STT] Dropped final transcription (no routed subscription)',
              {
                eventSessionId: normalizedEventSessionId || null,
                eventEmployeeId: normalizedEventEmployeeId || null,
                textPreview: (msg.text ?? '').trim().slice(0, 120),
              }
            );
          }
          break;
        }

        case 'transcription_partial': {
          // Same as final transcription: if the backend marks this as display-only while awaiting
          // a wake word, do not route into the active chat (avoids "early commit" sending).
          const isDisplayOnlyAwaitingWakeWord =
            msg.intentResolved === true &&
            (msg as { reason?: string }).reason === 'awaiting_wake_word';
          if (isDisplayOnlyAwaitingWakeWord) {
            console.log(
              '🎤 [VoiceService:STT] Display-only partial transcription (awaiting wake word)',
              {
                eventSessionId: normalizedEventSessionId || null,
                eventEmployeeId: normalizedEventEmployeeId || null,
                textPreview: (msg.text ?? '').trim().slice(0, 120),
              }
            );
            state.subscriptions.get('wake-word-summon-listener')?.onEvent?.(msg);
            break;
          }

          const sub = routedSub;
          sub?.onEvent?.(msg);
          if (!sub) {
            console.warn(
              '🎤 [VoiceService:STT] Dropped partial transcription (no routed subscription)',
              {
                eventSessionId: normalizedEventSessionId || null,
                eventEmployeeId: normalizedEventEmployeeId || null,
                textPreview: (msg.text ?? '').trim().slice(0, 120),
              }
            );
          }
          break;
        }

        case 'tts_start': {
          if (!state.isTTSPlaying) {
          }
          const sub = routedSub;
          sub?.onEvent?.(msg);
          break;
        }

        case 'tts_end': {
          if (state.isTTSPlaying) {
          }
          const sub = routedSub;
          sub?.onEvent?.(msg);
          break;
        }

        case 'error': {
          const message = msg.message || 'Voice error';
          set({ error: message, connectionState: 'error' });

          const code = (msg as { code?: string }).code;
          if (code === 'e2e_decrypt_failed') {
            if (typeof window !== 'undefined' && runtimeAPI.isRemote()) {
              window.dispatchEvent(
                new CustomEvent('remoteSessionAuthRequired', {
                  detail: { source: 'voice-service', reason: 'e2e_decrypt_failed' },
                })
              );
            }
            get().disconnect();
          }

          const sub = routedSub;
          sub?.onEvent?.(msg);
          break;
        }

        default:
          routedSub?.onEvent?.(msg);
          break;
      }
    },
  }))
);

// ─── Selectors ────────────────────────────────────────────────────────────────

export const selectIsConnected = (state: VoiceServiceState) =>
  state.connectionState === 'connected';

export const selectIsCapturing = (state: VoiceServiceState) => state.isCapturing;

export const selectAudioLevel = (state: VoiceServiceState) => state.audioLevel;

export const selectActiveEmployeeId = (state: VoiceServiceState) => state.activeEmployeeId;

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    const state = useVoiceServiceStore.getState();
    state.disconnect();
    useVoiceServiceStore.setState({
      connectionReasons: new Set(),
      subscriptions: new Map(),
      activeEmployeeId: null,
      activeSessionId: null,
      _pendingTextMessages: [],
      _hasConfigAck: false,
      error: null,
    });
    console.log('🎤 [VoiceService] HMR dispose: reset voice state');
  });
}
