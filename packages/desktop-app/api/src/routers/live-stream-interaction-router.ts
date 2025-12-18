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

const isDesktopMissingMessage = (message: string): boolean => {
  const normalized = message.toLowerCase();
  return (
    normalized.includes('application not found') ||
    normalized.includes('terminated') ||
    normalized.includes('not running')
  );
};

const resolveNumericIdentifier = (
  input: unknown,
  options?: { prefix?: string }
): number | null => {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? input : null;
  }

  if (typeof input !== 'string') {
    return null;
  }

  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (options?.prefix) {
    const match = trimmed.match(new RegExp(`${options.prefix}:(\\d+)(?::|$)`, 'i'));
    if (match?.[1]) {
      const parsed = Number(match[1]);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }

  const windowMatch = trimmed.match(/window:(\d+)(?::|$)/i);
  if (windowMatch?.[1]) {
    const parsed = Number(windowMatch[1]);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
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
  appId: string;
  x: number;
  y: number;
  clickType?: 'left' | 'right' | 'double' | 'touchpad_expand';
  windowId?: string | number;
  coordinateSystem?: 'window' | 'screen';
  initiatedBy?: 'user' | 'automation';
  streamId?: string | null;
}

interface DesktopTypeRequest extends DesktopInteractionContext {
  appId: string;
  text: string;
  delay?: number;
  windowId?: string | number;
  reason?: string;
  initiatedBy?: 'user' | 'automation';
  streamId?: string | null;
}

interface DesktopScrollRequest extends DesktopInteractionContext {
  appId: string;
  streamId?: string | null;
  direction: 'up' | 'down' | 'left' | 'right';
  amount?: number;
  x?: number;
  y?: number;
  windowId?: string | number;
  initiatedBy?: 'user' | 'automation';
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
  const desktopClickTool = new DesktopClickTool(desktopService);
  const desktopTypeTool = new DesktopTypeTool(desktopService);
  const desktopScrollTool = new DesktopScrollTool(desktopService);

  // Helper to get sessionId from route params (when mounted as sub-router) or body (standalone)
  const getSessionId = (req: Request): string | undefined => {
    return req.params.sessionId || (req.body as { sessionId?: string })?.sessionId;
  };

  const resolveBrowserStreamId = (_sessionId: string, windowId: string): string => windowId;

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
          if (sessionInfo?.agentId && sessionInfo?.windowId) {
            const streamId = resolveBrowserStreamId(sessionId, sessionInfo.windowId);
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
          appId,
          x,
          y,
          clickType = 'left',
          windowId,
          coordinateSystem,
          sessionId,
          agentId,
          initiatedBy,
        } = req.body as DesktopClickRequest;

        if (!appId || typeof appId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'appId is required',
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

        const normalizedCoordinateSystem =
          coordinateSystem === 'screen' || coordinateSystem === 'window'
            ? coordinateSystem
            : undefined;
        const normalizedInitiatedBy = initiatedBy === 'automation' ? 'automation' : 'user';

        try {
          const result = await desktopClickTool.execute(
            {
              appId,
              x,
              y,
              clickType,
              windowId,
              coordinateSystem: normalizedCoordinateSystem,
              initiatedBy: normalizedInitiatedBy,
            },
            {
              id: `interact:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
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
        const {
          appId,
          text,
          delay,
          sessionId,
          agentId,
          windowId,
          reason,
          initiatedBy,
        } = req.body as DesktopTypeRequest;

        if (!appId || typeof appId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'appId is required',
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

        const normalizedInitiatedBy = initiatedBy === 'automation' ? 'automation' : 'user';

        try {
          const result = await desktopTypeTool.execute(
            {
              appId,
              text,
              delay,
              windowId,
              reason,
              initiatedBy: normalizedInitiatedBy,
            },
            {
              id: `interact:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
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
        const {
          appId,
          direction,
          amount,
          x,
          y,
          sessionId,
          agentId,
          windowId,
          initiatedBy,
        } = req.body as DesktopScrollRequest;

        if (!appId || typeof appId !== 'string') {
          return res.status(400).json({
            success: false,
            error: 'appId is required',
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

        const normalizedInitiatedBy = initiatedBy === 'automation' ? 'automation' : 'user';

        try {
          const result = await desktopScrollTool.execute(
            {
              appId,
              direction,
              amount: normalizedAmount,
              x,
              y,
              windowId,
              initiatedBy: normalizedInitiatedBy,
            },
            {
              id: `interact:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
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
      path: '/app/start-interactive-capture',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { appId, windowId, agentId, intervalMs } = req.body as {
          appId: string;
          windowId: number | string;
          agentId: string;
          intervalMs?: number;
        };

        if (!appId || typeof appId !== 'string') {
          return res.status(400).json({ success: false, error: 'appId is required' });
        }
        const numericWindowId = resolveNumericIdentifier(windowId, { prefix: 'window' });
        if (numericWindowId == null) {
          return res.status(400).json({
            success: false,
            error: 'windowId is required',
            message: 'windowId must be a number or a "window:<id>" identifier',
          });
        }
        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'sessionId is required' });
        }
        if (!agentId || typeof agentId !== 'string') {
          return res.status(400).json({ success: false, error: 'agentId is required' });
        }

        const streamId = `app-${appId}-${numericWindowId}`;

        try {
          const result = await desktopService.startInteractiveCapture({
            agentId,
            sessionId,
            streamId,
            streamType: 'app',
            captureTarget: { type: 'app', appId, windowId: numericWindowId },
            intervalMs,
          });

          if (!result.success) {
            return res.status(500).json({ success: false, error: result.message });
          }

          return res.json({ success: true, streamId });
        } catch (error) {
          console.error(
            '❌ [LiveStreamInteraction] Failed to start interactive app capture:',
            error
          );
          return res.status(500).json({
            success: false,
            error: extractErrorMessage(error) || 'Failed to start interactive capture',
          });
        }
      },
    },
    {
      path: '/desktop/start-interactive-capture',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const sessionId = getSessionId(req);
        const { displayId, agentId, intervalMs } = req.body as {
          displayId: number | string;
          agentId: string;
          intervalMs?: number;
        };

        if (!displayId) {
          return res.status(400).json({ success: false, error: 'displayId is required' });
        }
        if (!sessionId) {
          return res.status(400).json({ success: false, error: 'sessionId is required' });
        }
        if (!agentId || typeof agentId !== 'string') {
          return res.status(400).json({ success: false, error: 'agentId is required' });
        }

        const streamId = `desktop-${displayId}`;

        try {
          const result = await desktopService.startInteractiveCapture({
            agentId,
            sessionId,
            streamId,
            streamType: 'desktop',
            captureTarget: { type: 'display', displayId: String(displayId) },
            intervalMs,
          });

          if (!result.success) {
            return res.status(500).json({ success: false, error: result.message });
          }

          return res.json({ success: true, streamId });
        } catch (error) {
          console.error(
            '❌ [LiveStreamInteraction] Failed to start interactive desktop capture:',
            error
          );
          return res.status(500).json({
            success: false,
            error: extractErrorMessage(error) || 'Failed to start interactive capture',
          });
        }
      },
    },
  ]);

  return baseRouter.getRouter();
}
