import { useCallback, useMemo, useRef } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

import { executeTool } from '../../../hooks/useToolsAPI';

// ============================================================================
// Types
// ============================================================================

/** Stream type for determining which tools to use */
export type VisualStreamType = 'desktop' | 'app' | 'browser';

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
  /** Tab ID for browser extension streams */
  tabId?: number;
  /** Display ID for desktop streams */
  displayId?: number;
  /** Pixel width of the source frame used for coordinate selection */
  screenshotWidth?: number;
  /** Pixel height of the source frame used for coordinate selection */
  screenshotHeight?: number;
  /** Whether interactions are enabled */
  enabled?: boolean;
  /** Optional direct transport for low-latency WebRTC input */
  directInputTransport?: {
    isReady: () => boolean;
    sendReliable: (payload: Record<string, unknown>) => boolean;
    sendVolatile: (payload: Record<string, unknown>) => boolean;
  };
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

/** Key event parameters */
export interface KeyParams {
  /** Single key name or key chord/sequnce element */
  key: string;
  /** Optional source hint */
  reason?: string;
  /** Optional modifiers for key event */
  modifiers?: {
    shift?: boolean;
    control?: boolean;
    option?: boolean;
    command?: boolean;
  };
}

/** Result from the hook */
export interface UseVisualStreamInteractionResult {
  /** Send a mouse move event */
  move: (params: Omit<ClickParams, 'clickType' | 'reason'>) => Promise<void>;
  /** Send a click event */
  click: (params: ClickParams) => Promise<void>;
  /** Send a scroll event */
  scroll: (params: ScrollParams) => Promise<void>;
  /** Send a type event */
  type: (params: TypeParams) => Promise<void>;
  /** Send a key event */
  key: (params: KeyParams) => Promise<void>;
  /** Whether the hook is ready for interactions */
  isReady: boolean;
}

// ============================================================================
// Timing helpers
// ============================================================================

const logInteractionTiming = (label: string, startedAt: number, meta?: Record<string, unknown>) => {
  const elapsedMs = Math.max(0, performance.now() - startedAt);
  console.info(`[VisualStreamInteraction] ${label} took ${elapsedMs.toFixed(1)}ms`, meta ?? {});
};

const assertToolExecutionSucceeded = (
  result: Awaited<ReturnType<typeof executeTool>>,
  action: string
): void => {
  if (!result.success || result.isError) {
    throw new Error(result.error || `${action} failed`);
  }
};

// ============================================================================
// Helper: Determine stream type from appId
// ============================================================================

export function getVisualStreamType(appId: string): VisualStreamType {
  const normalizedAppId = appId?.toLowerCase?.() ?? '';
  if (
    normalizedAppId === 'com.google.chrome' ||
    normalizedAppId === 'com.google.chrome.beta' ||
    normalizedAppId === 'com.google.chrome.canary' ||
    normalizedAppId === 'com.google.chrome.dev'
  ) {
    return 'browser';
  }
  switch (appId) {
    case WELL_KNOWN_APP_IDS.DESKTOP:
      return 'desktop';
    case 'browser':
      return 'browser';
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
  displayId,
  windowId,
  appId,
  tabId,
  screenshotWidth,
  screenshotHeight,
  enabled = true,
  directInputTransport,
}: UseVisualStreamInteractionParams): UseVisualStreamInteractionResult {
  const directInputSequenceRef = useRef(0);
  const normalizedDisplayId = useMemo(
    () =>
      typeof displayId === 'number' && Number.isFinite(displayId) && displayId > 0
        ? Math.trunc(displayId)
        : undefined,
    [displayId]
  );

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
      case 'browser':
        return Boolean(
          typeof windowId === 'string' && windowId.trim().length > 0
            ? true
            : typeof tabId === 'number' && Number.isFinite(tabId)
        );
      default:
        return false;
    }
  }, [enabled, sessionId, agentId, streamType, appId, windowId, tabId]);

  const buildDirectInputTarget = useCallback(
    () => ({
      streamType,
      ...(appId ? { appId } : {}),
      ...(typeof windowId === 'string' && windowId.trim().length > 0
        ? { windowId: windowId.trim() }
        : {}),
      ...(typeof tabId === 'number' && Number.isFinite(tabId) ? { tabId } : {}),
      ...(normalizedDisplayId !== undefined ? { displayId: normalizedDisplayId } : {}),
    }),
    [appId, normalizedDisplayId, streamType, tabId, windowId]
  );

  const sendDirectInput = useCallback(
    (transport: 'reliable' | 'volatile', payload: Record<string, unknown>): boolean => {
      if (!directInputTransport?.isReady()) {
        return false;
      }
      const enrichedPayload = {
        seq: ++directInputSequenceRef.current,
        sentAt: Date.now(),
        target: buildDirectInputTarget(),
        ...payload,
      };
      return transport === 'reliable'
        ? directInputTransport.sendReliable(enrichedPayload)
        : directInputTransport.sendVolatile(enrichedPayload);
    },
    [buildDirectInputTarget, directInputTransport]
  );

  const move = useCallback(
    async ({
      x,
      y,
      coordinateSystem = streamType === 'browser' ? 'viewport' : 'window',
    }: Omit<ClickParams, 'clickType' | 'reason'>) => {
      if (!isReady) {
        return;
      }

      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);

      if (
        sendDirectInput('volatile', {
          type: 'move',
          x: normalizedX,
          y: normalizedY,
          coordinateSystem,
        })
      ) {
        return;
      }
      if (directInputTransport) {
        return;
      }

      if (streamType === 'browser') {
        return;
      }

      const startedAt = performance.now();
      const resolvedAppId = streamType === 'app' ? (appId ?? '') : 'desktop';
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'move_cursor',
            appId: resolvedAppId,
            x: normalizedX,
            y: normalizedY,
            initiatedBy: 'user',
            source: 'user',
            ...(normalizedDisplayId !== undefined ? { display: normalizedDisplayId } : {}),
          },
          agentId,
          sessionId,
          x_aglit_ai_tool_reason: 'UI: User moving cursor on live stream',
          userInitiated: true,
        });
        assertToolExecutionSucceeded(result, 'Desktop move cursor');
      } finally {
        logInteractionTiming('desktop move', startedAt, { streamType });
      }
    },
    [
      agentId,
      appId,
      directInputTransport,
      isReady,
      normalizedDisplayId,
      sendDirectInput,
      sessionId,
      streamType,
    ]
  );

  // Click handler using p1_desktop tool
  const click = useCallback(
    async ({ x, y, clickType = 'left', coordinateSystem }: ClickParams) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      const normalizedX = Math.round(x);
      const normalizedY = Math.round(y);

      if (
        sendDirectInput('reliable', {
          type: 'click',
          x: normalizedX,
          y: normalizedY,
          clickType,
          coordinateSystem: coordinateSystem ?? (streamType === 'browser' ? 'viewport' : 'window'),
        })
      ) {
        return;
      }

      if (streamType === 'browser') {
        const resolvedWindowId =
          typeof windowId === 'string' && windowId.trim().length > 0
            ? windowId.trim()
            : typeof tabId === 'number'
              ? String(tabId)
              : undefined;
        const startedAt = performance.now();
        try {
          const result = await executeTool({
            toolName: 'p1_browser',
            args: {
              action: 'click',
              x: normalizedX,
              y: normalizedY,
              clickType,
              initiatedBy: 'user',
              source: 'user',
              ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
              ...(typeof tabId === 'number' ? { tabId } : {}),
            },
            agentId,
            sessionId,
            x_aglit_ai_tool_reason: 'UI: User click on live stream',
            userInitiated: true,
          });
          assertToolExecutionSucceeded(result, 'Browser click');
        } finally {
          logInteractionTiming('browser click', startedAt, {
            streamType,
            clickType,
          });
        }
        return;
      }

      const resolvedAppId = streamType === 'app' ? (appId ?? '') : 'desktop';

      // Parse windowId to number if present (p1_desktop expects number)
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      const startedAt = performance.now();
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'click',
            appId: resolvedAppId,
            x: normalizedX,
            y: normalizedY,
            clickType,
            initiatedBy: 'user',
            source: 'user',
            ...(coordinateSystem ? { coordinateSystem } : {}),
            ...(streamType === 'app' &&
            coordinateSystem !== 'screen' &&
            typeof screenshotWidth === 'number' &&
            typeof screenshotHeight === 'number'
              ? {
                  screenshotWidth: Math.round(screenshotWidth),
                  screenshotHeight: Math.round(screenshotHeight),
                }
              : {}),
            ...(normalizedDisplayId !== undefined ? { display: normalizedDisplayId } : {}),
            windowId: streamType === 'app' ? numericWindowId : undefined,
          },
          agentId,
          sessionId,
          x_aglit_ai_tool_reason: 'UI: User click on live stream',
          userInitiated: true,
        });
        assertToolExecutionSucceeded(result, 'Desktop click');
      } catch (error) {
        console.error('[VisualStreamInteraction] Click failed:', error);
        throw error;
      } finally {
        logInteractionTiming('desktop click', startedAt, {
          streamType,
          clickType,
        });
      }
    },
    [
      agentId,
      appId,
      isReady,
      normalizedDisplayId,
      screenshotHeight,
      screenshotWidth,
      sessionId,
      streamType,
      tabId,
      windowId,
      sendDirectInput,
    ]
  );

  // Scroll handler using p1_desktop tool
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

      const scrollAmount = Math.min(Math.abs(deltaY ?? deltaX ?? amount), 1000);

      if (
        sendDirectInput('volatile', {
          type: 'scroll',
          deltaX,
          deltaY,
          ...(typeof x === 'number' ? { x: Math.round(x) } : {}),
          ...(typeof y === 'number' ? { y: Math.round(y) } : {}),
        })
      ) {
        return;
      }

      if (streamType === 'browser') {
        const resolvedWindowId =
          typeof windowId === 'string' && windowId.trim().length > 0
            ? windowId.trim()
            : typeof tabId === 'number'
              ? String(tabId)
              : undefined;
        const startedAt = performance.now();
        try {
          const result = await executeTool({
            toolName: 'p1_browser',
            args: {
              action: 'scroll',
              deltaX,
              deltaY,
              x,
              y,
              initiatedBy: 'user',
              source: 'user',
              ...(derivedDirection ? { direction: derivedDirection } : {}),
              ...(scrollAmount ? { amount: scrollAmount } : {}),
              ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
              ...(typeof tabId === 'number' ? { tabId } : {}),
            },
            agentId,
            sessionId,
            x_aglit_ai_tool_reason: 'UI: User scroll on live stream',
            userInitiated: true,
          });
          assertToolExecutionSucceeded(result, 'Browser scroll');
        } finally {
          logInteractionTiming('browser scroll', startedAt, {
            streamType,
            direction: derivedDirection,
          });
        }
        return;
      }

      const resolvedAppId = streamType === 'app' ? (appId ?? '') : 'desktop';

      // Parse windowId to number if present (p1_desktop expects number)
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      const startedAt = performance.now();
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'scroll',
            appId: resolvedAppId,
            direction: derivedDirection,
            amount: scrollAmount,
            x,
            y,
            initiatedBy: 'user',
            source: 'user',
            ...(normalizedDisplayId !== undefined ? { display: normalizedDisplayId } : {}),
            windowId: streamType === 'app' ? numericWindowId : undefined,
          },
          agentId,
          sessionId,
          x_aglit_ai_tool_reason: 'UI: User scroll on live stream',
          userInitiated: true,
        });
        assertToolExecutionSucceeded(result, 'Desktop scroll');
      } catch (error) {
        console.error('[VisualStreamInteraction] Scroll failed:', error);
        throw error;
      } finally {
        logInteractionTiming('desktop scroll', startedAt, {
          streamType,
          direction: derivedDirection,
        });
      }
    },
    [isReady, streamType, appId, windowId, agentId, sessionId, tabId, sendDirectInput]
  );

  // Type handler using p1_desktop tool
  const type = useCallback(
    async ({ text, reason }: TypeParams) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      if (
        sendDirectInput('reliable', {
          type: 'type',
          text,
        })
      ) {
        return;
      }

      if (streamType === 'browser') {
        const resolvedWindowId =
          typeof windowId === 'string' && windowId.trim().length > 0
            ? windowId.trim()
            : typeof tabId === 'number'
              ? String(tabId)
              : undefined;
        const startedAt = performance.now();
        try {
          const result = await executeTool({
            toolName: 'p1_browser',
            args: {
              action: 'type_text',
              text,
              initiatedBy: 'user',
              source: 'user',
              ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
              ...(typeof tabId === 'number' ? { tabId } : {}),
            },
            agentId,
            sessionId,
            x_aglit_ai_tool_reason: reason ?? 'UI: User typing on live stream',
            userInitiated: true,
          });
          assertToolExecutionSucceeded(result, 'Browser type');
        } catch (error) {
          console.error('[VisualStreamInteraction] Browser type failed:', error);
          throw error;
        } finally {
          logInteractionTiming('browser type', startedAt, {
            streamType,
            textLength: text.length,
          });
        }
        return;
      }

      if (streamType !== 'app' && streamType !== 'desktop') {
        console.warn('[VisualStreamInteraction] Typing requires an app or desktop stream');
        return;
      }

      // Parse windowId to number if present (p1_desktop expects number)
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      const startedAt = performance.now();
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'type',
            appId: streamType === 'desktop' ? 'desktop' : (appId ?? ''),
            text,
            initiatedBy: 'user',
            source: 'user',
            ...(normalizedDisplayId !== undefined ? { display: normalizedDisplayId } : {}),
            windowId: streamType === 'app' ? numericWindowId : undefined,
          },
          agentId,
          sessionId,
          x_aglit_ai_tool_reason: reason ?? 'UI: User typing on live stream',
          userInitiated: true,
        });
        assertToolExecutionSucceeded(result, 'Desktop type');
      } catch (error) {
        console.error('[VisualStreamInteraction] Type failed:', error);
        throw error;
      } finally {
        logInteractionTiming('desktop type', startedAt, {
          streamType,
          textLength: text.length,
        });
      }
    },
    [isReady, streamType, appId, windowId, agentId, sessionId, tabId, sendDirectInput]
  );

  // Key handler using p1_desktop tool action
  const key = useCallback(
    async ({ key, reason, modifiers }: KeyParams) => {
      if (!isReady) {
        console.warn('[VisualStreamInteraction] Not ready for interactions');
        return;
      }

      if (
        sendDirectInput('reliable', {
          type: 'key',
          key: key.trim(),
          ...(modifiers ? { modifiers } : {}),
        })
      ) {
        return;
      }

      if (streamType === 'browser') {
        console.warn('[VisualStreamInteraction] Key events are not supported for browser streams');
        return;
      }

      const resolvedAppId = streamType === 'app' ? (appId ?? '') : 'desktop';
      const numericWindowId = windowId ? parseInt(windowId.replace(/^window:/, ''), 10) : undefined;

      const startedAt = performance.now();
      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'key',
            appId: resolvedAppId,
            key: key.trim(),
            event: 'press',
            initiatedBy: 'user',
            source: 'user',
            ...(modifiers ? { modifiers } : {}),
            ...(normalizedDisplayId !== undefined ? { display: normalizedDisplayId } : {}),
            ...(streamType === 'app' ? { windowId: numericWindowId } : {}),
          },
          agentId,
          sessionId,
          x_aglit_ai_tool_reason: reason ?? 'UI: User key press on live stream',
          userInitiated: true,
        });
        assertToolExecutionSucceeded(result, 'Desktop key');
      } catch (error) {
        console.error('[VisualStreamInteraction] Key failed:', error);
        throw error;
      } finally {
        logInteractionTiming('desktop key', startedAt, {
          streamType,
          key,
        });
      }
    },
    [isReady, streamType, appId, windowId, agentId, sessionId, normalizedDisplayId, sendDirectInput]
  );

  return {
    move,
    click,
    scroll,
    type,
    key,
    isReady,
  };
}
