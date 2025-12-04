import { Request, Response } from 'express';

import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { BrowserService } from '../services/core/browser/browser-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import { DesktopClickTool } from '../services/tool/first-party-providers/desktop/tools/click';
import { DesktopTypeTool } from '../services/tool/first-party-providers/desktop/tools/type';
import { DesktopScrollTool } from '../services/tool/first-party-providers/desktop/tools/scroll';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { container } from 'tsyringe';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';
import { LiveStreamStreamIdService } from '../services/live-stream/stream-id-service';

const extractErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};

const isSessionMissingMessage = (message: string): boolean => {
  return message.toLowerCase().includes('session not found');
};

const isDesktopMissingMessage = (message: string): boolean => {
  const normalized = message.toLowerCase();
  return (
    normalized.includes('application not found') ||
    normalized.includes('terminated') ||
    normalized.includes('not running')
  );
};

export interface LiveStreamInteractionRouterDependencies {
  browserService: BrowserService;
  desktopService?: DesktopService;
  desktopCapturerService?: WindowRecordingService;
  storageManager?: FileStorageManager;
}

interface BrowserCaptureSettingsRequest {
  sessionId: string;
  highFps?: boolean;
  everyNthFrame?: number;
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  interactiveMode?: boolean; // Enable faster frame broadcasts for interactive mode
}

interface DesktopInteractionContext {
  sessionId: string;
  agentId: string;
}

interface DesktopClickRequest extends DesktopInteractionContext {
  bundleId: string;
  x: number;
  y: number;
  clickType?: 'left' | 'right' | 'double' | 'touchpad_expand';
  streamId?: string | null;
}

interface DesktopTypeRequest extends DesktopInteractionContext {
  bundleId: string;
  text: string;
  delay?: number;
  streamId?: string | null;
}

interface DesktopScrollRequest extends DesktopInteractionContext {
  bundleId: string;
  streamId?: string | null;
  direction: 'up' | 'down' | 'left' | 'right';
  amount?: number;
  x?: number;
  y?: number;
}

interface DesktopCaptureSettingsRequest {
  windowId: string;
  quality?: number;
  intervalMs?: number; // Capture interval in ms (default 2000 = 0.5 FPS, use 500 for 2 FPS)
  interactiveMode?: boolean; // Enable faster frame broadcasts for interactive mode
  agentId?: string; // Required for interactive mode
}

interface BrowserInteractionRequest extends DesktopInteractionContext {
  browserId?: string;
  reason?: string;
  hideFromConversation?: boolean;
}

interface BrowserClickRequest extends BrowserInteractionRequest {
  x: number;
  y: number;
  implicitWaitMs?: number;
}

interface BrowserScrollRequest extends BrowserInteractionRequest {
  deltaX?: number;
  deltaY?: number;
}

interface BrowserTypeRequest extends BrowserInteractionRequest {
  text: string;
  pressEnter?: boolean;
  specialKeys?: string[];
  clearBehavior?: 'none' | 'selectAllDelete';
}

export function createLiveStreamInteractionRouter(
  deps: LiveStreamInteractionRouterDependencies,
  config?: Partial<BaseRouterConfig>
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'live-stream-interactions',
    ...config,
  });

  const storageManager =
    deps.storageManager ?? container.resolve<FileStorageManager>('StorageManager');
  const liveStreamControllerService = container.resolve(LiveStreamControllerService);
  const desktopCapturerService = deps.desktopCapturerService;
  const desktopService =
    deps.desktopService ??
    new DesktopService(storageManager, liveStreamControllerService, desktopCapturerService);
  const desktopClickTool = new DesktopClickTool(desktopService);
  const desktopTypeTool = new DesktopTypeTool(desktopService);
  const desktopScrollTool = new DesktopScrollTool(desktopService);

  // Helper to get sessionId from route params (when mounted as sub-router) or body (standalone)
  const getSessionId = (req: Request): string | undefined => {
    return req.params.sessionId || (req.body as { sessionId?: string })?.sessionId;
  };

  const resolveBrowserStreamId = (sessionId: string, browserId?: string | null): string =>
    LiveStreamStreamIdService.deriveBrowserStreamId(sessionId, { browserId });

  const annotateBrowserAction = async (
    request: BrowserInteractionRequest,
    action: string,
    metadata?: Record<string, unknown>
  ) => {
    const { agentId, sessionId, browserId, reason, hideFromConversation } = request;
    if (!agentId || !sessionId) {
      return;
    }

    try {
      await liveStreamControllerService.annotateStreamAction({
        agentId,
        sessionId,
        streamId: resolveBrowserStreamId(sessionId, browserId),
        streamType: 'browser',
        toolResult: {
          _meta: {
            action,
            toolId: action,
            toolDisplayName: 'User',
            toolReason: request.reason ?? 'User interaction',
            hiddenFromConversation: hideFromConversation === true,
            ...metadata,
          },
        },
      });
    } catch (error) {
      console.warn(
        '⚠️ [LiveStreamInteraction] Failed to annotate browser action:',
        error instanceof Error ? error.message : error
      );
    }
  };

  type BrowserToolRunStatus = 'success' | 'pending' | 'error';

  // Browser interactions now rely on the unified desktop tools.

  baseRouter.registerRoutes([
    {
      path: '/browser/capture-settings',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { highFps, everyNthFrame, quality, maxWidth, maxHeight, interactiveMode } =
          req.body as BrowserCaptureSettingsRequest;

        if (!sessionId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId is required',
          });
        }

        const targetEveryNthFrame =
          everyNthFrame !== undefined
            ? everyNthFrame
            : typeof highFps === 'boolean'
              ? highFps
                ? 1
                : 3
              : undefined;
        const targetQuality =
          quality !== undefined
            ? quality
            : typeof highFps === 'boolean'
              ? highFps
                ? 80
                : 65
              : undefined;

        const updated = await deps.browserService.updateScreencastSettings(sessionId, {
          everyNthFrame: targetEveryNthFrame,
          quality: targetQuality,
          maxWidth,
          maxHeight,
        });

        if (!updated) {
          return res.status(409).json({
            success: false,
            error: 'screencast_not_active',
            message: 'No active browser screencast to update for this session.',
          });
        }

        // Enable/disable faster frame broadcasts for interactive mode
        if (typeof interactiveMode === 'boolean') {
          const sessionInfo = deps.browserService.getSessionInfo(sessionId);
          if (sessionInfo?.agentId && sessionInfo?.browserId) {
            const streamId = resolveBrowserStreamId(sessionId, sessionInfo.browserId);
            liveStreamControllerService.setInteractiveMode(
              sessionInfo.agentId,
              sessionId,
              streamId,
              interactiveMode
            );
          }
        }

        return res.json({
          success: true,
          sessionId,
          highFps: typeof highFps === 'boolean' ? highFps : undefined,
          everyNthFrame: targetEveryNthFrame,
          quality: targetQuality,
          maxWidth,
          maxHeight,
          interactiveMode,
        });
      },
    },
    {
      path: '/desktop/click',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const {
          bundleId,
          x,
          y,
          clickType = 'left',
          sessionId,
          agentId,
        } = req.body as DesktopClickRequest;

        if (!bundleId || typeof bundleId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'bundleId is required',
          });
        }

        if (typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'x and y are required',
          });
        }

        const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
        const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';

        if (!normalizedSessionId || !normalizedAgentId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        try {
          const result = await desktopClickTool.execute(
            {
              bundleId,
              x,
              y,
              clickType,
              initiatedBy: 'user',
            },
            {
              agentId: normalizedAgentId,
              sessionId: normalizedSessionId,
            }
          );
          if (result.isError) {
            const firstContent = Array.isArray(result.content) ? result.content[0] : undefined;
            const errorMessage =
              firstContent && firstContent.type === 'text'
                ? firstContent.text
                : 'Desktop click rejected';
            return res.status(400).json({
              success: false,
              error: errorMessage,
            });
          }

          return res.json({ success: true, result });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Desktop click failed:', error);
          const message = extractErrorMessage(error);
          if (isDesktopMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'The application window is no longer available.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message || 'Failed to execute desktop click',
          });
        }
      },
    },
    {
      path: '/desktop/type',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { bundleId, text, delay, sessionId, agentId } = req.body as DesktopTypeRequest;

        if (!bundleId || typeof bundleId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'bundleId is required',
          });
        }

        if (typeof text !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'text is required and must be a string',
          });
        }

        const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
        const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';

        if (!normalizedSessionId || !normalizedAgentId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        try {
          const result = await desktopTypeTool.execute(
            {
              bundleId,
              text,
              delay,
              initiatedBy: 'user',
            },
            {
              agentId: normalizedAgentId,
              sessionId: normalizedSessionId,
            }
          );
          if (result.isError) {
            const firstContent = Array.isArray(result.content) ? result.content[0] : undefined;
            const errorMessage =
              firstContent && firstContent.type === 'text'
                ? firstContent.text
                : 'Desktop typing rejected';
            return res.status(400).json({
              success: false,
              error: errorMessage,
            });
          }

          return res.json({ success: true, result });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Desktop typing failed:', error);
          const message = extractErrorMessage(error);
          if (isDesktopMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'The application window is no longer available.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message || 'Failed to execute desktop typing',
          });
        }
      },
    },
    {
      path: '/desktop/scroll',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { bundleId, direction, amount, x, y, sessionId, agentId } =
          req.body as DesktopScrollRequest;

        if (!bundleId || typeof bundleId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'bundleId is required',
          });
        }

        if (!direction || !['up', 'down', 'left', 'right'].includes(direction)) {
          return res.status(400).json({
            success: false,
            error: 'direction must be one of up, down, left, right',
          });
        }

        const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
        const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';

        if (!normalizedSessionId || !normalizedAgentId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        let normalizedAmount = typeof amount === 'number' ? amount : undefined;
        if (normalizedAmount !== undefined) {
          if (!Number.isFinite(normalizedAmount)) {
            return res.status(400).json({
              success: false,
              error: 'amount must be a finite number',
            });
          }
          normalizedAmount = Math.max(1, Math.min(Math.round(normalizedAmount), 1000));
        }

        try {
          const result = await desktopScrollTool.execute(
            {
              bundleId,
              direction,
              amount: normalizedAmount,
              x,
              y,
              initiatedBy: 'user',
            },
            {
              agentId: normalizedAgentId,
              sessionId: normalizedSessionId,
            }
          );

          if (result.isError) {
            const firstContent = Array.isArray(result.content) ? result.content[0] : undefined;
            const errorMessage =
              firstContent && firstContent.type === 'text'
                ? firstContent.text
                : 'Desktop scroll rejected';
            return res.status(400).json({
              success: false,
              error: errorMessage,
            });
          }

          return res.json({ success: true, result });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Desktop scroll failed:', error);
          const message = extractErrorMessage(error);
          if (isDesktopMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'The application window is no longer available.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message || 'Failed to execute desktop scroll',
          });
        }
      },
    },
    {
      path: '/desktop/capture-settings',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { windowId, quality, intervalMs, interactiveMode } =
          req.body as DesktopCaptureSettingsRequest;

        if (!windowId || typeof windowId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'windowId is required',
          });
        }

        try {
          // Try DesktopService first (manages live stream capture loops)
          const desktopServiceUpdated = desktopService.updateStreamCaptureSettings(windowId, {
            intervalMs,
          });

          // Also try WindowRecordingService (manages tool-based captures)
          let capturerServiceUpdated = false;
          if (desktopCapturerService) {
            capturerServiceUpdated = desktopCapturerService.updateCaptureSettings(windowId, {
              intervalMs,
            });
          }

          const updated = desktopServiceUpdated || capturerServiceUpdated;

          if (!updated) {
            return res.status(404).json({
              success: false,
              error: 'No active capture session for this window',
            });
          }

          // Enable/disable faster frame broadcasts for interactive mode
          if (typeof interactiveMode === 'boolean' && sessionId) {
            const { agentId } = req.body as DesktopCaptureSettingsRequest;
            if (agentId) {
              const streamId = `desktop-${windowId}`;
              liveStreamControllerService.setInteractiveMode(
                agentId,
                sessionId,
                streamId,
                interactiveMode
              );
            }
          }

          return res.json({
            success: true,
            windowId,
            quality,
            intervalMs,
            interactiveMode,
            updatedSources: {
              desktopService: desktopServiceUpdated,
              capturerService: capturerServiceUpdated,
            },
          });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Failed to update capture settings:', error);
          const message = extractErrorMessage(error);

          if (message.includes('No active capture session')) {
            return res.status(404).json({
              success: false,
              error: 'No active capture session for this window',
            });
          }

          return res.status(500).json({
            success: false,
            error: message || 'Failed to update capture settings',
          });
        }
      },
    },
    {
      path: '/browser/click',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { x, y, implicitWaitMs, sessionId, agentId, browserId, reason, hideFromConversation } =
          req.body as BrowserClickRequest;

        if (typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'x and y are required',
          });
        }

        if (!sessionId || !agentId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        try {
          const result = await deps.browserService.clickAtCoordinates(sessionId, x, y, {
            implicitWaitMs,
          });

          await annotateBrowserAction(
            { sessionId, agentId, browserId, reason, hideFromConversation },
            'user_browser_click',
            {
              coordinates: { x, y },
            }
          );

          return res.json({ success: true, result });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser click failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'The browser session is no longer available.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message || 'Failed to click in browser stream',
          });
        }
      },
    },
    {
      path: '/browser/scroll',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { deltaX = 0, deltaY = 0, sessionId, agentId, browserId, reason, hideFromConversation } =
          req.body as BrowserScrollRequest;

        if (!sessionId || !agentId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        if (!deltaX && !deltaY) {
          return res.status(400).json({
            success: false,
            error: 'deltaX or deltaY must be provided',
          });
        }

        try {
          await deps.browserService.scrollBy(sessionId, { deltaX, deltaY });

          await annotateBrowserAction(
            { sessionId, agentId, browserId, reason, hideFromConversation },
            'user_browser_scroll',
            {
              deltas: { deltaX, deltaY },
            }
          );

          return res.json({ success: true });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser scroll failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'The browser session is no longer available.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message || 'Failed to scroll browser stream',
          });
        }
      },
    },
    {
      path: '/browser/type',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const {
          text,
          pressEnter,
          specialKeys,
          clearBehavior,
          sessionId,
          agentId,
          browserId,
          reason,
          hideFromConversation,
        } = req.body as BrowserTypeRequest;

        if (!sessionId || !agentId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and agentId are required',
          });
        }

        if (typeof text !== 'string' || text.length === 0) {
          return res.status(400).json({
            success: false,
            error: 'text is required',
          });
        }

        try {
          await deps.browserService.typeWithSpecialKeys(sessionId, text, {
            pressEnter,
            specialKeys,
            clearBehavior,
          });

          await annotateBrowserAction(
            { sessionId, agentId, browserId, reason, hideFromConversation },
            'user_browser_type'
          );

          return res.json({ success: true });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser type failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'The browser session is no longer available.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message || 'Failed to type in browser stream',
          });
        }
      },
    },
  ]);

  return baseRouter.getRouter();
}
