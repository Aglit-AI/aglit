import { useCallback, useEffect, useMemo, useRef } from 'react';

import { typedApi } from '@/api/desktop-api';
import { useAudioRecorder, type VoiceEvent } from '@/hooks/useAudioRecorder';
import { useToast } from '@/hooks/useToast';
import { useAgentStore, type Agent } from '@/stores/agentStore';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { useVoiceSessionStore } from '@/stores/voiceSessionStore';

const LISTENER_SESSION_ID = 'wake-word-summon-listener';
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

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
  const wakeWordSummonEnabled = useProviderSettingsStore(
    state => state.wakeWordSummonEnabled
  );
  const interactiveLearningEnabled = useProviderSettingsStore(
    state => state.interactiveLearningEnabled
  );
  const debugEnabled = import.meta.env.DEV;

  const isDesktop =
    typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);
  const isOverlayWindow =
    typeof window !== 'undefined' && Boolean((window as { avatarOverlayAPI?: unknown }).avatarOverlayAPI);

  const wakeWordData = useMemo(() => {
    const wakeWordToAgents = new Map<string, WakeWordAgent[]>();
    const lucasAgents: WakeWordAgent[] = [];

    for (const agent of agents) {
      if (agent.deletedAt || agent.disabled) {
        continue;
      }
      const wakeWords = getAgentWakeWords(agent)
        .map(normalizeWakeWord)
        .filter(Boolean);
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
        // Note: The message is now passed directly via IPC instead of store sync
        if (summonMessage) {
          const voiceSessionStore = useVoiceSessionStore.getState();
          voiceSessionStore.setWakeWordMessageDispatched(init.sessionId, true);
        }

        const avatarMode = (window as any).electronAPI?.avatarMode;
        if (avatarMode?.enable) {
          const result = await avatarMode.enable(target.id, init.sessionId, 'voice', {
            agentName: target.name ?? undefined,
            // Skip intro phrase when there's a summon message - user already spoke
            skipIntroPhrase: Boolean(summonMessage),
            // Pass message directly via IPC to avoid store sync timing issues
            summonMessage: summonMessage || undefined,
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
    [debugEnabled, isDesktop, isOverlayWindow, resolveAgentForWakeWord, showErrorToast, wakeWordSummonEnabled]
  );

  const {
    recordingState,
    startRecording,
    stopRecording,
    disconnectWebSocket,
    isWebSocketConnected,
    error,
  } = useAudioRecorder({
    sessionId: LISTENER_SESSION_ID,
    agentId: 'root-agent',
    agentName: undefined, // Don't set - canonical wake word comes from wakeWords list
    serverLoop: false,
    enableIntentClassification: false,
    wakeWords: wakeWordData.wakeWords,
    disabled:
      (!wakeWordSummonEnabled && !interactiveLearningEnabled) || !isDesktop || isOverlayWindow,
    onEvent: (event: VoiceEvent) => {
      if (event.type === 'wake_word_detected') {
        void handleWakeWordDetected(event.wakeWord, event.text);
      } else if (event.type === 'wake_word_listening' && debugEnabled) {
        console.log('[WakeWordSummon] Listening for wake words:', event.wakeWords);
      }
    },
  });

  const shouldListen =
    (wakeWordSummonEnabled || interactiveLearningEnabled) &&
    isDesktop &&
    !isOverlayWindow &&
    (interactiveLearningEnabled || wakeWordData.wakeWords.length > 0);

  useEffect(() => {
    if (!shouldListen) {
      if (recordingState !== 'idle') {
        void stopRecording();
      }
      if (isWebSocketConnected) {
        disconnectWebSocket();
      }
      return;
    }

    if (recordingState === 'idle') {
      startRecording().catch(err => {
        console.warn('[WakeWordSummon] Failed to start recording:', err);
      });
    }
  }, [
    shouldListen,
    recordingState,
    startRecording,
    stopRecording,
    disconnectWebSocket,
    isWebSocketConnected,
  ]);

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
