import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { DesktopService } from '../../desktop/desktop-service';

/**
 * SetWindowBoundsTool - moves and/or resizes a window
 */
export class SetWindowBoundsTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_app_set_bounds';
  }

  get name(): string {
    return '1p_app_set_bounds';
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
    return 'app';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        bundleId: {
          type: 'string',
          description: 'Bundle ID of the target application (e.g., "org.freecad.FreeCAD").',
        },
        windowId: {
          type: 'number',
          description: 'Window ID to move/resize. Get IDs from `1p_app_view`.',
        },
        x: {
          type: 'number',
          description:
            'New X position of the window top-left corner in screen coordinates. Omit to keep current X position.',
        },
        y: {
          type: 'number',
          description:
            'New Y position of the window top-left corner in screen coordinates. Omit to keep current Y position.',
        },
        width: {
          type: 'number',
          description: 'New window width in pixels. Omit to keep current width.',
          minimum: 100,
        },
        height: {
          type: 'number',
          description: 'New window height in pixels. Omit to keep current height.',
          minimum: 100,
        },
        ensureVisible: {
          type: 'boolean',
          description:
            'If true, automatically adjusts position to ensure the window is fully visible on screen (default: true).',
          default: true,
        },
      },
      required: ['bundleId', 'windowId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }

    const windowId = this.normalizeWindowId(args.windowId);
    if (windowId === undefined) {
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
      this.checkMacOS();
      this.validateArgs(args);

      if (!context?.agentId || !context?.sessionId) {
        return this.formatErrorResult(ERROR_MESSAGES.SESSION_CONTEXT_REQUIRED, {
          bundleId: args.bundleId,
        });
      }

      const bundleId: string = args.bundleId;
      const windowId = this.normalizeWindowId(args.windowId)!;
      const appName = await this.getAppNameFromBundleId(bundleId);
      const ensureVisible = args.ensureVisible !== false;

      // Get current window to merge with provided values
      const currentWindow = await this.desktopService.getWindowById(windowId, bundleId);
      if (!currentWindow) {
        return this.formatErrorResult(`Window ${windowId} not found for ${appName} (${bundleId})`, {
          bundleId,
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

      const success = await this.executeWithFocusPreservation(async () => {
        return await this.desktopService.setWindowBounds(
          windowId,
          bundleId,
          newBounds,
          ensureVisible
        );
      });

      if (!success) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_BOUNDS_FAILED, {
          bundleId,
          windowId,
          bounds: newBounds,
          ensureVisible,
        });
      }

      // Capture screenshot after bounds change
      let screenshot = null;
      try {
        const updatedWindow = await this.desktopService.getWindowById(windowId, bundleId);
        if (updatedWindow) {
          screenshot = await this.captureWindowScreenshot(updatedWindow, context, {
            appName,
            bundleId,
            recordLatest: true,
          });
        }
      } catch (error: any) {
        console.warn('⚠️ [SetWindowBounds] Failed to capture screenshot after resize:', error);
      }

      const changedProps = [];
      if (args.x !== undefined) changedProps.push(`x: ${newBounds.x}`);
      if (args.y !== undefined) changedProps.push(`y: ${newBounds.y}`);
      if (args.width !== undefined) changedProps.push(`width: ${newBounds.width}`);
      if (args.height !== undefined) changedProps.push(`height: ${newBounds.height}`);

      const successSummary =
        `Window bounds updated for ${appName}` +
        `\n\n**Window ID:** ${windowId}` +
        `\n**Bundle ID:** ${bundleId}` +
        `\n**Changes:** ${changedProps.join(', ')}` +
        `\n**New Bounds:** x:${newBounds.x}, y:${newBounds.y}, ${newBounds.width}×${newBounds.height}` +
        (ensureVisible ? '\n**Ensure Visible:** true' : '') +
        (screenshot?.sessionAssetUri
          ? `\n\n📸 Screenshot saved at \`${screenshot.sessionAssetUri}\``
          : '');

      return this.formatSuccessResult(
        successSummary,
        {
          bundleId,
          windowId,
          appName,
          previousBounds: currentWindow.bounds,
          newBounds,
          ensureVisible,
          desktopAppleBundleId: bundleId,
          latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
        },
        {
          bundleId,
          appName,
          windowId,
          bounds: newBounds,
          action: 'set-window-bounds',
        }
      );
    } catch (error: any) {
      console.error('❌ [SetWindowBounds] Error setting window bounds:', error);
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.WINDOW_BOUNDS_FAILED, {
        bundleId: args?.bundleId,
        windowId: args?.windowId,
      });
    }
  }
}
