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
import { useToast } from '@/hooks/useToast';
import { type Agent, useAgentStore } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { type VoiceEvent, useVoiceServiceStore } from '@/stores/voiceServiceStore';
import { useVoiceSessionStore } from '@/stores/voiceSessionStore';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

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
  greetingPhrases: string[];
};

// Default greeting phrases when agent doesn't have custom ones
const DEFAULT_GREETING_PHRASES = [
  '${action:greet} Hey ${knowledge:firstName}! ${emotion:happy} What can I help you with?',
  '${action:wave} Hi there ${knowledge:firstName}! ${emotion:cheerful} How can I assist you today?',
  '${emotion:friendly} Hey! ${action:greet} What do you need help with?',
  '${action:salute} At your service, ${knowledge:firstName}! ${emotion:eager} What would you like me to do?',
  "${emotion:warm} Hello ${knowledge:firstName}! ${action:wave} I'm ready when you are.",
];

const normalizeWakeWord = (value: string): string => value.trim().toLowerCase();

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
  return firstWord ? [firstWord] : [];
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
  const debugEnabled = import.meta.env.DEV;

  // Cache window type detection at mount time - these values never change during component lifetime
  // Using useState initializer ensures stable values even if window APIs are set up late
  const [isDesktop] = useState(
    () =>
      typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI)
  );
  const [isOverlayWindow] = useState(
    () =>
      typeof window !== 'undefined' &&
      Boolean((window as { avatarOverlayAPI?: unknown }).avatarOverlayAPI)
  );
  const [overlayVoiceActive, setOverlayVoiceActive] = useState(false);

  // Voice service store - get state values
  const connectionState = useVoiceServiceStore(state => state.connectionState);
  const isCapturing = useVoiceServiceStore(state => state.isCapturing);
  const activeAgentId = useVoiceServiceStore(state => state.activeAgentId);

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
    activeAgentId !== null && activeAgentId !== 'wake-word-summon-listener';

  // Build wake word data from agents
  const wakeWordData = useMemo(() => {
    const wakeWordToAgents = new Map<string, WakeWordAgent[]>();
    const lucasAgents: WakeWordAgent[] = [];

    for (const agent of agents) {
      if (agent.deletedAt || agent.disabled) {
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
        greetingPhrases:
          agent.greetingPhrases && agent.greetingPhrases.length > 0
            ? agent.greetingPhrases
            : DEFAULT_GREETING_PHRASES,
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

  const resolveAgentForWakeWord = useCallback(
    (wakeWord: string | undefined): WakeWordAgent | null => {
      if (!wakeWord) {
        return null;
      }
      const normalized = normalizeWakeWord(wakeWord);
      const directMatches = wakeWordData.wakeWordToAgents.get(normalized);
      if (directMatches && directMatches.length > 0) {
        return directMatches[0];
      }
      if (wakeWordData.lucasAgents.length > 0 && LUCAS_FUZZY_PATTERNS.has(normalized)) {
        return wakeWordData.lucasAgents[0];
      }
      return null;
    },
    [wakeWordData]
  );

  const pendingAgentsRef = useRef<Set<string>>(new Set());
  const lastSummonRef = useRef<Record<string, number>>({});
  const lastErrorRef = useRef<string | null>(null);

  const handleWakeWordDetected = useCallback(
    async (wakeWord: string | undefined, fullText?: string) => {
      if (!wakeWordSummonEnabled || !isDesktop || isOverlayWindow) {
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

        const overlayState = await (window as any).electronAPI?.avatarMode?.getAgentState?.(
          target.id
        );
        if (overlayState?.isActive && overlayState?.mode === 'voice') {
          // Overlay already active - if we have a message, inject it into the existing session
          if (summonMessage && overlayState.sessionId) {
            if (debugEnabled) {
              console.log('[WakeWordSummon] Injecting message into existing session:', {
                sessionId: overlayState.sessionId,
                message: summonMessage,
              });
            }
            // Forward the message to the overlay to inject into the voice session
            const avatarMode = (window as any).electronAPI?.avatarMode;
            avatarMode?.forwardSessionEvent?.(
              overlayState.sessionId,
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

        // Determine if we need a greeting phrase (wake word only, no message)
        let summonGreeting: string | undefined;
        if (!summonMessage && target.greetingPhrases.length > 0) {
          // Pick a random greeting phrase
          const randomIndex = Math.floor(Math.random() * target.greetingPhrases.length);
          summonGreeting = target.greetingPhrases[randomIndex];
          if (debugEnabled) {
            console.log('[WakeWordSummon] Using greeting phrase:', summonGreeting);
          }
        }

        // Set dispatched flag to prevent intro phrase from playing
        if (summonMessage || summonGreeting) {
          const voiceSessionStore = useVoiceSessionStore.getState();
          voiceSessionStore.setWakeWordMessageDispatched(init.sessionId, true);
          // Also set the summon greeting for the voice session to speak
          if (summonGreeting) {
            voiceSessionStore.setSummonGreeting(init.sessionId, summonGreeting);
          }
        }

        const avatarMode = (window as any).electronAPI?.avatarMode;
        if (avatarMode?.enable) {
          // Use configured summon mode (voice or text)
          const openMode = wakeWordSummonMode || 'voice';
          const result = await avatarMode.enable(target.id, init.sessionId, openMode, {
            agentName: target.name ?? undefined,
            skipIntroPhrase: Boolean(summonMessage || summonGreeting),
            summonMessage: summonMessage || undefined,
            summonGreeting: summonGreeting || undefined,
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

  // Register interactive learning connection reason separately
  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    // Keep registered even when overlay is active - we still need the connection
    const shouldRegister = interactiveLearningEnabled;
    if (shouldRegister) {
      registerConnectionReasonRef.current('interactiveLearning');
    }

    return () => {
      // Only unregister if we registered
      if (shouldRegister) {
        unregisterConnectionReasonRef.current('interactiveLearning');
      }
    };
  }, [interactiveLearningEnabled, isDesktop, isOverlayWindow]);

  // Subscribe to voice service for wake word events
  // Keep subscription active even when overlay is active - we still want to detect OTHER agents' wake words
  // CRITICAL: Use stable refs and wake words to prevent effect re-runs that kill audio capture
  useEffect(() => {
    const wakeWords = stableWakeWordsRef.current;
    const shouldListen =
      (wakeWordSummonEnabled || interactiveLearningEnabled) &&
      isDesktop &&
      !isOverlayWindow &&
      (interactiveLearningEnabled || wakeWords.length > 0);

    if (!shouldListen) {
      return;
    }

    // Update interactive learning setting in voice service
    setInteractiveLearningEnabledRef.current(interactiveLearningEnabled);
    setInteractiveLearningDiarizationEnabledRef.current(interactiveLearningDiarizationEnabled);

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
          });
          void handleWakeWordDetected(event.wakeWord, event.text);
        } else if (event.type === 'wake_word_listening' && debugEnabled) {
          console.log('[WakeWordSummon] Listening for wake words:', event.wakeWords);
        }
      },
    });

    return unsubscribe;
  }, [
    wakeWordSummonEnabled,
    interactiveLearningEnabled,
    interactiveLearningDiarizationEnabled,
    isDesktop,
    isOverlayWindow,
    // Use stable wake words key instead of array to prevent spurious re-runs
    wakeWordsKey,
    handleWakeWordDetected,
    debugEnabled,
  ]);

  // Start/stop audio capture based on connection state and active voice sessions
  // Note: Connection is now handled by connection reasons (auto-connect when reason registered)
  useEffect(() => {
    const wakeWordsCount = stableWakeWordsRef.current.length;
    const shouldListen =
      (wakeWordSummonEnabled || interactiveLearningEnabled) &&
      isDesktop &&
      !isOverlayWindow &&
      (interactiveLearningEnabled || wakeWordsCount > 0) &&
      !isSystemSuspended;

    // Debug logging for audio capture conditions
    console.log('[WakeWordSummon] Capture effect running:', {
      shouldListen,
      wakeWordSummonEnabled,
      interactiveLearningEnabled,
      isDesktop,
      isOverlayWindow,
      wakeWordsCount,
      connectionState,
      isCapturing,
      overlayVoiceActive,
      hasActiveVoiceSession,
      activeAgentId,
    });

    if (!shouldListen) {
      console.log('[WakeWordSummon] Not listening - conditions not met');
      return;
    }

    // If there's an active voice session (real agent, not this listener), yield control
    // Don't check overlayVoiceActive alone - it can be stale when overlay closes
    // hasActiveVoiceSession is the source of truth from voiceServiceStore
    if (hasActiveVoiceSession) {
      console.log('[WakeWordSummon] Yielding to active session:', {
        overlayVoiceActive,
        hasActiveVoiceSession,
        activeAgentId,
      });
      return;
    }

    // Start capture when connected (connection happens automatically via connection reasons)
    if (connectionState === 'connected' && !isCapturing) {
      console.log('[WakeWordSummon] Starting capture - no active voice session');
      startCaptureRef.current().catch(err => {
        console.warn('[WakeWordSummon] Failed to start capture:', err);
      });
    } else if (connectionState !== 'connected') {
      console.log('[WakeWordSummon] Not starting capture - not connected:', connectionState);
    } else if (isCapturing) {
      console.log('[WakeWordSummon] Not starting capture - already capturing');
    }
  }, [
    wakeWordSummonEnabled,
    interactiveLearningEnabled,
    isDesktop,
    isOverlayWindow,
    // Use stable wake words key instead of length to prevent spurious re-runs
    wakeWordsKey,
    connectionState,
    isCapturing,
    hasActiveVoiceSession,
    activeAgentId,
    overlayVoiceActive,
    isSystemSuspended,
  ]);

  // Show errors
  const error = useVoiceServiceStore(state => state.error);
  useEffect(() => {
    if (!error || (!wakeWordSummonEnabled && !interactiveLearningEnabled)) {
      return;
    }
    if (lastErrorRef.current === error) {
      return;
    }
    lastErrorRef.current = error;
    showErrorToast(`Wake word summon error: ${error}`);
  }, [error, interactiveLearningEnabled, showErrorToast, wakeWordSummonEnabled]);

  return null;
}
