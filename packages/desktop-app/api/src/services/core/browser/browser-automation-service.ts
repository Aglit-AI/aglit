import type { LiveStreamController } from '@aglit-ai/types';
import { inject, singleton } from 'tsyringe';

import {
  BrowserProviderNavigationResult,
  BrowserProviderNavigateOptions,
  BrowserProviderPageInfo,
  BrowserProviderJavaScriptResult,
  BrowserProviderScreenshotOptions,
  BrowserProviderScreenshotResult,
  ProviderSelectionCriteria,
  selectBrowserProvider,
} from './browser-provider-interface';
import { DesktopAutomationBrowserProvider } from './desktop-automation-browser-provider';
import {
  BrowserSecurityOptions,
  BrowserToolMetadata,
  BrowserConsoleLogSnapshot,
  BrowserNavigationResult,
  ElectronLogEntry,
  PlaywrightBrowserProvider,
} from './playwright-browser-provider';
import { FileStorageManager } from '../file-storage-manager';
import { BrowserProfileService } from '../../profile/browser-profile-service';
import { SessionManager } from '../session-manager';
import { WindowManagementService } from '../window';

interface DesktopSessionRecord {
  agentId: string;
  sessionId: string;
  windowId: string;
}

@singleton()
export class BrowserAutomationService extends PlaywrightBrowserProvider {
  private readonly storageManagerRef: FileStorageManager;
  private readonly desktopProvider: DesktopAutomationBrowserProvider;
  private readonly browserProfileServiceRef: BrowserProfileService;
  private readonly desktopSessions: Map<string, DesktopSessionRecord>;
  private readonly desktopSessionsByWindowId: Map<string, string>;

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager,
    @inject('BrowserProfileService') browserProfileService: BrowserProfileService,
    @inject('SessionManager') sessionManager: SessionManager,
    @inject('LiveStreamControllerService') liveStreamControllerService: LiveStreamController,
    @inject(WindowManagementService) windowManagementService: WindowManagementService,
    @inject(DesktopAutomationBrowserProvider) desktopProvider: DesktopAutomationBrowserProvider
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
    this.desktopSessions = new Map();
    this.desktopSessionsByWindowId = new Map();
  }

  private sanitizeWindowIdForPath(windowId: string): string {
    const trimmed = typeof windowId === 'string' ? windowId.trim() : '';
    return (trimmed || 'window').replace(/[\\/:*?"<>|]+/g, '_');
  }

  private getDesktopSession(sessionId: string): DesktopSessionRecord | null {
    return this.desktopSessions.get(sessionId) ?? null;
  }

  private findDesktopSession(
    sessionId: string,
    agentId?: string,
    browserId?: string
  ): DesktopSessionRecord | null {
    const record = this.getDesktopSession(sessionId);
    if (!record) {
      return null;
    }

    if (agentId && record.agentId !== agentId) {
      return null;
    }

    if (browserId && record.windowId !== browserId) {
      return null;
    }

    return record;
  }

  private isDesktopAutomationSession(
    sessionId: string,
    agentId?: string,
    browserId?: string
  ): boolean {
    return this.findDesktopSession(sessionId, agentId, browserId) !== null;
  }

  private trackDesktopSession(sessionId: string, agentId: string, windowId: string): void {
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
    });
    this.desktopSessionsByWindowId.set(canonicalWindowId, sessionId);
  }

  private untrackDesktopSession(sessionId: string): void {
    const record = this.desktopSessions.get(sessionId);
    if (record) {
      this.desktopSessionsByWindowId.delete(record.windowId);
    }
    this.desktopSessions.delete(sessionId);
  }

  private ensureDesktopSessionPath(sessionId: string, agentId: string, windowId: string): string {
    const sanitizedWindowId = this.sanitizeWindowIdForPath(windowId);
    return this.storageManagerRef.getFullFilePath(
      ['agents', agentId, 'sessions', sessionId, 'browsers', sanitizedWindowId],
      { ensureDirectory: true }
    );
  }

  private async resolveDesktopPreferenceFromProfile(
    profileId?: string
  ): Promise<boolean | null> {
    if (!profileId) {
      return null;
    }

    try {
      const profile = await this.browserProfileServiceRef.getProfile(profileId);
      if (!profile) {
        return null;
      }
      const allowedOrigins = profile.settings?.securitySettings?.allowedOrigins;
      const hasSandboxRestrictions =
        Array.isArray(allowedOrigins) && allowedOrigins.length > 0;
      return hasSandboxRestrictions ? false : true;
    } catch {
      return null;
    }
  }

  private async shouldUseDesktopAutomation(options?: BrowserSecurityOptions): Promise<boolean> {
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
    const hasSandboxRestrictions =
      Array.isArray(allowedOrigins) && allowedOrigins.length > 0;
    return selectBrowserProvider({
      profileId: options?.browserProfileId,
      isSandboxed: hasSandboxRestrictions,
      platform: process.platform,
    }) === 'osa';
  }

  async navigateToUrl(
    sessionId: string,
    browserId: string | undefined,
    url: string,
    options: BrowserSecurityOptions = {},
    agentId: string,
    retryAttempt: number = 0
  ): Promise<BrowserNavigationResult> {
    if (await this.shouldUseDesktopAutomation(options)) {
      return this.navigateWithDesktopAutomation(sessionId, browserId, url, options, agentId);
    }

    this.untrackDesktopSession(sessionId);
    return super.navigateToUrl(sessionId, browserId, url, options, agentId, retryAttempt);
  }

  private async performDesktopNavigation(
    sessionId: string,
    requestedBrowserId: string | undefined,
    agentId: string,
    navigate: () => Promise<BrowserProviderNavigationResult>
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

    this.trackDesktopSession(sessionId, agentId, rawWindowId);
    const sessionPath = this.ensureDesktopSessionPath(sessionId, agentId, rawWindowId);
    return {
      ...result,
      windowId: rawWindowId,
      sessionPath,
    };
  }

  private async navigateWithDesktopAutomation(
    sessionId: string,
    browserId: string | undefined,
    url: string,
    options: BrowserSecurityOptions,
    agentId: string
  ): Promise<BrowserNavigationResult> {
    const desktopOptions: BrowserProviderNavigateOptions = {
      browserType: 'chrome',
      displayNumber: options.displayNumber,
      timeoutMs: options.timeoutMs,
      agentId,
    };

    return this.performDesktopNavigation(sessionId, browserId, agentId, () =>
      this.desktopProvider.navigate(sessionId, url, desktopOptions)
    );
  }

  async navigateWithDesktopAutomationNetworkLogs(
    sessionId: string,
    browserId: string,
    url: string,
    agentId: string
  ): Promise<BrowserNavigationResult> {
    return this.performDesktopNavigation(sessionId, browserId, agentId, () =>
      this.desktopProvider.navigateWithNetworkLogs(sessionId, url, { agentId })
    );
  }

  isOSASession(sessionId: string, agentId: string, browserId?: string): boolean {
    return this.isDesktopAutomationSession(sessionId, agentId, browserId);
  }

  async closeSession(
    sessionId: string,
    agentId?: string,
    browserId?: string
  ): Promise<{ recordingPath?: string; thumbnailPath?: string }> {
    const desktopEntry = this.findDesktopSession(sessionId, agentId, browserId);
    if (desktopEntry) {
      await this.desktopProvider.closeSession(sessionId);
      this.untrackDesktopSession(sessionId);
      return {};
    }

    this.untrackDesktopSession(sessionId);
    return super.closeSession(sessionId, agentId, browserId);
  }

  async closeAllSessions(): Promise<void> {
    await Promise.all([super.closeAllSessions(), this.desktopProvider.closeAllSessions()]);
    this.desktopSessions.clear();
    this.desktopSessionsByWindowId.clear();
  }

  hasSession(sessionId: string): boolean {
    return super.hasSession(sessionId) || this.desktopProvider.hasSession(sessionId);
  }

  resolveSessionIdForAgent(
    agentId?: string,
    requestedSessionId?: string,
    browserId?: string
  ): string | undefined {
    const sessionId = super.resolveSessionIdForAgent(agentId, requestedSessionId, browserId);
    if (sessionId || !browserId) {
      return sessionId;
    }

    const trimmedBrowserId = browserId.trim();
    return this.desktopSessionsByWindowId.get(trimmedBrowserId);
  }

  getSessionInfo(sessionId: string) {
    return super.getSessionInfo(sessionId) ?? this.desktopProvider.getSessionInfo(sessionId);
  }

  async listBrowsersForAgent(agentId: string) {
    const browsers = await super.listBrowsersForAgent(agentId);
    const desktopSessions = await this.desktopProvider.listSessionsForAgent(agentId);
    return [...browsers, ...desktopSessions];
  }

  async getPageInfo(sessionId: string): Promise<BrowserProviderPageInfo> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.getPageInfo(sessionId);
    }
    return super.getPageInfo(sessionId);
  }

  async executeJavaScript(
    sessionId: string,
    code: string
  ): Promise<BrowserProviderJavaScriptResult> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.executeJavaScript(sessionId, code);
    }
    return super.executeJavaScript(sessionId, code);
  }

  async clickAtCoordinates(
    sessionId: string,
    x: number,
    y: number,
    options?: { implicitWaitMs?: number }
  ): Promise<any> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.click(sessionId, x, y);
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
    } = {}
  ): Promise<any> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.type(sessionId, text, {
        pressEnter: options.pressEnter,
        clearBeforeType: options.clearBehavior === 'selectAllDelete',
      });
    }
    return super.typeWithSpecialKeys(sessionId, text, options);
  }

  async scrollBy(sessionId: string, deltas: { deltaX?: number; deltaY?: number }): Promise<void> {
    if (this.isDesktopAutomationSession(sessionId)) {
      await this.desktopProvider.scroll(sessionId, deltas.deltaX ?? 0, deltas.deltaY ?? 0);
      return;
    }
    await super.scrollBy(sessionId, deltas);
  }

  async screenshot(
    sessionId: string,
    savePath: string,
    options?: BrowserProviderScreenshotOptions
  ): Promise<BrowserProviderScreenshotResult> {
    if (this.isDesktopAutomationSession(sessionId)) {
      return this.desktopProvider.screenshot(sessionId, savePath, options);
    }
    return super.screenshot(sessionId, savePath, options);
  }
}

export type {
  BrowserSecurityOptions,
  BrowserToolMetadata,
  BrowserConsoleLogSnapshot,
  ElectronLogEntry,
} from './playwright-browser-provider';
export { BrowserAutomationService as BrowserService };
