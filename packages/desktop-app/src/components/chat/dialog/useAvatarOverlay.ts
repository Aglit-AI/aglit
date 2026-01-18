/**
 * useAvatarOverlay.ts
 *
 * Hook for managing Electron avatar overlay window state and lifecycle.
 * Encapsulates overlay detection, activation, session updates, and cleanup.
 */

import { useEffect, useMemo, useRef, useState } from 'react';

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
  /** Voice session ID for voice mode */
  voiceSessionId?: string | null;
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
  /** Tag filter for example phrases */
  examplePhraseTagFilter?: string | string[] | null;
  /** Initial session data (used to determine skipMinimize behavior) */
  initialSession?: SessionConversation | null;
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
    examplePhraseTagFilter,
    initialSession,
  } = options;

  // Check if we're in Electron with overlay support - hide dialog immediately if so
  const hasElectronOverlay = useMemo(() => {
    const electronAPI = getElectronAPI();
    return Boolean(electronAPI?.avatarMode?.enable);
  }, []);

  // Track whether overlay has been enabled (prevents duplicate enables)
  const avatarOverlayEnabledRef = useRef(false);

  // Start as true if we have Electron overlay - hide main window dialog immediately
  // Both voice and text modes use overlay windows now
  // But not when skipAutoOverlay is true (e.g., expand from overlay to main app)
  const [avatarOverlayActive, setAvatarOverlayActive] = useState(
    hasElectronOverlay && !skipAutoOverlay
  );

  // NOTE: Closing existing overlays when switching modes is now handled by
  // enableSessionOverlay in session-overlay.ts, which closes any existing window
  // for the same agent before creating a new one.

  // Enable overlay immediately when dialog opens in voice mode - no sessionId required
  // Session will be created lazily when first message is sent
  // Skip when windowed=true (we're already in windowed mode)
  // Skip for text mode - only auto-enable overlay for voice mode
  useEffect(() => {
    console.log('[useAvatarOverlay] Voice mode effect check:', {
      windowed,
      isOpen,
      avatarOverlayEnabledRef: avatarOverlayEnabledRef.current,
      skipAutoOverlay,
      mode,
      agentId,
    });
    // Skip if windowed mode (we're already in the overlay), not open, already enabled, explicitly skipped, or text mode
    if (windowed || !isOpen || avatarOverlayEnabledRef.current || skipAutoOverlay || mode !== 'voice') {
      return;
    }

    const electronAPI = getElectronAPI();
    const avatarMode = electronAPI?.avatarMode;

    if (avatarMode?.enable) {
      avatarOverlayEnabledRef.current = true;
      console.log(
        '[useAvatarOverlay] Enabling avatar overlay for agent:',
        agentId,
        'mode:',
        mode,
        'sessionId:',
        sessionId ?? 'pending',
        'skipMinimize:',
        !!initialSession
      );
      const overlayAgentConfig = agentConfig
        ? {
            ...agentConfig,
            name: agent?.name ?? agentConfig.name,
            introductionPhrases: suggestedPhrases?.introductionPhrase
              ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
              : agent?.introductionPhrases ?? agentConfig.introductionPhrases,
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
            console.log('[useAvatarOverlay] Avatar overlay enabled, windowKey:', result.windowKey);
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
      console.log('[useAvatarOverlay] Updating overlay session:', { agentId, sessionId });
      electronAPI.avatarMode.updateSession(agentId, sessionId).catch(err => {
        console.warn('[useAvatarOverlay] Failed to update overlay session:', err);
      });
    }
  }, [sessionId, agentId]);

  // Close overlay on unmount (handles key change remounts where isOpen doesn't change)
  useEffect(() => {
    return () => {
      const electronAPI = getElectronAPI();
      // Only close if we were the ones who enabled it
      if (avatarOverlayEnabledRef.current && electronAPI?.avatarMode?.disable) {
        console.log('[useAvatarOverlay] Unmounting, closing overlay for agent:', agentId);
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
        console.log(
          '[useAvatarOverlay] Dialog closing, disabling overlay for session:',
          sessionId
        );
        electronAPI.avatarMode.disable(sessionId).catch(err => {
          console.warn('[useAvatarOverlay] Failed to disable overlay on close:', err);
        });
      }
    } else if (hasElectronOverlay && !skipAutoOverlay) {
      // When reopening in Electron with overlay, hide main window dialog immediately
      // Both voice and text modes use overlay windows now
      // But not when skipAutoOverlay is true (e.g., expand from overlay)
      setAvatarOverlayActive(true);
    }
  }, [isOpen, hasElectronOverlay, skipAutoOverlay, sessionId, mode]);

  return {
    hasElectronOverlay,
    avatarOverlayActive,
    setAvatarOverlayActive,
    avatarOverlayEnabledRef,
  };
}
