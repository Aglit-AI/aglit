import { CallToolResult } from '@aglit-ai/types';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';

/**
 * SetWindowBoundsTool - moves and/or resizes a window
 */
export class DesktopSetBoundsTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_set_bounds';
  }

  get name(): string {
    return 'p1_desktop_set_bounds';
  }

  get displayName(): string {
    return 'Set Window Bounds';
  }

  get description(): string {
    return 'Moves and/or resizes an application window. Use this to ensure windows are visible on-screen or to adjust their size. Coordinates are in screen space (top-left origin).';
  }

  get shortDescription(): string {
    return 'Move or resize a window';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string') {
      throw new Error('appId is required and must be a string');
    }

    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (normalizedWindowId === undefined) {
      throw new Error('windowId is required and must be a valid window identifier');
    }

    if (args.x !== undefined && (!Number.isFinite(args.x) || args.x < -10000 || args.x > 10000)) {
      throw new Error('x must be a finite number between -10000 and 10000');
    }

    if (args.y !== undefined && (!Number.isFinite(args.y) || args.y < -10000 || args.y > 10000)) {
      throw new Error('y must be a finite number between -10000 and 10000');
    }

    if (args.width !== undefined && (!Number.isFinite(args.width) || args.width < 100)) {
      throw new Error('width must be a finite number >= 100');
    }

    if (args.height !== undefined && (!Number.isFinite(args.height) || args.height < 100)) {
      throw new Error('height must be a finite number >= 100');
    }

    if (
      args.x === undefined &&
      args.y === undefined &&
      args.width === undefined &&
      args.height === undefined
    ) {
      throw new Error('At least one of x, y, width, or height must be provided');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkPlatformSupported();
      this.validateArgs(args);

      if (!context?.agentId || !context?.sessionId) {
        return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
          appId: args.appId,
        });
      }

      const appId: string = args.appId;
      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      if (normalizedWindowId === undefined) {
        throw new Error('windowId is required and must be a valid window identifier');
      }
      const currentWindow = await this.desktopService.getWindowById(normalizedWindowId, appId);
      const windowId = normalizedWindowId;
      const appName = await this.getAppNameFromBundleId(appId);
      const ensureVisible = args.ensureVisible !== false;

      if (!currentWindow) {
        return this.formatErrorResult(`Window ${windowId} not found for ${appName} (${appId})`, {
          appId,
          windowId,
          appName,
        });
      }

      // Merge provided values with current bounds
      const newBounds = {
        x: args.x !== undefined ? args.x : currentWindow.bounds.x,
        y: args.y !== undefined ? args.y : currentWindow.bounds.y,
        width: args.width !== undefined ? args.width : currentWindow.bounds.width,
        height: args.height !== undefined ? args.height : currentWindow.bounds.height,
      };

      console.log(
        `📐 [SetWindowBounds] ${appName} window ${windowId}: ` +
          `(${currentWindow.bounds.x}, ${currentWindow.bounds.y}, ${currentWindow.bounds.width}×${currentWindow.bounds.height}) → ` +
          `(${newBounds.x}, ${newBounds.y}, ${newBounds.width}×${newBounds.height})`
      );

      // Window bounds are a background-safe mutation. Do not run the focus preservation
      // wrapper here: restoring an unchanged frontmost app still activates it and can
      // interrupt unrelated input. The platform implementation must not activate the target.
      const success = await this.desktopService.setWindowBounds(
        windowId,
        appId,
        newBounds,
        ensureVisible,
        currentWindow
      );

      if (!success) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_BOUNDS_FAILED, {
          appId,
          windowId,
          bounds: newBounds,
          ensureVisible,
        });
      }

      const changedProps = [];
      if (args.x !== undefined) changedProps.push(`x: ${newBounds.x}`);
      if (args.y !== undefined) changedProps.push(`y: ${newBounds.y}`);
      if (args.width !== undefined) changedProps.push(`width: ${newBounds.width}`);
      if (args.height !== undefined) changedProps.push(`height: ${newBounds.height}`);

      const successSummary =
        `Window bounds updated for ${appName}` +
        `\n\n**Window ID:** ${windowId}` +
        `\n**Bundle ID:** ${appId}` +
        `\n**Changes:** ${changedProps.join(', ')}` +
        `\n**New Bounds:** x:${newBounds.x}, y:${newBounds.y}, ${newBounds.width}×${newBounds.height}` +
        (ensureVisible ? '\n**Ensure Visible:** true' : '');

      return this.formatSuccessResult(
        successSummary,
        {
          appId,
          windowId,
          appName,
          previousBounds: currentWindow.bounds,
          newBounds,
          ensureVisible,
          desktopAppleBundleId: appId,
        },
        {
          appId,
          appName,
          windowId,
          bounds: newBounds,
          action: 'set-window-bounds',
        }
      );
    } catch (error: any) {
      console.error('❌ [SetWindowBounds] Error setting window bounds:', error);
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.WINDOW_BOUNDS_FAILED, {
        appId: args?.appId,
        windowId: args?.windowId,
      });
    }
  }
}
