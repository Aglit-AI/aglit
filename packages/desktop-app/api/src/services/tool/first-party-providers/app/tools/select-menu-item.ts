import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, ERROR_MESSAGES } from '../../desktop/constants';
import { DesktopService } from '../../desktop/desktop-service';
import { MenuBarTarget, MenuSelectionRequest } from '../../desktop/types';

/**
 * SelectMenuItemTool - invokes a menu item on the macOS menu bar
 */
export class AppSelectMenuItemTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return '1p_app_select_menu';
  }

  get name(): string {
    return '1p_app_select_menu';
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
            'Optional window ID to focus before selecting the menu item. Use IDs from `1p_app_view`.',
        },
        includeHidden: {
          type: 'boolean',
          description: 'Allow selecting hidden/disabled menu items when true.',
          default: false,
        },
        exactMatch: {
          type: 'boolean',
          description:
            'Require exact menu title matches (default: true). Set false to allow partial matches.',
          default: true,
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

      const bundleId: string | undefined = args.bundleId;
      const windowId = this.normalizeWindowId(args.windowId);
      const includeHidden = Boolean(args.includeHidden);
      const exactMatch = args.exactMatch !== undefined ? Boolean(args.exactMatch) : true;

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
      };

      const formattedPath = menuPath.join(' > ');
      console.log(
        `🧭 [AppMenuSelect] Target ${appName}${windowId ? ` (window ${windowId})` : ''} → ${formattedPath}`
      );

      const success = await this.executeWithFocusPreservation(async () => {
        return await this.desktopService.selectMenuItem(request);
      });

      if (!success) {
        const suggestion = await this.describeAvailableMenus({
          bundleId,
          processName,
          menuBar,
          includeHidden,
        });

        const errorMessage = suggestion?.message
          ? `${ERROR_MESSAGES.MENU_SELECTION_FAILED}\n\n${suggestion.message}`
          : ERROR_MESSAGES.MENU_SELECTION_FAILED;

        return this.formatErrorResult(errorMessage, {
          bundleId,
          processName,
          menuPath,
          menuBar,
          availableMenus: suggestion?.menus,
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
          console.warn('⚠️ [AppMenuSelect] Failed to capture screenshot after menu selection:', error);
        }
      }

      let menuBarCapture = null;
      try {
        menuBarCapture = await this.captureMenuBarRegion(context, {
          height: menuBar === 'system' ? 160 : 120,
        });
      } catch (error: any) {
        console.warn('⚠️ [AppMenuSelect] Failed to capture menu bar after selection:', error);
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
      console.error('❌ [AppMenuSelect] Error selecting menu item:', error);
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.MENU_SELECTION_FAILED, {
        bundleId: args?.bundleId,
        processName: args?.processName,
        menuPath: args?.menuPath,
      });
    }
  }

  private async describeAvailableMenus(options: {
    bundleId?: string;
    processName?: string;
    menuBar?: MenuBarTarget;
    includeHidden?: boolean;
  }): Promise<{ message: string; menus: string[] } | null> {
    if (!options.bundleId || options.menuBar === 'system') {
      return null;
    }

    try {
      const structure = await this.desktopService.getMenuStructure({
        bundleId: options.bundleId,
        processName: options.processName,
        menuBar: options.menuBar,
        includeHidden: options.includeHidden ?? false,
        maxDepth: 1,
      });

      if (!structure || structure.length === 0) {
        return null;
      }

      const menuNames = Array.from(
        new Set(
          structure
            .map(node => (Array.isArray(node.path) && node.path.length > 0 ? node.path[0] : null))
            .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
        )
      );

      if (menuNames.length === 0) {
        return null;
      }

      const sampleList = menuNames.slice(0, 12);
      const sample = sampleList.join(', ');
      return {
        message: `Available top-level menus: ${sample}${menuNames.length > 12 ? '…' : ''}`,
        menus: menuNames,
      };
    } catch (error) {
      console.warn('⚠️ [AppMenuSelect] Failed to inspect menu structure:', error);
      return null;
    }
  }
}
