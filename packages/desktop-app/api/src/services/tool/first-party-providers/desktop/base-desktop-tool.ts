import { CallToolResult } from '@aglit-ai/types';

import { isAnySessionAssetUri, stripAnySessionAssetScheme } from '../../../../config/app-scheme';
import { BaseTool } from '../base-tool';
import { DesktopTool } from './types';
import { ERROR_MESSAGES } from './constants';
import { exec, ExecOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { promisify } from 'util';
import sharp from 'sharp';
import { DesktopService } from '../../../core/desktop-automation-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import { perfLog } from '../../../../utils/perf-log';
import {
  resolveSessionDirectories,
  readLatestScreenshotIndex,
  writeScreenshotIndexEntry,
  writeLatestScreenshotMetadata,
  readLatestScreenshotMetadata,
  SessionDirectoryInfo,
  LatestScreenshotMetadata,
  buildWindowScreenshotKey,
} from '../../utils/session-desktop-artifacts';
import { DEFAULT_PATHS } from './constants';
import { DesktopWindow, DisplayInfo } from './types';
import { deriveDesktopStreamId } from '../../../provider/support/tool-event-service';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

/**
 * Generate a unique session ID for tools that need one but weren't provided one.
 * Format: desktop-tool-{timestamp}-{entropy}
 */
function generateSessionId(): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `desktop-tool-${Date.now().toString(36)}-${entropy}`;
}

const execAsync = promisify(exec);

const normalizeExecOutput = (value: unknown): string => {
  if (typeof value === 'string') {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return value.toString('utf8');
  }
  return '';
};

/**
 * Extract reason from tool args, checking `x_aglit_ai_tool_reason`
 */
export function extractReasonFromArgs(args: Record<string, unknown>, defaultReason = ''): string {
  const candidates = [args?.x_aglit_ai_tool_reason];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  const fallback =
    typeof defaultReason === 'string' && defaultReason.trim().length > 0
      ? defaultReason.trim()
      : 'Desktop action';
  return fallback;
}

/**
 * Format a stream label for app streams in the format "App Name: Window Title"
 * - If appName and windowTitle are different: "App Name: Window Title"
 * - If they're the same or only one exists: use just the available name
 * - Falls back to appId if nothing else available
 */
export function formatAppStreamLabel(
  appName?: string | null,
  windowTitle?: string | null,
  appId?: string | null
): string {
  const app = appName?.trim() || null;
  const window = windowTitle?.trim() || null;

  // If we have both and they're different, use "App: Window" format
  if (app && window && app.toLowerCase() !== window.toLowerCase()) {
    return `${app}: ${window}`;
  }

  // Otherwise use whichever is available
  return app || window || appId || 'App';
}

interface FrontmostAppSnapshot {
  appId?: string;
  windowId?: number;
  processName?: string;
  processId?: number;
}

/**
 * Base class for Desktop automation tools providing common functionality
 */
export abstract class BaseDesktopTool extends BaseTool implements DesktopTool {
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get description(): string;
  abstract get categories(): string[];
  abstract get providerId(): string;

  constructor(protected desktopService: DesktopService) {
    super();
  }

  /**
   * Normalize the execution context, auto-generating sessionId and agentId if not provided.
   * This allows desktop tools to work even when called without a full session context.
   */
  protected normalizeContext(
    context?: ToolExecutionContext
  ): ToolExecutionContext & { agentId: string; sessionId: string } {
    const agentId = context?.agentId || 'root-agent';
    const sessionId = context?.sessionId || generateSessionId();

    if (!context?.sessionId) {
      verboseLog(`[DesktopTool] Auto-generated sessionId: ${sessionId}`);
    }

    return {
      ...context,
      agentId,
      sessionId,
    } as ToolExecutionContext & { agentId: string; sessionId: string };
  }

  private imageDimensionCache = new Map<string, { width: number; height: number }>();

  get desktopAppleBundleId(): string | undefined {
    return undefined;
  }

  protected resolveSessionDirectories(context?: ToolExecutionContext): SessionDirectoryInfo | null {
    return resolveSessionDirectories(context);
  }

  protected async recordLatestScreenshotMetadata(
    context: ToolExecutionContext | undefined,
    metadata: LatestScreenshotMetadata
  ): Promise<void> {
    const dirs = this.resolveSessionDirectories(context);
    if (!dirs) {
      return;
    }
    await writeLatestScreenshotMetadata(dirs, metadata);
  }

  protected async recordScreenshotIndexEntry(
    context: ToolExecutionContext | undefined,
    metadata: LatestScreenshotMetadata
  ): Promise<void> {
    const dirs = this.resolveSessionDirectories(context);
    if (!dirs) {
      return;
    }
    await writeScreenshotIndexEntry(dirs, metadata);
  }

  protected async getLatestScreenshotMetadata(
    context?: ToolExecutionContext
  ): Promise<LatestScreenshotMetadata | null> {
    const dirs = this.resolveSessionDirectories(context);
    if (!dirs) {
      return null;
    }
    try {
      const metadata = await readLatestScreenshotMetadata(dirs);
      if (!metadata) {
        return null;
      }
      if ((!metadata.imageWidth || !metadata.imageHeight) && metadata.screenshotPath) {
        const dimensions = await this.getImageDimensions(metadata.screenshotPath);
        if (dimensions) {
          metadata.imageWidth = dimensions.width;
          metadata.imageHeight = dimensions.height;
        }
      }
      return metadata;
    } catch (error) {
      console.warn('⚠️ [DesktopTool] Failed to read latest screenshot metadata:', error);
      return null;
    }
  }

  protected async getLatestScreenshotMetadataForWindow(
    context: ToolExecutionContext | undefined,
    appId: string,
    windowId: number | string
  ): Promise<LatestScreenshotMetadata | null> {
    const dirs = this.resolveSessionDirectories(context);
    if (!dirs) {
      return null;
    }
    try {
      const index = await readLatestScreenshotIndex(dirs);
      if (!index?.windows) {
        return null;
      }
      const key = buildWindowScreenshotKey(appId, windowId);
      const metadata = index.windows[key];
      if (!metadata) {
        return null;
      }
      if ((!metadata.imageWidth || !metadata.imageHeight) && metadata.screenshotPath) {
        const dimensions = await this.getImageDimensions(metadata.screenshotPath);
        if (dimensions) {
          metadata.imageWidth = dimensions.width;
          metadata.imageHeight = dimensions.height;
        }
      }
      return metadata;
    } catch (error) {
      console.warn('⚠️ [DesktopTool] Failed to read latest screenshot metadata index:', error);
      return null;
    }
  }

  protected async getImageDimensions(
    imagePath?: string | null
  ): Promise<{ width: number; height: number } | null> {
    if (!imagePath) {
      return null;
    }
    if (this.imageDimensionCache.has(imagePath)) {
      return this.imageDimensionCache.get(imagePath)!;
    }
    try {
      // Use dynamic require so we only load sharp when needed
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const sharp = require('sharp');
      const metadata = await sharp(imagePath).metadata();
      if (typeof metadata.width === 'number' && typeof metadata.height === 'number') {
        const dimensions = { width: metadata.width, height: metadata.height };
        this.imageDimensionCache.set(imagePath, dimensions);
        return dimensions;
      }
    } catch (error) {
      console.warn('⚠️ [DesktopTool] Failed to read image dimensions:', error);
    }
    return null;
  }

  /**
   * Capture a screenshot for the provided application bundle ID and persist it for the session.
   * Returns metadata about the captured asset when successful.
   */
  protected async captureApplicationScreenshot(
    appId: string,
    context?: ToolExecutionContext,
    options?: {
      appName?: string;
      filename?: string;
      format?: 'webp' | 'png' | 'jpg';
      allowFocus?: boolean;
    }
  ): Promise<{
    outputPath: string;
    filename: string;
    format: 'webp' | 'png' | 'jpg';
    windowTitle: string;
    appName: string;
    appId: string;
    windowId: number;
    bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    isFrontmost: boolean;
    screenshotPath: string;
    artifactPath: string;
    screenshotSessionAssetUri?: string;
  } | null> {
    try {
      const format: 'webp' | 'png' | 'jpg' = options?.format ?? 'webp';
      const appName = options?.appName ?? (await this.getAppNameFromBundleId(appId));
      const windows = await this.desktopService.getWindows(appId);
      const targetWindow = this.selectApplicationCaptureWindow(windows);

      if (!targetWindow) {
        console.warn(`⚠️ [DesktopTool] No visible window found for ${appId}`);
        return null;
      }

      const capture = await this.captureWindowScreenshot(targetWindow, context, {
        appName,
        appId,
        filename: options?.filename,
        format,
        recordLatest: true,
        allowFocus: options?.allowFocus,
      });

      return capture;
    } catch (error) {
      console.warn(`⚠️ [DesktopTool] Failed to capture screenshot for ${appId}:`, error);
      return null;
    }
  }

  /**
   * Select a reliable capture target for app-level screenshots.
   * Some apps (notably Chrome) can expose tiny helper windows first in the list,
   * which are not useful for vision tasks. Prefer a viable content-sized window.
   */
  private selectApplicationCaptureWindow(windows: DesktopWindow[]): DesktopWindow | undefined {
    if (windows.length === 0) {
      return undefined;
    }

    const viableWindows = windows.filter(window => {
      const width = window.bounds?.width ?? 0;
      const height = window.bounds?.height ?? 0;
      return width >= 200 && height >= 120;
    });
    const primary = viableWindows.find(window => window.isFrontmost) ?? windows[0];

    if (viableWindows.length === 0 || this.isWindowCaptureViable(primary)) {
      return primary;
    }

    const nonGenericTitleWindows = viableWindows.filter(window => {
      const title = (window.title ?? '').trim();
      return title.length > 0 && title.toLowerCase() !== 'window';
    });
    const candidateWindows =
      nonGenericTitleWindows.length > 0 ? nonGenericTitleWindows : viableWindows;

    let best = candidateWindows[0];
    for (let i = 1; i < candidateWindows.length; i++) {
      const current = candidateWindows[i];
      const bestArea = (best.bounds?.width ?? 0) * (best.bounds?.height ?? 0);
      const currentArea = (current.bounds?.width ?? 0) * (current.bounds?.height ?? 0);
      if (currentArea > bestArea) {
        best = current;
      }
    }

    verboseLog('🪟 [DesktopTool] Switched capture target to viable app window', {
      originalWindowId: primary.id,
      selectedWindowId: best.id,
      originalBounds: primary.bounds,
      selectedBounds: best.bounds,
      originalTitle: primary.title,
      selectedTitle: best.title,
    });

    return best;
  }

  private isWindowCaptureViable(window: DesktopWindow | undefined): boolean {
    if (!window) {
      return false;
    }
    const width = window.bounds?.width ?? 0;
    const height = window.bounds?.height ?? 0;
    return width >= 200 && height >= 120;
  }

  /**
   * Capture a screenshot for a specific desktop window.
   */
  protected async captureWindowScreenshot(
    window: DesktopWindow,
    context?: ToolExecutionContext,
    options?: {
      appName?: string;
      appId?: string;
      filename?: string;
      format?: 'webp' | 'png' | 'jpg';
      recordLatest?: boolean;
      sessionDirs?: SessionDirectoryInfo | null;
      dimensions?: { width?: number; height?: number };
      quality?: number;
      allowFocus?: boolean;
    }
  ): Promise<{
    outputPath: string;
    filename: string;
    format: 'webp' | 'png' | 'jpg';
    windowTitle: string;
    appName: string;
    appId: string;
    windowId: number;
    bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    isFrontmost: boolean;
    screenshotPath: string;
    artifactPath: string;
    screenshotSessionAssetUri?: string;
  }> {
    const format: 'webp' | 'png' | 'jpg' = options?.format ?? 'webp';
    const appId = options?.appId ?? window.appId;
    const appName = options?.appName ?? window.ownerName ?? appId;
    const allowFocus = options?.allowFocus === true;
    const sessionDirs = options?.sessionDirs ?? this.resolveSessionDirectories(context);
    if (!sessionDirs) {
      const errorMsg = `Screenshot capture requires valid session context (agentId and sessionId). Context received: ${JSON.stringify({ agentId: context?.agentId, sessionId: context?.sessionId })}`;
      console.error(`❌ [DesktopTool] ${errorMsg}`);
      throw new Error(errorMsg);
    }

    const initialFilename =
      options?.filename ??
      this.generateTimestampedFilename(DEFAULT_PATHS.SCREENSHOT_PREFIX, format);
    const filename = this.ensureFilenameWithExtension(initialFilename, format);
    const bundleSegment =
      this.sanitizePathSegment(options?.appId || window.appId || 'unknown-app') || 'unknown-app';
    const windowSegment =
      this.sanitizePathSegment(window.id ? `window-${window.id}` : 'window-unknown') ||
      'window-unknown';
    const timestampSegment = this.generateTimestampedFolderName('capture');
    const assetPathSegments = ['apps', bundleSegment, windowSegment, timestampSegment];
    const artifactPath = path.join(sessionDirs.sessionPath, ...assetPathSegments);
    await fs.promises.mkdir(artifactPath, { recursive: true });
    const outputPath = path.join(artifactPath, path.basename(filename));

    // Use WindowRecordingService instead of screencapture command
    // This works for all apps including those that block screencapture (like Blender)
    if (!this.desktopService.desktopCapturerService) {
      throw new Error('WindowRecordingService not available');
    }

    // Optimize: Check for existence of the window first to avoid expensive capture if it's gone
    // But we just enumerated, so it should be there.

    const captureStart = performance.now();
    await this.desktopService.desktopCapturerService.captureWindowScreenshot(
      {
        id: String(window.id),
        numericId: window.numericId ?? window.id,
        title: window.title,
        appName: window.ownerName,
        appId: window.appId,
        bounds: window.bounds, // Required for CLI fallback to verify window is viable size
      },
      outputPath,
      {
        format: format === 'jpg' ? 'jpeg' : format,
        quality:
          format === 'webp'
            ? (options?.quality ?? 85)
            : format === 'jpg'
              ? (options?.quality ?? 80)
              : options?.quality,
        width: options?.dimensions?.width,
        height: options?.dimensions?.height,
        allowFocus,
      }
    );
    perfLog(`[Perf] Native window capture took ${(performance.now() - captureStart).toFixed(2)}ms`);

    const screenshotPath = await this.persistScreenshotAsset(
      outputPath,
      path.basename(filename),
      context,
      {
        appName,
        appId,
        appBundleId: appId,
        windowTitle: window.title,
      },
      sessionDirs,
      assetPathSegments
    );

    if (!screenshotPath) {
      throw new Error('Failed to persist screenshot asset for session.');
    }

    const timestamp = new Date().toISOString();
    let latestDimensions: { width: number; height: number } | null = null;
    if (options?.recordLatest) {
      latestDimensions = await this.getImageDimensions(screenshotPath);
      await this.recordLatestScreenshotMetadata(context, {
        appName,
        appId,
        appBundleId: appId,
        windowTitle: window.title,
        windowId: window.id,
        screenshotPath,
        timestamp,
        imageWidth: latestDimensions?.width,
        imageHeight: latestDimensions?.height,
      });
    } else {
      await this.recordScreenshotIndexEntry(context, {
        appName,
        appId,
        appBundleId: appId,
        windowTitle: window.title,
        windowId: window.id,
        screenshotPath,
        timestamp,
      });
    }

    await this.publishScreenshotFrame({
      context,
      appId,
      hostPath: screenshotPath,
      metadata: {
        toolId: this.id,
        appName,
        windowTitle: window.title,
        windowId: window.id,
      },
    });

    return {
      outputPath,
      filename,
      format,
      windowTitle: window.title,
      appName,
      appId,
      windowId: window.id,
      bounds: { ...window.bounds },
      isFrontmost: window.isFrontmost,
      screenshotPath,
      artifactPath,
      screenshotSessionAssetUri: this.toSessionAssetUri(screenshotPath),
    };
  }

  protected async captureDisplayScreenshot(
    display: DisplayInfo,
    context?: ToolExecutionContext,
    options?: {
      filename?: string;
      format?: 'webp' | 'png' | 'jpg';
      recordLatest?: boolean;
      sessionDirs?: SessionDirectoryInfo | null;
    }
  ): Promise<{
    outputPath: string;
    filename: string;
    format: 'webp' | 'png' | 'jpg';
    displayId: string;
    bounds: {
      x: number;
      y: number;
      width: number;
      height: number;
    };
    screenshotPath: string;
    artifactPath: string;
    screenshotSessionAssetUri?: string;
  }> {
    const format: 'webp' | 'png' | 'jpg' = options?.format ?? 'webp';
    const sessionDirs = options?.sessionDirs ?? this.resolveSessionDirectories(context);
    if (!sessionDirs) {
      throw new Error(
        'Screenshot capture requires valid session context (agentId and sessionId). ' +
          'Ensure tool execution includes proper session context.'
      );
    }

    const initialFilename =
      options?.filename ??
      this.generateTimestampedFilename(
        `${DEFAULT_PATHS.SCREENSHOT_PREFIX}-desktop-${display.id}`,
        format
      );
    const filename = this.ensureFilenameWithExtension(initialFilename, format);
    const displaySegment =
      this.sanitizePathSegment(`display-${display.id}`) || `display-${display.id}`;
    const timestampSegment = this.generateTimestampedFolderName('capture');
    const assetPathSegments = ['desktop', 'screens', displaySegment, timestampSegment];
    const artifactPath = path.join(sessionDirs.sessionPath, ...assetPathSegments);
    await fs.promises.mkdir(artifactPath, { recursive: true });
    const outputPath = path.join(artifactPath, path.basename(filename));

    // Use WindowRecordingService instead of screencapture command
    // This works for all displays and is more reliable
    if (!this.desktopService.desktopCapturerService) {
      throw new Error('WindowRecordingService not available');
    }

    await this.desktopService.desktopCapturerService.captureDisplayScreenshot(
      display.id,
      outputPath,
      {
        format: format === 'jpg' ? 'jpeg' : format,
        quality: format === 'webp' ? 85 : format === 'jpg' ? 85 : undefined,
        // Match the display aspect ratio; the helper's default 1280x720 frame
        // letterboxes other displays and makes screenshot-to-screen input ambiguous.
        width: Math.round(display.bounds.width),
        height: Math.round(display.bounds.height),
      }
    );

    const screenshotPath = await this.persistScreenshotAsset(
      outputPath,
      path.basename(filename),
      context,
      {
        appName: `Display ${display.id}`,
        appId: undefined,
        windowTitle: `Display ${display.id}`,
      },
      sessionDirs,
      assetPathSegments
    );

    if (!screenshotPath) {
      throw new Error('Failed to persist display screenshot for session.');
    }

    const displayTimestamp = new Date().toISOString();
    if (options?.recordLatest) {
      const dimensions = await this.getImageDimensions(screenshotPath);
      await this.recordLatestScreenshotMetadata(context, {
        appName: `Display ${display.id}`,
        appId: undefined,
        appBundleId: undefined,
        windowTitle: `Display ${display.id}`,
        displayId: display.id,
        screenshotPath,
        timestamp: displayTimestamp,
        imageWidth: dimensions?.width,
        imageHeight: dimensions?.height,
      });
    } else {
      await this.recordScreenshotIndexEntry(context, {
        appName: `Display ${display.id}`,
        appId: undefined,
        appBundleId: undefined,
        windowTitle: `Display ${display.id}`,
        displayId: display.id,
        screenshotPath,
        timestamp: displayTimestamp,
      });
    }

    await this.publishScreenshotFrame({
      context,
      displayId: display.id,
      hostPath: screenshotPath,
      metadata: {
        toolId: this.id,
        displayBounds: display.bounds,
      },
    });

    return {
      outputPath,
      filename,
      format,
      displayId: display.id,
      bounds: { ...display.bounds },
      screenshotPath,
      artifactPath,
      screenshotSessionAssetUri: this.toSessionAssetUri(screenshotPath),
    };
  }

  protected async captureMenuBarRegion(
    context?: ToolExecutionContext,
    options?: { height?: number; displayId?: string; filename?: string }
  ): Promise<{
    outputPath: string;
    filename: string;
    region: { x: number; y: number; width: number; height: number };
    screenshotPath: string;
  } | null> {
    if (process.platform !== 'darwin') {
      return null;
    }

    try {
      const displays = await this.desktopService.getDisplays();
      if (!displays || displays.length === 0) {
        return null;
      }

      const targetDisplay =
        (options?.displayId
          ? displays.find(display => display.id === options.displayId)
          : displays.find(display => display.primary)) || displays[0];

      if (!targetDisplay) {
        return null;
      }

      const height = Math.min(options?.height ?? 120, targetDisplay.bounds.height);
      const region = {
        x: targetDisplay.bounds.x,
        y: targetDisplay.bounds.y,
        width: targetDisplay.bounds.width,
        height,
      };

      const sessionDirs = this.resolveSessionDirectories(context);
      if (!sessionDirs) {
        throw new Error(
          'Menu bar capture requires valid session context (agentId and sessionId). ' +
            'Ensure tool execution includes proper session context.'
        );
      }
      const initialFilename =
        options?.filename ??
        this.generateTimestampedFilename(`${DEFAULT_PATHS.SCREENSHOT_PREFIX}-menu-bar`, 'png');
      const filename = this.ensureFilenameWithExtension(initialFilename, 'png');
      const bundleSegment = this.sanitizePathSegment('menu-bar') || 'menu-bar';
      const timestampSegment = this.generateTimestampedFolderName('capture');
      const assetPathSegments = ['apps', bundleSegment, 'window-menu', timestampSegment];
      const artifactPath = path.join(sessionDirs.sessionPath, ...assetPathSegments);
      await fs.promises.mkdir(artifactPath, { recursive: true });
      const outputPath = path.join(artifactPath, path.basename(filename));

      if (!this.desktopService.desktopCapturerService) {
        throw new Error('WindowRecordingService not available');
      }

      const tempCapturePath = path.join(
        os.tmpdir(),
        `aglit-menu-bar-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.png`
      );

      await this.desktopService.desktopCapturerService.captureDisplayScreenshot(
        targetDisplay.id,
        tempCapturePath,
        {
          format: 'png',
        }
      );

      const relativeLeft = Math.max(region.x - targetDisplay.bounds.x, 0);
      const relativeTop = Math.max(region.y - targetDisplay.bounds.y, 0);

      try {
        await sharp(tempCapturePath)
          .extract({
            left: relativeLeft,
            top: relativeTop,
            width: region.width,
            height: region.height,
          })
          .toFile(outputPath);
      } finally {
        await fs.promises.unlink(tempCapturePath).catch(() => {});
      }

      const screenshotPath = await this.persistScreenshotAsset(
        outputPath,
        path.basename(filename),
        context,
        {
          appName: 'Menu Bar',
          appId: undefined,
          windowTitle: 'macOS Menu Bar',
        },
        sessionDirs,
        assetPathSegments
      );

      if (!screenshotPath) {
        return null;
      }

      await this.publishScreenshotFrame({
        context,
        hostPath: screenshotPath,
        metadata: {
          toolId: this.id,
          region,
          displayId: targetDisplay.id,
        },
      });

      return {
        outputPath,
        filename,
        region,
        screenshotPath,
      };
    } catch (error) {
      console.warn('⚠️ [DesktopTool] Failed to capture menu bar region:', error);
      return null;
    }
  }

  protected async persistScreenshotAsset(
    sourcePath: string,
    filename: string,
    context?: ToolExecutionContext,
    metadata?: { appName?: string; appId?: string; appBundleId?: string; windowTitle?: string },
    sessionDirs?: SessionDirectoryInfo | null,
    assetPathSegments?: string[]
  ): Promise<string | null> {
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;
    const dirs = sessionDirs ?? this.resolveSessionDirectories(context);

    if (!agentId || !sessionId || !dirs) {
      return null;
    }

    try {
      const defaultSegments = ['apps', 'screenshots'];
      const segments =
        Array.isArray(assetPathSegments) && assetPathSegments.length > 0
          ? assetPathSegments
          : defaultSegments;

      const useDefaultDir =
        segments.length === defaultSegments.length &&
        segments.every((segment, index) => segment === defaultSegments[index]);

      const targetDir = useDefaultDir
        ? dirs.screenshotsDir
        : path.join(dirs.sessionPath, ...segments);

      await fs.promises.mkdir(targetDir, { recursive: true });

      const assetPath = path.join(targetDir, filename);
      if (path.resolve(sourcePath) !== assetPath) {
        await fs.promises.copyFile(sourcePath, assetPath);
      }

      // Return the full absolute path instead of tilde path
      verboseLog('📸 [DesktopTool] Persisted screenshot asset', {
        agentId,
        sessionId,
        assetPath,
        ...metadata,
      });
      return assetPath;
    } catch (error) {
      console.warn('⚠️ [DesktopTool] Failed to persist screenshot asset for session:', error);
      return null;
    }
  }

  private ensureFilenameWithExtension(filename: string, format: 'webp' | 'png' | 'jpg'): string {
    if (!filename || typeof filename !== 'string') {
      return this.generateTimestampedFilename(DEFAULT_PATHS.SCREENSHOT_PREFIX, format);
    }
    const trimmed = filename.trim();
    if (!trimmed) {
      return this.generateTimestampedFilename(DEFAULT_PATHS.SCREENSHOT_PREFIX, format);
    }
    if (path.extname(trimmed)) {
      return trimmed;
    }
    return `${trimmed}.${format === 'jpg' ? 'jpg' : format}`;
  }

  protected async publishScreenshotFrame(options: {
    context?: ToolExecutionContext;
    appId?: string;
    displayId?: number | string;
    hostPath: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const agentId = options.context?.agentId;
    const sessionId = options.context?.sessionId;
    if (!agentId || !sessionId) {
      return;
    }

    const streamId = deriveDesktopStreamId(sessionId, {
      appId: options.appId,
      displayId: options.displayId,
      metadata: {
        desktopStreamMode: options.appId ? 'app' : 'desktop',
        ...(options.metadata || {}),
      },
    });

    await this.desktopService.publishDesktopFrame({
      agentId,
      sessionId,
      streamId,
      hostPath: options.hostPath,
      metadata: {
        ...options.metadata,
        appId: options.appId,
        displayId: options.displayId,
      },
    });
  }

  protected sanitizePathSegment(value: string): string {
    return value
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120);
  }

  protected generateTimestampedFolderName(prefix: string = 'capture'): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `${prefix}-${stamp}`;
  }

  /**
   * Execute a command with proper error handling
   */
  protected async executeCommand(
    command: string,
    options?: { timeoutMs?: number; allowNonZeroExit?: boolean; maxBuffer?: number }
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      const execOptions: ExecOptions = {
        killSignal: 'SIGTERM',
        maxBuffer: options?.maxBuffer ?? 10 * 1024 * 1024,
        encoding: 'utf8',
      };
      if (typeof options?.timeoutMs === 'number' && options.timeoutMs > 0) {
        execOptions.timeout = options.timeoutMs;
      }
      const { stdout, stderr } = await execAsync(command, execOptions);
      return {
        stdout: normalizeExecOutput(stdout),
        stderr: normalizeExecOutput(stderr),
      };
    } catch (error: any) {
      const timedOut =
        Boolean(error?.timedOut) || error?.signal === 'SIGTERM' || Boolean(error?.killed);
      if (timedOut) {
        const timeout = options?.timeoutMs ?? error?.timeout ?? undefined;
        if (timeout) {
          throw new Error(`Command timed out after ${timeout}ms: ${command}`);
        }
        throw new Error(`Command timed out: ${command}`);
      }
      if (options?.allowNonZeroExit) {
        return {
          stdout: normalizeExecOutput(error?.stdout),
          stderr: normalizeExecOutput(error?.stderr),
        };
      }
      const message =
        typeof error?.message === 'string' && error.message.length > 0
          ? error.message
          : 'Command execution failed';
      throw new Error(message);
    }
  }

  /**
   * Check if running on macOS
   */
  protected checkMacOS(): void {
    this.desktopService.checkMacOS();
  }

  /**
   * Check if the current platform is supported by desktop automation.
   * Prefer this over checkMacOS() for cross-platform tools.
   */
  protected checkPlatformSupported(): void {
    this.desktopService.checkPlatformSupported();
  }

  protected normalizeWindowId(value: unknown): number | undefined {
    if (value === undefined || value === null) {
      return undefined;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Math.trunc(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return undefined;
      }
      const match = trimmed.match(/(\d+)/);
      if (match && match[1]) {
        const parsed = parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          return parsed;
        }
      }
    }
    return undefined;
  }

  /**
   * Format a successful result for tool output
   * Ensures appId and windowId are echoed in metadata when provided
   */
  protected formatSuccessResult(
    message: string,
    data?: any,
    metadata?: Record<string, unknown>
  ): CallToolResult {
    const sanitizedData = data ? this.stripOperationField(data) : undefined;
    const metaPayload: Record<string, unknown> = metadata ? { ...metadata } : {};
    if (sanitizedData !== undefined) {
      metaPayload.data = sanitizedData;
    }

    // Ensure appId and windowId are present in both metadata and _meta for stream identification
    const resultMetadata: Record<string, unknown> = metadata ? { ...metadata } : {};

    return {
      content: [
        {
          type: 'text',
          text: message,
        },
      ],
      isError: false,
      metadata: Object.keys(resultMetadata).length > 0 ? resultMetadata : undefined,
      _meta: Object.keys(metaPayload).length > 0 ? metaPayload : undefined,
    };
  }

  /**
   * Format an error result for tool output
   */
  protected formatErrorResult(error: string, details?: any): CallToolResult {
    let safeDetails = details;
    if (details && typeof details === 'object') {
      const appId =
        typeof (details as { appId?: string }).appId === 'string'
          ? (details as { appId?: string }).appId!.toLowerCase()
          : '';
      const isBrowserBundle =
        appId === 'com.google.chrome' ||
        appId === 'com.google.chrome.beta' ||
        appId === 'com.google.chrome.canary' ||
        appId === 'com.google.chrome.dev';
      const tabId = (details as { tabId?: unknown }).tabId;
      const hasTabId =
        (typeof tabId === 'number' && Number.isFinite(tabId)) ||
        (typeof tabId === 'string' && tabId.trim().length > 0);
      if (isBrowserBundle || hasTabId) {
        safeDetails = { ...(details as Record<string, unknown>) };
        delete (safeDetails as Record<string, unknown>).windowId;
      }
    }
    return {
      content: [
        {
          type: 'text',
          text: `❌ **Error**: ${error}`,
        },
      ],
      isError: true,
      _meta: safeDetails ? { error: safeDetails } : undefined,
    };
  }

  /**
   * Generate a timestamped filename
   */
  protected generateTimestampedFilename(prefix: string, extension: string): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `${prefix}-${timestamp}.${extension}`;
  }

  /**
   * Validate and sanitize text input
   */
  protected validateTextInput(text: string): void {
    if (typeof text !== 'string') {
      throw new Error(ERROR_MESSAGES.INVALID_TEXT);
    }

    // Check for potentially dangerous characters or patterns
    const dangerousPatterns = [
      /\x00/, // Null bytes
      /[\x01-\x08\x0B\x0C\x0E-\x1F]/, // Other control characters (excluding tab, newline, carriage return)
    ];

    for (const pattern of dangerousPatterns) {
      if (pattern.test(text)) {
        throw new Error(
          `${ERROR_MESSAGES.INVALID_TEXT}: Contains invalid control characters. Use \\n for newline, \\t for tab.`
        );
      }
    }

    // Check for hex escape sequences in the literal string
    if (text.includes('\\x')) {
      console.warn(
        `⚠️ [Text Input] Text contains hex escape sequence (\\x). Only \\n, \\t, and \\\\ are supported.`
      );
    }
  }

  /**
   * Process escape sequences in text
   * Only supports: \\n (newline), \\t (tab), \\r (carriage return), \\\\ (backslash)
   * Does NOT support hex escape sequences (\\x1b, etc) as they cause AppleScript timeouts
   */
  protected processEscapeSequences(text: string): string {
    // First, remove any hex escape sequences (they cause AppleScript to timeout)
    // Warn if we find any
    const hasHexEscapes = /\\x[0-9a-fA-F]{2}/.test(text);
    if (hasHexEscapes) {
      console.warn(
        `⚠️ [Escape Sequences] Removing hex escape sequences (\\xNN) - not supported. Use \\n, \\t instead.`
      );
      // Remove them
      text = text.replace(/\\x[0-9a-fA-F]{2}/g, '');
    }

    // Process supported escape sequences
    return text
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\r/g, '\r')
      .replace(/\\\\/g, '\\');
  }

  /**
   * Save the current frontmost app's bundle ID
   * Used for focus preservation to minimize user disruption
   */
  protected async saveFrontmostApp(): Promise<FrontmostAppSnapshot | null> {
    try {
      const frontmostWindow = await this.desktopService.getFrontmostWindow();
      if (!frontmostWindow) {
        return null;
      }

      return {
        appId: frontmostWindow.appId,
        windowId: frontmostWindow.id,
        processName: frontmostWindow.ownerName,
        processId: frontmostWindow.ownerProcessId,
      };
    } catch (error: any) {
      console.warn(`⚠️ [Focus Preservation] Could not capture frontmost app:`, error.message);
      return null;
    }
  }

  /**
   * Execute a process-scoped input operation and prove it did not activate another app.
   * This deliberately never restores focus: activation drift is a delivery failure, not
   * a condition to hide after the side effect.
   */
  protected async executeWithoutFrontmostActivation<T>(
    label: string,
    action: () => Promise<T>
  ): Promise<T> {
    const before = await this.saveFrontmostApp();
    if (!before?.appId) {
      throw new Error(`${label} requires frontmost-app attribution before input`);
    }
    let result: T | undefined;
    let actionError: unknown;
    try {
      result = await action();
    } catch (error) {
      actionError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 75));
    const after = await this.saveFrontmostApp();
    console.log(`[DesktopInputOwnership] ${label}`, { before, after });
    if (
      !after?.appId ||
      before.appId !== after.appId ||
      (before.processId && after.processId && before.processId !== after.processId)
    ) {
      throw new Error(
        `${label} activated a different app (before=${before.appId}, after=${after?.appId ?? 'unknown'})`
      );
    }
    if (actionError) {
      throw actionError;
    }
    return result as T;
  }

  /**
   * Retrieve the current frontmost application's bundle identifier without modifying focus.
   */
  /**
   * macOS process-scoped CGEvents only acknowledge that an event was posted; they do not
   * guarantee delivery to a background app or to a particular window. Treat the exact
   * frontmost app/window as the only trustworthy target unless a caller uses an explicit
   * focus-taking path.
   */
  protected async assertExactTargetIsFrontmost(
    appId: string,
    windowId: number,
    actionLabel: string
  ): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    const frontmost = await this.saveFrontmostApp();
    const expectedAppId = appId.trim().toLowerCase();
    const actualAppId = frontmost?.appId?.trim().toLowerCase();
    const actualWindowId = this.normalizeWindowId(frontmost?.windowId);

    if (actualAppId !== expectedAppId || actualWindowId !== windowId) {
      throw new Error(
        `${actionLabel} rejected before input: macOS cannot guarantee non-activating delivery ` +
          `to ${appId} window ${windowId}. The exact target must already be frontmost or the ` +
          `request must explicitly allow focus.`
      );
    }
  }

  protected async getFrontmostBundleId(): Promise<string | undefined> {
    const snapshot = await this.saveFrontmostApp();
    return snapshot?.appId || undefined;
  }

  /**
   * Restore focus to a specific app by bundle ID
   * Used to return focus to user's previous app after automation
   */
  protected async restoreFrontmostApp(snapshot: FrontmostAppSnapshot | null): Promise<void> {
    if (!snapshot?.appId) {
      return; // Nothing to restore
    }

    try {
      if (snapshot.windowId && snapshot.processName) {
        await this.desktopService.focusWindow(
          snapshot.appId,
          snapshot.windowId,
          snapshot.processName
        );
        verboseLog(`✅ [Focus Preservation] Restored focus to ${snapshot.appId}`);
        return;
      }

      const windows = await this.desktopService.getWindows(snapshot.appId);
      const fallbackWindow =
        windows.find(window => window.id === snapshot.windowId) ?? windows[0] ?? null;
      if (!fallbackWindow) {
        console.warn(
          `⚠️ [Focus Preservation] No windows available to restore focus for ${snapshot.appId}`
        );
        return;
      }

      await this.desktopService.focusWindow(
        fallbackWindow.appId,
        fallbackWindow.id,
        fallbackWindow.ownerName || snapshot.processName || fallbackWindow.appId
      );
      verboseLog(`✅ [Focus Preservation] Restored focus to ${fallbackWindow.appId}`);
    } catch (error: any) {
      console.warn(
        `⚠️ [Focus Preservation] Could not restore focus to ${snapshot.appId}:`,
        error.message
      );
      // Non-fatal - continue even if restore fails
    }
  }

  /**
   * Execute an action with focus preservation
   * Saves current frontmost app, executes action, then restores focus
   * This minimizes disruption to the user's workflow
   * Ensures focus is ALWAYS restored, even if action fails or times out
   */
  protected async executeWithFocusPreservation<T>(action: () => Promise<T>): Promise<T> {
    verboseLog(`🔄 [Focus Preservation] Saving frontmost app`);
    const previousApp = await this.saveFrontmostApp();
    verboseLog(
      `🔄 [Focus Preservation] Previous app: ${previousApp?.appId ?? 'none'} (window ${previousApp?.windowId ?? 'n/a'})`
    );
    let actionError: Error | null = null;

    try {
      verboseLog(`🔄 [Focus Preservation] Executing action`);
      const result = await action();
      verboseLog(`✅ [Focus Preservation] Action completed successfully`);
      return result;
    } catch (error) {
      // Save the error to re-throw after cleanup
      verboseLog(`❌ [Focus Preservation] Action failed: ${error}`);
      actionError = error instanceof Error ? error : new Error(String(error));
      throw error;
    } finally {
      verboseLog(`🔄 [Focus Preservation] Entering finally block`);
      // CRITICAL: Always restore focus, even if action failed
      // This prevents the app from getting "stuck" in the target app
      if (previousApp) {
        try {
          verboseLog(`🔄 [Focus Preservation] Waiting 100ms before restore`);
          // Small delay to ensure action completes before restoring focus
          await new Promise(resolve => setTimeout(resolve, 100));
          verboseLog(
            `🔄 [Focus Preservation] Restoring focus to: ${previousApp?.appId ?? 'unknown'}`
          );
          await this.restoreFrontmostApp(previousApp);
          verboseLog(`✅ [Focus Preservation] Focus restored successfully`);

          if (actionError) {
            verboseLog(
              `🔄 [Focus Preservation] Restored focus after error: ${actionError.message}`
            );
          }
        } catch (restoreError: any) {
          // If restore fails, log but don't throw - the original error is more important
          console.error(
            `❌ [Focus Preservation] Failed to restore focus to ${previousApp?.appId ?? 'unknown'}:`,
            restoreError.message
          );
          console.error(
            `⚠️ [Focus Preservation] User may need to manually switch back to their previous app`
          );
        }
      } else {
        verboseLog(`🔄 [Focus Preservation] No previous app to restore`);
      }
      verboseLog(`✅ [Focus Preservation] Finally block completed`);
    }
  }

  /**
   * Get app name from bundle ID
   */
  protected async getAppNameFromBundleId(appId: string): Promise<string> {
    try {
      const windows = await this.desktopService.getWindows(appId);
      const match = windows[0];
      if (match?.ownerName) {
        return match.ownerName;
      }
    } catch (error: any) {
      console.warn(`⚠️ Could not get app name for ${appId}:`, error.message);
    }

    // If we can't get the name, return the bundle ID
    return appId;
  }

  /**
   * Capture an app frame after a tool action (click, type, scroll, etc.)
   * Consolidates the common pattern of deriving stream ID and calling captureAppFrame.
   * This is a fire-and-forget operation - errors are logged but don't affect the tool result.
   */
  protected async captureAppFrameAfterAction(
    context: ToolExecutionContext | undefined,
    params: {
      appId: string;
      windowId: number;
      appName?: string;
      windowName?: string;
      label?: string;
      captureMetadata?: Record<string, unknown>;
    }
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) {
      return;
    }

    const { appId, windowId, appName, windowName, label } = params;
    if (!appId) {
      return;
    }

    try {
      const normalizedWindowId = String(windowId);
      const streamId = deriveDesktopStreamId(context.sessionId, {
        appId,
        windowId: normalizedWindowId,
      });
      const streamAlreadyActive = this.desktopService.isDesktopStreamActive(
        context.agentId,
        context.sessionId,
        streamId
      );
      if (streamAlreadyActive) {
        this.desktopService.touchStreamActivity(context.agentId, context.sessionId, streamId);
        console.log(
          `[${this.constructor.name}] Skipping forced post-action capture for active stream ${streamId}`
        );
        return;
      }
      const streamLabel = label ?? appName ?? appId;
      await this.desktopService.ensureDesktopStreamStarted({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId,
        label: streamLabel,
        streamType: 'app',
        captureTarget: {
          type: 'app',
          appId,
          windowId: normalizedWindowId,
          appName,
          windowName,
        },
      });
      const captureResult = await this.desktopService.captureAppFrame({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId,
        appId,
        windowId: normalizedWindowId,
        appName,
        windowName,
        label,
        metadata: params.captureMetadata,
      });
      if (captureResult?.hostPath) {
        console.log(
          `[${this.constructor.name}] Captured post-action frame for ${appId} window ${normalizedWindowId} at ${captureResult.hostPath}`
        );
      } else {
        console.log(
          `[${this.constructor.name}] No post-action frame captured for ${appId} window ${normalizedWindowId}`
        );
      }
    } catch (error) {
      console.warn(`⚠️  [${this.constructor.name}] Failed to capture frame:`, error);
    }
  }

  protected toSessionAssetUri(hostPath: string | null | undefined): string | undefined {
    if (!hostPath || typeof hostPath !== 'string') {
      return undefined;
    }
    let expanded = hostPath;
    if (hostPath.startsWith('~/')) {
      expanded = path.join(os.homedir(), hostPath.slice(2));
    } else if (hostPath.startsWith('~')) {
      expanded = path.join(os.homedir(), hostPath.slice(1));
    }
    const normalized = path.resolve(expanded);
    const agentMarker = `${path.sep}agents${path.sep}`;
    const agentIndex = normalized.indexOf(agentMarker);
    if (agentIndex !== -1) {
      const segments = normalized.slice(agentIndex + agentMarker.length).split(path.sep);
      if (segments.length >= 4 && segments[1] === 'sessions') {
        const [agentId, , sessionId, ...rest] = segments;
        if (agentId && sessionId && rest.length > 0) {
          const encoded = [agentId, sessionId, ...rest]
            .map(segment => encodeURIComponent(segment))
            .join('/');
          return `/session-assets/${encoded}`;
        }
      }
    }

    // Legacy/global sessions genuinely live under <userData>/sessions/<sessionId>. Preserve
    // that storage scope in the public URI so remote chat can render desktop proof images.
    const globalMarker = `${path.sep}sessions${path.sep}`;
    const globalIndex = normalized.indexOf(globalMarker);
    if (globalIndex !== -1) {
      const [sessionId, ...rest] = normalized
        .slice(globalIndex + globalMarker.length)
        .split(path.sep);
      if (sessionId && rest.length > 0) {
        const encoded = ['sessions', sessionId, ...rest]
          .map(segment => encodeURIComponent(segment))
          .join('/');
        return `/session-assets/${encoded}`;
      }
    }

    return undefined;
  }

  /**
   * Resolve a session asset URI (e.g., aglit-ai://session/ or aglit-ai-dev://session/) to local file path
   */
  protected resolveLocalPathFromUri(uri: string | null | undefined): string | undefined {
    if (!uri || typeof uri !== 'string') {
      return undefined;
    }

    // Handle both aglit-ai://session/ and aglit-ai-dev://session/ schemes
    if (!isAnySessionAssetUri(uri)) {
      return undefined;
    }

    const relativePath = stripAnySessionAssetScheme(uri);
    if (!relativePath) {
      return undefined;
    }

    // Decode URI components and build path
    const segments = relativePath.split('/').map(s => decodeURIComponent(s));
    if (segments.length < 3) {
      return undefined;
    }

    // Path format: sessions/{sessionId}/...rest
    const [scope, sessionId, ...rest] = segments;
    if (scope !== 'sessions' || !sessionId || rest.length === 0) {
      return undefined;
    }

    const localPath = path.join(os.homedir(), '.aglit-ai', 'sessions', sessionId, ...rest);

    return localPath;
  }
}
