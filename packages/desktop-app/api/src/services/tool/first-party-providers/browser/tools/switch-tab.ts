import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import {
  getBrowserAppIcon,
  getBrowserBundleId,
  type SupportedBrowserType,
} from '../../../../core/browser/desktop-automation-browser-provider';
import { getCodexNativeControlService, nativeControlContext } from '../../../../provider/adapters/codex-native-control-mirror';
import { PathManager } from '../../../../../utils/path-manager';
import * as path from 'path';

const resolveWebsitePresentation = (urlValue: string): { website: string } | null => {
  try {
    const parsed = new URL(urlValue);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const website = parsed.hostname.trim().toLowerCase();
    return website ? { website } : null;
  } catch {
    return null;
  }
};

/**
 * Switch Tab tool - switches to a specific tab in a browser session
 */
@singleton()
export class SwitchTabTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_switch_tab';
  }

  get name(): string {
    return 'p1_browser_switch_tab';
  }

  get shortDescription(): string {
    return 'Switch to different browser tabs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    const tabId = this.getTabId(args);
    const hasTabIndex = typeof args.tabIndex === 'number';

    if (!hasTabIndex && tabId === undefined) {
      throw new Error('tabIndex or tabId parameter is required and must be a number');
    }

    if (hasTabIndex && (args.tabIndex < 0 || !Number.isInteger(args.tabIndex))) {
      throw new Error('tabIndex must be a non-negative integer');
    }

    if (args.tabId !== undefined && tabId === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  async execute(args: Record<string, any>, context?: ToolExecutionContext): Promise<CallToolResult> {
    this.validateArgs(args);
    const tabId = this.getTabId(args);
    // The authenticated tool context owns the native tab. Caller IDs cannot create ownership.
    if (tabId !== undefined && context?.agentId && context.sessionId) {
      const nativeContext = nativeControlContext({
        agentId: context.agentId, sessionId: context.sessionId,
        sessionPath: path.join(PathManager.getUserDataPath(), 'agents', context.agentId,
          'sessions', context.sessionId),
      });
      try {
        const focused = await getCodexNativeControlService().focusOwnedTab(nativeContext, String(tabId));
        if (focused) return {
          content: [{ type: 'text', text: 'Focused the requested native browser tab.' }],
          isError: false, structuredContent: focused,
          _meta: { ...focused, action: 'switch_tab', displayName: 'Browser',
            actionLabel: 'Focus browser tab', evidenceMode: 'native-result-snapshot' },
        };
      } catch (error) {
        return { content: [{ type: 'text', text: error instanceof Error ? error.message : 'Native tab focus failed.' }], isError: true };
      }
    }
    return super.execute(args, context);
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserTabOrWindowId(args, context);
    const tabId = this.getTabId(args);
    const tabIndex = typeof args.tabIndex === 'number' ? args.tabIndex : tabId!;
    let sessionId: string | undefined;

    try {
      const agentId = this.resolveAgentId(args, context);
      const session = this.getSessionForAgent(agentId, windowId, context);
      sessionId = session?.sessionId;
      if (!sessionId) {
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          context?.sessionId,
          windowId
        );
      }
      if (!sessionId) {
        throw new Error(
          `No active browser session found for windowId "${windowId}". Use 'navigate' before switching tabs.`
        );
      }

      const focusWindow =
        args.focus_window === true || args.focusWindow === true || args.__userInitiated === true;
      const result = await this.browserService.switchToPage(sessionId, tabIndex, {
        tabId,
        focusWindow,
      });

      if (!result.success) {
        throw new Error(
          'The browser could not activate the requested tab. It may have been closed or its window is unavailable.'
        );
      }

      // Get updated tab list to show current state
      const tabs = await this.browserService.getAllPages(sessionId);
      const websitePresentation = resolveWebsitePresentation(result.url);
      const browserType = (args.browserType as SupportedBrowserType) || 'chrome';
      const appId = getBrowserBundleId(browserType);
      const appIcon = getBrowserAppIcon(browserType);

      const tabLabel = typeof tabId === 'number' ? `tabId ${tabId}` : `tabIndex ${tabIndex}`;
      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `✅ **Tab Switch Successful**

**Switched to Tab**: ${tabLabel}
- **Title**: ${result.title}
- **URL**: ${result.url}
- **Browser ID**: ${windowId}
- **Total Tabs**: ${tabs.length}

The tab is now active and ready for interaction. Use other browser tools to interact with the page content.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          appId,
          appIcon,
          action: 'switch_tab',
          tabIndex,
          tabId,
          url: result.url,
          title: result.title,
          ...(websitePresentation ?? {}),
          result,
          tabs,
        },
        metadata: {
          url: result.url,
          title: result.title,
          appId,
          appIcon,
          ...(websitePresentation ?? {}),
        },
      };
      return {
        result: response,
        sessionId,
        captureUrl: result.url,
      };
    } catch (error) {
      const failedTabLabel = typeof tabId === 'number' ? `tabId ${tabId}` : `tabIndex ${tabIndex}`;
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to switch to ${failedTabLabel}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'switch_tab',
          windowId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    }
  }
}
