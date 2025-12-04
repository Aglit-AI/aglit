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
  /** Clear existing text before typing (browser only, default: false for user input) */
  clearBeforeType?: boolean;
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
// Tool IDs
// ============================================================================

const TOOL_IDS = {
  browser: {
    click: 'p1_browser_click',
    scroll: 'p1_browser_scroll',
    type: 'p1_browser_type',
  },
  desktop: {
    click: 'p1_desktop_click',
    scroll: 'p1_desktop_scroll',
    type: 'p1_desktop_type', // Note: Desktop may use AppleScript directly
  },
  app: {
    click: 'p1_desktop_click',
    scroll: 'p1_desktop_scroll',
    type: 'p1_desktop_type',
  },
} as const;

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
  browserId = 'default',
  bundleId,
  windowId,
  displayId,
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
        return true; // browserId has default
      case 'desktop':
        return true; // displayId is optional
      case 'app':
        return Boolean(bundleId && windowId != null);
      default:
        return false;
    }
  }, [enabled, sessionId, agentId, streamType, bundleId, windowId]);

  // Generic tool execution helper
  const executeTool = useCallback(
    async (toolName: string, args: Record<string, unknown>) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      try {
        await apiClient.call({
          method: 'POST',
          path: '/agents/:agentId/tools/execute',
          params: { agentId },
          body: {
            jsonrpc: '2.0',
            id: `${toolName}-${Date.now()}`,
            params: {
              name: toolName,
              arguments: {
                ...args,
                __userInitiated: true,
              },
            },
            _meta: {
              sessionId,
              source: 'user',
              hiddenFromConversation: hideUserActionsFromAgent === true,
            },
          },
        });
      } catch (error) {
        console.error(`[VisualStreamInteraction] Failed to execute ${toolName}:`, error);
        throw error;
      }
    },
    [apiClient, agentId, sessionId, isReady, hideUserActionsFromAgent]
  );

  // Click handler
  const click = useCallback(
    async ({ x, y, clickType = 'left', reason, coordinateSystem }: ClickParams) => {
      const toolId = TOOL_IDS[streamType].click;

      switch (streamType) {
        case 'browser':
          await executeTool(toolId, {
            x: Math.round(x),
            y: Math.round(y),
            browserId,
            reason,
            initiatedBy: 'user',
          });
          break;

        case 'desktop': {
          const resolvedSystem: 'display' | 'screen' =
            coordinateSystem === 'display' && displayId != null
              ? 'display'
              : displayId != null
                ? 'display'
                : 'screen';
          await executeTool(toolId, {
            x: Math.round(x),
            y: Math.round(y),
            clickType,
            displayId: resolvedSystem === 'display' ? displayId : undefined,
            coordinateSystem: resolvedSystem,
            reason,
            initiatedBy: 'user',
          });
          break;
        }
        case 'app': {
          const resolvedSystem: 'window' | 'screen' =
            coordinateSystem === 'screen' ? 'screen' : 'window';
          await executeTool(toolId, {
            bundleId,
            windowId,
            x: Math.round(x),
            y: Math.round(y),
            clickType,
            coordinateSystem: resolvedSystem,
            initiatedBy: 'user',
          });
          break;
        }
      }
    },
    [streamType, executeTool, browserId, displayId, bundleId, windowId]
  );

  // Scroll handler
  const scroll = useCallback(
    async ({ direction, deltaX, deltaY, amount = 100, x, y }: ScrollParams) => {
      const toolId = TOOL_IDS[streamType].scroll;

      switch (streamType) {
        case 'browser':
          // Browser uses deltaX/deltaY directly
          await executeTool(toolId, {
            deltaX: deltaX ?? 0,
            deltaY: deltaY ?? 0,
            browserId,
            initiatedBy: 'user',
          });
          break;

        case 'desktop':
          // Desktop uses direction enum
          // Convert deltaX/deltaY to direction if not provided
          let scrollDir = direction;
          if (!scrollDir && (deltaX != null || deltaY != null)) {
            if (Math.abs(deltaY ?? 0) >= Math.abs(deltaX ?? 0)) {
              scrollDir = (deltaY ?? 0) > 0 ? 'down' : 'up';
            } else {
              scrollDir = (deltaX ?? 0) > 0 ? 'right' : 'left';
            }
          }
          if (scrollDir) {
            await executeTool(toolId, {
              direction: scrollDir,
              amount: Math.min(Math.abs(deltaY ?? deltaX ?? amount), 1000),
              x,
              y,
            });
          }
          break;

        case 'app':
          // App uses direction enum like desktop
          let appScrollDir = direction;
          if (!appScrollDir && (deltaX != null || deltaY != null)) {
            if (Math.abs(deltaY ?? 0) >= Math.abs(deltaX ?? 0)) {
              appScrollDir = (deltaY ?? 0) > 0 ? 'down' : 'up';
            } else {
              appScrollDir = (deltaX ?? 0) > 0 ? 'right' : 'left';
            }
          }
          if (appScrollDir) {
            await executeTool(toolId, {
              bundleId,
              windowId,
              direction: appScrollDir,
              amount: Math.min(Math.abs(deltaY ?? deltaX ?? amount), 1000),
              x,
              y,
            });
          }
          break;
      }
    },
    [streamType, executeTool, browserId, bundleId, windowId]
  );

  // Type handler
  const type = useCallback(
    async ({ text, reason, clearBeforeType = false }: TypeParams) => {
      const toolId = TOOL_IDS[streamType].type;

      switch (streamType) {
        case 'browser':
          await executeTool(toolId, {
            text,
            browserId,
            reason,
            clearBeforeType,
          });
          break;

        case 'desktop':
          // Desktop typing via AppleScript - may need different approach
          // For now, we'll use the same pattern
          await executeTool(toolId, {
            text,
            reason,
          });
          break;

        case 'app':
          await executeTool(toolId, {
            bundleId,
            windowId,
            text,
            reason,
          });
          break;
      }
    },
    [streamType, executeTool, browserId, bundleId, windowId]
  );

  return {
    click,
    scroll,
    type,
    isReady,
  };
}
