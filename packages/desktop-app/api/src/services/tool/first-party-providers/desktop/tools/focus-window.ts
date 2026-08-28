import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { getAppIconBase64 } from '../../../../core/window';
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

  private async waitForFrontmostTarget(
    targetWindow: DesktopWindow,
    timeoutMs = 1_000
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      const frontmostWindow = await this.desktopService.getFrontmostWindow().catch(() => null);
      if (
        frontmostWindow &&
        frontmostWindow.appId === targetWindow.appId &&
        (Number(frontmostWindow.id) === Number(targetWindow.id) ||
          (Boolean(targetWindow.title?.trim()) &&
            frontmostWindow.title?.trim() === targetWindow.title.trim()))
      ) {
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);

    return false;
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
    return 'Bring a window to the foreground by appId, appName, windowTitle, or windowId.';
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

  validateArgs(args: any): void {
    const hasBundleId = typeof args.appId === 'string' && args.appId.trim().length > 0;
    const hasAppName = typeof args.appName === 'string' && args.appName.trim().length > 0;
    const hasWindowTitle =
      typeof args.windowTitle === 'string' && args.windowTitle.trim().length > 0;
    const normalizedWindowId = this.normalizeWindowId(args.windowId);

    if (!hasBundleId && !hasAppName && !hasWindowTitle && normalizedWindowId === undefined) {
      throw new Error(
        'Provide at least one selector (appId, appName, windowTitle, or windowId) to focus a window.'
      );
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.desktopService.checkPlatformSupported();
      this.validateArgs(args);

      const normalizedWindowId = this.normalizeWindowId(args.windowId);
      const appId = typeof args.appId === 'string' ? args.appId.trim() : undefined;
      const appName = typeof args.appName === 'string' ? args.appName.trim() : undefined;
      const windowTitle =
        typeof args.windowTitle === 'string' ? args.windowTitle.trim() : undefined;
      const reason =
        typeof args.x_aglit_ai_tool_reason === 'string'
          ? args.x_aglit_ai_tool_reason.trim()
          : undefined;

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
      if (appId) {
        const targetAppId = (targetWindow.appId || '').toLowerCase();
        if (targetAppId !== appId.toLowerCase()) {
          return this.formatErrorResult(ERROR_MESSAGES.WINDOW_NOT_FOUND, {
            appId,
            appName,
            windowTitle,
            windowId: normalizedWindowId,
          });
        }
      }

      const focusSucceeded = await this.desktopService.focusWindow(
        targetWindow.appId,
        targetWindow.id,
        targetWindow.ownerName || targetWindow.appId,
        targetWindow.ownerProcessId
      );

      if (!focusSucceeded) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_FOCUS_FAILED, {
          appId: targetWindow.appId,
          windowId: targetWindow.id,
          appName: targetWindow.ownerName,
        });
      }

      const focusSettled = await this.waitForFrontmostTarget(targetWindow);
      if (!focusSettled) {
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_FOCUS_FAILED, {
          appId: targetWindow.appId,
          windowId: targetWindow.id,
          appName: targetWindow.ownerName,
          reason: 'The operating system did not confirm the requested window as frontmost.',
        });
      }

      void this.captureAppFrameAfterAction(context, {
        appId: targetWindow.appId,
        windowId: targetWindow.id,
        appName: targetWindow.ownerName || targetWindow.appId,
        windowName: targetWindow.title,
        label: formatAppStreamLabel(targetWindow.ownerName, targetWindow.title, targetWindow.appId),
      });

      const resolvedAppName = targetWindow.ownerName || targetWindow.appId;
      const summary = `Focused ${resolvedAppName}${targetWindow.title ? ` · ${targetWindow.title}` : ''}`;
      const toolReason = reason || `Focus ${resolvedAppName}`;
      const appIcon = targetWindow.appId
        ? await getAppIconBase64(targetWindow.appId).catch(() => null)
        : null;

      const metadata = {
        action: 'focus_window',
        displayName: this.displayName,
        actionLabel: 'Focus window',
        toolReason,
        appIcon: appIcon ?? undefined,
        appId: targetWindow.appId,
        appName: resolvedAppName,
        windowId: targetWindow.id,
        windowTitle: targetWindow.title,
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
    if (filters.windowId !== undefined) {
      const directWindow = await this.desktopService.getWindowById(
        filters.windowId,
        effectiveBundleId
      );
      if (!directWindow) {
        return null;
      }
      if (filters.appId && this.filterByAppId([directWindow], filters.appId).length === 0) {
        return null;
      }
      if (filters.appName && this.filterByAppName([directWindow], filters.appName).length === 0) {
        return null;
      }
      if (filters.windowTitle && !this.findByTitle([directWindow], filters.windowTitle)) {
        return null;
      }
      return directWindow;
    }

    const windows = await this.desktopService.getWindows(effectiveBundleId);

    if (!windows || windows.length === 0) {
      return null;
    }

    const filteredByAppId = this.filterByAppId(windows, filters.appId);
    if (filters.appId && filteredByAppId.length === 0) {
      throw new Error(`No windows found for application "${filters.appId}".`);
    }

    const baseWindows = filteredByAppId.length > 0 ? filteredByAppId : windows;

    const filteredByAppName = this.filterByAppName(baseWindows, filters.appName);
    if (filters.appName && filteredByAppName.length === 0) {
      throw new Error(`No windows found for application "${filters.appName}".`);
    }

    const resolvedWindows = filteredByAppName.length > 0 ? filteredByAppName : baseWindows;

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
      return owner === normalizedTarget || bundle === normalizedTarget;
    });
  }

  private filterByAppId(windows: DesktopWindow[], appId?: string): DesktopWindow[] {
    if (!appId) {
      return windows;
    }
    const normalizedTarget = appId.trim().toLowerCase();
    return windows.filter(window => {
      const bundle = window.appId?.toLowerCase() ?? '';
      return bundle === normalizedTarget;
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
