import { useCallback, useMemo } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import api from '../../../hooks/api';

// ============================================================================
// Types
// ============================================================================

/** Stream type for determining which tools to use */
export type VisualStreamType = 'browser' | 'desktop' | 'app';

/** Click types supported by desktop and app tools */
export type ClickType = 'left' | 'right' | 'double';

/** Scroll direction for desktop and app tools */
export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** Parameters for the hook */
export interface UseVisualStreamInteractionParams {
  /** Session ID for the current session */
  sessionId: string;
  /** Agent ID for tool execution */
  agentId: string;
  /** Stream type (browser, desktop, or app) */
  streamType: VisualStreamType;
  /** Browser ID for browser streams */
  browserId?: string;
  /** Bundle ID for app streams (e.g., "com.apple.finder") */
  bundleId?: string;
  /** Window ID for app streams */
  windowId?: number;
  /** Display ID for desktop streams */
  displayId?: number;
  /** Whether interactions are enabled */
  enabled?: boolean;
  /** Whether user-initiated actions should be hidden from conversation logs */
  hideUserActionsFromAgent?: boolean;
}

/** Click event parameters */
export interface ClickParams {
  /** X coordinate */
  x: number;
  /** Y coordinate */
  y: number;
  /** Click type (default: 'left') */
  clickType?: ClickType;
  /** Coordinate system for the provided x/y */
  coordinateSystem?: 'viewport' | 'window' | 'display' | 'screen';
  /** Reason for the action (shown in live stream footer) */
  reason?: string;
}

/** Scroll event parameters */
export interface ScrollParams {
  /** Scroll direction or delta values */
  direction?: ScrollDirection;
  /** Delta X for browser (positive = right) */
  deltaX?: number;
  /** Delta Y for browser (positive = down) */
  deltaY?: number;
  /** Scroll amount in pixels for desktop/app (default: 100) */
  amount?: number;
  /** X coordinate for scroll origin */
  x?: number;
  /** Y coordinate for scroll origin */
  y?: number;
}

/** Type event parameters */
export interface TypeParams {
  /** Text to type */
  text: string;
  /** Reason for typing (shown in live stream footer) */
  reason?: string;
}

/** Result from the hook */
export interface UseVisualStreamInteractionResult {
  /** Send a click event */
  click: (params: ClickParams) => Promise<void>;
  /** Send a scroll event */
  scroll: (params: ScrollParams) => Promise<void>;
  /** Send a type event */
  type: (params: TypeParams) => Promise<void>;
  /** Whether the hook is ready for interactions */
  isReady: boolean;
}

// ============================================================================
// Helper: Determine stream type from appId
// ============================================================================

export function getVisualStreamType(appId: string): VisualStreamType {
  switch (appId) {
    case WELL_KNOWN_APP_IDS.BROWSER:
      return 'browser';
    case WELL_KNOWN_APP_IDS.DESKTOP:
      return 'desktop';
    default:
      // Any bundle ID is an app
      return 'app';
  }
}

// ============================================================================
// Hook Implementation
// ============================================================================

/**
 * Hook for handling visual stream interactions (click, scroll, type).
 * Maps user interactions to the appropriate tool calls based on stream type.
 */
export function useVisualStreamInteraction({
  sessionId,
  agentId,
  streamType,
  browserId,
  bundleId,
  windowId,
  enabled = true,
  hideUserActionsFromAgent = false,
}: UseVisualStreamInteractionParams): UseVisualStreamInteractionResult {
  const apiClient = api;

  // Determine if we have enough context for interactions
  const isReady = useMemo(() => {
    if (!enabled || !sessionId || !agentId) {
      return false;
    }
    switch (streamType) {
      case 'browser':
      case 'desktop':
        return true;
      case 'app':
        return Boolean(bundleId && windowId != null);
      default:
        return false;
    }
  }, [enabled, sessionId, agentId, streamType, bundleId, windowId]);

  const executeDesktopInteraction = useCallback(
    async (action: 'click' | 'scroll' | 'type', args: Record<string, unknown>) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      try {
        await apiClient.call({
          method: 'POST',
          path: `/chats/${sessionId}/live-streams/desktop/${action}`,
          body: {
            ...args,
            sessionId,
            agentId,
          },
        });
      } catch (error) {
        console.error(`[VisualStreamInteraction] Desktop ${action} failed:`, error);
        throw error;
      }
    },
    [agentId, apiClient, isReady, sessionId]
  );

  const executeBrowserInteraction = useCallback(
    async (action: 'click' | 'scroll' | 'type', args: Record<string, unknown>) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      try {
        await apiClient.call({
          method: 'POST',
          path: `/chats/${sessionId}/live-streams/browser/${action}`,
          body: {
            ...args,
            sessionId,
            agentId,
          },
        });
      } catch (error) {
        console.error(`[VisualStreamInteraction] Browser ${action} failed:`, error);
        throw error;
      }
    },
    [agentId, apiClient, isReady, sessionId]
  );

  // Click handler
  const click = useCallback(
    async ({ x, y, clickType = 'left', reason, coordinateSystem }: ClickParams) => {
      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);

      if (streamType === 'browser') {
        await executeBrowserInteraction('click', {
          x: normalizedX,
          y: normalizedY,
          browserId,
          reason,
          hideFromConversation: hideUserActionsFromAgent === true,
        });
        return;
      }

      if (streamType === 'app') {
        const resolvedSystem: 'window' | 'screen' =
          coordinateSystem === 'screen' ? 'screen' : 'window';
        await executeDesktopInteraction('click', {
          bundleId,
          windowId,
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem: resolvedSystem,
          initiatedBy: 'user',
        });
        return;
      }

      await executeDesktopInteraction('click', {
        bundleId: 'desktop',
        x: normalizedX,
        y: normalizedY,
        clickType,
        coordinateSystem: 'screen',
        initiatedBy: 'user',
      });
    },
    [
      streamType,
      executeDesktopInteraction,
      executeBrowserInteraction,
      bundleId,
      windowId,
      browserId,
      hideUserActionsFromAgent,
    ]
  );

  // Scroll handler
  const scroll = useCallback(
    async ({ direction, deltaX, deltaY, amount = 100, x, y }: ScrollParams) => {
      let derivedDirection = direction;
      if (!derivedDirection && (deltaX != null || deltaY != null)) {
        if (Math.abs(deltaY ?? 0) >= Math.abs(deltaX ?? 0)) {
          derivedDirection = (deltaY ?? 0) > 0 ? 'down' : 'up';
        } else {
          derivedDirection = (deltaX ?? 0) > 0 ? 'right' : 'left';
        }
      }

      if (!derivedDirection) {
        return;
      }

      if (streamType === 'browser') {
        await executeBrowserInteraction('scroll', {
          deltaX,
          deltaY,
          browserId,
          reason: 'User scroll',
          hideFromConversation: hideUserActionsFromAgent === true,
        });
        return;
      }

      const payload: Record<string, unknown> = {
        direction: derivedDirection,
        amount: Math.min(Math.abs(deltaY ?? deltaX ?? amount), 1000),
        x,
        y,
        initiatedBy: 'user',
      };

      if (streamType === 'app') {
        await executeDesktopInteraction('scroll', {
          ...payload,
          bundleId,
          windowId,
        });
        return;
      }

      await executeDesktopInteraction('scroll', {
        ...payload,
        bundleId: 'desktop',
      });
    },
    [
      streamType,
      executeDesktopInteraction,
      executeBrowserInteraction,
      bundleId,
      windowId,
      browserId,
      hideUserActionsFromAgent,
    ]
  );

  // Type handler
  const type = useCallback(
    async ({ text, reason }: TypeParams) => {

      if (streamType === 'browser') {
        await executeBrowserInteraction('type', {
          text,
          browserId,
          reason,
          hideFromConversation: hideUserActionsFromAgent === true,
        });
        return;
      }

      if (streamType !== 'app') {
        console.warn('[VisualStreamInteraction] Typing requires an app stream with window context');
        return;
      }

      await executeDesktopInteraction('type', {
        bundleId,
        windowId,
        text,
        reason,
      });
    },
    [
      streamType,
      executeDesktopInteraction,
      executeBrowserInteraction,
      bundleId,
      windowId,
      browserId,
      hideUserActionsFromAgent,
    ]
  );

  return {
    click,
    scroll,
    type,
    isReady,
  };
}
