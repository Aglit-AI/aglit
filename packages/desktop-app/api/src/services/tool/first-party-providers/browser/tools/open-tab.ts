import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

const normalizeTabUrlForReuse = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    parsed.hash = '';
    const normalized = parsed.toString();
    return normalized.endsWith('/') && parsed.pathname === '/'
      ? normalized.slice(0, -1)
      : normalized;
  } catch {
    return trimmed.replace(/#.*$/, '').replace(/\/$/, '');
  }
};

/**
 * Open Tab tool - creates a new tab in a browser session
 */
@singleton()
export class OpenTabTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_open_tab';
  }

  get name(): string {
    return 'p1_browser_open_tab';
  }

  get shortDescription(): string {
    return 'Open new browser tabs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const windowId = this.getBrowserTabOrWindowId(args, context);
    let sessionId: string | undefined;
    try {
      const agentId = this.resolveAgentId(args, context);
      const requestedSessionId =
        typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
          ? context.sessionId.trim()
          : undefined;
      if (requestedSessionId) {
        const ensured = await this.browserService.ensureSessionForAgent({
          sessionId: requestedSessionId,
          agentId,
          windowId,
          browserProfileId: args?.browserProfileId,
          suppressControlIndicator:
            context?.suppressControlIndicator === true || context?.isRemoteSession === true,
        });
        sessionId = ensured.sessionId;
      }
      if (!sessionId) {
        const session = this.getSessionForAgent(agentId, windowId, context);
        sessionId = session?.sessionId;
      }
      if (!sessionId) {
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          requestedSessionId,
          windowId
        );
      }
      if (!sessionId) {
        throw new Error(
          `No active browser session found for windowId "${windowId}". Run the navigate tool first to create one.`
        );
      }

      const explicitBackgroundPreference =
        args.openInBackground === true || args.background === true || args.active === false;
      const explicitForegroundPreference =
        args.openInBackground === false || args.background === false || args.active === true;
      const openInBackground = explicitBackgroundPreference
        ? true
        : explicitForegroundPreference
          ? false
          : true;
      const requestedUrl = normalizeTabUrlForReuse(args.url);
      const existingTabs = await this.browserService.getAllPages(sessionId);
      const existingTab =
        requestedUrl === null
          ? null
          : (existingTabs.find(tab => normalizeTabUrlForReuse(tab.url) === requestedUrl) ?? null);
      if (existingTab) {
        const tabId =
          typeof existingTab.tabId === 'number' && Number.isFinite(existingTab.tabId)
            ? existingTab.tabId
            : undefined;
        const tabIndex =
          typeof existingTab.index === 'number' && Number.isFinite(existingTab.index)
            ? existingTab.index
            : 0;
        const result = openInBackground
          ? {
              success: true,
              pageIndex: tabIndex,
              tabId,
              title: existingTab.title,
              url: existingTab.url,
            }
          : await this.browserService.switchToPage(sessionId, tabIndex, { tabId });
        const tabs = openInBackground
          ? existingTabs
          : await this.browserService.getAllPages(sessionId);
        const tabIdLine = typeof tabId === 'number' ? `**Tab ID**: ${tabId}\n` : '';
        const activationNote = openInBackground
          ? 'Matching tab already exists in the background; current tab remains active.'
          : 'Matching tab already exists and is now the active tab.';
        const response: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `↩️ **Existing Tab Reused**

**Tab Index**: ${tabIndex}
${tabIdLine}**Title**: ${result.title}
**URL**: ${result.url}
**Browser ID**: ${windowId}
**Total Tabs**: ${tabs.length}

${activationNote} Use other browser tools to interact with the page.`,
            },
          ],
          isError: false,
          _meta: {
            sessionId,
            windowId,
            streamWindowId: windowId,
            action: 'reuse',
            active: !openInBackground,
            background: openInBackground,
            tabId,
            targetTabId: typeof tabId === 'number' ? String(Math.trunc(tabId)) : undefined,
            result,
            tabs,
          },
        };
        return {
          result: response,
          sessionId,
          captureUrl: openInBackground ? undefined : result.url,
        };
      }

      const result = await this.browserService.createNewPage(sessionId, args.url, {
        active: !openInBackground,
      });

      // Get updated tab list
      const tabs = await this.browserService.getAllPages(sessionId);

      const tabIdLine = typeof result.tabId === 'number' ? `**Tab ID**: ${result.tabId}\n` : '';

      const activationNote = openInBackground
        ? 'New tab created in the background; current tab remains active.'
        : 'New tab created and is now the active tab.';

      const response: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `🆕 **New Tab Created**

**Tab Index**: ${result.pageIndex}
${tabIdLine}**Title**: ${result.title}
**URL**: ${result.url}
**Browser ID**: ${windowId}
**Total Tabs**: ${tabs.length}

${activationNote} Use other browser tools to interact with the page.`,
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          streamWindowId: windowId,
          action: 'new',
          active: !openInBackground,
          background: openInBackground,
          tabId: result.tabId,
          targetTabId:
            typeof result.tabId === 'number' && Number.isFinite(result.tabId)
              ? String(Math.trunc(result.tabId))
              : undefined,
          result,
          tabs,
        },
      };
      return {
        result: response,
        sessionId,
        captureUrl: openInBackground ? undefined : result.url,
      };
    } catch (error) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Failed to create new tab for windowId "${windowId}": ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'new_tab',
          windowId,
          agentId: context?.agentId || args.agentId,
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
