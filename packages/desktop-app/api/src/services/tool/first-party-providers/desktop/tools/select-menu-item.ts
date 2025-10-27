import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../base-desktop-tool';
import { DesktopService } from '../desktop-service';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../constants';
import { MenuBarTarget, MenuSelectionRequest } from '../types';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * SelectMenuItemTool - invokes a menu item on the macOS menu bar
 */
export class SelectMenuItemTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_desktop_select_menu_item';
  }

  get name(): string {
    return '1p_desktop_select_menu_item';
  }

  get description(): string {
    return 'Selects a menu item on the app or system menu bar using accessibility APIs. Supports nested menu paths like ["File", "Open…"].';
  }

  get shortDescription(): string {
    return 'Select a menu item';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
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
          description:
            'Bundle ID of the target application (e.g., "org.freecadweb.FreeCAD"). Required unless selecting the system menu bar.',
        },
        processName: {
          type: 'string',
          description:
            'Process name to target (e.g., "FreeCAD"). If omitted, the tool resolves it from bundleId. Use "SystemUIServer" for system tray items.',
        },
        menuPath: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Ordered list of menu titles to invoke, e.g., ["File", "New"] or ["Help", "Search"] for nested items.',
        },
        menuBar: {
          description:
            'Which menu bar to inspect. Use "app" (default), "system" (status menu on the right), or provide a 1-based numeric index for auxiliary menu bars.',
          oneOf: [
            {
              type: 'string',
              enum: ['app', 'system'],
            },
            {
              type: 'number',
              minimum: 1,
            },
          ],
        },
        windowId: {
          type: 'number',
          description:
            'Optional window ID to focus before selecting the menu item. Use IDs from `1p_desktop_view_application`.',
        },
        includeHidden: {
          type: 'boolean',
          description: 'Allow selecting hidden/disabled menu items when true.',
          default: false,
        },
        exactMatch: {
          type: 'boolean',
          description: 'Require exact menu title matches (default: true). Set false to allow partial matches.',
          default: true,
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional timeout in milliseconds for menu automation (default: 10000).',
          minimum: 1000,
          maximum: 60000,
        },
      },
      required: ['menuPath'],
    };
  }

  validateArgs(args: any): void {
    if (!Array.isArray(args.menuPath) || args.menuPath.length === 0) {
      throw new Error('menuPath must be a non-empty array of menu titles');
    }

    for (const entry of args.menuPath) {
      if (typeof entry !== 'string' || entry.trim().length === 0) {
        throw new Error('menuPath entries must be non-empty strings');
      }
    }

    if (args.menuBar !== undefined) {
      const validString = args.menuBar === 'app' || args.menuBar === 'system';
      const validNumber = typeof args.menuBar === 'number' && Number.isFinite(args.menuBar);
      if (!validString && !validNumber) {
        throw new Error('menuBar must be "app", "system", or a positive number');
      }
    }

    if (!args.bundleId && !args.processName && args.menuBar !== 'system') {
      throw new Error('Provide bundleId or processName when targeting application menus.');
    }

    if (args.windowId !== undefined) {
      const normalized = this.normalizeWindowId(args.windowId);
      if (normalized === undefined) {
        throw new Error(
          'windowId must be a positive identifier (number or "window:<id>") when provided'
        );
      }
    }

    if (args.timeoutMs !== undefined) {
      if (typeof args.timeoutMs !== 'number' || args.timeoutMs < 1000 || args.timeoutMs > 60000) {
        throw new Error('timeoutMs must be between 1000 and 60000 milliseconds');
      }
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      this.validateArgs(args);

      const bundleId: string | undefined = args.bundleId;
      const windowId = this.normalizeWindowId(args.windowId);
      const includeHidden = Boolean(args.includeHidden);
      const exactMatch = args.exactMatch !== undefined ? Boolean(args.exactMatch) : true;
      const timeoutMs: number | undefined = args.timeoutMs;

      const menuPath = (args.menuPath as string[]).map(part => part.trim()).filter(Boolean);

      let menuBar: MenuBarTarget | undefined;
      if (args.menuBar === 'system' || args.menuBar === 'app') {
        menuBar = args.menuBar;
      } else if (typeof args.menuBar === 'number' && Number.isFinite(args.menuBar)) {
        menuBar = args.menuBar;
      }

      let processName: string | undefined = args.processName;
      let appName = processName;

      if (bundleId) {
        appName = await this.getAppNameFromBundleId(bundleId);
        if (!processName) {
          processName = appName;
        }
      }

      if (!processName && menuBar === 'system') {
        processName = 'SystemUIServer';
      }

      if (!processName) {
        throw new Error('Could not resolve process name. Provide processName explicitly.');
      }

      if (!appName) {
        appName = processName;
      }

      const request: MenuSelectionRequest = {
        bundleId,
        processName,
        menuPath,
        menuBar,
        focusWindowId: windowId,
        includeHidden,
        exactMatch,
        timeoutMs,
      };

      const formattedPath = menuPath.join(' > ');
      console.log(
        `🧭 [MenuSelect] Target ${appName}${windowId ? ` (window ${windowId})` : ''} → ${formattedPath}`
      );

      const success = await this.executeWithFocusPreservation(async () => {
        return await this.desktopService.selectMenuItem(request);
      });

      if (!success) {
        return this.formatErrorResult(ERROR_MESSAGES.MENU_SELECTION_FAILED, {
          bundleId,
          processName,
          menuPath,
          menuBar,
        });
      }

      let screenshot = null;
      if (bundleId) {
        try {
          if (windowId !== undefined) {
            const window = await this.desktopService.getWindowById(windowId, bundleId);
            if (window) {
              screenshot = await this.captureWindowScreenshot(window, context, {
                appName,
                bundleId,
                recordLatest: true,
              });
            }
          }

          if (!screenshot) {
            screenshot = await this.captureApplicationScreenshot(bundleId, context, {
              appName,
            });
          }
        } catch (error: any) {
          console.warn('⚠️ [MenuSelect] Failed to capture screenshot after menu selection:', error);
        }
      }

      let menuBarCapture = null;
      try {
        menuBarCapture = await this.captureMenuBarRegion(context, {
          height: menuBar === 'system' ? 160 : 120,
        });
      } catch (error: any) {
        console.warn('⚠️ [MenuSelect] Failed to capture menu bar after selection:', error);
      }

      const successSummary =
        `Menu item selected in ${appName}` +
        `\n\n**Menu Path:** ${formattedPath}` +
        (bundleId ? `\n**Bundle ID:** ${bundleId}` : '') +
        (processName ? `\n**Process:** ${processName}` : '') +
        (menuBar ? `\n**Menu Bar:** ${String(menuBar)}` : '') +
        (windowId !== undefined ? `\n**Window ID:** ${windowId}` : '') +
        (includeHidden ? '\n**Include Hidden:** true' : '') +
        (!exactMatch ? '\n**Exact Match:** false' : '') +
        (screenshot?.sessionAssetUri
          ? `\n\n📸 Screenshot saved at \`${screenshot.sessionAssetUri}\``
          : '') +
        (menuBarCapture?.sessionAssetUri
          ? `\n\n📍 Menu bar snapshot at \`${menuBarCapture.sessionAssetUri}\``
          : '');

      return this.formatSuccessResult(
        successSummary,
        {
          bundleId,
          processName,
          appName,
          menuPath,
          menuBar,
          windowId,
          includeHidden,
          exactMatch,
          timeoutMs,
          desktopAppleBundleId: bundleId,
          latestScreenshot: screenshot?.sessionAssetUri ?? screenshot?.fileUri,
          menuBarCapture: menuBarCapture?.sessionAssetUri ?? menuBarCapture?.fileUri,
        },
        {
          bundleId,
          appName,
          menuBar,
          menuPath,
          menuBarCapture: menuBarCapture?.sessionAssetUri ?? menuBarCapture?.fileUri,
          action: 'menu-select',
        }
      );
    } catch (error: any) {
      console.error('❌ [MenuSelect] Error selecting menu item:', error);
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.MENU_SELECTION_FAILED, {
        bundleId: args?.bundleId,
        processName: args?.processName,
        menuPath: args?.menuPath,
      });
    }
  }
}
