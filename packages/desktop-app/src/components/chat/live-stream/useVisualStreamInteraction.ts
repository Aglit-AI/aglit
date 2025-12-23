import { useCallback, useMemo } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';

// ============================================================================
// Types
// ============================================================================

/** Stream type for determining which tools to use */
export type VisualStreamType = 'desktop' | 'app';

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
  /** Stream type (desktop or app) */
  streamType: VisualStreamType;
  /** Bundle ID for app streams (e.g., "com.apple.finder") */
  appId?: string;
  /** Window ID for app streams */
  windowId?: string;
  /** Display ID for desktop streams */
  displayId?: number;
  /** Whether interactions are enabled */
  enabled?: boolean;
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
  windowId,
  appId,
  enabled = true,
}: UseVisualStreamInteractionParams): UseVisualStreamInteractionResult {

  // Determine if we have enough context for interactions
  const isReady = useMemo(() => {
    if (!enabled || !sessionId || !agentId) {
      return false;
    }
    switch (streamType) {
      case 'desktop':
        return true;
      case 'app':
        return Boolean(appId && typeof windowId === 'string' && windowId.trim().length > 0);
      default:
        return false;
    }
  }, [enabled, sessionId, agentId, streamType, appId, windowId]);

  // Click handler using p1_desktop_input tool
  const click = useCallback(
    async ({ x, y, clickType = 'left' }: ClickParams) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);

      const resolvedAppId = streamType === 'app' ? appId ?? '' : 'desktop';

      // Parse windowId to number if present (p1_desktop_input expects number)
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      try {
        await executeTool({
          toolName: 'p1_desktop_input',
          args: {
            action: 'click',
            appId: resolvedAppId,
            x: normalizedX,
            y: normalizedY,
            clickType,
            windowId: streamType === 'app' ? numericWindowId : undefined,
          },
          agentId,
          sessionId,
          reason: 'UI: User click on live stream',
          userInitiated: true,
        });
      } catch (error) {
        console.error('[VisualStreamInteraction] Click failed:', error);
        throw error;
      }
    },
    [isReady, streamType, appId, windowId, agentId, sessionId]
  );

  // Scroll handler using p1_desktop_input tool
  const scroll = useCallback(
    async ({ direction, deltaX, deltaY, amount = 100, x, y }: ScrollParams) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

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

      const resolvedAppId = streamType === 'app' ? appId ?? '' : 'desktop';
      const scrollAmount = Math.min(Math.abs(deltaY ?? deltaX ?? amount), 1000);

      // Parse windowId to number if present (p1_desktop_input expects number)
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      try {
        await executeTool({
          toolName: 'p1_desktop_input',
          args: {
            action: 'scroll',
            appId: resolvedAppId,
            direction: derivedDirection,
            amount: scrollAmount,
            x,
            y,
            windowId: streamType === 'app' ? numericWindowId : undefined,
          },
          agentId,
          sessionId,
          reason: 'UI: User scroll on live stream',
          userInitiated: true,
        });
      } catch (error) {
        console.error('[VisualStreamInteraction] Scroll failed:', error);
        throw error;
      }
    },
    [isReady, streamType, appId, windowId, agentId, sessionId]
  );

  // Type handler using p1_desktop_input tool
  const type = useCallback(
    async ({ text, reason }: TypeParams) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      if (streamType !== 'app') {
        console.warn('[VisualStreamInteraction] Typing requires an app stream with window context');
        return;
      }

      // Parse windowId to number if present (p1_desktop_input expects number)
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      try {
        await executeTool({
          toolName: 'p1_desktop_input',
          args: {
            action: 'type',
            appId: appId ?? '',
            text,
            windowId: numericWindowId,
          },
          agentId,
          sessionId,
          reason: reason ?? 'UI: User typing on live stream',
          userInitiated: true,
        });
      } catch (error) {
        console.error('[VisualStreamInteraction] Type failed:', error);
        throw error;
      }
    },
    [isReady, streamType, appId, windowId, agentId, sessionId]
  );

  return {
    click,
    scroll,
    type,
    isReady,
  };
}
