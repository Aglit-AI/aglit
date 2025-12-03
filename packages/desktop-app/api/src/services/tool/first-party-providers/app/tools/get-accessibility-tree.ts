import { CallToolResult } from '@aglit-ai/types';
import { DesktopService } from '../../../../core/desktop-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';

export class GetAccessibilityTreeTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_app_accessibility_tree';
  }

  get name(): string {
    return 'p1_app_accessibility_tree';
  }

  get displayName(): string {
    return 'Get Accessibility Tree';
  }

  get description(): string {
    return 'Inspect the macOS accessibility tree for a given application window using AppleScript accessibility APIs. Useful when you need to understand UI element hierarchy before automating interactions.';
  }

  get shortDescription(): string {
    return 'Inspect accessibility tree';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'Diagnostics'];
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
            'Bundle ID of the target application (e.g., "org.freecad.FreeCAD"). Accessibility permissions must be granted to Aglit AI.',
        },
        windowId: {
          type: 'number',
          description: 'Window ID to inspect. Use App View to enumerate available windows.',
        },
        maxDepth: {
          type: 'number',
          description: 'Maximum depth to traverse (default: 3, max: 6).',
          default: 3,
          minimum: 1,
          maximum: 6,
        },
        includeAttributes: {
          type: 'boolean',
          description:
            'Include accessibility attributes such as role, title, identifier, and frame (default: true).',
          default: true,
        },
      },
      required: ['bundleId', 'windowId'],
    };
  }

  validateArgs(args: any): void {
    if (!args.bundleId || typeof args.bundleId !== 'string') {
      throw new Error('bundleId is required and must be a string');
    }

    const normalizedWindowId = this.normalizeWindowId(args.windowId);
    if (normalizedWindowId === undefined) {
      throw new Error('windowId is required and must be a valid window identifier');
    }
    args.windowId = normalizedWindowId;

    if (args.maxDepth !== undefined) {
      if (typeof args.maxDepth !== 'number' || args.maxDepth < 1 || args.maxDepth > 6) {
        throw new Error('maxDepth must be a number between 1 and 6');
      }
    }

    if (args.includeAttributes !== undefined && typeof args.includeAttributes !== 'boolean') {
      throw new Error('includeAttributes must be a boolean when provided');
    }
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    this.checkMacOS();
    this.validateArgs(args);
    const windowId = this.normalizeWindowId(args.windowId)!;

    try {
      const result = await this.desktopService.getAccessibilityTree({
        bundleId: args.bundleId,
        windowId,
        maxDepth: args.maxDepth,
        includeAttributes: args.includeAttributes,
      });

      if (!result) {
        return this.formatErrorResult(
          'Accessibility inspection requires desktop accessibility permissions. Ensure Aglit AI has been granted Accessibility access in System Settings.'
        );
      }

      if (!result.success) {
        return this.formatErrorResult(
          result.message || result.error || 'Failed to retrieve accessibility tree',
          {
            bundleId: args.bundleId,
            windowId,
            error: result.error,
          }
        );
      }

      const treeJson = JSON.stringify(result.tree ?? {}, null, 2);
      const content = ['### Accessibility Tree Snapshot', '', '```json', treeJson, '```'].join(
        '\n'
      );

      return this.formatSuccessResult(content, {
        bundleId: result.bundleId ?? args.bundleId,
        windowId: result.windowId ?? args.windowId,
        tree: result.tree,
        desktopAppleBundleId: result.bundleId ?? args.bundleId,
      });
    } catch (error: any) {
      console.error('❌ [GetAccessibilityTree] Error:', error);
      return this.formatErrorResult(
        error?.message || 'Unexpected error retrieving accessibility tree',
        {
          bundleId: args.bundleId,
          windowId,
        }
      );
    }
  }
}
