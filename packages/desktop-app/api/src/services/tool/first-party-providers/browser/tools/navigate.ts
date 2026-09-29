import { CallToolResult, EntityMemory } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import {
  type BrowserSecurityOptions,
  BrowserService,
} from '../../../../core/browser/browser-automation-service';
import * as websiteMemoryService from '../../../../memory/website-memory-service';
import { BrowserProfileService } from '../../../../profile/browser-profile-service';
import {
  getBrowserAppIcon,
  getBrowserBundleId,
  type SupportedBrowserType,
} from '../../../../core/browser/desktop-automation-browser-provider';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseBrowserTool, BrowserToolRunResult, extractReasonFromArgs } from '../base-browser-tool';
import {
  BACKGROUND_BROWSER_UNAVAILABLE,
  isBackgroundBrowserUnavailable,
} from '../browser-unavailable';
import type { BrowserNavigationResult } from '../../../../core/browser/playwright-browser-provider';

export type NavigateRuntime = 'chrome' | 'electron-automation';

const ELECTRON_AUTOMATION_RUNTIME_ALIASES = new Set(['electron-automation', 'electron_automation']);

const hasNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const canonicalUrl = (url: string): string => {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
};

export const awaitNavigationCommit = async (
  result: BrowserNavigationResult,
  previousUrl: string | undefined,
  requestedUrl: string,
  readPageInfo: () => Promise<{ url?: string; title?: string; timeOrigin?: number }>,
  timeoutMs: number,
  previousTimeOrigin?: number
): Promise<BrowserNavigationResult> => {
  if (
    !previousUrl ||
    !result.url ||
    canonicalUrl(previousUrl) !== canonicalUrl(result.url) ||
    (canonicalUrl(previousUrl) === canonicalUrl(requestedUrl) && previousTimeOrigin === undefined)
  ) {
    return result;
  }

  const deadline = Date.now() + timeoutMs;
  do {
    const pageInfo = await readPageInfo();
    if (
      pageInfo.url &&
      (canonicalUrl(pageInfo.url) !== canonicalUrl(previousUrl) ||
        (previousTimeOrigin !== undefined &&
          Number.isFinite(pageInfo.timeOrigin) &&
          pageInfo.timeOrigin !== previousTimeOrigin))
    ) {
      return { ...result, url: pageInfo.url, title: pageInfo.title ?? '' };
    }
    if (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  } while (Date.now() < deadline);

  throw new Error('The browser did not commit navigation to the requested page');
};

export const awaitNavigationPaint = async (
  destinationUrl: string,
  readDocument: () => Promise<{ success: boolean; returnValue?: unknown }>,
  timeoutMs: number,
  allowRedirect = false
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let readyUrl: string | undefined;
  do {
    const result = await readDocument();
    const documentState = result.returnValue as
      | { url?: unknown; readyState?: unknown; hasContent?: unknown }
      | undefined;
    if (
      result.success &&
      documentState &&
      typeof documentState.url === 'string' &&
      (allowRedirect || canonicalUrl(documentState.url) === canonicalUrl(destinationUrl)) &&
      (documentState.readyState === 'interactive' || documentState.readyState === 'complete') &&
      documentState.hasContent === true
    ) {
      if (readyUrl === documentState.url) {
        return;
      }
      readyUrl = documentState.url;
      await new Promise(resolve => setTimeout(resolve, 250));
    } else {
      readyUrl = undefined;
    }
    if (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  } while (Date.now() < deadline);

  throw new Error('The destination page was not ready for a browser capture');
};

const hasProfileOriginRestrictions = (allowedOrigins: unknown): boolean =>
  Array.isArray(allowedOrigins) &&
  allowedOrigins.some(origin => typeof origin === 'string' && origin.trim().length > 0);

const resolveProfileForkPreference = (
  browserProfile: Awaited<ReturnType<BrowserProfileService['getProfile']>>
): boolean | undefined => {
  const mode = browserProfile?.settings?.sessionOptions?.mode;
  if (mode === 'reusable-sandbox') {
    return false;
  }
  if (mode === 'real') {
    return undefined;
  }
  return true;
};

const isUrlAllowedByProfile = (url: string, allowedOrigins: unknown): boolean => {
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length === 0) {
    return true;
  }

  try {
    const requestUrl = new URL(url);
    const requestOrigin = `${requestUrl.protocol}//${requestUrl.hostname}${requestUrl.port ? ':' + requestUrl.port : ''}`;
    const canonicalUrl = requestUrl.toString();

    return allowedOrigins.some(originPattern => {
      if (typeof originPattern !== 'string') {
        return false;
      }
      const trimmedPattern = originPattern.trim();
      if (!trimmedPattern) {
        return false;
      }

      if (trimmedPattern.includes('*')) {
        const regexPattern = trimmedPattern.replace(/\./g, '\\.').replace(/\*/g, '.*');
        const regex = new RegExp(`^${regexPattern}$`);
        return regex.test(requestOrigin) || regex.test(url) || regex.test(canonicalUrl);
      }

      return (
        requestOrigin === trimmedPattern ||
        url.startsWith(trimmedPattern) ||
        canonicalUrl.startsWith(trimmedPattern)
      );
    });
  } catch {
    return false;
  }
};

export const isElectronAutomationDiagnosticUrl = (value: unknown): boolean => {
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

export const isLegacyElectronAutomationWindowId = (windowId: unknown): boolean => {
  if (!hasNonEmptyString(windowId)) {
    return false;
  }
  const normalized = windowId.trim().toLowerCase();
  return normalized.startsWith('electron-automation') || normalized.startsWith('aglit-self');
};

export const resolveNavigateRuntime = (
  args: Record<string, unknown>,
  _windowId?: string
): NavigateRuntime => {
  const rawRuntime = hasNonEmptyString(args.runtime) ? args.runtime.trim().toLowerCase() : '';
  if (rawRuntime.length === 0) {
    return 'chrome';
  }
  if (rawRuntime === 'chrome') {
    return 'chrome';
  }
  if (ELECTRON_AUTOMATION_RUNTIME_ALIASES.has(rawRuntime)) {
    return 'electron-automation';
  }
  throw new Error('runtime must be "chrome" or "electron-automation"');
};
/**
 * Navigate tool - navigates to a URL and captures page data
 */
@singleton()
export class NavigateTool extends BaseBrowserTool {
  constructor(
    @inject('BrowserService') browserService: BrowserService,
    @inject('BrowserProfileService') private readonly browserProfileService: BrowserProfileService
  ) {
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
    if (!hasUrl) {
      throw new Error('url parameter is required');
    }

    if (hasUrl) {
      try {
        void new URL(args.url);
      } catch {
        throw new Error('url must be a valid URL');
      }
    }

    const explicitTabId = this.getTabId({ tabId: args?.tabId }, undefined, {
      includeWindowFallback: false,
    });
    if (args.tabId !== undefined && explicitTabId === undefined) {
      throw new Error('tabId must be a number');
    }
    if (runtime === 'electron-automation') {
      if (!windowId) {
        throw new Error('windowId is required for runtime "electron-automation"');
      }
      if (isLegacyElectronAutomationWindowId(windowId)) {
        throw new Error('windowId must be the real OS window id for runtime "electron-automation"');
      }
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

    const explicitWindowIdProvided =
      (typeof args.windowId === 'string' && args.windowId.trim().length > 0) ||
      typeof args.windowId === 'number';
    const windowId = explicitWindowIdProvided
      ? typeof args.windowId === 'string'
        ? args.windowId.trim()
        : String(args.windowId)
      : undefined;
    const tabId = this.getTabId({ tabId: args?.tabId }, undefined, {
      includeWindowFallback: false,
    });
    const explicitTabIdProvided = tabId !== undefined;
    const explicitBrowserTargetProvided = explicitTabIdProvided;
    // Treat a tabId as the only explicit "reuse this exact tab" signal.
    // A lone windowId still defaults to opening a new tab to avoid clobbering an existing tab.
    const shouldDefaultToOpenInNewTab = !explicitTabIdProvided;
    const contextSessionIdRaw =
      typeof context?.sessionId === 'string' ? context.sessionId.trim() : undefined;
    const contextSessionId =
      contextSessionIdRaw && contextSessionIdRaw !== 'hidden' ? contextSessionIdRaw : undefined;
    const sessionLookupTarget = windowId;
    let sessionId = this.browserService.resolveSessionIdForAgent(
      agentId,
      contextSessionId,
      sessionLookupTarget
    );
    if (!sessionId && !explicitBrowserTargetProvided && contextSessionId) {
      sessionId = contextSessionId;
    }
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
    const runtimeExplicitlyRequested = hasNonEmptyString(args.runtime);
    const browserProfileId =
      typeof args.browserProfileId === 'string' && args.browserProfileId.trim().length > 0
        ? args.browserProfileId.trim()
        : undefined;

    const browserProfile = browserProfileId
      ? await this.browserProfileService.getProfile(browserProfileId)
      : null;
    const allowedOrigins = browserProfile?.settings?.securitySettings?.allowedOrigins;
    const hasRestrictions = hasProfileOriginRestrictions(allowedOrigins);

    if (runtimeExplicitlyRequested && runtime === 'chrome' && browserProfileId) {
      if (hasRestrictions) {
        const result: CallToolResult = {
          content: [
            {
              type: 'text',
              text:
                `Navigation rejected: runtime "chrome" is broader than browser profile ` +
                `"${browserProfileId}" restrictions. Remove the runtime override or use the profile default runtime.`,
            },
          ],
          isError: true,
          _meta: {
            action: 'navigate',
            sessionId,
            windowId,
            agentId,
            browserProfileId,
            runtime,
            reason: 'runtime_permission_escalation',
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }
    }

    if (browserProfileId && hasRestrictions && !isUrlAllowedByProfile(args.url, allowedOrigins)) {
      const result: CallToolResult = {
        content: [
          {
            type: 'text',
            text:
              `Navigation rejected: "${args.url}" is outside browser profile ` +
              `"${browserProfileId}" allowed origins.`,
          },
        ],
        isError: true,
        _meta: {
          action: 'navigate',
          sessionId,
          windowId,
          agentId,
          browserProfileId,
          runtime,
          reason: 'origin_not_allowed',
        },
      };
      return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
    }

    const navigationOptions: BrowserSecurityOptions = {
      browserProfileId,
      displayNumber: args.displayNumber,
      timeoutMs,
      runtime,
      forkProfile: resolveProfileForkPreference(browserProfile),
      initialCookies: Array.isArray(args.initialCookies) ? args.initialCookies : undefined,
      browserType: args.browserType, // Pass through for desktop automation
      tabId,
      openInNewTab: shouldDefaultToOpenInNewTab,
      openInBackground,
      startInFocus: !openInBackground,
      suppressControlIndicator:
        context?.suppressControlIndicator === true || context?.isRemoteSession === true,
    };

    try {
      // Read the requested tab, not whichever tab was last attached to this session.
      // A reset URL may redirect back to the same address with a new document.
      const readTargetPageInfo = async (targetWindowId: string, targetTabId: number) => {
        const result = await this.browserService.executeJavaScript(
          targetWindowId,
          'return { url: location.href, title: document.title, timeOrigin: performance.timeOrigin }',
          { tabId: targetTabId, timeoutMs: 2000 }
        );
        const value = result.returnValue;
        if (!result.success || !value || typeof value !== 'object') return {};
        const state = value as Record<string, unknown>;
        return {
          ...(typeof state.url === 'string' ? { url: state.url } : {}),
          ...(typeof state.title === 'string' ? { title: state.title } : {}),
          ...(typeof state.timeOrigin === 'number' &&
          Number.isFinite(state.timeOrigin) &&
          state.timeOrigin > 0
            ? { timeOrigin: state.timeOrigin }
            : {}),
        };
      };
      const previousPage =
        runtime === 'chrome' && tabId !== undefined && windowId
          ? await readTargetPageInfo(windowId, tabId).catch(() => undefined)
          : undefined;
      const previousUrl = previousPage?.url;
      let navigationResult: BrowserNavigationResult = await this.browserService.navigateToUrl(
        sessionId,
        windowId,
        args.url,
        navigationOptions,
        agentId
      );

      if (!navigationResult.success) {
        const backgroundUnavailable =
          openInBackground && isBackgroundBrowserUnavailable(navigationResult.error);
        const failureMessage = backgroundUnavailable
          ? BACKGROUND_BROWSER_UNAVAILABLE.error
          : (navigationResult.error ??
            'Navigation failed. Please verify the URL or try again with a new session.');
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
            ...(backgroundUnavailable ? BACKGROUND_BROWSER_UNAVAILABLE : {}),
            sessionId,
            windowId,
            agentId,
          },
        };
        return { result, sessionId, captureUrl: args.url, skipAutomaticCapture: true };
      }

      const resolvedSessionId = navigationResult.sessionId || sessionId;
      if (runtime === 'chrome' && tabId !== undefined) {
        navigationResult = await awaitNavigationCommit(
          navigationResult,
          previousUrl,
          args.url,
          () =>
            readTargetPageInfo(
              navigationResult.windowId || windowId!,
              navigationResult.tabId ?? tabId
            ),
          Math.min(timeoutMs, 10000),
          previousPage?.timeOrigin
        );
      }
      const resolvedNavigationTabId =
        typeof navigationResult.tabId === 'number' && Number.isFinite(navigationResult.tabId)
          ? Math.trunc(navigationResult.tabId)
          : undefined;
      const resolvedBrowserId =
        typeof navigationResult.windowId === 'string' && navigationResult.windowId.trim().length > 0
          ? navigationResult.windowId.trim()
          : windowId;
      const resolvedTabId = resolvedNavigationTabId ?? tabId;

      if (
        runtime === 'chrome' &&
        resolvedTabId !== undefined &&
        resolvedBrowserId &&
        (!previousUrl || canonicalUrl(previousUrl) !== canonicalUrl(args.url)) &&
        navigationResult.url
      ) {
        await awaitNavigationPaint(
          navigationResult.url,
          () =>
            this.browserService.executeJavaScript(
              resolvedBrowserId,
              'return { url: location.href, readyState: document.readyState, hasContent: Boolean(document.body?.innerText?.trim() || document.body?.querySelector("img, svg, canvas, video, iframe")) }',
              { tabId: resolvedTabId, timeoutMs: 2000 }
            ),
          Math.min(timeoutMs, 10000),
          tabId === undefined
        );
      }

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
      const routingParts: string[] = [];
      if (resolvedTabId !== undefined && resolvedTabId !== null && String(resolvedTabId).trim()) {
        routingParts.push(`tabId=${String(resolvedTabId)}`);
      }
      if (displayWindowId) {
        routingParts.push(`windowId=${displayWindowId}`);
      }
      const routingSuffix = routingParts.length > 0 ? ` (${routingParts.join(', ')})` : '';
      const redirected =
        Boolean(navigationResult.url) &&
        canonicalUrl(navigationResult.url!) !== canonicalUrl(args.url);
      const navigationSummary =
        navigationResult.url && navigationResult.url.trim().length > 0
          ? `${redirected ? `Redirected from ${args.url} to` : 'Navigated to'} ${navigationResult.url}${routingSuffix}`
          : `Navigation completed.${routingSuffix}`;
      const structuredResponse = {
        success: navigationResult.success,
        sessionId: resolvedSessionId,
        ...(typeof resolvedTabId === 'number' ? { tabId: String(resolvedTabId) } : {}),
        ...(displayWindowId ? { windowId: displayWindowId } : {}),
        runtime,
        requestedUrl: args.url,
        redirected,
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
      const appIcon =
        runtime === 'electron-automation' ? undefined : getBrowserAppIcon(browserType);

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
          appIcon,
          ...(resolvedBrowserId ? { windowId: resolvedBrowserId } : {}),
          ...(typeof resolvedTabId === 'number' ? { tabId: resolvedTabId } : {}),
          ...(typeof navigationResult.title === 'string' && navigationResult.title.trim().length > 0
            ? { tabName: navigationResult.title.trim() }
            : {}),
          url: navigationResult.url,
          requestedUrl: args.url,
          redirected,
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
