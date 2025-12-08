import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { MenuBarTarget, MenuStructureRequest } from '../../desktop/types';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * GetMenuStructureTool - returns the menu hierarchy for grounding
 */
export class DesktopMenuStructureTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_menu_structure';
  }

  get name(): string {
    return 'p1_desktop_menu_structure';
  }

  get displayName(): string {
    return 'Get Menu Structure';
  }

  get description(): string {
    return 'Inspect the macOS menu bar for a target process and return structured information about available menu items.';
  }

  get shortDescription(): string {
    return 'List menu items';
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
        appId: {
          type: 'string',
          description:
            'Bundle ID of the target application (e.g., "org.freecadweb.FreeCAD"). Required unless inspecting the system menu bar.',
        },
        processName: {
          type: 'string',
          description:
            'Process name to inspect (e.g., "FreeCAD"). If omitted, the tool resolves it from appId. Use "SystemUIServer" for system menu items.',
        },
        menuBar: {
          description:
            'Which menu bar to inspect. Use "app" (default), "system", or supply a numeric index for auxiliary menu bars.',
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
        maxDepth: {
          type: 'number',
          description:
            'Maximum depth of menu traversal (default 2). Set to 1 for top-level items only. Larger values may impact performance.',
          minimum: 1,
          maximum: 6,
          default: 2,
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional timeout in milliseconds (default: 5000).',
          minimum: 1000,
          maximum: 60000,
        },
      },
      required: [],
    };
  }

  validateArgs(args: any): void {
    if (args.menuBar !== undefined) {
      const validString = args.menuBar === 'app' || args.menuBar === 'system';
      const validNumber = typeof args.menuBar === 'number' && Number.isFinite(args.menuBar);
      if (!validString && !validNumber) {
        throw new Error('menuBar must be "app", "system", or a positive number');
      }
    }

    if (!args.appId && !args.processName && args.menuBar !== 'system') {
      throw new Error('Provide appId or processName when inspecting application menus.');
    }

    if (args.maxDepth !== undefined) {
      if (typeof args.maxDepth !== 'number' || args.maxDepth < 1 || args.maxDepth > 6) {
        throw new Error('maxDepth must be between 1 and 6');
      }
    }
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    try {
      this.checkMacOS();
      this.validateArgs(args);

      const appId: string | undefined = args.appId;
      let processName: string | undefined = args.processName;
      const maxDepth = args.maxDepth ?? 2;

      let menuBar: MenuBarTarget | undefined;
      if (args.menuBar === 'system' || args.menuBar === 'app') {
        menuBar = args.menuBar;
      } else if (typeof args.menuBar === 'number' && Number.isFinite(args.menuBar)) {
        menuBar = args.menuBar;
      }

      let appName = processName;
      if (appId) {
        appName = await this.getAppNameFromBundleId(appId);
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

      const request: MenuStructureRequest = {
        appId,
        processName,
        menuBar,
        maxDepth,
      };

      const menuStructure = await this.desktopService.getMenuStructure(request);

      if (!menuStructure || menuStructure.length === 0) {
        return this.formatErrorResult(
          'No menu items were detected. Ensure the application is running and accessible.',
          {
            appId,
            processName,
            menuBar,
          }
        );
      }

      const preview = menuStructure
        .map(node => {
          const path = node.path.join(' > ');
          const childPreview =
            node.children && node.children.length > 0
              ? ` (children: ${node.children
                  .slice(0, 3)
                  .map(child => child.title)
                  .join(', ')}${node.children.length > 3 ? ', …' : ''})`
              : '';
          return `• ${path}${childPreview}`;
        })
        .slice(0, 12)
        .join('\n');

      const payload = {
        menu: menuStructure,
        appId,
        processName,
        menuBar,
        maxDepth,
      };

      const summary =
        `Menu structure captured for ${appName}` +
        (appId ? `\n**Bundle ID:** ${appId}` : '') +
        (processName ? `\n**Process:** ${processName}` : '') +
        (menuBar ? `\n**Menu Bar:** ${String(menuBar)}` : '') +
        `\n**Items:** ${menuStructure.length}` +
        `\n\n${preview}`;

      const result = this.formatSuccessResult(
        summary,
        {
          appId,
          processName,
          menuBar,
          maxDepth,
          menuStructure,
        },
        {
          appId,
          appName,
          menuBar,
          action: 'menu-inspect',
          preview,
        }
      );

      if (Array.isArray(result.content)) {
        result.content.push({
          type: 'text',
          text: JSON.stringify(payload, null, 2),
        });
      }

      return result;
    } catch (error: any) {
      console.error('❌ [DesktopMenuStructure] Error inspecting menu:', error);
      return this.formatErrorResult(error?.message || 'Failed to inspect menu structure', {
        appId: args?.appId,
        processName: args?.processName,
      });
    }
  }
}
