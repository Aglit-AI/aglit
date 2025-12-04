import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Scroll tool - performs scroll operations in the target window without stealing focus
 */
export class DesktopScrollTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_scroll';
  }

  get name(): string {
    return 'p1_desktop_scroll';
  }

  get displayName(): string {
    return 'Scroll in Application';
  }

  get description(): string {
    return 'Scroll within the specified application window (no focus change required). Supports precise vertical and horizontal scrolling with optional coordinates.';
  }

  get shortDescription(): string {
    return 'Scroll application window';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'app';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          description: 'Direction to scroll',
        },
        amount: {
          type: 'number',
          description: 'Amount to scroll in pixels (default: 100, range: 1-1000)',
          default: 100,
          minimum: 1,
          maximum: 1000,
        },
        x: {
          type: 'number',
          description:
            'Optional X coordinate where to perform scroll (defaults to current mouse position)',
        },
        y: {
          type: 'number',
          description:
            'Optional Y coordinate where to perform scroll (defaults to current mouse position)',
        },
        bundleId: {
          type: 'string',
          description:
            'Optional bundle identifier of the target application. If omitted, the current frontmost application is inferred for metadata.',
        },
        windowId: {
          type: 'number',
          description: 'Window ID to target for scrolling (required).',
        },
      },
      required: ['direction', 'bundleId', 'windowId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.direction || !['up', 'down', 'left', 'right'].includes(args.direction)) {
      throw new Error('direction must be one of: up, down, left, right');
    }

    if (args.amount !== undefined) {
      if (typeof args.amount !== 'number' || args.amount < 1 || args.amount > 1000) {
        throw new Error('amount must be a number between 1 and 1000 pixels');
      }
    }

    if (args.x !== undefined && (typeof args.x !== 'number' || args.x < 0)) {
      throw new Error('x must be a non-negative number');
    }

    if (args.y !== undefined && (typeof args.y !== 'number' || args.y < 0)) {
      throw new Error('y must be a non-negative number');
    }

    if (!args.bundleId || typeof args.bundleId !== 'string' || args.bundleId.trim().length === 0) {
      throw new Error('bundleId is required and must be a string');
    }

    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (normalizedWindowId === undefined) {
      throw new Error('windowId is required and must be a valid window identifier');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      // Check platform compatibility
      this.desktopService.checkPlatformSupported();

      // Validate arguments
      this.validateArgs(args);

      const direction = args.direction as 'up' | 'down' | 'left' | 'right';
      const amount = args.amount || 100;
      const x = args.x;
      const y = args.y;
      const bundleId = args.bundleId.trim();
      const windowId = this.normalizeWindowId(args.windowId)!;

      const targetWindow = await this.desktopService.getWindowById(windowId, bundleId);
      if (!targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          bundleId,
          windowId,
        });
      }

      // Validate coordinates if provided
      if (x !== undefined && y !== undefined) {
        const validation = await this.desktopService.validateCoordinates(x, y);
        if (!validation.valid) {
          return this.formatErrorResult(
            `Invalid coordinates: ${validation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
            { x, y, validation }
          );
        }
      }

      const locationStr =
        x !== undefined && y !== undefined
          ? `at (${x}, ${y})`
          : targetWindow && targetWindow.bounds
            ? `within window ${windowId}`
            : 'at current cursor position';
      console.log(`🖱️  [DesktopScroll] Scrolling ${direction} by ${amount}px ${locationStr}`);

      const targetPid =
        typeof targetWindow.ownerProcessId === 'number' ? targetWindow.ownerProcessId : null;
      const canUseBackgroundScroll =
        process.platform === 'darwin' && targetPid !== null && targetPid > 0;
      let method: string | undefined;
      let inputMode: 'background' | 'global_event' = 'global_event';

      if (canUseBackgroundScroll) {
        const result = await this.desktopService.scrollInProcess(targetPid!, amount, direction);
        if (result.success) {
          method = 'background_process';
          inputMode = 'background';
          console.log('✅ [DesktopScroll] Background scroll performed via CGEventPostToPid');
        } else {
          console.warn(
            `⚠️  [DesktopScroll] Background scroll failed (${result.error || 'unknown error'}). Fallback to global event.`
          );
        }
      }

      if (!method) {
        // Move cursor to position if coordinates provided
        if (x !== undefined && y !== undefined) {
          await this.desktopService.moveCursor(x, y);
          // Small delay to ensure cursor is at position
          await new Promise(resolve => setTimeout(resolve, 50));
        }

        // Delegate to platform-specific automation implementation
        await this.desktopService.scroll(amount, direction);

        method = this.desktopService.getAutomationMethod();
        console.log(`✅ [DesktopScroll] Scroll performed using ${method}`);
      }

      if (!method) {
        throw new Error('Scroll execution did not resolve an automation method');
      }

      // Capture app frame after scroll
      const appName = await this.getAppNameFromBundleId(bundleId);
      await this.captureAppFrameAfterAction(context, {
        bundleId,
        windowId,
        appName,
        windowName: targetWindow?.title,
      });

      const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

      return this.formatSuccessResult(
        `Scrolled ${direction} by ${amount}px\n\n` +
          `**Direction:** ${direction}\n` +
          `**Amount:** ${amount}px\n` +
          `**Location:** ${locationStr}\n` +
          `**Method:** ${method}\n` +
          `**Input Mode:** ${inputMode === 'background' ? 'Background (no focus change)' : 'Global event stream'}`,
        {
          direction,
          amount,
          x,
          y,
          method,
          inputMode,
          timestamp: new Date().toISOString(),
        },
        {
          action: 'scroll',
          source,
          bundleId,
          windowId,
          inputMode,
        }
      );
    } catch (error: any) {
      console.error(`❌ [DesktopScroll] Error:`, error);
      return this.formatErrorResult(error.message || 'Scroll operation failed', {
        direction: args.direction,
        amount: args.amount,
        x: args.x,
        y: args.y,
      });
    }
  }
}
