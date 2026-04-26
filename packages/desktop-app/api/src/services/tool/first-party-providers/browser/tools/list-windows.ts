import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import { BrowserService } from '../../../../core/browser/browser-automation-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';

type BrowserPageSummary = Awaited<ReturnType<BrowserService['getAllPages']>>[number];

type BrowserWindowSummary = {
  browserWindowId: number | string;
  totalTabs: number;
  activeTabIndex: number;
  activeTabId?: number;
  activeTabTitle?: string;
  activeTabUrl?: string;
  tabs: BrowserPageSummary[];
};

@singleton()
export class ListWindowsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_list_windows';
  }

  get name(): string {
    return 'p1_browser_list_windows';
  }

  get shortDescription(): string {
    return 'List browser windows and their tabs';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(_args: any): void {
    if (
      _args?.browserWindowId !== undefined &&
      !(
        (typeof _args.browserWindowId === 'number' && Number.isFinite(_args.browserWindowId)) ||
        (typeof _args.browserWindowId === 'string' &&
          _args.browserWindowId.trim().length > 0 &&
          /^\d+$/.test(_args.browserWindowId.trim()))
      )
    ) {
      throw new Error('browserWindowId must be a numeric browser window id');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const toJsonText = (payload: Record<string, unknown>): string =>
      JSON.stringify(payload, null, 2);

    let sessionId: string | undefined;
    try {
      const agentId = this.resolveAgentId(args, context);
      const parsedBrowserWindowId =
        typeof args?.browserWindowId === 'number' && Number.isFinite(args.browserWindowId)
          ? Math.trunc(args.browserWindowId)
          : typeof args?.browserWindowId === 'string' &&
              args.browserWindowId.trim().length > 0 &&
              /^\d+$/.test(args.browserWindowId.trim())
            ? Number(args.browserWindowId.trim())
            : undefined;
      let windowId: string | undefined;
      try {
        windowId = this.getBrowserTabOrWindowId(args, context);
      } catch (error) {
        const normalizedAction =
          typeof args?.action === 'string' ? args.action.trim().toLowerCase() : undefined;
        if (normalizedAction !== 'list_windows') {
          throw error;
        }
      }
      const session = this.getSessionForAgent(agentId, windowId ?? '', context);
      sessionId = session?.sessionId;
      if (!sessionId) {
        const contextSessionId =
          typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
            ? context.sessionId.trim()
            : undefined;
        const preferredBrowserSessionId =
          contextSessionId && this.browserService.getSessionInfo(contextSessionId)
            ? contextSessionId
            : undefined;
        sessionId = this.browserService.resolveSessionIdForAgent(
          agentId,
          preferredBrowserSessionId,
          windowId
        );
      }
      if (!sessionId) {
        const attachedSession =
          typeof (this.browserService as any).attachToOpenBrowserWindowForAgent === 'function'
            ? await (this.browserService as any).attachToOpenBrowserWindowForAgent({
                agentId,
                sessionId:
                  typeof context?.sessionId === 'string' &&
                  context.sessionId.trim().length > 0 &&
                  !this.browserService.getSessionInfo(context.sessionId)
                    ? undefined
                    : context?.sessionId,
                windowId: windowId || undefined,
              })
            : null;
        if (attachedSession?.sessionId) {
          sessionId = attachedSession.sessionId;
          windowId = attachedSession.windowId;
        }
      }
      if (!sessionId) {
        const errorMessage = `No active browser session found for windowId "${windowId}". Run p1_browser with action "navigate" to create one.`;
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: toJsonText({
                action: 'list_windows',
                success: false,
                error: errorMessage,
                agentId,
                windowId,
              }),
            },
          ],
          isError: true,
          _meta: {
            action: 'list_windows',
            agentId,
            windowId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      const tabs = await this.browserService.getAllPages(sessionId, {
        browserWindowId: parsedBrowserWindowId,
        includeAllWindows: typeof parsedBrowserWindowId !== 'number',
      });
      const sessionInfo = this.browserService.getSessionInfo(sessionId);
      const sessionWindowId =
        typeof sessionInfo?.windowId === 'string' && sessionInfo.windowId.trim().length > 0
          ? sessionInfo.windowId.trim()
          : windowId;
      const fallbackWindowId =
        typeof parsedBrowserWindowId === 'number'
          ? parsedBrowserWindowId
          : sessionWindowId || `session:${sessionId}`;

      const windowsMap = new Map<number | string, BrowserPageSummary[]>();
      for (const tab of tabs) {
        const browserWindowKey = typeof tab.windowId === 'number' ? tab.windowId : fallbackWindowId;
        const existing = windowsMap.get(browserWindowKey);
        if (existing) {
          existing.push(tab);
        } else {
          windowsMap.set(browserWindowKey, [tab]);
        }
      }

      const windows: BrowserWindowSummary[] = Array.from(windowsMap.entries()).map(
        ([browserWindowId, windowTabs]) => {
          const activeTabIndex = windowTabs.findIndex(tab => tab.isActive);
          const activeTab = activeTabIndex >= 0 ? windowTabs[activeTabIndex] : undefined;
          return {
            browserWindowId,
            totalTabs: windowTabs.length,
            activeTabIndex,
            ...(typeof activeTab?.tabId === 'number' ? { activeTabId: activeTab.tabId } : {}),
            ...(typeof activeTab?.title === 'string' && activeTab.title.length > 0
              ? { activeTabTitle: activeTab.title }
              : {}),
            ...(typeof activeTab?.url === 'string' && activeTab.url.length > 0
              ? { activeTabUrl: activeTab.url }
              : {}),
            tabs: windowTabs,
          };
        }
      );

      const activeWindowIndex = windows.findIndex(
        windowSummary => windowSummary.activeTabIndex >= 0
      );
      const payload: Record<string, unknown> = {
        action: 'list_windows',
        success: true,
        sessionId,
        windowId,
        totalWindows: windows.length,
        activeWindowIndex,
        windows,
      };
      if (typeof parsedBrowserWindowId === 'number') {
        payload.browserWindowId = parsedBrowserWindowId;
      }

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: toJsonText(payload),
          },
        ],
        isError: false,
        _meta: {
          sessionId,
          windowId,
          action: 'list_windows',
          windows,
          totalWindows: windows.length,
          activeWindowIndex,
          ...(typeof parsedBrowserWindowId === 'number'
            ? { browserWindowId: parsedBrowserWindowId }
            : {}),
        },
      };

      return {
        result,
        sessionId,
        skipAutomaticCapture: true,
      };
    } catch (error) {
      let windowId: string | undefined;
      try {
        windowId = this.getBrowserTabOrWindowId(args, context);
      } catch {
        windowId = undefined;
      }
      const errorMessage = `Failed to list windows for windowId "${windowId}": ${error instanceof Error ? error.message : error}`;
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: toJsonText({
              action: 'list_windows',
              success: false,
              error: errorMessage,
              windowId,
              agentId: args.agentId || context?.agentId,
            }),
          },
        ],
        isError: true,
        _meta: {
          action: 'list_windows',
          windowId,
          agentId: args.agentId || context?.agentId,
        },
      };
      return {
        result,
        sessionId: undefined,
        skipAutomaticCapture: true,
      };
    }
  }
}
