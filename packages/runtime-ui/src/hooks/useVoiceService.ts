/**
 * useVoiceService Hook
 *
 * A React hook that wraps the singleton voiceServiceStore, providing
 * the same API as useAudioRecorder but using the shared voice service.
 *
 * This ensures all components share a single WebSocket connection for
 * voice functionality.
 *
 * IMPORTANT: This hook is LAZY - it doesn't connect until startRecording()
 * or connectWebSocket() is called. This allows it to be used in ChatDialog
 * without affecting text mode.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAgentStore } from '../stores/agentStore';
import { useVoiceServiceStore, type VoiceEvent } from '../stores/voiceServiceStore';
import type { SpeakerSegment } from './useAudioRecorder';

type RecordingState = 'idle' | 'connecting' | 'recording' | 'processing' | 'error';

export interface UseVoiceServiceOptions {
  /** Agent ID for this voice session */
  agentId: string;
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

export function useVoiceService(options: UseVoiceServiceOptions): UseVoiceServiceResult {
  const {
    agentId,
    sessionId,
    agentName,
    ttsVoiceOverride,
    ttsSpeedOverride,
    wakeWords = [],
    serverLoop = false,
    summonedViaWakeWord = false,
    disabled = false,
    isTTSPlaying = false,
    deviceId,
    debug = false,
    onTranscription,
    onPartialTranscription,
    onTranscriptionFiltered,
    onTTSAudio,
    onLLMResponse,
    onEvent,
    onBargeIn,
  } = options;

  // Store actions
  const connect = useVoiceServiceStore(state => state.connect);
  const startCapture = useVoiceServiceStore(state => state.startCapture);
  const stopCapture = useVoiceServiceStore(state => state.stopCapture);
  const subscribe = useVoiceServiceStore(state => state.subscribe);
  const setActiveAgent = useVoiceServiceStore(state => state.setActiveAgent);
  const clearActiveAgent = useVoiceServiceStore(state => state.clearActiveAgent);
  const setTTSPlaying = useVoiceServiceStore(state => state.setTTSPlaying);
  const sendTextMessageToStore = useVoiceServiceStore(state => state.sendTextMessage);
  const registerConnectionReason = useVoiceServiceStore(state => state.registerConnectionReason);
  const unregisterConnectionReason = useVoiceServiceStore(
    state => state.unregisterConnectionReason
  );

  // Store state
  const connectionState = useVoiceServiceStore(state => state.connectionState);
  const isCapturing = useVoiceServiceStore(state => state.isCapturing);
  const audioLevel = useVoiceServiceStore(state => state.audioLevel);
  const isSpeaking = useVoiceServiceStore(state => state.isSpeaking);
  const lastSpeakingDurationMs = useVoiceServiceStore(state => state.lastSpeakingDurationMs);
  const storeError = useVoiceServiceStore(state => state.error);
  const activeAgentId = useVoiceServiceStore(state => state.activeAgentId);
  const storeTTSPlaying = useVoiceServiceStore(state => state.isTTSPlaying);
  const agent = useAgentStore(state => state.agents.find(item => item.id === agentId));
  const agentTtsVoice = agent?.providerSettings?.ttsVoice ?? null;
  const agentTtsSpeed = agent?.providerSettings?.ttsSpeed ?? null;
  const ttsVoice = ttsVoiceOverride ?? agentTtsVoice;
  const ttsSpeed = ttsSpeedOverride ?? agentTtsSpeed;

  // Local state for event-derived values
  const [localRecordingState, setLocalRecordingState] = useState<RecordingState>('idle');
  const [transcription, setTranscription] = useState<string | null>(null);
  const [speakerSegments, setSpeakerSegments] = useState<SpeakerSegment[]>([]);
  const [llmResponse, setLlmResponse] = useState<string | null>(null);
  const [isWebSocketTTSPlaying, setIsWebSocketTTSPlaying] = useState(false);
  const effectiveTTSPlaying = isTTSPlaying || isWebSocketTTSPlaying;

  // Track if this hook has activated voice mode
  const isActiveRef = useRef(false);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  // Track if this subscription is active (this agent is the active one)
  const isActiveAgent = activeAgentId === agentId;

  // Refs for callbacks (avoid stale closures)
  const callbacksRef = useRef({
    onTranscription,
    onPartialTranscription,
    onTranscriptionFiltered,
    onTTSAudio,
    onLLMResponse,
    onEvent,
    onBargeIn,
  });
  callbacksRef.current = {
    onTranscription,
    onPartialTranscription,
    onTranscriptionFiltered,
    onTTSAudio,
    onLLMResponse,
    onEvent,
    onBargeIn,
  };

  // Debug logging
  const log = useCallback(
    (...args: unknown[]) => {
      if (debug) {
        console.log('🎤 [useVoiceService]', ...args);
      }
    },
    [debug]
  );

  // Refs for subscription options
  const optionsRef = useRef({
    agentId,
    sessionId,
    agentName,
    wakeWords,
    serverLoop,
    summonedViaWakeWord,
    ttsVoice,
    ttsSpeed,
  });
  optionsRef.current = {
    agentId,
    sessionId,
    agentName,
    wakeWords,
    serverLoop,
    summonedViaWakeWord,
    ttsVoice,
    ttsSpeed,
  };
  const wakeWordsKey = useMemo(() => (wakeWords ?? []).join('|'), [wakeWords]);
  const optionsKey = `${agentId}:${sessionId}:${agentName ?? ''}:${wakeWordsKey}:${serverLoop ? '1' : '0'}:${summonedViaWakeWord ? '1' : '0'}:${ttsVoice ?? ''}:${ttsSpeed ?? ''}`;
  const lastOptionsKeyRef = useRef<string | null>(null);

  const subscribeToVoiceService = useCallback(
    (opts: typeof optionsRef.current) => {
      if (unsubscribeRef.current) {
        unsubscribeRef.current();
        unsubscribeRef.current = null;
      }
      unsubscribeRef.current = subscribe({
        agentId: opts.agentId,
        sessionId: opts.sessionId,
        agentName: opts.agentName,
        wakeWords: opts.wakeWords,
        serverLoop: opts.serverLoop,
        summonedViaWakeWord: opts.summonedViaWakeWord,
        ttsVoice: opts.ttsVoice,
        ttsSpeed: opts.ttsSpeed,
        onTranscription: (text, speakers) => {
          setTranscription(text);
          if (speakers) {
            setSpeakerSegments(speakers);
          }
          callbacksRef.current.onTranscription?.(text, speakers);
        },
        onTTSAudio: audioData => {
          callbacksRef.current.onTTSAudio?.(audioData);
        },
        onEvent: event => {
          switch (event.type) {
            case 'transcription_partial':
              callbacksRef.current.onPartialTranscription?.(event.text || '');
              break;
            case 'transcription_filtered':
              callbacksRef.current.onTranscriptionFiltered?.(event);
              break;
            case 'llm_start':
              setLlmResponse('');
              break;
            case 'llm_chunk':
              setLlmResponse(prev => (prev || '') + (event.text || ''));
              callbacksRef.current.onLLMResponse?.(event.text || '');
              break;
            case 'speak_text':
              // 1:1 sync: dispatch avatar event to show text being spoken
              if (event.text) {
                const normalizeSessionId = (value?: string | null): string => {
                  const trimmed = typeof value === 'string' ? value.trim() : '';
                  const normalized = trimmed.toLowerCase();
                  if (
                    !trimmed ||
                    normalized === 'hidden' ||
                    normalized === 'wake-word-summon-listener'
                  ) {
                    return '';
                  }
                  return trimmed;
                };
                const preferredSessionId = normalizeSessionId(opts.sessionId);
                const eventPayloadSessionId = normalizeSessionId(
                  typeof (event as { sessionId?: string }).sessionId === 'string'
                    ? (event as { sessionId?: string }).sessionId
                    : typeof (event as { data?: { sessionId?: string } }).data?.sessionId ===
                        'string'
                      ? (event as { data?: { sessionId?: string } }).data?.sessionId
                      : undefined
                );
                // Avoid cross-session dialog bleed: when both IDs are present but differ,
                // ignore this event for the current subscription.
                if (
                  preferredSessionId &&
                  eventPayloadSessionId &&
                  preferredSessionId !== eventPayloadSessionId
                ) {
                  break;
                }
                const eventSessionId = preferredSessionId || eventPayloadSessionId || undefined;
                if (!eventSessionId) {
                  break;
                }
                window.dispatchEvent(
                  new CustomEvent(`aglit-session-event-${eventSessionId}`, {
                    detail: {
                      type: 'avatar_action',
                      payload: {
                        action: 'speak_text',
                        text: event.text,
                      },
                      timestamp: event.timestamp ?? Date.now(),
                    },
                  })
                );
              }
              break;
            case 'tts_start':
              setIsWebSocketTTSPlaying(true);
              break;
            case 'tts_end':
              setIsWebSocketTTSPlaying(false);
              break;
            case 'interrupt':
              callbacksRef.current.onBargeIn?.();
              break;
            case 'processing':
              // Ignore processing for UI state to avoid sticky "loading" when no end event is sent.
              break;
          }
          callbacksRef.current.onEvent?.(event);
        },
      });
    },
    [
      subscribe,
      setLlmResponse,
      setIsWebSocketTTSPlaying,
      setLocalRecordingState,
      setSpeakerSegments,
      setTranscription,
    ]
  );

  // Activate voice mode (subscribe + register connection reason)
  const activate = useCallback(() => {
    if (disabled || isActiveRef.current) return;

    log('Activating voice mode for agent:', agentId);
    isActiveRef.current = true;

    // Register connection reason
    registerConnectionReason('voiceChat');

    // Subscribe to voice service
    const opts = optionsRef.current;
    subscribeToVoiceService(opts);
  }, [disabled, agentId, registerConnectionReason, subscribeToVoiceService, log]);

  // Deactivate voice mode (unsubscribe + unregister connection reason)
  const deactivate = useCallback(() => {
    if (!isActiveRef.current) return;

    log('Deactivating voice mode');
    isActiveRef.current = false;

    // Unsubscribe
    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    // Unregister connection reason
    unregisterConnectionReason('voiceChat');
  }, [unregisterConnectionReason, log]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      deactivate();
    };
  }, [deactivate]);

  // Keep subscription config in sync when session or agent context changes.
  useEffect(() => {
    if (!isActiveRef.current || disabled) {
      lastOptionsKeyRef.current = optionsKey;
      return;
    }
    if (lastOptionsKeyRef.current === null) {
      lastOptionsKeyRef.current = optionsKey;
      return;
    }
    if (lastOptionsKeyRef.current !== optionsKey) {
      lastOptionsKeyRef.current = optionsKey;
      subscribeToVoiceService(optionsRef.current);
      setActiveAgent(agentId, sessionId);
    }
  }, [optionsKey, disabled, agentId, sessionId, subscribeToVoiceService, setActiveAgent]);

  // Sync TTS playing state to store when active
  useEffect(() => {
    if (isActiveRef.current) {
      setTTSPlaying(effectiveTTSPlaying);
    }
  }, [effectiveTTSPlaying, setTTSPlaying]);

  // Derive recording state from store state
  useEffect(() => {
    if (disabled || !isActiveRef.current) {
      setLocalRecordingState('idle');
      return;
    }

    if (storeError) {
      setLocalRecordingState('error');
    } else if (connectionState === 'connecting') {
      setLocalRecordingState('connecting');
    } else if (connectionState === 'connected' && isCapturing && isActiveAgent) {
      setLocalRecordingState('recording');
    } else if (localRecordingState !== 'processing') {
      setLocalRecordingState('idle');
    }
  }, [connectionState, isCapturing, isActiveAgent, storeError, disabled, localRecordingState]);

  // Connect WebSocket (activates voice mode)
  const connectWebSocket = useCallback(async () => {
    if (disabled) return;
    log('Connecting WebSocket');
    activate();
    await connect();
  }, [connect, disabled, activate, log]);

  // Disconnect WebSocket (deactivates voice mode)
  const disconnectWebSocket = useCallback(() => {
    log('Disconnecting WebSocket');
    stopCapture();
    clearActiveAgent();
    deactivate();
  }, [stopCapture, clearActiveAgent, deactivate, log]);

  // Start recording (activates voice mode if needed)
  // overrideSessionId allows passing the session ID directly when the prop hasn't updated yet
  // (e.g., after ensureSessionForVoice() but before React re-renders)
  const startRecording = useCallback(
    async (overrideSessionId?: string) => {
      if (disabled) return;

      // Use override if provided, otherwise use prop value
      const effectiveSessionId = overrideSessionId ?? sessionId;
      log('Starting recording for agent:', agentId, 'session:', effectiveSessionId);
      if (effectiveSessionId && effectiveSessionId !== sessionId) {
        optionsRef.current = { ...optionsRef.current, sessionId: effectiveSessionId };
        if (isActiveRef.current) {
          subscribeToVoiceService(optionsRef.current);
        }
      }

      // Activate voice mode if not already active
      activate();

      // Set this agent as active with the effective session ID
      setActiveAgent(agentId, effectiveSessionId);

      // Connect if needed
      if (connectionState === 'disconnected') {
        await connect();
      }

      // Start capture with optional device ID
      await startCapture(deviceId);
    },
    [
      disabled,
      agentId,
      sessionId,
      activate,
      setActiveAgent,
      connectionState,
      connect,
      startCapture,
      deviceId,
      subscribeToVoiceService,
      log,
    ]
  );

  // Stop recording
  const stopRecording = useCallback(async (): Promise<null> => {
    log('Stopping recording');
    stopCapture();
    return null;
  }, [stopCapture, log]);

  // Cancel recording
  const cancelRecording = useCallback(() => {
    log('Cancelling recording');
    stopCapture();
  }, [stopCapture, log]);

  // Set state to processing
  const setProcessing = useCallback(() => {
    setLocalRecordingState('processing');
  }, []);

  // Set state to idle
  const setIdle = useCallback(() => {
    setLocalRecordingState('idle');
  }, []);

  // Send text message through voice websocket (for TTS in voice mode)
  const sendTextMessage = useCallback(
    async (text: string, overrideSessionId?: string) => {
      log('Sending text message:', text);
      const effectiveSessionId = overrideSessionId ?? sessionId;
      if (!effectiveSessionId) {
        console.warn('❌ [VoiceService] Missing session ID for text message');
        return;
      }
      if (effectiveSessionId !== sessionId) {
        optionsRef.current = { ...optionsRef.current, sessionId: effectiveSessionId };
      }
      // Activate if not already (for text-only voice mode)
      activate();
      setActiveAgent(agentId, effectiveSessionId);

      // Wait for websocket to be connected before sending
      if (connectionState !== 'connected') {
        log('Waiting for websocket connection...');
        try {
          await connect();
        } catch (err) {
          console.error('❌ [VoiceService] Failed to connect for text message:', err);
          return;
        }
      }

      sendTextMessageToStore(text, agentId, effectiveSessionId);
    },
    [
      sendTextMessageToStore,
      agentId,
      sessionId,
      activate,
      setActiveAgent,
      connect,
      connectionState,
      log,
    ]
  );

  return {
    recordingState: localRecordingState,
    audioLevel: isActiveAgent ? audioLevel : 0,
    startRecording,
    stopRecording,
    cancelRecording,
    setProcessing,
    setIdle,
    error: storeError,
    isSpeaking: isActiveAgent ? isSpeaking : false,
    lastSpeakingDurationMs, // Duration of last speech segment for message display timing
    transcription,
    speakerSegments,
    llmResponse,
    isWebSocketConnected: connectionState === 'connected',
    isWebSocketTTSPlaying: isActiveAgent ? isWebSocketTTSPlaying || storeTTSPlaying : false,
    connectWebSocket,
    disconnectWebSocket,
    sendTextMessage,
  };
}
