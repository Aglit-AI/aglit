/**
 * WakeWordSummonListener
 *
 * Listens for wake words via the singleton voice service and summons
 * the appropriate agent overlay when a wake word is detected.
 *
 * Uses the centralized voiceServiceStore for audio capture - does NOT
 * create its own WebSocket connection.
 */
import { typedApi } from '@/api/desktop-api';
import { getStoredAudioDevice } from '@/components/chat/voice/VoiceWaveButton';
import { useToast } from '@/hooks/useToast';
import { type Agent, useAgentStore } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { type VoiceEvent, useVoiceServiceStore } from '@/stores/voiceServiceStore';
import { useVoiceSessionStore } from '@/stores/voiceSessionStore';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { isHiddenAgentId } from '@aglit-ai/types';

import { resolveWakeWordWindowContext } from './wakeWordWindowContext';

const SUMMON_COOLDOWN_MS = 8000;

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

type WakeWordAgent = {
  id: string;
  name: string | null;
  wakeWords: string[];
};

const ROOT_AGENT_ID = 'root-agent';

const normalizeWakeWord = (value: string): string => value.trim().toLowerCase();
const AUTO_WAKE_WORD_BLOCKLIST = new Set([
  'voice',
  'intent',
  'approval',
  'interrupt',
  'classifier',
  'handler',
  'manager',
  'assistant',
  'agent',
  'system',
  'chat',
]);

const isInternalVoiceIntentAgent = (agent: Agent): boolean => {
  const id = agent.id.toLowerCase();
  const name = (agent.name ?? '').toLowerCase();
  return (
    id.includes('voice-intent') ||
    id.includes('approval-intent') ||
    id.includes('interrupt-intent') ||
    name.includes('voice intent') ||
    name.includes('approval intent') ||
    name.includes('interrupt intent')
  );
};

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const stripWakeWordPrefix = (fullText: string, wakeWord?: string): string => {
  const trimmed = fullText.trim();
  if (!trimmed) {
    return '';
  }
  if (!wakeWord) {
    return trimmed;
  }
  const cleanedWakeWord = wakeWord.replace(/[^\w\s]/g, '').trim();
  if (!cleanedWakeWord) {
    return trimmed;
  }
  const escapedWakeWord = escapeRegExp(cleanedWakeWord);
  const prefixPattern = new RegExp(
    `^(?:\\s*(?:hey|hi|hello|okay|ok|yo)\\s+)?${escapedWakeWord}\\b[\\s,!.?]*`,
    'i'
  );
  return trimmed.replace(prefixPattern, '').trim();
};

const getAgentWakeWords = (agent: Agent): string[] => {
  const configured = Array.isArray(agent.wakeWords) ? agent.wakeWords : [];
  const trimmed = configured.map(word => word.trim()).filter(Boolean);
  if (trimmed.length > 0) {
    return trimmed;
  }
  const name = agent.name?.trim();
  if (!name) {
    return [];
  }
  const firstWord = name.split(/\s+/)[0]?.trim();
  if (!firstWord) {
    return [];
  }
  const normalizedFirstWord = normalizeWakeWord(firstWord);
  if (AUTO_WAKE_WORD_BLOCKLIST.has(normalizedFirstWord)) {
    return [];
  }
  return [firstWord];
};

export function WakeWordSummonListener() {
  const [isSystemSuspended, setIsSystemSuspended] = useState(false);
  const { error: showErrorToast } = useToast();
  const agents = useAgentStore(state => state.agents);
  const wakeWordSummonEnabled = useProviderSettingsStore(state => state.wakeWordSummonEnabled);
  const wakeWordSummonMode = useProviderSettingsStore(state => state.wakeWordSummonMode);
  const interactiveLearningEnabled = useProviderSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const interactiveLearningDiarizationEnabled = useProviderSettingsStore(
    state => state.interactiveLearningDiarizationEnabled
  );
  const runtimeDebugFlags =
    typeof window !== 'undefined'
      ? (window as { __AGLIT_DEBUG_FLAGS__?: any }).__AGLIT_DEBUG_FLAGS__
      : undefined;
  const debugEnabled = import.meta.env.DEV || runtimeDebugFlags?.wakeWordDebug === true;

  const {
    isDesktop,
    isOverlayWindow,
    role: windowRole,
  } = resolveWakeWordWindowContext(typeof window === 'undefined' ? undefined : (window as any));
  const [overlayVoiceActive, setOverlayVoiceActive] = useState(false);

  useEffect(() => {
    if (!isDesktop && wakeWordSummonEnabled) {
      console.warn('[WakeWordSummon] Listener disabled: not in desktop context', {
        windowRole,
        hasElectronApi:
          typeof window !== 'undefined' &&
          Boolean((window as { electronAPI?: unknown }).electronAPI),
        hasOverlayApi:
          typeof window !== 'undefined' &&
          Boolean((window as { avatarOverlayAPI?: unknown }).avatarOverlayAPI),
      });
    }
  }, [isDesktop, wakeWordSummonEnabled, windowRole]);

  // Voice service store - get state values
  const connectionState = useVoiceServiceStore(state => state.connectionState);
  const isCapturing = useVoiceServiceStore(state => state.isCapturing);
  const activeAgentId = useVoiceServiceStore(state => state.activeAgentId);
  const voiceChatReasonActive = useVoiceServiceStore(state =>
    state.connectionReasons.has('voiceChat')
  );

  // Voice service store - get functions via refs to prevent effect re-runs
  // These functions are stable in zustand but using refs ensures they're never effect dependencies
  const startCaptureRef = useRef(useVoiceServiceStore.getState().startCapture);
  const subscribeRef = useRef(useVoiceServiceStore.getState().subscribe);
  const setInteractiveLearningEnabledRef = useRef(
    useVoiceServiceStore.getState().setInteractiveLearningEnabled
  );
  const setInteractiveLearningDiarizationEnabledRef = useRef(
    useVoiceServiceStore.getState().setInteractiveLearningDiarizationEnabled
  );
  const registerConnectionReasonRef = useRef(
    useVoiceServiceStore.getState().registerConnectionReason
  );
  const unregisterConnectionReasonRef = useRef(
    useVoiceServiceStore.getState().unregisterConnectionReason
  );

  // Check if a real voice session is active (not this listener)
  const hasActiveVoiceSession =
    voiceChatReasonActive &&
    activeAgentId !== null &&
    activeAgentId !== 'wake-word-summon-listener';

  // Build wake word data from agents
  const wakeWordData = useMemo(() => {
    const wakeWordToAgents = new Map<string, WakeWordAgent[]>();
    const lucasAgents: WakeWordAgent[] = [];

    for (const agent of agents) {
      // Never expose hidden/internal agents to wake-word summon routing.
      if (
        agent.deletedAt ||
        agent.disabled ||
        agent.hidden ||
        isHiddenAgentId(agent.id) ||
        isInternalVoiceIntentAgent(agent)
      ) {
        continue;
      }
      const wakeWords = getAgentWakeWords(agent).map(normalizeWakeWord).filter(Boolean);
      if (wakeWords.length === 0) {
        continue;
      }

      const entry: WakeWordAgent = {
        id: agent.id,
        name: agent.name ?? null,
        wakeWords,
      };

      if (wakeWords.some(word => word.includes('lucas'))) {
        lucasAgents.push(entry);
      }

      for (const word of wakeWords) {
        const existing = wakeWordToAgents.get(word);
        if (existing) {
          existing.push(entry);
        } else {
          wakeWordToAgents.set(word, [entry]);
        }
      }
    }

    return {
      wakeWords: Array.from(wakeWordToAgents.keys()),
      wakeWordToAgents,
      lucasAgents,
    };
  }, [agents]);

  // Stable wake words array - only changes when contents actually change
  // This prevents effect re-runs when the array reference changes but contents are same
  const wakeWordsKey = useMemo(
    () => wakeWordData.wakeWords.slice().sort().join('\n'),
    [wakeWordData.wakeWords]
  );
  const stableWakeWords = useMemo(
    () => wakeWordData.wakeWords,
    [wakeWordsKey] // Intentionally depend on key, not array reference
  );

  // Keep a ref to the stable wake words for use in effects without causing re-runs
  const stableWakeWordsRef = useRef(stableWakeWords);
  stableWakeWordsRef.current = stableWakeWords;
  const wakeWordDataRef = useRef(wakeWordData);
  wakeWordDataRef.current = wakeWordData;

  const resolveAgentForWakeWord = useCallback(
    (wakeWord: string | undefined): WakeWordAgent | null => {
      if (!wakeWord) {
        return null;
      }
      const wakeWordDataSnapshot = wakeWordDataRef.current;
      const normalized = normalizeWakeWord(wakeWord);
      const chooseBestMatch = (matches: WakeWordAgent[]): WakeWordAgent => {
        if (matches.length <= 1) {
          return matches[0]!;
        }

        // "Hey Lucas"/Lucas should always prioritize the canonical root agent when ambiguous.
        const isLucasLike = normalized.includes('lucas') || LUCAS_FUZZY_PATTERNS.has(normalized);
        if (isLucasLike) {
          const rootMatch = matches.find(match => match.id === ROOT_AGENT_ID);
          if (rootMatch) {
            return rootMatch;
          }

          const lucasNamedMatch = matches.find(match =>
            normalizeWakeWord(match.name ?? '').includes('lucas')
          );
          if (lucasNamedMatch) {
            return lucasNamedMatch;
          }
        }

        return matches[0]!;
      };

      const directMatches = wakeWordDataSnapshot.wakeWordToAgents.get(normalized);
      if (directMatches && directMatches.length > 0) {
        return chooseBestMatch(directMatches);
      }
      if (wakeWordDataSnapshot.lucasAgents.length > 0 && LUCAS_FUZZY_PATTERNS.has(normalized)) {
        return chooseBestMatch(wakeWordDataSnapshot.lucasAgents);
      }
      return null;
    },
    []
  );

  const pendingAgentsRef = useRef<Set<string>>(new Set());
  const lastSummonRef = useRef<Record<string, number>>({});
  const lastErrorRef = useRef<string | null>(null);

  const handleWakeWordDetected = useCallback(
    async (
      wakeWord: string | undefined,
      fullText?: string,
      source?: { sessionId?: string | null; agentId?: string | null }
    ) => {
      if (!wakeWordSummonEnabled || !isDesktop || isOverlayWindow) {
        return;
      }

      const sourceSessionId = (source?.sessionId || '').trim().toLowerCase();
      const sourceAgentId = (source?.agentId || '').trim().toLowerCase();
      const fromSummonListenerSource =
        sourceSessionId === 'wake-word-summon-listener' ||
        sourceAgentId === 'wake-word-summon-listener';
      if (!fromSummonListenerSource) {
        if (debugEnabled) {
          console.log('[WakeWordSummon] Ignoring wake word from active voice session source', {
            wakeWord,
            sourceSessionId: source?.sessionId ?? null,
            sourceAgentId: source?.agentId ?? null,
          });
        }
        return;
      }

      const target = resolveAgentForWakeWord(wakeWord);
      if (!target) {
        if (debugEnabled) {
          console.log('[WakeWordSummon] No agent matched wake word:', wakeWord);
        }
        return;
      }

      // Early cooldown check to prevent duplicate summons from rapid-fire events
      const now = Date.now();
      const lastSummonAt = lastSummonRef.current[target.id] ?? 0;
      if (now - lastSummonAt < SUMMON_COOLDOWN_MS) {
        if (debugEnabled) {
          console.log('[WakeWordSummon] Skipping - in cooldown:', {
            agentId: target.id,
            elapsed: now - lastSummonAt,
            cooldown: SUMMON_COOLDOWN_MS,
          });
        }
        return;
      }

      // Check and add to pending set atomically (no await in between)
      if (pendingAgentsRef.current.has(target.id)) {
        if (debugEnabled) {
          console.log('[WakeWordSummon] Skipping - already pending:', target.id);
        }
        return;
      }
      pendingAgentsRef.current.add(target.id);

      const summonMessage =
        typeof fullText === 'string' ? stripWakeWordPrefix(fullText, wakeWord) : '';

      try {
        if (debugEnabled) {
          console.log('[WakeWordSummon] Summoning agent:', {
            wakeWord,
            agentId: target.id,
            agentName: target.name,
            hasMessage: Boolean(summonMessage),
          });
        }

        const avatarMode = (window as any).electronAPI?.avatarMode;
        const overlayState = await avatarMode?.getAgentState?.(target.id);
        const overlaySessionId =
          typeof overlayState?.sessionId === 'string' ? overlayState.sessionId.trim() : '';
        const hasUsableOverlaySession =
          overlaySessionId.length > 0 && overlaySessionId !== 'wake-word-summon-listener';
        const hasActiveVoiceOverlay = Boolean(
          overlayState?.isActive && overlayState?.mode === 'voice'
        );

        if (hasActiveVoiceOverlay && hasUsableOverlaySession) {
          // Overlay already active with a real session - inject wake-word text when present.
          if (summonMessage) {
            if (debugEnabled) {
              console.log('[WakeWordSummon] Injecting message into existing session:', {
                sessionId: overlaySessionId,
                message: summonMessage,
              });
            }
            avatarMode?.forwardSessionEvent?.(
              overlaySessionId,
              'wake_word_text_inject',
              { text: summonMessage },
              false
            );
          }
          return;
        }

        // Update cooldown timestamp now that we're proceeding with summon
        lastSummonRef.current[target.id] = now;

        const init = await typedApi.post(
          '/agents/{agentId}/sessions/init',
          {},
          { params: { agentId: target.id } }
        );
        if (!init?.success || !init.sessionId) {
          console.warn('[WakeWordSummon] Failed to init session:', init);
          showErrorToast('Wake word summon failed to start a session.');
          return;
        }

        // Set dispatched flag to prevent intro phrase from playing (only when we have a message)
        if (summonMessage) {
          const voiceSessionStore = useVoiceSessionStore.getState();
          voiceSessionStore.setWakeWordMessageDispatched(init.sessionId, true);
        }

        if (avatarMode?.enable) {
          // Use configured summon mode (voice or text)
          const openMode = wakeWordSummonMode || 'voice';

          // Recover from "active voice overlay but no valid session" by binding this session to it.
          let overlayReady = false;
          if (hasActiveVoiceOverlay && !hasUsableOverlaySession && avatarMode.updateSession) {
            const updateResult = await avatarMode.updateSession(target.id, init.sessionId);
            overlayReady = updateResult?.success === true;
            if (debugEnabled) {
              console.log('[WakeWordSummon] Attempted pending-overlay session update:', {
                agentId: target.id,
                sessionId: init.sessionId,
                success: overlayReady,
              });
            }
          }

          if (!overlayReady) {
            const result = await avatarMode.enable(target.id, init.sessionId, openMode, {
              agentName: target.name ?? undefined,
              skipIntroPhrase: Boolean(summonMessage),
              summonMessage: summonMessage || undefined,
              wakeWordDetected: true,
              agentConfig: target,
            });
            if (result?.success !== true) {
              const errorMessage =
                typeof result?.error === 'string' && result.error.trim().length > 0
                  ? result.error
                  : 'Unknown error';
              console.warn('[WakeWordSummon] Failed to open overlay:', errorMessage, result);
              showErrorToast('Wake word summon failed to open the voice window.');
              return;
            }
            overlayReady = true;
          }

          // If we rebound a pending overlay, explicitly inject message payload.
          if (overlayReady && summonMessage) {
            avatarMode?.forwardSessionEvent?.(
              init.sessionId,
              'wake_word_text_inject',
              { text: summonMessage },
              false
            );
          }
        } else {
          showErrorToast('Wake word summon unavailable: missing desktop overlay API.');
        }
      } catch (err) {
        console.warn('[WakeWordSummon] Failed to summon agent:', err);
        showErrorToast('Wake word summon failed. Check app logs for details.');
      } finally {
        pendingAgentsRef.current.delete(target.id);
      }
    },
    [
      debugEnabled,
      isDesktop,
      isOverlayWindow,
      resolveAgentForWakeWord,
      showErrorToast,
      wakeWordSummonEnabled,
      wakeWordSummonMode,
    ]
  );
  const handleWakeWordDetectedRef = useRef(handleWakeWordDetected);
  useEffect(() => {
    handleWakeWordDetectedRef.current = handleWakeWordDetected;
  }, [handleWakeWordDetected]);

  useEffect(() => {
    const api = (window as { electronAPI?: { onSystemSuspend?: (cb: () => void) => () => void } })
      .electronAPI;
    if (!api?.onSystemSuspend) {
      return;
    }
    const unsubscribe = api.onSystemSuspend(() => {
      setIsSystemSuspended(true);
      useVoiceServiceStore.getState().stopCapture();
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    const api = (window as { electronAPI?: { onSystemResume?: (cb: () => void) => () => void } })
      .electronAPI;
    if (!api?.onSystemResume) {
      return;
    }
    const unsubscribe = api.onSystemResume(() => {
      setIsSystemSuspended(false);
    });
    return unsubscribe;
  }, []);

  // Track overlay state so the main window doesn't capture audio while voice overlay is active.
  useEffect(() => {
    if (!isDesktop || isOverlayWindow) {
      return;
    }

    let dispose: (() => void) | undefined;
    let isMounted = true;

    const fetchOverlayState = async () => {
      const avatarMode = (window as any).electronAPI?.avatarMode;
      if (!avatarMode?.getState) {
        console.log('[WakeWordSummon] avatarMode.getState not available');
        return;
      }
      try {
        const state = await avatarMode.getState();
        if (!isMounted) return;
        const isVoiceActive = Boolean(state?.isActive && state?.mode === 'voice');
        console.log('[WakeWordSummon] Overlay state updated:', {
          isActive: state?.isActive,
          mode: state?.mode,
          isVoiceActive,
        });
        setOverlayVoiceActive(isVoiceActive);
      } catch (err) {
        console.log('[WakeWordSummon] Failed to get overlay state:', err);
        if (!isMounted) return;
        setOverlayVoiceActive(false);
      }
    };

    fetchOverlayState();

    const avatarMode = (window as any).electronAPI?.avatarMode;
    if (avatarMode?.onStateChange) {
      dispose = avatarMode.onStateChange(() => {
        fetchOverlayState();
      });
    }

    return () => {
      isMounted = false;
      dispose?.();
    };
  }, [isDesktop, isOverlayWindow]);

  // Register connection reasons based on enabled features
  // This auto-connects/disconnects the voice service based on active reasons
  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    // Register wake word summon reason if enabled and we have wake words
    // Keep registered even when overlay is active - we still want to detect OTHER agents' wake words
    const shouldRegister = wakeWordSummonEnabled && stableWakeWords.length > 0;
    if (shouldRegister) {
      registerConnectionReasonRef.current('wakeWordSummon');
    }

    return () => {
      // Only unregister if we registered
      if (shouldRegister) {
        unregisterConnectionReasonRef.current('wakeWordSummon');
      }
    };
  }, [wakeWordSummonEnabled, stableWakeWords.length, isDesktop, isOverlayWindow]);

  // Keep interactive-learning runtime flags in sync without driving mic capture/listening.
  useEffect(() => {
    setInteractiveLearningEnabledRef.current(interactiveLearningEnabled);
    setInteractiveLearningDiarizationEnabledRef.current(interactiveLearningDiarizationEnabled);
  }, [interactiveLearningDiarizationEnabled, interactiveLearningEnabled]);

  // Subscribe to voice service for wake word events
  // Keep subscription active even when overlay is active - we still want to detect OTHER agents' wake words
  // CRITICAL: Use stable refs and wake words to prevent effect re-runs that kill audio capture
  useEffect(() => {
    const wakeWords = stableWakeWordsRef.current;
    const shouldListen =
      wakeWordSummonEnabled && isDesktop && !isOverlayWindow && wakeWords.length > 0;

    if (!shouldListen) {
      return;
    }

    // Subscribe this component as a "summon listener" - not a full agent session
    // Wake words are aggregated from all agents
    console.log('[WakeWordSummon] Creating subscription with wake words:', {
      count: wakeWords.length,
      sample: wakeWords.slice(0, 5),
    });
    const unsubscribe = subscribeRef.current({
      agentId: 'wake-word-summon-listener',
      sessionId: 'wake-word-summon-listener',
      wakeWords,
      serverLoop: false, // Don't process - just detect and summon
      onEvent: (event: VoiceEvent) => {
        if (event.type === 'wake_word_detected') {
          console.log('[WakeWordSummon] Received wake_word_detected event:', {
            wakeWord: event.wakeWord,
            text: event.text?.slice(0, 50),
            sourceSessionId: event.sessionId,
            sourceAgentId: event.agentId,
          });
          void handleWakeWordDetectedRef.current(event.wakeWord, event.text, {
            sessionId: event.sessionId,
            agentId: event.agentId,
          });
        } else if (event.type === 'wake_word_listening' && debugEnabled) {
          console.log('[WakeWordSummon] Listening for wake words:', event.wakeWords);
        }
      },
    });

    return unsubscribe;
  }, [
    wakeWordSummonEnabled,
    isDesktop,
    isOverlayWindow,
    // Use stable wake words key instead of array to prevent spurious re-runs
    wakeWordsKey,
    debugEnabled,
  ]);

  // Start/stop audio capture based on connection state and active voice sessions
  // Note: Connection is now handled by connection reasons (auto-connect when reason registered)
  useEffect(() => {
    const wakeWordsCount = stableWakeWordsRef.current.length;
    const shouldListen =
      wakeWordSummonEnabled &&
      isDesktop &&
      !isOverlayWindow &&
      wakeWordsCount > 0 &&
      !isSystemSuspended;

    if (!shouldListen) {
      return;
    }

    // If there's an active voice session (real agent, not this listener), yield control
    // Don't check overlayVoiceActive alone - it can be stale when overlay closes
    // hasActiveVoiceSession is the source of truth from voiceServiceStore
    if (hasActiveVoiceSession) {
      return;
    }

    // Start capture when connected (connection happens automatically via connection reasons)
    if (connectionState === 'connected' && !isCapturing) {
      const preferredDeviceId = getStoredAudioDevice() || undefined;
      startCaptureRef.current(preferredDeviceId).catch(err => {
        console.warn('[WakeWordSummon] Failed to start capture:', {
          error: err,
          preferredDeviceId: preferredDeviceId ?? '(default)',
        });
        if (preferredDeviceId) {
          console.log('[WakeWordSummon] Retrying capture with default input device');
          startCaptureRef.current().catch(fallbackErr => {
            console.warn('[WakeWordSummon] Failed fallback capture start:', fallbackErr);
          });
        }
      });
    }
  }, [
    wakeWordSummonEnabled,
    isDesktop,
    isOverlayWindow,
    // Use stable wake words key instead of length to prevent spurious re-runs
    wakeWordsKey,
    connectionState,
    isCapturing,
    hasActiveVoiceSession,
    activeAgentId,
    voiceChatReasonActive,
    overlayVoiceActive,
    isSystemSuspended,
  ]);

  // Show errors
  const error = useVoiceServiceStore(state => state.error);
  useEffect(() => {
    if (!error || !wakeWordSummonEnabled) {
      return;
    }
    const normalized = error.trim().toLowerCase();
    if (
      normalized === 'connection failed' ||
      normalized === 'connection timeout' ||
      normalized === 'websocket error'
    ) {
      // Transient reconnect errors are auto-retried in the voice service store.
      // Avoid noisy toasts while retries are in flight.
      return;
    }
    if (lastErrorRef.current === error) {
      return;
    }
    lastErrorRef.current = error;
    showErrorToast(`Wake word summon error: ${error}`);
  }, [error, showErrorToast, wakeWordSummonEnabled]);

  return null;
}
