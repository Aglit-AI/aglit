import { CallToolResult, EntityMemory } from '@aglit-ai/types';
import * as fs from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';
import { AppScriptingInfo, getFullAppScriptingInfo } from '../../../../core/app-scripting-registry';
import { DesktopService } from '../../../../core/desktop-automation-service';
import { getAppIconBase64 } from '../../../../core/window';
import { LiveStreamControllerService } from '../../../../live-stream/live-stream-controller-service';
import * as appMemoryService from '../../../../memory/app-memory-service';
import { StreamStateRepository } from '../../../../live-stream/stream-state-repository';
import { deriveDesktopStreamId } from '../../../../provider/support/tool-event-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { perfLog } from '../../../../../utils/perf-log';
import {
  ensureDetachedSessionDirectories,
  SessionDirectoryInfo,
} from '../../../utils/session-desktop-artifacts';
import {
  BaseDesktopTool,
  extractReasonFromArgs,
  formatAppStreamLabel,
} from '../../desktop/base-desktop-tool';
import { DESKTOP_CATEGORIES, DEFAULT_PATHS, ERROR_MESSAGES } from '../../desktop/constants';
import type { DisplayInfo, SemanticDesktopTarget } from '../../desktop/types';
import { extractVisibleDesktopTargets } from '../utils/semantic-desktop-targets';
type WindowScreenshotCapture = Awaited<ReturnType<BaseDesktopTool['captureWindowScreenshot']>>;
type StreamTransportMode = 'frames' | 'webrtc';

const normalizeStreamTransport = (value: unknown): StreamTransportMode => {
  if (typeof value !== 'string') {
    return 'frames';
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'webrtc' ? 'webrtc' : 'frames';
};

/** Structured result returned by p1_desktop_view */
interface AppViewResult {
  appName: string;
  appId: string;
  timestamp: string;
  windows: AppViewWindow[];
  /** All available windows for this app (use windowId to target specific windows) */
  availableWindows: Array<{
    id: string;
    title: string;
    bounds?: { x: number; y: number; width: number; height: number };
    pixelArea: number;
    sizeClass: WindowSizeClass;
    captureViable: boolean;
  }>;
  failedWindows: { windowId: number; title: string; reason: string }[];
  // Note: accessibility tree moved to p1_desktop action=accessibility (slow: 3-10s)
  /** Scripting capabilities and automation hints */
  scriptingInfo?: AppScriptingInfo;
  /** App-specific memories (universal - available to all agents) */
  memories?: EntityMemory[];
}

interface AppViewWindow {
  windowId: string;
  title: string;
  isFrontmost: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  screenshotPath: string;
  screenshotUri: string;
  /** Compact, visible accessibility controls with deterministic click/type centers. */
  visibleTargets?: SemanticDesktopTarget[];
}

type WindowSizeClass = 'tiny' | 'small' | 'normal';

const MIN_CAPTURE_WIDTH = 200;
const MIN_CAPTURE_HEIGHT = 120;
const TINY_WINDOW_MAX_WIDTH = 80;
const TINY_WINDOW_MAX_HEIGHT = 60;

const getWindowDimensions = (
  bounds?: { width?: number; height?: number } | null
): { width: number; height: number } => {
  const width = Math.max(0, Math.floor(bounds?.width ?? 0));
  const height = Math.max(0, Math.floor(bounds?.height ?? 0));
  return { width, height };
};

const getWindowPixelArea = (bounds?: { width?: number; height?: number } | null): number => {
  const { width, height } = getWindowDimensions(bounds);
  return width * height;
};

const classifyWindowSize = (
  bounds?: { width?: number; height?: number } | null
): WindowSizeClass => {
  const { width, height } = getWindowDimensions(bounds);
  if (width <= TINY_WINDOW_MAX_WIDTH || height <= TINY_WINDOW_MAX_HEIGHT) {
    return 'tiny';
  }
  if (width < MIN_CAPTURE_WIDTH || height < MIN_CAPTURE_HEIGHT) {
    return 'small';
  }
  return 'normal';
};

const isCaptureViableWindow = (bounds?: { width?: number; height?: number } | null): boolean => {
  const { width, height } = getWindowDimensions(bounds);
  return width >= MIN_CAPTURE_WIDTH && height >= MIN_CAPTURE_HEIGHT;
};

export class DesktopViewTool extends BaseDesktopTool {
  get id(): string {
    return 'p1_desktop_view';
  }

  get name(): string {
    return 'p1_desktop_view';
  }

  get displayName(): string {
    return 'View Application';
  }

  get description(): string {
    return "Capture app window screenshots and scripting info. Returns screenshot paths for later OCR or analysis. Use appId='desktop' for full screen capture. Use p1_desktop action=accessibility for accessibility trees.";
  }

  get shortDescription(): string {
    return 'App screenshots and scripting info';
  }

  get categories(): string[] {
    return [...DESKTOP_CATEGORIES, 'View'];
  }

  get providerId(): string {
    return 'desktop';
  }

  validateArgs(args: any): void {
    if (
      args.allowFocus !== undefined ||
      args.focus !== undefined ||
      args.skipFocus !== undefined
    ) {
      throw new Error(
        'Desktop view cannot request or configure focus; use the explicit desktop focus action first only when the user requested activation'
      );
    }
    // appId is now optional - if omitted, we auto-detect the frontmost non-Aglit app
    if (args.appId !== undefined && typeof args.appId !== 'string') {
      throw new Error('appId must be a string');
    }
    // Coerce number windowId to string
    if (args.windowId !== undefined && typeof args.windowId === 'number') {
      args.windowId = String(args.windowId);
    }
    if (args.windowId !== undefined && typeof args.windowId !== 'string') {
      throw new Error('windowId must be a string or number');
    }
    if (args.format && !['webp', 'png', 'jpg'].includes(args.format)) {
      throw new Error('format must be one of: webp, png, jpg');
    }
    if (args.visionMode && !['sync', 'defer', 'skip'].includes(args.visionMode)) {
      throw new Error('visionMode must be one of: sync, defer, skip');
    }
    if (
      args.downscaleWidth !== undefined &&
      args.downscaleWidth !== null &&
      typeof args.downscaleWidth !== 'number'
    ) {
      throw new Error('downscaleWidth must be a number or null');
    }
    if (args.fast !== undefined && typeof args.fast !== 'boolean') {
      throw new Error('fast must be a boolean');
    }
    if (args.includeScriptingInfo !== undefined && typeof args.includeScriptingInfo !== 'boolean') {
      throw new Error('includeScriptingInfo must be a boolean');
    }
    if (args.includeMemories !== undefined && typeof args.includeMemories !== 'boolean') {
      throw new Error('includeMemories must be a boolean');
    }
    if (args.includeAppIcon !== undefined && typeof args.includeAppIcon !== 'boolean') {
      throw new Error('includeAppIcon must be a boolean');
    }
    if (
      args.includeVisibleTargets !== undefined &&
      typeof args.includeVisibleTargets !== 'boolean'
    ) {
      throw new Error('includeVisibleTargets must be a boolean');
    }
    if (
      args.streamTransport !== undefined &&
      !['frames', 'webrtc'].includes(String(args.streamTransport).toLowerCase())
    ) {
      throw new Error('streamTransport must be one of: frames, webrtc');
    }
  }

  /**
   * Resolve the frontmost non-Aglit app when appId is not provided.
   * Filters out Aglit windows (prod: ai.aglit.desktop, dev: com.github.electron).
   */
  private async resolveFrontmostApp(): Promise<{ appId: string; windowId?: number } | null> {
    const AGLIT_APP_ID = 'ai.aglit.desktop';
    const DEV_APP_ID = (process.env.AGLIT_DEV_BUNDLE_ID || '').toLowerCase();
    const ELECTRON_DEV_APP_ID = 'com.github.electron';
    const selfPid = process.pid;
    const isAglitWindow = (win: {
      appId?: string;
      ownerName?: string;
      ownerProcessId?: number;
      title?: string;
    }): boolean => {
      const appIdLower = win.appId?.toLowerCase() ?? '';
      const ownerLower = win.ownerName?.toLowerCase() ?? '';
      const titleLower = win.title?.toLowerCase() ?? '';
      const normalizedAppId = appIdLower.replace(/\//g, '\\');

      // Strong signal on Windows: Aglit overlay windows belong to our own process.
      if (typeof win.ownerProcessId === 'number' && win.ownerProcessId === selfPid) {
        return true;
      }
      if (appIdLower === AGLIT_APP_ID) return true;
      if (DEV_APP_ID && appIdLower === DEV_APP_ID) return true;
      if (appIdLower === ELECTRON_DEV_APP_ID) return true;
      if (ownerLower === 'electron') return true;
      if (process.platform === 'win32') {
        if (normalizedAppId.includes('\\aglit ai.exe')) return true;
        if (ownerLower === 'aglit ai' || ownerLower === 'aglit') return true;
        if (titleLower.includes('aglit session')) return true;
      }
      return false;
    };

    try {
      const windows = await this.desktopService.getWindows();
      if (!windows || windows.length === 0) {
        return null;
      }

      const nonAglitWindows = windows
        .filter(win => (win.appId || win.ownerName) && !isAglitWindow(win))
        .sort((a, b) => (a.zOrderIndex ?? 999) - (b.zOrderIndex ?? 999));

      // Find the frontmost non-Aglit window by z-order
      const frontmost = nonAglitWindows[0] ?? null;

      const appIdentifier = frontmost?.appId || frontmost?.ownerName;
      if (!appIdentifier) {
        return null;
      }

      const windowId =
        typeof frontmost.id === 'number'
          ? frontmost.id
          : typeof frontmost.numericId === 'number'
            ? frontmost.numericId
            : undefined;

      return { appId: appIdentifier, windowId };
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to resolve frontmost app:', error);
      return null;
    }
  }

  async execute(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const totalStart = performance.now();
    this.desktopService.checkPlatformSupported();
    this.validateArgs(args);
    // Viewing is read-only and must never activate the target application.

    // Auto-generate session context if not provided
    const normalizedContext = this.normalizeContext(context);

    // Auto-detect frontmost app if appId not provided
    let appId: string = args.display !== undefined ? 'desktop' : args.appId;
    let autoDetectedWindowId: number | undefined;

    if (!appId) {
      const frontmost = await this.resolveFrontmostApp();
      if (!frontmost) {
        return this.formatErrorResult(
          'No frontmost app detected. Ensure a non-Aglit application window is visible.',
          {}
        );
      }
      appId = frontmost.appId;
      autoDetectedWindowId = frontmost.windowId;
      console.log(
        `[DesktopView] Auto-detected frontmost app: ${appId} (windowId: ${autoDetectedWindowId})`
      );
    }

    const normalizedBundleId = appId.trim().toLowerCase();
    if (normalizedBundleId === 'desktop') {
      return this.executeDesktopView(args, normalizedContext);
    }

    let appName: string | null = null;
    let streamErrorMarked = false;

    try {
      appName = await this.getAppNameFromBundleId(appId);
      const format: 'webp' | 'png' | 'jpg' = args.format || 'webp';
      const streamTransport = normalizeStreamTransport(args.streamTransport);
      const preferLowLatencyStream =
        streamTransport === 'webrtc' && args?.visionMode === 'skip' && args?.fast === true;
      const includeScriptingInfo =
        process.platform === 'darwin'
          ? this.resolveIncludeFlag(args.includeScriptingInfo, args.fast)
          : false;
      const includeMemories = this.resolveIncludeFlag(args.includeMemories, args.fast);
      const includeAppIcon = this.resolveIncludeFlag(args.includeAppIcon, args.fast);
      const targetWindowIdStr: string | undefined = args.windowId;
      const targetWindowId: number | undefined = targetWindowIdStr
        ? parseInt(targetWindowIdStr, 10)
        : autoDetectedWindowId; // Use auto-detected windowId if no explicit one provided
      const windows = await this.desktopService.getWindows(appId);

      if (windows.length === 0) {
        return this.formatErrorResult(
          `No visible windows found for ${appName} (${appId}). Launch the app or open a window before retrying.`,
          { appId, appName }
        );
      }

      // Collect all available window IDs for the response (include bounds so LLM can see window sizes)
      const allWindowIds = windows.map(w => ({
        id: String(w.id),
        title: w.title,
        bounds: w.bounds,
        pixelArea: getWindowPixelArea(w.bounds),
        sizeClass: classifyWindowSize(w.bounds),
        captureViable: isCaptureViableWindow(w.bounds),
      }));

      // If a specific windowId is requested, filter to just that window
      let prioritizedWindows: Array<{
        id: number;
        title: string;
        isFrontmost: boolean;
        bounds: any;
        ownerName?: string;
      }>;
      if (targetWindowId !== undefined && !isNaN(targetWindowId)) {
        const targetWindow = windows.find(w => w.id === targetWindowId);
        if (!targetWindow) {
          return this.formatErrorResult(
            `Window ${targetWindowId} not found for ${appName} (${appId}). Available windows: ${allWindowIds
              .map(
                w =>
                  `${w.id} (${w.title || 'untitled'}, ${w.bounds?.width ?? 0}x${w.bounds?.height ?? 0})`
              )
              .join(', ')}`,
            { appId, appName, requestedWindowId: targetWindowIdStr, availableWindows: allWindowIds }
          );
        }
        prioritizedWindows = [targetWindow];
      } else {
        prioritizedWindows = this.prioritizeWindows(windows);
      }

      if (preferLowLatencyStream && normalizedContext.agentId && normalizedContext.sessionId) {
        const targetWindow = prioritizedWindows[0];
        if (!targetWindow) {
          return this.formatErrorResult(
            `No target window found for ${appName} (${appId}) to start low-latency stream.`
          );
        }

        const streamId = deriveDesktopStreamId(normalizedContext.sessionId, {
          appId,
          windowId: targetWindow.id,
        });
        const streamLabel = formatAppStreamLabel(appName, targetWindow.title, appId);
        const desktopService = container.resolve<DesktopService>(DesktopService);
        await desktopService.ensureDesktopStreamStarted({
          agentId: normalizedContext.agentId,
          sessionId: normalizedContext.sessionId,
          streamId,
          label: streamLabel,
          streamType: 'app',
          captureTarget: {
            type: 'app',
            appId,
            windowId: targetWindow.id,
            appName: appName || appId,
            windowName: targetWindow.title,
          },
        });

        const intervalMs = 66;
        const interactiveResult = await desktopService.startInteractiveCapture({
          agentId: normalizedContext.agentId,
          sessionId: normalizedContext.sessionId,
          streamId,
          streamType: 'app',
          captureTarget: {
            type: 'app',
            appId,
            windowId: targetWindow.id,
            appName: appName || appId,
            windowName: targetWindow.title,
          },
          streamTransport,
          label: streamLabel,
          intervalMs,
        });

        let seededFirstFrame = false;
        let seededFirstFrameError: string | undefined;
        try {
          await this.captureAppFrameAfterAction(normalizedContext, {
            appId,
            windowId: targetWindow.id,
            appName: appName || appId || 'App',
            windowName: targetWindow.title,
            label: streamLabel,
          });
          seededFirstFrame = true;
        } catch (error: any) {
          seededFirstFrameError = error?.message || String(error);
          console.warn(
            `⚠️ [DesktopView] Failed to seed first low-latency app frame (${appId}/${targetWindow.id}):`,
            seededFirstFrameError
          );
        }

        const result: AppViewResult = {
          appName: appName || appId,
          appId,
          timestamp: new Date().toISOString(),
          windows: [
            {
              windowId: String(targetWindow.id),
              title: targetWindow.title,
              isFrontmost: targetWindow.isFrontmost,
              bounds: targetWindow.bounds,
              screenshotPath: '',
              screenshotUri: '',
            },
          ],
          availableWindows: allWindowIds,
          failedWindows: [],
        };

        const toolReason = `View ${appName || appId}`;
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          isError: false,
          _meta: {
            ...result,
            action: 'view_app',
            visualTarget: 'app',
            toolReason,
            windowId: String(targetWindow.id),
            streamTransportRequested: streamTransport,
            streamTransportActive: interactiveResult.success ? 'low_latency' : 'frames',
            streamIntervalMs: interactiveResult.success ? intervalMs : undefined,
            streamStartMessage: interactiveResult.message,
            seededFirstFrame,
            seededFirstFrameError,
          },
        };
      }

      const sessionDirs =
        this.resolveSessionDirectories(context) ?? ensureDetachedSessionDirectories();

      const captures: Array<{
        windowId: number;
        title: string;
        isFrontmost: boolean;
        bounds: { x: number; y: number; width: number; height: number };
        screenshot: WindowScreenshotCapture;
      }> = [];
      const failures: Array<{ windowId: number; title: string; reason: string }> = [];
      const captureTargets = prioritizedWindows.slice(0, 1);

      // Capture only the top-priority window to keep latency low.
      // If that one fails, return the failure and let callers choose another
      // window explicitly from availableWindows instead of cascading through all
      // windows for the app.
      for (const [index, window] of captureTargets.entries()) {
        const windowStart = performance.now();
        try {
          let screenshot: WindowScreenshotCapture | null = null;

          const reuseStart = performance.now();
          const reusedCapture = await this.tryReuseLiveStreamWindowCapture({
            context,
            appId,
            appName,
            window,
            sessionDirs,
            recordLatest: index === 0,
          });
          perfLog(
            `[Perf] tryReuseLiveStreamWindowCapture took ${(performance.now() - reuseStart).toFixed(0)}ms (reused=${!!reusedCapture})`
          );

          if (reusedCapture) {
            screenshot = reusedCapture.capture;
          } else {
            // Augment the window object with appId for captureWindowScreenshot
            const windowWithBundleId = {
              ...window,
              appId,
              ownerName: window.ownerName ?? appName ?? appId,
            };
            const captureStart = performance.now();
            screenshot = await this.captureWindowScreenshot(windowWithBundleId, context, {
              appName,
              appId,
              format,
              recordLatest: index === 0,
              sessionDirs,
            });
            perfLog(
              `[Perf] captureWindowScreenshot took ${(performance.now() - captureStart).toFixed(0)}ms`
            );
          }

          if (!screenshot) {
            throw new Error('Failed to obtain screenshot for window.');
          }

          const normalizedWindowId =
            typeof screenshot.windowId === 'number' ? screenshot.windowId : window.id;

          captures.push({
            windowId: normalizedWindowId,
            title: screenshot.windowTitle,
            isFrontmost: screenshot.isFrontmost,
            bounds: screenshot.bounds,
            screenshot,
          });

          // Seed live stream frame - await to ensure stream exists before tool result
          if (screenshot.windowId) {
            const streamLabel = formatAppStreamLabel(appName, screenshot.windowTitle, appId);
            const frameStart = performance.now();
            await this.captureAppFrameAfterAction(context, {
              appId,
              windowId: screenshot.windowId,
              appName: appName || appId || 'App',
              windowName: screenshot.windowTitle,
              label: streamLabel,
            });
            perfLog(
              `[Perf] captureAppFrameAfterAction took ${(performance.now() - frameStart).toFixed(0)}ms`
            );
          }

          perfLog(
            `[Perf] Total window capture took ${(performance.now() - windowStart).toFixed(0)}ms`
          );

          break;
        } catch (error: any) {
          console.warn(
            `⚠️ [DesktopView] Failed to capture window ${window.id} for ${appName}:`,
            error?.message || error
          );
          failures.push({
            windowId: window.id,
            title: window.title,
            reason: error?.message || String(error),
          });
        }
      }

      if (captures.length === 0) {
        await this.markAppStreamError(
          context,
          appId,
          appName,
          prioritizedWindows,
          'Screenshot capture failed. Ensure the window is visible and retry.'
        );
        streamErrorMarked = true;
        return this.formatErrorResult(ERROR_MESSAGES.WINDOW_CAPTURE_FAILED, {
          appId,
          appName,
          failures,
        });
      }

      const includeVisibleTargets = args.includeVisibleTargets !== false && args.fast !== true;
      const visibleTargetsByWindowId = new Map<number, SemanticDesktopTarget[]>();
      const [scriptingInfo, appMemories] = await Promise.all([
        includeScriptingInfo
          ? getFullAppScriptingInfo(appId).catch(err => {
              console.warn(`⚠️ [DesktopView] Failed to get scripting info:`, err?.message || err);
              return null;
            })
          : Promise.resolve(null),
        includeMemories
          ? appMemoryService.getAppMemories(normalizedContext.agentId, appId).catch(err => {
              console.warn(`⚠️ [DesktopView] Failed to fetch app memories:`, err?.message || err);
              return [] as EntityMemory[];
            })
          : Promise.resolve([] as EntityMemory[]),
      ]);

      if (includeVisibleTargets) {
        await Promise.all(
          captures.map(async capture => {
            const treeResult = await this.withTimeout(
              () =>
                this.desktopService.getAccessibilityTree({
                  appId,
                  windowId: capture.windowId,
                  maxDepth: 4,
                  includeAttributes: true,
                }),
              4500,
              `getAccessibilityTree:${capture.windowId}`
            );
            if (treeResult?.success && treeResult.tree) {
              visibleTargetsByWindowId.set(
                capture.windowId,
                extractVisibleDesktopTargets(treeResult.tree, capture.bounds)
              );
            }
          })
        );
      }

      // Build structured result
      const result: AppViewResult = {
        appName: appName || appId,
        appId,
        timestamp: new Date().toISOString(),
        windows: captures.map(capture => ({
          windowId: String(capture.windowId),
          title: capture.title,
          isFrontmost: capture.isFrontmost,
          bounds: capture.bounds,
          screenshotPath: capture.screenshot.screenshotPath,
          screenshotUri:
            capture.screenshot.screenshotSessionAssetUri ??
            this.toSessionAssetUri(capture.screenshot.screenshotPath) ??
            capture.screenshot.screenshotPath,
          visibleTargets: visibleTargetsByWindowId.get(capture.windowId),
        })),
        // Include all available windows so agent knows what other windows exist
        availableWindows: allWindowIds,
        failedWindows: failures,
        scriptingInfo: scriptingInfo || undefined,
        memories: appMemories.length > 0 ? appMemories : undefined,
      };

      // Annotate live streams
      await this.annotateLiveStreams(
        normalizedContext,
        appId,
        captures,
        prioritizedWindows,
        result
      );

      const totalTime = performance.now() - totalStart;

      const toolReason = `View ${appName || appId}`;
      const appIcon = includeAppIcon ? await getAppIconBase64(appId).catch(() => null) : null;

      // Extract windowId from first captured window for stream matching (as string)
      const primaryWindowId = String(captures[0]?.windowId ?? prioritizedWindows[0]?.id ?? '');
      const primaryWindow = result.windows[0];
      const content: any[] = [{ type: 'text', text: JSON.stringify(result) }];
      if (primaryWindow?.screenshotUri) {
        content.push({
          type: 'resource_link',
          name: primaryWindow.title || appName || appId || 'Application screenshot',
          uri: primaryWindow.screenshotUri,
          description: primaryWindow.title || appName || appId || 'Application screenshot',
          _meta: {
            'x-type-subtype': 'image',
            sessionAssetUri: primaryWindow.screenshotUri,
            screenshotPath: primaryWindow.screenshotPath,
            appId,
            appName: appName || appId,
            windowId: primaryWindow.windowId,
          },
        });
      }

      return {
        // Use compact JSON to keep tool output structured and lightweight.
        content,
        isError: false,
        _meta: {
          ...result,
          action: 'view_app',
          visualTarget: 'app',
          toolReason,
          appIcon: appIcon ?? undefined,
          // Include windowId at top level for stream matching
          windowId: primaryWindowId || undefined,
        },
      };
    } catch (error: any) {
      console.error('❌ [DesktopView] Error:', error);
      const fallbackAppName = appName ?? appId ?? 'Application';
      if (!streamErrorMarked) {
        await this.markAppStreamError(
          context,
          appId,
          fallbackAppName,
          [],
          error?.message || ERROR_MESSAGES.SCREENSHOT_FAILED
        );
      }
      return this.formatErrorResult(error?.message || ERROR_MESSAGES.SCREENSHOT_FAILED, {
        appId,
      });
    }
  }

  private async getRequestedDisplays(requestedDisplay: unknown) {
    const displays = await this.desktopService.getDisplays();
    if (requestedDisplay === undefined) return displays;
    const selected = displays.filter(display => String(display.id) === String(requestedDisplay));
    if (!selected.length) {
      throw new Error(`Display ${String(requestedDisplay)} not found. Use get_displays to select a connected display.`);
    }
    return selected;
  }

  private async executeDesktopView(
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.agentId || !context?.sessionId) {
      return this.formatErrorResult('Session context is required to capture desktop screens.');
    }

    const reason: string = extractReasonFromArgs(args, '');
    const toolReason = reason || 'View desktop';
    const streamTransport = normalizeStreamTransport(args.streamTransport);
    const preferLowLatencyStream =
      streamTransport === 'webrtc' && args?.visionMode === 'skip' && args?.fast === true;

    if (preferLowLatencyStream) {
      const displays = await this.withTimeout(
        () => this.getRequestedDisplays(args.display),
        4000,
        'getDisplays'
      );

      if (!Array.isArray(displays) || displays.length === 0) {
        return this.formatErrorResult('No connected displays were detected.');
      }

      const desktopService = container.resolve<DesktopService>(DesktopService);
      const lowLatencyIntervalMs = 66;
      const startResults: Array<{
        displayId: string | number;
        success: boolean;
        message?: string;
      }> = [];
      const seedResults: Array<{
        displayId: string | number;
        success: boolean;
        message?: string;
      }> = [];

      for (const display of displays) {
        const streamId = `display-${display.id}`;
        await desktopService.ensureDesktopStreamStarted({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          label: `Desktop #${display.id}`,
          streamType: 'desktop',
          captureTarget: {
            type: 'display',
            displayId: display.id,
          },
        });

        const interactiveResult = await desktopService.startInteractiveCapture({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId,
          streamType: 'desktop',
          captureTarget: {
            type: 'display',
            displayId: display.id,
          },
          streamTransport,
          label: `Desktop #${display.id}`,
          intervalMs: lowLatencyIntervalMs,
        });

        startResults.push({
          displayId: display.id,
          success: interactiveResult.success,
          message: interactiveResult.message,
        });

        try {
          const seededCapture = await this.captureDisplayScreenshot(display, context, {
            format: 'webp',
            recordLatest: Boolean(display.primary),
          });
          await desktopService.publishDesktopFrame({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId,
            hostPath: seededCapture.screenshotPath,
            metadata: {
              displayId: display.id,
              displayBounds: { ...display.bounds },
              captureSource: 'webrtc_seed',
              source: 'user',
            },
            forceFrameBroadcast: true,
          });
          seedResults.push({ displayId: display.id, success: true });
        } catch (error: any) {
          seedResults.push({
            displayId: display.id,
            success: false,
            message: error?.message || String(error),
          });
          console.warn(
            `⚠️ [DesktopView] Failed to seed first low-latency desktop frame for display ${display.id}:`,
            error?.message || error
          );
        }
      }

      const displayIds = displays.map(display => display.id);
      const metadata = {
        displays: displays.map(display => ({
          displayId: display.id,
          primary: Boolean(display.primary),
          bounds: display.bounds,
        })),
        timestamp: new Date().toISOString(),
        visualTarget: 'desktop',
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        desktopStreamDisplayIds: displayIds,
        streamTransportRequested: streamTransport,
        streamTransportActive: startResults.every(result => result.success)
          ? 'low_latency'
          : 'frames',
        streamIntervalMs: lowLatencyIntervalMs,
        streamStartResults: startResults,
        streamSeedResults: seedResults,
        seededFirstFrame: seedResults.some(result => result.success),
      };

      const baseResult = this.formatSuccessResult(
        `Started low-latency desktop streaming for ${displayIds.length} display${displayIds.length === 1 ? '' : 's'}.`,
        metadata,
        {
          action: 'view_desktop',
          visualTarget: 'desktop',
          toolReason,
          source: args?.initiatedBy === 'user' ? 'user' : 'automation',
          streamKind: 'desktop',
          desktopStreamMode: 'desktop',
          desktopStreamDisplayIds: displayIds,
          desktopStreamLabel:
            displayIds.length === 1
              ? `Desktop #${displayIds[0]}`
              : `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`,
          appId: 'desktop',
          desktopAppleBundleId: 'desktop',
        }
      );

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        displayIds,
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        streamTransportRequested: streamTransport,
        streamTransportActive: startResults.every(result => result.success)
          ? 'low_latency'
          : 'frames',
        seededFirstFrame: seedResults.some(result => result.success),
      };
      if (displayIds.length > 0) {
        finalMeta.displayId = displayIds[0];
        finalMeta.display = displayIds[0];
        finalMeta.screenId = displayIds[0];
        finalMeta.windowId = `display-${displayIds[0]}`;
      }

      return {
        ...baseResult,
        _meta: finalMeta,
      };
    }

    const reuseStart = performance.now();
    const reusedFrames = args.fast === true
      ? (await this.collectLiveStreamFrames(context)).filter(frame =>
          args.display === undefined || String(frame.displayId) === String(args.display))
      : [];
    const reuseMs = performance.now() - reuseStart;
    if (reuseMs > 200) {
      perfLog(`[Perf] collectLiveStreamFrames took ${reuseMs.toFixed(0)}ms`);
    }

    // Avoid accessibility tree in desktop view; it can stall and is available via p1_desktop accessibility action.
    const accessibilityTree = null;
    if (reusedFrames.length > 0) {
      const lines: string[] = [];
      lines.push(
        `Reused ${reusedFrames.length} desktop stream frame${
          reusedFrames.length === 1 ? '' : 's'
        }:\n`
      );

      reusedFrames.forEach(frame => {
        const label = frame.label ?? `Display${frame.displayId ?? ''}`;
        lines.push(`**${label}**`);
        if (frame.bounds) {
          lines.push(
            `- Bounds: x:${frame.bounds.x}, y:${frame.bounds.y}, width:${frame.bounds.width}, height:${frame.bounds.height}`
          );
        }
        const screenshotRef =
          frame.sessionAssetUri ?? frame.screenshotPath ?? frame.localPath ?? 'Unavailable';
        lines.push(`- Screenshot: \`${screenshotRef}\``);
        lines.push('');
      });

      lines.push(
        'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
      );

      const captureTimestamp = new Date();
      const timestampIso = captureTimestamp.toISOString();
      const streamLabel = `Desktop ${timestampIso.substring(11, 19)}`;

      const metadata = {
        displays: reusedFrames.map(frame => ({
          displayId: frame.displayId,
          streamId: frame.streamId,
          bounds: frame.bounds,
          reusedFromLiveStream: true,
          screenshotPath: frame.screenshotPath ?? null,
        })),
        reusedFromLiveStream: true,
        timestamp: timestampIso,
        streamLabel,
        visualTarget: 'desktop',
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
      };

      const displayIds = reusedFrames
        .map(frame => frame.displayId)
        .filter((id): id is number => typeof id === 'number');

      const desktopLabel =
        displayIds.length === 1
          ? `Desktop #${displayIds[0]}`
          : displayIds.length > 1
            ? `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`
            : 'Desktop';

      const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        source: args?.initiatedBy === 'user' ? 'user' : 'automation',
        streamKind: 'desktop',
        desktopStreamMode: 'desktop',
        desktopStreamDisplayIds: displayIds.length > 0 ? displayIds : undefined,
        desktopStreamLabel: desktopLabel,
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
        reusedFromLiveStream: true,
      });

      const content: Array<Record<string, unknown>> = Array.isArray(baseResult.content)
        ? [...baseResult.content]
        : [];

      for (const frame of reusedFrames) {
        const screenshotPath = frame.screenshotPath ?? frame.localPath;
        const uri = frame.sessionAssetUri ?? (screenshotPath ? this.toSessionAssetUri(screenshotPath) : null);
        if (uri) {
          content.push(this.desktopScreenshotResource(uri, screenshotPath, frame.displayId ?? undefined, frame.bounds ?? undefined));
        }
      }

      const finalMeta: Record<string, unknown> = {
        ...(baseResult._meta ?? {}),
        action: 'view_desktop',
        visualTarget: 'desktop',
        toolReason,
        displayIds,
        displayId: displayIds[0],
        display: displayIds[0],
        appId: 'desktop',
        desktopAppleBundleId: 'desktop',
      };
      if (displayIds.length > 0) {
        finalMeta.windowId = `display-${displayIds[0]}`;
      }

      const finalResult = {
        ...baseResult,
        content,
        _meta: finalMeta,
      };

      if (context?.agentId && context?.sessionId && displayIds.length > 0) {
        try {
          const streamControllerService = container.resolve(LiveStreamControllerService);
          const desktopService = container.resolve<DesktopService>(DesktopService);

          for (const displayId of displayIds) {
            const streamId = `display-${displayId}`;
            desktopService.touchStreamActivity(context.agentId, context.sessionId, streamId);
            await streamControllerService.annotateStreamAction({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId,
              streamType: 'desktop',
              toolResult: finalResult,
            });
          }
        } catch (error: any) {
          console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
        }
      }

      return finalResult;
    }

    const format: 'webp' | 'png' | 'jpg' = args?.format || 'webp';
    const displaysStart = performance.now();
    const displays = await this.withTimeout(
      () => this.getRequestedDisplays(args.display),
      4000,
      'getDisplays'
    );
    const displaysMs = performance.now() - displaysStart;
    if (displaysMs > 200) {
      perfLog(`[Perf] getDisplays took ${displaysMs.toFixed(0)}ms`);
    }

    if (!Array.isArray(displays) || displays.length === 0) {
      return this.formatErrorResult('No connected displays were detected.');
    }

    const captures = [] as Array<{
      displayId: string;
      primary: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      screenshot: {
        filename: string;
        format: 'webp' | 'png' | 'jpg';
        screenshotPath: string;
        artifactPath?: string;
        screenshotSessionAssetUri?: string;
      };
    }>;

    for (const display of displays) {
      try {
        const captureStart = performance.now();
        const capture = await this.captureDisplayScreenshot(display, context, {
          format,
          recordLatest: Boolean(display.primary),
        });
        const captureMs = performance.now() - captureStart;
        if (captureMs > 500) {
          perfLog(`[Perf] captureDisplayScreenshot took ${captureMs.toFixed(0)}ms`);
        }
        if (context?.agentId && context?.sessionId) {
          try {
            const desktopService = container.resolve<DesktopService>(DesktopService);
            await desktopService.publishDesktopFrame({
              agentId: context.agentId,
              sessionId: context.sessionId,
              streamId: `display-${display.id}`,
              hostPath: capture.screenshotPath,
              metadata: {
                displayId: display.id,
                displayBounds: { ...display.bounds },
                captureSource: 'view_desktop',
              },
            });
          } catch (error: any) {
            console.warn(
              `⚠️ [DesktopView] Failed to publish display frame for ${display.id}:`,
              error?.message || error
            );
          }
        }
        captures.push({
          displayId: display.id,
          primary: Boolean(display.primary),
          bounds: { ...display.bounds },
          screenshot: {
            filename: capture.filename,
            format: capture.format,
            screenshotPath: capture.screenshotPath,
            artifactPath: capture.artifactPath,
            screenshotSessionAssetUri: capture.screenshotSessionAssetUri,
          },
        });
      } catch (error: any) {
        return this.formatErrorResult(
          `Failed to capture display ${display.id}: ${error?.message || error}`,
          {
            displayId: display.id,
            bounds: display.bounds,
            format,
          }
        );
      }
    }

    const lines: string[] = [];
    lines.push(`Captured ${captures.length} display${captures.length === 1 ? '' : 's'}:\n`);

    for (const capture of captures) {
      const bounds = capture.bounds;
      const screenshotRef = capture.screenshot.screenshotPath ?? 'Unavailable';
      const label = capture.primary ? ' (Primary)' : '';
      lines.push(`**Display ${capture.displayId}${label}**`);
      lines.push(
        `- Bounds: x:${bounds.x}, y:${bounds.y}, width:${bounds.width}, height:${bounds.height}`
      );
      if (screenshotRef) {
        lines.push(`- Screenshot: \`${screenshotRef}\``);
        lines.push('  ℹ️ Screenshot stored under session assets for manual review if needed.');
      }
      lines.push('');
    }

    lines.push(
      'Screenshots are resized/compressed for context (target ≤50KB). Use the session asset paths for full fidelity.'
    );

    const displayIds = captures.map(capture => capture.displayId);
    // Always set primaryDisplayId to the first display for stream matching
    // This ensures afterFrame can be added by the streaming interceptor
    const primaryDisplayId = displayIds.length > 0 ? displayIds[0] : undefined;
    const captureTimestamp = new Date();
    const timestampIso = captureTimestamp.toISOString();
    const streamLabel = `Desktop ${timestampIso.substring(11, 19)}`;

    const metadata = {
      displays: captures.map(capture => ({
        displayId: capture.displayId,
        primary: capture.primary,
        bounds: capture.bounds,
        screenshot: capture.screenshot,
      })),
      format,
      timestamp: timestampIso,
      streamLabel,
      visualTarget: 'desktop',
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
      ...(primaryDisplayId !== undefined
        ? { displayId: primaryDisplayId, screenId: primaryDisplayId }
        : {}),
    };

    const baseResult = this.formatSuccessResult(lines.join('\n'), metadata, {
      action: 'view_desktop',
      visualTarget: 'desktop',
      toolReason,
      source: args?.initiatedBy === 'user' ? 'user' : 'automation',
      streamKind: 'desktop',
      desktopStreamMode: 'desktop',
      desktopStreamDisplayIds: displayIds,
      desktopStreamLabel:
        displayIds.length === 1
          ? `Desktop #${displayIds[0]}`
          : `Desktop ${displayIds.map(id => `#${id}`).join(', ')}`,
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
    });

    const content: Array<Record<string, unknown>> = Array.isArray(baseResult.content)
      ? [...baseResult.content]
      : [];

    for (const capture of captures) {
      const screenshotPath = capture.screenshot.screenshotPath;
      const uri = capture.screenshot.screenshotSessionAssetUri ?? this.toSessionAssetUri(screenshotPath);
      if (uri) {
        content.push(this.desktopScreenshotResource(uri, screenshotPath, capture.displayId, capture.bounds));
      }
    }

    const finalMeta: Record<string, unknown> = {
      ...(baseResult._meta ?? {}),
      action: 'view_desktop',
      visualTarget: 'desktop',
      toolReason,
      displayIds,
      appId: 'desktop',
      desktopAppleBundleId: 'desktop',
    };
    if (primaryDisplayId !== undefined) {
      finalMeta.displayId = primaryDisplayId;
      finalMeta.screenId = primaryDisplayId;
      finalMeta.windowId = `display-${primaryDisplayId}`;
    }

    const finalResult = {
      ...baseResult,
      content,
      _meta: finalMeta,
    };

    if (context?.agentId && context?.sessionId && displayIds.length > 0) {
      try {
        const streamControllerService = container.resolve(LiveStreamControllerService);

        for (const displayId of displayIds) {
          const streamId = `display-${displayId}`;
          await streamControllerService.annotateStreamAction({
            agentId: context.agentId,
            sessionId: context.sessionId,
            streamId,
            streamType: 'desktop',
            toolResult: finalResult,
          });
        }
      } catch (error: any) {
        console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
      }
    }

    return finalResult;
  }

  private desktopScreenshotResource(
    uri: string,
    screenshotPath: string | undefined,
    displayId: string | number | undefined,
    bounds?: { x: number; y: number; width: number; height: number }
  ) {
    return {
      type: 'resource_link' as const,
      name: `Desktop display ${displayId ?? ''}`.trim(),
      uri,
      description: 'Whole-display screenshot, including native permission dialogs. Inspect before screen input and capture again to verify dismissal.',
      _meta: {
        'x-type-subtype': 'image',
        sessionAssetUri: uri,
        screenshotPath,
        appId: 'desktop',
        displayId,
        displayBounds: bounds,
      },
    };
  }

  private async tryReuseLiveStreamWindowCapture(params: {
    context?: ToolExecutionContext;
    appId: string;
    appName?: string | null;
    window: {
      id: number;
      title: string;
      isFrontmost: boolean;
      bounds: { x: number; y: number; width: number; height: number };
    };
    sessionDirs: SessionDirectoryInfo;
    recordLatest: boolean;
  }): Promise<{ capture: WindowScreenshotCapture; metadata: Record<string, unknown> } | null> {
    const { context, appId, appName, window, sessionDirs, recordLatest } = params;
    if (!context?.agentId || !context?.sessionId) {
      return null;
    }

    try {
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const derivedStreamId = deriveDesktopStreamId(context.sessionId, {
        appId,
        windowId: window.id,
      });
      const { frame, stream } = await streamControllerService.getLatestVisualFrameForIdentity({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId: derivedStreamId,
        appId,
        windowId: window.id,
        windowName: window.title,
        streamType: 'app',
      });

      if (!frame?.path) {
        return null;
      }

      const localPath = this.resolveLocalPathFromUri(frame.path);
      if (!localPath) {
        return null;
      }

      try {
        await fs.promises.access(localPath, fs.constants.R_OK);
      } catch {
        return null;
      }

      const extension = path.extname(localPath).replace('.', '').toLowerCase();
      const normalizedFormat: 'webp' | 'png' | 'jpg' =
        extension === 'png' ? 'png' : extension === 'jpg' || extension === 'jpeg' ? 'jpg' : 'webp';

      const bundleSegment = this.sanitizePathSegment(appId || 'app') || 'app';
      const windowSegment =
        this.sanitizePathSegment(`window-${window.id || 'unknown'}`) || 'window';
      const timestampSegment = this.generateTimestampedFolderName('capture');
      const assetSegments = ['apps', bundleSegment, windowSegment, timestampSegment];
      const filename = this.generateTimestampedFilename(
        DEFAULT_PATHS.SCREENSHOT_PREFIX,
        normalizedFormat
      );

      const persistedPath = await this.persistScreenshotAsset(
        localPath,
        filename,
        context,
        {
          appName: appName ?? stream?.appName ?? appId,
          appId,
          appBundleId: appId,
          windowTitle: window.title ?? stream?.windowName ?? appId,
        },
        sessionDirs,
        assetSegments
      );

      if (!persistedPath) {
        return null;
      }

      const timestamp = new Date().toISOString();
      if (recordLatest) {
        const dimensions = await this.getImageDimensions(persistedPath);
        await this.recordLatestScreenshotMetadata(context, {
          appName: appName ?? stream?.appName ?? appId,
          appId,
          appBundleId: appId,
          windowTitle: window.title ?? stream?.windowName ?? appId,
          windowId: window.id,
          screenshotPath: persistedPath,
          timestamp,
          imageWidth: dimensions?.width,
          imageHeight: dimensions?.height,
        });
      } else {
        await this.recordScreenshotIndexEntry(context, {
          appName: appName ?? stream?.appName ?? appId,
          appId,
          appBundleId: appId,
          windowTitle: window.title ?? stream?.windowName ?? appId,
          windowId: window.id,
          screenshotPath: persistedPath,
          timestamp,
        });
      }

      const normalizedBounds =
        window.bounds && typeof window.bounds === 'object'
          ? {
              x: typeof window.bounds.x === 'number' ? window.bounds.x : 0,
              y: typeof window.bounds.y === 'number' ? window.bounds.y : 0,
              width: typeof window.bounds.width === 'number' ? window.bounds.width : 0,
              height: typeof window.bounds.height === 'number' ? window.bounds.height : 0,
            }
          : { x: 0, y: 0, width: 0, height: 0 };
      const artifactPath = path.join(sessionDirs.sessionPath, ...assetSegments);
      const capture: WindowScreenshotCapture = {
        outputPath: persistedPath,
        filename,
        format: normalizedFormat,
        windowTitle: window.title ?? stream?.windowName ?? appId,
        appName: appName ?? stream?.appName ?? appId,
        appId,
        windowId: window.id,
        bounds: normalizedBounds,
        isFrontmost: Boolean(window.isFrontmost),
        screenshotPath: persistedPath,
        artifactPath,
        screenshotSessionAssetUri: this.toSessionAssetUri(persistedPath),
      };

      const metadata: Record<string, unknown> = {
        reusedFromLiveStream: true,
        sourceFrameUri: frame.path,
        sourceStreamId: stream?.streamId ?? derivedStreamId,
        sourceTimestamp: frame.timestamp ?? stream?.updatedAt ?? null,
      };

      console.log(
        `[DesktopView] Reused live stream screenshot for ${appId} window ${window.id} (${window.title || 'Untitled'})`
      );

      return { capture, metadata };
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to reuse live stream capture:', error);
      return null;
    }
  }

  private async collectLiveStreamFrames(context?: ToolExecutionContext): Promise<
    Array<{
      streamId: string;
      displayId: number | null;
      label: string | null;
      localPath?: string;
      sessionAssetUri?: string;
      screenshotPath?: string;
      bounds?: { x: number; y: number; width: number; height: number } | null;
      metadata?: Record<string, unknown> | null;
    }>
  > {
    if (!context?.agentId || !context?.sessionId) {
      return [];
    }

    const agentId = context.agentId;
    const sessionId = context.sessionId;

    try {
      const liveStreamStateService =
        container.resolve<StreamStateRepository>(StreamStateRepository);
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
      const entries = Object.entries(state ?? {});

      const normalizeDisplayId = (candidate: unknown, fallbackStreamId?: string): number | null => {
        if (typeof candidate === 'number' && Number.isFinite(candidate)) {
          return candidate;
        }
        if (typeof candidate === 'string') {
          const numeric = Number.parseInt(candidate.replace(/[^0-9]/g, ''), 10);
          if (Number.isFinite(numeric)) {
            return numeric;
          }
        }
        if (fallbackStreamId) {
          const match = fallbackStreamId.match(/display(\d+)/i);
          if (match) {
            const numeric = Number.parseInt(match[1], 10);
            if (Number.isFinite(numeric)) {
              return numeric;
            }
          }
        }
        return null;
      };

      const frames = await Promise.all(
        entries.map(async ([streamId, rawEntry]) => {
          const entry = rawEntry as Record<string, any>;
          if (!entry || (entry.appId !== 'desktop' && entry.streamType !== 'desktop')) {
            return null;
          }

          const {
            frame,
            stream,
            streamId: resolvedStreamId,
          } = await streamControllerService.getLatestVisualFrameForIdentity({
            agentId,
            sessionId,
            appId: typeof entry.appId === 'string' ? entry.appId : 'desktop',
            windowId: entry.windowId ?? undefined,
            windowName: entry.windowName ?? undefined,
            streamId,
            streamType: entry.streamType ?? 'desktop',
          });

          if (!frame?.path) {
            return null;
          }

          const localPath = this.resolveLocalPathFromUri(frame.path);
          if (!localPath) {
            return null;
          }

          const displayId = normalizeDisplayId(
            stream?.windowId ?? entry.windowId,
            resolvedStreamId ?? streamId
          );

          const resolvedLabel: string | null =
            typeof stream?.windowName === 'string'
              ? stream.windowName
              : typeof entry.windowName === 'string'
                ? entry.windowName
                : displayId !== null
                  ? `Display ${displayId}`
                  : null;

          const normalizedBounds =
            frame.displayBounds && typeof frame.displayBounds.width === 'number'
              ? {
                  x: typeof frame.displayBounds.x === 'number' ? frame.displayBounds.x : 0,
                  y: typeof frame.displayBounds.y === 'number' ? frame.displayBounds.y : 0,
                  width: frame.displayBounds.width,
                  height: frame.displayBounds.height,
                }
              : null;

          const metadataRecord: Record<string, unknown> | null =
            stream && typeof stream === 'object'
              ? (stream as unknown as Record<string, unknown>)
              : entry && typeof entry === 'object'
                ? (entry as Record<string, unknown>)
                : null;

          return {
            streamId: resolvedStreamId ?? streamId,
            displayId,
            label: resolvedLabel,
            localPath,
            sessionAssetUri: frame.path,
            screenshotPath: undefined,
            bounds: normalizedBounds,
            metadata: metadataRecord ?? undefined,
          };
        })
      );

      const filteredFrames = frames.filter(
        (frame): frame is NonNullable<typeof frame> => frame !== null
      );

      filteredFrames.sort((a, b) => {
        const aDisplay = typeof a.displayId === 'number' ? a.displayId : Number.MAX_SAFE_INTEGER;
        const bDisplay = typeof b.displayId === 'number' ? b.displayId : Number.MAX_SAFE_INTEGER;
        if (aDisplay !== bDisplay) {
          return aDisplay - bDisplay;
        }
        return a.streamId.localeCompare(b.streamId);
      });

      return filteredFrames;
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to reuse live stream frames:', error);
      return [];
    }
  }

  private async fetchFrontmostAccessibilityTree(
    timeoutMs = 4000
  ): Promise<Record<string, unknown> | null> {
    try {
      const windows = await this.withTimeout(
        () => this.desktopService.getWindows(),
        timeoutMs,
        'getWindows'
      );
      if (!Array.isArray(windows) || windows.length === 0) {
        return null;
      }
      const frontmost = windows.find(win => win.isFrontmost) ?? windows[0];
      if (!frontmost?.appId || !frontmost?.id) {
        return null;
      }
      const windowId =
        typeof frontmost.id === 'number'
          ? frontmost.id
          : typeof frontmost.numericId === 'number'
            ? frontmost.numericId
            : null;
      if (windowId === null) {
        return null;
      }
      const treeResult = await this.withTimeout(
        () =>
          this.desktopService.getAccessibilityTree({
            appId: frontmost.appId,
            windowId,
            maxDepth: 3,
            includeAttributes: true,
          }),
        timeoutMs,
        'getAccessibilityTree'
      );
      if (treeResult?.success) {
        return treeResult.tree
          ? (JSON.parse(JSON.stringify(treeResult.tree)) as Record<string, unknown>)
          : null;
      }
      return null;
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to fetch accessibility tree:', error);
      return null;
    }
  }

  private prioritizeWindows(
    windows: Array<{
      id: number;
      title: string;
      isFrontmost: boolean;
      bounds: any;
      ownerName?: string;
    }>
  ) {
    const uniquenessMap = new Map<number, (typeof windows)[0]>();
    const normalized: typeof windows = [];

    for (const window of windows) {
      const key = Number.isFinite(window.id) ? window.id : normalized.length;
      if (!uniquenessMap.has(key)) {
        uniquenessMap.set(key, window);
        normalized.push(window);
      }
    }

    normalized.sort((a, b) => {
      if (a.isFrontmost && !b.isFrontmost) return -1;
      if (!a.isFrontmost && b.isFrontmost) return 1;
      const areaA = (a.bounds?.width ?? 0) * (a.bounds?.height ?? 0);
      const areaB = (b.bounds?.width ?? 0) * (b.bounds?.height ?? 0);
      if (areaA !== areaB) return areaB - areaA;
      return (a.title ?? '').localeCompare(b.title ?? '');
    });

    return normalized;
  }

  private async withTimeout<T>(
    action: () => Promise<T>,
    timeoutMs: number,
    label: string
  ): Promise<T | null> {
    let timeoutHandle: NodeJS.Timeout | null = null;
    try {
      const timeoutPromise = new Promise<null>(resolve => {
        timeoutHandle = setTimeout(() => resolve(null), timeoutMs);
        timeoutHandle.unref?.();
      });
      const result = await Promise.race([action(), timeoutPromise]);
      if (result === null) {
        console.warn(`⚠️ [DesktopView] ${label} timed out after ${timeoutMs}ms`);
      }
      return result as T | null;
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private async annotateLiveStreams(
    context: ToolExecutionContext,
    appId: string,
    captures: Array<{ windowId: number; title: string; screenshot: WindowScreenshotCapture }>,
    prioritizedWindows: Array<{ id: number; title: string }>,
    result: AppViewResult
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) return;

    try {
      const { LiveStreamControllerService } =
        await import('../../../../live-stream/live-stream-controller-service');
      const streamControllerService = container.resolve(LiveStreamControllerService);
      const windowsToAnnotate = captures.length > 0 ? captures : prioritizedWindows;

      for (const window of windowsToAnnotate) {
        const windowId = 'windowId' in window ? window.windowId : window.id;
        if (!windowId) continue;

        const appStreamId = deriveDesktopStreamId(context.sessionId, {
          appId,
          windowId,
        });

        await streamControllerService.annotateStreamAction({
          agentId: context.agentId,
          sessionId: context.sessionId,
          streamId: appStreamId,
          streamType: 'app',
          toolResult: {
            _meta: { ...result, windowTitle: window.title },
          },
        });
      }
    } catch (error: any) {
      console.warn(`⚠️ [DesktopView] Failed to annotate live stream:`, error?.message || error);
    }
  }

  private async markAppStreamError(
    context: ToolExecutionContext | undefined,
    appId: string,
    appName: string,
    windows: Array<{ id: string | number; title?: string }>,
    message: string
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) return;

    try {
      const liveStreamStateService =
        container.resolve<StreamStateRepository>(StreamStateRepository);
      if (windows.length === 0) return;

      for (const window of windows) {
        const windowId = String(window.id);
        const streamId = deriveDesktopStreamId(context.sessionId, {
          metadata: { desktopAppleBundleId: appId, windowId },
        });

        const now = Date.now();

        // Create error annotation
        const errorAnnotation = {
          type: 'error' as const,
          message,
          timestamp: now,
          metadata: { desktopAppleBundleId: appId, windowId },
        };

        const state = liveStreamStateService.loadState(context.agentId, context.sessionId);
        const existingSnapshot = state?.[streamId] ?? null;
        const existingAnnotations = Array.isArray(existingSnapshot?.annotations)
          ? existingSnapshot.annotations
          : [];

        liveStreamStateService.persistLiveStreamSnapshot(
          context.agentId,
          context.sessionId,
          streamId,
          {
            streamId,
            sessionId: context.sessionId,
            agentId: context.agentId,
            appId: appId,
            appName: appName || 'App',
            windowId: windowId,
            windowName: window.title || appName || 'Window',
            timestamp: now,
            status: 'error',
            updatedAt: now,
            annotations: [...existingAnnotations, errorAnnotation],
          }
        );
      }
    } catch (error) {
      console.warn('⚠️ [DesktopView] Failed to mark app stream error:', error);
    }
  }

  private resolveIncludeFlag(value: unknown, fast?: boolean): boolean {
    if (typeof value === 'boolean') {
      return value;
    }
    return !fast;
  }
}
