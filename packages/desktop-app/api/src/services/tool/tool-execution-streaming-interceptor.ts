import { CallToolResult } from '@aglit-ai/types';
import { container, singleton } from 'tsyringe';

import { BrowserService } from '../core/browser/browser-automation-service';
import { DesktopService } from '../core/desktop-automation-service';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { WindowManagementService } from '../core/window';
import { ToolExecutionContext } from './tool-provider-types';
import { AgentManagementService } from '../agent/agent-management-service';
import { DesktopAppProfileService } from '../profile/desktop-app-profile-service';

const COMPACT_BROWSER_READ_ACTIONS = new Set([
  'navigate',
  'list',
  'list_tabs',
  'list_windows',
  'list_history',
  'view',
  'query_dom',
  'get_state',
  'execute_javascript',
  'view_logs',
  'view_assets',
]);

const closesBrowserTab = (toolId: string, action: unknown): boolean =>
  toolId === 'p1_browser' && action === 'close_tab';

/**
 * Unified streaming target using appId/windowId model.
 *
 * appId values:
 * - Native apps (headed): bundle ID (e.g., 'com.google.Chrome', 'com.apple.Terminal')
 * - Headless PTY terminals: 'terminal' (well-known)
 * - Full desktop capture: 'desktop' (well-known)
 *
 * windowId values:
 * - Native apps: CGWindowNumber or browserId
 * - Headless terminals: terminalSessionId
 * - Desktop: canonical display target (`display:${displayId}`)
 */
interface StreamingTarget {
  /** Bundle ID or well-known ID ('terminal', 'desktop') */
  appId: string;
  /** Window/instance identifier */
  windowId?: string;
  /** Optional browser tab identifier for extension-backed browser streams */
  tabId?: string;
  /** Stream identifier when it differs from windowId */
  streamId?: string;
  /** True when request is explicitly user-initiated (allows interactive streaming) */
  userInitiated?: boolean;
  /** Browser automation stream (extension or Playwright screenshot capture path) */
  browserAutomation?: boolean;
}

/**
 * Global interceptor that automatically starts window/app streaming
 * based on tool execution results.
 *
 * This centralizes all streaming logic so individual tool providers
 * don't need to manually manage their own capture loops.
 */
/**
 * Before frame data captured before tool execution.
 */
interface BeforeFrameData {
  path: string;
  timestamp: number;
  streamId: string;
}

@singleton()
export class ToolExecutionStreamingInterceptor {
  private activeStreamKeys = new Set<string>();
  private agentDesktopAccessCache = new Map<string, boolean>();
  private userInitiatedDesktopOverrides = new Map<string, boolean>();
  /**
   * Stores "before" frames captured before tool execution, keyed by toolExecutionId.
   * These are used to show before/after comparisons in the UI.
   */
  private pendingBeforeFrames = new Map<string, BeforeFrameData>();
  /**
   * Track last capture time per stream to avoid duplicate captures.
   * Key: streamId, Value: timestamp of last capture
   */
  private lastCaptureTime = new Map<string, number>();
  private static readonly CAPTURE_DEDUP_MS = 500; // Skip capture if we captured within 500ms

  private normalizeStreamWindowId(value: unknown, appId?: string): string | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(Math.trunc(value));
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return undefined;
      }
      if (appId && appId.toLowerCase() === 'terminal') {
        return trimmed;
      }
      if (/^\d+$/.test(trimmed)) {
        return trimmed;
      }
      const patterns = [/window:(\d+)/i, /display:(\d+)/i];
      for (const pattern of patterns) {
        const match = trimmed.match(pattern);
        if (match?.[1]) {
          return match[1];
        }
      }
      return trimmed;
    }
    return undefined;
  }

  private normalizeDesktopWindowId(value: unknown): string | undefined {
    const displayId = this.extractDesktopDisplayId(value);
    return displayId ? `display:${displayId}` : undefined;
  }

  private shouldSkipBrowserNavigateStream(toolId: string, meta?: Record<string, unknown>): boolean {
    if (!meta || toolId !== 'p1_browser') {
      return false;
    }

    const action = typeof meta.action === 'string' ? meta.action.toLowerCase() : '';
    if (action !== 'navigate') {
      return false;
    }

    const rawTitle = typeof meta.title === 'string' ? meta.title.trim() : '';
    const normalizedTitle = rawTitle.toLowerCase();
    const looksUntitledOrBlank =
      rawTitle.length === 0 || normalizedTitle === 'untitled' || normalizedTitle === 'unknown';
    if (!looksUntitledOrBlank) {
      return false;
    }

    const rawUrl = typeof meta.url === 'string' ? meta.url.trim() : '';
    if (!rawUrl) {
      return true;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return true;
    }

    const pathname = parsedUrl.pathname.toLowerCase();
    const search = parsedUrl.search.toLowerCase();
    const looksLikeDownloadPath =
      pathname.includes('/download/') ||
      pathname.endsWith('/download') ||
      pathname.includes('/export/');
    const looksLikeBinaryDownload =
      /\.(zip|gz|tgz|tar|rar|7z|csv|tsv|xls|xlsx|doc|docx|ppt|pptx|pdf|dmg|pkg|exe|msi|deb|rpm|iso|mp3|mp4|mov|avi|wav)$/i.test(
        pathname
      );
    const looksLikeDownloadQuery =
      /(?:[?&])(download|dl|attachment|export)(?:=|&|$)/i.test(search) ||
      /(?:[?&])(format|type)=(csv|tsv|xlsx?|zip|pdf)(?:&|$)/i.test(search);

    return looksLikeDownloadPath || looksLikeBinaryDownload || looksLikeDownloadQuery;
  }

  private isElectronAutomationStreamingTarget(
    appId: string | undefined,
    windowId: string | undefined
  ): boolean {
    const normalizedAppId = typeof appId === 'string' ? appId.trim().toLowerCase() : '';
    const normalizedWindowId = typeof windowId === 'string' ? windowId.trim().toLowerCase() : '';
    return (
      normalizedAppId.startsWith('electron-automation') ||
      normalizedAppId.startsWith('aglit-self') ||
      normalizedWindowId.startsWith('electron-automation:') ||
      normalizedWindowId.startsWith('aglit-self:')
    );
  }

  private isBrowserAutomationTarget(target: StreamingTarget): boolean {
    if (target.browserAutomation === true) {
      return true;
    }

    const appId = target.appId?.trim().toLowerCase() ?? '';
    return appId === 'browser' || typeof target.tabId === 'string';
  }

  private isUserInitiatedToolAction(source?: Record<string, unknown> | null): boolean {
    if (!source || typeof source !== 'object') {
      return false;
    }

    if (source.__userInitiated === true) {
      return true;
    }

    const initiatedBy = (source as { initiatedBy?: unknown }).initiatedBy;
    if (typeof initiatedBy === 'string' && initiatedBy.toLowerCase() === 'user') {
      return true;
    }

    const actionSource = (source as { source?: unknown }).source;
    return typeof actionSource === 'string' && actionSource.toLowerCase() === 'user';
  }

  private shouldSuppressStreaming(source?: Record<string, unknown> | null): boolean {
    if (!source || typeof source !== 'object') {
      return false;
    }

    const directFlag = source.live_stream;
    if (directFlag === false || directFlag === 0 || directFlag === 'false' || directFlag === '0') {
      return true;
    }

    const camelFlag = source.liveStream;
    if (camelFlag === false || camelFlag === 0 || camelFlag === 'false' || camelFlag === '0') {
      return true;
    }

    const emitFlag = source.emitLiveStream;
    if (emitFlag === false || emitFlag === 0 || emitFlag === 'false' || emitFlag === '0') {
      return true;
    }

    return false;
  }

  private get desktopService(): DesktopService {
    return container.resolve(DesktopService);
  }

  private get browserService(): BrowserService {
    return container.resolve(BrowserService);
  }

  private get windowManager(): WindowManagementService {
    return container.resolve(WindowManagementService);
  }

  private get liveStreamController(): LiveStreamControllerService {
    return container.resolve(LiveStreamControllerService);
  }

  private get agentManagementService(): AgentManagementService {
    return container.resolve(AgentManagementService);
  }

  private get desktopAppProfileService(): DesktopAppProfileService {
    return container.resolve(DesktopAppProfileService);
  }

  /**
   * Called BEFORE tool execution to pre-initialize streams.
   * This ensures the stream exists before the tool runs, so annotations
   * can be attached during execution.
   */
  async onBeforeToolExecution(
    toolId: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<void> {
    // Native providers project their own exact-target capture and stream. Custom
    // web tools call those providers; legacy capture would use ownership records
    // that do not exist for native tab ids and can hold completion indefinitely.
    if (toolId === 'p1_codex_browser' || toolId === 'p1_codex_computer' ||
        toolId.startsWith('custom_web_')) return;
    if (!context?.sessionId || !context?.agentId) {
      return;
    }

    if (
      closesBrowserTab(toolId, args.action) ||
      // Browser actions own their capture. A fire-and-forget before-frame can
      // hold the tab debugger while navigation or input begins.
      toolId === 'p1_browser' ||
      // Native phone streams are registered by their assigned-device adapter.
      // A mobile bundleId must never start Mac application capture.
      toolId === 'p1_iphone' ||
      this.shouldSuppressStreaming(args)
    ) {
      return;
    }

    // Extract streaming target from tool args and context (not result, since we haven't executed yet)
    const target = this.extractStreamingTargetFromArgs(toolId, args, context);
    if (!target) {
      return;
    }

    // Check desktop access before starting desktop stream
    if (target.appId === 'desktop') {
      const userInitiated = this.isUserInitiatedToolAction(args);
      target.userInitiated = userInitiated;
      if (userInitiated && context?.id) {
        this.userInitiatedDesktopOverrides.set(context.id, true);
      }
      const hasAccess = await this.checkDesktopAccess(context.agentId);
      if (!hasAccess && !userInitiated) {
        console.log(
          `[ToolExecutionStreamingInterceptor] Skipping desktop stream - agent ${context.agentId} has no desktop access`
        );
        return;
      }
      if (!hasAccess && userInitiated) {
        console.log(
          `[ToolExecutionStreamingInterceptor] Allowing desktop stream for user-initiated request despite restricted profile (agent ${context.agentId})`
        );
      }
    }

    // Start streaming before tool execution
    try {
      await this.ensureStreamingStarted(target, context);
      // Fire-and-forget the "before" frame capture - it's only for comparison UI
      // The important capture happens in onToolExecutionComplete
      void this.captureImmediateFrame(target, context)
        .then(() => {
          // Capture the "before" frame for before/after comparison after immediate frame is ready
          if (context.id) {
            const beforeFrame = this.captureCurrentFrame(target, context);
            if (beforeFrame) {
              this.pendingBeforeFrames.set(context.id, beforeFrame);
            }
          }
        })
        .catch(err => {
          console.warn(`[ToolExecutionStreamingInterceptor] Before-frame capture failed:`, err);
        });
    } catch (error) {
      console.warn(
        `[ToolExecutionStreamingInterceptor] Failed to pre-start streaming for ${target.appId}:`,
        error
      );
    }
  }

  /**
   * Called after every tool execution to:
   * 1. Start streaming if a window/app is identified in the result (fallback if not pre-started)
   * 2. Augment the result with the latest frame from the live stream
   *
   * Returns the augmented result with the latest frame added to _meta.
   */
  async onToolExecutionComplete(
    toolId: string,
    result: CallToolResult,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (toolId === 'p1_iphone' || toolId === 'p1_codex_browser' ||
        toolId === 'p1_codex_computer' || toolId.startsWith('custom_web_')) {
      if (context?.id) this.pendingBeforeFrames.delete(context.id);
      return result;
    }
    if (!context?.sessionId || !context?.agentId) {
      return result;
    }

    const resultMeta =
      (result as { _meta?: Record<string, unknown> | null } | null)?._meta ?? undefined;
    // Closing a target must not restart its stream or capture the newly active tab.
    if (
      closesBrowserTab(toolId, resultMeta?.action) ||
      (toolId === 'p1_browser' &&
        (resultMeta?.action === 'view' ||
          (resultMeta?.action === 'open_tab' && resultMeta?.background === true)))
    ) {
      if (context.id) this.pendingBeforeFrames.delete(context.id);
      return result;
    }
    if (this.shouldSuppressStreaming(resultMeta)) {
      return result;
    }

    const target = this.extractStreamingTarget(toolId, result, context);
    if (!target) {
      return result;
    }

    // Check desktop access before starting desktop stream
    if (target.appId === 'desktop') {
      const userInitiated = Boolean(
        context?.id && this.userInitiatedDesktopOverrides.get(context.id) === true
      );
      const resultInitiatedByUser = this.isUserInitiatedToolAction((result as any)?._meta);
      target.userInitiated = userInitiated || resultInitiatedByUser;
      if (context?.id) {
        this.userInitiatedDesktopOverrides.delete(context.id);
      }
      const isUserInitiated = target.userInitiated === true;
      const hasAccess = await this.checkDesktopAccess(context.agentId);
      if (!hasAccess && !isUserInitiated) {
        console.log(
          `[ToolExecutionStreamingInterceptor] Skipping desktop stream - agent ${context.agentId} has no desktop access`
        );
        return result;
      }
      if (!hasAccess && isUserInitiated) {
        console.log(
          `[ToolExecutionStreamingInterceptor] Allowing desktop stream for user-initiated request despite restricted profile (agent ${context.agentId})`
        );
      }
    }

    // Start streaming if not already (fallback for streams not pre-started)
    try {
      await this.ensureStreamingStarted(target, context);
      await this.captureImmediateFrame(target, context);
    } catch (error) {
      console.warn(
        `[ToolExecutionStreamingInterceptor] Failed to start streaming for ${target.appId}:`,
        error
      );
    }

    // Augment result with latest frame
    return this.augmentResultWithLatestFrame(result, target, context);
  }

  /**
   * Check if an agent has desktop access based on its profile settings.
   * Results are cached per agent to avoid repeated lookups.
   */
  private async checkDesktopAccess(agentId: string): Promise<boolean> {
    // Check cache first
    const cached = this.agentDesktopAccessCache.get(agentId);
    if (cached !== undefined) {
      return cached;
    }

    try {
      const agentConfig = await this.agentManagementService.getAgent(agentId);
      const desktopAppProfileId = agentConfig?.securityConfig?.desktopAppProfileId;
      const allowedAppIds =
        await this.desktopAppProfileService.getAllowedAppIds(desktopAppProfileId);

      // Agent has desktop access if allowedAppIds includes '*' or 'desktop'
      const hasDesktopAccess =
        allowedAppIds.includes('*') || allowedAppIds.some(id => id.toLowerCase() === 'desktop');

      // Cache the result
      this.agentDesktopAccessCache.set(agentId, hasDesktopAccess);
      return hasDesktopAccess;
    } catch (error) {
      // If we can't check access, proceed with starting stream (fail open)
      console.warn(
        `[ToolExecutionStreamingInterceptor] Failed to check desktop access for ${agentId}, proceeding:`,
        error
      );
      return true;
    }
  }

  /**
   * Extract streaming target from tool args and context (before execution).
   * Uses unified appId/windowId model.
   */
  private extractStreamingTargetFromArgs(
    toolId: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): StreamingTarget | null {
    // Check for browser tools - only return target if we have explicit browser windowId from args
    // Never use context.windowId or default appId - we must have the actual browser's windowId
    if (toolId === 'p1_browser') {
      const windowId = args?.windowId as string;
      const tabIdRaw = args?.tabId;
      const tabId =
        typeof tabIdRaw === 'number' && Number.isFinite(tabIdRaw)
          ? String(Math.trunc(tabIdRaw))
          : typeof tabIdRaw === 'string' && tabIdRaw.trim().length > 0
            ? tabIdRaw.trim()
            : undefined;

      // Browser live streams must be tab-scoped to avoid cross-tab churn and incorrect previews.
      if (!tabId) {
        return null;
      }

      const agentId = context?.agentId;
      const sessionId = context?.sessionId;
      const normalizedWindowId = this.normalizeStreamWindowId(windowId, 'browser');
      const normalizedTabId = this.normalizeStreamWindowId(tabId, 'browser');
      const extensionLookupWindowId = normalizedTabId ?? normalizedWindowId;

      if (
        agentId &&
        sessionId &&
        extensionLookupWindowId &&
        this.browserService.isExtensionSession(sessionId, agentId, extensionLookupWindowId)
      ) {
        const extensionStreamWindowId = this.browserService.resolveExtensionStreamWindowId(
          sessionId,
          extensionLookupWindowId,
          normalizedTabId
        );
        const extensionStreamIdSource = normalizedTabId ?? extensionStreamWindowId;
        if (!extensionStreamIdSource) {
          return null;
        }
        return {
          appId: this.browserService.getExtensionAppId(),
          windowId: extensionStreamIdSource,
          tabId: normalizedTabId ?? extensionStreamIdSource,
          streamId: this.browserService.getExtensionStreamId(extensionStreamIdSource),
          browserAutomation: true,
        };
      }

      // We have a windowId but need to resolve appId from it - don't assume any default
      // Return null and let post-execution handle it with proper appId from result metadata
      return null;
    }

    // Check for terminal tools (headless PTY)
    const terminalId = (args?.terminal_id as string) ?? (args?.terminalId as string);

    if (terminalId || toolId === 'p1_terminal') {
      return {
        appId: 'terminal',
        windowId: terminalId ?? context?.windowId ?? undefined,
      };
    }

    // Check for app/bundle target (native apps by their bundle ID)
    const appId = (args?.appId as string) ?? (args?.bundleId as string);

    if (appId) {
      if (appId.toLowerCase() === 'desktop') {
        const displayId = (args?.displayId ?? args?.display) as string | number | undefined;
        if (displayId !== undefined) {
          return {
            appId: 'desktop',
            windowId: this.normalizeDesktopWindowId(displayId),
          };
        }
      }
      const windowId =
        (args?.windowId as string) ?? (args?.browserId as string) ?? context?.windowId;
      return {
        appId,
        windowId: this.normalizeStreamWindowId(windowId, appId),
      };
    }

    // Check for desktop/display target
    const displayId = (args?.displayId ?? args?.display) as string | number;
    if (displayId !== undefined) {
      return {
        appId: 'desktop',
        windowId: this.normalizeDesktopWindowId(displayId),
      };
    }

    return null;
  }

  /**
   * Capture the current (latest) frame from the stream for before/after comparison.
   * Returns the frame data if available, null otherwise.
   */
  private captureCurrentFrame(
    target: StreamingTarget,
    context: ToolExecutionContext
  ): BeforeFrameData | null {
    const { sessionId, agentId } = context;
    const streamKey = target.streamId ?? target.windowId;
    if (!sessionId || !agentId || !streamKey) {
      return null;
    }

    try {
      // Get stream state and find latest frame
      const streamState = this.liveStreamController.getStreamState(agentId, sessionId);
      const stream = streamState?.[streamKey];

      if (!stream || !Array.isArray(stream.frames) || stream.frames.length === 0) {
        return null;
      }

      // Get the latest frame (last in array)
      const latestFrame = stream.frames[stream.frames.length - 1];
      if (!latestFrame) {
        return null;
      }

      // Handle different frame types
      if (latestFrame.type === 'visual' && latestFrame.path) {
        return {
          path: latestFrame.path,
          timestamp: latestFrame.timestamp,
          streamId: streamKey,
        };
      }

      if (latestFrame.type === 'terminal' && latestFrame.path) {
        // Terminal frames now use path field directly (asset-based storage)
        return {
          path: latestFrame.path,
          timestamp: latestFrame.timestamp,
          streamId: streamKey,
        };
      }

      return null;
    } catch (error) {
      console.warn('[ToolExecutionStreamingInterceptor] Failed to capture current frame:', error);
      return null;
    }
  }

  /**
   * Augment the tool result with the latest frame from the live stream.
   */
  private augmentResultWithLatestFrame(
    result: CallToolResult,
    target: StreamingTarget,
    context: ToolExecutionContext
  ): CallToolResult {
    const resultMeta =
      result._meta && typeof result._meta === 'object'
        ? (result._meta as Record<string, unknown>)
        : {};
    const action =
      typeof resultMeta.action === 'string' ? resultMeta.action.trim().toLowerCase() : '';
    if (this.isBrowserAutomationTarget(target) && COMPACT_BROWSER_READ_ACTIONS.has(action)) {
      // BaseBrowserTool already returns one session-scoped proof asset for these actions.
      // Keep before/after frames in live-stream state, not duplicated in the model payload.
      if (context.id) {
        this.pendingBeforeFrames.delete(context.id);
      }
      return result;
    }

    const { sessionId, agentId } = context;
    const streamKey = target.streamId ?? target.windowId;
    if (!sessionId || !agentId || !streamKey) {
      return result;
    }

    try {
      // Get stream state and find latest frame
      const streamState = this.liveStreamController.getStreamState(agentId, sessionId);
      const stream = streamState?.[streamKey];

      if (!stream || !Array.isArray(stream.frames) || stream.frames.length === 0) {
        return result;
      }

      // Get the latest frame (last in array) - this is the "after" frame
      const latestFrame = stream.frames[stream.frames.length - 1];
      if (!latestFrame) {
        return result;
      }

      // Extract frame path based on frame type
      let framePath: string | null = null;
      if (latestFrame.type === 'visual' && latestFrame.path) {
        framePath = latestFrame.path;
      } else if (latestFrame.type === 'terminal' && latestFrame.path) {
        // Terminal frames now use path field directly (asset-based storage)
        framePath = latestFrame.path;
      }

      if (!framePath) {
        return result;
      }

      // Get the "before" frame if we captured one
      const beforeFrame = context.id ? this.pendingBeforeFrames.get(context.id) : null;

      // Clean up the pending before frame
      if (context.id) {
        this.pendingBeforeFrames.delete(context.id);
      }

      const afterFrame = {
        path: framePath,
        timestamp: latestFrame.timestamp,
        streamId: streamKey,
      };

      // Augment the result with before/after frames in _meta
      const existingMeta = (result as any)._meta ?? {};
      return {
        ...result,
        _meta: {
          ...existingMeta,
          beforeFrame: beforeFrame ?? null,
          afterFrame,
          // Keep latestFrame for backwards compatibility (to be removed later)
          latestFrame: afterFrame,
        },
      };
    } catch (error) {
      // Don't fail the tool execution if frame augmentation fails
      console.warn(
        '[ToolExecutionStreamingInterceptor] Failed to augment result with latest frame:',
        error
      );
      return result;
    }
  }

  /**
   * Extract streaming target information from tool result _meta.
   * Tools MUST echo appId and windowId in _meta - no defaults or fallbacks to avoid wrong app streams.
   */
  private extractStreamingTarget(
    toolId: string,
    result: CallToolResult,
    context?: ToolExecutionContext
  ): StreamingTarget | null {
    const meta = (result as any)?._meta as Record<string, unknown> | undefined;
    if (this.shouldSkipBrowserNavigateStream(toolId, meta)) {
      const url = typeof meta?.url === 'string' ? meta.url : 'unknown-url';
      console.log(
        `[ToolExecutionStreamingInterceptor] Skipping browser stream for likely download navigation target (${url})`
      );
      return null;
    }

    const metaStreamId = typeof meta?.streamId === 'string' ? meta.streamId : undefined;
    const tabIdCandidate = meta?.targetTabId ?? meta?.tabId;
    const metaTabId =
      typeof tabIdCandidate === 'number' && Number.isFinite(tabIdCandidate)
        ? String(Math.trunc(tabIdCandidate))
        : typeof tabIdCandidate === 'string' && tabIdCandidate.trim().length > 0
          ? tabIdCandidate.trim()
          : undefined;
    // Get appId from result _meta only - tools must echo this, no defaults
    const appId = (meta?.appId as string) ?? (meta?.bundleId as string);

    // Get windowId from result _meta only - don't use context.windowId as fallback
    const windowId = (meta?.windowId as string) ?? (meta?.browserId as string);
    const targetWindowId = metaTabId ?? windowId;

    if (this.isElectronAutomationStreamingTarget(appId, targetWindowId)) {
      return null;
    }

    // Browser tools: require both appId and windowId from metadata - no fallbacks
    if (toolId === 'p1_browser') {
      if (!metaTabId) {
        return null;
      }
      if (!appId || !targetWindowId) {
        // Browser tool didn't provide required metadata - skip streaming
        return null;
      }
      const normalizedWindowId =
        this.normalizeStreamWindowId(targetWindowId, 'browser') ?? targetWindowId;
      const hasOsaResolver =
        typeof (this.browserService as { isOSASession?: unknown }).isOSASession === 'function';
      const isOsaBrowserSession = Boolean(
        context?.sessionId &&
        context?.agentId &&
        normalizedWindowId &&
        hasOsaResolver &&
        this.browserService.isOSASession(context.sessionId, context.agentId, normalizedWindowId)
      );
      return {
        appId,
        windowId: normalizedWindowId,
        tabId: metaTabId,
        browserAutomation: !isOsaBrowserSession,
      };
    }

    // If we have appId from metadata, use it
    if (appId && targetWindowId) {
      return {
        appId,
        windowId: this.normalizeStreamWindowId(targetWindowId, appId),
        tabId: metaTabId,
      };
    }

    // Terminal tools: use 'terminal' as appId, terminalId as windowId
    const terminalId = (meta?.terminalId as string) ?? (meta?.terminal_id as string);

    if (terminalId || toolId === 'p1_terminal') {
      return {
        appId: 'terminal',
        windowId: this.normalizeStreamWindowId(terminalId ?? windowId, 'terminal'),
      };
    }

    // Desktop tools: use 'desktop' as appId, displayId as windowId
    const displayId = meta?.displayId as string | number | undefined;
    if (displayId !== undefined) {
      return {
        appId: 'desktop',
        windowId: this.normalizeDesktopWindowId(displayId),
      };
    }

    return null;
  }

  /**
   * Ensure streaming is started for the given target.
   */
  private async ensureStreamingStarted(
    target: StreamingTarget,
    context: ToolExecutionContext
  ): Promise<void> {
    const { sessionId, agentId } = context;
    if (!sessionId || !agentId) {
      return;
    }

    const streamKey = target.streamId ?? target.windowId;
    if (!streamKey) {
      return;
    }

    // Start streaming based on appId type
    const normalizedAppId = target.appId.toLowerCase();

    if (normalizedAppId === 'terminal') {
      // Terminal streams are managed by the terminal automation service
      // No action needed here - they're already streaming
      this.activeStreamKeys.add(streamKey);
    } else if (this.isBrowserAutomationTarget(target)) {
      // Browser streams are screenshot-driven via BrowserAutomationService
      // and should never flow through desktop app window capture.
      this.activeStreamKeys.add(streamKey);
    } else if (normalizedAppId === 'browser') {
      this.activeStreamKeys.add(streamKey);
    } else if (normalizedAppId === 'desktop') {
      const candidateDisplay = this.extractDesktopDisplayId(target.windowId ?? target.streamId);
      let streamId: string | undefined;
      const hasExistingStream = (candidateStreamId: string): boolean => {
        if (this.activeStreamKeys.has(candidateStreamId)) {
          return true;
        }
        const streamState = this.liveStreamController.getStreamState(agentId, sessionId);
        return Boolean(streamState?.[candidateStreamId]);
      };

      const startInteractiveDesktop = async (resolvedDisplayId: string) => {
        const normalizedDisplayId = resolvedDisplayId.trim();
        streamId = `display-${normalizedDisplayId}`;
        if (hasExistingStream(streamId)) {
          return;
        }
        await this.desktopService.startInteractiveCapture({
          agentId,
          sessionId,
          streamId,
          streamType: 'desktop',
          captureTarget: { type: 'display', displayId: normalizedDisplayId },
          label: `Desktop (${normalizedDisplayId})`,
          streamTransport: target.userInitiated ? 'webrtc' : 'frames',
          intervalMs: target.userInitiated ? 66 : undefined,
        });
      };

      if (candidateDisplay) {
        if (target.userInitiated) {
          await startInteractiveDesktop(candidateDisplay);
        } else {
          const normalizedDisplayId = candidateDisplay.trim();
          streamId = `display-${normalizedDisplayId}`;
          if (!hasExistingStream(streamId)) {
            await this.desktopService.ensureDesktopStreamStarted({
              agentId,
              sessionId,
              streamId,
              label: `Desktop (${normalizedDisplayId})`,
              streamType: 'desktop',
              captureTarget: { type: 'display', displayId: normalizedDisplayId },
            });
          }
        }
      } else if (target.userInitiated) {
        const displays = await this.desktopService.getDisplays();
        const primaryDisplay = displays.find(display => display.primary) ?? displays[0];
        if (primaryDisplay) {
          await startInteractiveDesktop(primaryDisplay.id);
        }
      } else {
        const streamState = this.liveStreamController.getStreamState(agentId, sessionId);
        const existingDesktopStreamId = Object.keys(streamState ?? {}).find(key =>
          key.startsWith('display-')
        );
        if (existingDesktopStreamId) {
          streamId = existingDesktopStreamId;
        } else {
          streamId = await this.desktopService.ensureDefaultDesktopStream(agentId, sessionId);
        }
      }

      if (streamId) {
        target.streamId = streamId;
        target.windowId = streamId;
        this.activeStreamKeys.add(streamId);
      }
    } else {
      // Native app (including browsers) - start app streaming
      // This returns the actual streamKey used (after resolving window info)
      const actualStreamKey = await this.startAppStreaming(target, sessionId, agentId);
      if (actualStreamKey) {
        this.activeStreamKeys.add(actualStreamKey);
      }
    }
  }

  private extractDesktopDisplayId(value: unknown): string | undefined {
    if (value === null || value === undefined) {
      return undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value > 0 ? String(Math.trunc(value)) : undefined;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return undefined;
      }
      if (/^display-?(\d+)$/i.test(trimmed)) {
        return trimmed.replace(/^display-?/i, '');
      }
      const windowMatch = trimmed.match(/^window:?(\d+)/i);
      if (windowMatch?.[1]) {
        return windowMatch[1];
      }
      const match = trimmed.match(/(\d+)/);
      if (match?.[1]) {
        return match[1];
      }
    }
    return undefined;
  }

  private async captureImmediateFrame(
    target: StreamingTarget,
    context: ToolExecutionContext
  ): Promise<void> {
    const { sessionId, agentId } = context;
    if (!sessionId || !agentId) {
      return;
    }

    const streamKey = target.streamId ?? target.windowId;
    if (!streamKey) {
      return;
    }

    // Skip terminal streams; they already emit text frames continuously
    if (target.appId && target.appId.toLowerCase() === 'terminal') {
      return;
    }

    // Dedup: skip if we captured this stream very recently
    const lastCapture = this.lastCaptureTime.get(streamKey);
    const now = Date.now();
    if (
      !target.userInitiated &&
      lastCapture &&
      now - lastCapture < ToolExecutionStreamingInterceptor.CAPTURE_DEDUP_MS
    ) {
      return;
    }

    if (!target.userInitiated) {
      this.lastCaptureTime.set(streamKey, now);
    }

    if (this.isBrowserAutomationTarget(target)) {
      if (
        typeof (this.browserService as { captureBrowserLiveFrameNow?: unknown })
          .captureBrowserLiveFrameNow === 'function'
      ) {
        await this.browserService.captureBrowserLiveFrameNow(
          sessionId,
          agentId,
          target.windowId,
          'ToolExecutionStreamingInterceptor',
          target.tabId
        );
      } else {
        await this.browserService.captureExtensionLiveFrameNow(
          sessionId,
          agentId,
          target.windowId,
          'ToolExecutionStreamingInterceptor',
          target.tabId
        );
      }
      return;
    }

    const captureTarget = this.desktopService.getCaptureTarget(agentId, sessionId, streamKey);
    if (!captureTarget) {
      return;
    }

    try {
      if (captureTarget.type === 'app') {
        await this.desktopService.captureAppFrame({
          agentId,
          sessionId,
          streamId: streamKey,
          appId: captureTarget.appId,
          windowId:
            typeof captureTarget.windowId === 'number'
              ? captureTarget.windowId
              : captureTarget.windowId,
          appName: captureTarget.appName,
          windowName: captureTarget.windowName,
          metadata: target.userInitiated ? { source: 'user' } : undefined,
        });
      } else if (captureTarget.type === 'display') {
        await this.desktopService.captureDesktopFrame({
          agentId,
          sessionId,
          streamId: streamKey,
          displayId: String(captureTarget.displayId),
          metadata: target.userInitiated ? { source: 'user' } : undefined,
        });
      }
    } catch (error) {
      console.warn('[ToolExecutionStreamingInterceptor] Failed to capture immediate frame:', error);
    }
  }

  /**
   * Start streaming for a native app window.
   * Uses unified appId/windowId model - handles all native apps including browsers.
   * Returns the stream ID used (for tracking active streams).
   */
  private async startAppStreaming(
    target: StreamingTarget,
    sessionId: string,
    agentId: string
  ): Promise<string | null> {
    if (!target.appId) {
      return null;
    }

    // Try to resolve window info for proper CGWindowNumber
    const windowInfo = await this.resolveWindowInfo(target);

    // Use resolved info or fall back to target values
    const appId = windowInfo?.appId ?? target.appId;
    const windowId = windowInfo?.windowId ?? target.windowId;

    if (!windowId) {
      console.log(
        `[ToolExecutionStreamingInterceptor] No windowId for app ${target.appId}, skipping stream`
      );
      return null;
    }

    const streamId = String(windowId);
    const captureTarget = {
      type: 'app' as const,
      appId,
      windowId,
      appName: windowInfo?.appName,
      windowName: windowInfo?.windowName,
    };

    if (target.userInitiated) {
      const interactiveResult = await this.desktopService.startInteractiveCapture({
        agentId,
        sessionId,
        streamId,
        streamType: 'app',
        captureTarget,
        streamTransport: 'webrtc',
        label: windowInfo?.appName ?? target.appId,
        intervalMs: 66,
      });

      if (!interactiveResult.success) {
        console.warn(
          `[ToolExecutionStreamingInterceptor] Failed to start interactive app stream for ${streamId}: ${interactiveResult.message}`
        );
      } else {
        console.log(
          `[ToolExecutionStreamingInterceptor] Started interactive app stream: ${streamId}`
        );
        return streamId;
      }
    }

    // Fallback to frame-based capture for non-user-initiated actions or on interactive failure.
    await this.desktopService.ensureDesktopStreamStarted({
      agentId,
      sessionId,
      streamId,
      streamType: 'app',
      label: windowInfo?.appName ?? target.appId,
      captureTarget,
    });

    console.log(`[ToolExecutionStreamingInterceptor] Started app streaming: ${streamId}`);
    return streamId;
  }

  /**
   * Try to resolve window info for streaming.
   * Uses strict mode to prevent capturing the wrong window when the exact window ID isn't found.
   * Retries up to 3 times with delays to wait for window info (appName, windowName) to be available.
   */
  private async resolveWindowInfo(target: StreamingTarget): Promise<{
    appId: string;
    windowId: string | number;
    appName?: string;
    windowName?: string;
  } | null> {
    if (!target.appId) {
      return null;
    }

    const maxRetries = 3;
    const retryDelayMs = 150;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        // Use strict mode for streaming - never fall back to frontmost/any window
        // This prevents capturing the wrong window (e.g., wrong Chrome window)
        const window = await this.windowManager.resolveWindow(target.windowId, target.appId, {
          strict: true,
        });

        if (window) {
          // Check if we have meaningful appName and title (window name)
          const hasAppName = window.appName && window.appName.trim().length > 0;
          const hasWindowTitle = window.title && window.title.trim().length > 0;

          if (hasAppName && hasWindowTitle) {
            // Got complete window info
            return {
              appId: window.appId,
              windowId: window.id,
              appName: window.appName,
              windowName: window.title,
            };
          }

          // If we have the window but missing names, wait and retry
          if (attempt < maxRetries - 1) {
            console.log(
              `[ToolExecutionStreamingInterceptor] Window found but missing names (appName=${hasAppName}, title=${hasWindowTitle}), retrying in ${retryDelayMs}ms (attempt ${attempt + 1}/${maxRetries})`
            );
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            continue;
          }

          // Last attempt - return what we have
          return {
            appId: window.appId,
            windowId: window.id,
            appName: window.appName,
            windowName: window.title,
          };
        }

        // Window not found, wait and retry
        if (attempt < maxRetries - 1) {
          console.log(
            `[ToolExecutionStreamingInterceptor] Window not found for appId=${target.appId}, retrying in ${retryDelayMs}ms (attempt ${attempt + 1}/${maxRetries})`
          );
          await new Promise(resolve => setTimeout(resolve, retryDelayMs));
        }
      } catch (error) {
        console.warn('[ToolExecutionStreamingInterceptor] Failed to resolve window:', error);
        if (attempt < maxRetries - 1) {
          await new Promise(resolve => setTimeout(resolve, retryDelayMs));
        }
      }
    }

    console.warn(
      `[ToolExecutionStreamingInterceptor] Could not resolve window for appId=${target.appId}, windowId=${target.windowId} after ${maxRetries} attempts`
    );
    return null;
  }

  /**
   * Stop streaming for a session (called when session ends).
   */
  async stopStreamingForSession(sessionId: string): Promise<void> {
    const keysToRemove: string[] = [];
    for (const key of this.activeStreamKeys) {
      if (key.startsWith(sessionId + ':')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      this.activeStreamKeys.delete(key);
    }
  }
}
