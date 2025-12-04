import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { DisplayInfo } from '../../desktop/types';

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
    return 'Scroll within the specified application window (no focus change required). Set bundleId to "desktop" to perform raw desktop scrolling using screen coordinates.';
  }

  get shortDescription(): string {
    return 'Scroll application window';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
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
            'Bundle ID of the target application (e.g., "com.apple.Safari"). Use "desktop" to scroll directly on the macOS desktop or modal dialogs.',
        },
        windowId: {
          type: 'number',
          description:
            'Window ID to target for scrolling. Required unless bundleId is "desktop".',
        },
      },
      required: ['direction', 'bundleId'],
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

    const normalizedBundleId = args.bundleId.trim().toLowerCase();
    const isDesktopTarget = normalizedBundleId === 'desktop';
    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (!isDesktopTarget) {
      if (normalizedWindowId === undefined) {
        throw new Error('windowId is required and must be a valid window identifier');
      }
    } else if (args.windowId !== undefined && normalizedWindowId === undefined) {
      throw new Error('windowId must be a valid window identifier when provided');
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
      const normalizedBundleId = bundleId.toLowerCase();
      const isDesktopTarget = normalizedBundleId === 'desktop';

      if (isDesktopTarget) {
        return this.executeDesktopSurfaceScroll({
          direction,
          amount,
          x,
          y,
          initiatedBy: args?.initiatedBy,
          context,
        });
      }

      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      if (normalizedWindowId === undefined) {
        throw new Error('windowId is required and must be a valid window identifier');
      }
      const targetWindow = await this.desktopService.getWindowById(normalizedWindowId, bundleId);
      const windowId = normalizedWindowId;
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

  private async executeDesktopSurfaceScroll(params: {
    direction: 'up' | 'down' | 'left' | 'right';
    amount: number;
    x?: number;
    y?: number;
    initiatedBy?: string;
    context?: ToolExecutionContext;
  }): Promise<CallToolResult> {
    const { direction, amount, x, y, initiatedBy, context } = params;
    const hasCoordinates = typeof x === 'number' && typeof y === 'number';

    const resolvedDisplayId = await this.resolveDisplayIdForPoint(x, y);

    if (hasCoordinates) {
      const validation = await this.desktopService.validateCoordinates(x!, y!);
      if (!validation.valid) {
        return this.formatErrorResult(
          `Invalid coordinates: ${validation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
          { direction, amount, x, y, validation }
        );
      }

      await this.desktopService.moveCursor(x!, y!);
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    await this.desktopService.scroll(amount, direction);
    const method = this.desktopService.getAutomationMethod();
    const locationSummary = hasCoordinates
      ? `at (${Math.round(x!)}, ${Math.round(y!)})`
      : 'at cursor';

    if (context?.agentId && context?.sessionId) {
      try {
        const streamId = deriveDesktopStreamId(context.sessionId, { displayId: resolvedDisplayId });
        await this.desktopService.captureDesktopFrame({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          displayId: resolvedDisplayId,
        });
      } catch (error) {
        console.warn('⚠️  [DesktopScroll] Failed to capture desktop frame:', error);
      }
    }

    const source = initiatedBy === 'user' ? 'user' : 'automation';
    const toolReason = `Scroll ${direction} ${amount}px`;
    return this.formatSuccessResult(
      `Scrolled ${direction} by ${amount}px ${locationSummary}\n\n` +
        `**Direction:** ${direction}\n` +
        `**Amount:** ${amount}px\n` +
        `**Location:** ${locationSummary}\n` +
        `**Method:** ${method}`,
      {
        direction,
        amount,
        x,
        y,
        method,
        bundleId: 'desktop',
        desktopAppleBundleId: 'desktop',
        timestamp: new Date().toISOString(),
      },
      {
        action: 'scroll',
        direction,
        amount,
        source,
        toolReason,
        bundleId: 'desktop',
        desktopAppleBundleId: 'desktop',
        displayId: resolvedDisplayId,
        display: resolvedDisplayId,
      }
    );
  }

  private async resolveDisplayIdForPoint(x?: number, y?: number): Promise<string> {
    const displays: DisplayInfo[] = await this.desktopService.getDisplays();
    if (!displays || displays.length === 0) {
      return '1';
    }

    if (typeof x === 'number' && typeof y === 'number') {
      const match = displays.find(display => {
        const bounds = display.bounds;
        return (
          x >= bounds.x &&
          x < bounds.x + bounds.width &&
          y >= bounds.y &&
          y < bounds.y + bounds.height
        );
      });
      if (match) {
        return match.id;
      }
    }

    const primary = displays.find(display => display.primary) ?? displays[0];
    return primary?.id ?? '1';
  }
}
