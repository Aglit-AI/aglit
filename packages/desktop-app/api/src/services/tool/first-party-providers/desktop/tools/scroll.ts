import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { DisplayInfo } from '../../desktop/types';
import {
  isBackgroundInputAllowed,
  shouldAvoidForegroundFallback,
} from '../utils/background-input-whitelist';
import { dispatchDirectMacScroll } from '../utils/direct-macos-input';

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
    return 'Scroll within the specified application window. Background scrolling is only used for whitelisted apps; otherwise the target app will be focused. Set appId to "desktop" to perform raw desktop scrolling using screen coordinates.';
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

    if (!args.appId || typeof args.appId !== 'string' || args.appId.trim().length === 0) {
      throw new Error('appId is required and must be a string');
    }

    const normalizedBundleId = args.appId.trim().toLowerCase();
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
      const appId = args.appId.trim();
      const normalizedBundleId = appId.toLowerCase();
      const isDesktopTarget = normalizedBundleId === 'desktop';
      const initiatedByUser =
        args?.initiatedBy === 'user' || args?.source === 'user' || args?.__userInitiated === true;

      if (isDesktopTarget) {
        return this.executeDesktopSurfaceScroll({
          direction,
          amount,
          x,
          y,
          displayId: args?.display ?? args?.displayId ?? args?.screenId,
          initiatedBy: initiatedByUser ? 'user' : args?.initiatedBy,
          context,
        });
      }

      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      if (normalizedWindowId === undefined) {
        throw new Error('windowId is required and must be a valid window identifier');
      }
      const targetWindow = await this.desktopService.getWindowById(normalizedWindowId, appId);
      const windowId = normalizedWindowId;
      if (!targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          appId,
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

      const appName = await this.getAppNameFromBundleId(appId);
      const targetPid =
        typeof targetWindow.ownerProcessId === 'number' ? targetWindow.ownerProcessId : null;
      const canUseBackgroundScroll =
        targetPid !== null &&
        targetPid > 0 &&
        isBackgroundInputAllowed({ appId, appName, action: 'scroll' });
      const avoidForegroundFallback =
        !initiatedByUser && shouldAvoidForegroundFallback({ appId, appName, action: 'scroll' });
      let method: string | undefined;
      let inputMode: 'background' | 'global_event' | 'direct' = 'global_event';

      try {
        const dispatched = await dispatchDirectMacScroll({
          amount,
          direction,
          x,
          y,
          pid: targetPid,
        });
        if (dispatched) {
          method = 'direct_macos_helper';
          inputMode = 'direct';
          console.log('✅ [DesktopScroll] Scroll performed through direct macOS helper');
        }
      } catch (directError) {
        console.warn(
          '⚠️  [DesktopScroll] Direct macOS scroll failed; falling back to standard automation:',
          directError instanceof Error ? directError.message : directError
        );
      }

      if (!method && canUseBackgroundScroll) {
        const result = await this.desktopService.scrollInProcess(targetPid!, amount, direction);
        if (result.success) {
          method = 'background_process';
          inputMode = 'background';
          console.log('✅ [DesktopScroll] Background scroll performed via CGEventPost');
        } else {
          console.warn(
            `⚠️  [DesktopScroll] Background scroll failed (${result.error || 'unknown error'}). Fallback to global event.`
          );
          if (avoidForegroundFallback) {
            throw new Error(
              `Background scroll failed for ${appName} (${result.error || 'unknown error'}). Foreground fallback is disabled for this app to preserve focus.`
            );
          }
        }
      }

      if (!method) {
        if (avoidForegroundFallback) {
          throw new Error(
            `Background scroll is required for ${appName}, but the current scroll request cannot be delivered without foreground focus.`
          );
        }
        const foregroundScroll = async () => {
          if (!initiatedByUser) {
            try {
              await this.desktopService.focusWindow(
                appId,
                windowId,
                targetWindow?.ownerName || appName
              );
            } catch (focusError) {
              console.warn(
                `⚠️  [DesktopScroll] Focus attempt failed for ${appName}:`,
                focusError instanceof Error ? focusError.message : focusError
              );
            }
          }

          // Move cursor to position if coordinates provided
          if (x !== undefined && y !== undefined) {
            await this.desktopService.moveCursor(x, y);
            // Small delay to ensure cursor is at position
            await new Promise(resolve => setTimeout(resolve, 50));
          }

          // Delegate to platform-specific automation implementation
          await this.desktopService.scroll(amount, direction);

          method = this.desktopService.getAutomationMethod();
          inputMode = 'global_event';
          console.log(`✅ [DesktopScroll] Scroll performed using ${method}`);
        };

        if (isDesktopTarget) {
          await foregroundScroll();
        } else if (initiatedByUser) {
          await foregroundScroll();
        } else {
          await this.executeWithFocusPreservation(foregroundScroll);
        }
      }

      if (!method) {
        throw new Error('Scroll execution did not resolve an automation method');
      }

      // Capture app frame after scroll
      const postActionCapture = this.captureAppFrameAfterAction(context, {
        appId,
        windowId,
        appName,
        windowName: targetWindow?.title,
      });
      if (initiatedByUser) {
        void postActionCapture;
      } else {
        await postActionCapture;
      }

      const source = initiatedByUser ? 'user' : 'automation';

      return this.formatSuccessResult(
        `Scrolled ${direction} by ${amount}px\n\n` +
          `**Direction:** ${direction}\n` +
          `**Amount:** ${amount}px\n` +
          `**Location:** ${locationStr}\n` +
          `**Method:** ${method}\n` +
          `**Input Mode:** ${
            inputMode === 'background'
              ? 'Background (no focus change)'
              : inputMode === 'direct'
                ? 'Direct macOS helper (no explicit focus)'
                : 'Global event stream'
          }`,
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
          appId,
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
    displayId?: string | number;
    initiatedBy?: string;
    context?: ToolExecutionContext;
  }): Promise<CallToolResult> {
    const { direction, amount, x, y, displayId, initiatedBy, context } = params;
    const hasCoordinates = typeof x === 'number' && typeof y === 'number';

    const requestedDisplayId = this.resolveDisplayId(displayId);
    let resolvedDisplayId = requestedDisplayId ?? '1';
    if (!requestedDisplayId) {
      try {
        const cursor = await this.desktopService.getCursorPosition();
        const cursorDisplayId = await this.resolveDisplayIdForPoint(cursor.x, cursor.y, displayId);
        if (cursorDisplayId) {
          resolvedDisplayId = cursorDisplayId;
        }
      } catch (error) {
        console.debug('⚠️  [DesktopScroll] Failed to resolve desktop display from cursor:', error);
      }
    }

    const streamId = `display-${resolvedDisplayId}`;

    if (hasCoordinates) {
      const validation = await this.desktopService.validateCoordinates(x!, y!);
      if (!validation.valid) {
        return this.formatErrorResult(
          `Invalid coordinates: ${validation.reason || ERROR_MESSAGES.INVALID_COORDINATES}`,
          { direction, amount, x, y, validation }
        );
      }
    }

    let method = this.desktopService.getAutomationMethod();
    let inputMode: 'direct' | 'global_event' = 'global_event';
    try {
      const dispatched = await dispatchDirectMacScroll({ amount, direction, x, y });
      if (dispatched) {
        method = 'direct_macos_helper';
        inputMode = 'direct';
      } else {
        if (hasCoordinates) {
          await this.desktopService.moveCursor(x!, y!);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        await this.desktopService.scroll(amount, direction);
        method = this.desktopService.getAutomationMethod();
      }
    } catch (directError) {
      console.warn(
        '⚠️  [DesktopScroll] Direct macOS desktop scroll failed; falling back to standard automation:',
        directError instanceof Error ? directError.message : directError
      );
      if (hasCoordinates) {
        await this.desktopService.moveCursor(x!, y!);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      await this.desktopService.scroll(amount, direction);
      method = this.desktopService.getAutomationMethod();
    }
    const locationSummary = hasCoordinates
      ? `at (${Math.round(x!)}, ${Math.round(y!)})`
      : 'at cursor';
    const source = initiatedBy === 'user' ? 'user' : 'automation';

    if (context?.agentId && context?.sessionId) {
      try {
        const postScrollCapture = this.desktopService.captureDesktopFrame({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          displayId: resolvedDisplayId,
          label: `Desktop ${resolvedDisplayId}`,
        });
        if (source === 'user') {
          void postScrollCapture;
        } else {
          await postScrollCapture;
        }
      } catch (error) {
        console.warn('⚠️  [DesktopScroll] Failed to capture desktop frame:', error);
      }
    }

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
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        windowId: streamId,
        displayId: resolvedDisplayId,
        display: resolvedDisplayId,
        screenId: resolvedDisplayId,
        inputMode,
        timestamp: new Date().toISOString(),
      },
      {
        action: 'scroll',
        direction,
        amount,
        source,
        toolReason,
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        displayId: resolvedDisplayId,
        display: resolvedDisplayId,
        screenId: resolvedDisplayId,
        windowId: streamId,
        inputMode,
      }
    );
  }

  private resolveDisplayId(value: unknown): string | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return String(Math.trunc(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed.length) {
        return undefined;
      }
      const normalized = trimmed.replace(/^display[:\-]?/i, '');
      const parsed = Number.parseInt(normalized, 10);
      return Number.isFinite(parsed) && parsed > 0 ? String(parsed) : undefined;
    }
    return undefined;
  }

  private async resolveDisplayIdForPoint(
    x?: number,
    y?: number,
    displayId?: string | number
  ): Promise<string> {
    const requestedDisplayId = this.resolveDisplayId(displayId);
    if (requestedDisplayId) {
      return requestedDisplayId;
    }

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
