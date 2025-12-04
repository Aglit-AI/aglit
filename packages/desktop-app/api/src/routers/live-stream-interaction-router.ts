import { CallToolResult } from '@aglit-ai/types';
import { Request, Response } from 'express';

import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { BrowserService } from '../services/core/browser/browser-automation-service';
import { DesktopCapturerService } from '../services/core/window/desktop-capturer-service';
import { DesktopService } from '../services/core/desktop-service';
import { AppClickTool } from '../services/tool/first-party-providers/app/tools/click';
import { AppTypeTool } from '../services/tool/first-party-providers/app/tools/type';
import { AppScrollTool } from '../services/tool/first-party-providers/app/tools/scroll';
import { ToolsProviderService } from '../services/tool/tools-provider-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { container } from 'tsyringe';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';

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
  desktopCapturerService?: DesktopCapturerService;
  toolsProviderService?: ToolsProviderService;
  storageManager?: FileStorageManager;
}

interface BrowserClickRequest {
  sessionId: string;
  streamId?: string | null;
  x: number;
  y: number;
  metadata?: {
    scrollOffsetX?: number;
    scrollOffsetY?: number;
  };
}

interface BrowserTypeRequest {
  sessionId: string;
  streamId?: string | null;
  text: string;
  pressEnter?: boolean;
  specialKeys?: string[];
}

interface BrowserScrollRequest {
  sessionId: string;
  streamId?: string | null;
  deltaX?: number;
  deltaY?: number;
}

interface BrowserNavigateRequest {
  sessionId: string;
  url: string;
  timeoutMs?: number;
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
  const desktopClickTool = new AppClickTool(desktopService);
  const desktopTypeTool = new AppTypeTool(desktopService);
  const desktopScrollTool = new AppScrollTool(desktopService);
  const toolsProviderService = deps.toolsProviderService ?? container.resolve(ToolsProviderService);

  // Helper to get sessionId from route params (when mounted as sub-router) or body (standalone)
  const getSessionId = (req: Request): string | undefined => {
    return req.params.sessionId || (req.body as { sessionId?: string })?.sessionId;
  };

  type BrowserToolRunStatus = 'success' | 'pending' | 'error';

  const runBrowserTool = async (
    res: Response,
    sessionId: string,
    toolId: string,
    args: Record<string, any>,
    options?: { ackTimeoutMs?: number }
  ): Promise<BrowserToolRunStatus> => {
    const sessionInfo = deps.browserService.getSessionInfo(sessionId);
    if (!sessionInfo) {
      res.status(410).json({
        success: false,
        error: 'This browser session has already closed.',
      });
      return 'error';
    }

    const executionPromise = toolsProviderService.executeTool(
      toolId,
      {
        ...args,
        sessionId: sessionInfo.sessionId,
        initiatedBy: 'user',
      },
      {
        agentId: sessionInfo.agentId,
        sessionId: sessionInfo.sessionId,
      }
    );

    const extractResultError = (result?: CallToolResult | null): string => {
      if (!result) {
        return 'Tool execution failed';
      }
      const firstContent = Array.isArray(result.content) ? result.content[0] : undefined;
      if (firstContent && firstContent.type === 'text' && firstContent.text) {
        return firstContent.text;
      }
      return 'Tool execution failed';
    };

    try {
      let result: CallToolResult | symbol;
      const ackTimeout = options?.ackTimeoutMs ?? 0;

      if (ackTimeout > 0) {
        const pendingToken = Symbol('browser-tool-in-flight');
        const ackPromise = new Promise<symbol>(resolve => {
          const timer = setTimeout(() => resolve(pendingToken), ackTimeout);
          if (typeof timer.unref === 'function') {
            timer.unref();
          }
        });
        result = await Promise.race([executionPromise, ackPromise]);
        if (result === pendingToken) {
          executionPromise
            .then(resolved => {
              if (resolved?.isError) {
                const message = extractResultError(resolved);
                console.warn(
                  `⚠️ [LiveStreamInteraction] Browser tool ${toolId} reported an error after ack: ${message}`
                );
              }
            })
            .catch(error => {
              console.error(
                `❌ [LiveStreamInteraction] Browser tool ${toolId} failed after ack:`,
                error
              );
            });
          return 'pending';
        }
      } else {
        result = await executionPromise;
      }

      const resolvedResult = result as CallToolResult;
      if (resolvedResult?.isError) {
        const message = extractResultError(resolvedResult);
        res.status(500).json({ success: false, error: message });
        return 'error';
      }

      return 'success';
    } catch (error) {
      console.error(`❌ [LiveStreamInteraction] Browser tool ${toolId} failed:`, error);
      const message = extractErrorMessage(error);
      if (isSessionMissingMessage(message)) {
        res.status(410).json({
          success: false,
          error: 'This browser session has already closed.',
        });
      } else {
        res.status(500).json({
          success: false,
          error: message || `Failed to execute browser tool ${toolId}`,
        });
      }
      return 'error';
    }
  };

  baseRouter.registerRoutes([
    {
      path: '/browser/click',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { x, y } = req.body as BrowserClickRequest;

        if (!sessionId || typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'sessionId, x, and y are required',
          });
        }

        const status = await runBrowserTool(
          res,
          sessionId,
          'p1_browser_click',
          {
            x,
            y,
          },
          { ackTimeoutMs: 1200 }
        );
        if (status === 'success') {
          return res.json({ success: true });
        }
        if (status === 'pending') {
          return res.json({ success: true, pending: true });
        }
      },
    },
    {
      path: '/browser/navigate',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { url, timeoutMs } = req.body as BrowserNavigateRequest;

        if (!sessionId || typeof url !== 'string' || url.trim().length === 0) {
          return res.status(400).json({
            success: false,
            error: 'sessionId and url are required',
          });
        }

        const args: Record<string, unknown> = {
          url: url.trim(),
        };

        if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs)) {
          args.timeout_ms = timeoutMs;
        }

        const status = await runBrowserTool(res, sessionId, 'p1_browser_navigate', args);
        if (status === 'success') {
          return res.json({ success: true });
        }
      },
    },
    {
      path: '/browser/type',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const {
          sessionId,
          text,
          pressEnter = false,
          specialKeys = [],
        } = req.body as BrowserTypeRequest;

        if (!sessionId || typeof text !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'sessionId and text are required',
          });
        }

        const status = await runBrowserTool(res, sessionId, 'p1_browser_type', {
          text,
          pressEnter,
          specialKeys,
        });
        if (status === 'success') {
          return res.json({ success: true });
        }
      },
    },
    {
      path: '/browser/scroll',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { deltaX = 0, deltaY = 0 } = req.body as BrowserScrollRequest;

        if (!sessionId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId is required',
          });
        }

        if (deltaX === 0 && deltaY === 0) {
          return res.status(200).json({ success: true });
        }

        const status = await runBrowserTool(res, sessionId, 'p1_browser_scroll', {
          deltaX,
          deltaY,
        });
        if (status === 'success') {
          return res.json({ success: true });
        }
      },
    },
    {
      path: '/browser/hover',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { x, y } = req.body as BrowserClickRequest;

        if (!sessionId || typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'sessionId, x, and y are required',
          });
        }

        const status = await runBrowserTool(res, sessionId, 'p1_browser_move_pointer', {
          x,
          y,
        });
        if (status === 'success') {
          return res.json({ success: true });
        }
      },
    },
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
            const streamId = `browser-${sessionInfo.browserId}`;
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
      path: '/browser/mouse-down',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { x, y, button = 'left' } = req.body;

        if (!sessionId || typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'sessionId, x, and y are required',
          });
        }

        try {
          await deps.browserService.mouseDown(
            sessionId,
            x,
            y,
            button as 'left' | 'right' | 'middle'
          );
          return res.json({ success: true });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser mouse down failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'Browser session not found or ended.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message,
          });
        }
      },
    },
    {
      path: '/browser/mouse-move',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { x, y } = req.body;

        if (!sessionId || typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'sessionId, x, and y are required',
          });
        }

        try {
          await deps.browserService.mouseMove(sessionId, x, y);
          return res.json({ success: true });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser mouse move failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'Browser session not found or ended.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message,
          });
        }
      },
    },
    {
      path: '/browser/mouse-up',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { x, y, button = 'left' } = req.body;

        if (!sessionId || typeof x !== 'number' || typeof y !== 'number') {
          return res.status(400).json({
            success: false,
            error: 'sessionId, x, and y are required',
          });
        }

        try {
          await deps.browserService.mouseUp(sessionId, x, y, button as 'left' | 'right' | 'middle');
          return res.json({ success: true });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser mouse up failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'Browser session not found or ended.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message,
          });
        }
      },
    },
    {
      path: '/browser/mouse-wheel',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { deltaX = 0, deltaY = 0 } = req.body;

        if (!sessionId) {
          return res.status(400).json({
            success: false,
            error: 'sessionId is required',
          });
        }

        if (deltaX === 0 && deltaY === 0) {
          return res.status(200).json({ success: true });
        }

        try {
          await deps.browserService.mouseWheel(sessionId, deltaX, deltaY);
          return res.json({ success: true });
        } catch (error) {
          console.error('❌ [LiveStreamInteraction] Browser mouse wheel failed:', error);
          const message = extractErrorMessage(error);
          if (isSessionMissingMessage(message)) {
            return res.status(410).json({
              success: false,
              error: 'Browser session not found or ended.',
            });
          }
          return res.status(500).json({
            success: false,
            error: message,
          });
        }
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

          // Also try DesktopCapturerService (manages tool-based captures)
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
  ]);

  return baseRouter.getRouter();
}
