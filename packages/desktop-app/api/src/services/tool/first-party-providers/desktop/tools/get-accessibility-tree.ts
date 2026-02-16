import { CallToolResult } from '@aglit-ai/types';
import { BaseDesktopTool } from '../../desktop/base-desktop-tool';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { DESKTOP_CATEGORIES } from '../../desktop/constants';
import { ToolExecutionContext } from '../../../tool-provider-types';

/**
 * GetAccessibilityTreeTool - returns the accessibility tree for an application window
 *
 * Note: This is a separate tool from view_application because accessibility tree
 * fetching is slow (3-10 seconds for complex apps like Chrome). Use this tool
 * only when you specifically need to interact with accessibility elements.
 */
export class DesktopAccessibilityTreeTool extends BaseDesktopTool {
  constructor(desktopService: DesktopService) {
    super(desktopService);
  }

  get id(): string {
    return 'p1_desktop_accessibility';
  }

  get name(): string {
    return 'p1_desktop_accessibility';
  }

  get displayName(): string {
    return 'Get Accessibility Tree';
  }

  get description(): string {
    return 'Get the accessibility tree for an application window. Slow (3-10s) - use only when you need to interact with specific UI elements that are not visible in screenshots.';
  }

  get shortDescription(): string {
    return 'Get accessibility tree (slow)';
  }

  get categories(): string[] {
    return DESKTOP_CATEGORIES;
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (!args.appId) {
      throw new Error(
        'appId is required (bundle ID on macOS, process name/path on Windows/Linux).'
      );
    }

    if (args.maxDepth !== undefined) {
      if (typeof args.maxDepth !== 'number' || args.maxDepth < 1 || args.maxDepth > 10) {
        throw new Error('maxDepth must be between 1 and 10');
      }
    }

    if (args.includeAttributes !== undefined && typeof args.includeAttributes !== 'boolean') {
      throw new Error('includeAttributes must be a boolean when provided');
    }
  }

  async execute(args: any, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const startTime = performance.now();

    try {
      this.checkPlatformSupported();
      this.validateArgs(args);

      const appId: string = args.appId;
      const windowId: number | undefined = args.windowId
        ? parseInt(String(args.windowId), 10)
        : undefined;
      const maxDepth: number = args.maxDepth ?? 4;
      const includeAttributes: boolean = args.includeAttributes !== false;

      const appName = await this.getAppNameFromBundleId(appId);

      console.log(
        `[AccessibilityTree] Fetching tree for ${appName} (${appId}), windowId=${windowId ?? 'frontmost'}, maxDepth=${maxDepth}`
      );

      const result = await this.desktopService.getAccessibilityTree({
        appId,
        windowId,
        maxDepth,
        includeAttributes,
      });

      const elapsed = Math.round(performance.now() - startTime);
      console.log(`[AccessibilityTree] Fetch completed in ${elapsed}ms`);

      if (!result) {
        return this.formatErrorResult(
          'Accessibility tree inspection is not supported on this platform yet.',
          {
            appId,
            appName,
            windowId,
            elapsedMs: elapsed,
          }
        );
      }

      if (!result.success) {
        return this.formatErrorResult(
          result?.error ||
            'Failed to get accessibility tree. Ensure the app is running and accessible.',
          {
            appId,
            appName,
            windowId,
            elapsedMs: elapsed,
          }
        );
      }

      const nodeCount = this.countNodes(result.tree);
      const summary =
        `Accessibility tree for ${appName}` +
        `\n**App ID:** ${appId}` +
        (windowId ? `\n**Window ID:** ${windowId}` : '\n**Window:** frontmost') +
        `\n**Max Depth:** ${maxDepth}` +
        `\n**Nodes:** ${nodeCount}` +
        `\n**Elapsed:** ${elapsed}ms`;

      return {
        content: [
          { type: 'text', text: summary },
          { type: 'text', text: JSON.stringify(result.tree, null, 2) },
        ],
        isError: false,
        _meta: {
          appId,
          appName,
          windowId: windowId !== undefined ? String(windowId) : undefined,
          maxDepth,
          nodeCount,
          elapsedMs: elapsed,
          action: 'accessibility-tree',
        },
      };
    } catch (error: any) {
      const elapsed = Math.round(performance.now() - startTime);
      console.error('❌ [AccessibilityTree] Error:', error);
      return this.formatErrorResult(error?.message || 'Failed to get accessibility tree', {
        appId: args?.appId,
        windowId: args?.windowId,
        elapsedMs: elapsed,
      });
    }
  }

  private countNodes(node: any): number {
    if (!node) return 0;
    let count = 1;
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        count += this.countNodes(child);
      }
    }
    return count;
  }
}
