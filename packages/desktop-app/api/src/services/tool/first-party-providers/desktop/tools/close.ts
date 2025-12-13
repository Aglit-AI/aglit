import { CallToolResult } from '@aglit-ai/types';

import { DesktopService } from '../../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool, extractReasonFromArgs } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';

export class DesktopCloseTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_close';
  }

  get name(): string {
    return 'p1_desktop_close';
  }

  get displayName(): string {
    return 'Close Application';
  }

  get description(): string {
    return 'Close a macOS application and ensure any active streams (videos/screenshots) are finalized and saved.';
  }

  get shortDescription(): string {
    return 'Close application';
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
            'Bundle ID of the application to close (e.g., "com.apple.reminders").',
        },
        windowId: {
          type: 'string',
          description:
            'Specific window ID to close. If provided, only the window with this ID will be closed instead of the entire application.',
        },
      },
      required: ['appId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.appId || typeof args.appId !== 'string') {
      throw new Error('appId is required and must be a string');
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();
    this.validateArgs(args);

    const appId: string = args.appId.trim();
    const windowId: string | undefined =
      typeof args.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : typeof args.windowId === 'number'
          ? String(args.windowId)
          : undefined;

    // Browsers are apps - they use bundle IDs (e.g., com.google.Chrome) and are closed like any other app
    const appName = await this.getAppNameFromBundleId(appId);
    const windows = await this.desktopService.getWindows(appId);
    if (windows.length === 0) {
      return this.formatErrorResult(
        `Application ${appName} (${appId}) is not running or has no visible windows.`,
        { appId, appName, wasRunning: false }
      );
    }

    // If windowId is specified, try to close just that window
    if (windowId) {
      const targetWindow = windows.find(w => String(w.id) === windowId || w.title === windowId);
      if (!targetWindow) {
        return this.formatErrorResult(
          `Window ${windowId} not found in ${appName}. Available windows: ${windows.map(w => `${w.id} (${w.title || 'untitled'})`).join(', ')}`,
          {
            appId,
            appName,
            windowId,
            availableWindows: windows.map(w => ({ id: w.id, title: w.title })),
          }
        );
      }

      // Close specific window using AppleScript
      try {
        await this.desktopService.closeWindow(appId, targetWindow.id);
        await new Promise(resolve => setTimeout(resolve, 500));

        return this.formatSuccessResult(
          `Successfully closed window "${targetWindow.title || windowId}" in ${appName}.`,
          undefined,
          {
            appId,
            appName,
            windowId: targetWindow.id,
            windowTitle: targetWindow.title,
            closedAt: new Date().toISOString(),
          }
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopClose] Failed to close specific window, falling back to app close:`,
          error
        );
        // Fall through to close entire app
      }
    }

    await new Promise(resolve => setTimeout(resolve, 500));
    await this.desktopService.closeApplication(appId, true);
    await new Promise(resolve => setTimeout(resolve, 2000));

    return this.formatSuccessResult(
      `Successfully closed ${appName}. Any active streams have been finalized and recordings saved.`,
      undefined,
      {
        appId,
        appName,
        windowId,
        closedAt: new Date().toISOString(),
      }
    );
  }
}
