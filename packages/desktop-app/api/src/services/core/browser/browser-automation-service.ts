import type { LiveStreamController, VisualFrame } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { container, inject, singleton } from 'tsyringe';

import { BrowserProfileService } from '../../profile/browser-profile-service';
import { MANAGED_BROWSER_PROFILE_DEFINITIONS } from '../../profile/defaults/browser-profile-defaults';
import { AgentManagementService } from '../../agent/agent-management-service';
import { FileStorageManager } from '../file-storage-manager';
import { SessionManager } from '../session-manager';
import { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import { WindowManagementService } from '../window';
import {
  BrowserProviderJavaScriptResult,
  BrowserProviderJavaScriptOptions,
  BrowserProviderNavigateOptions,
  BrowserProviderNavigationResult,
  BrowserProviderPageInfo,
  BrowserProviderScreenshotOptions,
  BrowserProviderScreenshotResult,
  selectBrowserProvider,
} from './browser-provider-interface';
import { ChromeExtensionService } from './chrome-extension-service';
import { getBrowserAppIcon } from './browser-app-icons';
import { DesktopAutomationBrowserProvider } from './desktop-automation-browser-provider';
import { SafariExtensionBridgeService } from './safari-extension-bridge-service';
import {
  BrowserConsoleLogSnapshot,
  BrowserNavigationResult,
  BrowserSecurityOptions,
  BrowserSession,
  BrowserSessionPathDetails,
  BrowserToolMetadata,
  ConsoleLogEntry,
  PlaywrightBrowserProvider,
} from './playwright-browser-provider';
import {
  CdpBrowserAutomationService,
  type CdpDispatchKeyEventParams,
} from './cdp-browser-automation-service';
import { ensureFinalExpressionReturns, wrapBrowserScript } from './javascript-expression-utils';

interface DesktopSessionRecord {
  agentId: string;
  sessionId: string;
  windowId: string;
  browserProfileId?: string;
}

interface ExtensionSessionRecord {
  agentId: string;
  sessionId: string;
  // Logical stream/session target. Keep this tab-scoped when possible instead of
  // collapsing it to Chrome's browser-window id, otherwise every tab in that
  // browser window can look "controlled".
  windowId: string;
  browserType: 'chrome' | 'safari';
  browserProfileId?: string;
  tabId?: number;
  browserWindowId?: number;
  suppressControlIndicator?: boolean;
}

interface ExtensionControllerMetadata {
  agentId?: string;
  agentName?: string;
  agentDisplayName?: string;
  controllerName?: string;
  suppressControlIndicator?: boolean;
}

interface WebsiteStreamIdentity {
  displayName: string;
  host: string;
}

interface StandardBrowserSiteMetadata {
  siteName?: string;
  faviconUrl?: string;
}

type BrowserRuntimeVariant = 'playwright' | 'desktop' | 'extension';
type ExtensionBrowserType = 'chrome' | 'safari';
type BrowserProfileSessionModeDefinition = 'real' | 'ephemeral-sandbox' | 'reusable-sandbox';
const BROWSER_PROFILE_SESSION_MODE_SET = new Set<BrowserProfileSessionModeDefinition>([
  'real',
  'ephemeral-sandbox',
  'reusable-sandbox',
]);
const MANAGED_BROWSER_PROFILE_SESSION_MODES = new Map<string, string | undefined>(
  MANAGED_BROWSER_PROFILE_DEFINITIONS.map(definition => [
    definition.id,
    definition.settings?.sessionOptions?.mode,
  ])
);

const COMMON_SECOND_LEVEL_DOMAINS = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);

const isIpv4Host = (host: string): boolean => /^(\d{1,3}\.){3}\d{1,3}$/.test(host);

const isIpv6Host = (host: string): boolean => host.includes(':');

const resolveWebsiteHostFromUrl = (value: string): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsedUrl = new URL(trimmed);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null;
    }
    const hostname = parsedUrl.hostname.trim().toLowerCase();
    return hostname.length > 0 ? hostname : null;
  } catch {
    return null;
  }
};

const resolveWebsiteTokenFromHost = (host: string): string => {
  const normalizedHost = host.replace(/^(www|m)\./, '');
  if (
    normalizedHost === 'localhost' ||
    isIpv4Host(normalizedHost) ||
    isIpv6Host(normalizedHost) ||
    !normalizedHost.includes('.')
  ) {
    return normalizedHost;
  }

  const parts = normalizedHost.split('.').filter(Boolean);
  if (parts.length <= 1) {
    return parts[0] ?? normalizedHost;
  }

  const secondLevel = parts[parts.length - 2] ?? '';
  const useThirdLevel = parts.length >= 3 && COMMON_SECOND_LEVEL_DOMAINS.has(secondLevel);
  if (useThirdLevel) {
    return parts[parts.length - 3] ?? secondLevel;
  }
  return secondLevel;
};

const formatWebsiteDisplayName = (token: string): string => {
  const normalized = token.replace(/[_-]+/g, ' ').trim();
  if (!normalized) {
    return 'Browser';
  }
  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
};

const resolveWebsiteIdentityFromUrl = (value: string): WebsiteStreamIdentity | null => {
  const host = resolveWebsiteHostFromUrl(value);
  if (!host) {
    return null;
  }
  return {
    host,
    displayName: formatWebsiteDisplayName(resolveWebsiteTokenFromHost(host)),
  };
};

const normalizePresentationLabel = (value: string): string =>
  value
    .replace(/[^a-z0-9]+/gi, '')
    .trim()
    .toLowerCase();

interface BrowserAutomationHmrState {
  desktopSessions: Map<string, DesktopSessionRecord>;
  desktopSessionsByWindowId: Map<string, string>;
  extensionSessions: Map<string, ExtensionSessionRecord>;
  extensionSessionsByTabId: Map<string, string>;
  extensionSessionsByWindowId?: Map<string, string>;
}

const BROWSER_AUTOMATION_HMR_KEY = '__aglit_browser_automation_hmr_state__';
const browserAutomationGlobal = globalThis as unknown as {
  [BROWSER_AUTOMATION_HMR_KEY]?: BrowserAutomationHmrState;
};

if (!browserAutomationGlobal[BROWSER_AUTOMATION_HMR_KEY]) {
  browserAutomationGlobal[BROWSER_AUTOMATION_HMR_KEY] = {
    desktopSessions: new Map<string, DesktopSessionRecord>(),
    desktopSessionsByWindowId: new Map<string, string>(),
    extensionSessions: new Map<string, ExtensionSessionRecord>(),
    extensionSessionsByTabId: new Map<string, string>(),
  };
} else {
  const state = browserAutomationGlobal[BROWSER_AUTOMATION_HMR_KEY];
  if (state && !(state.extensionSessionsByTabId instanceof Map)) {
    state.extensionSessionsByTabId =
      state.extensionSessionsByWindowId instanceof Map
        ? state.extensionSessionsByWindowId
        : new Map<string, string>();
  }
}

const browserAutomationHmrState = browserAutomationGlobal[BROWSER_AUTOMATION_HMR_KEY];

@singleton()
export class BrowserAutomationService extends PlaywrightBrowserProvider {
  private static readonly EXTENSION_APP_ID = 'com.google.Chrome';
  private static readonly EXTENSION_APP_NAME = 'Google Chrome';
  private static readonly PLAYWRIGHT_CAPTURE_COOLDOWN_MS = 900;
  private static readonly CAPTURE_CONTENTION_PATTERN =
    /target tab is busy|busy with another debugger operation|another debugger operation|debugger operation in progress|Screenshot deadline exceeded/i;
  private static readonly CAPTURE_DEBUG =
    process.env.AGLIT_BROWSER_CAPTURE_DEBUG === '1' ||
    process.env.AGLIT_BROWSER_CAPTURE_DEBUG === 'true';
  private readonly storageManagerRef: FileStorageManager;
  private readonly browserSessionManager: SessionManager;
  private readonly desktopProvider: DesktopAutomationBrowserProvider;
  private readonly browserProfileServiceRef: BrowserProfileService;
  private readonly windowManagementServiceRef: WindowManagementService;
  private readonly desktopSessions: Map<string, DesktopSessionRecord>;
  private readonly desktopSessionsByWindowId: Map<string, string>;
  private readonly extensionSessions: Map<string, ExtensionSessionRecord>;
  private readonly extensionSessionsByTabId: Map<string, string>;
  private readonly chromeExtensionService: ChromeExtensionService;
  private readonly safariExtensionBridgeService: SafariExtensionBridgeService;
  private readonly extensionAgentNameCache = new Map<string, string>();
  private readonly extensionAgentNameLookupInFlight = new Map<
    string,
    Promise<string | undefined>
  >();
  private extensionAppIconCache?: string | null;
  private readonly extensionCaptureInFlight = new Map<string, Promise<void>>();
  private readonly extensionLastCaptureAt = new Map<string, number>();
  private readonly playwrightCaptureInFlight = new Map<string, Promise<void>>();
  private readonly playwrightLastCaptureAt = new Map<string, number>();
  private extensionTabOperationSequenceLocks?: Map<number, Promise<void>>;
  private extensionTabTypingSequenceLocks?: Map<number, Promise<void>>;
  private static readonly EXTENSION_CAPTURE_COOLDOWN_MS = 1200;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') browserProfileService: BrowserProfileService,
    @inject('SessionManager') sessionManager: SessionManager,
    @inject('LiveStreamControllerService') liveStreamControllerService: LiveStreamController,
    @inject(WindowManagementService) windowManagementService: WindowManagementService,
    @inject(DesktopAutomationBrowserProvider) desktopProvider: DesktopAutomationBrowserProvider,
    @inject(ChromeExtensionService) chromeExtensionService: ChromeExtensionService,
    @inject(SafariExtensionBridgeService)
    safariExtensionBridgeService: SafariExtensionBridgeService
  ) {
    super(
      storageManager,
      browserProfileService,
      sessionManager,
      liveStreamControllerService,
      windowManagementService
    );
    this.storageManagerRef = storageManager;
    this.browserSessionManager = sessionManager;
    this.desktopProvider = desktopProvider;
    this.browserProfileServiceRef = browserProfileService;
    this.windowManagementServiceRef = windowManagementService;
    this.chromeExtensionService = chromeExtensionService;
    this.safariExtensionBridgeService = safariExtensionBridgeService;
    this.desktopSessions = browserAutomationHmrState.desktopSessions;
    this.desktopSessionsByWindowId = browserAutomationHmrState.desktopSessionsByWindowId;
    this.extensionSessions = browserAutomationHmrState.extensionSessions;
    this.extensionSessionsByTabId = browserAutomationHmrState.extensionSessionsByTabId;
  }

  private sanitizeWindowIdForPath(windowId: string): string {
    const trimmed = typeof windowId === 'string' ? windowId.trim() : '';
    return (trimmed || 'window').replace(/[\\/:*?"<>|]+/g, '_');
  }

  private logExtensionCaptureState(
    event: string,
    params: {
      sessionId: string;
      agentId?: string;
      streamId?: string;
      windowId?: string;
      tabId?: number;
      captureKey?: string;
      toolName?: string;
      detail?: string;
    }
  ): void {
    if (!BrowserAutomationService.CAPTURE_DEBUG && event !== 'contention') {
      return;
    }
    console.warn(
      `[BrowserAutomationService] extension_capture_${event} session=${params.sessionId} agent=${
        params.agentId || 'unknown'
      } streamId=${params.streamId || 'unknown'} windowId=${params.windowId || 'unknown'} tabId=${
        typeof params.tabId === 'number' ? params.tabId : 'unknown'
      } captureKey=${params.captureKey || 'unknown'} tool=${params.toolName || 'unknown'}${
        params.detail ? ` detail="${params.detail}"` : ''
      }`
    );
  }

  private getDesktopSession(sessionId: string): DesktopSessionRecord | null {
    return this.desktopSessions.get(sessionId) ?? null;
  }

  private getExtensionSession(sessionId: string): ExtensionSessionRecord | null {
    return this.extensionSessions.get(sessionId) ?? null;
  }

  private resolveExtensionSessionWindowId(options: {
    preferredWindowId?: string;
    fallbackWindowId?: string;
    tabId?: number;
    browserWindowId?: number;
  }): string | undefined {
    const normalizeWindowId = (value: string | undefined): string | undefined => {
      if (typeof value !== 'string') {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const normalizedTabId =
      typeof options.tabId === 'number' && Number.isFinite(options.tabId)
        ? String(Math.trunc(options.tabId))
        : undefined;
    const normalizedPreferred = normalizeWindowId(options.preferredWindowId);
    const normalizedFallback = normalizeWindowId(options.fallbackWindowId);
    const normalizedBrowserWindowId =
      typeof options.browserWindowId === 'number' && Number.isFinite(options.browserWindowId)
        ? String(Math.trunc(options.browserWindowId))
        : undefined;

    const preserveNonWindowAlias = (value: string | undefined): string | undefined => {
      if (!value) {
        return undefined;
      }
      if (!this.isNumericWindowId(value)) {
        return value;
      }
      return undefined;
    };

    const preserveExplicitNumericWindowId = (value: string | undefined): string | undefined => {
      if (!value || !this.isNumericWindowId(value)) {
        return undefined;
      }
      if (normalizedTabId && value === normalizedTabId) {
        return undefined;
      }
      return value;
    };

    return (
      preserveNonWindowAlias(normalizedPreferred) ??
      preserveNonWindowAlias(normalizedFallback) ??
      normalizedBrowserWindowId ??
      preserveExplicitNumericWindowId(normalizedPreferred) ??
      preserveExplicitNumericWindowId(normalizedFallback)
    );
  }

  private parseExtensionTargetTabId(value: string | number | undefined): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Math.trunc(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      const numericValue = /^\d+$/.test(trimmed) ? trimmed : /^tab-(\d+)$/.exec(trimmed)?.[1];
      if (numericValue) {
        const parsed = Number(numericValue);
        if (Number.isFinite(parsed)) {
          return Math.trunc(parsed);
        }
      }
    }
    return undefined;
  }

  private getExtensionSessionByTargetId(
    targetId: string | number | undefined
  ): ExtensionSessionRecord | null {
    const trimmedTargetId = typeof targetId === 'string' ? targetId.trim() : '';
    const isAttachedElectronWindow = (windowId: string): boolean => {
      const attachedSession = this.getSessionByWindowIdentifier(windowId);
      return Boolean(attachedSession && this.isElectronAutomationRuntime(attachedSession.runtime));
    };
    if (trimmedTargetId) {
      if (
        this.isKnownDesktopSessionWindow(trimmedTargetId) ||
        isAttachedElectronWindow(trimmedTargetId)
      ) {
        return null;
      }
      for (const record of this.extensionSessions.values()) {
        if (record.windowId === trimmedTargetId) {
          return record;
        }
      }
    }

    const parsedTabId = this.parseExtensionTargetTabId(targetId);
    if (typeof parsedTabId === 'number') {
      const parsedTargetId = String(parsedTabId);
      if (
        this.isKnownDesktopSessionWindow(parsedTargetId) ||
        isAttachedElectronWindow(parsedTargetId)
      ) {
        return null;
      }
      const sessionId = this.extensionSessionsByTabId.get(String(parsedTabId));
      if (sessionId) {
        return this.getExtensionSession(sessionId);
      }
    }

    return null;
  }

  private async resolveChromeExtensionTabId(options: {
    extensionSession?: ExtensionSessionRecord | null;
    requestedTabId?: number;
    requestedTargetId?: string | number;
    allowActiveFallback?: boolean;
  }): Promise<number | undefined> {
    const { extensionSession, requestedTabId, requestedTargetId } = options;
    if (extensionSession?.browserType === 'safari') {
      return requestedTabId ?? extensionSession.tabId;
    }

    const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
    const scriptableTabs = tabs.filter(
      tab => typeof tab.id === 'number' && !this.isExtensionRestrictedUrl(tab.url)
    );
    const findExactOwnedTabById = (tabId: number | undefined) => {
      if (typeof tabId !== 'number') return undefined;
      const tab = tabs.find(candidate => candidate.id === tabId);
      if (!tab) return undefined;
      // A newly opened background tab can be listed before Chrome exposes its URL. Exact persisted
      // ownership is still sufficient to attempt capture; known restricted URLs remain denied.
      return tab.url && this.isExtensionRestrictedUrl(tab.url) ? undefined : tab;
    };
    const findTabById = (tabId: number | undefined) =>
      typeof tabId === 'number' ? scriptableTabs.find(tab => tab.id === tabId) : undefined;
    const pickTabInWindow = (browserWindowId: number | undefined) => {
      if (typeof browserWindowId !== 'number') {
        return undefined;
      }
      const sameWindowTabs = scriptableTabs.filter(tab => tab.windowId === browserWindowId);
      return sameWindowTabs.find(tab => tab.active === true) ?? sameWindowTabs[0];
    };

    const parsedTargetId =
      typeof requestedTargetId === 'number'
        ? requestedTargetId
        : this.parseNumericExtensionTargetId(
            typeof requestedTargetId === 'string'
              ? this.normalizeExtensionTargetId(requestedTargetId)
              : undefined
          );
    const resolvedTab =
      typeof requestedTabId === 'number'
        ? findExactOwnedTabById(requestedTabId)
        : (findTabById(parsedTargetId) ??
          pickTabInWindow(parsedTargetId) ??
          findExactOwnedTabById(extensionSession?.tabId) ??
          pickTabInWindow(extensionSession?.browserWindowId) ??
          (options.allowActiveFallback
            ? (scriptableTabs.find(tab => tab.active === true) ?? scriptableTabs[0])
            : undefined));

    if (resolvedTab && extensionSession) {
      this.updateExtensionSessionTab(
        extensionSession.sessionId,
        resolvedTab.id,
        resolvedTab.windowId
      );
    }
    return resolvedTab?.id;
  }

  private getRequestedExtensionBrowserType(
    options?: Pick<BrowserSecurityOptions, 'browserType'>
  ): ExtensionBrowserType {
    return options?.browserType === 'safari' ? 'safari' : 'chrome';
  }

  private getExtensionBrowserTypeForSession(sessionId: string): ExtensionBrowserType {
    return this.getExtensionSession(sessionId)?.browserType ?? 'chrome';
  }

  private getExtensionBrowserTypeForTarget(targetId: string): ExtensionBrowserType | null {
    const record = this.getExtensionSessionByTargetId(targetId);
    return record?.browserType ?? null;
  }

  private isExtensionRestrictedUrl(url: string | undefined): boolean {
    if (!url || typeof url !== 'string') {
      return true;
    }

    const normalized = url.trim().toLowerCase();
    const isWebStoreUrl =
      normalized.startsWith('https://chromewebstore.google.com/') ||
      normalized.startsWith('https://chrome.google.com/webstore') ||
      normalized.startsWith('https://microsoftedge.microsoft.com/addons');
    return (
      normalized.length === 0 ||
      normalized.startsWith('chrome://') ||
      normalized.startsWith('edge://') ||
      normalized.startsWith('chrome-extension://') ||
      isWebStoreUrl ||
      normalized === 'about:blank'
    );
  }

  getExtensionStreamId(windowIdOrTabId: string | number): string {
    const normalized =
      typeof windowIdOrTabId === 'number'
        ? String(Math.trunc(windowIdOrTabId))
        : String(windowIdOrTabId).trim();
    return normalized;
  }

  resolveExtensionStreamWindowId(
    sessionId: string,
    windowId?: string,
    tabId?: number | string
  ): string | undefined {
    const normalizedTabId =
      typeof tabId === 'number' && Number.isFinite(tabId)
        ? String(Math.trunc(tabId))
        : typeof tabId === 'string' && /^\d+$/.test(tabId.trim())
          ? tabId.trim()
          : undefined;
    const normalizeNumericWindowId = (value: string | undefined): string | undefined => {
      if (!value || !this.isNumericWindowId(value)) {
        return undefined;
      }
      if (normalizedTabId && value === normalizedTabId) {
        return undefined;
      }
      return value;
    };

    const normalizedRequestedWindowId =
      typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : undefined;
    const requestedNumericWindowId = normalizeNumericWindowId(normalizedRequestedWindowId);
    if (requestedNumericWindowId) {
      return requestedNumericWindowId;
    }

    const record = this.getExtensionSession(sessionId);
    if (typeof record?.browserWindowId === 'number' && Number.isFinite(record.browserWindowId)) {
      return String(Math.trunc(record.browserWindowId));
    }

    const recordWindowId =
      typeof record?.windowId === 'string' ? record.windowId.trim() : undefined;
    if (normalizeNumericWindowId(recordWindowId)) {
      return recordWindowId;
    }

    const byWindow = normalizedRequestedWindowId
      ? this.getExtensionSessionByTargetId(normalizedRequestedWindowId)
      : null;
    if (
      typeof byWindow?.browserWindowId === 'number' &&
      Number.isFinite(byWindow.browserWindowId)
    ) {
      return String(Math.trunc(byWindow.browserWindowId));
    }

    const byWindowId =
      typeof byWindow?.windowId === 'string' ? byWindow.windowId.trim() : undefined;
    if (normalizeNumericWindowId(byWindowId)) {
      return byWindowId;
    }

    return undefined;
  }

  getExtensionAppId(browserType: ExtensionBrowserType = 'chrome'): string {
    return browserType === 'safari'
      ? 'com.apple.Safari'
      : BrowserAutomationService.EXTENSION_APP_ID;
  }

  getExtensionAppName(browserType: ExtensionBrowserType = 'chrome'): string {
    return browserType === 'safari' ? 'Safari' : BrowserAutomationService.EXTENSION_APP_NAME;
  }

  private async resolveBrowserStreamPresentation(options: {
    browserType: ExtensionBrowserType;
    pageUrl?: string | null;
    pageTitle?: string | null;
    standardSiteName?: string | null;
    standardFaviconUrl?: string | null;
  }): Promise<{
    appId: string;
    appName: string;
    appIcon?: string;
    tabName?: string;
    windowName: string;
  }> {
    const { browserType, pageUrl, pageTitle, standardSiteName, standardFaviconUrl } = options;
    const normalizedPageUrl = typeof pageUrl === 'string' ? pageUrl.trim() : '';
    const normalizedPageTitle = typeof pageTitle === 'string' ? pageTitle.trim() : '';
    const websiteIdentity =
      normalizedPageUrl.length > 0 ? resolveWebsiteIdentityFromUrl(normalizedPageUrl) : null;
    const appId = this.getExtensionAppId(browserType);
    const normalizedStandardSiteName =
      typeof standardSiteName === 'string' && standardSiteName.trim().length > 0
        ? standardSiteName.trim()
        : '';
    const normalizedStandardFaviconUrl =
      typeof standardFaviconUrl === 'string' && standardFaviconUrl.trim().length > 0
        ? standardFaviconUrl.trim()
        : '';
    const brandedWebsiteName =
      normalizedStandardSiteName ||
      (websiteIdentity &&
      normalizedPageTitle &&
      normalizePresentationLabel(normalizedPageTitle) ===
        normalizePresentationLabel(websiteIdentity.displayName)
        ? normalizedPageTitle
        : websiteIdentity?.displayName);

    if (typeof this.extensionAppIconCache === 'undefined') {
      try {
        this.extensionAppIconCache = await this.windowManagementServiceRef.getAppIconBase64(appId);
      } catch {
        this.extensionAppIconCache = null;
      }
    }
    const fallbackAppIcon = this.extensionAppIconCache || getBrowserAppIcon(browserType);

    return {
      appId,
      appName: this.getExtensionAppName(browserType),
      appIcon: normalizedStandardFaviconUrl || fallbackAppIcon,
      tabName: normalizedPageTitle || undefined,
      windowName:
        normalizedPageTitle ||
        normalizedPageUrl ||
        brandedWebsiteName ||
        this.getExtensionAppName(browserType),
    };
  }

  private async probeExtensionPagePresentation(
    tabId: number,
    controllerMetadata?: Record<string, unknown>
  ): Promise<{
    title?: string;
    href?: string;
    siteName?: string;
    faviconUrl?: string;
  } | null> {
    try {
      const result = await this.chromeExtensionService.executeJavaScript(
        `(() => {
          const firstContent = (selectors) => {
            for (const selector of selectors) {
              const element = document.querySelector(selector);
              const raw = element?.getAttribute?.('content') ?? element?.textContent ?? '';
              const value = typeof raw === 'string' ? raw.trim() : '';
              if (value) return value;
            }
            return '';
          };
          const firstHref = (selectors) => {
            for (const selector of selectors) {
              const element = document.querySelector(selector);
              const raw = element?.getAttribute?.('href') ?? '';
              const value = typeof raw === 'string' ? raw.trim() : '';
              if (value) return new URL(value, location.href).toString();
            }
            return '';
          };
          return {
            title: typeof document.title === 'string' ? document.title : '',
            href: typeof location.href === 'string' ? location.href : '',
            siteName: firstContent([
              'meta[property="og:site_name"]',
              'meta[name="application-name"]',
              'meta[name="apple-mobile-web-app-title"]'
            ]),
            faviconUrl: firstHref([
              'link[rel="apple-touch-icon"]',
              'link[rel="mask-icon"]',
              'link[rel="shortcut icon"]',
              'link[rel="icon"]'
            ])
          };
        })()`,
        this.withExtensionAvailability({
          ...(controllerMetadata ?? {}),
          tabId,
          timeoutMs: ChromeExtensionService.PROBE_EXECUTE_JAVASCRIPT_TIMEOUT_MS,
        })
      );
      if (!result.success || !result.result || typeof result.result !== 'object') {
        return null;
      }
      const probed = result.result as Record<string, unknown>;
      const trim = (value: unknown): string | undefined =>
        typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
      return {
        title: trim(probed.title),
        href: trim(probed.href),
        siteName: trim(probed.siteName),
        faviconUrl: trim(probed.faviconUrl),
      };
    } catch {
      return null;
    }
  }

  private async resolveStandardBrowserSiteMetadata(
    sessionId: string
  ): Promise<StandardBrowserSiteMetadata | null> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const tabId =
        typeof extensionSession?.tabId === 'number' ? extensionSession.tabId : undefined;
      if (extensionSession?.browserType === 'safari' || typeof tabId !== 'number') {
        return null;
      }
      const probed = await this.probeExtensionPagePresentation(tabId);
      if (!probed) {
        return null;
      }
      return {
        siteName: probed.siteName,
        faviconUrl: probed.faviconUrl,
      };
    }

    const page = this.getSession(sessionId)?.page;
    if (!page) {
      return null;
    }
    try {
      const metadata = await page.evaluate(() => {
        const firstContent = (selectors: string[]): string => {
          for (const selector of selectors) {
            const element = document.querySelector(selector);
            const raw = element?.getAttribute?.('content') ?? element?.textContent ?? '';
            const value = typeof raw === 'string' ? raw.trim() : '';
            if (value) return value;
          }
          return '';
        };
        const firstHref = (selectors: string[]): string => {
          for (const selector of selectors) {
            const element = document.querySelector(selector);
            const raw = element?.getAttribute?.('href') ?? '';
            const value = typeof raw === 'string' ? raw.trim() : '';
            if (value) return new URL(value, window.location.href).toString();
          }
          return '';
        };
        return {
          siteName: firstContent([
            'meta[property="og:site_name"]',
            'meta[name="application-name"]',
            'meta[name="apple-mobile-web-app-title"]',
          ]),
          faviconUrl: firstHref([
            'link[rel="apple-touch-icon"]',
            'link[rel="mask-icon"]',
            'link[rel="shortcut icon"]',
            'link[rel="icon"]',
          ]),
        };
      });
      return {
        siteName:
          typeof metadata?.siteName === 'string' && metadata.siteName.trim().length > 0
            ? metadata.siteName.trim()
            : undefined,
        faviconUrl:
          typeof metadata?.faviconUrl === 'string' && metadata.faviconUrl.trim().length > 0
            ? metadata.faviconUrl.trim()
            : undefined,
      };
    } catch {
      return null;
    }
  }

  private isNumericWindowId(value: string | undefined): boolean {
    if (!value) {
      return false;
    }
    return /^\d+$/.test(value);
  }

  private normalizeExtensionTargetId(targetId: string | undefined): string | undefined {
    if (!targetId || typeof targetId !== 'string') {
      return undefined;
    }
    const trimmed = targetId.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private parseNumericExtensionTargetId(targetId: string | undefined): number | undefined {
    if (typeof targetId !== 'string') {
      return undefined;
    }
    const trimmed = targetId.trim();
    if (!/^\d+$/.test(trimmed)) {
      return undefined;
    }
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private updateExtensionSessionTab(
    sessionId: string,
    tabId?: number,
    browserWindowId?: number
  ): void {
    if (typeof tabId !== 'number' && typeof browserWindowId !== 'number') {
      return;
    }
    const record = this.extensionSessions.get(sessionId);
    if (!record) {
      return;
    }

    const nextTabId = typeof tabId === 'number' ? tabId : record.tabId;
    const nextBrowserWindowId =
      typeof browserWindowId === 'number' ? browserWindowId : record.browserWindowId;
    if (typeof nextTabId !== 'number') {
      if (typeof nextBrowserWindowId === 'number') {
        record.browserWindowId = nextBrowserWindowId;
      }
      return;
    }

    if (typeof record.tabId === 'number' && record.tabId !== nextTabId) {
      this.extensionSessionsByTabId.delete(String(record.tabId));
    }

    record.tabId = nextTabId;
    record.browserWindowId = nextBrowserWindowId;
    const resolvedWindowId = this.resolveExtensionSessionWindowId({
      preferredWindowId: record.windowId,
      tabId: nextTabId,
      browserWindowId: nextBrowserWindowId,
    });
    if (resolvedWindowId) {
      record.windowId = resolvedWindowId;
    }
    this.extensionSessionsByTabId.set(String(nextTabId), sessionId);
    this.persistExtensionOwnership(record);
  }

  private rehydrateExtensionSessionFromTabs(
    sessionId: string,
    tabs: Array<{ id: number; url?: string; active: boolean; windowId?: number }>
  ): ExtensionSessionRecord | null {
    const record = this.getExtensionSession(sessionId);
    if (!record || record.browserType === 'safari' || tabs.length === 0) {
      return record;
    }

    const currentTab = tabs.find(tab => tab.id === record.tabId);
    const currentWindowStillExists =
      typeof record.browserWindowId !== 'number' ||
      tabs.some(tab => tab.windowId === record.browserWindowId);
    if (currentTab && currentWindowStillExists) {
      return record;
    }

    // Live inventory proves existence, not ownership. Never recover a missing
    // owned target by selecting an active or otherwise unrelated tab.
    return record;
  }

  private invalidateExtensionSessionTarget(sessionId: string): void {
    const record = this.getExtensionSession(sessionId);
    if (!record || record.browserType === 'safari') {
      return;
    }
    if (typeof record.tabId === 'number') {
      this.extensionSessionsByTabId.delete(String(record.tabId));
    }
    record.tabId = undefined;
    record.browserWindowId = undefined;
    if (this.isNumericWindowId(record.windowId)) {
      record.windowId = `ext-${sessionId}`;
    }
  }

  private async executeSafariBridgeCommand(
    type:
      | 'ping'
      | 'listTabs'
      | 'getPageInfo'
      | 'openTab'
      | 'navigateTab'
      | 'switchTab'
      | 'closeTab'
      | 'executeScript'
      | 'captureVisibleTab',
    payload: Record<string, unknown> = {},
    timeoutMs = 20_000
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const result = await this.safariExtensionBridgeService.enqueueCommand(type, payload, timeoutMs);
    return {
      ok: result.ok,
      result: result.result,
      error: result.error,
    };
  }

  private async listSafariTabs(): Promise<
    Array<{
      id: number;
      index: number;
      url?: string;
      title?: string;
      active: boolean;
      windowId?: number;
    }>
  > {
    const response = await this.executeSafariBridgeCommand('listTabs', {}, 5000);
    const tabs = (response.result as { tabs?: unknown[] } | undefined)?.tabs;
    if (!response.ok || !Array.isArray(tabs)) {
      return [];
    }
    const normalizedTabs: Array<{
      id: number;
      index: number;
      url?: string;
      title?: string;
      active: boolean;
      windowId?: number;
    }> = [];
    tabs.forEach((tab, index) => {
      if (!tab || typeof tab !== 'object') {
        return;
      }
      const candidate = tab as Record<string, unknown>;
      if (typeof candidate.id !== 'number') {
        return;
      }
      normalizedTabs.push({
        id: candidate.id,
        index:
          typeof candidate.index === 'number' && Number.isFinite(candidate.index)
            ? candidate.index
            : index,
        url: typeof candidate.url === 'string' ? candidate.url : undefined,
        title: typeof candidate.title === 'string' ? candidate.title : undefined,
        active: candidate.active === true,
        windowId: typeof candidate.windowId === 'number' ? candidate.windowId : undefined,
      });
    });
    return normalizedTabs;
  }

  private async openSafariTab(
    url?: string,
    options?: { active?: boolean; windowId?: number; timeoutMs?: number }
  ): Promise<{ success: boolean; tabId?: number; error?: string; windowId?: number }> {
    const response = await this.executeSafariBridgeCommand(
      'openTab',
      {
        url,
        active: options?.active === true,
        windowId: options?.windowId,
      },
      Math.max(options?.timeoutMs ?? 12_000, 1_000)
    );
    const payload = response.result as {
      ok?: boolean;
      error?: string;
      tab?: Record<string, unknown>;
    };
    const tab = payload?.tab;
    if (response.ok && payload?.ok !== false && typeof tab?.id === 'number') {
      return {
        success: true,
        tabId: tab.id,
        windowId: typeof tab.windowId === 'number' ? tab.windowId : undefined,
      };
    }

    return {
      success: false,
      error: payload?.error || response.error || 'Safari extension failed to open tab',
    };
  }

  private async navigateSafariTab(
    url: string,
    options?: { tabId?: number; active?: boolean; timeoutMs?: number }
  ): Promise<{
    success: boolean;
    tabId?: number;
    url?: string;
    title?: string;
    windowId?: number;
    error?: string;
  }> {
    const response = await this.executeSafariBridgeCommand(
      'navigateTab',
      {
        url,
        tabId: options?.tabId,
        active: options?.active === true,
      },
      Math.max(options?.timeoutMs ?? 12_000, 1_000)
    );
    const payload = response.result as {
      ok?: boolean;
      error?: string;
      tab?: Record<string, unknown>;
    };
    const tab = payload?.tab;
    if (response.ok && payload?.ok !== false && typeof tab?.id === 'number') {
      return {
        success: true,
        tabId: tab.id,
        url: typeof tab.url === 'string' ? tab.url : undefined,
        title: typeof tab.title === 'string' ? tab.title : undefined,
        windowId: typeof tab.windowId === 'number' ? tab.windowId : undefined,
      };
    }

    return {
      success: false,
      error: payload?.error || response.error || 'Safari extension navigation failed',
    };
  }

  private async executeJavaScriptViaSafariExtension(
    windowId: string,
    code: string,
    tabId?: number
  ): Promise<BrowserProviderJavaScriptResult | null> {
    const extensionSession = this.getExtensionSessionByTargetId(windowId);
    if (extensionSession?.browserType !== 'safari') {
      return null;
    }

    const normalized = ensureFinalExpressionReturns(code);
    const executableCode = `(async () => {\n${normalized.code}\n})()`;
    const targetTabId =
      typeof tabId === 'number'
        ? tabId
        : typeof extensionSession.tabId === 'number'
          ? extensionSession.tabId
          : undefined;

    const response = await this.executeSafariBridgeCommand(
      'executeScript',
      {
        tabId: targetTabId,
        expression: executableCode,
      },
      15_000
    );
    const payload = response.result as {
      ok?: boolean;
      error?: string;
      tab?: Record<string, unknown>;
      execution?: Record<string, unknown> | null;
    };
    const execution = payload?.execution;
    const resolvedTabId = typeof payload?.tab?.id === 'number' ? payload.tab.id : targetTabId;
    if (typeof resolvedTabId === 'number') {
      this.updateExtensionSessionTab(
        extensionSession.sessionId,
        resolvedTabId,
        typeof payload?.tab?.windowId === 'number'
          ? payload.tab.windowId
          : extensionSession.browserWindowId
      );
    }

    if (!response.ok || payload?.ok === false) {
      return {
        success: false,
        error: payload?.error || response.error || 'Safari extension JavaScript execution failed',
      };
    }

    if (!execution || execution.ok !== true) {
      return {
        success: false,
        error:
          (typeof execution?.error === 'string' ? execution.error : undefined) ||
          'Safari extension JavaScript execution failed',
      };
    }

    return {
      success: true,
      returnValue: execution.value,
    };
  }

  private async captureSafariExtensionScreenshot(options?: {
    timeoutMs?: number;
  }): Promise<{ success: boolean; dataUrl?: string; error?: string }> {
    const response = await this.executeSafariBridgeCommand(
      'captureVisibleTab',
      {},
      Math.max(options?.timeoutMs ?? 10_000, 1_000)
    );
    const payload = response.result as {
      ok?: boolean;
      apiAvailable?: boolean;
      dataUrl?: string;
      error?: string;
    };
    if (response.ok && payload?.ok !== false && typeof payload?.dataUrl === 'string') {
      return {
        success: true,
        dataUrl: payload.dataUrl,
      };
    }
    return {
      success: false,
      error: payload?.error || response.error || 'Safari extension screenshot capture failed',
    };
  }

  private async clearExtensionSessionState(session: ExtensionSessionRecord | null): Promise<void> {
    if (session?.browserType !== 'chrome' || typeof session.tabId !== 'number') {
      return;
    }
    await this.chromeExtensionService.clearTabNetworkPolicy(session.tabId, {
      skipAvailabilityCheck: true,
    });
  }

  private withExtensionAvailability<T extends Record<string, unknown>>(
    options?: T
  ): T & { skipAvailabilityCheck: true } {
    return {
      ...(options ?? ({} as T)),
      skipAvailabilityCheck: true,
    } as T & { skipAvailabilityCheck: true };
  }

  private async resolveExtensionAgentName(agentId: string): Promise<string | undefined> {
    const normalizedAgentId = agentId.trim();
    if (!normalizedAgentId) {
      return undefined;
    }

    const cachedName = this.extensionAgentNameCache.get(normalizedAgentId);
    if (cachedName) {
      return cachedName;
    }

    const inFlightNameLookup = this.extensionAgentNameLookupInFlight.get(normalizedAgentId);
    if (inFlightNameLookup) {
      return await inFlightNameLookup;
    }

    const lookupPromise = (async (): Promise<string | undefined> => {
      try {
        const agentManagementService =
          container.resolve<AgentManagementService>('AgentManagementService');
        const agent = await agentManagementService.getAgent(normalizedAgentId);
        const resolvedName = typeof agent?.name === 'string' ? agent.name.trim() : '';
        if (resolvedName) {
          const sanitizedName = resolvedName.slice(0, 64);
          this.extensionAgentNameCache.set(normalizedAgentId, sanitizedName);
          return sanitizedName;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `⚠️ [BrowserAutomationService] Unable to resolve agent name for extension indicator (${normalizedAgentId}): ${message}`
        );
      }
      return undefined;
    })();

    this.extensionAgentNameLookupInFlight.set(normalizedAgentId, lookupPromise);
    try {
      return await lookupPromise;
    } finally {
      this.extensionAgentNameLookupInFlight.delete(normalizedAgentId);
    }
  }

  private async buildExtensionControllerMetadata(
    agentId?: string,
    options?: { suppressControlIndicator?: boolean }
  ): Promise<ExtensionControllerMetadata> {
    const suppressControlIndicator = options?.suppressControlIndicator === true;
    const normalizedAgentId = typeof agentId === 'string' ? agentId.trim() : '';
    const suppressionMetadata = suppressControlIndicator ? { suppressControlIndicator: true } : {};
    if (!normalizedAgentId) {
      return suppressionMetadata;
    }

    const resolvedName = await this.resolveExtensionAgentName(normalizedAgentId);
    if (!resolvedName) {
      return { agentId: normalizedAgentId, ...suppressionMetadata };
    }

    return {
      agentId: normalizedAgentId,
      agentName: resolvedName,
      agentDisplayName: resolvedName,
      controllerName: resolvedName,
      ...suppressionMetadata,
    };
  }

  private async buildExtensionControllerMetadataForSession(
    session?: ExtensionSessionRecord | null,
    agentId?: string
  ): Promise<ExtensionControllerMetadata> {
    return this.buildExtensionControllerMetadata(agentId ?? session?.agentId, {
      suppressControlIndicator: session?.suppressControlIndicator === true,
    });
  }

  private getExtensionTypingLockMap(): Map<number, Promise<void>> {
    if (this.extensionTabTypingSequenceLocks instanceof Map) {
      return this.extensionTabTypingSequenceLocks;
    }
    this.extensionTabTypingSequenceLocks = new Map<number, Promise<void>>();
    return this.extensionTabTypingSequenceLocks;
  }

  private async withExtensionTabTypingLock<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    const lockMap = this.getExtensionTypingLockMap();
    const previous = lockMap.get(tabId) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>(resolve => {
      releaseCurrent = resolve;
    });
    lockMap.set(tabId, current);
    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      releaseCurrent();
      if (lockMap.get(tabId) === current) {
        lockMap.delete(tabId);
      }
    }
  }

  private getExtensionTabOperationLockMap(): Map<number, Promise<void>> {
    if (this.extensionTabOperationSequenceLocks instanceof Map) {
      return this.extensionTabOperationSequenceLocks;
    }
    this.extensionTabOperationSequenceLocks = new Map<number, Promise<void>>();
    return this.extensionTabOperationSequenceLocks;
  }

  private async withExtensionTabOperationLock<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    const lockMap = this.getExtensionTabOperationLockMap();
    const previous = lockMap.get(tabId) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>(resolve => {
      releaseCurrent = resolve;
    });
    lockMap.set(tabId, current);
    await previous.catch(() => undefined);
    try {
      return await fn();
    } finally {
      releaseCurrent();
      if (lockMap.get(tabId) === current) {
        lockMap.delete(tabId);
      }
    }
  }

  private findDesktopSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): DesktopSessionRecord | null {
    const record = this.getDesktopSession(sessionId);
    if (!record) {
      return null;
    }

    if (agentId && record.agentId !== agentId) {
      return null;
    }

    if (windowId && record.windowId !== windowId) {
      return null;
    }

    return record;
  }

  private isDesktopAutomationSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): boolean {
    return this.findDesktopSession(sessionId, agentId, windowId) !== null;
  }

  private isKnownDesktopSessionWindow(windowId: string): boolean {
    const sessionId = this.desktopSessionsByWindowId.get(windowId);
    if (!sessionId) {
      return false;
    }
    return this.desktopProvider.hasSession(sessionId);
  }

  private isElectronAutomationWindowTarget(windowId?: string): boolean {
    if (typeof windowId !== 'string') {
      return false;
    }
    const normalized = windowId.trim().toLowerCase();
    return normalized.startsWith('aglit-self:') || normalized.startsWith('electron-automation:');
  }

  private async isElectronAutomationWindowTargetAsync(windowId?: string): Promise<boolean> {
    if (this.isElectronAutomationWindowTarget(windowId)) {
      return true;
    }
    if (typeof windowId !== 'string') {
      return false;
    }
    const trimmedWindowId = windowId.trim();
    if (!trimmedWindowId) {
      return false;
    }
    if (this.isKnownDesktopSessionWindow(trimmedWindowId)) {
      return true;
    }

    try {
      const windowIdentity = await this.windowManagementServiceRef.getWindowIdentity(
        trimmedWindowId,
        {
          includeOffScreen: true,
        }
      );
      const appId =
        typeof windowIdentity?.appId === 'string' && windowIdentity.appId.trim().length > 0
          ? windowIdentity.appId.trim().toLowerCase()
          : '';
      if (!appId) {
        return false;
      }
      return !new Set([
        'com.apple.safari',
        'com.google.chrome',
        'com.google.chrome.canary',
        'com.brave.browser',
        'com.microsoft.edgemac',
        'org.mozilla.firefox',
      ]).has(appId);
    } catch {
      return false;
    }
  }

  private isExtensionAutomationSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): boolean {
    const record = this.getExtensionSession(sessionId);
    if (!record) {
      return false;
    }
    if (agentId && record.agentId !== agentId) {
      return false;
    }
    if (windowId) {
      const trimmedWindowId = windowId.trim();
      if (trimmedWindowId.length === 0) {
        return true;
      }
      if (record.windowId === trimmedWindowId) {
        return true;
      }
      const matchedByTarget = this.getExtensionSessionByTargetId(trimmedWindowId);
      if (matchedByTarget?.sessionId === sessionId) {
        return true;
      }
      const parsedNumericTarget = this.parseExtensionTargetTabId(trimmedWindowId);
      if (
        typeof parsedNumericTarget === 'number' &&
        (record.tabId === parsedNumericTarget || record.browserWindowId === parsedNumericTarget)
      ) {
        return true;
      }
      return false;
    }
    return true;
  }

  private async shouldUseChromeExtension(windowId: string): Promise<boolean> {
    if (!this.chromeExtensionService) {
      return false;
    }

    if (this.isElectronAutomationWindowTarget(windowId)) {
      return false;
    }

    if (windowId && this.isKnownDesktopSessionWindow(windowId)) {
      return false;
    }

    const playwrightSession = windowId ? this.getSessionByWindowIdentifier(windowId) : null;
    if (playwrightSession && this.isElectronAutomationRuntime(playwrightSession.runtime)) {
      return false;
    }

    const extensionSession = windowId ? this.getExtensionSessionByTargetId(windowId) : null;
    if (extensionSession) {
      return extensionSession.browserType === 'chrome';
    }

    const playwrightProfilePreference = await this.resolveDesktopPreferenceFromProfile(
      playwrightSession?.browserProfileId
    );
    if (playwrightProfilePreference === false) {
      return false;
    }

    if (!windowId) {
      return true;
    }

    try {
      const windowInfo = await this.windowManagementServiceRef.getWindowById(windowId, {
        includeOffScreen: true,
      });
      if (!windowInfo) {
        return true;
      }

      const appName = (windowInfo.appName || '').toLowerCase();
      const appId = (windowInfo.appId || '').toLowerCase();
      return appName.includes('chrome') || appId.includes('chrome');
    } catch {
      return true;
    }
  }

  private async tryExecuteViaChromeExtension(
    windowId: string,
    code: string,
    tabId?: number,
    timeoutMs?: number,
    controlIndicatorMutation = false
  ): Promise<BrowserProviderJavaScriptResult | null> {
    if (!(await this.shouldUseChromeExtension(windowId))) {
      return null;
    }

    const normalized = ensureFinalExpressionReturns(code);
    const executableCode = wrapBrowserScript(normalized.code);
    if (normalized.addedImplicitReturn) {
      console.log(
        '[BrowserAutomationService] Auto-added return statement to capture script result.'
      );
    }

    // A Chrome window can contain tabs owned by different conversations. Resolve
    // explicit tab ownership before the window hint, or a read can reassign another
    // conversation's session to this tab and corrupt the ownership index.
    const tabOwner =
      typeof tabId === 'number' ? this.extensionSessionsByTabId.get(String(tabId)) : undefined;
    const extensionSession =
      typeof tabId === 'number'
        ? tabOwner
          ? this.getExtensionSession(tabOwner)
          : null
        : this.getExtensionSessionByTargetId(windowId);
    const hasPinnedExtensionTarget =
      typeof tabId === 'number' || typeof extensionSession?.tabId === 'number' || Boolean(windowId);
    const targetTabId =
      typeof tabId === 'number'
        ? tabId
        : typeof extensionSession?.tabId === 'number'
          ? extensionSession.tabId
          : undefined;

    let resolvedTabId = targetTabId;
    const explicitTabRequested = typeof tabId === 'number';
    let cachedTabs: Awaited<ReturnType<typeof this.chromeExtensionService.listTabs>> | null = null;
    const getTabs = async () => {
      if (cachedTabs) return cachedTabs;
      cachedTabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
      return cachedTabs;
    };
    const pickRecoveryTab = (
      tabs: Awaited<ReturnType<typeof this.chromeExtensionService.listTabs>>
    ) => {
      const scriptableTabs = tabs.filter(
        tab => typeof tab.id === 'number' && !this.isExtensionRestrictedUrl(tab.url)
      );
      if (typeof extensionSession?.browserWindowId === 'number') {
        const sameWindowTabs = scriptableTabs.filter(
          tab => tab.windowId === extensionSession.browserWindowId
        );
        if (sameWindowTabs.length > 0) {
          return sameWindowTabs.find(tab => tab.active === true) ?? sameWindowTabs[0];
        }
      }
      return scriptableTabs.find(tab => tab.active === true) ?? scriptableTabs[0];
    };

    // Validate inferred target tab ids so stale session/window ids do not force unscriptable execution.
    if (typeof resolvedTabId === 'number' && !explicitTabRequested) {
      try {
        const tabs = await getTabs();
        const matchingTab = tabs.find(
          tab =>
            typeof tab.id === 'number' &&
            tab.id === resolvedTabId &&
            !this.isExtensionRestrictedUrl(tab.url)
        );
        if (!matchingTab) {
          resolvedTabId = undefined;
        }
      } catch {
        // Best-effort only; concrete extension error below will include details.
      }
    }

    if (typeof resolvedTabId !== 'number') {
      if (hasPinnedExtensionTarget) {
        return {
          success: false,
          error:
            'Target browser tab could not be resolved for the requested window. Refusing to fall back to the active tab.',
        };
      }
      try {
        const tabs = await getTabs();
        const activeScriptableTab = tabs.find(
          tab =>
            tab.active === true &&
            typeof tab.id === 'number' &&
            !this.isExtensionRestrictedUrl(tab.url)
        );
        resolvedTabId = activeScriptableTab?.id;
      } catch {
        // Best-effort active-tab lookup only.
      }
    }

    if (typeof resolvedTabId !== 'number') {
      return {
        success: false,
        error:
          'No scriptable browser tab is available for JavaScript execution. Navigate to a regular web page first.',
      };
    }

    const controllerMetadata =
      await this.buildExtensionControllerMetadataForSession(extensionSession);
    const executeOnTab = async (targetTabId: number) =>
      this.withExtensionTabOperationLock(targetTabId, () =>
        this.chromeExtensionService.executeJavaScript(
          executableCode,
          this.withExtensionAvailability({
            tabId: targetTabId,
            ...(typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
            ...(controlIndicatorMutation ? { controlIndicatorMutation: true } : {}),
            ...controllerMetadata,
          })
        )
      );
    let extensionResult = await executeOnTab(resolvedTabId);
    if (!extensionResult.success && /No tab with id:/i.test(extensionResult.error || '')) {
      try {
        const tabs = await getTabs();
        const recoveredTab = pickRecoveryTab(tabs);
        if (typeof recoveredTab?.id === 'number' && recoveredTab.id !== resolvedTabId) {
          extensionResult = await executeOnTab(recoveredTab.id);
          if (extensionResult.success && extensionSession) {
            this.updateExtensionSessionTab(
              extensionSession.sessionId,
              recoveredTab.id,
              recoveredTab.windowId
            );
          }
        }
      } catch {
        // Best-effort stale-tab recovery only.
      }
      if (!extensionResult.success && /No tab with id:/i.test(extensionResult.error || '')) {
        return null;
      }
    }
    if (extensionResult.success) {
      if (extensionSession) {
        const updatedTabId =
          typeof extensionResult.tabId === 'number' ? extensionResult.tabId : resolvedTabId;
        if (typeof updatedTabId === 'number') {
          this.updateExtensionSessionTab(
            extensionSession.sessionId,
            updatedTabId,
            extensionSession.browserWindowId
          );
        }
      }
      return {
        success: true,
        returnValue: extensionResult.result,
      };
    }

    console.warn(
      '⚠️ [BrowserAutomationService] Chrome extension execution failed:',
      extensionResult.error || 'unknown error'
    );
    return {
      success: false,
      error: extensionResult.error || 'Chrome extension execution failed.',
    };
  }

  private async tryExecuteViaExtension(
    windowId: string,
    code: string,
    tabId?: number,
    timeoutMs?: number,
    controlIndicatorMutation = false
  ): Promise<BrowserProviderJavaScriptResult | null> {
    const extensionBrowserType = this.getExtensionBrowserTypeForTarget(windowId);
    if (extensionBrowserType === 'safari') {
      return this.executeJavaScriptViaSafariExtension(windowId, code, tabId);
    }
    return this.tryExecuteViaChromeExtension(
      windowId,
      code,
      tabId,
      timeoutMs,
      controlIndicatorMutation
    );
  }

  private trackDesktopSession(
    sessionId: string,
    agentId: string,
    windowId: string,
    browserProfileId?: string
  ): void {
    if (!agentId) {
      throw new Error('Agent ID is required for desktop automation sessions');
    }

    if (!windowId || !windowId.trim()) {
      throw new Error('Desktop automation sessions require a windowId');
    }

    const canonicalWindowId = windowId.trim();
    this.desktopSessions.set(sessionId, {
      agentId,
      sessionId,
      windowId: canonicalWindowId,
      browserProfileId,
    });
    this.desktopSessionsByWindowId.set(canonicalWindowId, sessionId);
  }

  private extensionOwnershipPath(agentId: string, sessionId: string): string {
    return path.join(
      this.browserSessionManager.getSessionPath(agentId, sessionId),
      'browser-target-ownership.json'
    );
  }

  private readExtensionOwnership(agentId: string, sessionId: string): ExtensionSessionRecord[] {
    const file = this.extensionOwnershipPath(agentId, sessionId);
    if (!fs.existsSync(file)) return [];
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.version !== 1 || !Array.isArray(saved.targets)) {
      throw new Error('Invalid persisted browser target ownership');
    }
    return saved.targets.filter(
      (record: ExtensionSessionRecord) =>
        record?.agentId === agentId &&
        record.sessionId === sessionId &&
        record.browserType === 'chrome' &&
        Number.isSafeInteger(record.tabId) &&
        Number.isSafeInteger(record.browserWindowId) &&
        typeof record.windowId === 'string'
    );
  }

  private persistExtensionOwnership(record: ExtensionSessionRecord): void {
    if (
      record.browserType !== 'chrome' ||
      !Number.isSafeInteger(record.tabId) ||
      !Number.isSafeInteger(record.browserWindowId)
    )
      return;
    const file = this.extensionOwnershipPath(record.agentId, record.sessionId);
    const targets = this.readExtensionOwnership(record.agentId, record.sessionId).filter(
      target => target.tabId !== record.tabId
    );
    targets.push(record);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, targets }), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  private persistCreatedPopupOwnership(
    record: ExtensionSessionRecord,
    parentTabId: number,
    createdTabs: Array<{ id: number; windowId: number; openerTabId: number }> = []
  ): void {
    // Only Chrome's onCreated events during this session's successful click
    // establish a child relationship. Requested IDs or live inventory never do.
    if (record.browserType !== 'chrome' || record.tabId !== parentTabId) return;
    for (const child of createdTabs) {
      if (!child || !Number.isSafeInteger(child.id) || child.id < 0 ||
          !Number.isSafeInteger(child.windowId) || child.windowId < 0 ||
          child.id === parentTabId || child.openerTabId !== parentTabId) continue;
      const existingOwner = this.extensionSessionsByTabId.get(String(child.id));
      if (existingOwner && existingOwner !== record.sessionId) continue;
      this.persistExtensionOwnership({
        ...record, tabId: child.id, browserWindowId: child.windowId,
        windowId: String(child.windowId),
      });
    }
  }

  private forgetExtensionOwnership(sessionId: string, tabId: number): void {
    const record = this.getExtensionSession(sessionId);
    if (!record || record.browserType !== 'chrome') return;
    const file = this.extensionOwnershipPath(record.agentId, sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const targets = this.readExtensionOwnership(record.agentId, sessionId).filter(
      target => target.tabId !== tabId
    );
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, targets }), { mode: 0o600 });
    fs.renameSync(temporary, file);
    if (record.tabId === tabId) this.invalidateExtensionSessionTarget(sessionId);
  }

  /** Read-only authority check for privileged two-tab credential operations. */
  async hasOwnedExtensionTarget(agentId: string, sessionId: string, tabId: number): Promise<boolean> {
    const saved = this.readExtensionOwnership(agentId, sessionId).find(record => record.tabId === tabId);
    if (!saved) return false;
    const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
    return tabs.some(tab => tab.id === tabId && tab.windowId === saved.browserWindowId);
  }

  /** Reattach only the exact persisted owner/target; live inventory is not ownership. */
  async restoreOwnedExtensionTarget(
    agentId: string,
    sessionId: string,
    tabId: number,
    browserWindowId?: string
  ): Promise<boolean> {
    const current = this.getExtensionSession(sessionId);
    if (current?.agentId === agentId && current.tabId === tabId) {
      this.persistExtensionOwnership(current);
      return true;
    }
    const saved = this.readExtensionOwnership(agentId, sessionId).find(
      record => record.tabId === tabId
    );
    if (!saved) return false;
    if (
      browserWindowId &&
      browserWindowId !== String(saved.browserWindowId) &&
      browserWindowId !== saved.windowId &&
      browserWindowId !== String(tabId)
    ) {
      throw new Error('Requested browser window does not match persisted tab ownership');
    }
    const otherOwner = this.extensionSessionsByTabId.get(String(tabId));
    if (otherOwner && otherOwner !== sessionId) {
      const otherRecord = this.getExtensionSession(otherOwner);
      // The index records the latest session using a tab, not an exclusive grant.
      // This session must still have its own persisted exact-target ownership.
      if (
        !otherRecord ||
        otherRecord.agentId !== agentId ||
        otherRecord.browserType !== saved.browserType ||
        otherRecord.browserProfileId !== saved.browserProfileId ||
        otherRecord.browserWindowId !== saved.browserWindowId
      ) {
        throw new Error('Requested browser tab belongs to another session');
      }
    }
    const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
    const live = tabs.find(tab => tab.id === tabId && tab.windowId === saved.browserWindowId);
    if (!live)
      throw new Error('Persisted browser target is no longer present; refusing replacement tab');
    this.trackExtensionSession(
      sessionId,
      agentId,
      saved.windowId,
      'chrome',
      saved.browserProfileId,
      tabId,
      saved.browserWindowId,
      saved.suppressControlIndicator
    );
    console.info('[BrowserAutomationService] Restored owned browser target', {
      agentId,
      sessionId,
      tabId,
      browserWindowId: saved.browserWindowId,
    });
    return true;
  }

  private trackExtensionSession(
    sessionId: string,
    agentId: string,
    windowId: string,
    browserType: ExtensionBrowserType,
    browserProfileId?: string,
    tabId?: number,
    browserWindowId?: number,
    suppressControlIndicator?: boolean,
    allocateNewTarget = false
  ): void {
    if (!agentId) {
      throw new Error('Agent ID is required for extension automation sessions');
    }

    const existing = this.extensionSessions.get(sessionId);
    const resolvedTabId = allocateNewTarget
      ? undefined
      : typeof tabId === 'number'
        ? tabId
        : existing?.tabId;
    const resolvedBrowserWindowId =
      typeof browserWindowId === 'number' ? browserWindowId : existing?.browserWindowId;
    const fallbackWindowId = windowId.trim();
    const canonicalWindowId =
      this.resolveExtensionSessionWindowId({
        preferredWindowId: fallbackWindowId,
        fallbackWindowId: existing?.windowId,
        tabId: resolvedTabId,
        browserWindowId: resolvedBrowserWindowId,
      }) || `ext-${sessionId}`;
    if (!canonicalWindowId) {
      return;
    }
    if (existing && typeof existing.tabId === 'number') {
      this.extensionSessionsByTabId.delete(String(existing.tabId));
    }
    this.extensionSessions.set(sessionId, {
      agentId,
      sessionId,
      windowId: canonicalWindowId,
      browserType,
      browserProfileId: browserProfileId ?? existing?.browserProfileId,
      tabId: resolvedTabId,
      browserWindowId: resolvedBrowserWindowId,
      suppressControlIndicator:
        suppressControlIndicator === true || existing?.suppressControlIndicator === true,
    });
    if (typeof resolvedTabId === 'number') {
      this.extensionSessionsByTabId.set(String(resolvedTabId), sessionId);
    }
    this.persistExtensionOwnership(this.extensionSessions.get(sessionId)!);
  }

  private untrackDesktopSession(sessionId: string): void {
    const record = this.desktopSessions.get(sessionId);
    if (record) {
      this.desktopSessionsByWindowId.delete(record.windowId);
    }
    this.desktopSessions.delete(sessionId);
  }

  private untrackExtensionSession(sessionId: string): void {
    const record = this.extensionSessions.get(sessionId);
    if (record && typeof record.tabId === 'number') {
      this.extensionSessionsByTabId.delete(String(record.tabId));
    }
    this.extensionSessions.delete(sessionId);
  }

  private ensureDesktopSessionPath(sessionId: string, agentId: string, windowId: string): string {
    const sanitizedWindowId = this.sanitizeWindowIdForPath(windowId);
    return this.storageManagerRef.getFullFilePath(
      ['sessions', sessionId, 'browsers', sanitizedWindowId],
      { ensureDirectory: true }
    );
  }

  private async saveSessionHtmlSnapshot(
    sessionId: string,
    agentId: string,
    windowId: string,
    html: string | null | undefined
  ): Promise<void> {
    if (typeof html !== 'string' || html.trim().length === 0) {
      return;
    }

    try {
      const sessionPath = this.ensureDesktopSessionPath(sessionId, agentId, windowId);
      const targetPath = path.join(sessionPath, 'index.html');
      await fs.promises.writeFile(targetPath, html, 'utf-8');
    } catch (error) {
      console.warn('⚠️ [BrowserAutomationService] Failed to save page HTML snapshot:', error);
    }
  }

  private async captureExtensionHtmlSnapshot(
    sessionId: string,
    agentId: string,
    windowId: string,
    tabId?: number
  ): Promise<void> {
    try {
      const extensionSession = this.getExtensionSession(sessionId);
      const result =
        extensionSession?.browserType === 'safari'
          ? await this.executeJavaScriptViaSafariExtension(
              windowId,
              'document.documentElement.outerHTML',
              tabId
            )
          : await this.tryExecuteViaChromeExtension(
              windowId,
              'document.documentElement.outerHTML',
              tabId
            );
      if (!result || !result.success || typeof result.returnValue !== 'string') {
        if (result?.error) {
          console.warn(
            '⚠️ [BrowserAutomationService] Extension HTML capture failed:',
            result.error
          );
        }
        return;
      }

      await this.saveSessionHtmlSnapshot(sessionId, agentId, windowId, result.returnValue);
    } catch (error) {
      console.warn('⚠️ [BrowserAutomationService] Extension HTML capture failed:', error);
    }
  }

  private async captureDesktopHtmlSnapshot(
    sessionId: string,
    agentId: string,
    windowId: string
  ): Promise<void> {
    try {
      const result = await this.desktopProvider.executeJavaScript(
        windowId,
        'document.documentElement.outerHTML'
      );
      if (!result.success || typeof result.returnValue !== 'string') {
        if (result.error) {
          console.warn('⚠️ [BrowserAutomationService] Desktop HTML capture failed:', result.error);
        }
        return;
      }

      await this.saveSessionHtmlSnapshot(sessionId, agentId, windowId, result.returnValue);
    } catch (error) {
      console.warn('⚠️ [BrowserAutomationService] Desktop HTML capture failed:', error);
    }
  }

  private async resolveDesktopPreferenceFromProfile(profileId?: string): Promise<boolean | null> {
    if (!profileId) {
      return null;
    }

    try {
      const profile = await this.browserProfileServiceRef.getProfile(profileId);
      if (!profile) {
        return null;
      }
      const allowedOrigins = profile.settings?.securitySettings?.allowedOrigins;
      const hasSandboxRestrictions = Array.isArray(allowedOrigins) && allowedOrigins.length > 0;
      return hasSandboxRestrictions ? false : true;
    } catch {
      return null;
    }
  }

  private normalizeAllowedOrigins(origins?: string[] | null): string[] {
    if (!Array.isArray(origins)) {
      return [];
    }
    const normalized = origins
      .map(origin => (typeof origin === 'string' ? origin.trim() : ''))
      .filter(origin => origin.length > 0);
    const seen = new Set<string>();
    const result = [];
    for (const origin of normalized) {
      const lowered = origin.toLowerCase();
      if (seen.has(lowered)) {
        continue;
      }
      seen.add(lowered);
      result.push(lowered);
    }
    return result;
  }

  private expandExtensionAllowedOrigins(allowedOrigins: string[]): string[] {
    const normalized = [...allowedOrigins];
    const lowerOrigins = new Set(normalized.map(origin => origin.toLowerCase()));
    const hasRedditScope = Array.from(lowerOrigins).some(origin =>
      /^https:\/\/(?:\*\.)?(?:www\.)?reddit\.com\/\*/.test(origin)
    );
    if (hasRedditScope) {
      const redditDependencies = [
        'https://*.reddit.com/*',
        'https://redditstatic.com/*',
        'https://*.redditstatic.com/*',
        'https://redd.it/*',
        'https://*.redd.it/*',
        'https://redditmedia.com/*',
        'https://*.redditmedia.com/*',
      ];
      for (const dependency of redditDependencies) {
        const lowered = dependency.toLowerCase();
        if (!lowerOrigins.has(lowered)) {
          normalized.push(dependency);
          lowerOrigins.add(lowered);
        }
      }
    }
    return Array.from(new Set(normalized));
  }

  private async resolveChromeExtensionAllowedOrigins(
    options: BrowserSecurityOptions
  ): Promise<string[] | null> {
    const explicit = this.normalizeAllowedOrigins(options.allowedOrigins);
    if (explicit.length > 0) {
      return this.expandExtensionAllowedOrigins(explicit);
    }

    const profileId = options.browserProfileId;
    if (!profileId) {
      return null;
    }

    try {
      const profile = await this.browserProfileServiceRef.getProfile(profileId);
      const profileOrigins = this.normalizeAllowedOrigins(
        profile?.settings?.securitySettings?.allowedOrigins
      );
      if (profileOrigins.length === 0) {
        return null;
      }
      console.log(
        `[BrowserAutomationService] Using allowed origins from profile ${profileId}: ${profileOrigins.join(', ')}`
      );
      return this.expandExtensionAllowedOrigins(profileOrigins);
    } catch (error) {
      console.warn(
        `[BrowserAutomationService] Failed to resolve allowed origins for extension policy (profile ${profileId}):`,
        error
      );
      return null;
    }
  }

  private async applyChromeExtensionNetworkPolicy(
    tabId: number | undefined,
    allowedOrigins: string[] | null | undefined
  ): Promise<void> {
    if (typeof tabId !== 'number') {
      return;
    }

    if (Array.isArray(allowedOrigins) && allowedOrigins.length > 0) {
      const result = await this.chromeExtensionService.setTabNetworkPolicy(tabId, {
        allowedOrigins,
        skipAvailabilityCheck: true,
      });
      if (!result.success) {
        throw new Error(result.error || `Failed to apply browser network policy for tab ${tabId}`);
      }
      return;
    }

    const result = await this.chromeExtensionService.clearTabNetworkPolicy(tabId, {
      skipAvailabilityCheck: true,
    });
    if (!result.success) {
      console.warn(
        `[BrowserAutomationService] Failed to clear Chrome extension network policy for tab ${tabId}:`,
        result.error || 'unknown error'
      );
    }
  }

  private async shouldUseDesktopAutomation(options?: BrowserSecurityOptions): Promise<boolean> {
    if (options?.forcePlaywright) {
      return false;
    }
    if (process.platform !== 'darwin') {
      return false;
    }

    const profilePreference = await this.resolveDesktopPreferenceFromProfile(
      options?.browserProfileId
    );
    if (profilePreference !== null) {
      return profilePreference;
    }

    const allowedOrigins = options?.allowedOrigins;
    const hasSandboxRestrictions = Array.isArray(allowedOrigins) && allowedOrigins.length > 0;
    return (
      selectBrowserProvider({
        profileId: options?.browserProfileId,
        isSandboxed: hasSandboxRestrictions,
        platform: process.platform,
      }) === 'osa'
    );
  }

  private async shouldUseExtensionAutomation(options?: BrowserSecurityOptions): Promise<boolean> {
    const extensionBrowserType = this.getRequestedExtensionBrowserType(options);
    if (extensionBrowserType === 'safari') {
      return Boolean(this.safariExtensionBridgeService);
    }
    if (!this.chromeExtensionService) {
      return false;
    }

    return true;
  }

  async getBrowserProfileSessionMode(
    browserProfileId?: string
  ): Promise<BrowserProfileSessionModeDefinition | undefined> {
    if (typeof browserProfileId !== 'string' || browserProfileId.trim().length === 0) {
      return undefined;
    }
    const normalizedBrowserProfileId = browserProfileId.trim();

    try {
      const profile = await this.browserProfileServiceRef.getProfile(normalizedBrowserProfileId);
      const mode = profile?.settings?.sessionOptions?.mode;
      // Legacy profiles without a session mode use the existing authenticated browser.
      if (profile && mode === undefined) return 'real';
      if (
        typeof mode === 'string' &&
        BROWSER_PROFILE_SESSION_MODE_SET.has(mode as BrowserProfileSessionModeDefinition)
      ) {
        return mode as BrowserProfileSessionModeDefinition;
      }
    } catch (error) {
      console.warn(
        `⚠️ [BrowserAutomationService] Failed to resolve browser session mode for ${browserProfileId}:`,
        error
      );
    }

    const managedMode = MANAGED_BROWSER_PROFILE_SESSION_MODES.get(normalizedBrowserProfileId);
    if (
      managedMode === undefined &&
      MANAGED_BROWSER_PROFILE_SESSION_MODES.has(normalizedBrowserProfileId)
    ) {
      return 'real';
    }
    if (
      typeof managedMode === 'string' &&
      BROWSER_PROFILE_SESSION_MODE_SET.has(managedMode as BrowserProfileSessionModeDefinition)
    ) {
      return managedMode as BrowserProfileSessionModeDefinition;
    }

    return undefined;
  }

  async navigateToUrl(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions = {},
    agentId: string,
    retryAttempt: number = 0
  ): Promise<BrowserNavigationResult> {
    const profileSessionMode = await this.getBrowserProfileSessionMode(options.browserProfileId);
    const requiresRealBrowser = profileSessionMode === 'real';
    const requestedRuntime = options.runtime;
    if (requestedRuntime === 'electron-automation' || requestedRuntime === 'aglit-self') {
      const extensionSession = this.getExtensionSession(sessionId);
      await this.clearExtensionSessionState(extensionSession);
      this.untrackDesktopSession(sessionId);
      this.untrackExtensionSession(sessionId);
      return super.navigateToUrl(sessionId, windowId, url, options, agentId, retryAttempt);
    }

    if (options.forcePlaywright) {
      return {
        sessionId,
        url,
        title: '',
        success: false,
        error:
          'Playwright browser sessions are disabled. Browser automation uses the shared extension-backed Chrome process.',
      };
    }
    const extensionAllowed = await this.shouldUseExtensionAutomation(options);
    const extensionBrowserType = this.getRequestedExtensionBrowserType(options);
    const extensionLabel =
      extensionBrowserType === 'safari' ? 'Safari extension' : 'Chrome extension';
    if (requiresRealBrowser && !extensionAllowed) {
      return {
        sessionId,
        url,
        title: '',
        success: false,
        error: `This browser profile is configured for the real browser, but ${extensionLabel} automation is unavailable.`,
      };
    }

    if (extensionAllowed) {
      try {
        const extensionResult =
          extensionBrowserType === 'safari'
            ? await this.navigateWithSafariExtension(sessionId, windowId, url, options, agentId)
            : await this.navigateWithChromeExtension(sessionId, windowId, url, options, agentId);
        if (extensionResult.success) {
          return extensionResult;
        }
        return {
          sessionId,
          url,
          title: '',
          success: false,
          error: extensionResult.error || `${extensionLabel} navigation failed.`,
        };
      } catch (error) {
        // The native host can be down (Chrome not running, dev extension not loaded, etc.).
        // Never translate an extension failure into OS-level browser automation.
        const message = error instanceof Error ? error.message : String(error);
        return {
          sessionId,
          url,
          title: '',
          success: false,
          error: `${extensionLabel} navigation failed: ${message}`,
        };
      }
    }

    const extensionSession = this.getExtensionSession(sessionId);
    await this.clearExtensionSessionState(extensionSession);
    this.untrackDesktopSession(sessionId);
    this.untrackExtensionSession(sessionId);
    return {
      sessionId,
      url,
      title: '',
      success: false,
      error: `${extensionLabel} automation is unavailable. Playwright fallback is disabled.`,
    };
  }

  private resolveRuntime(sessionId: string): BrowserRuntimeVariant {
    if (this.isExtensionAutomationSession(sessionId)) {
      return 'extension';
    }
    return this.isDesktopAutomationSession(sessionId) ? 'desktop' : 'playwright';
  }

  private assertNeverRuntime(value: never): never {
    throw new Error(`Unsupported browser runtime variant: ${value as string}`);
  }

  private async performDesktopNavigation(
    sessionId: string,
    requestedBrowserId: string | undefined,
    agentId: string,
    navigate: () => Promise<BrowserProviderNavigationResult>,
    browserProfileId?: string
  ): Promise<BrowserNavigationResult> {
    const result = await navigate();
    if (!result.success) {
      return result;
    }

    const rawWindowId = typeof result.windowId === 'string' ? result.windowId.trim() : '';
    if (!rawWindowId) {
      console.warn(
        '⚠️ [BrowserAutomationService] Desktop navigation succeeded without a windowId; skipping session tracking.'
      );
      return result;
    }

    this.trackDesktopSession(sessionId, agentId, rawWindowId, browserProfileId);
    const sessionPath = this.ensureDesktopSessionPath(sessionId, agentId, rawWindowId);

    // Register desktop session with browser profile history (same as Playwright sessions)
    if (browserProfileId) {
      await this.registerProfileSession(
        sessionId,
        browserProfileId,
        agentId,
        rawWindowId,
        result.url,
        result.title
      );
    }

    void this.captureDesktopHtmlSnapshot(sessionId, agentId, rawWindowId);

    return {
      ...result,
      windowId: rawWindowId,
      sessionPath,
    };
  }

  /**
   * Register a browser automation session with the browser profile history.
   * This ensures non-Playwright sessions appear in the profile's session history.
   */
  private async registerProfileSession(
    sessionId: string,
    browserProfileId: string,
    agentId: string,
    windowId: string,
    currentUrl?: string,
    currentTitle?: string
  ): Promise<void> {
    try {
      const history = this.getProfileHistoryMap(browserProfileId);
      const now = new Date();

      if (!history.has(sessionId)) {
        // Create new session record - streamId is just windowId (no legacy prefix)
        history.set(sessionId, {
          sessionId,
          profileId: browserProfileId,
          agentId,
          runtime: 'chrome' as const,
          startTime: now.toISOString(),
          lastUrl: currentUrl,
          lastTitle: currentTitle,
          status: 'active' as const,
          windowId,
          streamId: windowId,
        });
        console.log(
          `📝 [BrowserAutomationService] Registered browser session ${sessionId} with profile ${browserProfileId}`
        );
      } else {
        // Update existing record
        const record = history.get(sessionId)!;
        record.status = 'active';
        record.lastUrl = currentUrl;
        record.lastTitle = currentTitle;
        record.windowId = windowId;
      }

      // Persist to disk
      this.saveProfileHistory(browserProfileId);

      // Update profile stats
      await this.browserProfileServiceRef.recordSessionStart(browserProfileId, now);
    } catch (error) {
      console.warn(
        `⚠️ [BrowserAutomationService] Failed to register browser session ${sessionId} with profile ${browserProfileId}:`,
        error
      );
    }
  }

  private resolveDesktopSharedPath(hostPath?: string | null): string {
    if (!hostPath) {
      return 'Unavailable';
    }

    const normalizedHost = path.resolve(hostPath);
    const userDataRoot = path.resolve(this.storageManagerRef.userDataPath);
    if (normalizedHost.startsWith(userDataRoot)) {
      const relative = path.relative(userDataRoot, normalizedHost).split(path.sep).join('/');
      return relative ? `~/.aglit-ai/${relative}` : '~/.aglit-ai';
    }

    return normalizedHost;
  }

  private findFirstExistingPath(candidates: string[]): string | undefined {
    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  private buildDesktopSessionPaths(sessionPath: string): BrowserSessionPathDetails {
    const screenshotHost = this.findFirstExistingPath([
      path.join(sessionPath, 'screenshots', 'latest.jpg'),
      path.join(sessionPath, 'screenshots', 'latest.png'),
      path.join(sessionPath, 'latest-screenshot.jpg'),
      path.join(sessionPath, 'latest-screenshot.png'),
    ]);

    const hostNetworkPath = path.join(sessionPath, 'network-requests');
    const hostConsolePath = path.join(sessionPath, 'console-logs.json');
    const hostActionsPath = path.join(sessionPath, 'user-actions.json');
    const pageHtmlHost = this.findFirstExistingPath([path.join(sessionPath, 'index.html')]);

    return {
      sessionPath: this.resolveDesktopSharedPath(sessionPath),
      screenshotPath: this.resolveDesktopSharedPath(screenshotHost),
      networkRequestsPath: this.resolveDesktopSharedPath(hostNetworkPath),
      consoleLogsPath: this.resolveDesktopSharedPath(hostConsolePath),
      pageHtmlPath: pageHtmlHost ? this.resolveDesktopSharedPath(pageHtmlHost) : undefined,
      userActionsPath: this.resolveDesktopSharedPath(hostActionsPath),
      hostPaths: {
        sessionPath,
        screenshotPath: screenshotHost ?? '',
        networkRequestsPath: hostNetworkPath,
        consoleLogsPath: hostConsolePath,
        ...(pageHtmlHost ? { pageHtmlPath: pageHtmlHost } : {}),
        userActionsPath: hostActionsPath,
      },
    };
  }

  private async buildDesktopToolMetadata(
    sessionId: string,
    options?: {
      url?: string;
      title?: string;
      capturePath?: string;
      traceZipPath?: string;
      agentId?: string;
      windowId?: string;
    }
  ): Promise<BrowserToolMetadata> {
    const desktopSession = this.getDesktopSession(sessionId);
    if (!desktopSession) {
      throw new Error(`Desktop session not found: ${sessionId}`);
    }

    const timestamp = new Date().toISOString();
    let currentUrl = options?.url;
    let title = options?.title;
    if (!currentUrl || !title) {
      try {
        const pageInfo = await this.desktopProvider.getPageInfo(sessionId);
        currentUrl = currentUrl ?? pageInfo.url;
        title = title ?? pageInfo.title;
      } catch {
        currentUrl = currentUrl ?? '';
        title = title ?? '';
      }
    }

    const sessionPath = this.ensureDesktopSessionPath(
      sessionId,
      desktopSession.agentId,
      desktopSession.windowId
    );
    const sessionPaths = this.buildDesktopSessionPaths(sessionPath);

    const metadata: BrowserToolMetadata = {
      sessionId,
      agentId: desktopSession.agentId,
      url: currentUrl ?? '',
      title: title ?? '',
      timestamp,
      pageOverview: null,
      sessionStats: this.getSessionStats(sessionId),
      pageMetadata: {
        title: title ?? '',
        url: currentUrl ?? '',
        timestamp,
        viewport: null,
        sessionId,
        agentId: desktopSession.agentId,
      },
      paths: {
        session: sessionPaths,
      },
      capturePath: undefined,
      screenshotPath: sessionPaths.screenshotPath,
      indexHtmlPath: sessionPaths.pageHtmlPath,
      networkRequestsPath: sessionPaths.networkRequestsPath,
      consoleLogsPath: sessionPaths.consoleLogsPath,
      traceZipPath: undefined,
    };

    return metadata;
  }

  private async navigateWithDesktopAutomation(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions,
    agentId: string
  ): Promise<BrowserNavigationResult> {
    const desktopOptions: BrowserProviderNavigateOptions = {
      browserType: options.browserType || 'chrome',
      displayNumber: options.displayNumber,
      timeoutMs: options.timeoutMs,
      agentId,
      openInNewTab: options.openInNewTab,
      openInBackground: options.openInBackground,
    };

    return this.performDesktopNavigation(
      sessionId,
      windowId,
      agentId,
      () => this.desktopProvider.navigate(sessionId, url, desktopOptions),
      options.browserProfileId
    );
  }

  private async navigateWithChromeExtension(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions,
    agentId: string
  ): Promise<BrowserNavigationResult> {
    const timeoutMs = Math.min(options.timeoutMs ?? 12000, 20000);
    const allowedOrigins = await this.resolveChromeExtensionAllowedOrigins(options);
    const isFileUrl = url.startsWith('file://');
    let payload: { url?: string; title?: string } = {};
    let tabId: number | undefined;
    const openInBackground = options.openInBackground === true;
    const windowScopedSession = windowId ? this.getExtensionSessionByTargetId(windowId) : null;
    const normalizedWindowId = typeof windowId === 'string' ? windowId.trim() : undefined;
    const syntheticWebToolWindowId =
      typeof normalizedWindowId === 'string' && normalizedWindowId.startsWith('web-auto-');
    const trackedExtensionSession = this.getExtensionSession(sessionId);
    const trackedSessionTabId = trackedExtensionSession?.tabId;
    const suppressControlIndicator =
      options.suppressControlIndicator === true ||
      windowScopedSession?.suppressControlIndicator === true ||
      trackedExtensionSession?.suppressControlIndicator === true;
    const controllerMetadata = await this.buildExtensionControllerMetadata(agentId, {
      suppressControlIndicator,
    });
    const targetTabId =
      typeof options.tabId === 'number'
        ? options.tabId
        : !syntheticWebToolWindowId && typeof windowScopedSession?.tabId === 'number'
          ? windowScopedSession.tabId
          : !syntheticWebToolWindowId && typeof trackedSessionTabId === 'number'
            ? trackedSessionTabId
            : undefined;
    const shouldOpenInDedicatedWindow = false;
    const allowExistingTabTakeover = false;
    const shouldOpenInNewTab =
      shouldOpenInDedicatedWindow || options.openInNewTab === true || targetTabId === undefined;

    if (shouldOpenInNewTab) {
      let preExistingTabIds = new Set<number>();
      let backgroundWindowId: number | undefined;
      if (openInBackground) {
        try {
          const tabsBeforeOpen = await this.chromeExtensionService.listTabs(
            this.withExtensionAvailability()
          );
          preExistingTabIds = new Set(
            tabsBeforeOpen
              .map(tab => (typeof tab.id === 'number' ? tab.id : undefined))
              .filter((id): id is number => typeof id === 'number')
          );
          backgroundWindowId = tabsBeforeOpen.find(
            tab => typeof tab.windowId === 'number'
          )?.windowId;
        } catch {
          preExistingTabIds = new Set<number>();
        }
      }
      const openTab = (newWindow: boolean) =>
        this.chromeExtensionService.openTab(
          url,
          this.withExtensionAvailability({
            ...controllerMetadata,
            active: !openInBackground,
            timeoutMs,
            ...(openInBackground && typeof backgroundWindowId === 'number'
              ? { windowId: backgroundWindowId }
              : {}),
            ...(openInBackground ? { allowWindowBootstrap: false } : {}),
            ...(newWindow ? { newWindow: true } : {}),
          })
        );
      const opened = await openTab(shouldOpenInDedicatedWindow);
      const openErrorText = (opened.error || '').toLowerCase();
      const noCurrentWindowError =
        openErrorText.includes('no current window') || openErrorText.includes('current window');
      if (!opened.success && noCurrentWindowError && openInBackground) {
        return {
          success: false,
          sessionId,
          error:
            'No safe background Chrome window is available. Open an extension-bearing Chrome window and retry; foreground activation and window bootstrap are disabled.',
          url,
          title: '',
        };
      }
      if (!opened.success) {
        console.warn(
          '⚠️ [BrowserAutomationService] Chrome extension openTab failed:',
          opened.error || 'unknown error'
        );
        return {
          success: false,
          sessionId,
          error: opened.error || 'Chrome extension failed to open tab',
          url,
          title: '',
        };
      }
      tabId = opened.tabId;
      if (typeof tabId !== 'number') {
        console.warn(
          '⚠️ [BrowserAutomationService] Chrome extension openTab returned no tab id for new-tab navigation.'
        );
        return {
          success: false,
          sessionId,
          error: 'Chrome extension did not return a tab id for new-tab navigation',
          url,
          title: '',
        };
      }
      const reusedExistingTab = preExistingTabIds.has(tabId);
      if (reusedExistingTab) {
        if (!allowExistingTabTakeover) {
          console.warn(
            `⚠️ [BrowserAutomationService] openTab reused existing tab ${tabId} and fallback is disallowed; refusing tab takeover`
          );
          return {
            success: false,
            sessionId,
            error:
              'Chrome extension reused an existing tab while a new tab was required. Refusing to take over an existing tab.',
            url,
            title: '',
          };
        }
        console.warn(
          `⚠️ [BrowserAutomationService] openTab returned existing tab ${tabId}; retrying with newWindow=true to avoid tab takeover`
        );
        const reopened = await openTab(true);
        if (!reopened.success || typeof reopened.tabId !== 'number') {
          return {
            success: false,
            sessionId,
            error:
              reopened.error ||
              'Chrome extension failed to open a dedicated new tab after existing-tab reuse.',
            url,
            title: '',
          };
        }
        if (preExistingTabIds.has(reopened.tabId)) {
          return {
            success: false,
            sessionId,
            error:
              'Chrome extension returned an existing tab even after dedicated-window retry. Refusing tab takeover.',
            url,
            title: '',
          };
        }
        tabId = reopened.tabId;
      }
      if (typeof trackedSessionTabId === 'number' && tabId === trackedSessionTabId) {
        console.warn(
          `⚠️ [BrowserAutomationService] Chrome extension openTab reused tracked tab ${tabId} for session ${sessionId}; expected a new tab.`
        );
        return {
          success: false,
          sessionId,
          error:
            'Chrome extension reused the current tracked tab instead of opening a new one. Retry with a fresh browser session.',
          url,
          title: '',
        };
      }
      payload = { url, title: '' };
      let tabsAfterOpen:
        | Array<{
            id: number;
            index: number;
            url?: string;
            title?: string;
            active: boolean;
            windowId?: number;
          }>
        | undefined;
      try {
        tabsAfterOpen = await this.chromeExtensionService.listTabs(
          this.withExtensionAvailability()
        );
      } catch {
        // Best-effort metadata capture only.
      }
      const tabs =
        tabsAfterOpen ??
        (await this.chromeExtensionService
          .listTabs(this.withExtensionAvailability())
          .catch(() => []));
      const openedTab = tabs.find(tab => tab.id === tabId);
      if (openedTab) {
        payload = {
          url: openedTab.url || url,
          title: openedTab.title || '',
        };
      }
    } else {
      const navigation = await this.chromeExtensionService.navigateTab(
        url,
        this.withExtensionAvailability({
          ...controllerMetadata,
          tabId: targetTabId,
          timeoutMs,
        })
      );
      if (!navigation.success) {
        console.warn(
          '⚠️ [BrowserAutomationService] Chrome extension navigation failed:',
          navigation.error || 'unknown error'
        );
        return {
          success: false,
          sessionId,
          error: navigation.error || 'Chrome extension navigation failed',
          url,
          title: '',
        };
      }
      payload = { url: navigation.url ?? url, title: navigation.title ?? '' };
      tabId = navigation.tabId ?? targetTabId;
    }
    try {
      await this.applyChromeExtensionNetworkPolicy(tabId, allowedOrigins);
    } catch (error) {
      return {
        success: false,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
        url,
        title: '',
      };
    }

    if (isFileUrl && typeof payload.url === 'string' && !payload.url.startsWith('file://')) {
      return {
        success: false,
        sessionId,
        error:
          'Chrome extension did not navigate to the file URL. Ensure "Allow access to file URLs" is enabled.',
        url,
        title: '',
      };
    }

    let browserWindowId =
      typeof trackedExtensionSession?.browserWindowId === 'number'
        ? trackedExtensionSession.browserWindowId
        : undefined;
    if (typeof tabId !== 'number') {
      if (shouldOpenInNewTab) {
        return {
          success: false,
          sessionId,
          error: 'Chrome extension did not resolve a tab for new-tab navigation',
          url,
          title: '',
        };
      }
      try {
        const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const active = tabs.find(tab => tab.active);
        tabId = active?.id;
      } catch {
        tabId = undefined;
      }
    }
    if (typeof tabId !== 'number') {
      return {
        success: false,
        sessionId,
        error:
          'Chrome extension did not resolve a concrete tabId. Refusing non-tab session targeting.',
        url,
        title: '',
      };
    }
    const windowKey =
      this.resolveExtensionSessionWindowId({
        preferredWindowId:
          !syntheticWebToolWindowId &&
          typeof normalizedWindowId === 'string' &&
          normalizedWindowId.length > 0
            ? normalizedWindowId
            : trackedExtensionSession?.windowId,
        fallbackWindowId:
          typeof normalizedWindowId === 'string' && normalizedWindowId.length > 0
            ? normalizedWindowId
            : undefined,
        tabId,
        browserWindowId,
      }) || `ext-${sessionId}`;
    try {
      const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
      browserWindowId = tabs.find(tab => tab.id === tabId)?.windowId ?? browserWindowId;
    } catch {
      // Best-effort only.
    }
    this.trackExtensionSession(
      sessionId,
      agentId,
      windowKey,
      'chrome',
      options.browserProfileId,
      tabId,
      browserWindowId,
      options.suppressControlIndicator === true
    );
    const extensionRecord = this.getExtensionSession(sessionId);
    const resolvedWindowId = extensionRecord?.windowId ?? windowKey;
    if (options.browserProfileId) {
      await this.registerProfileSession(
        sessionId,
        options.browserProfileId,
        agentId,
        resolvedWindowId,
        typeof payload.url === 'string' ? payload.url : url,
        typeof payload.title === 'string' ? payload.title : undefined
      );
    }

    // Do not return an owned tab while the best-effort HTML capture still holds its debugger.
    // Immediate follow-up actions (especially view) must observe an idle, retained target.
    await this.captureExtensionHtmlSnapshot(sessionId, agentId, resolvedWindowId, tabId).catch(
      () => undefined
    );

    return {
      success: true,
      sessionId,
      url: typeof payload.url === 'string' ? payload.url : url,
      title: typeof payload.title === 'string' ? payload.title : '',
      windowId: resolvedWindowId,
      tabId,
    };
  }

  private async navigateWithSafariExtension(
    sessionId: string,
    windowId: string | undefined,
    url: string,
    options: BrowserSecurityOptions,
    agentId: string
  ): Promise<BrowserNavigationResult> {
    const timeoutMs = Math.min(options.timeoutMs ?? 12_000, 20_000);
    let payload: { url?: string; title?: string } = {};
    let tabId: number | undefined;
    let browserWindowId: number | undefined;
    const openInBackground = options.openInBackground === true;
    const windowScopedSession = windowId ? this.getExtensionSessionByTargetId(windowId) : null;
    const normalizedWindowId = typeof windowId === 'string' ? windowId.trim() : undefined;
    const syntheticWebToolWindowId =
      typeof normalizedWindowId === 'string' && normalizedWindowId.startsWith('web-auto-');
    const trackedExtensionSession = this.getExtensionSession(sessionId);
    const trackedSessionTabId = trackedExtensionSession?.tabId;
    const targetTabId =
      typeof options.tabId === 'number'
        ? options.tabId
        : !syntheticWebToolWindowId && typeof windowScopedSession?.tabId === 'number'
          ? windowScopedSession.tabId
          : !syntheticWebToolWindowId && typeof trackedSessionTabId === 'number'
            ? trackedSessionTabId
            : undefined;
    const shouldOpenInNewTab = options.openInNewTab === true || targetTabId === undefined;

    if (shouldOpenInNewTab) {
      const opened = await this.openSafariTab(url, {
        active: !openInBackground,
        timeoutMs,
      });
      if (!opened.success || typeof opened.tabId !== 'number') {
        return {
          success: false,
          sessionId,
          error: opened.error || 'Safari extension failed to open tab',
          url,
          title: '',
        };
      }
      tabId = opened.tabId;
      browserWindowId = opened.windowId;
      payload = { url, title: '' };
      const tabs = await this.listSafariTabs();
      const openedTab = tabs.find(tab => tab.id === tabId);
      if (openedTab) {
        payload = {
          url: openedTab.url || url,
          title: openedTab.title || '',
        };
        browserWindowId = openedTab.windowId ?? browserWindowId;
      }
    } else {
      const navigation = await this.navigateSafariTab(url, {
        tabId: targetTabId,
        active: !openInBackground,
        timeoutMs,
      });
      if (!navigation.success) {
        return {
          success: false,
          sessionId,
          error: navigation.error || 'Safari extension navigation failed',
          url,
          title: '',
        };
      }
      tabId = navigation.tabId ?? targetTabId;
      browserWindowId = navigation.windowId;
      payload = {
        url: navigation.url ?? url,
        title: navigation.title ?? '',
      };
    }

    if (typeof tabId !== 'number') {
      try {
        const tabs = await this.listSafariTabs();
        const active = tabs.find(tab => tab.active);
        tabId = active?.id;
        browserWindowId = active?.windowId ?? browserWindowId;
      } catch {
        tabId = undefined;
      }
    }
    if (typeof tabId !== 'number') {
      return {
        success: false,
        sessionId,
        error:
          'Safari extension did not resolve a concrete tabId. Refusing non-tab session targeting.',
        url,
        title: '',
      };
    }
    const windowKey =
      this.resolveExtensionSessionWindowId({
        preferredWindowId:
          !syntheticWebToolWindowId &&
          typeof normalizedWindowId === 'string' &&
          normalizedWindowId.length > 0
            ? normalizedWindowId
            : trackedExtensionSession?.windowId,
        fallbackWindowId:
          typeof normalizedWindowId === 'string' && normalizedWindowId.length > 0
            ? normalizedWindowId
            : undefined,
        tabId,
        browserWindowId,
      }) || `ext-${sessionId}`;
    if (typeof browserWindowId !== 'number') {
      try {
        const tabs = await this.listSafariTabs();
        browserWindowId = tabs.find(tab => tab.id === tabId)?.windowId;
      } catch {
        // Best-effort only.
      }
    }

    this.trackExtensionSession(
      sessionId,
      agentId,
      windowKey,
      'safari',
      options.browserProfileId,
      tabId,
      browserWindowId,
      options.suppressControlIndicator === true
    );
    const extensionRecord = this.getExtensionSession(sessionId);
    const resolvedWindowId = extensionRecord?.windowId ?? windowKey;
    if (options.browserProfileId) {
      await this.registerProfileSession(
        sessionId,
        options.browserProfileId,
        agentId,
        resolvedWindowId,
        typeof payload.url === 'string' ? payload.url : url,
        typeof payload.title === 'string' ? payload.title : undefined
      );
    }

    void this.captureExtensionHtmlSnapshot(sessionId, agentId, resolvedWindowId, tabId);

    return {
      success: true,
      sessionId,
      url: typeof payload.url === 'string' ? payload.url : url,
      title: typeof payload.title === 'string' ? payload.title : '',
      windowId: resolvedWindowId,
      tabId,
    };
  }

  async navigateWithDesktopAutomationNetworkLogs(
    sessionId: string,
    windowId: string,
    url: string,
    agentId: string,
    browserProfileId?: string
  ): Promise<BrowserNavigationResult> {
    return this.performDesktopNavigation(
      sessionId,
      windowId,
      agentId,
      () => this.desktopProvider.navigateWithNetworkLogs(sessionId, url, { agentId }),
      browserProfileId
    );
  }

  async triggerDesktopDownload(
    sessionId: string,
    url: string,
    options?: { newTab?: boolean }
  ): Promise<{ success: boolean }> {
    return this.desktopProvider.triggerDownload(sessionId, url, options);
  }

  async createNewPage(
    sessionId: string,
    url?: string,
    options?: { active?: boolean }
  ): Promise<{ success: boolean; pageIndex: number; url: string; title: string; tabId?: number }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop': {
        const result = await this.desktopProvider.createNewTab(sessionId, url, options);
        return {
          success: result.success,
          pageIndex: result.pageIndex,
          url: result.url,
          title: result.title,
        };
      }
      case 'extension': {
        const extensionBrowserType = this.getExtensionBrowserTypeForSession(sessionId);
        const shouldActivate = options?.active !== false;
        const targetUrl = url ?? 'about:blank';
        const controllerMetadata = await this.buildExtensionControllerMetadataForSession(
          this.getExtensionSession(sessionId)
        );
        const openResult =
          extensionBrowserType === 'safari'
            ? await this.openSafariTab(targetUrl, { active: shouldActivate })
            : await this.chromeExtensionService.openTab(
                targetUrl,
                this.withExtensionAvailability({
                  ...controllerMetadata,
                  active: shouldActivate,
                  windowId: this.getExtensionSession(sessionId)?.browserWindowId,
                })
              );
        if (!openResult.success || !openResult.tabId) {
          return {
            success: false,
            pageIndex: 0,
            url: targetUrl,
            title: '',
          };
        }
        const tabs =
          extensionBrowserType === 'safari'
            ? await this.listSafariTabs()
            : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const created = tabs.find(tab => tab.id === openResult.tabId);
        const sessionTabId = openResult.tabId;
        this.updateExtensionSessionTab(sessionId, sessionTabId, created?.windowId);

        return {
          success: true,
          pageIndex: created?.index ?? 0,
          url: created?.url ?? targetUrl,
          title: created?.title ?? '',
          tabId: openResult.tabId,
        };
      }
      case 'playwright':
        return super.createNewPage(sessionId, url);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  async getAllPages(
    sessionId: string,
    options?: { browserWindowId?: number | string; includeAllWindows?: boolean }
  ): Promise<
    {
      index: number;
      url: string;
      title: string;
      isActive: boolean;
      tabId?: number;
      windowId?: number;
    }[]
  > {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop': {
        try {
          const tabs = await this.desktopProvider.listTabs(sessionId);
          if (tabs.length === 0) {
            const pageInfo = await this.desktopProvider.getPageInfo(sessionId);
            return [
              {
                index: 0,
                url: pageInfo.url ?? '',
                title: pageInfo.title ?? 'Browser Window',
                isActive: true,
              },
            ];
          }
          return tabs;
        } catch (error) {
          console.warn('[BrowserAutomationService] Failed to list desktop tabs:', error);
          return [];
        }
      }
      case 'extension': {
        const requestedBrowserWindowId =
          typeof options?.browserWindowId === 'number' && Number.isFinite(options.browserWindowId)
            ? Math.trunc(options.browserWindowId)
            : typeof options?.browserWindowId === 'string' &&
                options.browserWindowId.trim().length > 0 &&
                /^\d+$/.test(options.browserWindowId.trim())
              ? Number(options.browserWindowId.trim())
              : undefined;
        const includeAllWindows = options?.includeAllWindows === true;
        const exposeWindowId = includeAllWindows || typeof requestedBrowserWindowId === 'number';
        const tabs =
          this.getExtensionBrowserTypeForSession(sessionId) === 'safari'
            ? await this.listSafariTabs()
            : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        if (tabs.length > 0) {
          const extensionSession = this.rehydrateExtensionSessionFromTabs(sessionId, tabs);
          const trackedBrowserWindowId =
            typeof extensionSession?.browserWindowId === 'number'
              ? extensionSession.browserWindowId
              : tabs.find(tab => tab.id === extensionSession?.tabId)?.windowId;
          const targetBrowserWindowId = requestedBrowserWindowId ?? trackedBrowserWindowId;
          const scopedTabs = includeAllWindows
            ? tabs
            : typeof targetBrowserWindowId === 'number'
              ? tabs.filter(tab => tab.windowId === targetBrowserWindowId)
              : tabs;
          return scopedTabs.map(tab => ({
            index: tab.index,
            tabId: typeof tab.id === 'number' ? tab.id : undefined,
            url: tab.url ?? '',
            title: tab.title ?? 'Browser Window',
            isActive: Boolean(tab.active),
            ...(exposeWindowId && typeof tab.windowId === 'number'
              ? { windowId: tab.windowId }
              : {}),
          }));
        }
        // The extension is authoritative for Chrome tabs. An empty result after a
        // Chrome restart means cached tab/window ids are stale; do not synthesize a
        // phantom blank tab from the old session target.
        this.invalidateExtensionSessionTarget(sessionId);
        return [];
      }
      case 'playwright':
        return super.getAllPages(sessionId);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  async closePage(
    sessionId: string,
    pageIndex: number,
    options?: { tabId?: number }
  ): Promise<{ success: boolean; remainingPages: number }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop': {
        const result = await this.desktopProvider.closeTab(sessionId, pageIndex);
        return {
          success: result.success,
          remainingPages: result.remainingTabs,
        };
      }
      case 'extension': {
        const requestedTabId = options?.tabId;
        const extensionBrowserType = this.getExtensionBrowserTypeForSession(sessionId);
        const tabs =
          extensionBrowserType === 'safari'
            ? await this.listSafariTabs()
            : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const target =
          typeof requestedTabId === 'number'
            ? tabs.find(tab => tab.id === requestedTabId)
            : tabs.find(tab => tab.index === pageIndex);
        if (!target || typeof target.id !== 'number') {
          return { success: false, remainingPages: tabs.length };
        }
        const closeResult = await (extensionBrowserType === 'safari'
          ? (() => {
              return this.executeSafariBridgeCommand('closeTab', { tabId: target.id }, 5000).then(
                response => {
                  const payload = response.result as { ok?: boolean } | undefined;
                  return { success: response.ok && payload?.ok !== false };
                }
              );
            })()
          : this.chromeExtensionService.closeTab(target.id, this.withExtensionAvailability()));
        const remainingTabs = Math.max(0, tabs.length - (closeResult.success ? 1 : 0));
        // Closing an owned target must never bind its session to another task's tab.
        if (closeResult.success) this.forgetExtensionOwnership(sessionId, target.id);
        return { success: closeResult.success, remainingPages: remainingTabs };
      }
      case 'playwright':
        return super.closePage(sessionId, pageIndex);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  async switchToPage(
    sessionId: string,
    pageIndex: number,
    options?: { tabId?: number; focusWindow?: boolean }
  ): Promise<{ success: boolean; url: string; title: string; tabId?: number }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop':
        return this.desktopProvider.switchToTab(sessionId, pageIndex);
      case 'extension': {
        const extensionBrowserType = this.getExtensionBrowserTypeForSession(sessionId);
        const tabs =
          extensionBrowserType === 'safari'
            ? await this.listSafariTabs()
            : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const tabId = options?.tabId;
        const target =
          typeof tabId === 'number'
            ? tabs.find(tab => tab.id === tabId)
            : tabs.find(tab => tab.index === pageIndex);
        if (!target || typeof target.id !== 'number') {
          return { success: false, url: '', title: '' };
        }
        const controllerMetadata = await this.buildExtensionControllerMetadataForSession(
          this.getExtensionSession(sessionId)
        );
        const switchResult = await (extensionBrowserType === 'safari'
          ? (() => {
              return this.executeSafariBridgeCommand(
                'switchTab',
                { tabId: target.id, focusWindow: options?.focusWindow === true },
                5000
              ).then(response => {
                const payload = response.result as { ok?: boolean } | undefined;
                return { success: response.ok && payload?.ok !== false };
              });
            })()
          : this.chromeExtensionService.activateTab(
              target.id,
              this.withExtensionAvailability({
                ...controllerMetadata,
                focusWindow: options?.focusWindow === true,
              })
            ));
        if (switchResult.success) {
          this.updateExtensionSessionTab(sessionId, target.id);
        }
        return {
          success: switchResult.success,
          url: target.url ?? '',
          title: target.title ?? '',
          tabId: target.id,
        };
      }
      case 'playwright':
        return super.switchToPage(sessionId, pageIndex);
      default:
        return this.assertNeverRuntime(runtime);
    }
  }

  isOSASession(sessionId: string, agentId: string, windowId?: string): boolean {
    return this.isDesktopAutomationSession(sessionId, agentId, windowId);
  }

  isExtensionSession(sessionId: string, agentId?: string, windowId?: string): boolean {
    return this.isExtensionAutomationSession(sessionId, agentId, windowId);
  }

  async closeSession(
    sessionId: string,
    agentId?: string,
    windowId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }> {
    const desktopEntry = this.findDesktopSession(sessionId, agentId, windowId);
    if (desktopEntry) {
      await this.desktopProvider.closeSession(sessionId);
      this.untrackDesktopSession(sessionId);
      return {};
    }

    if (this.isExtensionAutomationSession(sessionId, agentId, windowId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      await this.clearExtensionSessionState(extensionSession);
      this.untrackExtensionSession(sessionId);
      return {};
    }

    this.untrackDesktopSession(sessionId);
    this.untrackExtensionSession(sessionId);
    return super.closeSession(sessionId, agentId, windowId);
  }

  async closeAllSessions(): Promise<void> {
    await Promise.all([super.closeAllSessions(), this.desktopProvider.closeAllSessions()]);
    await Promise.all(
      Array.from(this.extensionSessions.values()).map(extensionSession =>
        this.clearExtensionSessionState(extensionSession)
      )
    );
    this.desktopSessions.clear();
    this.desktopSessionsByWindowId.clear();
    this.extensionSessions.clear();
    this.extensionSessionsByTabId.clear();
  }

  /**
   * Close a browser session by windowId only (simpler API for resource cleanup)
   */
  async closeByWindowId(windowId: string): Promise<boolean> {
    // First check Playwright sessions
    const playwrightSession = this.getSessionByWindowIdentifier(windowId);
    if (playwrightSession) {
      await this.closeSession(
        playwrightSession.sessionId,
        playwrightSession.agentId,
        playwrightSession.windowId
      );
      return true;
    }

    // Check desktop automation sessions
    const desktopSessionId = this.desktopSessionsByWindowId.get(windowId.trim());
    if (desktopSessionId) {
      await this.desktopProvider.closeSession(desktopSessionId);
      this.untrackDesktopSession(desktopSessionId);
      return true;
    }

    const extensionSessionId = Array.from(this.extensionSessions.values()).find(
      record => record.windowId === windowId.trim()
    )?.sessionId;
    if (extensionSessionId) {
      const extensionSession = this.getExtensionSession(extensionSessionId);
      await this.clearExtensionSessionState(extensionSession);
      this.untrackExtensionSession(extensionSessionId);
      return true;
    }

    const fallbackClosed = await this.desktopProvider.closeWindowById(windowId);
    if (fallbackClosed) {
      return true;
    }

    return false;
  }

  /**
   * Get all active browser windows for a security profile (for close all)
   */
  getActiveWindowsForSecurityProfile(
    browserProfileId: string
  ): Array<{ sessionId: string; agentId: string; windowId: string }> {
    const sessions = this.listSessions();
    const windows = sessions
      .filter(s => s.browserProfileId === browserProfileId)
      .map(s => ({ sessionId: s.sessionId, agentId: s.agentId, windowId: s.windowId }));

    for (const record of this.desktopSessions.values()) {
      if (record.browserProfileId === browserProfileId) {
        windows.push({
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
        });
      }
    }

    for (const record of this.extensionSessions.values()) {
      if (record.browserProfileId === browserProfileId) {
        windows.push({
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
        });
      }
    }

    return windows;
  }

  /**
   * Get all active browser windows for a chat session (for close resources)
   */
  getActiveWindowsForChatSession(
    chatSessionId: string
  ): Array<{ sessionId: string; agentId: string; windowId: string }> {
    const sessions = this.listSessions();
    const windows = sessions
      .filter(s => s.sessionId === chatSessionId)
      .map(s => ({ sessionId: s.sessionId, agentId: s.agentId, windowId: s.windowId }));

    for (const record of this.desktopSessions.values()) {
      if (record.sessionId === chatSessionId) {
        windows.push({
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
        });
      }
    }

    for (const record of this.extensionSessions.values()) {
      if (record.sessionId === chatSessionId) {
        windows.push({
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
        });
      }
    }

    return windows;
  }

  hasSession(sessionId: string): boolean {
    return (
      super.hasSession(sessionId) ||
      this.desktopProvider.hasSession(sessionId) ||
      this.extensionSessions.has(sessionId)
    );
  }

  async getOrCreateSession(
    sessionId: string,
    options: BrowserSecurityOptions = {},
    agentId: string,
    windowId?: string
  ): Promise<BrowserSession> {
    const normalizedWindowId =
      typeof windowId === 'string' && windowId.trim().length > 0 ? windowId.trim() : undefined;
    const requestedRuntime = options.runtime;
    const prefersElectronAutomation =
      requestedRuntime === 'electron-automation' ||
      requestedRuntime === 'aglit-self' ||
      this.isElectronAutomationWindowTarget(normalizedWindowId);

    if (prefersElectronAutomation) {
      // Ensure stale desktop/extension aliases never hijack an electron-automation attach session.
      this.untrackDesktopSession(sessionId);
      this.untrackExtensionSession(sessionId);
      return super.getOrCreateSession(sessionId, options, agentId, windowId);
    }

    throw new Error(
      'Direct web session creation is disabled. Navigate through the shared extension-backed Chrome process instead.'
    );
  }

  async ensureSessionForAgent(options: {
    sessionId?: string;
    agentId: string;
    createNewTab?: boolean;
    windowId?: string;
    tabId?: number;
    browserProfileId?: string;
    browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
    suppressControlIndicator?: boolean;
  }): Promise<{
    sessionId?: string;
    windowId?: string;
    tabId?: number;
    runtime?: BrowserRuntimeVariant;
  }> {
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    if (!sessionId) {
      return { sessionId: options.sessionId, windowId: options.windowId, tabId: options.tabId };
    }
    const requestedWindowId = typeof options.windowId === 'string' ? options.windowId.trim() : '';
    const explicitRequestedTabId =
      typeof options.tabId === 'number' && Number.isFinite(options.tabId)
        ? options.tabId
        : undefined;
    const requestedExtensionBrowserType = this.getRequestedExtensionBrowserType(options);
    const extensionAllowed = await this.shouldUseExtensionAutomation({
      browserProfileId: options.browserProfileId,
      browserType: options.browserType,
    });
    if (!extensionAllowed) {
      this.untrackExtensionSession(sessionId);
    }
    if (extensionAllowed && options.createNewTab === true) {
      // Creation selects a window, not an existing tab. A stale tracked target
      // must neither block a new allocation nor cause adoption of an ambient tab.
      const tracked = this.getExtensionSession(sessionId);
      const tabs =
        requestedExtensionBrowserType === 'safari'
          ? await this.listSafariTabs()
          : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
      const requestedWindowNumber = requestedWindowId ? Number(requestedWindowId) : undefined;
      if (
        requestedWindowId &&
        (!Number.isSafeInteger(requestedWindowNumber) ||
          !tabs.some(tab => tab.windowId === requestedWindowNumber))
      ) {
        throw new Error(
          'Requested creation window is not present in the connected browser profile'
        );
      }
      const browserWindowId =
        requestedWindowNumber ??
        (tabs.some(tab => tab.windowId === tracked?.browserWindowId)
          ? tracked?.browserWindowId
          : tabs[0]?.windowId);
      if (!Number.isSafeInteger(browserWindowId)) {
        throw new Error('No existing browser window is available for tab creation');
      }
      const windowId = String(browserWindowId);
      this.trackExtensionSession(
        sessionId,
        options.agentId,
        windowId,
        requestedExtensionBrowserType,
        options.browserProfileId,
        undefined,
        browserWindowId,
        options.suppressControlIndicator === true,
        true
      );
      return { sessionId, windowId, runtime: 'extension' };
    }
    if (this.hasSession(sessionId)) {
      const trackedSessionInfo = this.getSessionInfo(sessionId);
      const trackedWindowId =
        typeof trackedSessionInfo?.windowId === 'string'
          ? trackedSessionInfo.windowId.trim()
          : undefined;
      const extensionRecord = this.getExtensionSession(sessionId);
      const trackedTabId = extensionRecord?.tabId;
      const normalizedRequestedWindowId = requestedWindowId || undefined;
      const requestedTabId = explicitRequestedTabId;

      if (extensionAllowed && !extensionRecord && typeof requestedTabId === 'number') {
        const tabs =
          requestedExtensionBrowserType === 'safari'
            ? await this.listSafariTabs()
            : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const requestedTab = tabs.find(tab => tab.id === requestedTabId);
        if (!requestedTab) {
          throw new Error(
            `Requested browser tab ${requestedTabId} is not present; refusing fallback to a stale session target.`
          );
        }
        const requestedWindowKey = String(requestedTab.windowId);
        this.trackExtensionSession(
          sessionId,
          options.agentId,
          requestedWindowKey,
          requestedExtensionBrowserType,
          options.browserProfileId,
          requestedTabId,
          requestedTab.windowId,
          options.suppressControlIndicator === true
        );
        return {
          sessionId,
          windowId: requestedWindowKey,
          tabId: requestedTabId,
          runtime: 'extension',
        };
      }

      const hasWindowTargetMismatch = Boolean(
        trackedWindowId &&
        normalizedRequestedWindowId &&
        trackedWindowId !== normalizedRequestedWindowId &&
        normalizedRequestedWindowId.length > 0
      );
      const hasTabTargetMismatch = Boolean(
        typeof trackedTabId === 'number' &&
        typeof requestedTabId === 'number' &&
        trackedTabId !== requestedTabId
      );
      const hasRequestedTargetMismatch = hasWindowTargetMismatch || hasTabTargetMismatch;

      if (hasRequestedTargetMismatch) {
        if (extensionRecord && typeof requestedTabId === 'number') {
          const tabs =
            requestedExtensionBrowserType === 'safari'
              ? await this.listSafariTabs()
              : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
          const requestedTab = tabs.find(
            tab => typeof tab.id === 'number' && tab.id === requestedTabId
          );
          if (requestedTab && typeof requestedTab.id === 'number') {
            const requestedWindowKey =
              this.resolveExtensionSessionWindowId({
                preferredWindowId: normalizedRequestedWindowId,
                fallbackWindowId: trackedWindowId,
                tabId: requestedTab.id,
                browserWindowId: requestedTab.windowId,
              }) || `ext-${sessionId}`;
            this.trackExtensionSession(
              sessionId,
              options.agentId,
              requestedWindowKey,
              requestedExtensionBrowserType,
              options.browserProfileId,
              requestedTab.id,
              requestedTab.windowId,
              options.suppressControlIndicator === true
            );
            const refreshed = this.getExtensionSession(sessionId);
            return {
              sessionId,
              windowId: refreshed?.windowId ?? requestedWindowKey,
              tabId: requestedTab.id,
              runtime: 'extension',
            };
          }

          const requestedWindowKey =
            this.resolveExtensionSessionWindowId({
              preferredWindowId: normalizedRequestedWindowId,
              fallbackWindowId: trackedWindowId,
              tabId: requestedTabId,
            }) || `ext-${sessionId}`;
          this.trackExtensionSession(
            sessionId,
            options.agentId,
            requestedWindowKey,
            requestedExtensionBrowserType,
            options.browserProfileId,
            requestedTabId,
            undefined,
            options.suppressControlIndicator === true
          );
          console.warn(
            `⚠️ [BrowserAutomationService] ensureSessionForAgent requested tab ${requestedTabId} was not found during mismatch recovery; preserving explicit tab target and refusing fallback to tracked tab ${trackedTabId}.`
          );
          const refreshed = this.getExtensionSession(sessionId);
          return {
            sessionId,
            windowId: refreshed?.windowId ?? requestedWindowKey,
            tabId: requestedTabId,
            runtime: 'extension',
          };
        }

        if (typeof requestedTabId === 'number') {
          throw new Error(
            `ensureSessionForAgent could not resolve requested tab ${requestedTabId} for session ${sessionId}; refusing fallback to tracked targets.`
          );
        }

        throw new Error(
          'Requested browser window does not match the tracked session; refusing fallback to another window.'
        );
      }

      return {
        sessionId,
        windowId: trackedWindowId || normalizedRequestedWindowId || options.windowId,
        ...(typeof trackedTabId === 'number'
          ? { tabId: trackedTabId }
          : typeof requestedTabId === 'number'
            ? { tabId: requestedTabId }
            : {}),
      };
    }

    if (!extensionAllowed) {
      throw new Error(
        'Extension-backed browser automation is unavailable. Playwright fallback is disabled.'
      );
    }

    const windowId = requestedWindowId;
    if (await this.isElectronAutomationWindowTargetAsync(windowId)) {
      this.untrackExtensionSession(sessionId);
      return {
        sessionId,
        windowId,
        ...(typeof explicitRequestedTabId === 'number' ? { tabId: explicitRequestedTabId } : {}),
        runtime: 'playwright',
      };
    }

    const syntheticWebToolWindowId = windowId.startsWith('web-auto-');
    if (syntheticWebToolWindowId) {
      // Keep synthetic custom-tool targets unbound until the first navigation actually opens a tab.
      // Prebinding them to the currently active tab causes cross-tool tab hijacking.
      this.trackExtensionSession(
        sessionId,
        options.agentId,
        windowId,
        requestedExtensionBrowserType,
        options.browserProfileId,
        undefined,
        undefined,
        options.suppressControlIndicator === true
      );
      return {
        sessionId,
        windowId,
        ...(typeof explicitRequestedTabId === 'number' ? { tabId: explicitRequestedTabId } : {}),
        runtime: 'extension',
      };
    }

    const normalizedWindowId = this.normalizeExtensionTargetId(windowId);
    const requestedTabId = explicitRequestedTabId;
    if (normalizedWindowId && typeof requestedTabId !== 'number') {
      return { sessionId, windowId };
    }
    try {
      const tabs =
        requestedExtensionBrowserType === 'safari'
          ? await this.listSafariTabs()
          : await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
      if (!tabs || tabs.length === 0) {
        return {
          sessionId,
          windowId,
          ...(typeof requestedTabId === 'number' ? { tabId: requestedTabId } : {}),
        };
      }
      const activeTab =
        (typeof requestedTabId === 'number'
          ? tabs.find(tab => typeof tab.id === 'number' && tab.id === requestedTabId)
          : undefined) ??
        tabs.find(tab => tab.active) ??
        tabs[0];
      if (typeof requestedTabId === 'number' && (!activeTab || activeTab.id !== requestedTabId)) {
        console.warn(
          `⚠️ [BrowserAutomationService] ensureSessionForAgent requested tab ${requestedTabId} was not found; refusing fallback to another tab.`
        );
        return {
          sessionId,
          windowId,
          ...(typeof requestedTabId === 'number' ? { tabId: requestedTabId } : {}),
        };
      }
      const resolvedTabId = typeof activeTab?.id === 'number' ? activeTab.id : undefined;
      const fallbackWindowId = normalizedWindowId || windowId;
      const windowKey =
        this.resolveExtensionSessionWindowId({
          preferredWindowId: fallbackWindowId,
          tabId: resolvedTabId,
          browserWindowId: activeTab?.windowId,
        }) || `ext-${sessionId}`;
      this.trackExtensionSession(
        sessionId,
        options.agentId,
        windowKey,
        requestedExtensionBrowserType,
        options.browserProfileId,
        resolvedTabId,
        activeTab?.windowId,
        options.suppressControlIndicator === true
      );
      const extensionRecord = this.getExtensionSession(sessionId);
      return {
        sessionId,
        windowId: extensionRecord?.windowId ?? windowKey,
        ...(typeof resolvedTabId === 'number' ? { tabId: resolvedTabId } : {}),
        runtime: 'extension',
      };
    } catch (error) {
      console.warn('⚠️ [BrowserAutomationService] Failed to ensure extension session:', error);
      return {
        sessionId,
        windowId,
        ...(typeof requestedTabId === 'number' ? { tabId: requestedTabId } : {}),
      };
    }
  }

  async attachToOpenBrowserWindowForAgent(options: {
    agentId: string;
    sessionId?: string;
    windowId?: string;
    browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
    browserProfileId?: string;
  }): Promise<{
    sessionId: string;
    windowId: string;
    runtime: BrowserRuntimeVariant;
  } | null> {
    const agentId = typeof options.agentId === 'string' ? options.agentId.trim() : '';
    if (!agentId) {
      return null;
    }

    const requestedSessionId =
      typeof options.sessionId === 'string' && options.sessionId.trim().length > 0
        ? options.sessionId.trim()
        : this.generateSessionId();
    const attached = await this.desktopProvider.attachToOpenWindow(requestedSessionId, {
      agentId,
      browserType: options.browserType,
      windowId: options.windowId,
    });
    if (!attached?.windowId) {
      return null;
    }

    this.trackDesktopSession(
      requestedSessionId,
      agentId,
      attached.windowId,
      options.browserProfileId
    );

    return {
      sessionId: requestedSessionId,
      windowId: attached.windowId,
      runtime: 'desktop',
    };
  }

  resolveSessionIdForAgent(
    agentId?: string,
    requestedSessionId?: string,
    windowId?: string
  ): string | undefined {
    const sessionId = super.resolveSessionIdForAgent(agentId, requestedSessionId, windowId);
    if (this.isElectronAutomationWindowTarget(windowId)) {
      if (requestedSessionId) {
        return sessionId;
      }
      const windowScopedSessionId = super.resolveSessionIdForAgent(agentId, undefined, windowId);
      return windowScopedSessionId ?? sessionId;
    }
    if (sessionId || !windowId) {
      return sessionId;
    }

    const trimmedBrowserId = windowId.trim();
    const extensionWindowSessionId = Array.from(this.extensionSessions.values()).find(
      record => record.windowId === trimmedBrowserId
    )?.sessionId;
    const extensionTargetSessionId =
      this.getExtensionSessionByTargetId(trimmedBrowserId)?.sessionId;
    return (
      this.desktopSessionsByWindowId.get(trimmedBrowserId) ??
      extensionWindowSessionId ??
      extensionTargetSessionId
    );
  }

  async attachDebuggerToTab(
    tabId: number
  ): Promise<{ success: boolean; tabId?: number; error?: string }> {
    return this.chromeExtensionService.attachDebugger(tabId);
  }

  async getConsoleLogSnapshot(
    sessionId: string,
    options?: {
      agentId?: string;
      page?: number;
      pageSize?: number;
      levels?: string[];
      search?: string | null;
      includeArguments?: boolean;
    }
  ): Promise<BrowserConsoleLogSnapshot> {
    if (this.isExtensionAutomationSession(sessionId, options?.agentId)) {
      const page = Math.max(1, options?.page ?? 1);
      const pageSize = Math.max(1, options?.pageSize ?? 50);
      return {
        sessionId,
        page,
        pageSize,
        total: 0,
        totalPages: 0,
        hasMore: false,
        countsByLevel: {},
        filters: {
          levels: options?.levels,
          search: options?.search ?? null,
        },
        entries: [],
        file: {
          hostPath: '',
          assetPath: undefined,
          sharedPath: undefined,
        },
      };
    }
    if (!this.isDesktopAutomationSession(sessionId, options?.agentId)) {
      return super.getConsoleLogSnapshot(sessionId, options);
    }

    const desktopSession = this.getDesktopSession(sessionId);
    if (!desktopSession) {
      throw new Error(`Desktop browser session not found: ${sessionId}`);
    }

    const rawLogs = await this.desktopProvider.getConsoleLogs(sessionId);
    const normalizedLogs: ConsoleLogEntry[] = Array.isArray(rawLogs)
      ? rawLogs.map(entry => ({
          timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Date.now(),
          type: entry.type || 'log',
          text: entry.text || '',
          location: entry.location ?? undefined,
          args: Array.isArray(entry.args) ? entry.args : [],
        }))
      : [];

    const logsWithIndex = normalizedLogs.map((entry, index) => ({ entry, index }));

    const countsByLevel = logsWithIndex.reduce<Record<string, number>>((acc, item) => {
      const key = (item.entry.type || 'log').toLowerCase();
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {});

    const requestedLevels = Array.isArray(options?.levels)
      ? options.levels
          .map(level => level?.toString().trim())
          .filter(level => level)
          .map(level => level!.toLowerCase())
      : [];
    const levelFilter =
      requestedLevels.length > 0 ? new Set<string>(requestedLevels.map(level => level)) : null;

    const searchQuery =
      typeof options?.search === 'string' ? options.search.trim().toLowerCase() : '';

    let filtered = logsWithIndex;

    if (levelFilter) {
      filtered = filtered.filter(item => levelFilter.has((item.entry.type || 'log').toLowerCase()));
    }

    if (searchQuery) {
      filtered = filtered.filter(item => {
        const message = item.entry.text ?? '';
        if (message.toLowerCase().includes(searchQuery)) {
          return true;
        }
        if (item.entry.location && item.entry.location.toLowerCase().includes(searchQuery)) {
          return true;
        }
        if (Array.isArray(item.entry.args) && item.entry.args.length > 0) {
          return item.entry.args.some(arg =>
            this.formatConsoleArgument(arg).toLowerCase().includes(searchQuery)
          );
        }
        return false;
      });
    }

    const sorted = filtered
      .slice()
      .sort((a, b) => (b.entry.timestamp || 0) - (a.entry.timestamp || 0));

    const pageSize = Math.min(Math.max(options?.pageSize ?? 25, 5), 200);
    const total = sorted.length;
    const totalPages = total === 0 ? 1 : Math.max(1, Math.ceil(total / pageSize));
    const requestedPage = Math.max(1, options?.page ?? 1);
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;
    const pageEntries = total > 0 ? sorted.slice(offset, offset + pageSize) : [];

    const includeArgs = options?.includeArguments ?? false;

    const entries = pageEntries.map(item => {
      const formattedArgs = includeArgs
        ? (item.entry.args ?? []).map(arg => this.formatConsoleArgument(arg))
        : [];

      return {
        index: item.index,
        timestamp: new Date(item.entry.timestamp || Date.now()).toISOString(),
        level: item.entry.type || 'log',
        message: item.entry.text ?? '',
        location: item.entry.location ?? null,
        arguments: includeArgs ? formattedArgs : undefined,
        preview: this.formatConsolePreview(item.entry, formattedArgs),
      };
    });

    const hasMore = offset + pageEntries.length < total;

    const sessionPath = this.ensureDesktopSessionPath(
      sessionId,
      desktopSession.agentId,
      desktopSession.windowId
    );
    const sessionPaths = this.buildDesktopSessionPaths(sessionPath);

    const hostPath = sessionPaths.hostPaths?.consoleLogsPath ?? sessionPaths.consoleLogsPath;

    try {
      await fs.promises.mkdir(path.dirname(hostPath), { recursive: true });
      await fs.promises.writeFile(hostPath, JSON.stringify(rawLogs ?? [], null, 2), 'utf-8');
    } catch (error) {
      console.warn(
        `⚠️ [BrowserAutomationService] Unable to persist desktop console logs for ${sessionId}:`,
        error
      );
    }

    const assetPath = this.toSessionAssetUri(hostPath);
    const sharedPath = sessionPaths.consoleLogsPath;

    return {
      sessionId,
      page,
      pageSize,
      total,
      totalPages,
      hasMore,
      countsByLevel,
      filters: {
        levels: levelFilter ? Array.from(levelFilter) : undefined,
        search: searchQuery || null,
      },
      entries,
      file: {
        hostPath,
        assetPath,
        sharedPath,
      },
    };
  }

  getSessionInfo(sessionId: string) {
    if (this.isExtensionAutomationSession(sessionId)) {
      const record = this.getExtensionSession(sessionId);
      if (record) {
        return {
          sessionId: record.sessionId,
          agentId: record.agentId,
          windowId: record.windowId,
          isActive: true,
          url: undefined,
          title: undefined,
          browserType: record.browserType,
          createdAt: new Date(),
        };
      }
    }
    return super.getSessionInfo(sessionId) ?? this.desktopProvider.getSessionInfo(sessionId);
  }

  async listBrowsersForAgent(agentId: string) {
    const browsers = await super.listBrowsersForAgent(agentId);
    const desktopSessions = await this.desktopProvider.listSessionsForAgent(agentId);
    const extensionSessions = Array.from(this.extensionSessions.values())
      .filter(record => record.agentId === agentId)
      .map(record => ({
        windowId: record.windowId,
        sessionId: record.sessionId,
        currentUrl: '',
        title: '',
        runtime: 'chrome' as const,
        createdAt: undefined,
      }));
    return [...browsers, ...desktopSessions, ...extensionSessions];
  }

  async getPageInfo(sessionId: string): Promise<BrowserProviderPageInfo> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const extensionTabId =
        typeof extensionSession?.tabId === 'number' ? extensionSession.tabId : undefined;
      let info: { url?: string; title?: string } | undefined;
      if (typeof extensionTabId !== 'number') {
        return {
          url: '',
          title: '',
        };
      }
      if (extensionSession?.browserType === 'safari') {
        const response = await this.executeSafariBridgeCommand(
          'getPageInfo',
          { tabId: extensionTabId },
          5000
        );
        const payload = response.result as {
          ok?: boolean;
          tab?: { url?: string; title?: string };
        };
        info =
          response.ok && payload?.ok !== false
            ? {
                url: payload.tab?.url,
                title: payload.tab?.title,
              }
            : undefined;
      } else {
        info =
          (await this.chromeExtensionService.getPageInfo({
            tabId: extensionTabId,
            skipAvailabilityCheck: true,
          })) ?? undefined;
      }
      return {
        url: info?.url ?? '',
        title: info?.title ?? '',
      };
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.getPageInfo(sessionId);
    }
    return super.getPageInfo(sessionId);
  }

  override getSessionStats(sessionId: string): any {
    const stats = super.getSessionStats(sessionId);
    if (stats) {
      return stats;
    }

    const extensionSession = this.getExtensionSession(sessionId);
    if (extensionSession) {
      return {
        sessionId,
        agentId: extensionSession.agentId,
        browserProfileId: undefined,
        createdAt: undefined,
        networkRequests: 'captured_via_extension',
        consoleLogs: 0,
        currentUrl: '',
      };
    }

    const desktopSession = this.getDesktopSession(sessionId);
    if (!desktopSession) {
      return null;
    }

    const sessionInfo = this.desktopProvider.getSessionInfo(sessionId);
    return {
      sessionId,
      agentId: desktopSession.agentId,
      browserProfileId: undefined,
      createdAt: sessionInfo?.createdAt,
      networkRequests: 'captured_via_desktop',
      consoleLogs: 0,
      currentUrl: sessionInfo?.url ?? '',
    };
  }

  async getLightweightMetadata(
    sessionId: string,
    options?: {
      url?: string;
      title?: string;
      capturePath?: string;
      traceZipPath?: string;
      agentId?: string;
      windowId?: string;
    }
  ): Promise<{ metadata: BrowserToolMetadata; preview: string }> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const metadata = await this.buildExtensionToolMetadata(sessionId, options);
      const preview = this.formatMetadataPreview(metadata);
      return { metadata, preview };
    }
    if (!this.isDesktopAutomationSession(sessionId)) {
      return super.getLightweightMetadata(sessionId, options);
    }

    const metadata = await this.buildDesktopToolMetadata(sessionId, options);
    const preview = this.formatMetadataPreview(metadata);
    return { metadata, preview };
  }

  async executeJavaScript(
    windowId: string,
    code: string,
    options?: BrowserProviderJavaScriptOptions
  ): Promise<BrowserProviderJavaScriptResult> {
    const trimmedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
    const electronAutomationTarget = this.isElectronAutomationWindowTarget(trimmedWindowId);
    const extensionResult = await this.tryExecuteViaExtension(
      trimmedWindowId,
      code,
      options?.tabId,
      options?.timeoutMs,
      options?.controlIndicatorMutation === true
    );
    if (extensionResult) {
      if (extensionResult.success) {
        console.log('✅ [BrowserAutomationService] JavaScript executed via extension backend');
        return extensionResult;
      }

      console.warn(
        '⚠️ [BrowserAutomationService] Extension backend execution failed:',
        extensionResult.error || 'unknown error'
      );

      return extensionResult;
    }

    if (trimmedWindowId) {
      const playwrightSession = this.getSessionByWindowIdentifier(trimmedWindowId);
      if (playwrightSession) {
        try {
          console.log('🎭 [BrowserAutomationService] Executing JavaScript via Playwright');
          const normalized = ensureFinalExpressionReturns(code);
          const executableCode = normalized.code;
          if (normalized.addedImplicitReturn) {
            console.log(
              '[BrowserAutomationService] Auto-added return statement to capture script result.'
            );
          }

          let targetPage = playwrightSession.page;
          const tabIndex = options?.tabId;
          if (typeof tabIndex === 'number' && Number.isFinite(tabIndex)) {
            const pages = playwrightSession.context.pages();
            const resolvedIndex = Math.trunc(tabIndex);
            if (resolvedIndex < 0 || resolvedIndex >= pages.length) {
              return {
                success: false,
                error: `Tab index ${resolvedIndex} is out of range. Available tabs: 0-${Math.max(
                  pages.length - 1,
                  0
                )}`,
              };
            }
            targetPage = pages[resolvedIndex];
          }

          if (targetPage !== playwrightSession.page) {
            // Keep the session pointer aligned with the explicitly targeted tab so
            // downstream frame capture follows the same page context.
            playwrightSession.page = targetPage;
          }

          const normalizedFrameUrlIncludes =
            typeof options?.frameUrlIncludes === 'string' ? options.frameUrlIncludes.trim() : '';
          const targetExecutionContext = (() => {
            if (!normalizedFrameUrlIncludes) {
              return targetPage.mainFrame();
            }

            const loweredNeedle = normalizedFrameUrlIncludes.toLowerCase();
            const frames = targetPage.frames();
            const matchedFrame = frames.find(frame => {
              try {
                const frameUrl = frame.url().toLowerCase();
                const frameName = frame.name().toLowerCase();
                return frameUrl.includes(loweredNeedle) || frameName.includes(loweredNeedle);
              } catch {
                return false;
              }
            });

            if (matchedFrame) {
              return matchedFrame;
            }

            const nonMainFrames = frames.filter(frame => frame !== targetPage.mainFrame());
            if (nonMainFrames.length === 1) {
              return nonMainFrames[0];
            }

            return null;
          })();

          if (!targetExecutionContext) {
            if (
              normalizedFrameUrlIncludes &&
              this.isElectronAutomationRuntime(playwrightSession.runtime)
            ) {
              const electronFrameResult = await this.executeElectronAutomationFrameJavaScript(
                playwrightSession,
                executableCode,
                normalizedFrameUrlIncludes
              );
              if (electronFrameResult) {
                playwrightSession.lastActivity = Date.now();
                return electronFrameResult;
              }
            }

            const availableFrames = targetPage.frames().map(frame => {
              try {
                return {
                  name: frame.name(),
                  url: frame.url(),
                };
              } catch {
                return {
                  name: '',
                  url: '',
                };
              }
            });
            return {
              success: false,
              error:
                `No frame matched frameUrlIncludes "${normalizedFrameUrlIncludes}". ` +
                `Available frames: ${JSON.stringify(availableFrames)}`,
            };
          }

          const returnValue = await targetExecutionContext.evaluate(
            ({ script }) => {
              const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
              const fn = new AsyncFunction(script);
              return fn();
            },
            { script: executableCode }
          );

          playwrightSession.lastActivity = Date.now();

          return {
            success: true,
            returnValue,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            success: false,
            error: message,
          };
        }
      }

      if (electronAutomationTarget) {
        return {
          success: false,
          error:
            `No active electron-automation browser session found for windowId "${trimmedWindowId}". ` +
            'Attach first with p1_browser navigate runtime="electron-automation".',
        };
      }
    }

    return {
      success: false,
      error:
        'No owned Chrome extension/CDP target is available to execute JavaScript. ' +
        'Open or restore an explicitly owned tab before retrying.',
    };
  }

  async executeStructuredDomAction(
    sessionId: string,
    options: { tabId?: number; action: 'query' | 'type'; [key: string]: unknown }
  ): Promise<{ success: boolean; result?: any; error?: string; tabId?: number } | null> {
    if (!this.isExtensionAutomationSession(sessionId)) return null;
    const extensionSession = this.getExtensionSession(sessionId);
    const tabId = typeof options.tabId === 'number' ? options.tabId : extensionSession?.tabId;
    if (typeof tabId !== 'number') {
      return { success: false, error: 'Structured DOM action requires a tracked tabId' };
    }
    return await this.chromeExtensionService.executeStructuredDomAction({ ...options, tabId });
  }

  /**
   * Populate an <input type="file"> with local file paths.
   *
   * For the Chrome extension backend, this uses CDP DOM.setFileInputFiles (no base64 transfer).
   * For Playwright sessions, this uses page.setInputFiles().
   * For other backends, callers may fall back to JS injection if needed.
   */
  async setFileInputFiles(
    windowId: string,
    selector: string,
    filePaths: string[],
    options?: { tabId?: number }
  ): Promise<{
    success: boolean;
    backend?: BrowserRuntimeVariant;
    error?: string;
    tabId?: number;
    extensionAttempted?: boolean;
  }> {
    const trimmedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
    const normalizedSelector =
      typeof selector === 'string' && selector.trim() ? selector.trim() : 'input[type="file"]';
    const normalizedPaths = Array.isArray(filePaths)
      ? filePaths.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim())
      : [];

    if (normalizedPaths.length === 0) {
      return { success: false, error: 'filePaths is required' };
    }

    let extensionError: string | undefined;
    let extensionAttempted = false;

    // 1) Try Chrome extension CDP path (best-effort; avoids large JS payloads).
    try {
      if (await this.shouldUseChromeExtension(trimmedWindowId)) {
        extensionAttempted = true;
        const extensionSession = this.getExtensionSessionByTargetId(trimmedWindowId);
        const controllerMetadata =
          await this.buildExtensionControllerMetadataForSession(extensionSession);
        const explicitTabId = typeof options?.tabId === 'number' ? options.tabId : undefined;
        const sessionTabId =
          typeof extensionSession?.tabId === 'number' ? extensionSession.tabId : undefined;
        const hasPinnedExtensionTarget =
          Boolean(trimmedWindowId) ||
          explicitTabId !== undefined ||
          sessionTabId !== undefined ||
          typeof extensionSession?.browserWindowId === 'number';
        let resolvedTabId =
          explicitTabId !== undefined
            ? explicitTabId
            : sessionTabId !== undefined
              ? sessionTabId
              : undefined;

        type ExtensionTabSummary = {
          id?: number;
          windowId?: number;
          active?: boolean;
          url?: string;
        };
        let cachedTabs: ExtensionTabSummary[] | null = null;
        const getTabs = async (): Promise<ExtensionTabSummary[]> => {
          if (cachedTabs) return cachedTabs;
          cachedTabs = (await this.chromeExtensionService.listTabs(
            this.withExtensionAvailability()
          )) as ExtensionTabSummary[];
          return cachedTabs;
        };
        const pickScriptableTab = (
          tabs: ExtensionTabSummary[],
          preferredBrowserWindowId?: number
        ): ExtensionTabSummary | undefined => {
          const scriptableTabs = tabs.filter(
            tab => typeof tab.id === 'number' && !this.isExtensionRestrictedUrl(tab.url)
          );
          if (typeof preferredBrowserWindowId === 'number') {
            const sameWindowTabs = scriptableTabs.filter(
              tab => tab.windowId === preferredBrowserWindowId
            );
            if (sameWindowTabs.length > 0) {
              return sameWindowTabs.find(tab => tab.active === true) ?? sameWindowTabs[0];
            }
          }
          return scriptableTabs.find(tab => tab.active === true) ?? scriptableTabs[0];
        };

        // Validate tab id candidates to avoid passing stale or cross-window ids.
        if (typeof resolvedTabId === 'number') {
          try {
            const tabs = await getTabs();
            const matchingTab = tabs.find(
              tab =>
                typeof tab.id === 'number' &&
                tab.id === resolvedTabId &&
                !this.isExtensionRestrictedUrl(tab.url)
            );
            if (!matchingTab) {
              resolvedTabId = undefined;
            }
          } catch {
            // If tab listing fails, keep the existing candidate and let setFileInputFiles return a concrete error.
          }
        }

        if (typeof resolvedTabId !== 'number') {
          try {
            const tabs = await getTabs();
            if (!hasPinnedExtensionTarget) {
              const fallbackTab = pickScriptableTab(tabs);
              resolvedTabId = typeof fallbackTab?.id === 'number' ? fallbackTab.id : undefined;
            }
          } catch {
            resolvedTabId = undefined;
          }
        }

        if (typeof resolvedTabId !== 'number' && hasPinnedExtensionTarget) {
          return {
            success: false,
            backend: 'extension',
            error:
              'Target browser tab could not be resolved for the requested window. Refusing to fall back to the active tab.',
            extensionAttempted: true,
          };
        }
        if (typeof resolvedTabId !== 'number') {
          return {
            success: false,
            backend: 'extension',
            error:
              'No scriptable browser tab is available for file upload. Navigate to a regular web page first.',
            extensionAttempted: true,
          };
        }

        const attemptSetOnTab = async (tabId: number | undefined) =>
          this.chromeExtensionService.setFileInputFiles({
            ...controllerMetadata,
            tabId,
            selector: normalizedSelector,
            filePaths: normalizedPaths,
            skipAvailabilityCheck: true,
          });

        const result = await attemptSetOnTab(resolvedTabId);

        if (result.success) {
          if (extensionSession) {
            const updatedTabId = typeof result.tabId === 'number' ? result.tabId : resolvedTabId;
            if (typeof updatedTabId === 'number') {
              this.updateExtensionSessionTab(extensionSession.sessionId, updatedTabId);
            }
          }
          return {
            success: true,
            backend: 'extension',
            tabId: result.tabId ?? resolvedTabId,
            extensionAttempted: true,
          };
        }

        extensionError = result.error || 'Failed to set file input files via extension';
      }
    } catch (error) {
      // Best-effort only; fall through.
      extensionError = error instanceof Error ? error.message : String(error);
      console.warn(
        '⚠️ [BrowserAutomationService] setFileInputFiles via extension failed; falling back:',
        extensionError
      );
    }

    // 2) Try Playwright (path-based; no base64).
    if (trimmedWindowId) {
      const playwrightSession = this.getSessionByWindowIdentifier(trimmedWindowId);
      if (playwrightSession) {
        try {
          let targetPage = playwrightSession.page;
          const tabIndex = options?.tabId;
          if (typeof tabIndex === 'number' && Number.isFinite(tabIndex)) {
            const pages = playwrightSession.context.pages();
            const resolvedIndex = Math.trunc(tabIndex);
            if (resolvedIndex < 0 || resolvedIndex >= pages.length) {
              return {
                success: false,
                backend: 'playwright',
                error: `Tab index ${resolvedIndex} is out of range. Available tabs: 0-${Math.max(
                  pages.length - 1,
                  0
                )}`,
                extensionAttempted,
              };
            }
            targetPage = pages[resolvedIndex];
          }

          await targetPage.setInputFiles(normalizedSelector, normalizedPaths);
          playwrightSession.lastActivity = Date.now();
          return { success: true, backend: 'playwright' };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { success: false, backend: 'playwright', error: message, extensionAttempted };
        }
      }
    }

    const resolvedBackend = extensionAttempted ? ('extension' as BrowserRuntimeVariant) : undefined;
    return {
      success: false,
      backend: resolvedBackend,
      error: extensionError || 'No available backend to set file inputs for this window/session.',
      extensionAttempted,
    };
  }

  async clickAtCoordinates(
    sessionId: string,
    x: number,
    y: number,
    options?: {
      implicitWaitMs?: number;
      tabId?: number;
      clickType?: 'left' | 'right' | 'double';
    }
  ): Promise<any> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const tabId = typeof options?.tabId === 'number' ? options.tabId : extensionSession?.tabId;
      const clickType = options?.clickType ?? 'left';
      if (typeof tabId !== 'number') {
        return {
          success: false,
          error:
            'Extension click requires a tracked tabId. Navigate first (or pass tabId explicitly).',
          clickedAt: { x, y },
          tabId: undefined,
        };
      }
      if (extensionSession?.browserType === 'safari') {
        return {
          success: false,
          error: 'Safari extension click is unsupported without real native dispatch',
          clickedAt: { x, y },
          tabId,
        };
      }
      const clickMetadataStarted = Date.now();
      const controllerMetadata =
        await this.buildExtensionControllerMetadataForSession(extensionSession);
      const clickInputStarted = Date.now();
      const button = clickType === 'right' ? 'right' : 'left';
      const clickCount = clickType === 'double' ? 2 : 1;
      const cdpResult = await this.chromeExtensionService.dispatchMouseClick({
        ...controllerMetadata,
        tabId,
        x: Math.round(x),
        y: Math.round(y),
        button,
        clickCount,
        skipAvailabilityCheck: true,
      });
      console.log(
        '[BrowserInputTiming]',
        JSON.stringify({
          action: 'click',
          metadataMs: clickInputStarted - clickMetadataStarted,
          nativeMs: Date.now() - clickInputStarted,
          success: cdpResult.success,
        })
      );
      if (cdpResult.success) {
        const resolvedTabId = typeof tabId === 'number' ? tabId : cdpResult.tabId;
        if (extensionSession && typeof resolvedTabId === 'number') {
          this.updateExtensionSessionTab(sessionId, resolvedTabId);
          this.persistCreatedPopupOwnership(extensionSession, resolvedTabId, cdpResult.createdTabs);
        }
        return {
          success: true,
          clickedAt: { x, y },
          tabId: resolvedTabId,
        };
      }
      return {
        success: false,
        error: cdpResult.error || 'CDP mouse click failed',
        clickedAt: { x, y },
        tabId,
      };
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      return {
        success: false,
        error:
          'Browser click requires an addressable extension tab; refusing native desktop input fallback.',
        clickedAt: { x, y },
        tabId: undefined,
      };
    }
    return super.clickAtCoordinates(sessionId, x, y, options);
  }

  async pressBrowserKey(
    sessionId: string,
    key: 'Tab' | 'Enter' | 'Escape',
    options: { tabId?: number; abortSignal?: AbortSignal } = {}
  ): Promise<{ success: boolean; error?: string; tabId?: number }> {
    if (!this.isExtensionAutomationSession(sessionId)) {
      return await super.typeWithSpecialKeys(sessionId, '', {
        specialKeys: [key],
        abortSignal: options.abortSignal,
      });
    }

    const extensionSession = this.getExtensionSession(sessionId);
    const tabId = options.tabId ?? extensionSession?.tabId;
    if (typeof tabId !== 'number') {
      return { success: false, error: 'Browser key press requires a tracked tabId' };
    }
    if (extensionSession?.browserType === 'safari') {
      return { success: false, error: 'Safari extension key press is unsupported', tabId };
    }

    return await this.withExtensionTabTypingLock(tabId, async () => {
      let resolvedTabId = tabId;
      const controllerMetadata =
        await this.buildExtensionControllerMetadataForSession(extensionSession);
      try {
        await CdpBrowserAutomationService.pressKeyViaCdp(key, async params => {
          if (options.abortSignal?.aborted) {
            throw options.abortSignal.reason instanceof Error
              ? options.abortSignal.reason
              : new Error('Browser key press cancelled');
          }
          const result = await this.chromeExtensionService.dispatchKeyEvent({
            ...controllerMetadata,
            tabId: resolvedTabId,
            skipAvailabilityCheck: true,
            ...params,
          });
          if (!result.success) {
            throw new Error(result.error || `Failed to dispatch ${key}`);
          }
          if (typeof result.tabId === 'number') {
            resolvedTabId = result.tabId;
            if (extensionSession) this.updateExtensionSessionTab(sessionId, resolvedTabId);
          }
        });
        return { success: true, tabId: resolvedTabId };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
          tabId: resolvedTabId,
        };
      }
    });
  }

  async typeWithSpecialKeys(
    sessionId: string,
    text: string,
    options: {
      typingDelayMs?: number;
      pressEnter?: boolean;
      specialKeys?: string[];
      clearBehavior?: 'none' | 'selectAllDelete';
      tabId?: number;
      abortSignal?: AbortSignal;
    } = {}
  ): Promise<any> {
    const typingDelayMs = options.typingDelayMs ?? 0;
    if (!Number.isFinite(typingDelayMs) || typingDelayMs < 0 || typingDelayMs > 1000) {
      throw new Error('typingDelayMs must be a number between 0 and 1000');
    }
    const throwIfAbortRequested = () => {
      const abortSignal = options.abortSignal;
      if (!abortSignal?.aborted) {
        return;
      }
      throw abortSignal.reason instanceof Error
        ? abortSignal.reason
        : new Error('Browser typing cancelled');
    };
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const tabId = typeof options.tabId === 'number' ? options.tabId : extensionSession?.tabId;
      const shouldClear = options.clearBehavior === 'selectAllDelete';
      const pressEnter = Boolean(options.pressEnter);
      const specialKeys = options.specialKeys ?? [];
      if (typeof tabId !== 'number') {
        return {
          success: false,
          error:
            'Extension typing requires a tracked tabId. Navigate first (or pass tabId explicitly).',
          typedText: text,
          typingMethod: 'unsupported',
          tabId: undefined,
        };
      }
      return await this.withExtensionTabTypingLock(tabId, async () => {
        throwIfAbortRequested();
        let resolvedTabId = tabId;
        const controllerMetadata =
          await this.buildExtensionControllerMetadataForSession(extensionSession);

        const updateResolvedTabId = (candidate?: number): void => {
          if (typeof candidate !== 'number') {
            return;
          }
          resolvedTabId = candidate;
          if (extensionSession) {
            this.updateExtensionSessionTab(sessionId, candidate);
          }
        };

        if (extensionSession?.browserType === 'safari') {
          return {
            success: false,
            error: 'Safari extension typing is unsupported without real native dispatch',
            typedText: text,
            typingMethod: 'unsupported',
            tabId: resolvedTabId,
          };
        }

        const activeEditableCheck = await this.chromeExtensionService.executeJavaScript(
          `(() => {
          const isElementNode = (el) =>
            !!el && typeof el === 'object' && Number(el.nodeType) === 1;
          const isEditable = (el) => {
            if (!isElementNode(el)) return false;
            const tagName = String(el.tagName || '').toLowerCase();
            if (tagName === 'textarea') return true;
            if (tagName === 'input') {
              const type = String(el.type || 'text').toLowerCase();
              return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'hidden'].includes(type);
            }
            if (el.isContentEditable === true) return true;
            const role = String(el.getAttribute && el.getAttribute('role') || '').toLowerCase();
            return role === 'textbox';
          };
          const describe = (el) => ({
            tagName: isElementNode(el) ? String(el.tagName || '').toLowerCase() : '',
            id: isElementNode(el) ? String(el.id || '') : '',
            role: isElementNode(el) ? String(el.getAttribute && el.getAttribute('role') || '') : '',
          });
          const active = document.activeElement;
          let editable = isEditable(active);
          const explicitlyInteractiveRemoteStream =
            isElementNode(active) &&
            String(
              active.getAttribute &&
                active.getAttribute('data-aglit-remote-stream-interactive') ||
                ''
            ).toLowerCase() === 'true';
          let remoteControlSurface =
            isElementNode(active) &&
            String(active.getAttribute && active.getAttribute('role') || '').toLowerCase() === 'application' &&
            (explicitlyInteractiveRemoteStream ||
              (typeof active.querySelector === 'function' && Boolean(active.querySelector('video'))));
          let activeDescriptor = describe(active);

          if (!editable && active instanceof HTMLIFrameElement) {
            try {
              const frameDoc = active.contentDocument;
              const frameActive = frameDoc?.activeElement || null;
              if (isEditable(frameActive)) {
                editable = true;
                const frameDescriptor = describe(frameActive);
                activeDescriptor = {
                  tagName: frameDescriptor.tagName
                    ? 'iframe>' + frameDescriptor.tagName
                    : 'iframe',
                  id: frameDescriptor.id,
                  role: frameDescriptor.role,
                };
              }
            } catch {
              // Ignore cross-origin frame access failures.
            }
          }

          return {
            hasActive: Boolean(active),
            isEditable: editable,
            isRemoteControlSurface: remoteControlSurface,
            tagName: activeDescriptor.tagName,
            id: activeDescriptor.id,
            role: activeDescriptor.role,
          };
        })()`,
          {
            ...controllerMetadata,
            tabId: resolvedTabId,
            skipAvailabilityCheck: true,
          }
        );
        updateResolvedTabId(activeEditableCheck.tabId);
        const activeEditablePayload =
          activeEditableCheck.success &&
          activeEditableCheck.result &&
          typeof activeEditableCheck.result === 'object'
            ? (activeEditableCheck.result as Record<string, unknown>)
            : null;
        if (
          !activeEditablePayload ||
          (activeEditablePayload.isEditable !== true &&
            activeEditablePayload.isRemoteControlSurface !== true)
        ) {
          const activeDescriptor = activeEditablePayload
            ? `${String(activeEditablePayload.tagName || 'unknown')}${String(activeEditablePayload.id || '') ? `#${String(activeEditablePayload.id)}` : ''}`
            : 'unknown';
          throw new Error(`No active element is editable (active=${activeDescriptor})`);
        }

        const dispatchKeyEvent = async (params: CdpDispatchKeyEventParams): Promise<void> => {
          throwIfAbortRequested();
          const result = await this.chromeExtensionService.dispatchKeyEvent({
            ...controllerMetadata,
            tabId: resolvedTabId,
            skipAvailabilityCheck: true,
            ...params,
          });
          updateResolvedTabId(result.tabId);
          if (!result.success) {
            throw new Error(result.error || `Failed to dispatch CDP key event (${params.type})`);
          }
        };
        const keyDelayMs = typingDelayMs;
        const keyDelayJitterMs = 0;
        // Remote control surfaces need keyboard events to forward input to the guest.
        const useInstantInsertion = keyDelayMs === 0 && activeEditablePayload.isEditable === true;

        try {
          const capabilities =
            keyDelayMs > 0 && text.length <= 100
              ? ((await this.chromeExtensionService.getExtensionStatus()).capabilities ?? [])
              : [];
          const pacedEvents: Array<Record<string, unknown>> = [];
          const usePacedBatch = capabilities.includes('pacedKeyEvents');
          await CdpBrowserAutomationService.runCdpTypingSequence({
            text,
            ...(useInstantInsertion ? {
              dispatchText: async (textChunk: string) => {
                throwIfAbortRequested();
                const result = await this.chromeExtensionService.insertText({
                  ...controllerMetadata,
                  tabId: resolvedTabId,
                  skipAvailabilityCheck: true,
                  text: textChunk,
                });
                updateResolvedTabId(result.tabId);
                if (!result.success) throw new Error(result.error || 'Native text insertion failed; input was not replayed');
              },
            } : {}),
            clearBeforeType: shouldClear,
            pressEnter,
            specialKeys,
            throwIfCancelled: throwIfAbortRequested,
            dispatchKeyEvent: usePacedBatch
              ? async params => {
                  const { type, ...event } = params;
                  pacedEvents.push({ ...event, keyEventType: type });
                }
              : dispatchKeyEvent,
            keyDelayMs,
            keyDelayJitterMs,
            ...(usePacedBatch
              ? {
                  sleep: async (delay: number) => {
                    const last = pacedEvents[pacedEvents.length - 1];
                    if (last) last.delayAfterMs = Number(last.delayAfterMs ?? 0) + delay;
                  },
                }
              : {}),
          });
          if (usePacedBatch && pacedEvents.length) {
            throwIfAbortRequested();
            const result = await this.chromeExtensionService.dispatchKeyEvent({
              ...controllerMetadata,
              tabId: resolvedTabId,
              skipAvailabilityCheck: true,
              events: pacedEvents,
            });
            updateResolvedTabId(result.tabId);
            if (!result.success)
              throw new Error(result.error || 'Paced typing failed; input was not replayed');
          }

          return {
            success: true,
            typedText: text,
            typingMethod: useInstantInsertion ? 'cdp-insert-text' : usePacedBatch ? 'cdp-paced-batch' : 'cdp-dispatch',
            tabId: resolvedTabId,
          };
        } catch (error) {
          const cdpError = error instanceof Error ? error.message : String(error);
          return {
            success: false,
            error: cdpError || 'CDP typing failed',
            typedText: text,
            typingMethod: 'cdp-failed',
            tabId: resolvedTabId,
          };
        }
      });
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      return {
        success: false,
        error:
          'Browser typing requires an addressable extension tab; refusing native desktop input fallback.',
        typedText: text,
        typingMethod: 'unsupported',
        tabId: undefined,
      };
    }
    return super.typeWithSpecialKeys(sessionId, text, options);
  }

  async scrollBy(
    sessionId: string,
    deltas: { deltaX?: number; deltaY?: number },
    options?: { tabId?: number; x?: number; y?: number }
  ): Promise<void> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const tabId = typeof options?.tabId === 'number' ? options.tabId : extensionSession?.tabId;
      if (typeof tabId !== 'number') {
        throw new Error(
          'Extension scroll requires a tracked tabId. Navigate first (or pass tabId explicitly).'
        );
      }
      const deltaX = Number(deltas.deltaX ?? 0);
      const deltaY = Number(deltas.deltaY ?? 0);
      const controllerMetadata =
        await this.buildExtensionControllerMetadataForSession(extensionSession);
      if (extensionSession?.browserType === 'safari') {
        const extensionWindowId = extensionSession.windowId ?? `ext-${sessionId}`;
        await this.executeJavaScript(extensionWindowId, `window.scrollBy(${deltaX}, ${deltaY});`, {
          tabId,
        });
        return;
      }
      const cdpResult = await this.chromeExtensionService.dispatchMouseWheel({
        ...controllerMetadata,
        tabId,
        x: options?.x,
        y: options?.y,
        deltaX,
        deltaY,
        skipAvailabilityCheck: true,
      });
      let resolvedTabId: number | undefined = tabId ?? cdpResult.tabId;
      if (!cdpResult.success) {
        if (options?.x !== undefined || options?.y !== undefined) {
          throw new Error(cdpResult.error || 'Targeted mouse wheel dispatch failed');
        }
        const code = `window.scrollBy(${deltaX}, ${deltaY});`;
        const jsResult = await this.chromeExtensionService.executeJavaScript(
          code,
          this.withExtensionAvailability({
            ...controllerMetadata,
            tabId,
            controlIndicatorMutation: true,
          })
        );
        if (typeof resolvedTabId !== 'number') {
          resolvedTabId = jsResult.tabId;
        }
      }
      if (extensionSession && typeof resolvedTabId === 'number') {
        this.updateExtensionSessionTab(sessionId, resolvedTabId);
      }
      return;
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      throw new Error(
        'Browser scrolling requires an addressable extension tab; refusing native desktop input fallback.'
      );
    }
    await super.scrollBy(sessionId, deltas);
  }

  triggerBackgroundCapture(
    sessionId: string,
    url?: string,
    toolName?: string,
    agentId?: string,
    windowId?: string
  ): void {
    if (this.isDesktopAutomationSession(sessionId, agentId, windowId)) {
      // Desktop automation already streams in the background; skip Playwright-specific capture logic.
      return;
    }
    if (this.isExtensionAutomationSession(sessionId, agentId, windowId)) {
      void this.captureExtensionLiveFrame(sessionId, agentId, windowId, toolName).catch(() => {
        // Best-effort; errors are logged inside captureExtensionLiveFrame.
      });
      return;
    }
    if (agentId) {
      void this.capturePlaywrightLiveFrame(sessionId, agentId, windowId, toolName).catch(() => {
        // Best-effort; errors are logged inside capturePlaywrightLiveFrame.
      });
    }
    super.triggerBackgroundCapture(sessionId, url, toolName, agentId, windowId);
  }

  async captureBrowserLiveFrameNow(
    sessionId: string,
    agentId?: string,
    windowId?: string,
    toolName?: string,
    tabId?: string | number
  ): Promise<void> {
    if (this.isDesktopAutomationSession(sessionId, agentId, windowId)) {
      return;
    }
    if (this.isExtensionAutomationSession(sessionId, agentId, windowId)) {
      await this.captureExtensionLiveFrame(sessionId, agentId, windowId, toolName, tabId);
      return;
    }
    await this.capturePlaywrightLiveFrame(sessionId, agentId, windowId, toolName);
  }

  // Publish the explicit view image without capturing again or changing an
  // existing user-requested continuous stream's lifecycle or controls.
  async publishBrowserViewFrame(options: {
    sessionId: string;
    agentId: string;
    windowId: string;
    tabId?: number;
    screenshotPath: string;
    pageUrl?: string;
    pageTitle?: string;
  }): Promise<void> {
    const { sessionId, agentId, windowId, tabId, screenshotPath, pageUrl, pageTitle } = options;
    const extensionSession = this.getExtensionSession(sessionId);
    const streamId = extensionSession ? this.getExtensionStreamId(tabId ?? windowId) : windowId;
    const browserType = extensionSession?.browserType ?? 'chrome';
    const standardSiteMetadata =
      browserType === 'chrome' && typeof tabId === 'number'
        ? await this.probeExtensionPagePresentation(tabId)
        : await this.resolveStandardBrowserSiteMetadata(sessionId);
    const presentation = await this.resolveBrowserStreamPresentation({
      browserType,
      pageUrl,
      pageTitle,
      standardSiteName: standardSiteMetadata?.siteName,
      standardFaviconUrl: standardSiteMetadata?.faviconUrl,
    });
    const timestamp = Date.now();
    const frames: VisualFrame[] = [
      {
        type: 'visual',
        path:
          this.toSessionAssetUri(screenshotPath) ??
          this.toSharedPath(screenshotPath) ??
          screenshotPath,
        timestamp,
      },
    ];
    const controller = container.resolve<LiveStreamControllerService>(LiveStreamControllerService);
    const existing = controller.getStreamState(agentId, sessionId)?.[streamId];
    const event = {
      streamId,
      sessionId,
      agentId,
      ...presentation,
      windowId,
      ...(tabId === undefined ? {} : { tabId: String(tabId) }),
      url: pageUrl,
      tabUrl: pageUrl,
      timestamp,
      frames,
    };
    await controller.publishEvent(agentId, sessionId, event, { forceFrameBroadcast: true });
    await controller.persistStreamSnapshot({
      agentId,
      sessionId,
      streamId,
      streamType: 'browser',
      snapshot: {
        ...existing,
        ...event,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
        status: existing?.status ?? 'running',
      },
    });
  }

  async captureExtensionLiveFrameNow(
    sessionId: string,
    agentId?: string,
    windowId?: string,
    toolName?: string,
    tabId?: string | number
  ): Promise<void> {
    await this.captureExtensionLiveFrame(sessionId, agentId, windowId, toolName, tabId);
  }

  private async captureExtensionLiveFrame(
    sessionId: string,
    agentId?: string,
    windowId?: string,
    toolName?: string,
    tabId?: string | number
  ): Promise<void> {
    if (!agentId || !sessionId) {
      return;
    }

    const extensionSession = this.getExtensionSession(sessionId);
    const requestedTabId =
      typeof tabId === 'number' && Number.isFinite(tabId)
        ? Math.trunc(tabId)
        : typeof tabId === 'string' && /^\d+$/.test(tabId.trim())
          ? Number.parseInt(tabId.trim(), 10)
          : undefined;
    const rawWindowId = (windowId ?? extensionSession?.windowId ?? '').trim();
    const normalizedWindowId = this.normalizeExtensionTargetId(rawWindowId);
    const extensionSessionTabId =
      typeof extensionSession?.tabId === 'number' ? extensionSession.tabId : undefined;
    // Browser live streams are tab-scoped. Numeric target IDs can be either tab
    // ids or Chrome window ids, so resolve them through the extension tab list.
    const extensionTabId =
      extensionSession?.browserType === 'safari'
        ? (requestedTabId ?? extensionSessionTabId)
        : await this.resolveChromeExtensionTabId({
            extensionSession,
            requestedTabId,
            requestedTargetId: normalizedWindowId,
            allowActiveFallback: !normalizedWindowId && typeof extensionSessionTabId !== 'number',
          }).catch(() => requestedTabId ?? extensionSessionTabId);
    if (extensionSession?.browserType !== 'safari' && extensionTabId === undefined) {
      return;
    }
    const resolvedWindowId = this.resolveExtensionStreamWindowId(
      sessionId,
      requestedTabId == null ? undefined : normalizedWindowId,
      extensionTabId !== undefined ? String(extensionTabId) : undefined
    );
    const streamWindowId =
      resolvedWindowId ??
      (this.isNumericWindowId(extensionSession?.windowId) ? extensionSession?.windowId : undefined);
    if (!streamWindowId) {
      return;
    }
    // Keep browser stream identity tab-scoped when available to prevent cross-tab frame merges.
    const streamId = this.getExtensionStreamId(extensionTabId ?? streamWindowId);
    const captureKey = `${sessionId}:${extensionTabId ?? streamWindowId}`;
    const lastCaptureAt = this.extensionLastCaptureAt.get(captureKey);
    const now = Date.now();
    if (
      lastCaptureAt &&
      now - lastCaptureAt < BrowserAutomationService.EXTENSION_CAPTURE_COOLDOWN_MS
    ) {
      this.logExtensionCaptureState('skipped_cooldown', {
        sessionId,
        agentId,
        streamId,
        windowId: streamWindowId,
        tabId: extensionTabId,
        captureKey,
        toolName,
        detail: `remainingMs=${Math.max(
          0,
          BrowserAutomationService.EXTENSION_CAPTURE_COOLDOWN_MS - (now - lastCaptureAt)
        )}`,
      });
      return;
    }
    const existingCapture = this.extensionCaptureInFlight.get(captureKey);
    if (existingCapture) {
      this.logExtensionCaptureState('await_inflight', {
        sessionId,
        agentId,
        streamId,
        windowId: streamWindowId,
        tabId: extensionTabId,
        captureKey,
        toolName,
      });
      return await existingCapture;
    }
    this.extensionLastCaptureAt.set(captureKey, now);
    const capturePromise = (async () => {
      const captureStartedAtMs = Date.now();
      this.logExtensionCaptureState('started', {
        sessionId,
        agentId,
        streamId,
        windowId: streamWindowId,
        tabId: extensionTabId,
        captureKey,
        toolName,
      });
      const captureCore = async () => {
        const controllerMetadata =
          await this.buildExtensionControllerMetadataForSession(extensionSession);
        if (extensionSession?.browserType !== 'safari' && typeof extensionTabId !== 'number') {
          return;
        }
        let screenshot =
          extensionSession?.browserType === 'safari'
            ? await this.captureSafariExtensionScreenshot()
            : await this.chromeExtensionService.captureScreenshot({
                ...controllerMetadata,
                tabId: extensionTabId,
                skipAvailabilityCheck: true,
              });
        if (
          extensionSession?.browserType !== 'safari' &&
          requestedTabId === undefined &&
          !screenshot.success &&
          /No tab with id:/i.test(screenshot.error || '')
        ) {
          const recoveredTabId = await this.resolveChromeExtensionTabId({
            extensionSession,
            requestedTargetId: normalizedWindowId,
            allowActiveFallback: true,
          }).catch(() => undefined);
          if (typeof recoveredTabId === 'number' && recoveredTabId !== extensionTabId) {
            screenshot = await this.chromeExtensionService.captureScreenshot({
              ...controllerMetadata,
              tabId: recoveredTabId,
              skipAvailabilityCheck: true,
            });
          }
        }
        if (!screenshot.success || !screenshot.dataUrl) {
          const screenshotError =
            typeof screenshot.error === 'string' ? screenshot.error : 'unknown error';
          if (BrowserAutomationService.CAPTURE_CONTENTION_PATTERN.test(screenshotError)) {
            this.logExtensionCaptureState('contention', {
              sessionId,
              agentId,
              streamId,
              windowId: streamWindowId,
              tabId: extensionTabId,
              captureKey,
              toolName,
              detail: screenshotError,
            });
            return;
          }
          console.warn(
            `⚠️ [BrowserAutomationService] Extension live frame capture failed: ${screenshotError}`
          );
          return;
        }

        const base64 = screenshot.dataUrl.split(',')[1] ?? '';
        if (!base64) {
          return;
        }

        const sanitizedStreamId = this.sanitizeWindowIdForPath(streamId);
        const framesDir = this.storageManagerRef.getFullFilePath(
          [
            'sessions',
            sessionId,
            'browsers',
            sanitizedStreamId,
            'live-stream',
            'browser',
            sanitizedStreamId,
          ],
          { ensureDirectory: true }
        );

        const timestamp = Date.now();
        const filename = `frame-${timestamp}-${Math.random().toString(36).slice(2, 8)}.png`;
        const hostPath = path.join(framesDir, filename);
        await fs.promises.writeFile(hostPath, Buffer.from(base64, 'base64'));

        const framePath = this.toSessionAssetUri(hostPath) ?? hostPath;
        const frameEntry: VisualFrame = {
          type: 'visual',
          path: framePath,
          timestamp,
        };

        let pageTitle: string | undefined;
        let pageUrl: string | undefined;
        if (extensionSession?.browserType !== 'safari' && typeof extensionTabId === 'number') {
          const pageInfo = await this.chromeExtensionService.getPageInfo({
            tabId: extensionTabId,
            skipAvailabilityCheck: true,
            timeoutMs: 1_500,
          });
          pageTitle = typeof pageInfo?.title === 'string' ? pageInfo.title : undefined;
          pageUrl = typeof pageInfo?.url === 'string' ? pageInfo.url : undefined;
        }

        const browserType = extensionSession?.browserType ?? 'chrome';
        const standardSiteMetadata =
          browserType === 'chrome' && typeof extensionTabId === 'number'
            ? await this.probeExtensionPagePresentation(extensionTabId)
            : null;
        const { appId, appName, appIcon, tabName, windowName } =
          await this.resolveBrowserStreamPresentation({
            browserType,
            pageUrl,
            pageTitle,
            standardSiteName: standardSiteMetadata?.siteName,
            standardFaviconUrl: standardSiteMetadata?.faviconUrl,
          });

        const liveStreamController = container.resolve<LiveStreamControllerService>(
          LiveStreamControllerService
        );
        await liveStreamController.publishEvent(agentId, sessionId, {
          streamId,
          sessionId,
          agentId,
          appId,
          appName,
          appIcon,
          tabId: typeof extensionTabId === 'number' ? String(extensionTabId) : undefined,
          tabName,
          url: pageUrl,
          tabUrl: pageUrl,
          windowId: streamWindowId,
          windowName,
          timestamp,
          frames: [frameEntry],
        });

        await liveStreamController.persistStreamSnapshot({
          agentId,
          sessionId,
          streamId,
          streamType: 'browser',
          snapshot: {
            streamId,
            sessionId,
            agentId,
            appId,
            appName,
            appIcon,
            tabId: typeof extensionTabId === 'number' ? String(extensionTabId) : undefined,
            tabName,
            url: pageUrl,
            tabUrl: pageUrl,
            windowId: streamWindowId,
            windowName,
            timestamp,
            updatedAt: timestamp,
            status: 'running',
            frames: [frameEntry],
          },
        });

        console.log(
          `✅ [BrowserAutomationService] Captured extension live frame for ${streamId}${
            toolName ? ` (${toolName})` : ''
          }`
        );
        const captureDurationMs = Date.now() - captureStartedAtMs;
        if (captureDurationMs >= 800 || BrowserAutomationService.CAPTURE_DEBUG) {
          this.logExtensionCaptureState('completed', {
            sessionId,
            agentId,
            streamId,
            windowId: streamWindowId,
            tabId: extensionTabId,
            captureKey,
            toolName,
            detail: `durationMs=${captureDurationMs}`,
          });
        }
      };

      if (extensionSession?.browserType !== 'safari' && typeof extensionTabId === 'number') {
        await this.withExtensionTabOperationLock(extensionTabId, captureCore);
        return;
      }

      await captureCore();
    })();
    this.extensionCaptureInFlight.set(captureKey, capturePromise);
    try {
      await capturePromise;
    } finally {
      this.extensionCaptureInFlight.delete(captureKey);
    }
  }

  private async capturePlaywrightLiveFrame(
    sessionId: string,
    agentId?: string,
    windowId?: string,
    toolName?: string
  ): Promise<void> {
    if (!agentId || !sessionId) {
      return;
    }

    const sessionInfo = this.getSessionInfo(sessionId);
    if (!sessionInfo) {
      return;
    }

    const resolvedWindowId = (windowId ?? sessionInfo.windowId ?? '').trim();
    if (!resolvedWindowId || this.isElectronAutomationWindowTarget(resolvedWindowId)) {
      return;
    }

    const streamId = resolvedWindowId;
    const captureKey = `${sessionId}:${streamId}`;
    const lastCaptureAt = this.playwrightLastCaptureAt.get(captureKey);
    const now = Date.now();
    if (
      lastCaptureAt &&
      now - lastCaptureAt < BrowserAutomationService.PLAYWRIGHT_CAPTURE_COOLDOWN_MS
    ) {
      return;
    }
    const existingCapture = this.playwrightCaptureInFlight.get(captureKey);
    if (existingCapture) {
      return await existingCapture;
    }
    this.playwrightLastCaptureAt.set(captureKey, now);

    const capturePromise = (async () => {
      const sanitizedStreamId = this.sanitizeWindowIdForPath(streamId);
      const framesDir = this.storageManagerRef.getFullFilePath(
        [
          'agents',
          agentId,
          'sessions',
          sessionId,
          'browsers',
          sanitizedStreamId,
          'live-stream',
          'browser',
          sanitizedStreamId,
        ],
        { ensureDirectory: true }
      );

      const timestamp = Date.now();
      const filename = `frame-${timestamp}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const hostPath = path.join(framesDir, filename);
      const screenshot = await this.screenshot(sessionId, hostPath, {
        allowFocus: false,
      });
      if (!screenshot.success || !screenshot.screenshotPath) {
        console.warn(
          `⚠️ [BrowserAutomationService] Playwright live frame capture failed: ${
            screenshot.error || 'unknown error'
          }`
        );
        return;
      }

      const framePath =
        this.toSessionAssetUri(screenshot.screenshotPath) ?? screenshot.screenshotPath;
      const frameEntry: VisualFrame = {
        type: 'visual',
        path: framePath,
        timestamp,
      };

      let pageTitle = '';
      let pageUrl = '';
      try {
        const pageInfo = await this.getPageInfo(sessionId);
        pageTitle = pageInfo.title ?? '';
        pageUrl = pageInfo.url ?? '';
      } catch {
        // Ignore lookup errors; we'll still publish the frame.
      }
      const standardSiteMetadata = await this.resolveStandardBrowserSiteMetadata(sessionId);

      const browserType =
        sessionInfo?.browserType === 'safari' ? 'safari' : ('chrome' as ExtensionBrowserType);
      const { appId, appName, appIcon, tabName, windowName } =
        await this.resolveBrowserStreamPresentation({
          browserType,
          pageUrl,
          pageTitle,
          standardSiteName: standardSiteMetadata?.siteName,
          standardFaviconUrl: standardSiteMetadata?.faviconUrl,
        });

      const liveStreamController = container.resolve<LiveStreamControllerService>(
        LiveStreamControllerService
      );
      await liveStreamController.publishEvent(agentId, sessionId, {
        streamId,
        sessionId,
        agentId,
        appId,
        appName,
        appIcon,
        tabName,
        url: pageUrl,
        tabUrl: pageUrl,
        windowId: streamId,
        windowName,
        timestamp,
        frames: [frameEntry],
      });

      await liveStreamController.persistStreamSnapshot({
        agentId,
        sessionId,
        streamId,
        streamType: 'browser',
        snapshot: {
          streamId,
          sessionId,
          agentId,
          appId,
          appName,
          appIcon,
          tabName,
          url: pageUrl,
          tabUrl: pageUrl,
          windowId: streamId,
          windowName,
          timestamp,
          updatedAt: timestamp,
          status: 'running',
          frames: [frameEntry],
        },
      });

      console.log(
        `✅ [BrowserAutomationService] Captured Playwright live frame for ${streamId}${
          toolName ? ` (${toolName})` : ''
        }`
      );
    })();

    this.playwrightCaptureInFlight.set(captureKey, capturePromise);
    try {
      await capturePromise;
    } finally {
      this.playwrightCaptureInFlight.delete(captureKey);
    }
  }

  async screenshot(
    sessionId: string,
    savePath: string,
    options?: BrowserProviderScreenshotOptions
  ): Promise<BrowserProviderScreenshotResult> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const extensionTabId =
        extensionSession?.browserType === 'safari'
          ? typeof options?.tabId === 'number'
            ? options.tabId
            : typeof extensionSession?.tabId === 'number'
              ? extensionSession.tabId
              : undefined
          : await this.resolveChromeExtensionTabId({
              extensionSession,
              requestedTabId: options?.tabId,
              requestedTargetId: extensionSession?.windowId,
              allowActiveFallback: typeof options?.tabId !== 'number',
            }).catch(() =>
              typeof options?.tabId === 'number'
                ? options.tabId
                : typeof extensionSession?.tabId === 'number'
                  ? extensionSession.tabId
                  : undefined
            );
      if (extensionSession?.browserType !== 'safari' && typeof extensionTabId !== 'number') {
        return {
          success: false,
          error:
            typeof options?.tabId === 'number'
              ? `Requested browser tab ${options.tabId} is unavailable; refusing to capture another tab.`
              : 'Extension screenshot requires a tracked tabId. Navigate first (or pass tabId explicitly).',
        };
      }
      const controllerMetadata =
        await this.buildExtensionControllerMetadataForSession(extensionSession);
      const captureOwnedChromeTab = () =>
        this.chromeExtensionService.captureScreenshot({
          ...controllerMetadata,
          tabId: extensionTabId,
          format: options?.format === 'png' || /\.png$/i.test(savePath) ? 'png' : 'jpeg',
          skipAvailabilityCheck: true,
          allowFocus: options?.allowFocus === true,
        });
      let result =
        extensionSession?.browserType === 'safari'
          ? await this.captureSafariExtensionScreenshot()
          : await captureOwnedChromeTab();
      if (
        extensionSession?.browserType !== 'safari' &&
        typeof extensionTabId === 'number' &&
        !result.success &&
        (/CDP screenshot failed/i.test(result.error || '') ||
          BrowserAutomationService.CAPTURE_CONTENTION_PATTERN.test(result.error || ''))
      ) {
        const retainedTab = (await this.chromeExtensionService.listTabs().catch(() => [])).some(
          tab => tab.id === extensionTabId
        );
        if (retainedTab) {
          await this.chromeExtensionService.resetDebugger(extensionTabId);
          result = await captureOwnedChromeTab();
        }
      }
      if (
        extensionSession?.browserType !== 'safari' &&
        typeof options?.tabId !== 'number' &&
        !result.success &&
        /No tab with id:/i.test(result.error || '')
      ) {
        const recoveredTabId = await this.resolveChromeExtensionTabId({
          extensionSession,
          requestedTargetId: extensionSession?.windowId,
          allowActiveFallback: true,
        }).catch(() => undefined);
        if (typeof recoveredTabId === 'number' && recoveredTabId !== extensionTabId) {
          result = await this.chromeExtensionService.captureScreenshot({
            ...controllerMetadata,
            tabId: recoveredTabId,
            format: options?.format === 'png' || /\.png$/i.test(savePath) ? 'png' : 'jpeg',
            skipAvailabilityCheck: true,
            allowFocus: options?.allowFocus === true,
          });
        }
      }
      if (!result.success || !result.dataUrl) {
        return {
          success: false,
          error: result.error || 'Failed to capture screenshot via extension',
        };
      }
      const base64 = result.dataUrl.split(',')[1] ?? '';
      let image = Buffer.from(base64, 'base64');
      const requestedPng = options?.format === 'png' || /\.png$/i.test(savePath);
      if (requestedPng && image.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
        image = await sharp(image).png().toBuffer();
      }
      await fs.promises.writeFile(savePath, image);
      return {
        success: true,
        screenshotPath: savePath,
        format: 'png',
      };
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.screenshot(sessionId, savePath, options);
    }
    return super.screenshot(sessionId, savePath, options);
  }

  private async buildExtensionToolMetadata(
    sessionId: string,
    options?: {
      url?: string;
      title?: string;
      capturePath?: string;
      traceZipPath?: string;
      agentId?: string;
      windowId?: string;
    }
  ): Promise<BrowserToolMetadata> {
    const extensionSession = this.getExtensionSession(sessionId);
    if (!extensionSession) {
      throw new Error(`Extension session not found: ${sessionId}`);
    }

    const timestamp = new Date().toISOString();
    let currentUrl = options?.url;
    let title = options?.title;
    if (!currentUrl || !title) {
      try {
        const pageInfo = await this.getPageInfo(sessionId);
        currentUrl = currentUrl ?? pageInfo.url;
        title = title ?? pageInfo.title;
      } catch {
        currentUrl = currentUrl ?? '';
        title = title ?? '';
      }
    }

    const sessionPath = this.ensureDesktopSessionPath(
      sessionId,
      extensionSession.agentId,
      extensionSession.windowId
    );
    const sessionPaths = this.buildDesktopSessionPaths(sessionPath);

    const metadata: BrowserToolMetadata = {
      sessionId,
      agentId: extensionSession.agentId,
      url: currentUrl ?? '',
      title: title ?? '',
      timestamp,
      pageOverview: null,
      sessionStats: this.getSessionStats(sessionId),
      pageMetadata: {
        title: title ?? '',
        url: currentUrl ?? '',
        timestamp,
        viewport: null,
        sessionId,
        agentId: extensionSession.agentId,
      },
      paths: {
        session: sessionPaths,
      },
      capturePath: undefined,
      screenshotPath: sessionPaths.screenshotPath,
      indexHtmlPath: sessionPaths.pageHtmlPath,
      networkRequestsPath: sessionPaths.networkRequestsPath,
      consoleLogsPath: sessionPaths.consoleLogsPath,
      traceZipPath: undefined,
    };

    return metadata;
  }

  /**
   * Override to include desktop/extension automation sessions in the profile session history.
   * This ensures native Chrome and extension sessions appear alongside Playwright sessions.
   */
  async getSessionsForProfile(profileId: string): Promise<any[]> {
    // Get base results from parent (Playwright sessions)
    const baseResults = await super.getSessionsForProfile(profileId);
    const history = this.getProfileHistoryMap(profileId);

    // Check if any desktop sessions are active for this profile
    for (const [sessionId, desktopRecord] of this.desktopSessions.entries()) {
      const historyRecord = history.get(sessionId);
      if (!historyRecord || historyRecord.profileId !== profileId) {
        continue;
      }

      // Check if the desktop provider still has this session active
      const isActive = this.desktopProvider.hasSession(sessionId);
      if (isActive) {
        historyRecord.status = 'active';
        historyRecord.endTime = undefined;

        // Get current URL from desktop provider
        const sessionInfo = this.desktopProvider.getSessionInfo(sessionId);
        if (sessionInfo?.url) {
          historyRecord.lastUrl = sessionInfo.url;
        }
        if (sessionInfo?.title) {
          historyRecord.lastTitle = sessionInfo.title;
        }
      }
    }

    for (const [sessionId, extensionRecord] of this.extensionSessions.entries()) {
      const historyRecord = history.get(sessionId);
      if (!historyRecord || historyRecord.profileId !== profileId) {
        continue;
      }

      historyRecord.status = 'active';
      historyRecord.endTime = undefined;
      if (extensionRecord.windowId) {
        historyRecord.windowId = extensionRecord.windowId;
      }
    }

    // Re-map with updated desktop session status
    return baseResults.map(result => {
      const desktopRecord = this.desktopSessions.get(result.sessionId);
      if (desktopRecord) {
        const isActive = this.desktopProvider.hasSession(result.sessionId);
        const sessionInfo = this.desktopProvider.getSessionInfo(result.sessionId);
        return {
          ...result,
          isActive,
          status: isActive ? 'active' : result.status,
          currentUrl: sessionInfo?.url || result.currentUrl,
          currentTitle: sessionInfo?.title || result.currentTitle,
          runtime: 'chrome', // OSA uses native Chrome
        };
      }
      const extensionRecord = this.extensionSessions.get(result.sessionId);
      if (extensionRecord) {
        return {
          ...result,
          isActive: true,
          status: 'active',
          runtime: 'chrome',
        };
      }
      return result;
    });
  }
}

export type {
  BrowserConsoleLogSnapshot,
  BrowserSecurityOptions,
  BrowserToolMetadata,
  ElectronLogEntry,
} from './playwright-browser-provider';
export { BrowserAutomationService as BrowserService };
