import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, formatAppStreamLabel } from '../base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { DesktopWindow } from '../types';

type FocusWindowArgs = {
  appId?: string;
  appName?: string;
  windowTitle?: string;
  windowId?: number;
};

/**
 * Focus any desktop window by bundle ID, app name, or window metadata.
 */
export class DesktopFocusWindowTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_focus_window';
  }

  get name(): string {
    return 'p1_desktop_focus_window';
  }

  get displayName(): string {
    return 'Focus Application Window';
  }

  get description(): string {
    return 'Bring any visible application window to the foreground. Provide a bundle ID, app name, or window metadata (title/id) to resolve the target. Useful when automation loses focus or when an app requires user attention.';
  }

  get shortDescription(): string {
    return 'Bring any window to the front';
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
        appId: {
          type: 'string',
          description:
            'Bundle ID of the application (e.g., "com.apple.Safari"). Preferred when known.',
        },
        appName: {
          type: 'string',
          description:
            'Application name (e.g., "Safari"). Use when the bundle ID is unknown; matches are case-insensitive.',
        },
        windowTitle: {
          type: 'string',
          description:
            'Full or partial title of the window to focus. Case-insensitive and matched before falling back to the frontmost window.',
        },
        windowId: {
          type: 'number',
          description:
            'Specific window ID (see `p1_app_list_open_browsers` or view tools). Takes priority over other selectors.',
        },
        reason: {
          type: 'string',
          description:
            'Optional context for why focus is required. Appears in execution logs to help humans follow along.',
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    const hasBundleId = typeof args.appId === 'string' && args.appId.trim().length > 0;
    const hasAppName = typeof args.appName === 'string' && args.appName.trim().length > 0;
    const hasWindowTitle = typeof args.windowTitle === 'string' && args.windowTitle.trim().length > 0;
    const normalizedWindowId = this.normalizeWindowId(args.windowId);

    if (!hasBundleId && !hasAppName && !hasWindowTitle && normalizedWindowId === undefined) {
      throw new Error(
        'Provide at least one selector (appId, appName, windowTitle, or windowId) to focus a window.'
      );
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      this.validateArgs(args);

      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      const appId = typeof args.appId === 'string' ? args.appId.trim() : undefined;
      const appName = typeof args.appName === 'string' ? args.appName.trim() : undefined;
      const windowTitle =
        typeof args.windowTitle === 'string' ? args.windowTitle.trim() : undefined;
      const reason = typeof args.reason === 'string' ? args.reason.trim() : undefined;

      const targetWindow = await this.findTargetWindow({
        appId,
        appName,
        windowTitle,
        windowId: normalizedWindowId,
      });

      if (!targetWindow) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
          appId,
          appName,
          windowTitle,
          windowId: normalizedWindowId,
        });
      }

      const focusSucceeded = await this.desktopService.focusWindow(
        targetWindow.appId,
        targetWindow.id,
        targetWindow.ownerName || targetWindow.appId
      );

      if (!focusSucceeded) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_FOCUS_FAILED, {
          appId: targetWindow.appId,
          windowId: targetWindow.id,
          appName: targetWindow.ownerName,
        });
      }

      void this.captureAppFrameAfterAction(context, {
        appId: targetWindow.appId,
        windowId: targetWindow.id,
        appName: targetWindow.ownerName || targetWindow.appId,
        windowName: targetWindow.title,
        label: formatAppStreamLabel(
          targetWindow.ownerName,
          targetWindow.title,
          targetWindow.appId
        ),
      });

      const summary =
        `🎯 **Window Focused**` +
        `\n\n- **Application:** ${targetWindow.ownerName || targetWindow.appId}` +
        `\n- **Window Title:** ${targetWindow.title || 'Untitled'}` +
        `\n- **Bundle ID:** ${targetWindow.appId}` +
        `\n- **Window ID:** ${targetWindow.id}` +
        (windowTitle ? `\n- **Matched Title Filter:** ${windowTitle}` : '') +
        (appName ? `\n- **Matched App Filter:** ${appName}` : '') +
        (appId ? `\n- **Requested Bundle ID:** ${appId}` : '') +
        (reason ? `\n- **Reason:** ${reason}` : '');

      const metadata = {
        action: 'focus_window',
        appId: targetWindow.appId,
        windowId: targetWindow.id,
        ...(reason ? { reason } : {}),
      };

      return this.formatSuccessResult(
        summary,
        {
          appId: targetWindow.appId,
          windowId: targetWindow.id,
          windowTitle: targetWindow.title,
          appName: targetWindow.ownerName,
        },
        metadata
      );
    } catch (error: any) {
      const message = error?.message || 'Failed to focus the requested window.';
      return this.formatErrorResult(message, { error: message });
    }
  }

  private async findTargetWindow(filters: FocusWindowArgs): Promise<DesktopWindow | null> {
    const effectiveBundleId = filters.appId?.length ? filters.appId : undefined;
    const windows = await this.desktopService.getWindows(effectiveBundleId);

    if (!windows || windows.length === 0) {
      return null;
    }

    const filteredByAppName = this.filterByAppName(windows, filters.appName);
    if (filters.appName && filteredByAppName.length === 0) {
      throw new Error(`No windows found for application "${filters.appName}".`);
    }

    const resolvedWindows = filteredByAppName.length > 0 ? filteredByAppName : windows;

    if (filters.windowId !== undefined) {
      const byId = resolvedWindows.find(window => window.id === filters.windowId);
      if (!byId) {
        throw new Error(
          `Window ID ${filters.windowId} not found${this.describeFilter(
            filters.appId,
            filters.appName
          )}.`
        );
      }
      return byId;
    }

    if (filters.windowTitle) {
      const match = this.findByTitle(resolvedWindows, filters.windowTitle);
      if (!match) {
        throw new Error(
          `No window titled "${filters.windowTitle}" matched${this.describeFilter(
            filters.appId,
            filters.appName
          )}.`
        );
      }
      return match;
    }

    const prioritized =
      resolvedWindows.find(window => window.isFrontmost) ??
      resolvedWindows.find(window => window.bounds.height > 0 && window.bounds.width > 0);
    return prioritized ?? resolvedWindows[0] ?? null;
  }

  private filterByAppName(windows: DesktopWindow[], appName?: string): DesktopWindow[] {
    if (!appName) {
      return windows;
    }

    const normalizedTarget = appName.trim().toLowerCase();
    return windows.filter(window => {
      const owner = window.ownerName?.toLowerCase() ?? '';
      const bundle = window.appId?.toLowerCase() ?? '';
      return owner.includes(normalizedTarget) || bundle.includes(normalizedTarget);
    });
  }

  private findByTitle(windows: DesktopWindow[], windowTitle: string): DesktopWindow | undefined {
    const normalized = windowTitle.trim().toLowerCase();
    if (!normalized) {
      return undefined;
    }

    const exact = windows.find(window => window.title?.trim().toLowerCase() === normalized);
    if (exact) {
      return exact;
    }

    return windows.find(window => window.title?.toLowerCase().includes(normalized));
  }

  private describeFilter(appId?: string, appName?: string): string {
    if (appId && appName) {
      return ` for ${appName} (${appId})`;
    }
    if (appId) {
      return ` for bundle ${appId}`;
    }
    if (appName) {
      return ` for app ${appName}`;
    }
    return '';
  }
}
