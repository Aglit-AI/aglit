import { CallToolResult } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult } from '../base-browser-tool';
import { BACKGROUND_BROWSER_UNAVAILABLE } from '../browser-unavailable';
import { BrowserService } from '../../../../core/browser/browser-automation-service';
import {
  applyBrowserListingSnapshots,
  captureBrowserListingSnapshots,
  windowsFromTabs,
} from '../browser-listing-snapshots';

const normalizeExtensionNumericId = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
};

const SENSITIVE_TAB_URL_QUERY_KEYS = new Set([
  'access_token',
  'assertion',
  'authorization',
  'client_secret',
  'code',
  'consent_challenge',
  'credential',
  'id_token',
  'oauth_token',
  'password',
  'refresh_token',
  'samlresponse',
  'secret',
  'state',
  'ticket',
  'token',
]);

const sanitizeListedTabUrl = (rawUrl: string): string => {
  if (/^data:/i.test(rawUrl)) {
    const mediaType = rawUrl.slice(5).split(/[;,]/, 1)[0]?.trim() || 'text/plain';
    return `data:${mediaType},[REDACTED]`;
  }
  try {
    const url = new URL(rawUrl);
    if (url.password) {
      url.password = '[REDACTED]';
    }
    for (const key of Array.from(url.searchParams.keys())) {
      if (SENSITIVE_TAB_URL_QUERY_KEYS.has(key.toLowerCase())) {
        url.searchParams.set(key, '[REDACTED]');
      }
    }
    return url.toString();
  } catch {
    return rawUrl;
  }
};

const withTabListingSnapshots = async (
  result: CallToolResult,
  tabs: Array<{ windowId?: number | string; title?: string; url?: string; isActive?: boolean }>,
  context: ToolExecutionContext | undefined,
  agentId: string | undefined,
  parsedBrowserWindowId: number | undefined
): Promise<CallToolResult> => {
  const snapshots = await captureBrowserListingSnapshots({
    kind: 'tabs',
    windows: windowsFromTabs(tabs),
    context,
    agentId,
    ...(typeof parsedBrowserWindowId === 'number'
      ? { browserWindowId: parsedBrowserWindowId }
      : {}),
  });
  return applyBrowserListingSnapshots(result, snapshots, 'tabs');
};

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
    if (_args?.includePreviews !== undefined && typeof _args.includePreviews !== 'boolean') {
      throw new Error('includePreviews must be a boolean when provided');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const parsedBrowserWindowId =
      typeof args?.browserWindowId === 'number' && Number.isFinite(args.browserWindowId)
        ? Math.trunc(args.browserWindowId)
        : typeof args?.browserWindowId === 'string' &&
            args.browserWindowId.trim().length > 0 &&
            /^\d+$/.test(args.browserWindowId.trim())
          ? Number(args.browserWindowId.trim())
          : undefined;
    const includeAllWindows = args?.includeAllWindows === true;
    const toJsonText = (payload: Record<string, unknown>): string =>
      JSON.stringify(payload, null, 2);
    const listExtensionTabsDirectly = async (): Promise<
      {
        index: number;
        url: string;
        title: string;
        isActive: boolean;
        tabId?: number;
        windowId?: number;
      }[]
    > => {
      const chromeExtensionService = (this.browserService as any).chromeExtensionService;
      if (!chromeExtensionService || typeof chromeExtensionService.listTabs !== 'function') {
        return [];
      }
      const tabs = await chromeExtensionService.listTabs();
      if (!Array.isArray(tabs)) {
        return [];
      }
      const normalizedTabs = tabs.map((tab: any) => {
        const tabId = normalizeExtensionNumericId(tab?.id);
        const windowId = normalizeExtensionNumericId(tab?.windowId);
        return {
          index:
            typeof tab?.index === 'number' && Number.isFinite(tab.index)
              ? Math.trunc(tab.index)
              : 0,
          url: typeof tab?.url === 'string' ? sanitizeListedTabUrl(tab.url) : '',
          title: typeof tab?.title === 'string' ? tab.title : 'Browser Window',
          isActive: Boolean(tab?.active),
          ...(tabId !== undefined ? { tabId } : {}),
          ...(windowId !== undefined ? { windowId } : {}),
        };
      });
      if (normalizedTabs.some(tab => tab.tabId === undefined)) {
        throw new Error('Chrome extension returned a tab without a stable tab id');
      }
      return normalizedTabs;
    };
    const getAllPagesWithTimeout = async (
      currentSessionId: string,
      timeoutMs: number = 8000
    ): Promise<
      {
        index: number;
        url: string;
        title: string;
        isActive: boolean;
        tabId?: number;
        windowId?: number;
      }[]
    > =>
      await Promise.race([
        this.browserService.getAllPages(currentSessionId, {
          browserWindowId: parsedBrowserWindowId,
          includeAllWindows,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(new Error(`Timed out listing browser tabs for session ${currentSessionId}`)),
            timeoutMs
          )
        ),
      ]);

    let sessionId: string | undefined;
    try {
      const agentId = this.resolveAgentId(args, context);
      // A profile is an explicit target, never a hint for the global Chrome list.
      const profileId =
        typeof args.browserProfileId === 'string' ? args.browserProfileId.trim() : '';
      const profileMode = profileId
        ? await this.browserService.getBrowserProfileSessionMode(profileId)
        : undefined;
      if (profileId && !profileMode) {
        throw new Error(
          'Requested browser profile could not be resolved; refusing default-browser fallback.'
        );
      }
      if (profileId && profileMode !== 'real') {
        const targets = this.browserService
          .getActiveWindowsForSecurityProfile(args.browserProfileId.trim())
          .filter(
            target =>
              target.agentId === agentId &&
              (!args.windowId || target.windowId === String(args.windowId))
          );
        if (targets.length !== 1) {
          throw new Error(
            'Requested browser profile has no unique matching window; use its exact profile session target.'
          );
        }
        const target = targets[0];
        const tabs = (await getAllPagesWithTimeout(target.sessionId)).map(tab => ({
          ...tab,
          url: sanitizeListedTabUrl(tab.url),
        }));
        const payload = {
          action: 'list_tabs',
          success: true,
          sessionId: target.sessionId,
          windowId: target.windowId,
          browserProfileId: args.browserProfileId,
          totalTabs: tabs.length,
          tabs,
        };
        return {
          result: { content: [{ type: 'text', text: toJsonText(payload) }], _meta: payload },
          sessionId: target.sessionId,
          skipAutomaticCapture: true,
        };
      }
      const directExtensionTabs = await listExtensionTabsDirectly();
      if (directExtensionTabs.length > 0) {
        const filteredExtensionTabs =
          typeof parsedBrowserWindowId === 'number'
            ? directExtensionTabs.filter(tab => tab.windowId === parsedBrowserWindowId)
            : directExtensionTabs;
        const activeTabIndex = filteredExtensionTabs.findIndex(tab => tab.isActive);
        const activeTab =
          activeTabIndex >= 0 ? filteredExtensionTabs[activeTabIndex] : filteredExtensionTabs[0];
        const activeWindowId =
          typeof activeTab?.windowId === 'number' ? String(activeTab.windowId) : undefined;
        const activeTabId = activeTab?.tabId;
        const activeSession = await this.browserService.ensureSessionForAgent({
          sessionId: context?.sessionId,
          agentId,
          windowId: activeWindowId,
          tabId: activeTabId,
          browserType: 'chrome',
        });
        sessionId = activeSession.sessionId;
        const resolvedWindowId = activeSession.windowId ?? activeWindowId;
        const resolvedTabId = activeSession.tabId ?? activeTabId;
        const payload: Record<string, unknown> = {
          action: 'list_tabs',
          success: true,
          sessionId,
          windowId: resolvedWindowId,
          includeAllWindows,
          totalTabs: filteredExtensionTabs.length,
          activeTabIndex,
          tabs: filteredExtensionTabs,
          runtime: 'extension-direct',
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
            agentId,
            sessionId,
            windowId: resolvedWindowId,
            action: 'list',
            tabId: resolvedTabId,
            targetTabId:
              typeof resolvedTabId === 'number' ? String(Math.trunc(resolvedTabId)) : undefined,
            tabs: filteredExtensionTabs,
            totalTabs: filteredExtensionTabs.length,
            activeTabIndex,
            ...(typeof parsedBrowserWindowId === 'number'
              ? { browserWindowId: parsedBrowserWindowId }
              : {}),
            includeAllWindows,
            runtime: 'extension-direct',
          },
        };
        return {
          result: args?.includePreviews === true ? await withTabListingSnapshots(
            result,
            filteredExtensionTabs,
            context,
            agentId,
            parsedBrowserWindowId
          ) : result,
          sessionId,
          skipAutomaticCapture: true,
        };
      }
      let windowId: string | undefined;
      try {
        windowId = this.getBrowserTabOrWindowId(args, context);
      } catch (error) {
        const normalizedAction =
          typeof args?.action === 'string' ? args.action.trim().toLowerCase() : undefined;
        if (normalizedAction !== 'list_tabs') {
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
        const directExtensionTabs = await listExtensionTabsDirectly();
        if (directExtensionTabs.length > 0) {
          const activeTabIndex = directExtensionTabs.findIndex(tab => tab.isActive);
          const payload: Record<string, unknown> = {
            action: 'list_tabs',
            success: true,
            sessionId: undefined,
            windowId,
            includeAllWindows,
            totalTabs: directExtensionTabs.length,
            activeTabIndex,
            tabs: directExtensionTabs,
            runtime: 'extension-direct',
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
              sessionId: undefined,
              windowId,
              action: 'list',
              tabs: directExtensionTabs,
              totalTabs: directExtensionTabs.length,
              activeTabIndex,
              ...(typeof parsedBrowserWindowId === 'number'
                ? { browserWindowId: parsedBrowserWindowId }
                : {}),
              includeAllWindows,
              runtime: 'extension-direct',
            },
          };
          return { result, skipAutomaticCapture: true };
        }
        const errorMessage = BACKGROUND_BROWSER_UNAVAILABLE.error;
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: toJsonText({
                action: 'list_tabs',
                success: false,
                error: errorMessage,
                status: BACKGROUND_BROWSER_UNAVAILABLE.status,
                code: BACKGROUND_BROWSER_UNAVAILABLE.code,
                agentId,
                windowId,
              }),
            },
          ],
          isError: true,
          _meta: {
            action: 'list_tabs',
            status: BACKGROUND_BROWSER_UNAVAILABLE.status,
            code: BACKGROUND_BROWSER_UNAVAILABLE.code,
            agentId,
            windowId,
          },
        };
        return { result, skipAutomaticCapture: true };
      }

      let tabs:
        | {
            index: number;
            url: string;
            title: string;
            isActive: boolean;
            tabId?: number;
            windowId?: number;
          }[]
        | undefined;
      try {
        tabs = await getAllPagesWithTimeout(sessionId);
      } catch (error) {
        const directExtensionTabs = await listExtensionTabsDirectly();
        if (directExtensionTabs.length > 0) {
          tabs = directExtensionTabs;
          sessionId = undefined;
        } else {
          throw error;
        }
      }

      if (tabs.length === 0) {
        throw new Error(
          'No addressable Chrome extension tabs are registered; refusing desktop fallback'
        );
      }
      if (tabs.some(tab => typeof tab.tabId !== 'number' || !Number.isFinite(tab.tabId))) {
        throw new Error(
          'Chrome extension tab identity is unavailable; refusing unaddressable desktop fallback'
        );
      }

      tabs = tabs.map(tab => ({
        ...tab,
        url: sanitizeListedTabUrl(tab.url),
      }));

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
        result: args?.includePreviews === true ? await withTabListingSnapshots(
          result,
          tabs,
          context,
          agentId,
          parsedBrowserWindowId
        ) : result,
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
