import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BrowserService } from '../../../../core/browser/browser-automation-service';

/**
 * List Tabs tool - displays all open tabs in a browser session
 */
@singleton()
export class ListTabsTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_list_tabs';
  }

  get name(): string {
    return 'p1_browser_list_tabs';
  }

  get shortDescription(): string {
    return 'List all open browser tabs';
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
    if (_args?.includeAllWindows !== undefined && typeof _args.includeAllWindows !== 'boolean') {
      throw new Error('includeAllWindows must be a boolean when provided');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const toJsonText = (payload: Record<string, unknown>): string => JSON.stringify(payload, null, 2);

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
      const includeAllWindows = args?.includeAllWindows === true;
      const windowId = this.getBrowserTabOrWindowId(args, context);
      const session = this.getSessionForAgent(agentId, windowId, context);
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
        const errorMessage = `No active browser session found for windowId "${windowId}". Run p1_browser with action "navigate" to create one.`;
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: toJsonText({
                action: 'list_tabs',
                success: false,
                error: errorMessage,
                agentId,
                windowId,
              }),
            },
          ],
          isError: true,
          _meta: {
            action: 'list_tabs',
            agentId,
            windowId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      const tabs = await this.browserService.getAllPages(sessionId, {
        browserWindowId: parsedBrowserWindowId,
        includeAllWindows,
      });

      if (tabs.length === 0) {
        const payload: Record<string, unknown> = {
          action: 'list_tabs',
          success: true,
          sessionId,
          windowId,
          includeAllWindows,
          totalTabs: 0,
          activeTabIndex: -1,
          tabs: [],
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
            sessionId: sessionId,
            windowId,
            action: 'list',
            tabs: [],
            totalTabs: 0,
            activeTabIndex: -1,
            ...(typeof parsedBrowserWindowId === 'number'
              ? { browserWindowId: parsedBrowserWindowId }
              : {}),
            includeAllWindows,
          },
        };
        return {
          result,
          sessionId,
          captureUrl: session?.page.url() ?? '',
        };
      }

      const activeTabIndex = tabs.findIndex(tab => tab.isActive);

      const payload: Record<string, unknown> = {
        action: 'list_tabs',
        success: true,
        sessionId,
        windowId,
        includeAllWindows,
        totalTabs: tabs.length,
        activeTabIndex,
        tabs,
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
          sessionId: sessionId,
          windowId,
          action: 'list',
          tabs,
          totalTabs: tabs.length,
          activeTabIndex,
          ...(typeof parsedBrowserWindowId === 'number'
            ? { browserWindowId: parsedBrowserWindowId }
            : {}),
          includeAllWindows,
        },
      };
      return {
        result,
        sessionId,
        captureUrl: tabs.find(tab => tab.isActive)?.url ?? session?.page.url() ?? '',
      };
    } catch (error) {
      const windowId = this.getBrowserTabOrWindowId(args, context);
      const errorMessage = `Failed to list tabs for windowId "${windowId}": ${error instanceof Error ? error.message : error}`;
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: toJsonText({
              action: 'list_tabs',
              success: false,
              error: errorMessage,
              windowId,
              agentId: args.agentId || context?.agentId,
            }),
          },
        ],
        isError: true,
        _meta: {
          action: 'list_tabs',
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
