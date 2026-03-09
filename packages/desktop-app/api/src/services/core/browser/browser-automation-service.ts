import type { LiveStreamController, VisualFrame } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { container, inject, singleton } from 'tsyringe';

import { BrowserProfileService } from '../../profile/browser-profile-service';
import { FileStorageManager } from '../file-storage-manager';
import { SessionManager } from '../session-manager';
import { LiveStreamControllerService } from '../../live-stream/live-stream-controller-service';
import { WindowManagementService } from '../window';
import {
  BrowserProviderJavaScriptResult,
  BrowserProviderNavigateOptions,
  BrowserProviderNavigationResult,
  BrowserProviderPageInfo,
  BrowserProviderScreenshotOptions,
  BrowserProviderScreenshotResult,
  selectBrowserProvider,
} from './browser-provider-interface';
import { ChromeExtensionService } from './chrome-extension-service';
import { DesktopAutomationBrowserProvider } from './desktop-automation-browser-provider';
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
import { ensureFinalExpressionReturns } from './javascript-expression-utils';

interface DesktopSessionRecord {
  agentId: string;
  sessionId: string;
  windowId: string;
  browserProfileId?: string;
}

interface ExtensionSessionRecord {
  agentId: string;
  sessionId: string;
  windowId: string;
  browserProfileId?: string;
  tabId?: number;
}

type BrowserRuntimeVariant = 'playwright' | 'desktop' | 'extension';
type BrowserProfileSessionModeDefinition = 'real' | 'ephemeral-sandbox' | 'reusable-sandbox';
const BROWSER_PROFILE_SESSION_MODE_SET = new Set<BrowserProfileSessionModeDefinition>([
  'real',
  'ephemeral-sandbox',
  'reusable-sandbox',
]);

interface BrowserAutomationHmrState {
  desktopSessions: Map<string, DesktopSessionRecord>;
  desktopSessionsByWindowId: Map<string, string>;
  extensionSessions: Map<string, ExtensionSessionRecord>;
  extensionSessionsByWindowId: Map<string, string>;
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
    extensionSessionsByWindowId: new Map<string, string>(),
  };
}

const browserAutomationHmrState = browserAutomationGlobal[BROWSER_AUTOMATION_HMR_KEY];

@singleton()
export class BrowserAutomationService extends PlaywrightBrowserProvider {
  private static readonly EXTENSION_STREAM_PREFIX = 'browser-tab:';
  private static readonly EXTENSION_APP_ID = 'com.google.Chrome';
  private static readonly EXTENSION_APP_NAME = 'Google Chrome';
  private static readonly PLAYWRIGHT_CAPTURE_COOLDOWN_MS = 900;
  private readonly storageManagerRef: FileStorageManager;
  private readonly desktopProvider: DesktopAutomationBrowserProvider;
  private readonly browserProfileServiceRef: BrowserProfileService;
  private readonly windowManagementServiceRef: WindowManagementService;
  private readonly desktopSessions: Map<string, DesktopSessionRecord>;
  private readonly desktopSessionsByWindowId: Map<string, string>;
  private readonly extensionSessions: Map<string, ExtensionSessionRecord>;
  private readonly extensionSessionsByWindowId: Map<string, string>;
  private readonly chromeExtensionService: ChromeExtensionService;
  private extensionAppIconCache?: string | null;
  private readonly extensionCaptureInFlight = new Map<string, Promise<void>>();
  private readonly extensionLastCaptureAt = new Map<string, number>();
  private readonly playwrightCaptureInFlight = new Map<string, Promise<void>>();
  private readonly playwrightLastCaptureAt = new Map<string, number>();
  private static readonly EXTENSION_CAPTURE_COOLDOWN_MS = 1200;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') browserProfileService: BrowserProfileService,
    @inject('SessionManager') sessionManager: SessionManager,
    @inject('LiveStreamControllerService') liveStreamControllerService: LiveStreamController,
    @inject(WindowManagementService) windowManagementService: WindowManagementService,
    @inject(DesktopAutomationBrowserProvider) desktopProvider: DesktopAutomationBrowserProvider,
    @inject(ChromeExtensionService) chromeExtensionService: ChromeExtensionService
  ) {
    super(
      storageManager,
      browserProfileService,
      sessionManager,
      liveStreamControllerService,
      windowManagementService
    );
    this.storageManagerRef = storageManager;
    this.desktopProvider = desktopProvider;
    this.browserProfileServiceRef = browserProfileService;
    this.windowManagementServiceRef = windowManagementService;
    this.chromeExtensionService = chromeExtensionService;
    this.desktopSessions = browserAutomationHmrState.desktopSessions;
    this.desktopSessionsByWindowId = browserAutomationHmrState.desktopSessionsByWindowId;
    this.extensionSessions = browserAutomationHmrState.extensionSessions;
    this.extensionSessionsByWindowId = browserAutomationHmrState.extensionSessionsByWindowId;
  }

  private sanitizeWindowIdForPath(windowId: string): string {
    const trimmed = typeof windowId === 'string' ? windowId.trim() : '';
    return (trimmed || 'window').replace(/[\\/:*?"<>|]+/g, '_');
  }

  private getDesktopSession(sessionId: string): DesktopSessionRecord | null {
    return this.desktopSessions.get(sessionId) ?? null;
  }

  private getExtensionSession(sessionId: string): ExtensionSessionRecord | null {
    return this.extensionSessions.get(sessionId) ?? null;
  }

  private getExtensionSessionByWindowId(windowId: string): ExtensionSessionRecord | null {
    const candidates = this.buildExtensionWindowCandidates(windowId);
    for (const candidate of candidates) {
      const sessionId = this.extensionSessionsByWindowId.get(candidate);
      if (sessionId) {
        return this.getExtensionSession(sessionId);
      }
    }
    return null;
  }

  private getExtensionLegacyWindowId(sessionId: string): string {
    return `chrome-extension:${sessionId}`;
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

  private isExtensionUploadNotAllowedError(error: string | undefined): boolean {
    if (!error || typeof error !== 'string') {
      return false;
    }
    const normalized = error.toLowerCase();
    return normalized.includes('not allowed') || normalized.includes('cdp_set_file_input_failed');
  }

  private isExtensionUnscriptableExecutionError(error: string | undefined): boolean {
    if (!error || typeof error !== 'string') {
      return false;
    }
    const normalized = error.toLowerCase();
    return (
      normalized.includes('cannot access contents of the page') ||
      normalized.includes('extension manifest must request permission') ||
      normalized.includes('frame with id 0 is showing error page') ||
      normalized.includes('extensions gallery cannot be scripted')
    );
  }

  getExtensionStreamId(windowId: string): string {
    return `${BrowserAutomationService.EXTENSION_STREAM_PREFIX}${windowId}`;
  }

  resolveExtensionStreamWindowId(sessionId: string, windowId?: string): string | undefined {
    const record = this.getExtensionSession(sessionId);
    if (typeof record?.tabId === 'number') {
      return String(record.tabId);
    }

    const recordWindowId = this.normalizeExtensionWindowId(record?.windowId);
    if (this.isNumericWindowId(recordWindowId)) {
      return recordWindowId;
    }

    const normalizedWindowId = this.normalizeExtensionWindowId(windowId);
    if (this.isNumericWindowId(normalizedWindowId)) {
      return normalizedWindowId;
    }

    const byWindow = windowId ? this.getExtensionSessionByWindowId(windowId) : null;
    if (typeof byWindow?.tabId === 'number') {
      return String(byWindow.tabId);
    }

    const byWindowId = this.normalizeExtensionWindowId(byWindow?.windowId);
    if (this.isNumericWindowId(byWindowId)) {
      return byWindowId;
    }

    return undefined;
  }

  getExtensionAppId(): string {
    return BrowserAutomationService.EXTENSION_APP_ID;
  }

  getExtensionAppName(): string {
    return BrowserAutomationService.EXTENSION_APP_NAME;
  }

  private isNumericWindowId(value: string | undefined): boolean {
    if (!value) {
      return false;
    }
    return /^\d+$/.test(value);
  }

  private normalizeExtensionWindowId(windowId: string | undefined): string | undefined {
    if (!windowId || typeof windowId !== 'string') {
      return undefined;
    }
    const trimmed = windowId.trim();
    if (!trimmed) {
      return undefined;
    }
    if (trimmed.startsWith(BrowserAutomationService.EXTENSION_STREAM_PREFIX)) {
      const remainder = trimmed.slice(BrowserAutomationService.EXTENSION_STREAM_PREFIX.length);
      return remainder.trim() || undefined;
    }
    const match = trimmed.match(/browser-tab:(\d+)/i);
    if (match?.[1]) {
      return match[1];
    }
    return trimmed;
  }

  private buildExtensionWindowCandidates(windowId: string | undefined): string[] {
    const normalized = this.normalizeExtensionWindowId(windowId);
    const candidates = new Set<string>();
    if (typeof windowId === 'string' && windowId.trim()) {
      candidates.add(windowId.trim());
    }
    if (normalized) {
      candidates.add(normalized);
      if (this.isNumericWindowId(normalized)) {
        candidates.add(this.getExtensionStreamId(normalized));
      }
    }
    return [...candidates];
  }

  private updateExtensionSessionTab(sessionId: string, tabId?: number): void {
    if (typeof tabId !== 'number') {
      return;
    }
    const record = this.extensionSessions.get(sessionId);
    if (!record) {
      return;
    }

    const newWindowId = String(tabId);
    const legacyWindowId = this.getExtensionLegacyWindowId(sessionId);
    const streamWindowId = this.getExtensionStreamId(newWindowId);

    if (record.windowId && record.windowId !== newWindowId) {
      this.extensionSessionsByWindowId.delete(record.windowId);
      if (this.isNumericWindowId(record.windowId)) {
        this.extensionSessionsByWindowId.delete(this.getExtensionStreamId(record.windowId));
      }
    }

    record.tabId = tabId;
    record.windowId = newWindowId;
    this.extensionSessionsByWindowId.set(newWindowId, sessionId);
    this.extensionSessionsByWindowId.set(streamWindowId, sessionId);
    this.extensionSessionsByWindowId.set(legacyWindowId, sessionId);
  }

  private withExtensionAvailability<T extends Record<string, unknown>>(
    options?: T
  ): T & { skipAvailabilityCheck: true } {
    return {
      ...(options ?? ({} as T)),
      skipAvailabilityCheck: true,
    } as T & { skipAvailabilityCheck: true };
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

  private isElectronAutomationWindowTarget(windowId?: string): boolean {
    if (typeof windowId !== 'string') {
      return false;
    }
    const normalized = windowId.trim().toLowerCase();
    return normalized.startsWith('electron-automation:') || normalized.startsWith('aglit-self:');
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
    if (windowId && record.windowId !== windowId) {
      const candidates = this.buildExtensionWindowCandidates(windowId);
      if (!candidates.some(candidate => candidate === record.windowId)) {
        const mappedSessionId = candidates
          .map(candidate => this.extensionSessionsByWindowId.get(candidate))
          .find(Boolean);
        if (!mappedSessionId || mappedSessionId !== sessionId) {
          return false;
        }
      }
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

    const extensionSession = windowId ? this.getExtensionSessionByWindowId(windowId) : null;
    if (extensionSession) {
      return true;
    }

    const playwrightSession = windowId ? this.getSessionByWindowIdentifier(windowId) : null;
    const playwrightProfilePreference = await this.resolveDesktopPreferenceFromProfile(
      playwrightSession?.browserProfileId
    );
    if (playwrightProfilePreference === false) {
      return false;
    }

    if (!windowId) {
      return true;
    }
    if (windowId.startsWith(BrowserAutomationService.EXTENSION_STREAM_PREFIX)) {
      return true;
    }
    const normalizedExtensionId = this.normalizeExtensionWindowId(windowId);
    if (normalizedExtensionId && normalizedExtensionId !== windowId) {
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
    tabId?: number
  ): Promise<BrowserProviderJavaScriptResult | null> {
    if (!(await this.shouldUseChromeExtension(windowId))) {
      return null;
    }

    const normalized = ensureFinalExpressionReturns(code);
    // Run inside an async IIFE so callers can safely use `await` inside injected scripts.
    // (The extension side awaits returned Promises.)
    const executableCode = `(async () => {\n${normalized.code}\n})()`;
    if (normalized.addedImplicitReturn) {
      console.log(
        '[BrowserAutomationService] Auto-added return statement to capture script result.'
      );
    }

    const extensionSession = this.getExtensionSessionByWindowId(windowId);
    const normalizedWindowId = this.normalizeExtensionWindowId(windowId);
    const windowIdTabId =
      normalizedWindowId && this.isNumericWindowId(normalizedWindowId)
        ? Number.parseInt(normalizedWindowId, 10)
        : undefined;
    const hasPinnedExtensionTarget =
      typeof tabId === 'number' ||
      typeof extensionSession?.tabId === 'number' ||
      typeof windowIdTabId === 'number' ||
      Boolean(normalizedWindowId);
    const targetTabId =
      typeof tabId === 'number'
        ? tabId
        : typeof extensionSession?.tabId === 'number'
          ? extensionSession.tabId
          : windowIdTabId;

    let resolvedTabId = targetTabId;
    const explicitTabRequested = typeof tabId === 'number';
    let cachedTabs: Awaited<ReturnType<typeof this.chromeExtensionService.listTabs>> | null = null;
    const getTabs = async () => {
      if (cachedTabs) return cachedTabs;
      cachedTabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
      return cachedTabs;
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
      let activeTabId: number | undefined;
      try {
        const tabs = await getTabs();
        activeTabId = tabs.find(tab => tab.active && typeof tab.id === 'number')?.id;
        const activeScriptableTab = tabs.find(
          tab =>
            tab.active === true &&
            typeof tab.id === 'number' &&
            !this.isExtensionRestrictedUrl(tab.url)
        );
        const firstScriptableTab = tabs.find(
          tab => typeof tab.id === 'number' && !this.isExtensionRestrictedUrl(tab.url)
        );
        resolvedTabId = activeScriptableTab?.id ?? firstScriptableTab?.id;
        if (typeof resolvedTabId !== 'number') {
          // No scriptable tab exists; create a blank scriptable tab without relying on extension fallback.
          const opened = await this.chromeExtensionService.openTab(
            'data:text/html;charset=utf-8,<title>Aglit Blank Tab</title>',
            this.withExtensionAvailability({ active: false })
          );
          if (opened.success && typeof opened.tabId === 'number') {
            resolvedTabId = opened.tabId;
            if (typeof activeTabId === 'number' && activeTabId !== opened.tabId) {
              let activeAfterOpenTabId: number | undefined;
              try {
                cachedTabs = null;
                const afterTabs = await getTabs();
                activeAfterOpenTabId = afterTabs.find(
                  tab => tab.active && typeof tab.id === 'number'
                )?.id;
              } catch {
                // Best-effort only.
              }
              if (activeAfterOpenTabId === opened.tabId) {
                await this.chromeExtensionService.activateTab(
                  activeTabId,
                  this.withExtensionAvailability()
                );
              }
            }
          }
        }
      } catch {
        // Best-effort fallback only.
      }
    }

    let extensionResult = await this.chromeExtensionService.executeJavaScript(
      executableCode,
      this.withExtensionAvailability({
        tabId: resolvedTabId,
      })
    );
    if (
      !extensionResult.success &&
      !explicitTabRequested &&
      !hasPinnedExtensionTarget &&
      this.isExtensionUnscriptableExecutionError(extensionResult.error)
    ) {
      try {
        cachedTabs = null;
        const tabs = await getTabs();
        const fallbackTab = tabs.find(
          tab =>
            typeof tab.id === 'number' &&
            tab.id !== resolvedTabId &&
            !this.isExtensionRestrictedUrl(tab.url)
        );
        if (fallbackTab?.id !== undefined) {
          const retryResult = await this.chromeExtensionService.executeJavaScript(
            executableCode,
            this.withExtensionAvailability({ tabId: fallbackTab.id })
          );
          if (retryResult.success) {
            extensionResult = retryResult;
            resolvedTabId = fallbackTab.id;
          }
        }
      } catch {
        // Best-effort only; keep original extensionResult.
      }
    }

    if (extensionResult.success) {
      if (extensionSession) {
        const updatedTabId =
          typeof extensionResult.tabId === 'number' ? extensionResult.tabId : resolvedTabId;
        if (typeof updatedTabId === 'number') {
          this.updateExtensionSessionTab(extensionSession.sessionId, updatedTabId);
        }
      }
      return {
        success: true,
        returnValue: extensionResult.result,
      };
    }

    console.warn(
      '⚠️ [BrowserAutomationService] Chrome extension execution failed; falling back:',
      extensionResult.error || 'unknown error'
    );
    return null;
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

  private trackExtensionSession(
    sessionId: string,
    agentId: string,
    windowId: string,
    browserProfileId?: string,
    tabId?: number
  ): void {
    if (!agentId) {
      throw new Error('Agent ID is required for extension automation sessions');
    }

    const existing = this.extensionSessions.get(sessionId);
    const resolvedTabId = typeof tabId === 'number' ? tabId : existing?.tabId;
    const fallbackWindowId = windowId.trim() || this.getExtensionLegacyWindowId(sessionId);
    const canonicalWindowId =
      typeof resolvedTabId === 'number' ? String(resolvedTabId) : fallbackWindowId;
    const legacyWindowId = this.getExtensionLegacyWindowId(sessionId);
    const streamWindowId =
      typeof resolvedTabId === 'number' ? this.getExtensionStreamId(String(resolvedTabId)) : null;
    if (existing) {
      this.extensionSessionsByWindowId.delete(existing.windowId);
      if (this.isNumericWindowId(existing.windowId)) {
        this.extensionSessionsByWindowId.delete(this.getExtensionStreamId(existing.windowId));
      }
      this.extensionSessionsByWindowId.delete(legacyWindowId);
    }
    this.extensionSessions.set(sessionId, {
      agentId,
      sessionId,
      windowId: canonicalWindowId,
      browserProfileId: browserProfileId ?? existing?.browserProfileId,
      tabId: resolvedTabId,
    });
    this.extensionSessionsByWindowId.set(canonicalWindowId, sessionId);
    if (streamWindowId) {
      this.extensionSessionsByWindowId.set(streamWindowId, sessionId);
    }
    this.extensionSessionsByWindowId.set(legacyWindowId, sessionId);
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
    if (record) {
      this.extensionSessionsByWindowId.delete(record.windowId);
      if (this.isNumericWindowId(record.windowId)) {
        this.extensionSessionsByWindowId.delete(this.getExtensionStreamId(record.windowId));
      }
      this.extensionSessionsByWindowId.delete(this.getExtensionLegacyWindowId(sessionId));
    }
    this.extensionSessions.delete(sessionId);
  }

  private ensureDesktopSessionPath(sessionId: string, agentId: string, windowId: string): string {
    const sanitizedWindowId = this.sanitizeWindowIdForPath(windowId);
    return this.storageManagerRef.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browsers', sanitizedWindowId],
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
    if (!this.chromeExtensionService) {
      return;
    }

    try {
      const result = await this.chromeExtensionService.executeJavaScript(
        'document.documentElement.outerHTML',
        this.withExtensionAvailability({ tabId })
      );
      if (!result.success || typeof result.result !== 'string') {
        if (result.error) {
          console.warn(
            '⚠️ [BrowserAutomationService] Extension HTML capture failed:',
            result.error
          );
        }
        return;
      }

      await this.saveSessionHtmlSnapshot(sessionId, agentId, windowId, result.result);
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
        console.warn(
          `[BrowserAutomationService] Failed to apply Chrome extension network policy for tab ${tabId}:`,
          result.error || 'unknown error'
        );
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
    if (options?.forcePlaywright) {
      return false;
    }
    const profileSessionMode = await this.getBrowserProfileSessionMode(options?.browserProfileId);
    if (profileSessionMode === 'ephemeral-sandbox' || profileSessionMode === 'reusable-sandbox') {
      return false;
    }
    if (!this.chromeExtensionService) {
      return false;
    }

    return true;
  }

  private async getBrowserProfileSessionMode(
    browserProfileId?: string
  ): Promise<BrowserProfileSessionModeDefinition | undefined> {
    if (typeof browserProfileId !== 'string' || browserProfileId.trim().length === 0) {
      return undefined;
    }

    try {
      const profile = await this.browserProfileServiceRef.getProfile(browserProfileId.trim());
      const mode = profile?.settings?.sessionOptions?.mode;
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

    return undefined;
  }

  private isBundledPlaywrightMissingError(errorMessage: string | undefined): boolean {
    if (!errorMessage) {
      return false;
    }
    return errorMessage.toLowerCase().includes('unable to locate bundled playwright installation');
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
      if (typeof extensionSession?.tabId === 'number') {
        await this.chromeExtensionService.clearTabNetworkPolicy(extensionSession.tabId, {
          skipAvailabilityCheck: true,
        });
      }
      this.untrackDesktopSession(sessionId);
      this.untrackExtensionSession(sessionId);
      return super.navigateToUrl(sessionId, windowId, url, options, agentId, retryAttempt);
    }

    if (options.forcePlaywright) {
      const extensionSession = this.getExtensionSession(sessionId);
      if (typeof extensionSession?.tabId === 'number') {
        await this.chromeExtensionService.clearTabNetworkPolicy(extensionSession.tabId, {
          skipAvailabilityCheck: true,
        });
      }
      this.untrackDesktopSession(sessionId);
      this.untrackExtensionSession(sessionId);
      return super.navigateToUrl(sessionId, windowId, url, options, agentId, retryAttempt);
    }
    const extensionAllowed = await this.shouldUseExtensionAutomation(options);

    if (requiresRealBrowser && !extensionAllowed) {
      return {
        sessionId,
        url,
        title: '',
        success: false,
        error:
          'This browser profile is configured for the real browser, but Chrome extension ' +
          'automation is unavailable.',
      };
    }

    if (extensionAllowed) {
      try {
        const extensionResult = await this.navigateWithChromeExtension(
          sessionId,
          windowId,
          url,
          options,
          agentId
        );
        if (extensionResult.success) {
          return extensionResult;
        }
        if (requiresRealBrowser) {
          return {
            sessionId,
            url,
            title: '',
            success: false,
            error:
              extensionResult.error ||
              'Chrome extension navigation failed for a real-browser profile.',
          };
        }
      } catch (error) {
        // The native host can be down (Chrome not running, dev extension not loaded, etc.).
        // Treat this as a soft failure and fall back to desktop automation or Playwright.
        const message = error instanceof Error ? error.message : String(error);
        if (requiresRealBrowser) {
          return {
            sessionId,
            url,
            title: '',
            success: false,
            error:
              'This browser profile requires real-browser extension automation, but extension ' +
              `navigation failed: ${message}`,
          };
        }
        console.warn(
          '⚠️ [BrowserAutomationService] Extension navigation threw; falling back:',
          message
        );
      }
    }

    if (await this.shouldUseDesktopAutomation(options)) {
      return this.navigateWithDesktopAutomation(sessionId, windowId, url, options, agentId);
    }

    const extensionSession = this.getExtensionSession(sessionId);
    if (typeof extensionSession?.tabId === 'number') {
      await this.chromeExtensionService.clearTabNetworkPolicy(extensionSession.tabId, {
        skipAvailabilityCheck: true,
      });
    }
    this.untrackDesktopSession(sessionId);
    this.untrackExtensionSession(sessionId);
    const playwrightResult = await super.navigateToUrl(
      sessionId,
      windowId,
      url,
      options,
      agentId,
      retryAttempt
    );

    if (
      !playwrightResult.success &&
      this.isBundledPlaywrightMissingError(playwrightResult.error) &&
      extensionAllowed
    ) {
      console.warn(
        '[BrowserAutomationService] Playwright runtime unavailable; retrying navigation via Chrome extension.'
      );
      try {
        const extensionFallback = await this.navigateWithChromeExtension(
          sessionId,
          windowId,
          url,
          options,
          agentId
        );
        if (extensionFallback.success) {
          return extensionFallback;
        }

        const extensionError =
          extensionFallback.error || 'Chrome extension navigation failed during fallback';
        return {
          ...playwrightResult,
          error: `${playwrightResult.error}\nExtension fallback failed: ${extensionError}`,
        };
      } catch (error) {
        const extensionError = error instanceof Error ? error.message : String(error);
        return {
          ...playwrightResult,
          error: `${playwrightResult.error}\nExtension fallback threw: ${extensionError}`,
        };
      }
    }

    return playwrightResult;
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
        result.url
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
    currentUrl?: string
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
    const windowScopedSession = windowId ? this.getExtensionSessionByWindowId(windowId) : null;
    const normalizedWindowId = this.normalizeExtensionWindowId(windowId);
    const syntheticWebToolWindowId =
      typeof normalizedWindowId === 'string' && normalizedWindowId.startsWith('web-auto-');
    const windowIdTabId =
      normalizedWindowId && this.isNumericWindowId(normalizedWindowId)
        ? Number.parseInt(normalizedWindowId, 10)
        : undefined;
    const trackedSessionTabId = this.getExtensionSession(sessionId)?.tabId;
    const targetTabId =
      typeof options.tabId === 'number'
        ? options.tabId
        : !syntheticWebToolWindowId && typeof windowScopedSession?.tabId === 'number'
          ? windowScopedSession.tabId
          : !syntheticWebToolWindowId && typeof windowIdTabId === 'number'
            ? windowIdTabId
            : !syntheticWebToolWindowId && typeof trackedSessionTabId === 'number'
              ? trackedSessionTabId
              : undefined;
    const shouldOpenInNewTab =
      options.openInNewTab === true || (openInBackground && targetTabId === undefined);

    if (shouldOpenInNewTab) {
      let previouslyActiveTabId: number | undefined;
      if (openInBackground) {
        try {
          const beforeTabs = await this.chromeExtensionService.listTabs(
            this.withExtensionAvailability()
          );
          previouslyActiveTabId = beforeTabs.find(tab => tab.active)?.id;
        } catch {
          // Best-effort only.
        }
      }
      const opened = await this.chromeExtensionService.openTab(
        url,
        this.withExtensionAvailability({ active: !openInBackground, timeoutMs })
      );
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
      if (typeof tabId === 'number') {
        try {
          tabsAfterOpen = await this.chromeExtensionService.listTabs(
            this.withExtensionAvailability()
          );
        } catch {
          // Best-effort metadata capture only.
        }
      }
      if (
        openInBackground &&
        typeof previouslyActiveTabId === 'number' &&
        typeof tabId === 'number' &&
        previouslyActiveTabId !== tabId
      ) {
        try {
          await this.chromeExtensionService.activateTab(
            previouslyActiveTabId,
            this.withExtensionAvailability()
          );
          await new Promise(resolve => setTimeout(resolve, 150));
          const tabsAfterRestore =
            tabsAfterOpen ??
            (await this.chromeExtensionService
              .listTabs(this.withExtensionAvailability())
              .catch(() => []));
          if (tabsAfterRestore.find(tab => tab.active)?.id !== previouslyActiveTabId) {
            await this.chromeExtensionService.activateTab(
              previouslyActiveTabId,
              this.withExtensionAvailability()
            );
          }
        } catch {
          // Best-effort only.
        }
      }
      if (typeof tabId === 'number') {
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
      }
    } else {
      const navigation = await this.chromeExtensionService.navigateTab(
        url,
        this.withExtensionAvailability({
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
    await this.applyChromeExtensionNetworkPolicy(tabId, allowedOrigins).catch(error => {
      console.warn(
        '[BrowserAutomationService] Failed to apply Chrome extension network policy:',
        error instanceof Error ? error.message : String(error)
      );
    });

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

    let windowKey =
      typeof tabId === 'number' ? String(tabId) : this.getExtensionLegacyWindowId(sessionId);
    if (typeof tabId !== 'number') {
      try {
        const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const active = tabs.find(tab => tab.active);
        tabId = active?.id;
        if (typeof tabId === 'number') {
          windowKey = String(tabId);
        }
      } catch {
        tabId = undefined;
      }
    }
    this.trackExtensionSession(sessionId, agentId, windowKey, options.browserProfileId, tabId);
    const extensionRecord = this.getExtensionSession(sessionId);
    const resolvedWindowId = extensionRecord?.windowId ?? windowKey;
    if (options.browserProfileId) {
      await this.registerProfileSession(
        sessionId,
        options.browserProfileId,
        agentId,
        resolvedWindowId,
        typeof payload.url === 'string' ? payload.url : url
      );
    }

    void this.captureExtensionHtmlSnapshot(sessionId, agentId, resolvedWindowId, tabId);

    return {
      success: true,
      sessionId,
      url: typeof payload.url === 'string' ? payload.url : url,
      title: typeof payload.title === 'string' ? payload.title : '',
      windowId: resolvedWindowId,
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
        const shouldActivate = options?.active !== false;
        const targetUrl = url ?? 'about:blank';
        let previouslyActiveTabId: number | undefined;
        if (!shouldActivate) {
          try {
            const beforeTabs = await this.chromeExtensionService.listTabs(
              this.withExtensionAvailability()
            );
            previouslyActiveTabId = beforeTabs.find(tab => tab.active)?.id;
          } catch {
            // Best-effort only; opening the tab should still proceed.
          }
        }
        const openResult = await this.chromeExtensionService.openTab(
          targetUrl,
          this.withExtensionAvailability({ active: shouldActivate })
        );
        if (!openResult.success || !openResult.tabId) {
          return {
            success: false,
            pageIndex: 0,
            url: targetUrl,
            title: '',
          };
        }
        const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const created = tabs.find(tab => tab.id === openResult.tabId);
        const activeAfterOpenTabId = tabs.find(tab => tab.active)?.id;
        let restoredTabId: number | undefined;
        if (
          !shouldActivate &&
          typeof previouslyActiveTabId === 'number' &&
          previouslyActiveTabId !== openResult.tabId
        ) {
          await this.chromeExtensionService.activateTab(
            previouslyActiveTabId,
            this.withExtensionAvailability()
          );
          await new Promise(resolve => setTimeout(resolve, 150));
          const tabsAfterRestore = await this.chromeExtensionService
            .listTabs(this.withExtensionAvailability())
            .catch(() => tabs);
          if (tabsAfterRestore.find(tab => tab.active)?.id !== previouslyActiveTabId) {
            await this.chromeExtensionService.activateTab(
              previouslyActiveTabId,
              this.withExtensionAvailability()
            );
          }
          restoredTabId = previouslyActiveTabId;
        }

        const sessionTabId = shouldActivate
          ? openResult.tabId
          : (restoredTabId ??
            (typeof activeAfterOpenTabId === 'number'
              ? activeAfterOpenTabId
              : (previouslyActiveTabId ?? openResult.tabId)));
        this.updateExtensionSessionTab(sessionId, sessionTabId);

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
    sessionId: string
  ): Promise<{ index: number; url: string; title: string; isActive: boolean; tabId?: number }[]> {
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
        const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        if (tabs.length > 0) {
          return tabs.map(tab => ({
            index: tab.index,
            tabId: typeof tab.id === 'number' ? tab.id : undefined,
            url: tab.url ?? '',
            title: tab.title ?? 'Browser Window',
            isActive: Boolean(tab.active),
          }));
        }
        try {
          const pageInfo = await this.getPageInfo(sessionId);
          return [
            {
              index: 0,
              url: pageInfo.url ?? '',
              title: pageInfo.title ?? 'Browser Window',
              isActive: true,
            },
          ];
        } catch {
          return [];
        }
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
        const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const target =
          typeof requestedTabId === 'number'
            ? tabs.find(tab => tab.id === requestedTabId)
            : tabs.find(tab => tab.index === pageIndex);
        if (!target || typeof target.id !== 'number') {
          return { success: false, remainingPages: tabs.length };
        }
        const closeResult = await this.chromeExtensionService.closeTab(
          target.id,
          this.withExtensionAvailability()
        );
        const remainingTabs = tabs.length > 0 ? tabs.length - 1 : 0;
        if (closeResult.success) {
          const updatedTabs = await this.chromeExtensionService.listTabs(
            this.withExtensionAvailability()
          );
          const active = updatedTabs.find(tab => tab.active);
          if (active?.id) {
            this.updateExtensionSessionTab(sessionId, active.id);
          }
        }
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
    options?: { tabId?: number }
  ): Promise<{ success: boolean; url: string; title: string; tabId?: number }> {
    const runtime = this.resolveRuntime(sessionId);
    switch (runtime) {
      case 'desktop':
        return this.desktopProvider.switchToTab(sessionId, pageIndex);
      case 'extension': {
        const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
        const tabId = options?.tabId;
        const target =
          typeof tabId === 'number'
            ? tabs.find(tab => tab.id === tabId)
            : tabs.find(tab => tab.index === pageIndex);
        if (!target || typeof target.id !== 'number') {
          return { success: false, url: '', title: '' };
        }
        const switchResult = await this.chromeExtensionService.activateTab(
          target.id,
          this.withExtensionAvailability()
        );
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
      if (typeof extensionSession?.tabId === 'number') {
        await this.chromeExtensionService.clearTabNetworkPolicy(extensionSession.tabId, {
          skipAvailabilityCheck: true,
        });
      }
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
        typeof extensionSession.tabId === 'number'
          ? this.chromeExtensionService.clearTabNetworkPolicy(extensionSession.tabId, {
              skipAvailabilityCheck: true,
            })
          : Promise.resolve({ success: true })
      )
    );
    this.desktopSessions.clear();
    this.desktopSessionsByWindowId.clear();
    this.extensionSessions.clear();
    this.extensionSessionsByWindowId.clear();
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

    const extensionSessionId = this.extensionSessionsByWindowId.get(windowId.trim());
    if (extensionSessionId) {
      const extensionSession = this.getExtensionSession(extensionSessionId);
      if (typeof extensionSession?.tabId === 'number') {
        await this.chromeExtensionService.clearTabNetworkPolicy(extensionSession.tabId, {
          skipAvailabilityCheck: true,
        });
      }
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
    }

    return super.getOrCreateSession(sessionId, options, agentId, windowId);
  }

  async ensureSessionForAgent(options: {
    sessionId?: string;
    agentId: string;
    windowId?: string;
    browserProfileId?: string;
  }): Promise<{ sessionId?: string; windowId?: string; runtime?: BrowserRuntimeVariant }> {
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
    if (!sessionId) {
      return { sessionId: options.sessionId, windowId: options.windowId };
    }
    const requestedWindowId = typeof options.windowId === 'string' ? options.windowId.trim() : '';
    const extensionAllowed = await this.shouldUseExtensionAutomation({
      browserProfileId: options.browserProfileId,
    });
    if (!extensionAllowed) {
      this.untrackExtensionSession(sessionId);
    }
    if (this.hasSession(sessionId)) {
      const trackedSessionInfo = this.getSessionInfo(sessionId);
      const trackedWindowId =
        typeof trackedSessionInfo?.windowId === 'string'
          ? trackedSessionInfo.windowId.trim()
          : undefined;
      const normalizedRequestedWindowId = requestedWindowId || undefined;

      if (
        trackedWindowId &&
        normalizedRequestedWindowId &&
        trackedWindowId !== normalizedRequestedWindowId &&
        normalizedRequestedWindowId.length > 0
      ) {
        console.warn(
          `⚠️ [BrowserAutomationService] ensureSessionForAgent windowId mismatch for session ${sessionId}; using tracked windowId ${trackedWindowId} instead of requested ${normalizedRequestedWindowId}`
        );
      }

      return {
        sessionId,
        windowId: trackedWindowId || normalizedRequestedWindowId || options.windowId,
      };
    }

    if (!extensionAllowed) {
      const playwrightSession = await super.getOrCreateSession(
        sessionId,
        {
          browserProfileId: options.browserProfileId,
          forcePlaywright: true,
        },
        options.agentId,
        requestedWindowId || undefined
      );
      return {
        sessionId,
        windowId: playwrightSession.windowId,
        runtime: 'playwright',
      };
    }

    const windowId = requestedWindowId;
    if (this.isElectronAutomationWindowTarget(windowId)) {
      this.untrackExtensionSession(sessionId);
      return { sessionId, windowId, runtime: 'playwright' };
    }

    const syntheticWebToolWindowId = windowId.startsWith('web-auto-');
    if (syntheticWebToolWindowId) {
      // Keep synthetic custom-tool targets unbound until the first navigation actually opens a tab.
      // Prebinding them to the currently active tab causes cross-tool tab hijacking.
      this.trackExtensionSession(sessionId, options.agentId, windowId, options.browserProfileId);
      return {
        sessionId,
        windowId,
        runtime: 'extension',
      };
    }

    const normalizedWindowId = this.normalizeExtensionWindowId(windowId);
    try {
      const tabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
      if (!tabs || tabs.length === 0) {
        return { sessionId, windowId };
      }
      const activeTab = tabs.find(tab => tab.active) ?? tabs[0];
      const resolvedTabId = typeof activeTab?.id === 'number' ? activeTab.id : undefined;
      const fallbackWindowId =
        normalizedWindowId || windowId || this.getExtensionLegacyWindowId(sessionId);
      const windowKey =
        typeof resolvedTabId === 'number' ? String(resolvedTabId) : fallbackWindowId;
      this.trackExtensionSession(
        sessionId,
        options.agentId,
        windowKey,
        options.browserProfileId,
        resolvedTabId
      );
      const extensionRecord = this.getExtensionSession(sessionId);
      return {
        sessionId,
        windowId: extensionRecord?.windowId ?? windowKey,
        runtime: 'extension',
      };
    } catch (error) {
      console.warn('⚠️ [BrowserAutomationService] Failed to ensure extension session:', error);
      return { sessionId, windowId };
    }
  }

  resolveSessionIdForAgent(
    agentId?: string,
    requestedSessionId?: string,
    windowId?: string
  ): string | undefined {
    const sessionId = super.resolveSessionIdForAgent(agentId, requestedSessionId, windowId);
    if (this.isElectronAutomationWindowTarget(windowId)) {
      return sessionId;
    }
    if (sessionId || !windowId) {
      return sessionId;
    }

    const trimmedBrowserId = windowId.trim();
    const candidates = this.buildExtensionWindowCandidates(trimmedBrowserId);
    return (
      this.desktopSessionsByWindowId.get(trimmedBrowserId) ??
      this.extensionSessionsByWindowId.get(trimmedBrowserId) ??
      candidates.map(candidate => this.extensionSessionsByWindowId.get(candidate)).find(Boolean)
    );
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
          browserType: 'chrome',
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
      const info = await this.chromeExtensionService.getPageInfo({
        tabId: extensionSession?.tabId,
        skipAvailabilityCheck: true,
      });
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
    options?: { tabId?: number }
  ): Promise<BrowserProviderJavaScriptResult> {
    const trimmedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
    const electronAutomationTarget = this.isElectronAutomationWindowTarget(trimmedWindowId);
    const extensionResult = await this.tryExecuteViaChromeExtension(
      trimmedWindowId,
      code,
      options?.tabId
    );
    if (extensionResult) {
      console.log('✅ [BrowserAutomationService] JavaScript executed via Chrome extension');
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

          const returnValue = await targetPage.evaluate(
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

    if (process.platform === 'darwin') {
      try {
        console.log('🍎 [BrowserAutomationService] Falling back to AppleScript');
        return await this.desktopProvider.executeJavaScript(windowId, code);
      } catch {
        // Fall through to generic fallback below.
        console.warn('⚠️ [BrowserAutomationService] AppleScript fallback failed');
      }
    }

    return {
      success: false,
      error: 'No available browser automation backend to execute JavaScript.',
    };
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
        const extensionSession = this.getExtensionSessionByWindowId(trimmedWindowId);
        const normalizedWindowId = this.normalizeExtensionWindowId(trimmedWindowId);
        const windowIdTabId =
          normalizedWindowId && this.isNumericWindowId(normalizedWindowId)
            ? Number.parseInt(normalizedWindowId, 10)
            : undefined;
        const explicitTabId = typeof options?.tabId === 'number' ? options.tabId : undefined;
        const sessionTabId =
          typeof extensionSession?.tabId === 'number' ? extensionSession.tabId : undefined;
        let resolvedTabId =
          explicitTabId !== undefined
            ? explicitTabId
            : sessionTabId !== undefined
              ? sessionTabId
              : windowIdTabId;
        // "Explicit" means the caller pinned a tab id or we already have one tracked for session.
        // A numeric windowId is treated as a strong hint only when it resolves to a real scriptable tab.
        let explicitTargetRequested = explicitTabId !== undefined || sessionTabId !== undefined;

        let cachedTabs: Awaited<ReturnType<typeof this.chromeExtensionService.listTabs>> | null =
          null;
        const getTabs = async () => {
          if (cachedTabs) return cachedTabs;
          cachedTabs = await this.chromeExtensionService.listTabs(this.withExtensionAvailability());
          return cachedTabs;
        };

        // Validate explicit tab id candidates to avoid passing a desktop window id as tab id.
        if (typeof resolvedTabId === 'number') {
          try {
            const tabs = await getTabs();
            const matchingTab = tabs.find(
              tab =>
                typeof tab.id === 'number' &&
                tab.id === resolvedTabId &&
                !this.isExtensionRestrictedUrl(tab.url)
            );
            if (matchingTab) {
              if (!explicitTargetRequested && resolvedTabId === windowIdTabId) {
                explicitTargetRequested = true;
              }
            } else {
              resolvedTabId = undefined;
            }
          } catch {
            // If tab listing fails, keep the existing candidate and let setFileInputFiles return a concrete error.
          }
        }

        if (typeof resolvedTabId !== 'number') {
          const tabs = await getTabs();
          const activeScriptableTab = tabs.find(
            tab =>
              tab.active === true &&
              typeof tab.id === 'number' &&
              !this.isExtensionRestrictedUrl(tab.url)
          );
          const firstScriptableTab = tabs.find(
            tab => typeof tab.id === 'number' && !this.isExtensionRestrictedUrl(tab.url)
          );
          resolvedTabId = activeScriptableTab?.id ?? firstScriptableTab?.id;
        }

        const attemptSetOnTab = async (tabId: number | undefined) =>
          this.chromeExtensionService.setFileInputFiles({
            tabId,
            selector: normalizedSelector,
            filePaths: normalizedPaths,
            skipAvailabilityCheck: true,
          });

        let result = await attemptSetOnTab(resolvedTabId);

        if (!result.success && this.isExtensionUploadNotAllowedError(result.error)) {
          console.warn(
            '⚠️ [BrowserAutomationService] setFileInputFiles returned "Not allowed"; refreshing extension state and retrying once.',
            {
              tabId: resolvedTabId,
              selector: normalizedSelector,
            }
          );
          this.chromeExtensionService.refreshAvailability();
          cachedTabs = null;
          if (typeof resolvedTabId === 'number') {
            try {
              await this.chromeExtensionService.activateTab(
                resolvedTabId,
                this.withExtensionAvailability()
              );
            } catch {
              // Best-effort only.
            }
          } else {
            try {
              const tabs = await getTabs();
              const activeScriptableTab = tabs.find(
                tab =>
                  tab.active === true &&
                  typeof tab.id === 'number' &&
                  !this.isExtensionRestrictedUrl(tab.url)
              );
              const firstScriptableTab = tabs.find(
                tab => typeof tab.id === 'number' && !this.isExtensionRestrictedUrl(tab.url)
              );
              resolvedTabId = activeScriptableTab?.id ?? firstScriptableTab?.id;
            } catch {
              // Ignore tab refresh errors; retry below will return concrete error.
            }
          }
          result = await attemptSetOnTab(resolvedTabId);
        }

        // Retry once on another scriptable tab only when no tab target was explicitly pinned.
        if (!result.success && !explicitTargetRequested) {
          try {
            const tabs = await getTabs();
            const fallbackTab = tabs.find(
              tab =>
                typeof tab.id === 'number' &&
                tab.id !== resolvedTabId &&
                !this.isExtensionRestrictedUrl(tab.url)
            );
            if (fallbackTab?.id !== undefined) {
              const retry = await attemptSetOnTab(fallbackTab.id);
              if (retry.success) {
                result = retry;
                resolvedTabId = fallbackTab.id;
              }
            }
          } catch {
            // Ignore retry errors; extensionError below captures final failure.
          }
        }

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
      const tabId = options?.tabId;
      const clickType = options?.clickType ?? 'left';
      const button = clickType === 'right' ? 'right' : 'left';
      const clickCount = clickType === 'double' ? 2 : 1;
      const cdpResult = await this.chromeExtensionService.dispatchMouseClick({
        tabId,
        x: Math.round(x),
        y: Math.round(y),
        button,
        clickCount,
        skipAvailabilityCheck: true,
      });
      if (cdpResult.success) {
        const resolvedTabId = typeof tabId === 'number' ? tabId : cdpResult.tabId;
        if (extensionSession && typeof resolvedTabId === 'number') {
          this.updateExtensionSessionTab(sessionId, resolvedTabId);
        }
        return {
          success: true,
          clickedAt: { x, y },
        };
      }
      const code = `(() => {
        const x = ${Math.round(x)};
        const y = ${Math.round(y)};
        const clickType = ${JSON.stringify(clickType)};
        const el = document.elementFromPoint(x, y);
        if (!el) return { ok: false, error: 'No element at coordinates' };
        const button = clickType === 'right' ? 2 : 0;
        const evtInit = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button };
        el.dispatchEvent(new MouseEvent('mousemove', evtInit));
        el.dispatchEvent(new MouseEvent('mousedown', evtInit));
        el.dispatchEvent(new MouseEvent('mouseup', evtInit));
        const clickEvent = clickType === 'right' ? 'contextmenu' : 'click';
        el.dispatchEvent(new MouseEvent(clickEvent, evtInit));
        if (clickType === 'double') {
          el.dispatchEvent(new MouseEvent('dblclick', evtInit));
        }
        if (typeof el.click === 'function' && clickType !== 'right') {
          el.click();
        }
        return { ok: true };
      })()`;
      const result = await this.chromeExtensionService.executeJavaScript(
        code,
        this.withExtensionAvailability({ tabId })
      );
      const resolvedTabId = typeof tabId === 'number' ? tabId : result.tabId;
      if (extensionSession && typeof resolvedTabId === 'number') {
        this.updateExtensionSessionTab(sessionId, resolvedTabId);
      }
      return {
        success: result.success && result.result?.ok !== false,
        error: result.success ? undefined : cdpResult.error || result.error,
        clickedAt: { x, y },
      };
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.click(sessionId, x, y, { clickType: options?.clickType });
    }
    return super.clickAtCoordinates(sessionId, x, y, options);
  }

  async typeWithSpecialKeys(
    sessionId: string,
    text: string,
    options: {
      pressEnter?: boolean;
      specialKeys?: string[];
      clearBehavior?: 'none' | 'selectAllDelete';
      tabId?: number;
    } = {}
  ): Promise<any> {
    if (this.isExtensionAutomationSession(sessionId)) {
      const extensionSession = this.getExtensionSession(sessionId);
      const tabId = options.tabId;
      const shouldClear = options.clearBehavior === 'selectAllDelete';
      const pressEnter = Boolean(options.pressEnter);
      const specialKeys = options.specialKeys ?? [];
      let resolvedTabId =
        typeof tabId === 'number'
          ? tabId
          : typeof extensionSession?.tabId === 'number'
            ? extensionSession.tabId
            : undefined;

      const updateResolvedTabId = (candidate?: number): void => {
        if (typeof candidate !== 'number') {
          return;
        }
        resolvedTabId = candidate;
        if (extensionSession) {
          this.updateExtensionSessionTab(sessionId, candidate);
        }
      };

      const dispatchKeyEvent = async (params: CdpDispatchKeyEventParams): Promise<void> => {
        const result = await this.chromeExtensionService.dispatchKeyEvent({
          tabId: resolvedTabId,
          skipAvailabilityCheck: true,
          ...params,
        });
        updateResolvedTabId(result.tabId);
        if (!result.success) {
          throw new Error(result.error || `Failed to dispatch CDP key event (${params.type})`);
        }
      };

      try {
        await CdpBrowserAutomationService.runCdpTypingSequence({
          text,
          clearBeforeType: shouldClear,
          pressEnter,
          specialKeys,
          dispatchKeyEvent,
        });

        return {
          success: true,
          typedText: text,
          typingMethod: 'cdp-dispatch',
        };
      } catch (error) {
        const cdpError = error instanceof Error ? error.message : String(error);
        const canUseJsFallback = specialKeys.length === 0;
        if (canUseJsFallback) {
          try {
            this.chromeExtensionService.refreshAvailability();
            const escapedText = JSON.stringify(text);
            const code = `(() => {
  const target =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : document.querySelector('textarea, input, [contenteditable="true"], [role="textbox"]');
  if (!(target instanceof HTMLElement)) {
    return { ok: false, error: 'No editable target found' };
  }
  target.focus();
  const clearBeforeType = ${shouldClear ? 'true' : 'false'};
  const pressEnter = ${pressEnter ? 'true' : 'false'};
  const nextValue = ${escapedText};
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    if (clearBeforeType) {
      target.value = '';
    }
    target.value = nextValue;
    target.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextValue, inputType: clearBeforeType ? 'insertReplacementText' : 'insertText' }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    if (clearBeforeType) {
      target.textContent = '';
    }
    target.textContent = nextValue;
    target.dispatchEvent(new InputEvent('input', { bubbles: true, data: nextValue, inputType: clearBeforeType ? 'insertReplacementText' : 'insertText' }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (pressEnter) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      const form = target.form;
      if (form) {
        form.requestSubmit?.();
      }
    }
  }
  return { ok: true };
})();`;
            const jsFallback = await this.chromeExtensionService.executeJavaScript(code, {
              tabId: resolvedTabId,
              skipAvailabilityCheck: true,
            });
            updateResolvedTabId(jsFallback.tabId);
            if (jsFallback.success && jsFallback.result?.ok !== false) {
              return {
                success: true,
                typedText: text,
                typingMethod: 'extension-js-fallback',
              };
            }
            const jsError =
              jsFallback.error ||
              (jsFallback.result &&
              typeof jsFallback.result === 'object' &&
              'error' in jsFallback.result &&
              typeof (jsFallback.result as Record<string, unknown>).error === 'string'
                ? ((jsFallback.result as Record<string, unknown>).error as string)
                : 'Extension JS fallback failed');
            return {
              success: false,
              error: `${cdpError || 'CDP typing failed'}; JS fallback failed: ${jsError}`,
              typedText: text,
              typingMethod: 'cdp-failed',
            };
          } catch (fallbackError) {
            const jsError =
              fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
            return {
              success: false,
              error: `${cdpError || 'CDP typing failed'}; JS fallback failed: ${jsError}`,
              typedText: text,
              typingMethod: 'cdp-failed',
            };
          }
        }
        return {
          success: false,
          error: cdpError || 'CDP typing failed',
          typedText: text,
          typingMethod: 'cdp-failed',
        };
      }
    }
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.type(sessionId, text, {
        pressEnter: options.pressEnter,
        clearBeforeType: options.clearBehavior === 'selectAllDelete',
      });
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
      const tabId = options?.tabId;
      const deltaX = Number(deltas.deltaX ?? 0);
      const deltaY = Number(deltas.deltaY ?? 0);
      const cdpResult = await this.chromeExtensionService.dispatchMouseWheel({
        tabId,
        x: options?.x,
        y: options?.y,
        deltaX,
        deltaY,
        skipAvailabilityCheck: true,
      });
      let resolvedTabId = typeof tabId === 'number' ? tabId : cdpResult.tabId;
      if (!cdpResult.success) {
        const code = `window.scrollBy(${deltaX}, ${deltaY});`;
        const jsResult = await this.chromeExtensionService.executeJavaScript(
          code,
          this.withExtensionAvailability({ tabId })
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
      await this.desktopProvider.scroll(sessionId, deltas.deltaX ?? 0, deltas.deltaY ?? 0);
      return;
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
    toolName?: string
  ): Promise<void> {
    if (this.isDesktopAutomationSession(sessionId, agentId, windowId)) {
      return;
    }
    if (this.isExtensionAutomationSession(sessionId, agentId, windowId)) {
      await this.captureExtensionLiveFrame(sessionId, agentId, windowId, toolName);
      return;
    }
    await this.capturePlaywrightLiveFrame(sessionId, agentId, windowId, toolName);
  }

  async captureExtensionLiveFrameNow(
    sessionId: string,
    agentId?: string,
    windowId?: string,
    toolName?: string
  ): Promise<void> {
    await this.captureExtensionLiveFrame(sessionId, agentId, windowId, toolName);
  }

  private async captureExtensionLiveFrame(
    sessionId: string,
    agentId?: string,
    windowId?: string,
    toolName?: string
  ): Promise<void> {
    if (!agentId || !sessionId) {
      return;
    }

    const extensionSession = this.getExtensionSession(sessionId);
    const rawWindowId = (windowId ?? extensionSession?.windowId ?? '').trim();
    const normalizedWindowId = this.normalizeExtensionWindowId(rawWindowId);
    const streamWindowId =
      (this.isNumericWindowId(normalizedWindowId) ? normalizedWindowId : undefined) ??
      (this.isNumericWindowId(extensionSession?.windowId) ? extensionSession?.windowId : undefined);
    if (!streamWindowId) {
      return;
    }
    const streamId = this.getExtensionStreamId(streamWindowId);
    const captureKey = `${sessionId}:${extensionSession?.tabId ?? streamWindowId}`;
    const lastCaptureAt = this.extensionLastCaptureAt.get(captureKey);
    const now = Date.now();
    if (
      lastCaptureAt &&
      now - lastCaptureAt < BrowserAutomationService.EXTENSION_CAPTURE_COOLDOWN_MS
    ) {
      return;
    }
    const existingCapture = this.extensionCaptureInFlight.get(captureKey);
    if (existingCapture) {
      return await existingCapture;
    }
    this.extensionLastCaptureAt.set(captureKey, now);
    const capturePromise = (async () => {
      const screenshot = await this.chromeExtensionService.captureScreenshot({
        tabId: extensionSession?.tabId,
        skipAvailabilityCheck: true,
      });
      if (!screenshot.success || !screenshot.dataUrl) {
        console.warn(
          `⚠️ [BrowserAutomationService] Extension live frame capture failed: ${
            screenshot.error || 'unknown error'
          }`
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
      try {
        const info = await this.chromeExtensionService.getPageInfo({
          tabId: extensionSession?.tabId,
          skipAvailabilityCheck: true,
        });
        pageTitle = info?.title;
        pageUrl = info?.url;
      } catch {
        pageTitle = undefined;
      }

      if (!pageTitle) {
        try {
          const result = await this.chromeExtensionService.executeJavaScript(
            'document.title',
            this.withExtensionAvailability({ tabId: extensionSession?.tabId })
          );
          if (result.success && typeof result.result === 'string') {
            pageTitle = result.result;
          }
        } catch {
          // Ignore fallback failures.
        }
      }

      if (!pageUrl) {
        try {
          const result = await this.chromeExtensionService.executeJavaScript(
            'location.href',
            this.withExtensionAvailability({ tabId: extensionSession?.tabId })
          );
          if (result.success && typeof result.result === 'string') {
            pageUrl = result.result;
          }
        } catch {
          // Ignore fallback failures.
        }
      }

      const appId = this.getExtensionAppId();
      const appName = this.getExtensionAppName();
      if (typeof this.extensionAppIconCache === 'undefined') {
        try {
          this.extensionAppIconCache =
            await this.windowManagementServiceRef.getAppIconBase64(appId);
        } catch {
          this.extensionAppIconCache = null;
        }
      }
      const appIcon = this.extensionAppIconCache ?? undefined;
      const windowName = pageTitle || pageUrl || appName;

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

      const appId = this.getExtensionAppId();
      const appName = this.getExtensionAppName();
      if (typeof this.extensionAppIconCache === 'undefined') {
        try {
          this.extensionAppIconCache =
            await this.windowManagementServiceRef.getAppIconBase64(appId);
        } catch {
          this.extensionAppIconCache = null;
        }
      }
      const appIcon = this.extensionAppIconCache ?? undefined;
      const windowName = pageTitle || pageUrl || appName;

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
      const result = await this.chromeExtensionService.captureScreenshot({
        tabId: options?.tabId ?? extensionSession?.tabId,
        skipAvailabilityCheck: true,
        allowFocus: options?.allowFocus === true,
      });
      if (!result.success || !result.dataUrl) {
        return {
          success: false,
          error: result.error || 'Failed to capture screenshot via extension',
        };
      }
      const base64 = result.dataUrl.split(',')[1] ?? '';
      await fs.promises.writeFile(savePath, Buffer.from(base64, 'base64'));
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
