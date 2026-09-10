import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

const virtualCursorBySession = new Map<string, { x: number; y: number; updatedAt: string }>();

/**
 * Move Cursor tool - moves the mouse cursor to specific coordinates
 */
export class MoveCursorTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_move_cursor';
  }

  get name(): string {
    return 'p1_desktop_move_cursor';
  }

  get displayName(): string {
    return 'Move Cursor';
  }

  get description(): string {
    return 'Move a pointer to x,y without clicking. For an app/window target on macOS, movement is process-scoped and does not change the global cursor or foreground app. Use appId="desktop" only for an intentional global cursor move.';
  }

  get shortDescription(): string {
    return 'Move mouse cursor to coordinates';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (typeof args.x !== 'number' || typeof args.y !== 'number') {
      throw new Error('x and y must be numbers');
    }

    if (args.x < 0 || args.y < 0) {
      throw new Error('x and y must be non-negative');
    }

    if (args.virtual !== undefined && typeof args.virtual !== 'boolean') {
      throw new Error('virtual must be a boolean when provided');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check platform compatibility
      this.desktopService.checkPlatformSupported();

      // Validate arguments
      this.validateArgs(args);

      const x = args.x;
      const y = args.y;
      const virtual = args.virtual === true;
      const appId = typeof args.appId === 'string' ? args.appId.trim() : '';
      const isAppTarget = appId.length > 0 && appId.toLowerCase() !== 'desktop';
      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      let screenX = x;
      let screenY = y;
      let targetWindow: Awaited<ReturnType<DesktopService['getWindowById']>> | null = null;
      let targetPid: number | null = null;

      if (isAppTarget) {
        let windowId = normalizedWindowId;
        if (windowId === undefined) {
          const windows = await this.desktopService.getWindows(appId);
          const selected = windows.find(window => window.isFrontmost) ?? windows[0];
          windowId = selected?.id;
        }
        if (windowId === undefined) {
          throw new Error(`No window found for ${appId}`);
        }
        targetWindow = await this.desktopService.getWindowById(windowId, appId);
        if (!targetWindow?.bounds) {
          throw new Error(`Window ${windowId} was not found for ${appId}`);
        }
        const windowX = args.coordinateSystem === 'screen' ? x - targetWindow.bounds.x : x;
        const windowY = args.coordinateSystem === 'screen' ? y - targetWindow.bounds.y : y;
        if (
          windowX < 0 ||
          windowY < 0 ||
          windowX >= targetWindow.bounds.width ||
          windowY >= targetWindow.bounds.height
        ) {
          throw new Error('App-scoped cursor coordinates must fall within the target window');
        }
        screenX = targetWindow.bounds.x + windowX;
        screenY = targetWindow.bounds.y + windowY;
        targetPid =
          typeof targetWindow.ownerProcessId === 'number' && targetWindow.ownerProcessId > 0
            ? targetWindow.ownerProcessId
            : await this.desktopService.getPidByBundleId(appId);
      }

      // Validate coordinates are within screen bounds
      const validation = await this.desktopService.validateCoordinates(screenX, screenY);
      if (!validation.valid) {
        let errorMsg = validation.reason || ERROR_MESSAGES.INVALID_COORDINATES;
        if (validation.suggestedBounds) {
          const bounds = validation.suggestedBounds;
          errorMsg +=
            `\n\nValid coordinate range:\n` +
            `X: ${bounds.minX} to ${bounds.maxX}\n` +
            `Y: ${bounds.minY} to ${bounds.maxY}`;
        }
        return this.formatErrorResult(errorMsg, { x, y, validation });
      }

      if (virtual) {
        const updatedAt = new Date().toISOString();
        const sessionKey =
          context?.agentId && context?.sessionId
            ? `${context.agentId}:${context.sessionId}`
            : '__global__';
        virtualCursorBySession.set(sessionKey, { x, y, updatedAt });
        console.log(`🖱️  [MoveCursor] Updated virtual cursor to (${x}, ${y})`);

        return this.formatSuccessResult(
          `Virtual cursor moved to (${x}, ${y})\n\n` +
            `**Coordinates:** (${x}, ${y})\n` +
            `**Input Mode:** Virtual (real cursor unchanged)`,
          {
            x,
            y,
            virtual: true,
            inputMode: 'virtual',
            timestamp: updatedAt,
          },
          {
            action: 'move_cursor',
            appId: 'desktop',
            desktopAppleBundleId: 'desktop',
            desktopStreamMode: 'desktop',
            visualTarget: 'desktop',
            x,
            y,
            virtual: true,
            inputMode: 'virtual',
            timestamp: updatedAt,
          }
        );
      }

      console.log(`🖱️  [MoveCursor] Moving cursor to (${screenX}, ${screenY})`);

      let method = this.desktopService.getAutomationMethod();
      let inputMode: 'background' | 'direct' | 'global_event' = 'global_event';
      if (isAppTarget && process.platform === 'darwin') {
        if (!targetPid) {
          throw new Error(`Unable to resolve a process for ${appId}; refusing global cursor input`);
        }
        const result = await this.desktopService.moveCursorInProcess(targetPid, screenX, screenY);
        if (!result.success) {
          throw new Error(result.error || `Process-scoped cursor movement failed for ${appId}`);
        }
        method = 'background_process';
        inputMode = 'background';
      } else {
        await this.desktopService.moveCursor(screenX, screenY);
        method = this.desktopService.getAutomationMethod();
        inputMode = method === 'macos_input_helper' ? 'direct' : 'global_event';
      }

      console.log(`✅ [MoveCursor] Cursor moved using ${method}`);

      return this.formatSuccessResult(
        `Cursor moved to (${x}, ${y})\n\n` +
          `**Method:** ${method}\n` +
          `**Coordinates:** (${x}, ${y})\n` +
          `**Input Mode:** ${
            inputMode === 'background'
              ? 'Background (global cursor unchanged)'
              : inputMode === 'direct'
                ? 'Direct macOS helper (no explicit focus)'
                : 'Global event stream'
          }`,
        {
          x,
          y,
          method,
          inputMode,
          virtual: false,
          appId: appId || 'desktop',
          windowId: targetWindow?.id,
          screenCoordinates: { x: screenX, y: screenY },
          timestamp: new Date().toISOString(),
        },
        {
          action: 'move_cursor',
          appId: appId || 'desktop',
          desktopAppleBundleId: appId || 'desktop',
          desktopStreamMode: isAppTarget ? 'app' : 'desktop',
          visualTarget: isAppTarget ? 'app' : 'desktop',
          windowId: targetWindow?.id,
          x,
          y,
          virtual: false,
          inputMode,
        }
      );
    } catch (error: any) {
      console.error(`❌ [MoveCursor] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to move cursor', {
        x: args.x,
        y: args.y,
      });
    }
  }
}
