import { inject, singleton, delay } from 'tsyringe';
import { CallToolResult } from '@aglit-ai/types';
import { DesktopService } from './desktop-service';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { deriveDesktopStreamId } from '../provider/utils/tool-event-service';
import {
  ClickActionType,
  DisplayInfo,
  RunningApplicationInfo,
} from '../tool/first-party-providers/desktop/types';
import { ToolExecutionContext } from '../tool/tool-provider-types';

/**
 * AppService - Thin wrapper around DesktopService for app-specific operations
 * Handles app stream lifecycle and provides simplified API for app tools
 */
@singleton()
export class AppService {
  constructor(
    @inject(delay(() => DesktopService)) private desktopService: DesktopService,
    @inject(delay(() => LiveStreamControllerService))
    private liveStreamController: LiveStreamControllerService
  ) {}

  /**
   * Ensure an app stream is started for a specific window
   */
  async ensureAppStreamStarted(params: {
    agentId: string;
    sessionId: string;
    bundleId: string;
    windowId: number;
    appName?: string;
  }): Promise<string> {
    const streamId = deriveDesktopStreamId(params.sessionId, {
      bundleId: params.bundleId,
      windowId: params.windowId,
    });

    await this.desktopService.ensureDesktopStreamStarted({
      agentId: params.agentId,
      sessionId: params.sessionId,
      streamId,
      label: params.appName || params.bundleId,
      streamType: 'app',
      captureTarget: {
        type: 'app',
        bundleId: params.bundleId,
        windowId: params.windowId,
        appName: params.appName,
      },
    });

    return streamId;
  }

  /**
   * Click in an app window with automatic stream handling
   */
  async clickInApp(params: {
    bundleId: string;
    windowId?: number;
    x: number;
    y: number;
    clickType?: ClickActionType;
    coordinateSystem?: 'screen' | 'window';
    agentId: string;
    sessionId: string;
    appName?: string;
    metadata?: Record<string, unknown>;
  }): Promise<{
    streamId: string;
    screenCoordinates: { x: number; y: number };
    windowCoordinates?: { x: number; y: number };
    windowBounds?: { x: number; y: number; width: number; height: number };
  }> {
    // Get window if windowId provided
    let targetWindow =
      params.windowId !== undefined
        ? await this.desktopService.getWindowById(params.windowId, params.bundleId)
        : null;

    // If no windowId, get frontmost window for this app
    let finalWindowId = params.windowId;
    if (finalWindowId === undefined) {
      const windows = await this.desktopService.getWindows(params.bundleId);
      const frontmost = windows.find(w => w.isFrontmost);
      if (frontmost) {
        finalWindowId = frontmost.id;
        targetWindow = frontmost;
      } else if (windows.length > 0) {
        // Fallback to first window if no frontmost found
        targetWindow = windows[0];
        finalWindowId = windows[0].id;
      }
    }

    if (finalWindowId === undefined) {
      throw new Error(`No window available for app ${params.bundleId}`);
    }

    // Calculate screen and window coordinates
    let screenX = params.x;
    let screenY = params.y;
    let windowCoordinates: { x: number; y: number } | undefined;
    let windowBounds = targetWindow?.bounds ?? null;

    if (targetWindow && params.coordinateSystem === 'window') {
      // Convert window-relative to screen coordinates
      windowBounds = targetWindow.bounds;
      screenX = windowBounds.x + params.x;
      screenY = windowBounds.y + params.y;
      windowCoordinates = { x: params.x, y: params.y };
    } else if (targetWindow && windowBounds) {
      // Calculate window-relative coordinates from screen coordinates
      const relativeX = screenX - windowBounds.x;
      const relativeY = screenY - windowBounds.y;
      if (
        relativeX >= 0 &&
        relativeY >= 0 &&
        relativeX < windowBounds.width &&
        relativeY < windowBounds.height
      ) {
        windowCoordinates = { x: relativeX, y: relativeY };
      }
    }

    // Ensure app stream is started
    const streamId = await this.ensureAppStreamStarted({
      agentId: params.agentId,
      sessionId: params.sessionId,
      bundleId: params.bundleId,
      windowId: finalWindowId,
      appName: params.appName,
    });

    // Perform the click via DesktopService
    const clickType = params.clickType || 'left';
    await this.desktopService.click(screenX, screenY, clickType);

    return {
      streamId,
      screenCoordinates: { x: screenX, y: screenY },
      windowCoordinates,
      windowBounds: windowBounds || undefined,
    };
  }

  /**
   * Annotate an app stream with a tool action
   */
  async annotateAppStream(params: {
    agentId: string;
    sessionId: string;
    streamId: string;
    toolResult: CallToolResult;
  }): Promise<void> {
    await this.liveStreamController.annotateStreamAction({
      agentId: params.agentId,
      sessionId: params.sessionId,
      streamId: params.streamId,
      streamType: 'app',
      toolResult: params.toolResult,
    });
  }

  /**
   * Ensure a desktop stream is started for a specific display
   */
  async ensureDesktopStreamStarted(params: {
    agentId: string;
    sessionId: string;
    displayId: number;
    displayName?: string;
  }): Promise<string> {
    const streamId = deriveDesktopStreamId(params.sessionId, {
      displayId: params.displayId,
    });

    await this.desktopService.ensureDesktopStreamStarted({
      agentId: params.agentId,
      sessionId: params.sessionId,
      streamId,
      label: params.displayName || `Display ${params.displayId}`,
      streamType: 'desktop',
      captureTarget: {
        type: 'display',
        displayId: params.displayId,
      },
    });

    return streamId;
  }

  /**
   * Annotate a desktop stream with a tool action
   */
  async annotateDesktopStream(params: {
    agentId: string;
    sessionId: string;
    streamId: string;
    toolResult: CallToolResult;
  }): Promise<void> {
    await this.liveStreamController.annotateStreamAction({
      agentId: params.agentId,
      sessionId: params.sessionId,
      streamId: params.streamId,
      streamType: 'desktop',
      toolResult: params.toolResult,
    });
  }

  /**
   * Get the frontmost window for an app
   */
  async getFrontmostWindow(bundleId: string): Promise<{
    id: number;
    title: string;
    bounds: { x: number; y: number; width: number; height: number };
  } | null> {
    const windows = await this.desktopService.getWindows(bundleId);
    return windows.find(w => w.isFrontmost) || windows[0] || null;
  }

  /**
   * Get app name from bundle ID
   */
  async getAppName(bundleId: string): Promise<string | null> {
    try {
      const apps = await this.desktopService.listRunningApplications();
      if (!apps) return null;
      const app = apps.find((a: RunningApplicationInfo) => a.bundleId === bundleId);
      return app?.name || null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Find which display contains a screen coordinate
   */
  async findDisplayForCoordinate(x: number, y: number): Promise<DisplayInfo | null> {
    const displays = await this.desktopService.getDisplays();

    for (const display of displays) {
      const bounds = display.bounds;
      if (
        x >= bounds.x &&
        x < bounds.x + bounds.width &&
        y >= bounds.y &&
        y < bounds.y + bounds.height
      ) {
        return display;
      }
    }

    return displays.find(d => d.primary) || displays[0] || null;
  }
}
