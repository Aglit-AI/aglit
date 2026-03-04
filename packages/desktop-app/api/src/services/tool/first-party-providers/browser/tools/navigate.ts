import { CallToolResult, EntityMemory } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import {
  type BrowserSecurityOptions,
  BrowserService,
} from '../../../../core/browser/browser-automation-service';
import * as websiteMemoryService from '../../../../memory/website-memory-service';
import {
  getBrowserBundleId,
  type SupportedBrowserType,
} from '../../../../core/browser/desktop-automation-browser-provider';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import type { BrowserNavigationResult } from '../../../../core/browser/playwright-browser-provider';

export type NavigateRuntime = 'chrome' | 'electron-automation';

const ELECTRON_AUTOMATION_RUNTIME_ALIASES = new Set([
  'electron-automation',
  'electron_automation',
  'aglit-self',
]);

const hasNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isBlankAttachUrl = (value: unknown): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'about:blank';
};

const isElectronAutomationDiagnosticUrl = (value: unknown): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'http:' && protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const isLocalHost = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (!isLocalHost) {
      return false;
    }
    const pathname = parsed.pathname.toLowerCase();
    return (
      pathname === '/json' ||
      pathname === '/json/version' ||
      pathname.startsWith('/json/') ||
      pathname.startsWith('/devtools')
    );
  } catch {
    return false;
  }
};

export const isElectronAutomationWindowId = (windowId: unknown): boolean => {
  if (!hasNonEmptyString(windowId)) {
    return false;
  }
  const normalized = windowId.trim().toLowerCase();
  return normalized.startsWith('electron-automation') || normalized.startsWith('aglit-self');
};

export const resolveNavigateRuntime = (
  args: Record<string, unknown>,
  windowId?: string
): NavigateRuntime => {
  const rawRuntime = hasNonEmptyString(args.runtime) ? args.runtime.trim().toLowerCase() : '';
  if (rawRuntime.length === 0) {
    return isElectronAutomationWindowId(windowId) ? 'electron-automation' : 'chrome';
  }
  if (rawRuntime === 'chrome') {
    return 'chrome';
  }
  if (ELECTRON_AUTOMATION_RUNTIME_ALIASES.has(rawRuntime)) {
    return 'electron-automation';
  }
  throw new Error('runtime must be "chrome", "electron-automation", or legacy alias "aglit-self"');
};

export const resolveElectronAutomationAppId = (
  args: Record<string, unknown>,
  windowId?: string
): string | undefined => {
  const explicit =
    hasNonEmptyString(args.electronAutomationAppId) && args.electronAutomationAppId.trim()
      ? args.electronAutomationAppId.trim()
      : hasNonEmptyString(args.selfAutomationAppId) && args.selfAutomationAppId.trim()
        ? args.selfAutomationAppId.trim()
        : undefined;

  if (explicit) {
    return explicit;
  }
  if (hasNonEmptyString(windowId)) {
    const parts = windowId.split(':');
    if (parts.length > 1) {
      const suffix = parts.slice(1).join(':').trim();
      if (suffix.length > 0) {
        return suffix;
      }
    }
  }
  return undefined;
};
/**
 * Navigate tool - navigates to a URL and captures page data
 */
@singleton()
export class NavigateTool extends BaseBrowserTool {
  constructor(@inject('BrowserService') browserService: BrowserService) {
    super(browserService);
  }

  get id(): string {
    return 'p1_browser_navigate';
  }

  get name(): string {
    return 'p1_browser_navigate';
  }

  get shortDescription(): string {
    return 'Navigate to websites and collect traces';
  }

  get categories(): string[] {
    return ['Browser', 'Automation', 'Web'];
  }

  get providerId(): string {
    return 'system';
  }

  validateArgs(args: any): void {
    const windowId =
      typeof args?.windowId === 'string'
        ? args.windowId
        : typeof args?.windowId === 'number'
          ? String(args.windowId)
          : undefined;
    const runtime = resolveNavigateRuntime(args, windowId);
    const hasUrl = hasNonEmptyString(args.url);
    if (!hasUrl && runtime !== 'electron-automation') {
      throw new Error('url parameter is required');
    }

    if (hasUrl) {
      try {
        void new URL(args.url);
      } catch {
        throw new Error('url must be a valid URL');
      }
    }

    if (args.tabId !== undefined && this.getTabId(args) === undefined) {
      throw new Error('tabId must be a number');
    }
  }

  protected async executeWithBrowser(
    args: any,
    context?: ToolExecutionContext
  ): Promise<BrowserToolRunResult> {
    const agentId = args.agentId || context?.agentId;
    if (!agentId) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: 'Agent ID is required for browser session management',
          },
        ],
        isError: true,
      };
      return { result, skipAutomaticCapture: true };
    }

    const windowId =
      typeof args.windowId === 'string' && args.windowId.trim().length > 0
        ? args.windowId.trim()
        : typeof args.windowId === 'number'
          ? String(args.windowId)
          : context?.windowId && context.windowId.trim().length > 0
            ? context.windowId.trim()
            : undefined;
    const tabId = this.getTabId(args);
    const contextSessionId = context?.sessionId;
    const isTaskSession =
      typeof contextSessionId === 'string' && contextSessionId.startsWith('task-');
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      contextSessionId,
      windowId
    );
    if (!sessionId) {
      sessionId = this.browserService.generateSessionId();
    }

    const timeoutCap = BrowserService.DEFAULT_NAVIGATION_TIMEOUT_MS;
    const timeoutMs =
      typeof args.timeout_ms === 'number'
        ? Math.max(1000, Math.min(args.timeout_ms, timeoutCap))
        : timeoutCap;
    const explicitOpenInBackground =
      args.openInBackground === true || args.background === true || args.active === false;
    const explicitForegroundPreference =
      args.openInBackground === false || args.background === false || args.active === true;
    const openInBackground = explicitOpenInBackground
      ? true
      : explicitForegroundPreference
        ? false
        : true;
    const runtime = resolveNavigateRuntime(args, windowId);
    const electronAutomationAppId = resolveElectronAutomationAppId(args, windowId);
    const hasNavigationUrl = hasNonEmptyString(args.url);
    const diagnosticAttachUrlRequested =
      runtime === 'electron-automation' &&
      hasNavigationUrl &&
      isElectronAutomationDiagnosticUrl(args.url);
    const attachOnlyElectronAutomation =
      runtime === 'electron-automation' &&
      (!hasNavigationUrl || isBlankAttachUrl(args.url) || diagnosticAttachUrlRequested);
    const preferredElectronWindowId =
      runtime === 'electron-automation'
        ? windowId || `electron-automation:${electronAutomationAppId ?? 'default'}`
        : undefined;

    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId: args.browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime,
      forkProfile: true,
      initialCookies: Array.isArray(args.initialCookies) ? args.initialCookies : undefined,
      browserType: args.browserType, // Pass through for desktop automation
      // For scheduled/autopilot task sessions, ignore caller-provided forcePlaywright to
      // avoid bypassing extension/desktop routing and causing backend thrash.
      forcePlaywright:
        runtime === 'electron-automation'
          ? true
          : isTaskSession
            ? false
            : Boolean(args.forcePlaywright),
      electronAutomationAppId,
      selfAutomationAppId: hasNonEmptyString(args.selfAutomationAppId)
        ? args.selfAutomationAppId
        : undefined,
      tabId,
      openInNewTab:
        args.__aglitOpenInNewTab === true &&
        args.__aglitBrowserTargetProvided === false &&
        tabId === undefined,
      openInBackground,
    };

    try {
      const navigationResult: BrowserNavigationResult = attachOnlyElectronAutomation
        ? await (async () => {
            const attachedSession = await this.browserService.getOrCreateSession(
              sessionId,
              navigationOptions,
              agentId,
              windowId
            );
            let url = '';
            let title = '';
            try {
              url = attachedSession.page.url();
            } catch {
              url = '';
            }
            try {
              title = await attachedSession.page.title();
            } catch {
              title = '';
            }
            if (isElectronAutomationDiagnosticUrl(url)) {
              return {
                success: false,
                sessionId: attachedSession.sessionId,
                windowId: preferredElectronWindowId || attachedSession.windowId,
                url,
                title,
                error:
                  `Electron automation attached to CDP diagnostics endpoint (${url}) instead of the app UI. ` +
                  'Attach without /json/version and ensure the app window is open.',
              };
            }
            return {
              success: true,
              sessionId: attachedSession.sessionId,
              windowId: preferredElectronWindowId || attachedSession.windowId,
              url,
              title,
              error: undefined,
            };
          })()
        : await this.browserService.navigateToUrl(
            sessionId,
            windowId,
            args.url,
            navigationOptions,
            agentId
          );

      if (!navigationResult.success) {
        const failureMessage =
          navigationResult.error ??
          'Navigation failed. Please verify the URL or try again with a new session.';
        console.error(`❌ [Navigate] Navigation error: ${failureMessage}`);
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text: `Navigation failed: ${failureMessage}`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate',
            sessionId,
            windowId,
            agentId,
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }

      const resolvedSessionId = navigationResult.sessionId || sessionId;
      const resolvedBrowserId =
        runtime === 'electron-automation' && preferredElectronWindowId
          ? preferredElectronWindowId
          : typeof navigationResult.windowId === 'string' &&
              navigationResult.windowId.trim().length > 0
            ? navigationResult.windowId.trim()
            : windowId;

      // If we reused an existing window, avoid forcing focus/activation
      const usedExistingWindow = Boolean(windowId);
      if (usedExistingWindow && navigationResult.success && navigationResult.windowId) {
        // No-op hook: kept for future use if we need to track backgrounded sessions.
      }
      if (context && resolvedBrowserId) {
        (context as ToolExecutionContext).windowId = resolvedBrowserId;
      }
      const { metadata, preview: metadataPreview } =
        await this.browserService.getLightweightMetadata(resolvedSessionId, {
          url: navigationResult.url,
          title: navigationResult.title,
          agentId,
          windowId: resolvedBrowserId,
        });

      const metadataRecord = metadata as unknown as Record<string, unknown>;
      if (resolvedBrowserId) {
        metadataRecord.windowId = resolvedBrowserId;
      }

      const stats = metadata.sessionStats;
      const consoleErrorCount =
        metadata.pageOverview?.activity?.consoleLogs?.filter((log: any) => log.type === 'error')
          .length || 0;

      const initiatedByUser = args?.initiatedBy === 'user';
      if (initiatedByUser) {
        metadata.source = 'user';
      } else if (!metadata.source) {
        metadata.source = 'automation';
      }

      const reasonText = extractReasonFromArgs(args, '') || null;

      const summary = this.buildBrowserActionSummary({
        actionLabel: 'Navigate',
        windowId: resolvedBrowserId,
        metadata,
        url: navigationResult.url,
        title: navigationResult.title,
        metadataPreview,
        reasonText,
        detailLines: [
          `Console logs captured: ${stats.consoleLogs}`,
          `Console errors observed: ${consoleErrorCount}`,
        ],
      });

      const summaryMessage = summary.message;

      const resolveSharedPath = (...candidates: (string | undefined | null)[]) => {
        for (const candidate of candidates) {
          if (typeof candidate !== 'string') {
            continue;
          }
          const trimmed = candidate.trim();
          if (!trimmed) {
            continue;
          }
          if (trimmed.startsWith('~/.aglit-ai')) {
            return trimmed;
          }
          const shared = this.browserService.toSharedPath(trimmed);
          if (shared) {
            return shared;
          }
        }
        return undefined;
      };

      const capturePaths = metadata.paths?.capture;
      const sessionPaths = metadata.paths?.session;

      const capturePath =
        summary.resources.capture ||
        resolveSharedPath(
          (metadata.capturePath as string | undefined) ?? undefined,
          capturePaths?.capturePath,
          sessionPaths?.sessionPath
        );

      const traceZipPath =
        summary.resources.trace ||
        resolveSharedPath(
          (metadata.traceZipPath as string | undefined) ?? undefined,
          capturePaths?.traceZipPath
        );

      const consoleLogsPath =
        summary.resources.consoleLogs ||
        resolveSharedPath(
          capturePaths?.consoleLogsPath,
          metadata.consoleLogsPath,
          sessionPaths?.consoleLogsPath
        );

      const pageHtmlPath =
        summary.resources.pageHtml ||
        resolveSharedPath(capturePaths?.indexHtmlPath, sessionPaths?.pageHtmlPath);

      const networkRequestsPath =
        summary.resources.networkRequests ||
        resolveSharedPath(
          capturePaths?.networkRequestsPath,
          metadata.networkRequestsPath,
          sessionPaths?.networkRequestsPath
        );

      const artifactLines = [
        `• capturePath: ${capturePath ?? 'Unavailable (capture not recorded)'}`,
        `• traceZipPath: ${traceZipPath ?? 'Unavailable (trace not captured)'}`,
        `• pageHtmlPath: ${
          pageHtmlPath
            ? `${pageHtmlPath} (use p1_file view/search to inspect layout)`
            : 'Unavailable (page HTML not captured)'
        }`,
        `• consoleLogsPath: ${consoleLogsPath ?? 'Unavailable (console logs not captured)'}`,
        `• networkRequestsPath: ${networkRequestsPath ?? 'Unavailable (network logs unavailable)'}`,
      ];
      const artifactText = ['**Captured Artifacts**', ...artifactLines].join('\n');
      const navigationSummary = attachOnlyElectronAutomation
        ? `Attached to electron automation target "${electronAutomationAppId ?? 'default'}".`
        : navigationResult.url && navigationResult.url.trim().length > 0
          ? `Navigated to ${navigationResult.url}`
          : 'Navigation completed.';

      // Build toolReason: prefer explicit reason, otherwise show URL
      const toolReason = reasonText
        ? reasonText
        : navigationResult.url
          ? `Navigate: ${navigationResult.url}`
          : 'Navigate';

      // Fetch website memories for this agent (keyed by domain + path)
      let websiteMemories: EntityMemory[] = [];
      if (navigationResult.url && agentId) {
        try {
          const urlKey = websiteMemoryService.extractUrlKey(navigationResult.url);
          websiteMemories = await websiteMemoryService.getWebsiteMemories(agentId, urlKey);
        } catch (error) {
          console.warn('[NavigateTool] Failed to fetch website memories:', error);
        }
      }

      const displayWindowId = this.normalizeWindowIdForDisplay(resolvedBrowserId);
      const structuredResponse = {
        success: navigationResult.success,
        sessionId: resolvedSessionId,
        ...(displayWindowId ? { windowId: displayWindowId } : {}),
        runtime,
        ...(runtime === 'electron-automation'
          ? { electronAutomationAppId: electronAutomationAppId ?? 'default' }
          : {}),
        url: navigationResult.url ?? null,
        title: navigationResult.title ?? null,
        capturePath: capturePath ?? null,
        traceZipPath: traceZipPath ?? null,
        pageHtmlPath: pageHtmlPath ?? null,
        consoleLogsPath: consoleLogsPath ?? null,
        networkRequestsPath: networkRequestsPath ?? null,
        memories: websiteMemories.length > 0 ? websiteMemories : undefined,
      };
      const structuredResponseText = JSON.stringify(structuredResponse, null, 2);

      // Get the browser's bundle ID for stream identification (headed browser only).
      const browserType = (args.browserType as SupportedBrowserType) || 'chrome';
      const appId = runtime === 'electron-automation' ? undefined : getBrowserBundleId(browserType);

      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: navigationSummary,
          },
          {
            type: 'text',
            text: summaryMessage,
          },
          {
            type: 'text',
            text: artifactText,
          },
          {
            type: 'text',
            text: structuredResponseText,
          },
        ],
        isError: false,
        _meta: {
          action: 'navigate',
          appId,
          windowId: resolvedBrowserId,
          url: navigationResult.url,
          title: navigationResult.title,
          toolReason,
          resources: summary.resources,
        },
      };

      return {
        result,
        sessionId: resolvedSessionId,
        captureUrl: navigationResult.url,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text: `Navigation failed: ${errorMessage}`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate',
          sessionId,
          windowId,
          agentId,
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }
  }
}
