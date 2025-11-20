import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * Scroll tool - performs scroll operations in the active window or at specific coordinates
 */
export class AppScrollTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_app_scroll';
  }

  get name(): string {
    return '1p_app_scroll';
  }

  get description(): string {
    return 'Scroll in the currently focused application window or at specific coordinates. Useful for navigating long lists, documents, or web pages. Supports vertical and horizontal scrolling.';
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
    return true;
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
      },
      required: ['direction'],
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

    if (args.bundleId !== undefined && typeof args.bundleId !== 'string') {
      throw new Error('bundleId must be a string when provided');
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
      const providedBundleId =
        typeof args.bundleId === 'string' && args.bundleId.trim().length > 0
          ? args.bundleId.trim()
          : undefined;
      const bundleId = providedBundleId ?? (await this.getFrontmostBundleId());

      // Focus the application if bundleId was explicitly provided
      if (providedBundleId) {
        try {
          const appName = await this.getAppNameFromBundleId(providedBundleId);
          await this.desktopService.openApplicationWithAutomation({
            bundleId: providedBundleId,
            activate: true,
            waitForLaunch: false,
            timeoutMs: 1000,
          });
          console.log(`✅ [AppScroll] Focused ${appName} (${providedBundleId})`);
          // Small delay to ensure app is focused
          await new Promise(resolve => setTimeout(resolve, 300));
        } catch (error) {
          console.warn(`⚠️  [AppScroll] Failed to focus app ${providedBundleId}:`, error);
          // Continue anyway - scroll might still work
        }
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
        x !== undefined && y !== undefined ? `at (${x}, ${y})` : 'at current cursor position';
      console.log(`🖱️  [AppScroll] Scrolling ${direction} by ${amount}px ${locationStr}`);

      // Move cursor to position if coordinates provided
      if (x !== undefined && y !== undefined) {
        await this.desktopService.moveCursor(x, y);
        // Small delay to ensure cursor is at position
        await new Promise(resolve => setTimeout(resolve, 50));
      }

      // Delegate to platform-specific automation implementation
      await this.desktopService.scroll(amount, direction);

      const method = this.desktopService.getAutomationMethod();
      console.log(`✅ [AppScroll] Scroll performed using ${method}`);

      // Capture app frame after scroll if we have context and bundleId
      if (context?.agentId && context?.sessionId && bundleId) {
        try {
          // Get the frontmost window for this app
          const windows = await this.desktopService.getWindows(bundleId);
          const frontmostWindow = windows.find(w => w.isFrontmost) || windows[0];

          if (frontmostWindow) {
            const { deriveDesktopStreamId } = await import(
              '../../../../provider/utils/tool-event-service'
            );
            const streamId = deriveDesktopStreamId(context.sessionId, {
              bundleId,
              windowId: frontmostWindow.id,
            });
            await this.desktopService.captureAppFrame({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId,
              bundleId,
              windowId: frontmostWindow.id,
            });
          }
        } catch (error) {
          console.warn('⚠️  [AppScroll] Failed to capture frame:', error);
        }
      }

      const source = args?.initiatedBy === 'user' ? 'user' : 'automation';

      return this.formatSuccessResult(
        `Scrolled ${direction} by ${amount}px\n\n` +
          `**Direction:** ${direction}\n` +
          `**Amount:** ${amount}px\n` +
          `**Location:** ${locationStr}\n` +
          `**Method:** ${method}`,
        {
          direction,
          amount,
          x,
          y,
          method,
          timestamp: new Date().toISOString(),
        },
        {
          action: 'scroll',
          source,
          ...(bundleId ? { bundleId } : {}),
        }
      );
    } catch (error: any) {
      console.error(`❌ [AppScroll] Error:`, error);
      return this.formatErrorResult(error.message || 'Scroll operation failed', {
        direction: args.direction,
        amount: args.amount,
        x: args.x,
        y: args.y,
      });
    }
  }
}
