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
};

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
  const { error: showErrorToast } = useToast();
  const agents = useAgentStore(state => state.agents);
  const wakeWordSummonEnabled = useProviderSettingsStore(state => state.wakeWordSummonEnabled);
  const interactiveLearningEnabled = useProviderSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const interactiveLearningDiarizationEnabled = useProviderSettingsStore(
    state => state.interactiveLearningDiarizationEnabled
  );
  const debugEnabled = import.meta.env.DEV;

  const isDesktop =
    typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);
  const isOverlayWindow =
    typeof window !== 'undefined' &&
    Boolean((window as { avatarOverlayAPI?: unknown }).avatarOverlayAPI);
  const [overlayVoiceActive, setOverlayVoiceActive] = useState(false);

  // Voice service store
  const startCapture = useVoiceServiceStore(state => state.startCapture);
  const stopCapture = useVoiceServiceStore(state => state.stopCapture);
  const subscribe = useVoiceServiceStore(state => state.subscribe);
  const connectionState = useVoiceServiceStore(state => state.connectionState);
  const isCapturing = useVoiceServiceStore(state => state.isCapturing);
  const activeAgentId = useVoiceServiceStore(state => state.activeAgentId);
  const setInteractiveLearningEnabled = useVoiceServiceStore(
    state => state.setInteractiveLearningEnabled
  );
  const setInteractiveLearningDiarizationEnabled = useVoiceServiceStore(
    state => state.setInteractiveLearningDiarizationEnabled
  );
  const registerConnectionReason = useVoiceServiceStore(state => state.registerConnectionReason);
  const unregisterConnectionReason = useVoiceServiceStore(
    state => state.unregisterConnectionReason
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

      if (pendingAgentsRef.current.has(target.id)) {
        return;
      }

      const summonMessage =
        typeof fullText === 'string' ? stripWakeWordPrefix(fullText, wakeWord) : '';

      pendingAgentsRef.current.add(target.id);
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
          return;
        }

        const now = Date.now();
        const lastSummonAt = lastSummonRef.current[target.id] ?? 0;
        if (now - lastSummonAt < SUMMON_COOLDOWN_MS) {
          return;
        }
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

        // Set dispatched flag to prevent intro phrase from playing
        if (summonMessage) {
          const voiceSessionStore = useVoiceSessionStore.getState();
          voiceSessionStore.setWakeWordMessageDispatched(init.sessionId, true);
        }

        const avatarMode = (window as any).electronAPI?.avatarMode;
        if (avatarMode?.enable) {
          const result = await avatarMode.enable(target.id, init.sessionId, 'voice', {
            agentName: target.name ?? undefined,
            skipIntroPhrase: Boolean(summonMessage),
            summonMessage: summonMessage || undefined,
            wakeWordDetected: true,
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
    ]
  );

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
        return;
      }
      try {
        const state = await avatarMode.getState();
        if (!isMounted) return;
        setOverlayVoiceActive(Boolean(state?.isActive && state?.mode === 'voice'));
      } catch {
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
    const shouldRegister =
      wakeWordSummonEnabled && wakeWordData.wakeWords.length > 0 && !overlayVoiceActive;
    if (shouldRegister) {
      registerConnectionReason('wakeWordSummon');
    }

    return () => {
      // Only unregister if we registered
      if (shouldRegister) {
        unregisterConnectionReason('wakeWordSummon');
      }
    };
  }, [
    wakeWordSummonEnabled,
    wakeWordData.wakeWords.length,
    overlayVoiceActive,
    isDesktop,
    isOverlayWindow,
    registerConnectionReason,
    unregisterConnectionReason,
  ]);

  // Register interactive learning connection reason separately
  useEffect(() => {
    if (!isDesktop || isOverlayWindow) return;

    const shouldRegister = interactiveLearningEnabled && !overlayVoiceActive;
    if (shouldRegister) {
      registerConnectionReason('interactiveLearning');
    }

    return () => {
      // Only unregister if we registered
      if (shouldRegister) {
        unregisterConnectionReason('interactiveLearning');
      }
    };
  }, [
    interactiveLearningEnabled,
    overlayVoiceActive,
    isDesktop,
    isOverlayWindow,
    registerConnectionReason,
    unregisterConnectionReason,
  ]);

  // Subscribe to voice service for wake word events
  useEffect(() => {
    const shouldListen =
      (wakeWordSummonEnabled || interactiveLearningEnabled) &&
      isDesktop &&
      !isOverlayWindow &&
      !overlayVoiceActive &&
      (interactiveLearningEnabled || wakeWordData.wakeWords.length > 0);

    if (!shouldListen) {
      return;
    }

    // Update interactive learning setting in voice service
    setInteractiveLearningEnabled(interactiveLearningEnabled);
    setInteractiveLearningDiarizationEnabled(interactiveLearningDiarizationEnabled);

    // Subscribe this component as a "summon listener" - not a full agent session
    // Wake words are aggregated from all agents
    const unsubscribe = subscribe({
      agentId: 'wake-word-summon-listener',
      sessionId: 'wake-word-summon-listener',
      wakeWords: wakeWordData.wakeWords,
      serverLoop: false, // Don't process - just detect and summon
      onEvent: (event: VoiceEvent) => {
        if (event.type === 'wake_word_detected') {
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
    overlayVoiceActive,
    isDesktop,
    isOverlayWindow,
    wakeWordData.wakeWords,
    subscribe,
    setInteractiveLearningEnabled,
    setInteractiveLearningDiarizationEnabled,
    handleWakeWordDetected,
    debugEnabled,
  ]);

  // Start/stop audio capture based on connection state and active voice sessions
  // Note: Connection is now handled by connection reasons (auto-connect when reason registered)
  useEffect(() => {
    const shouldListen =
      (wakeWordSummonEnabled || interactiveLearningEnabled) &&
      isDesktop &&
      !isOverlayWindow &&
      (interactiveLearningEnabled || wakeWordData.wakeWords.length > 0);

    if (!shouldListen) {
      return;
    }

    if (overlayVoiceActive) {
      if (isCapturing) {
        console.log('[WakeWordSummon] Pausing capture - voice overlay active');
        stopCapture();
      }
      return;
    }

    // If there's an active voice session (overlay is handling audio), pause our capture
    // The active session will handle audio capture and we'll just listen for events
    if (hasActiveVoiceSession) {
      if (isCapturing) {
        console.log('[WakeWordSummon] Pausing capture - voice session active:', activeAgentId);
        stopCapture();
      }
      return;
    }

    // Start capture when connected (connection happens automatically via connection reasons)
    if (connectionState === 'connected' && !isCapturing) {
      console.log('[WakeWordSummon] Starting capture - no active voice session');
      startCapture().catch(err => {
        console.warn('[WakeWordSummon] Failed to start capture:', err);
      });
    }
  }, [
    wakeWordSummonEnabled,
    interactiveLearningEnabled,
    isDesktop,
    isOverlayWindow,
    wakeWordData.wakeWords.length,
    connectionState,
    isCapturing,
    hasActiveVoiceSession,
    activeAgentId,
    overlayVoiceActive,
    startCapture,
    stopCapture,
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
