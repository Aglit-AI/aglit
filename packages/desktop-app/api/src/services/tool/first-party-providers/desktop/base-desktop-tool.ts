import { CallToolResult } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { BaseTool } from '../base-tool';
import { DesktopTool } from './types';
import { ERROR_MESSAGES } from './constants';
import { exec, ExecOptions } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { promisify } from 'util';
import { DesktopService } from '../../../core/desktop-service';
import { ToolExecutionContext } from '../../tool-provider-types';
import {
  resolveSessionDirectories,
  writeLatestScreenshotMetadata,
  SessionDirectoryInfo,
  LatestScreenshotMetadata,
} from '../../utils/session-desktop-artifacts';
import { DEFAULT_PATHS } from './constants';
import { DesktopWindow, DisplayInfo } from './types';
import { ScreenVisionService, ScreenVisionPayload } from '../../../vision/screen-vision-service';
import { deriveDesktopStreamId } from '../../../provider/support/tool-event-service';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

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
 * Extract reason from tool args, checking both `reason` and `x_aglit_ai_tool_reason`
 */
export function extractReasonFromArgs(args: Record<string, unknown>, defaultReason = ''): string {
  const candidates = [args?.reason, args?.x_aglit_ai_tool_reason];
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

interface ScreenVisionAttachment {
  indexPath: string;
  sessionAssetUri?: string;
  payload: ScreenVisionPayload;
}

/**
 * Format a stream label for app streams in the format "App Name: Window Title"
 * - If appName and windowTitle are different: "App Name: Window Title"
 * - If they're the same or only one exists: use just the available name
 * - Falls back to bundleId if nothing else available
 */
export function formatAppStreamLabel(
  appName?: string | null,
  windowTitle?: string | null,
  bundleId?: string | null
): string {
  const app = appName?.trim() || null;
  const window = windowTitle?.trim() || null;

  // If we have both and they're different, use "App: Window" format
  if (app && window && app.toLowerCase() !== window.toLowerCase()) {
    return `${app}: ${window}`;
  }

  // Otherwise use whichever is available
  return app || window || bundleId || 'App';
}

/**
 * Base class for Desktop automation tools providing common functionality
 */
export abstract class BaseDesktopTool extends BaseTool implements DesktopTool {
  private screenVisionService?: ScreenVisionService;
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get description(): string;
  abstract get categories(): string[];
  abstract get providerId(): string;
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  /**
   * Default autoExecute setting - false for desktop tools (require user approval)
   */
  get autoExecute(): boolean {
    return false;
  }

  constructor(protected desktopService: DesktopService) {
    super();
  }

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

  /**
   * Capture a screenshot for the provided application bundle ID and persist it for the session.
   * Returns metadata about the captured asset when successful.
   */
  protected async captureApplicationScreenshot(
    bundleId: string,
    context?: ToolExecutionContext,
    options?: {
      appName?: string;
      filename?: string;
      format?: 'webp' | 'png' | 'jpg';
      generateVision?: boolean;
      deferVision?: boolean;
      allowFocus?: boolean;
    }
  ): Promise<{
    outputPath: string;
    filename: string;
    format: 'webp' | 'png' | 'jpg';
    windowTitle: string;
    appName: string;
    bundleId: string;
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
    vision?: ScreenVisionAttachment | null;
  } | null> {
    try {
      const format: 'webp' | 'png' | 'jpg' = options?.format ?? 'webp';
      const appName = options?.appName ?? (await this.getAppNameFromBundleId(bundleId));
      const windows = await this.desktopService.getWindows(bundleId);
      const targetWindow = windows[0];

      if (!targetWindow) {
        console.warn(`⚠️ [DesktopTool] No visible window found for ${bundleId}`);
        return null;
      }

      const capture = await this.captureWindowScreenshot(targetWindow, context, {
        appName,
        bundleId,
        filename: options?.filename,
        format,
        recordLatest: true,
        generateVision: options?.generateVision,
        allowFocus: options?.allowFocus,
      });

      return capture;
    } catch (error) {
      console.warn(`⚠️ [DesktopTool] Failed to capture screenshot for ${bundleId}:`, error);
      return null;
    }
  }

  /**
   * Capture a screenshot for a specific desktop window.
   */
  protected async captureWindowScreenshot(
    window: DesktopWindow,
    context?: ToolExecutionContext,
    options?: {
      appName?: string;
      bundleId?: string;
      filename?: string;
      format?: 'webp' | 'png' | 'jpg';
      recordLatest?: boolean;
      sessionDirs?: SessionDirectoryInfo | null;
      dimensions?: { width?: number; height?: number };
      quality?: number;
      generateVision?: boolean;
      deferVision?: boolean;
      allowFocus?: boolean;
    }
  ): Promise<{
    outputPath: string;
    filename: string;
    format: 'webp' | 'png' | 'jpg';
    windowTitle: string;
    appName: string;
    bundleId: string;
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
    vision?: ScreenVisionAttachment | null;
  }> {
    const format: 'webp' | 'png' | 'jpg' = options?.format ?? 'webp';
    const bundleId = options?.bundleId ?? window.bundleId;
    const appName = options?.appName ?? window.ownerName ?? bundleId;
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
      this.sanitizePathSegment(options?.bundleId || window.bundleId || 'unknown-app') ||
      'unknown-app';
    const windowSegment =
      this.sanitizePathSegment(window.id ? `window-${window.id}` : 'window-unknown') ||
      'window-unknown';
    const timestampSegment = this.generateTimestampedFolderName('capture');
    const assetPathSegments = ['apps', bundleSegment, windowSegment, timestampSegment];
    const artifactPath = path.join(sessionDirs.sessionPath, ...assetPathSegments);
    await fs.promises.mkdir(artifactPath, { recursive: true });
    const outputPath = path.join(artifactPath, path.basename(filename));

    // Use DesktopCapturerService instead of screencapture command
    // This works for all apps including those that block screencapture (like Blender)
    if (!this.desktopService.desktopCapturerService) {
      throw new Error('DesktopCapturerService not available');
    }

    // Optimize: Check for existence of the window first to avoid expensive capture if it's gone
    // But we just enumerated, so it should be there.

    if (!allowFocus) {
      const numericWindowId =
        typeof window.id === 'number' && Number.isFinite(window.id)
          ? window.id
          : typeof window.numericId === 'number' && Number.isFinite(window.numericId)
            ? window.numericId
            : null;
      let isFrontmost = window.isFrontmost;
      if (isFrontmost !== true && Number.isFinite(numericWindowId) && bundleId) {
        try {
          const latest = await this.desktopService.getWindowById(Number(numericWindowId), bundleId);
          if (latest && typeof latest.isFrontmost === 'boolean') {
            isFrontmost = latest.isFrontmost;
          }
        } catch (lookupError) {
          console.warn('⚠️ [DesktopTool] Unable to refresh window focus state:', lookupError);
        }
      }
      if (isFrontmost !== true) {
        throw new Error(
          'Bring the target window to the foreground before capturing. Only App View may auto-focus windows.'
        );
      }
    }

    const captureStart = performance.now();
    await this.desktopService.desktopCapturerService.captureWindowScreenshot(
      {
        id: `window:${window.id}:0`,
        numericId: window.numericId ?? window.id,
        title: window.title,
        appName: window.ownerName,
        bundleId: window.bundleId,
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
    console.log(
      `[Perf] Native window capture took ${(performance.now() - captureStart).toFixed(2)}ms`
    );

    const screenshotPath = await this.persistScreenshotAsset(
      outputPath,
      path.basename(filename),
      context,
      {
        appName,
        bundleId,
        appBundleId: bundleId,
        windowTitle: window.title,
      },
      sessionDirs,
      assetPathSegments
    );

    if (!screenshotPath) {
      throw new Error('Failed to persist screenshot asset for session.');
    }

    if (options?.recordLatest) {
      await this.recordLatestScreenshotMetadata(context, {
        appName,
        bundleId,
        appBundleId: bundleId,
        windowTitle: window.title,
        screenshotPath,
        timestamp: new Date().toISOString(),
      });
    }

    const streamLabel = formatAppStreamLabel(appName, window.title, bundleId);

    await this.publishScreenshotFrame({
      context,
      bundleId,
      hostPath: screenshotPath,
      label: streamLabel,
      metadata: {
        toolId: this.id,
        appName,
        windowTitle: window.title,
        windowId: window.id,
      },
    });

    const shouldGenerateVision = options?.generateVision !== false; // Default to true
    const vision = shouldGenerateVision
      ? await this.generateVisionIndex(
          {
            screenshotPath,
            artifactPath,
            metadata: {
              bundleId,
              windowId: window.id,
              appName,
            },
          },
          { defer: options?.deferVision === true }
        )
      : null;

    return {
      outputPath,
      filename,
      format,
      windowTitle: window.title,
      appName,
      bundleId,
      windowId: window.id,
      bounds: { ...window.bounds },
      isFrontmost: window.isFrontmost,
      screenshotPath,
      artifactPath,
      screenshotSessionAssetUri: this.toSessionAssetUri(screenshotPath),
      vision: vision ?? undefined,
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
      generateVision?: boolean;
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
    vision?: ScreenVisionAttachment | null;
  }> {
    if (process.platform !== 'darwin') {
      throw new Error('Display screenshots are currently only supported on macOS');
    }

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

    // Use DesktopCapturerService instead of screencapture command
    // This works for all displays and is more reliable
    if (!this.desktopService.desktopCapturerService) {
      throw new Error('DesktopCapturerService not available');
    }

    await this.desktopService.desktopCapturerService.captureDisplayScreenshot(
      display.id,
      outputPath,
      {
        format: format === 'jpg' ? 'jpeg' : format,
        quality: format === 'webp' ? 85 : format === 'jpg' ? 85 : undefined,
      }
    );

    const screenshotPath = await this.persistScreenshotAsset(
      outputPath,
      path.basename(filename),
      context,
      {
        appName: `Display ${display.id}`,
        bundleId: undefined,
        windowTitle: `Display ${display.id}`,
      },
      sessionDirs,
      assetPathSegments
    );

    if (!screenshotPath) {
      throw new Error('Failed to persist display screenshot for session.');
    }

    if (options?.recordLatest) {
      await this.recordLatestScreenshotMetadata(context, {
        appName: `Display ${display.id}`,
        bundleId: undefined,
        appBundleId: undefined,
        windowTitle: `Display ${display.id}`,
        screenshotPath,
        timestamp: new Date().toISOString(),
      });
    }

    await this.publishScreenshotFrame({
      context,
      displayId: display.id,
      hostPath: screenshotPath,
      label: `Desktop #${display.id}`,
      metadata: {
        toolId: this.id,
        displayBounds: display.bounds,
      },
    });

    const shouldGenerateVision = options?.generateVision !== false; // Default to true
    const vision = shouldGenerateVision
      ? await this.generateVisionIndex({
          screenshotPath,
          artifactPath,
          metadata: {
            displayId: display.id,
            bounds: display.bounds,
          },
        })
      : null;

    return {
      outputPath,
      filename,
      format,
      displayId: display.id,
      bounds: { ...display.bounds },
      screenshotPath,
      artifactPath,
      screenshotSessionAssetUri: this.toSessionAssetUri(screenshotPath),
      vision: vision ?? undefined,
    };
  }

  protected async captureDesktopVisionSnapshots(
    context?: ToolExecutionContext,
    format: 'webp' | 'png' | 'jpg' = 'webp'
  ): Promise<
    Array<{
      displayId: string;
      bounds: { x: number; y: number; width: number; height: number };
      screenshotPath: string;
      screenshotSessionAssetUri?: string;
      vision?: ScreenVisionAttachment | null;
    }>
  > {
    try {
      const displays = await this.desktopService.getDisplays();
      const captures: Array<{
        displayId: string;
        bounds: { x: number; y: number; width: number; height: number };
        screenshotPath: string;
        screenshotSessionAssetUri?: string;
        vision?: ScreenVisionAttachment | null;
      }> = [];

      for (const display of displays) {
        try {
          const capture = await this.captureDisplayScreenshot(display, context, {
            format,
            recordLatest: false,
          });
          captures.push({
            displayId: display.id,
            bounds: { ...capture.bounds },
            screenshotPath: capture.screenshotPath,
            screenshotSessionAssetUri: capture.screenshotSessionAssetUri,
            vision: capture.vision ?? null,
          });
        } catch (error) {
          console.warn('⚠️ [DesktopTool] Failed to capture desktop display for vision:', error);
        }
      }

      return captures;
    } catch (error) {
      console.warn('⚠️ [DesktopTool] Unable to enumerate displays for vision capture:', error);
      return [];
    }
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

      const command = `screencapture -R ${region.x},${region.y},${region.width},${region.height} -x -t png "${outputPath}"`;
      await this.executeCommand(command, { timeoutMs: 6000 });

      const screenshotPath = await this.persistScreenshotAsset(
        outputPath,
        path.basename(filename),
        context,
        {
          appName: 'Menu Bar',
          bundleId: undefined,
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
        label: 'Menu Bar',
        metadata: {
          toolId: this.id,
          region,
          displayId: targetDisplay.id,
        },
      });

      await this.generateVisionIndex({
        screenshotPath,
        artifactPath,
        metadata: {
          region,
          source: 'menu_bar',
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
    metadata?: { appName?: string; bundleId?: string; appBundleId?: string; windowTitle?: string },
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
    bundleId?: string;
    displayId?: number | string;
    label?: string;
    hostPath: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const agentId = options.context?.agentId;
    const sessionId = options.context?.sessionId;
    if (!agentId || !sessionId) {
      return;
    }

    const streamId = deriveDesktopStreamId(sessionId, {
      bundleId: options.bundleId,
      displayId: options.displayId,
      metadata: {
        desktopStreamMode: options.bundleId ? 'app' : 'desktop',
        ...(options.metadata || {}),
      },
    });

    await this.desktopService.publishDesktopFrame({
      agentId,
      sessionId,
      streamId,
      label: options.label,
      hostPath: options.hostPath,
      metadata: {
        ...options.metadata,
        bundleId: options.bundleId,
        displayId: options.displayId,
      },
    });
  }

  private sanitizePathSegment(value: string): string {
    return value
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120);
  }

  protected generateTimestampedFolderName(prefix: string = 'capture'): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `${prefix}-${stamp}`;
  }

  private getVisionService(): ScreenVisionService | null {
    if (this.screenVisionService) {
      return this.screenVisionService;
    }
    try {
      this.screenVisionService = container.resolve(ScreenVisionService);
      return this.screenVisionService;
    } catch (error) {
      console.warn('⚠️ [DesktopTool] ScreenVisionService unavailable:', error);
      return null;
    }
  }

  protected async generateVisionIndex(
    params: {
      screenshotPath: string;
      artifactPath: string;
      metadata?: Record<string, unknown>;
    },
    options?: { defer?: boolean }
  ): Promise<ScreenVisionAttachment | null> {
    const service = this.getVisionService();
    if (!service || !params.screenshotPath || !params.artifactPath) {
      return null;
    }
    const analyze = async (): Promise<ScreenVisionAttachment | null> => {
      try {
        const visionStart = performance.now();
        const result = await service.analyzeScreenshot({
          imagePath: params.screenshotPath,
          outputDir: params.artifactPath,
          metadata: params.metadata,
        });
        console.log(
          `[Perf] Vision analysis (total) took ${(performance.now() - visionStart).toFixed(2)}ms`
        );
        if (!result) {
          return null;
        }
        return {
          indexPath: result.indexPath,
          sessionAssetUri: this.toSessionAssetUri(result.indexPath),
          payload: result.payload,
        };
      } catch (error) {
        console.warn('⚠️ [DesktopTool] Vision analysis failed:', error);
        return null;
      }
    };

    if (!options?.defer) {
      return await analyze();
    }

    const placeholderPayload: ScreenVisionPayload = {
      version: 1,
      generatedAt: new Date().toISOString(),
      imagePath: params.screenshotPath,
      imageSize: { width: 0, height: 0 },
      elements: [],
      analysisSummary: {
        status: 'pending',
        notes: ['Vision analysis running in the background. Refresh index.json for updates.'],
      },
      metadata: params.metadata,
    };
    const placeholderPath = path.join(params.artifactPath, 'index.json');
    try {
      await fs.promises.writeFile(
        placeholderPath,
        JSON.stringify(placeholderPayload, null, 2),
        'utf8'
      );
    } catch (error) {
      console.warn(
        '⚠️ [DesktopTool] Failed to write deferred vision placeholder, falling back to synchronous analysis:',
        error
      );
      return await analyze();
    }

    void analyze().catch(error => {
      console.warn('⚠️ [DesktopTool] Deferred vision analysis failed:', error);
    });

    return {
      indexPath: placeholderPath,
      sessionAssetUri: this.toSessionAssetUri(placeholderPath),
      payload: placeholderPayload,
    };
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
   * Execute AppleScript with proper error handling and timeout protection
   */
  protected async executeAppleScript(script: string, timeoutMs: number = 5000): Promise<string> {
    const escapedScript = this.escapeForShell(script);
    const command = `osascript -e ${escapedScript}`;

    try {
      const { stdout } = await execAsync(command, { timeout: timeoutMs });
      return stdout.trim();
    } catch (error: any) {
      if (error?.timedOut || error?.signal === 'SIGTERM' || error?.killed) {
        throw new Error(
          `AppleScript execution timed out after ${timeoutMs}ms. The target app may be unresponsive.`
        );
      }

      const message = typeof error?.message === 'string' ? error.message : String(error);
      throw new Error(this.parseAppleScriptError(message));
    }
  }

  /**
   * Escape script content for shell execution
   */
  protected escapeForShell(script: string): string {
    return `'${script.replace(/'/g, "'\"'\"'")}'`;
  }

  /**
   * Escape string for use in AppleScript
   */
  protected escapeAppleScriptString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  /**
   * Parse AppleScript error messages to user-friendly text
   */
  protected parseAppleScriptError(error: string): string {
    const errorPatterns = [
      {
        pattern: /Permission denied/i,
        message: ERROR_MESSAGES.PERMISSION_DENIED,
      },
      {
        pattern: /Application isn't running/i,
        message: 'The target application is not running',
      },
      {
        pattern: /User canceled/i,
        message: 'Operation was canceled by the user',
      },
    ];

    for (const { pattern, message } of errorPatterns) {
      if (pattern.test(error)) {
        return message;
      }
    }

    return `AppleScript error: ${error}`;
  }

  /**
   * Check if running on macOS
   */
  protected checkMacOS(): void {
    this.desktopService.checkMacOS();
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
   */
  protected formatSuccessResult(
    message: string,
    data?: any,
    metadata?: Record<string, unknown>
  ): CallToolResult {
    const metaPayload: Record<string, unknown> = metadata ? { ...metadata } : {};
    if (data !== undefined) {
      metaPayload.data = data;
    }

    return {
      content: [
        {
          type: 'text',
          text: message,
        },
      ],
      isError: false,
      metadata: metadata ? { ...metadata } : undefined,
      _meta: Object.keys(metaPayload).length > 0 ? metaPayload : undefined,
    };
  }

  /**
   * Format an error result for tool output
   */
  protected formatErrorResult(error: string, details?: any): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: `❌ **Error**: ${error}`,
        },
      ],
      isError: true,
      _meta: details ? { error: details } : undefined,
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
  protected async saveFrontmostApp(): Promise<string> {
    try {
      const script = `tell application "System Events" to get bundle identifier of first process whose frontmost is true`;
      const bundleId = await this.executeAppleScript(script);
      return bundleId;
    } catch (error: any) {
      console.warn(`⚠️ [Focus Preservation] Could not save frontmost app:`, error.message);
      return ''; // Return empty string if we can't determine frontmost app
    }
  }

  /**
   * Retrieve the current frontmost application's bundle identifier without modifying focus.
   */
  protected async getFrontmostBundleId(): Promise<string | undefined> {
    const bundleId = await this.saveFrontmostApp();
    return bundleId || undefined;
  }

  /**
   * Restore focus to a specific app by bundle ID
   * Used to return focus to user's previous app after automation
   */
  protected async restoreFrontmostApp(bundleId: string): Promise<void> {
    if (!bundleId) {
      return; // Nothing to restore
    }

    try {
      const script = `tell application "System Events" to set frontmost of first process whose bundle identifier is "${bundleId}" to true`;
      await this.executeAppleScript(script);
      verboseLog(`✅ [Focus Preservation] Restored focus to ${bundleId}`);
    } catch (error: any) {
      console.warn(
        `⚠️ [Focus Preservation] Could not restore focus to ${bundleId}:`,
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
    verboseLog(`🔄 [Focus Preservation] Previous app: ${previousApp || 'none'}`);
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
          verboseLog(`🔄 [Focus Preservation] Restoring focus to: ${previousApp}`);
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
            `❌ [Focus Preservation] Failed to restore focus to ${previousApp}:`,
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
  protected async getAppNameFromBundleId(bundleId: string): Promise<string> {
    try {
      const script = `tell application id "${bundleId}" to get name`;
      const appName = await this.executeAppleScript(script);
      return appName;
    } catch (error: any) {
      // If we can't get the name, return the bundle ID
      console.warn(`⚠️ Could not get app name for ${bundleId}:`, error.message);
      return bundleId;
    }
  }

  /**
   * Capture an app frame after a tool action (click, type, scroll, etc.)
   * Consolidates the common pattern of deriving stream ID and calling captureAppFrame.
   * This is a fire-and-forget operation - errors are logged but don't affect the tool result.
   */
  protected async captureAppFrameAfterAction(
    context: ToolExecutionContext | undefined,
    params: {
      bundleId: string;
      windowId: number;
      appName?: string;
      windowName?: string;
      label?: string;
    }
  ): Promise<void> {
    if (!context?.agentId || !context?.sessionId) {
      return;
    }

    const { bundleId, windowId, appName, windowName, label } = params;
    if (!bundleId || windowId === undefined) {
      return;
    }

    try {
      const streamId = deriveDesktopStreamId(context.sessionId, {
        bundleId,
        windowId,
      });
      await this.desktopService.captureAppFrame({
        agentId: context.agentId,
        sessionId: context.sessionId,
        streamId,
        bundleId,
        windowId,
        appName,
        windowName,
        label,
      });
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
    const marker = `${path.sep}agents${path.sep}`;
    const idx = normalized.indexOf(marker);
    if (idx === -1) {
      return undefined;
    }
    const segments = normalized.slice(idx + marker.length).split(path.sep);
    if (segments.length < 3 || segments[1] !== 'sessions') {
      return undefined;
    }
    const [agentId, , sessionId, ...rest] = segments;
    if (!agentId || !sessionId || rest.length === 0) {
      return undefined;
    }
    const encoded = [agentId, sessionId, ...rest]
      .map(segment => encodeURIComponent(segment))
      .join('/');
    return `/session-assets/${encoded}`;
  }

  /**
   * Resolve a session asset URI (aglit-ai://session/, aglit-session://, or /session-assets/) to local file path
   */
  protected resolveLocalPathFromUri(uri: string | null | undefined): string | undefined {
    if (!uri || typeof uri !== 'string') {
      return undefined;
    }

    let relativePath: string | undefined;

    // Handle both new (aglit-ai://session/) and legacy (aglit-session://) schemes
    if (uri.startsWith('aglit-ai://session/')) {
      relativePath = uri.replace('aglit-ai://session/', '');
    } else if (uri.startsWith('aglit-session://')) {
      relativePath = uri.replace('aglit-session://', '');
    } else if (uri.startsWith('/session-assets/')) {
      relativePath = uri.replace('/session-assets/', '');
    } else {
      return undefined;
    }

    if (!relativePath) {
      return undefined;
    }

    // Decode URI components and build path
    const segments = relativePath.split('/').map(s => decodeURIComponent(s));
    if (segments.length < 3) {
      return undefined;
    }

    // Path format: agentId/sessionId/...rest
    const [agentId, sessionId, ...rest] = segments;
    if (!agentId || !sessionId || rest.length === 0) {
      return undefined;
    }

    // Build local path: ~/.aglit-ai/agents/{agentId}/sessions/{sessionId}/{...rest}
    const localPath = path.join(
      os.homedir(),
      '.aglit-ai',
      'agents',
      agentId,
      'sessions',
      sessionId,
      ...rest
    );

    return localPath;
  }
}
