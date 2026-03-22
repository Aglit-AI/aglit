/**
 * useAvatarOverlay.ts
 *
 * Hook for managing Electron avatar overlay window state and lifecycle.
 * Encapsulates overlay detection, activation, session updates, and cleanup.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SessionConversation } from '@aglit-ai/types';

import type { Agent } from '../../../stores/agentStore';
import type { ApiAgent } from '../../../types/api';
import type { ChatAgentSummary } from './types';

import type { ChatUIMode } from './types';

/**
 * Minimal agent type with fields needed for overlay.
 */
type AgentOverlayData = ChatAgentSummary;

type AgentConfig = Agent | ApiAgent;

/**
 * Type for suggested phrases returned by the agent configuration.
 */
type SuggestedPhrases = {
  introductionPhrase?: string;
};

type OverlayToolAction = {
  sessionId: string | null;
  agentId: string;
  action: 'approve' | 'reject';
  toolExecutionId: string;
  tool?: unknown;
  reason?: string;
  targetSessionId?: string;
};

/**
 * Configuration options for the useAvatarOverlay hook.
 */
export interface UseAvatarOverlayOptions {
  /** Whether the component is in windowed overlay mode */
  windowed: boolean;
  /** Whether the dialog is currently open */
  isOpen: boolean;
  /** Skip auto-enabling overlay when dialog opens (e.g., when expanding from overlay) */
  skipAutoOverlay: boolean;
  /** Current session ID (may be null if session not yet created) */
  sessionId: string | null;
  /** Agent ID for the current session */
  agentId: string;
  /** Current UI mode (text or voice) */
  mode: ChatUIMode;
  /** Agent configuration (for name and introduction phrases) */
  agent?: AgentOverlayData | null;
  /** Full agent config to pass into the overlay init payload */
  agentConfig?: AgentConfig | null;
  /** Suggested phrases from agent config */
  suggestedPhrases?: SuggestedPhrases | null;
  /** Example phrases to show in overlay */
  examplePhrases?: string[];
  /** Fully resolved agent name for overlay UI */
  resolvedAgentName?: string;
  /** Resolved wake words for overlay agent config */
  resolvedWakeWords?: string[];
  /** Tag filter for example phrases */
  examplePhraseTagFilter?: string | string[] | null;
  /** Initial session data (used to determine skipMinimize behavior) */
  initialSession?: SessionConversation | null;
  /** Optional callback when overlay requests opening a live stream */
  onOpenStream?: (sessionId: string | null, streamId: string) => void;
  /** Optional callback when overlay approval actions are invoked */
  onToolAction?: (data: OverlayToolAction) => void;
}

/**
 * Return value from the useAvatarOverlay hook.
 */
export interface UseAvatarOverlayResult {
  /** Whether Electron overlay support is available */
  hasElectronOverlay: boolean;
  /** Whether the avatar overlay is currently active (dialog should be hidden) */
  avatarOverlayActive: boolean;
  /** Setter for avatarOverlayActive (used by overlay event listeners) */
  setAvatarOverlayActive: (active: boolean) => void;
  /** Ref tracking whether overlay has been enabled (prevents duplicate enables) */
  avatarOverlayEnabledRef: React.MutableRefObject<boolean>;
  /** Manually open avatar overlay from dialog UI actions */
  openOverlay: (options?: {
    sessionId?: string | null;
    skipMinimize?: boolean;
    onFailure?: () => void;
  }) => void;
}

/**
 * Electron API type definition for avatar overlay operations.
 */
interface ElectronAvatarModeAPI {
  enable: (
    agentId: string,
    sessionId?: string | null,
    mode?: 'text' | 'voice',
    initialData?: {
      agentName?: string;
      introductionPhrases?: string[];
      examplePhrases?: string[];
      examplePhraseTagFilter?: string | string[];
      agentConfig?: AgentConfig;
      skipMinimize?: boolean;
    }
  ) => Promise<{ success: boolean; windowKey?: string }>;
  disable: (sessionIdOrKey?: string) => Promise<{ success: boolean }>;
  updateSession?: (agentId: string, sessionId: string) => Promise<{ success: boolean }>;
  onOverlayClosed?: (
    callback: (data: { sessionId: string | null; agentId: string }) => void
  ) => () => void;
  onOpenStream?: (
    callback: (data: { sessionId: string | null; agentId: string; streamId: string }) => void
  ) => () => void;
  onToolAction?: (callback: (data: OverlayToolAction) => void) => () => void;
  sendAgentInfo?: (
    agentId: string,
    info: {
      name: string;
      introductionPhrases?: string[];
      examplePhrases?: string[];
      fillerPhrases?: string[];
      agentConfig?: AgentConfig;
    }
  ) => Promise<{ success: boolean }>;
}

interface ElectronAPIWithAvatarMode {
  avatarMode?: ElectronAvatarModeAPI;
}

/**
 * Gets the Electron API if available.
 */
function getElectronAPI(): ElectronAPIWithAvatarMode | undefined {
  return (window as unknown as { electronAPI?: ElectronAPIWithAvatarMode }).electronAPI;
}

/**
 * Hook for managing Electron avatar overlay window state.
 *
 * This hook handles:
 * - Detection of Electron overlay support
 * - Auto-enabling overlay when dialog opens
 * - Updating overlay session when sessionId changes
 * - Resetting overlay state when dialog closes
 */
export function useAvatarOverlay(options: UseAvatarOverlayOptions): UseAvatarOverlayResult {
  const {
    windowed,
    isOpen,
    skipAutoOverlay,
    sessionId,
    agentId,
    mode,
    agent,
    agentConfig,
    suggestedPhrases,
    examplePhrases,
    resolvedAgentName,
    resolvedWakeWords,
    examplePhraseTagFilter,
    initialSession,
    onOpenStream,
    onToolAction,
  } = options;

  // Check if we're in Electron with overlay support - hide dialog immediately if so
  const hasElectronOverlay = useMemo(() => {
    const electronAPI = getElectronAPI();
    return Boolean(electronAPI?.avatarMode?.enable);
  }, []);

  // Track whether overlay has been enabled (prevents duplicate enables)
  const avatarOverlayEnabledRef = useRef(false);

  // Start hidden only for voice mode overlay launches.
  // Text mode should keep rendering the in-app dialog.
  // Also honor skipAutoOverlay (e.g., expand from overlay to main app).
  const [avatarOverlayActive, setAvatarOverlayActive] = useState(
    hasElectronOverlay && !skipAutoOverlay && mode === 'voice'
  );

  const openOverlay = useCallback(
    (options?: { sessionId?: string | null; skipMinimize?: boolean; onFailure?: () => void }) => {
      const electronAPI = getElectronAPI();
      if (!electronAPI?.avatarMode?.enable) {
        options?.onFailure?.();
        return;
      }
      const targetSessionId = options?.sessionId ?? sessionId ?? null;
      const overlayAgentConfig = agentConfig
        ? {
            ...agentConfig,
            name: agent?.name ?? agentConfig.name,
            introductionPhrases: suggestedPhrases?.introductionPhrase
              ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
              : (agent?.introductionPhrases ?? agentConfig.introductionPhrases),
            examplePhrases: agentConfig.examplePhrases,
            fillerPhrases: agent?.fillerPhrases ?? agentConfig.fillerPhrases,
            wakeWords: agent?.wakeWords ?? agentConfig.wakeWords,
          }
        : null;
      void electronAPI.avatarMode
        .enable(agentId, targetSessionId, mode, {
          agentName: agent?.name,
          introductionPhrases: suggestedPhrases?.introductionPhrase
            ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
            : agent?.introductionPhrases,
          examplePhrases,
          examplePhraseTagFilter: examplePhraseTagFilter ?? undefined,
          agentConfig: overlayAgentConfig ?? undefined,
          skipMinimize: options?.skipMinimize,
        })
        .then(result => {
          if (result.success) {
            avatarOverlayEnabledRef.current = true;
            setAvatarOverlayActive(true);
            return;
          }
          options?.onFailure?.();
        })
        .catch(err => {
          console.warn('[useAvatarOverlay] Failed to enable avatar overlay:', err);
          options?.onFailure?.();
        });
    },
    [
      agent,
      agentConfig,
      agentId,
      examplePhraseTagFilter,
      examplePhrases,
      mode,
      sessionId,
      suggestedPhrases,
    ]
  );

  // NOTE: Closing existing overlays when switching modes is now handled by
  // enableSessionOverlay in session-overlay.ts, which closes any existing window
  // for the same agent before creating a new one.

  // Enable overlay immediately when dialog opens in voice mode - no sessionId required
  // Session will be created lazily when first message is sent
  // Skip when windowed=true (we're already in windowed mode)
  // Skip for text mode - only auto-enable overlay for voice mode
  useEffect(() => {
    // Skip if windowed mode (we're already in the overlay), not open, already enabled, explicitly skipped, or text mode
    if (
      windowed ||
      !isOpen ||
      avatarOverlayEnabledRef.current ||
      skipAutoOverlay ||
      mode !== 'voice'
    ) {
      return;
    }

    const electronAPI = getElectronAPI();
    const avatarMode = electronAPI?.avatarMode;

    if (avatarMode?.enable) {
      avatarOverlayEnabledRef.current = true;
      const overlayAgentConfig = agentConfig
        ? {
            ...agentConfig,
            name: agent?.name ?? agentConfig.name,
            introductionPhrases: suggestedPhrases?.introductionPhrase
              ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
              : (agent?.introductionPhrases ?? agentConfig.introductionPhrases),
            examplePhrases: agentConfig.examplePhrases,
            fillerPhrases: agent?.fillerPhrases ?? agentConfig.fillerPhrases,
            wakeWords: agent?.wakeWords ?? agentConfig.wakeWords,
          }
        : null;

      avatarMode
        .enable(agentId, sessionId ?? null, mode, {
          agentName: agent?.name,
          introductionPhrases: suggestedPhrases?.introductionPhrase
            ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
            : agent?.introductionPhrases,
          examplePhrases: examplePhrases,
          examplePhraseTagFilter: examplePhraseTagFilter ?? undefined,
          agentConfig: overlayAgentConfig ?? undefined,
          // Skip minimize when opening existing sessions (has messages)
          skipMinimize: initialSession?.messages && initialSession.messages.length > 0,
        })
        .then(result => {
          if (result.success) {
            setAvatarOverlayActive(true);
          } else {
            // Overlay failed, show the dialog
            console.warn('[useAvatarOverlay] Avatar overlay failed, showing dialog');
            setAvatarOverlayActive(false);
          }
        })
        .catch(err => {
          console.warn('[useAvatarOverlay] Failed to enable avatar overlay:', err);
          // Overlay failed, show the dialog
          setAvatarOverlayActive(false);
        });
    } else {
      // No Electron overlay support, show the dialog
      setAvatarOverlayActive(false);
    }
  }, [
    windowed,
    isOpen,
    agentId,
    sessionId,
    mode,
    agent,
    agentConfig,
    suggestedPhrases,
    examplePhrases,
    examplePhraseTagFilter,
    initialSession,
    skipAutoOverlay,
  ]);

  // When sessionId becomes available, update the overlay window
  useEffect(() => {
    if (!sessionId) return;

    const electronAPI = getElectronAPI();
    if (electronAPI?.avatarMode?.updateSession) {
      electronAPI.avatarMode.updateSession(agentId, sessionId).catch(err => {
        console.warn('[useAvatarOverlay] Failed to update overlay session:', err);
      });
    }
  }, [sessionId, agentId]);

  useEffect(() => {
    const electronAPI = getElectronAPI();
    if (!electronAPI?.avatarMode?.onOverlayClosed) {
      return;
    }
    const unsubscribe = electronAPI.avatarMode.onOverlayClosed(data => {
      const isOurOverlay =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);
      if (!isOurOverlay) {
        return;
      }
      setAvatarOverlayActive(false);
      avatarOverlayEnabledRef.current = false;
    });
    return unsubscribe;
  }, [agentId, sessionId]);

  useEffect(() => {
    const electronAPI = getElectronAPI();
    if (!electronAPI?.avatarMode?.onOpenStream) {
      return;
    }
    const unsubscribe = electronAPI.avatarMode.onOpenStream(data => {
      const isOurOverlay =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);
      if (!isOurOverlay || !data.streamId) {
        return;
      }
      setAvatarOverlayActive(false);
      avatarOverlayEnabledRef.current = false;
      onOpenStream?.(data.sessionId, data.streamId);
    });
    return unsubscribe;
  }, [agentId, onOpenStream, sessionId]);

  useEffect(() => {
    const electronAPI = getElectronAPI();
    if (!electronAPI?.avatarMode?.onToolAction || !onToolAction) {
      return;
    }
    const unsubscribe = electronAPI.avatarMode.onToolAction(data => {
      const isOurOverlay =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);
      if (!isOurOverlay) {
        return;
      }
      onToolAction(data);
    });
    return unsubscribe;
  }, [agentId, onToolAction, sessionId]);

  useEffect(() => {
    if (!avatarOverlayActive) {
      return;
    }
    const electronAPI = getElectronAPI();
    const sendAgentInfo = electronAPI?.avatarMode?.sendAgentInfo;
    if (!sendAgentInfo || !agent?.name) {
      return;
    }
    const timeoutId = window.setTimeout(() => {
      const overlayName = resolvedAgentName ?? agent.name ?? agentId;
      const effectiveIntroPhrases = suggestedPhrases?.introductionPhrase
        ? [suggestedPhrases.introductionPhrase, ...(agent.introductionPhrases ?? [])]
        : (agent.introductionPhrases ?? []);
      const overlayAgentConfig = agentConfig
        ? {
            ...agentConfig,
            name: resolvedAgentName ?? agentConfig.name,
            introductionPhrases: effectiveIntroPhrases,
            fillerPhrases: agent.fillerPhrases ?? agentConfig.fillerPhrases,
            wakeWords: resolvedWakeWords ?? agent.wakeWords ?? agentConfig.wakeWords,
          }
        : undefined;
      void sendAgentInfo(agentId, {
        name: overlayName,
        introductionPhrases: effectiveIntroPhrases,
        examplePhrases: examplePhrases ?? [],
        fillerPhrases: agent.fillerPhrases ?? [],
        agentConfig: overlayAgentConfig,
      }).catch(err => {
        console.warn('[useAvatarOverlay] Failed to send agent info:', err);
      });
    }, 500);
    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [
    agent,
    agentConfig,
    agentId,
    avatarOverlayActive,
    examplePhrases,
    resolvedAgentName,
    resolvedWakeWords,
    suggestedPhrases?.introductionPhrase,
  ]);

  // Close overlay on unmount (handles key change remounts where isOpen doesn't change)
  useEffect(() => {
    return () => {
      const electronAPI = getElectronAPI();
      // Only close if we were the ones who enabled it
      if (avatarOverlayEnabledRef.current && electronAPI?.avatarMode?.disable) {
        electronAPI.avatarMode.disable(agentId).catch(() => {});
      }
    };
  }, [agentId]);

  // Reset avatar overlay state when dialog closes/opens
  useEffect(() => {
    if (!isOpen) {
      // Dialog is closing - disable the overlay window too
      avatarOverlayEnabledRef.current = false;
      setAvatarOverlayActive(false);

      // Actually close the overlay window to prevent duplicates when reopening
      const electronAPI = getElectronAPI();
      if (electronAPI?.avatarMode?.disable && sessionId) {
        electronAPI.avatarMode.disable(sessionId).catch(err => {
          console.warn('[useAvatarOverlay] Failed to disable overlay on close:', err);
        });
      }
    } else if (hasElectronOverlay && !skipAutoOverlay && mode === 'voice') {
      // When reopening in Electron voice mode, hide main window dialog immediately.
      // Text mode should continue to use the in-app dialog.
      setAvatarOverlayActive(true);
    } else if (mode !== 'voice') {
      setAvatarOverlayActive(false);
    }
  }, [isOpen, hasElectronOverlay, skipAutoOverlay, sessionId, mode]);

  return {
    hasElectronOverlay,
    avatarOverlayActive,
    setAvatarOverlayActive,
    avatarOverlayEnabledRef,
    openOverlay,
  };
}
