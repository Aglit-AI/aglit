import { bindChatResourceCleanup, unbindChatResourceCleanup } from './chat-resource-cleanup';
import { trackChatResource } from './chat-resource-registry';
import { DesktopSystemPromptController, type SystemPromptScope, type SystemPromptCredential } from './desktop/desktop-system-prompt-controller';
import { selectFrontmostDesktopWindow } from './desktop-frontmost-window';
import { exec, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash, randomUUID } from 'node:crypto';
import { parseNativeWindowReference, type VisualFrame, type LiveStreamController, type WindowIdentitySeed } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { promisify } from 'util';
import {
  isSessionActive,
  shouldCaptureSessionLiveStreams,
} from '../chat/chat-orchestrator-service';
import { StreamStateRepository } from '../../runtime/desktop-streams';
import { ERROR_MESSAGES } from '../tool/first-party-providers/desktop/constants';
import {
  IDesktopAutomation,
  AutomationMethod,
  KeyModifierState,
} from '../tool/first-party-providers/desktop/platforms/IDesktopAutomation';
import { LinuxDesktopAutomation } from '../tool/first-party-providers/desktop/platforms/linux/LinuxDesktopAutomation';
import { MacOSDesktopAutomation } from '../tool/first-party-providers/desktop/platforms/macos/MacOSDesktopAutomation';
import { WindowsDesktopAutomation } from '../tool/first-party-providers/desktop/platforms/windows/WindowsDesktopAutomation';
import {
  AccessibilityTreeRequest,
  AccessibilityTreeResponse,
  ClickActionType,
  ClickType,
  CoordinateValidation,
  DesktopApplicationLaunchOptions,
  DesktopApplicationLaunchResult,
  DesktopSessionRecord,
  DesktopWindow,
  DisplayInfo,
  MenuItemNode,
  MenuSelectionRequest,
  MenuStructureRequest,
  RecordingState,
  RunningApplicationInfo,
} from '../tool/first-party-providers/desktop/types';
import { WindowRecordingService } from './window/window-recording-service';
import { FileStorageManager } from './file-storage-manager';
import {
  WindowManagementService,
  listRunningApplications as listWindowRunningApplications,
} from './window';
import { SCREEN_CAPTURE_WINDOW_NOT_FOUND_CODE } from './screen-capture-kit-worker';
import { PathManager } from '../../utils/path-manager';
import { getSessionIdFromContext } from '../../utils/logging-context';

const recordingRegistryKey = '__AGLIT_DESKTOP_RECORDINGS__';
const sharedRecordingRegistry: Map<string, RecordingState> =
  (globalThis as any)[recordingRegistryKey] ?? new Map<string, RecordingState>();
if (!(globalThis as any)[recordingRegistryKey]) {
  (globalThis as any)[recordingRegistryKey] = sharedRecordingRegistry;
}

type HmrDisposableDesktopService = {
  disposeForHmr: () => void;
};
const desktopServiceRegistry = globalThis as typeof globalThis & {
  __AGLIT_DESKTOP_SERVICE_INSTANCES__?: Set<HmrDisposableDesktopService>;
};
const desktopServiceInstances =
  desktopServiceRegistry.__AGLIT_DESKTOP_SERVICE_INSTANCES__ ??
  new Set<HmrDisposableDesktopService>();
desktopServiceRegistry.__AGLIT_DESKTOP_SERVICE_INSTANCES__ = desktopServiceInstances;

/** Dispose every live instance, including service graphs orphaned by earlier HMR reloads. */
export function disposeAllDesktopServiceInstances(): void {
  for (const service of Array.from(desktopServiceInstances)) {
    service.disposeForHmr();
  }
}

const DEVICE_LATEST_FRAME_EMPLOYEE_ID = 'root-agent';
const DEVICE_LATEST_FRAME_SESSION_ID = 'device-latest-frame';
const DEVICE_LATEST_FRAME_RELATIVE_PATH = ['desktop', 'latest.png'];
const DEVICE_LATEST_FRAME_METADATA_RELATIVE_PATH = ['desktop', 'latest.json'];

type PersistedRecordingState = {
  sessionId: string;
  employeeId?: string;
  pid: number;
  outputPath: string;
  startTime: number;
  display?: number;
  platform: NodeJS.Platform;
  audio?: RecordingState['audio'];
};

const stopRecordingProcess = async (recording: RecordingState | number): Promise<void> => {
  const pid = typeof recording === 'number' ? recording : recording.pid;
  const processHandle = typeof recording === 'number' ? undefined : recording.process;
  const waitForExit = async (timeoutMs: number): Promise<boolean> => {
    if (!processHandle) {
      await new Promise(resolve => setTimeout(resolve, timeoutMs));
      return false;
    }
    return await Promise.race([
      new Promise<boolean>(resolve => {
        processHandle.once('exit', () => resolve(true));
        processHandle.once('close', () => resolve(true));
      }),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs)),
    ]);
  };

  // Prefer a stdin-based stop when available (ffmpeg on Windows, screencapture on macOS).
  // This is more reliable than signals on some platforms/versions.
  if ((process.platform === 'win32' || process.platform === 'darwin') && processHandle?.stdin) {
    try {
      // ffmpeg expects 'q'. On macOS screencapture -v behaves more reliably when stdin is closed
      // after a newline rather than leaving a detached pipe open.
      if (process.platform === 'darwin') {
        processHandle.stdin.end('\n');
      } else {
        processHandle.stdin.write('q');
      }
      verboseLog(`⏹️  [DesktopService] Sent stdin stop to recording process PID ${pid}`);
      const exited = await waitForExit(process.platform === 'darwin' ? 2500 : 5000);
      if (exited) {
        return;
      }
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to stop recording via stdin PID ${pid}:`, error);
    }
  }

  try {
    process.kill(pid, 'SIGINT');
    verboseLog(`⏹️  [DesktopService] Sent stop signal to recording process ${pid}`);
    await waitForExit(3000);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err && err.code === 'ESRCH') {
      console.warn(
        `⚠️ [DesktopService] Recording process ${pid} already exited before stop signal.`
      );
      return;
    }
    console.error(`❌ [DesktopService] Failed to stop recording process ${pid}:`, error);
    throw error;
  }
};

export const stopRecordingForSessionFromRegistry = async (sessionId: string): Promise<boolean> => {
  const recording = sharedRecordingRegistry.get(sessionId);
  if (!recording) {
    return false;
  }
  await stopRecordingProcess(recording);
  sharedRecordingRegistry.delete(sessionId);
  verboseLog(`🗑️  [DesktopService] Removed recording for session ${sessionId}`);
  return true;
};

export const stopRecordingForSessionFromRegistrySync = (sessionId: string): boolean => {
  const recording = sharedRecordingRegistry.get(sessionId);
  if (!recording) {
    return false;
  }
  try {
    if (process.platform === 'win32' && recording.process?.stdin) {
      recording.process.stdin.write('q');
      verboseLog(
        `⏹️  [DesktopService] Sent ffmpeg quit signal to recording process ${recording.pid}`
      );
    } else {
      process.kill(recording.pid, 'SIGINT');
      verboseLog(`⏹️  [DesktopService] Sent stop signal to recording process ${recording.pid}`);
    }
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (!err || err.code !== 'ESRCH') {
      console.error(
        `❌ [DesktopService] Failed to stop recording process ${recording.pid}:`,
        error
      );
    }
  }
  sharedRecordingRegistry.delete(sessionId);
  verboseLog(`🗑️  [DesktopService] Removed recording for session ${sessionId}`);
  return true;
};

const execAsync = promisify(exec);

type TerminalAppTarget = 'terminal' | 'iterm2';
const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const toFiniteNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const normalizeDisplayBounds = (
  value: unknown
): { x?: number; y?: number; width: number; height: number } | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const width = toFiniteNumber(record.width);
  const height = toFiniteNumber(record.height);
  if (width === undefined || height === undefined) {
    return undefined;
  }
  return {
    width,
    height,
    x: toFiniteNumber(record.x),
    y: toFiniteNumber(record.y),
  };
};

const automationHasMethod = <K extends keyof IDesktopAutomation>(
  automation: IDesktopAutomation,
  method: K
): automation is IDesktopAutomation & Required<Pick<IDesktopAutomation, K>> => {
  return typeof automation[method] === 'function';
};

type DesktopKey = 'escape';
export type DesktopKeyAction = 'press' | 'down' | 'up';

const DESKTOP_KEY_CODE_MAP: Record<DesktopKey, Partial<Record<AutomationMethod, number>>> = {
  escape: {
    applescript: 53,
    win32: 0x1b,
  },
};

const escapeAppleScriptLiteral = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

const DEFAULT_KEY_HOLD_MS = 120;

export type DesktopStreamCaptureTarget =
  | { type: 'display'; displayId: number | string }
  | {
      type: 'app';
      appId: string;
      windowId: number | string;
      tabId?: string;
      tabName?: string;
      appName?: string;
      windowName?: string;
      cachedWindowInfo?: {
        numericId: number | string;
        bounds?: { x?: number; y?: number; width: number; height: number };
        appName?: string;
        windowName?: string;
        appIcon?: string | null;
        isOnScreen?: boolean;
        lastUpdated?: number;
      };
    };

type StreamTransportMode = 'frames' | 'webrtc';
type VisualDesktopStreamType = 'desktop' | 'app' | 'browser';

/**
 * Derive minimal stream identity fields from capture target.
 * Full app/window names are hydrated by the live stream controller.
 */
const deriveStreamIdentity = async (
  target: DesktopStreamCaptureTarget | undefined,
  streamType: VisualDesktopStreamType,
  label: string | undefined,
  options?: { windowManager?: WindowManagementService | null }
): Promise<WindowIdentitySeed> => {
  const windowManager = options?.windowManager ?? null;
  const fallbackLabel = label?.trim();

  if (!target) {
    const defaultName =
      fallbackLabel ??
      (streamType === 'app'
        ? 'Application'
        : streamType === 'browser'
          ? 'Browser'
          : streamType === 'desktop'
            ? 'Desktop'
            : 'Stream');
    console.warn(
      `⚠️ [DesktopService] deriveStreamIdentity: No target provided for streamType=${streamType}, using fallback. label=${fallbackLabel ?? 'none'}`
    );
    return {
      appId: streamType === 'app' ? 'unknown-app' : 'desktop',
      windowId: 'unknown',
      appName: streamType === 'app' ? defaultName : 'Desktop',
      windowName: defaultName,
    };
  }

  if (target.type === 'display') {
    const parsedDisplay =
      typeof target.displayId === 'number'
        ? target.displayId
        : Number.parseInt(String(target.displayId), 10);
    const displayNum = Number.isFinite(parsedDisplay) ? parsedDisplay : 1;
    const displayLabel = fallbackLabel ?? `Display #${displayNum}`;
    return {
      appId: 'desktop',
      windowId: `display:${displayNum}`,
      appName: os.hostname().replace(/\.(local|localdomain|lan|home)$/i, ''),
      windowName: displayLabel,
      desktopPlatform: process.platform,
    };
  }

  const baseIdentity: WindowIdentitySeed = {
    appId: target.appId,
    windowId: String(target.windowId),
    ...(target.tabId ? { tabId: target.tabId } : {}),
    ...(target.tabName ? { tabName: target.tabName } : {}),
  };

  if (typeof target.cachedWindowInfo?.appIcon !== 'undefined') {
    baseIdentity.appIcon = target.cachedWindowInfo.appIcon;
  }

  const candidateAppName = target.cachedWindowInfo?.appName?.trim() ?? target.appName?.trim();
  const candidateWindowName =
    target.cachedWindowInfo?.windowName?.trim() ??
    target.windowName?.trim() ??
    fallbackLabel ??
    candidateAppName;

  if (windowManager) {
    try {
      const hydrated = await windowManager.getWindowIdentity(target.windowId);
      if (hydrated) {
        return {
          appId: hydrated.appId || baseIdentity.appId,
          windowId: hydrated.windowId || baseIdentity.windowId,
          tabId: hydrated.tabId ?? baseIdentity.tabId,
          tabName: hydrated.tabName ?? baseIdentity.tabName,
          appName: hydrated.appName ?? candidateAppName,
          windowName:
            hydrated.windowName ??
            candidateWindowName ??
            hydrated.appName ??
            candidateAppName ??
            'Window',
        };
      }
    } catch (error) {
      console.warn(
        '⚠️ [DesktopService] Failed to hydrate window identity via WindowManagementService:',
        error
      );
    }
  }

  return {
    ...baseIdentity,
    appName: candidateAppName ?? 'Application',
    windowName: candidateWindowName ?? candidateAppName ?? 'Window',
  };
};

/**
 * Desktop Service - Manages desktop automation state and utilities
 * Uses platform-specific automation implementations via the IDesktopAutomation interface
 */
@singleton()
export class DesktopService {
  private readonly systemPrompts = new DesktopSystemPromptController(this);
  private recordings: Map<string, RecordingState> = sharedRecordingRegistry;
  private persistedRecordings = new Map<string, PersistedRecordingState>();
  private readonly activeDesktopStreams = new Set<string>();
  private static readonly STREAM_CAPTURE_INTERVAL_MS = 2000;
  private static readonly MIN_FRAME_CAPTURE_INTERVAL_MS = 2000;
  private static readonly INTERACTIVE_WEBRTC_THUMBNAIL_CAPTURE_INTERVAL_MS = 30000;
  private static readonly MAX_PERSISTED_LIVE_STREAM_FRAMES = 180;
  private static readonly RECORDING_CAPTURE_INTERVAL_MS = (() => {
    const parsed = Number(process.env.AGLIT_RECORDING_CAPTURE_INTERVAL_MS);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed >= 100) {
      return parsed;
    }
    return 300;
  })();
  private static readonly STREAM_INACTIVITY_TIMEOUT_MS = (() => {
    const parsed = Number(process.env.AGLIT_DESKTOP_STREAM_INACTIVITY_MS);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed >= 5000) {
      return parsed;
    }
    return 30000;
  })();
  private static readonly WINDOW_METADATA_REFRESH_INTERVAL_MS = 10000;
  private static readonly STALE_RECORDING_STOP_MS = 2 * 60 * 60 * 1000;
  private static readonly ORPHAN_SCREENRECORDING_PURGE_MS = 24 * 60 * 60 * 1000;
  private static readonly SCREENRECORDING_MATCH_WINDOW_MS = 10 * 60 * 1000;
  private static readonly RECORDING_LIVENESS_SWEEP_MS = 5000;
  private static readonly DEVICE_THUMBNAIL_CAPTURE_INTERVAL_MS = (() => {
    const parsed = Number(process.env.AGLIT_DEVICE_THUMBNAIL_CAPTURE_INTERVAL_MS);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed >= 30000) {
      return parsed;
    }
    return 2 * 60 * 1000;
  })();
  private readonly desktopStreamCaptureTargets = new Map<string, DesktopStreamCaptureTarget>();
  private readonly desktopStreamLabels = new Map<string, string>();
  private readonly desktopStreamCaptureLoopHandles = new Map<string, NodeJS.Timeout | null>();
  private readonly desktopStreamCaptureLoopTokens = new Map<string, number>();
  private readonly streamLastActivity = new Map<string, number>();
  private readonly pausedDesktopStreams = new Set<string>();
  private readonly alwaysOnDesktopStreams = new Set<string>();
  private readonly desktopStreamTransportModes = new Map<string, StreamTransportMode>();
  private readonly stoppingDesktopStreams = new Set<string>();
  // Streams in interactive mode (bypass session-active checks for user interaction)
  private readonly interactiveStreams = new Set<string>();
  private readonly interactiveStartInFlight = new Map<
    string,
    Promise<{ success: boolean; message?: string }>
  >();
  // Per-stream capture interval override (key: streamKey, value: intervalMs)
  private readonly streamCaptureIntervals = new Map<string, number>();
  private readonly captureCache = new Map<
    string,
    {
      buffer: Buffer;
      metadata: Record<string, unknown>;
      format: 'webp' | 'jpeg' | 'png';
      timestamp: number;
    }
  >();
  private static readonly MAX_CAPTURE_CACHE_ENTRIES = 8;
  private static readonly MAX_CONSECUTIVE_CAPTURE_ERRORS = 3;
  private automation: IDesktopAutomation;
  private sessionHistory: Map<string, Map<string, DesktopSessionRecord>> = new Map(); // employeeId -> Map<sessionId, record>
  private storageManager: FileStorageManager;
  public desktopCapturerService: WindowRecordingService | null = null;
  private liveStreamStateService: StreamStateRepository | null = null;
  private readonly liveStreamControllerService: LiveStreamController | null;
  private readonly windowManagementService: WindowManagementService | null;
  private displayInfoCache: { displays: DisplayInfo[]; expiresAt: number } | null = null;
  private readonly streamErrorCounts = new Map<string, number>();
  private recordingLivenessSweepHandle: NodeJS.Timeout | null = null;
  private deviceThumbnailCaptureHandle: NodeJS.Timeout | null = null;
  private deviceThumbnailInitialCaptureHandle: NodeJS.Timeout | null = null;
  private deviceThumbnailCaptureInFlight = false;
  private thumbnailFailures = 0;
  private thumbnailRetryAt = 0;
  private disposedForHmr = false;

  private getCaptureIntervalMs(
    key: string,
    streamTransport: StreamTransportMode | undefined
  ): number {
    const requestedIntervalMs =
      this.streamCaptureIntervals.get(key) ?? DesktopService.STREAM_CAPTURE_INTERVAL_MS;
    // WebRTC streams should not normally run the frame loop at all. Keep this
    // defensive interval cold for stale pre-existing loops during hot reload.
    if (streamTransport === 'webrtc' && this.interactiveStreams.has(key)) {
      return Math.max(
        DesktopService.INTERACTIVE_WEBRTC_THUMBNAIL_CAPTURE_INTERVAL_MS,
        requestedIntervalMs
      );
    }

    return Math.max(DesktopService.MIN_FRAME_CAPTURE_INTERVAL_MS, requestedIntervalMs);
  }

  constructor(
    @inject('StorageManager') storageManager: FileStorageManager = new FileStorageManager(),
    @inject('LiveStreamControllerService')
    liveStreamControllerService?: LiveStreamController,
    @inject(WindowRecordingService) desktopCapturerService?: WindowRecordingService,
    @inject(StreamStateRepository) liveStreamStateService?: StreamStateRepository,
    @inject(WindowManagementService) windowManagementService?: WindowManagementService,
    @inject('DesktopServiceBackgroundWork', { isOptional: true }) backgroundWork: boolean = true
  ) {
    desktopServiceInstances.add(this);
    this.storageManager = storageManager;
    this.desktopCapturerService =
      desktopCapturerService ??
      (container.isRegistered(WindowRecordingService)
        ? container.resolve(WindowRecordingService)
        : null);
    this.liveStreamStateService =
      liveStreamStateService ??
      (container.isRegistered(StreamStateRepository)
        ? container.resolve(StreamStateRepository)
        : null);
    this.liveStreamControllerService = liveStreamControllerService ?? null;
    this.windowManagementService =
      windowManagementService ??
      (container.isRegistered(WindowManagementService)
        ? container.resolve(WindowManagementService)
        : null);
    // Factory pattern: create platform-specific automation implementation
    this.automation = this.createPlatformAutomation();
    verboseLog(
      `🖥️  [DesktopService] Initialized with ${this.automation.getAutomationMethod()} automation`
    );
    if (backgroundWork) {
      void this.reconcilePersistedRecordingsOnStartup();
      void this.cleanupStaleMacScreenRecordingArtifacts();
      this.startRecordingLivenessSweep();
      this.startDeviceThumbnailCaptureLoop();
    }
  }

  private getRecordingRegistryPath(): string {
    return path.join(
      this.storageManager.userDataPath,
      'desktop-recordings',
      'active-recordings.json'
    );
  }

  private async loadPersistedRecordings(): Promise<Map<string, PersistedRecordingState>> {
    const registryPath = this.getRecordingRegistryPath();
    try {
      if (!fs.existsSync(registryPath)) {
        return new Map();
      }
      const raw = await fs.promises.readFile(registryPath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedRecordingState[];
      const entries = Array.isArray(parsed) ? parsed : [];
      return new Map(entries.map(entry => [entry.sessionId, entry]));
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to load persisted recordings:', error);
      return new Map();
    }
  }

  private async savePersistedRecordings(): Promise<void> {
    const registryPath = this.getRecordingRegistryPath();
    const registryDir = path.dirname(registryPath);
    const payload = JSON.stringify(Array.from(this.persistedRecordings.values()), null, 2);
    const tempPath = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.promises.mkdir(registryDir, { recursive: true });
      await fs.promises.writeFile(tempPath, payload, 'utf8');
      await fs.promises.rename(tempPath, registryPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'EXDEV') {
        try {
          await fs.promises.mkdir(registryDir, { recursive: true });
          await fs.promises.writeFile(registryPath, payload, 'utf8');
          await fs.promises.rm(tempPath, { force: true });
          return;
        } catch (fallbackError) {
          console.warn(
            '⚠️ [DesktopService] Failed to save persisted recordings after fallback write:',
            fallbackError
          );
          return;
        }
      }
      console.warn('⚠️ [DesktopService] Failed to save persisted recordings:', error);
    }
  }

  async persistActiveRecording(recording: RecordingState): Promise<void> {
    const persisted: PersistedRecordingState = {
      sessionId: recording.sessionId,
      employeeId: recording.employeeId,
      pid: recording.pid,
      outputPath: recording.outputPath,
      startTime: recording.startTime,
      display: recording.display,
      platform: process.platform,
      audio: recording.audio,
    };
    this.persistedRecordings.set(recording.sessionId, persisted);
    await this.savePersistedRecordings();
  }

  async clearPersistedRecording(sessionId: string): Promise<void> {
    if (!this.persistedRecordings.delete(sessionId)) {
      return;
    }
    await this.savePersistedRecordings();
  }

  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private async listActiveScreencapturePids(): Promise<Set<number>> {
    if (process.platform !== 'darwin') {
      return new Set();
    }
    try {
      const { stdout } = await execAsync('ps -axo pid=,comm=');
      const pids = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
          const match = line.match(/^(\d+)\s+(.+)$/);
          if (!match) return null;
          const pid = Number.parseInt(match[1], 10);
          const command = match[2]?.trim() ?? '';
          return Number.isFinite(pid) && /\/?screencapture$/.test(command) ? pid : null;
        })
        .filter((value): value is number => value !== null);
      return new Set(pids);
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to enumerate screencapture processes:', error);
      return new Set();
    }
  }

  private startRecordingLivenessSweep(): void {
    if (this.disposedForHmr || this.recordingLivenessSweepHandle) {
      return;
    }

    this.recordingLivenessSweepHandle = setInterval(() => {
      void this.sweepInactiveRecordings();
    }, DesktopService.RECORDING_LIVENESS_SWEEP_MS);
    this.recordingLivenessSweepHandle.unref?.();
  }

  private async sweepInactiveRecordings(): Promise<void> {
    if (this.disposedForHmr) return;

    let changed = false;

    for (const [sessionId, recording] of Array.from(this.recordings.entries())) {
      if (this.isProcessAlive(recording.pid)) {
        continue;
      }
      // Keep the state while the owning task is active. stop_recording can then turn recent
      // session frames into a playable fallback instead of returning "No active recording" when
      // a native recorder exits early (for example, after an OS media-permission failure).
      if (isSessionActive(sessionId)) {
        continue;
      }
      this.recordings.delete(sessionId);
      this.persistedRecordings.delete(sessionId);
      changed = true;
    }

    if (changed) {
      await this.savePersistedRecordings();
    }
  }

  private startDeviceThumbnailCaptureLoop(): void {
    if (this.disposedForHmr || this.deviceThumbnailCaptureHandle) {
      return;
    }
    if (process.platform === 'win32' && process.env.AGLIT_MANAGED_DEVICE === '1') {
      verboseLog(
        '[DesktopService] Skipping managed Windows device thumbnail loop; WebRTC desktop stream capture remains available.'
      );
      return;
    }

    const capture = () => {
      void this.captureLatestDeviceDesktopThumbnail();
    };
    this.deviceThumbnailCaptureHandle = setInterval(
      capture,
      DesktopService.DEVICE_THUMBNAIL_CAPTURE_INTERVAL_MS
    );
    this.deviceThumbnailCaptureHandle.unref?.();
    this.deviceThumbnailInitialCaptureHandle = setTimeout(() => {
      this.deviceThumbnailInitialCaptureHandle = null;
      capture();
    }, 15000);
    this.deviceThumbnailInitialCaptureHandle.unref?.();
  }

  private async captureLatestDeviceDesktopThumbnail(): Promise<void> {
    if (
      this.disposedForHmr ||
      this.deviceThumbnailCaptureInFlight ||
      Date.now() < this.thumbnailRetryAt ||
      !this.desktopCapturerService
    ) {
      return;
    }

    this.deviceThumbnailCaptureInFlight = true;
    try {
      const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
      if (generationId) {
        const supervisor = await this.storageManager.get<{ activeGenerationId?: string }>(
          'deploy', 'runtime-generations'
        );
        // Old runtimes can remain alive to drain native task sessions. They must
        // not each run ambient ScreenCaptureKit/TCC work alongside the active one.
        // A candidate or unavailable supervisor state is not a capture owner.
        if (supervisor?.activeGenerationId !== generationId) return;
      }
      const cachedFramePath = this.storageManager.getFullFilePath([
        'agents', DEVICE_LATEST_FRAME_EMPLOYEE_ID, 'sessions', DEVICE_LATEST_FRAME_SESSION_ID,
        ...DEVICE_LATEST_FRAME_RELATIVE_PATH,
      ]);
      try {
        const cachedFrame = await fs.promises.stat(cachedFramePath);
        // Reuse both recently captured task proof and the previous generation's
        // thumbnail. Restarting the app must not restart the native capture cadence.
        if (Date.now() - cachedFrame.mtimeMs < DesktopService.DEVICE_THUMBNAIL_CAPTURE_INTERVAL_MS) return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const displays = await this.getCachedDisplays();
      const primaryDisplayIndex = displays.findIndex(display => display.primary);
      const selectedDisplayIndex = primaryDisplayIndex >= 0 ? primaryDisplayIndex : 0;
      const primaryDisplay = displays[selectedDisplayIndex];
      if (!primaryDisplay) {
        return;
      }

      const timestamp = Date.now();
      const latestFramePath = this.storageManager.getFullFilePath(
        [
          'agents',
          DEVICE_LATEST_FRAME_EMPLOYEE_ID,
          'sessions',
          DEVICE_LATEST_FRAME_SESSION_ID,
          ...DEVICE_LATEST_FRAME_RELATIVE_PATH,
        ],
        { ensureParent: true }
      );
      const latestMetadataPath = this.storageManager.getFullFilePath(
        [
          'agents',
          DEVICE_LATEST_FRAME_EMPLOYEE_ID,
          'sessions',
          DEVICE_LATEST_FRAME_SESSION_ID,
          ...DEVICE_LATEST_FRAME_METADATA_RELATIVE_PATH,
        ],
        { ensureParent: true }
      );

      const buffer = await this.desktopCapturerService.captureDisplayScreenshotBuffer(
        selectedDisplayIndex + 1,
        {
          format: 'png',
          quality: 100,
          width: 960,
          sessionId: DEVICE_LATEST_FRAME_SESSION_ID,
          // Ambient Mac capture belongs to the same native owner as WebRTC.
          // Electron getSources failures also throttle interactive screenshots.
          nativeOwnerOnly: process.platform === 'darwin',
          allowRetry: false,
        }
      );
      await fs.promises.writeFile(latestFramePath, buffer);
      await fs.promises.writeFile(
        latestMetadataPath,
        JSON.stringify(
          {
            updatedAt: new Date(timestamp).toISOString(),
            source: 'periodic_device_thumbnail',
            displayId: primaryDisplay.id,
            displayBounds: primaryDisplay.bounds,
            latestFramePath: `/session-assets/${encodeURIComponent(
              DEVICE_LATEST_FRAME_EMPLOYEE_ID
            )}/${encodeURIComponent(DEVICE_LATEST_FRAME_SESSION_ID)}/${DEVICE_LATEST_FRAME_RELATIVE_PATH.map(
              segment => encodeURIComponent(segment)
            ).join('/')}`,
          },
          null,
          2
        )
      );
      this.thumbnailFailures = 0;
      this.thumbnailRetryAt = 0;
    } catch (error) {
      // Limit only background refresh. Never delay an explicit capture request.
      this.thumbnailFailures = Math.min(this.thumbnailFailures + 1, 6);
      const retryMs = Math.min(30 * 60_000,
        DesktopService.DEVICE_THUMBNAIL_CAPTURE_INTERVAL_MS * 2 ** this.thumbnailFailures);
      this.thumbnailRetryAt = Date.now() + retryMs;
      console.warn('[DesktopService] Desktop thumbnail unavailable', { retryMs, error });
    } finally {
      this.deviceThumbnailCaptureInFlight = false;
    }
  }

  private getMacScreenRecordingArtifactsDir(): string {
    return path.join(
      os.homedir(),
      'Library',
      'Group Containers',
      'group.com.apple.screencapture',
      'ScreenRecordings'
    );
  }

  async reconcilePersistedRecordingsOnStartup(): Promise<void> {
    this.persistedRecordings = await this.loadPersistedRecordings();

    for (const [sessionId, persisted] of Array.from(this.persistedRecordings.entries())) {
      if (persisted.platform !== process.platform) {
        this.persistedRecordings.delete(sessionId);
        continue;
      }

      const isAlive = this.isProcessAlive(persisted.pid);
      if (!isAlive) {
        this.persistedRecordings.delete(sessionId);
        continue;
      }

      try {
        await stopRecordingProcess(persisted.pid);
      } catch (error) {
        console.warn(
          `⚠️ [DesktopService] Failed to stop orphaned persisted recording for session ${sessionId}:`,
          error
        );
      }
      this.persistedRecordings.delete(sessionId);
    }

    await this.savePersistedRecordings();
  }

  async cleanupStaleMacScreenRecordingArtifacts(): Promise<void> {
    if (process.platform !== 'darwin') {
      return;
    }

    const artifactsDir = this.getMacScreenRecordingArtifactsDir();
    if (!fs.existsSync(artifactsDir)) {
      return;
    }

    if (this.persistedRecordings.size === 0) {
      this.persistedRecordings = await this.loadPersistedRecordings();
    }

    const now = Date.now();
    const liveScreencapturePids = await this.listActiveScreencapturePids();
    let entries: fs.Dirent[] = [];
    try {
      entries = await fs.promises.readdir(artifactsDir, { withFileTypes: true });
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to read macOS ScreenRecordings directory:', error);
      return;
    }

    for (const entry of entries) {
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.mov') {
        continue;
      }

      const artifactPath = path.join(artifactsDir, entry.name);
      let stats: fs.Stats;
      try {
        stats = await fs.promises.stat(artifactPath);
      } catch {
        continue;
      }

      const createdAtMs = stats.birthtimeMs || stats.ctimeMs || stats.mtimeMs;
      const ageMs = now - createdAtMs;
      if (ageMs < DesktopService.ORPHAN_SCREENRECORDING_PURGE_MS) {
        continue;
      }

      const hasNearbyPersistedRecording = Array.from(this.persistedRecordings.values()).some(
        recording =>
          Math.abs(recording.startTime - createdAtMs) <=
          DesktopService.SCREENRECORDING_MATCH_WINDOW_MS
      );
      if (hasNearbyPersistedRecording) {
        continue;
      }

      if (liveScreencapturePids.size > 0) {
        const isPotentiallyCurrent =
          now - stats.mtimeMs <= DesktopService.SCREENRECORDING_MATCH_WINDOW_MS;
        if (isPotentiallyCurrent) {
          continue;
        }
      }

      try {
        await fs.promises.unlink(artifactPath);
        console.log(
          `🧹 [DesktopService] Deleted stale macOS screen recording artifact: ${artifactPath} (${stats.size} bytes)`
        );
      } catch (error) {
        console.warn(
          `⚠️ [DesktopService] Failed to delete stale macOS screen recording artifact ${artifactPath}:`,
          error
        );
      }
    }
  }

  private async getCachedDisplays(): Promise<DisplayInfo[]> {
    const now = Date.now();
    if (!this.displayInfoCache || now >= this.displayInfoCache.expiresAt) {
      try {
        const displays = await this.automation.getDisplays();
        this.displayInfoCache = { displays, expiresAt: now + 5000 };
      } catch (error) {
        console.warn('⚠️ [DesktopService] Failed to refresh display cache:', error);
        this.displayInfoCache = { displays: [], expiresAt: now + 1000 };
      }
    }
    return this.displayInfoCache.displays;
  }

  private async resolveDisplayInfo(
    displayId: number | string | undefined
  ): Promise<DisplayInfo | null> {
    if (displayId === undefined || displayId === null) {
      return null;
    }
    const normalized = String(displayId);
    try {
      const displays = await this.getCachedDisplays();
      return displays.find(display => String(display.id) === normalized) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Factory method to create platform-specific automation implementation
   */
  private createPlatformAutomation(): IDesktopAutomation {
    switch (process.platform) {
      case 'darwin':
        return new MacOSDesktopAutomation();
      case 'win32':
        return new WindowsDesktopAutomation();
      case 'linux':
        return new LinuxDesktopAutomation();
      default:
        throw new Error(
          `Unsupported platform: ${process.platform}. Desktop automation is only available on macOS, Windows, and Linux.`
        );
    }
  }

  private getMacAutomation(): MacOSDesktopAutomation | null {
    return this.automation instanceof MacOSDesktopAutomation ? this.automation : null;
  }

  private getDesktopStreamKey(employeeId: string, sessionId: string, streamId: string): string {
    return `${employeeId}:${sessionId}:${streamId}`;
  }

  // Allow external callers (e.g., tools reusing frames) to bump activity
  public touchStreamActivity(employeeId: string, sessionId: string, streamId: string): void {
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);
    this.streamLastActivity.set(key, Date.now());
  }

  public isDesktopStreamActive(employeeId: string, sessionId: string, streamId: string): boolean {
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);
    return this.activeDesktopStreams.has(key) && this.desktopStreamCaptureTargets.has(key);
  }

  private hasDesktopStreamStateForAnyAgent(sessionId: string, streamId: string): boolean {
    const suffix = `:${sessionId}:${streamId}`;
    for (const key of this.activeDesktopStreams) {
      if (key.endsWith(suffix)) {
        return true;
      }
    }
    for (const key of this.desktopStreamCaptureTargets.keys()) {
      if (key.endsWith(suffix)) {
        return true;
      }
    }
    return false;
  }

  private toSessionAssetUri(hostPath: string | null | undefined): string | undefined {
    if (!hostPath) {
      return undefined;
    }
    const normalizedHost = path.resolve(hostPath);
    const userDataRoot = path.resolve(this.storageManager.userDataPath);
    if (!normalizedHost.startsWith(userDataRoot)) {
      return undefined;
    }
    const relative = path.relative(userDataRoot, normalizedHost).split(path.sep).join('/');
    if (!relative) {
      return undefined;
    }

    const match = relative.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/?(.*)$/);
    if (match) {
      const [, employeeId, sessionId, remaining] = match;
      const encodedAgent = encodeURIComponent(employeeId);
      const encodedSession = encodeURIComponent(sessionId);
      const encodedRest = remaining
        ? remaining
            .split('/')
            .map(segment => encodeURIComponent(segment))
            .join('/')
        : '';
      return encodedRest
        ? `/session-assets/sessions/${encodedSession}/${encodedRest}`
        : `/session-assets/sessions/${encodedSession}`;
    }
    return undefined;
  }

  private async persistLatestDeviceDesktopFrame(params: {
    hostPath: string;
    sourceEmployeeId: string;
    sourceSessionId: string;
    sourceStreamId: string;
    sourceFramePath: string;
    timestamp: number;
  }): Promise<void> {
    try {
      const latestFramePath = this.storageManager.getFullFilePath(
        [
          'agents',
          DEVICE_LATEST_FRAME_EMPLOYEE_ID,
          'sessions',
          DEVICE_LATEST_FRAME_SESSION_ID,
          ...DEVICE_LATEST_FRAME_RELATIVE_PATH,
        ],
        { ensureParent: true }
      );
      const latestMetadataPath = this.storageManager.getFullFilePath(
        [
          'agents',
          DEVICE_LATEST_FRAME_EMPLOYEE_ID,
          'sessions',
          DEVICE_LATEST_FRAME_SESSION_ID,
          ...DEVICE_LATEST_FRAME_METADATA_RELATIVE_PATH,
        ],
        { ensureParent: true }
      );
      await fs.promises.copyFile(params.hostPath, latestFramePath);
      await fs.promises.writeFile(
        latestMetadataPath,
        JSON.stringify(
          {
            updatedAt: new Date(params.timestamp).toISOString(),
            sourceEmployeeId: params.sourceEmployeeId,
            sourceSessionId: params.sourceSessionId,
            sourceStreamId: params.sourceStreamId,
            sourceFramePath: params.sourceFramePath,
            latestFramePath: `/session-assets/${encodeURIComponent(
              DEVICE_LATEST_FRAME_EMPLOYEE_ID
            )}/${encodeURIComponent(DEVICE_LATEST_FRAME_SESSION_ID)}/${DEVICE_LATEST_FRAME_RELATIVE_PATH.map(
              segment => encodeURIComponent(segment)
            ).join('/')}`,
          },
          null,
          2
        )
      );
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to persist latest device desktop frame:', error);
    }
  }

  public async ensureDesktopStreamStarted(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    label: string;
    url?: string;
    streamType?: VisualDesktopStreamType;
    captureTarget?: DesktopStreamCaptureTarget;
    alwaysOn?: boolean;
    allowInactiveSession?: boolean;
    startCaptureLoop?: boolean;
  }): Promise<void> {
    if (!this.liveStreamControllerService) {
      return;
    }
    const startedAt = Date.now();

    // Don't start streams for sessions that are no longer active
    if (!params.allowInactiveSession && !isSessionActive(params.sessionId)) {
      verboseLog(
        `⏭️ [DesktopService] Skipping stream start for ${params.streamId} (session not active)`
      );
      return;
    }

    const key = this.getDesktopStreamKey(params.employeeId, params.sessionId, params.streamId);
    const streamType = params.streamType ?? 'desktop';
    if (streamType === 'app' && (params.captureTarget?.type !== 'app' ||
        !parseNativeWindowReference(params.captureTarget.windowId))) {
      throw new Error('App window capture requires an exact native window ID.');
    }
    const shouldStartCaptureLoop = params.startCaptureLoop !== false;
    if (params.alwaysOn) {
      this.alwaysOnDesktopStreams.add(key);
    }

    const wasActive = this.activeDesktopStreams.has(key);
    const previousLabel = this.desktopStreamLabels.get(key);
    const labelChanged = wasActive && previousLabel !== params.label;
    this.desktopStreamLabels.set(key, params.label);

    // Debug logging to track stream creation vs reuse
    console.log(
      `[DesktopService] ensureDesktopStreamStarted: streamId=${params.streamId}, wasActive=${wasActive}, key=${key}`
    );

    if (!wasActive) {
      console.log(`[DesktopService] Starting NEW stream: ${params.streamId} for ${params.label}`);
      this.activeDesktopStreams.add(key);

      if (params.captureTarget?.type === 'app') {
        await this.refreshAppCaptureTargetMetadata(params.captureTarget, { force: true });
      }
      const identity = await deriveStreamIdentity(params.captureTarget, streamType, params.label, {
        windowManager: this.windowManagementService,
      });
      if (!identity?.appId || !identity.windowId) {
        throw new Error(`[DesktopService] Unable to derive stream identity for ${params.streamId}`);
      }

      // Publish event without frame text - the UI will show a loading spinner
      await this.liveStreamControllerService.publishEvent(params.employeeId, params.sessionId, {
        streamId: params.streamId,
        appId: identity.appId,
        windowId: identity.windowId,
        tabId: identity.tabId,
        tabName: identity.tabName,
        appName: identity.appName,
        windowName: identity.windowName,
        appIcon: identity.appIcon,
        timestamp: Date.now(),
        status: 'running',
        sessionId: params.sessionId,
        employeeId: params.employeeId,
      });

      const now = Date.now();
      await this.liveStreamControllerService.persistStreamSnapshot({
        employeeId: params.employeeId,
        sessionId: params.sessionId,
        streamId: params.streamId,
        streamType,
        snapshot: {
          streamId: params.streamId,
          appId: identity.appId,
          windowId: identity.windowId,
          tabId: identity.tabId,
          tabName: identity.tabName,
          appName: identity.appName,
          windowName: identity.windowName,
          appIcon: identity.appIcon,
          timestamp: now,
          updatedAt: now,
          status: 'running',
          // No media - frames array is populated as frames arrive
          frames: [],
          sessionId: params.sessionId,
          employeeId: params.employeeId,
        },
      });
    }

    if (params.captureTarget) {
      const existingTarget = this.desktopStreamCaptureTargets.get(key);
      const hasActiveCapture = this.desktopStreamCaptureLoopHandles.has(key);
      const targetChanged =
        !existingTarget || !this.captureTargetsEqual(existingTarget, params.captureTarget);

      if (params.captureTarget.type === 'app') {
        await this.refreshAppCaptureTargetMetadata(params.captureTarget, {
          force: !wasActive || targetChanged,
        });
      }

      this.desktopStreamCaptureTargets.set(key, params.captureTarget);

      // Update activity timestamp - stream is being used
      this.streamLastActivity.set(key, Date.now());

      if (targetChanged && hasActiveCapture) {
        await this.stopDesktopCaptureForStream(key);
      }

      if (shouldStartCaptureLoop && (!wasActive || targetChanged)) {
        void this.seedStreamFromCache({
          employeeId: params.employeeId,
          sessionId: params.sessionId,
          streamId: params.streamId,
          streamType,
          label: params.label,
          captureTarget: params.captureTarget,
        });
      }

      if (shouldStartCaptureLoop && (targetChanged || !hasActiveCapture)) {
        void this.startDesktopStreamCaptureLoop({
          employeeId: params.employeeId,
          sessionId: params.sessionId,
          streamId: params.streamId,
          streamType,
          label: params.label,
        });
      }
    }

    const owner = {employeeId: params.employeeId, sessionId: params.sessionId};
    const resourceId = JSON.stringify([params.employeeId, params.sessionId, params.streamId]);
    const ownedTarget = this.desktopStreamCaptureTargets.get(key);
    if (ownedTarget) bindChatResourceCleanup('live-stream', resourceId, owner, async () => {
      if (!this.activeDesktopStreams.has(key) || this.desktopStreamCaptureTargets.get(key) !== ownedTarget ||
          this.interactiveStreams.has(key) || this.alwaysOnDesktopStreams.has(key) || this.stoppingDesktopStreams.has(key)) return false;
      await this.stopDesktopStream(params.employeeId, params.sessionId, params.streamId, 'unused_chat', params.label, streamType);
      return !this.activeDesktopStreams.has(key) && !this.desktopStreamCaptureLoopHandles.has(key);
    });

    console.log('[DesktopService] ensureDesktopStreamStarted timing', {
      sessionId: params.sessionId,
      employeeId: params.employeeId,
      streamId: params.streamId,
      streamType,
      captureTargetType: params.captureTarget?.type ?? null,
      wasActive,
      labelChanged,
      shouldStartCaptureLoop,
      hasCaptureTarget: Boolean(params.captureTarget),
      hasActiveCaptureLoop: this.desktopStreamCaptureLoopHandles.has(key),
      totalMs: Date.now() - startedAt,
    });
  }

  public getCaptureTarget(
    employeeId: string,
    sessionId: string,
    streamId: string
  ): DesktopStreamCaptureTarget | undefined {
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);
    return this.desktopStreamCaptureTargets.get(key);
  }

  /**
   * Start the default desktop stream (primary display) for a session if needed.
   */
  public async ensureDefaultDesktopStream(
    employeeId: string,
    sessionId: string,
    options?: { label?: string; alwaysOn?: boolean }
  ): Promise<string | undefined> {
    if (!employeeId || !sessionId) {
      return undefined;
    }

    try {
      const displays = await this.getDisplays();
      const primaryDisplay = displays.find(display => display.primary) ?? displays[0];
      if (!primaryDisplay) {
        verboseLog(
          `⚠️ [DesktopService] No displays detected when starting default stream for ${sessionId}`
        );
        return undefined;
      }

      const windowId = `display-${primaryDisplay.id}`;
      const streamId = windowId;
      const label = options?.label ?? `Desktop (${primaryDisplay.id})`;
      await this.ensureDesktopStreamStarted({
        employeeId,
        sessionId,
        streamId,
        label,
        streamType: 'desktop',
        captureTarget: { type: 'display', displayId: primaryDisplay.id },
        alwaysOn: options?.alwaysOn ?? false,
      });
      return streamId;
    } catch (error) {
      console.warn(
        `⚠️ [DesktopService] Failed to auto-start desktop stream for session ${sessionId}:`,
        error
      );
      return undefined;
    }
  }

  /**
   * Record activity for all desktop/app streams that belong to a session.
   * This is used to keep capture loops alive when the session is busy
   * (user messages, model responses, tool executions, etc.).
   */
  public markSessionActivity(employeeId: string, sessionId: string, reason?: string): void {
    const prefix = `${employeeId}:${sessionId}:`;
    const now = Date.now();
    let updated = false;

    const updateKey = (key: string) => {
      this.streamLastActivity.set(key, now);
      updated = true;
    };

    // Update active streams first
    for (const key of this.activeDesktopStreams) {
      if (key.startsWith(prefix)) {
        updateKey(key);
      }
    }

    // Fallback to capture targets map (covers streams that are starting up)
    if (!updated) {
      for (const key of this.desktopStreamCaptureTargets.keys()) {
        if (key.startsWith(prefix)) {
          updateKey(key);
        }
      }
    }

    if (updated) {
      verboseLog(
        `🔄 [DesktopService] Recorded session activity for ${employeeId}/${sessionId}${
          reason ? ` (${reason})` : ''
        }`
      );
    }
  }

  async publishDesktopFrame(params: {
    employeeId?: string;
    sessionId?: string;
    streamId?: string;
    hostPath: string;
    metadata?: Record<string, unknown>;
    forceFrameBroadcast?: boolean;
  }): Promise<void> {
    if (!this.liveStreamControllerService) {
      return;
    }
    const { employeeId, sessionId, streamId, hostPath, metadata, forceFrameBroadcast } = params;
    if (!employeeId || !sessionId || !streamId) {
      return;
    }
    if (typeof hostPath === 'string' && hostPath.startsWith('data:')) {
      // Low-latency WebRTC mode should not publish/persist inline frame blobs.
      return;
    }

    // Derive identity from metadata - appId for apps, displayId for desktop
    const rawAppId = metadata?.appId as string | undefined;
    const displayId = metadata?.displayId as string | number | undefined;
    const appId = rawAppId || (displayId ? 'desktop' : 'desktop');
    const metadataStreamType =
      metadata?.streamType === 'desktop' ||
      metadata?.streamType === 'app' ||
      metadata?.streamType === 'browser'
        ? metadata.streamType
        : undefined;
    const streamType: VisualDesktopStreamType =
      metadataStreamType ?? (appId === 'desktop' ? 'desktop' : 'app');

    const framePath = this.toSessionAssetUri(hostPath) ?? hostPath;
    const extension = path.extname(hostPath).toLowerCase();
    const mimeType =
      extension === '.jpg' || extension === '.jpeg'
        ? 'image/jpeg'
        : extension === '.png'
          ? 'image/png'
          : extension === '.webp'
            ? 'image/webp'
            : 'image/png';
    const timestamp = Date.now();

    // Get capture target to derive identity
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);
    let captureTarget = this.desktopStreamCaptureTargets.get(key);

    // If capture target is missing, try to auto-register based on metadata
    // This handles cases where tools publish frames for specific windows (e.g. DesktopView)
    // that haven't been explicitly started as streams yet.
    if (!captureTarget && metadata) {
      try {
        if (appId && metadata.windowId !== undefined) {
          // App stream
          const target: DesktopStreamCaptureTarget = {
            type: 'app',
            appId,
            windowId: metadata.windowId as string | number,
            tabId:
              typeof metadata.tabId === 'string'
                ? metadata.tabId
                : typeof metadata.tabId === 'number' && Number.isFinite(metadata.tabId)
                  ? String(Math.trunc(metadata.tabId))
                  : undefined,
            tabName: metadata.tabName as string | undefined,
            appName: metadata.appName as string | undefined,
            windowName: metadata.windowTitle as string | undefined,
          };
          await this.ensureDesktopStreamStarted({
            employeeId,
            sessionId,
            streamId,
            label: (metadata.appName as string) || appId,
            streamType,
            captureTarget: target,
          });
          captureTarget = this.desktopStreamCaptureTargets.get(key);
        } else if (displayId !== undefined) {
          // Desktop stream
          const target: DesktopStreamCaptureTarget = {
            type: 'display',
            displayId,
          };
          await this.ensureDesktopStreamStarted({
            employeeId,
            sessionId,
            streamId,
            label: `Display ${displayId}`,
            streamType: 'desktop',
            captureTarget: target,
          });
          captureTarget = this.desktopStreamCaptureTargets.get(key);
        }
      } catch (error) {
        console.warn(
          `⚠️ [DesktopService] Failed to auto-register stream for ${streamId} during publish:`,
          error
        );
      }
    }

    if (!captureTarget) {
      throw new Error(
        `[DesktopService] Missing capture target for ${streamId}; cannot publish frame without identity`
      );
    }

    const identity = await deriveStreamIdentity(captureTarget, streamType, undefined, {
      windowManager: this.windowManagementService,
    });

    if (!identity?.appId || !identity.windowId) {
      throw new Error(
        `[DesktopService] Could not derive identity for ${streamId} (bundle/window missing)`
      );
    }

    const metadataRecord = (metadata ?? {}) as Record<string, unknown>;
    const displayBounds = normalizeDisplayBounds(metadataRecord['displayBounds']);
    const viewportWidth = toFiniteNumber(metadataRecord['viewportWidth']) ?? displayBounds?.width;
    const viewportHeight =
      toFiniteNumber(metadataRecord['viewportHeight']) ?? displayBounds?.height;
    const captureWidth = toFiniteNumber(metadataRecord['captureWidth']);
    const captureHeight = toFiniteNumber(metadataRecord['captureHeight']);
    const devicePixelRatio = toFiniteNumber(metadataRecord['devicePixelRatio']);
    const scrollX = toFiniteNumber(metadataRecord['scrollX']);
    const scrollY = toFiniteNumber(metadataRecord['scrollY']);
    const offsetX = toFiniteNumber(metadataRecord['offsetX']) ?? displayBounds?.x ?? undefined;
    const offsetY = toFiniteNumber(metadataRecord['offsetY']) ?? displayBounds?.y ?? undefined;

    // Build frame entry for the live stream window's frame list (VisualFrame type)
    const frameEntry: VisualFrame = {
      type: 'visual',
      path: framePath,
      timestamp,
      viewportWidth,
      viewportHeight,
      captureWidth,
      captureHeight,
      devicePixelRatio,
      scrollX,
      scrollY,
      offsetX,
      offsetY,
      displayBounds: displayBounds ?? undefined,
    };

    await this.liveStreamControllerService.publishEvent(
      employeeId,
      sessionId,
      {
        streamId,
        sessionId,
        employeeId,
        appId: identity.appId,
        type: streamType,
        windowId: identity.windowId,
        timestamp,
        // Content via frames array - frontend renders directly from this
        frames: [frameEntry],
      },
      { forceFrameBroadcast: forceFrameBroadcast ?? metadata?.source === 'user' }
    );

    // Persist the frame path so we have a preview when reloading the session
    await this.liveStreamControllerService.persistStreamSnapshot({
      employeeId,
      sessionId,
      streamId,
      streamType,
      snapshot: {
        streamId,
        sessionId,
        employeeId,
        appId: identity.appId,
        type: streamType,
        windowId: identity.windowId,
        timestamp,
        updatedAt: timestamp,
        status: 'running',
        // Frame stored for persistence - frontend merges frames incrementally
        frames: [frameEntry],
      },
    });

    if (streamType === 'desktop') {
      void this.persistLatestDeviceDesktopFrame({
        hostPath,
        sourceEmployeeId: employeeId,
        sourceSessionId: sessionId,
        sourceStreamId: streamId,
        sourceFramePath: framePath,
        timestamp,
      });
    }
  }

  async stopDesktopStream(
    employeeId: string,
    sessionId: string,
    streamId: string,
    reason?: string,
    _label = 'Desktop',
    streamType: VisualDesktopStreamType = 'desktop'
  ): Promise<void> {
    if (!this.liveStreamControllerService) {
      console.warn(
        `⚠️ [DesktopService] stopDesktopStream: no liveStreamControllerService for ${streamId}`
      );
      return;
    }
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);
    if (this.stoppingDesktopStreams.has(key)) {
      verboseLog(`🛑 [DesktopService] stopDesktopStream already in progress for ${key}`);
      return;
    }
    this.stoppingDesktopStreams.add(key);
    console.log(
      `🛑 [DesktopService] stopDesktopStream called for key="${key}", reason="${reason || 'session_end'}"`
    );

    try {
      const captureTarget = this.desktopStreamCaptureTargets.get(key);
      const label = this.desktopStreamLabels.get(key);
      let identity = await deriveStreamIdentity(captureTarget, streamType, label, {
        windowManager: this.windowManagementService,
      });
      if (
        (!identity.appId ||
          identity.appId === 'unknown-app' ||
          !identity.windowId ||
          identity.windowId === 'unknown') &&
        this.liveStreamControllerService
      ) {
        const existingStream = this.liveStreamControllerService.getStreamState(
          employeeId,
          sessionId
        )?.[streamId] as
          | {
              appId?: string;
              appName?: string;
              windowId?: string;
              windowName?: string;
              appIcon?: string | null;
            }
          | undefined;
        if (
          existingStream?.appId &&
          existingStream.appId !== 'unknown-app' &&
          existingStream.windowId &&
          existingStream.windowId !== 'unknown'
        ) {
          identity = {
            appId: existingStream.appId,
            appName: existingStream.appName,
            windowId: existingStream.windowId,
            windowName: existingStream.windowName,
            appIcon: typeof existingStream.appIcon === 'undefined' ? null : existingStream.appIcon,
          };
        }
      }

      // Log current state before cleanup
      const hadActiveStream = this.activeDesktopStreams.has(key);
      const hadCaptureTarget = this.desktopStreamCaptureTargets.has(key);
      const hadLoopHandle = this.desktopStreamCaptureLoopHandles.has(key);
      console.log(
        `   State before cleanup: activeStream=${hadActiveStream}, captureTarget=${hadCaptureTarget}, loopHandle=${hadLoopHandle}`
      );
      if (!hadActiveStream && !hadCaptureTarget && !hadLoopHandle) {
        verboseLog(`🛑 [DesktopService] stopDesktopStream skipped; no state remains for ${key}`);
        return;
      }

      this.activeDesktopStreams.delete(key);
      this.desktopStreamCaptureTargets.delete(key);
      this.streamLastActivity.delete(key); // Cleanup activity tracking
      this.desktopStreamLabels.delete(key);
      this.pausedDesktopStreams.delete(key);
      this.alwaysOnDesktopStreams.delete(key);
      this.interactiveStreams.delete(key);
      this.desktopStreamTransportModes.delete(key);
      this.streamCaptureIntervals.delete(key);
      this.streamErrorCounts.delete(key);
      await this.stopDesktopCaptureForStream(key);

      const resourceId = JSON.stringify([employeeId, sessionId, streamId]);
      unbindChatResourceCleanup('live-stream', resourceId, {employeeId, sessionId});
      trackChatResource('live-stream', resourceId, {employeeId, sessionId}, true);
      console.log(`   ✅ Cleaned up state for ${streamId}`);

      const now = Date.now();
      const stopSnapshot = {
        streamId,
        sessionId,
        employeeId,
        appId: identity.appId,
        appName: identity.appName ?? 'Desktop',
        windowId: identity.windowId,
        windowName: identity.windowName ?? 'Desktop',
        timestamp: now,
        updatedAt: now,
        status: reason === 'error' ? 'error' : 'ended',
        ...(identity.appIcon ? { appIcon: identity.appIcon } : {}),
      } as const;

      try {
        // Publish event without frame text - the status is enough.
        // The UI will show the last captured frame instead of "stream ended" text.
        await this.liveStreamControllerService.publishEvent(employeeId, sessionId, stopSnapshot);
      } catch (error) {
        console.warn(
          `⚠️ [DesktopService] Failed to publish stream stop event for ${streamId}:`,
          error
        );
      }

      try {
        await this.liveStreamControllerService.persistStreamSnapshot({
          employeeId,
          sessionId,
          streamId,
          streamType,
          snapshot: stopSnapshot,
        });
      } catch (error) {
        console.warn(
          `⚠️ [DesktopService] Failed to persist stream stop snapshot for ${streamId}:`,
          error
        );
      }
    } finally {
      this.stoppingDesktopStreams.delete(key);
    }
  }

  /**
   * Stop all desktop/app capture streams for a session.
   * Called during session termination to clean up resources and prevent CPU leak.
   */
  async stopDesktopStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
    const prefix = `${employeeId}:${sessionId}:`;
    const targets = new Set<string>();

    console.log(
      `🛑 [DesktopService] stopAllStreamsForSession called for agent=${employeeId}, session=${sessionId}`
    );
    console.log(`   Looking for keys with prefix: "${prefix}"`);
    console.log(
      `   Active streams: ${Array.from(this.activeDesktopStreams).join(', ') || '(none)'}`
    );
    console.log(
      `   Capture targets: ${Array.from(this.desktopStreamCaptureTargets.keys()).join(', ') || '(none)'}`
    );
    console.log(
      `   Capture loop handles: ${Array.from(this.desktopStreamCaptureLoopHandles.keys()).join(', ') || '(none)'}`
    );

    for (const key of this.activeDesktopStreams) {
      if (key.startsWith(prefix)) {
        targets.add(key);
      }
    }
    for (const key of this.desktopStreamCaptureTargets.keys()) {
      if (key.startsWith(prefix)) {
        targets.add(key);
      }
    }
    // Also check for orphaned capture loop handles (may exist if timing race occurred)
    for (const key of this.desktopStreamCaptureLoopHandles.keys()) {
      if (key.startsWith(prefix)) {
        targets.add(key);
      }
    }

    await this.stopRecordingForSession(sessionId);

    if (targets.size === 0) {
      console.log(`✅ [DesktopService] No active streams found for session ${sessionId}`);
      return;
    }

    console.log(
      `🛑 [DesktopService] Stopping ${targets.size} stream(s) for session ${sessionId}: ${Array.from(targets).join(', ')}`
    );

    for (const key of targets) {
      const streamId = key.slice(prefix.length);
      if (!streamId) {
        continue;
      }
      try {
        console.log(`   Stopping stream: ${streamId}`);
        await this.stopDesktopStream(employeeId, sessionId, streamId);
      } catch (error) {
        console.warn(
          `⚠️ [DesktopService] Failed to stop desktop stream ${streamId} during session cleanup:`,
          error
        );
      }
    }

    // Remove any lingering state so streams don't auto-restart after a stop
    for (const key of targets) {
      this.activeDesktopStreams.delete(key);
      this.alwaysOnDesktopStreams.delete(key);
      this.interactiveStreams.delete(key);
      this.desktopStreamCaptureTargets.delete(key);
      this.desktopStreamCaptureLoopHandles.delete(key);
      this.streamLastActivity.delete(key);
      this.desktopStreamLabels.delete(key);
      this.streamCaptureIntervals.delete(key);
      this.desktopStreamTransportModes.delete(key);
      this.streamErrorCounts.delete(key);
    }

    console.log(`✅ [DesktopService] Finished stopping streams for session ${sessionId}`);
  }

  /**
   * Stop an active screen recording for a session if one exists.
   */
  async stopRecordingForSession(sessionId: string): Promise<void> {
    const recording = this.getRecording(sessionId);
    if (!recording) {
      return;
    }
    try {
      await this.stopRecording(recording);
      this.removeRecording(sessionId);
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to stop recording for session ${sessionId}:`, error);
    }
  }

  /**
   * Pause desktop/app capture streams for a session without emitting "ended" events.
   * This is used when a session is temporarily paused (e.g., waiting for tool approval)
   * so we can resume streaming later without rebuilding identity metadata.
   */
  async pauseDesktopStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
    const prefix = `${employeeId}:${sessionId}:`;
    const targets = Array.from(this.activeDesktopStreams).filter(key => key.startsWith(prefix));
    const pausableTargets = targets.filter(key => !this.alwaysOnDesktopStreams.has(key));

    if (!pausableTargets.length) {
      verboseLog(`⏸️  [DesktopService] No pause-eligible desktop streams for session ${sessionId}`);
      return;
    }

    console.log(
      `⏸️ [DesktopService] Pausing ${pausableTargets.length} desktop stream(s) for session ${sessionId}`
    );

    for (const key of pausableTargets) {
      await this.stopDesktopCaptureForStream(key);
      this.pausedDesktopStreams.add(key);
    }
  }

  /**
   * Resume capture loops that were previously paused for a session.
   */
  async resumeDesktopStreamsForSession(employeeId: string, sessionId: string): Promise<void> {
    const prefix = `${employeeId}:${sessionId}:`;
    const pausedKeys = Array.from(this.pausedDesktopStreams).filter(key => key.startsWith(prefix));

    if (!pausedKeys.length) {
      verboseLog(
        `▶️  [DesktopService] No paused desktop streams to resume for session ${sessionId}`
      );
      return;
    }

    console.log(
      `▶️ [DesktopService] Resuming ${pausedKeys.length} desktop stream(s) for session ${sessionId}`
    );

    for (const key of pausedKeys) {
      this.pausedDesktopStreams.delete(key);
      const streamId = key.slice(prefix.length);
      const target = this.desktopStreamCaptureTargets.get(key);
      if (!streamId || !target) {
        continue;
      }

      const streamType: VisualDesktopStreamType = target.type === 'app' ? 'app' : 'desktop';
      const label = this.desktopStreamLabels.get(key) || (streamType === 'app' ? 'App' : 'Desktop');
      if (this.desktopStreamTransportModes.get(key) === 'webrtc') {
        continue;
      }

      void this.startDesktopStreamCaptureLoop({
        employeeId,
        sessionId,
        streamId,
        streamType,
        label,
      });
    }
  }

  /**
   * Start or restart an interactive capture for a desktop/app stream.
   * This bypasses the session-active check so users can interact with resources
   * even after the agent session has ended.
   */
  async startInteractiveCapture(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    streamType: VisualDesktopStreamType;
    captureTarget: DesktopStreamCaptureTarget;
    streamTransport?: StreamTransportMode;
    label?: string;
    intervalMs?: number;
  }): Promise<{ success: boolean; message?: string }> {
    if (!this.desktopCapturerService || !this.liveStreamControllerService) {
      return { success: false, message: 'Capture services not available' };
    }

    const { employeeId, sessionId, streamId, streamType, captureTarget } = params;
    if (captureTarget.type === 'app' && !parseNativeWindowReference(captureTarget.windowId)) {
      return { success: false, message: 'App window capture requires an exact native window ID.' };
    }
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);
    const label =
      params.label ??
      (captureTarget.type === 'display'
        ? `Display ${captureTarget.displayId}`
        : (captureTarget.appId ?? 'App'));
    const requestedTransport = params.streamTransport ?? 'frames';
    const alreadyInteractiveWebRtc =
      requestedTransport === 'webrtc' &&
      this.activeDesktopStreams.has(key) &&
      this.interactiveStreams.has(key) &&
      this.desktopStreamTransportModes.get(key) === 'webrtc';

    if (alreadyInteractiveWebRtc) {
      this.streamLastActivity.set(key, Date.now());
      this.desktopStreamCaptureTargets.set(key, captureTarget);
      this.desktopStreamLabels.set(key, label);
      await this.stopDesktopCaptureForStream(key);
      this.liveStreamControllerService!.setInteractiveMode(employeeId, sessionId, streamId, true);
      console.log(
        `[DesktopService] Reusing active interactive WebRTC transport for ${streamId} (${label})`
      );
      return { success: true };
    }

    const existingStart = this.interactiveStartInFlight.get(key);
    if (existingStart) {
      return existingStart;
    }

    const startPromise = (async (): Promise<{ success: boolean; message?: string }> => {
      const startedAt = Date.now();
      try {
        if (requestedTransport !== 'webrtc') {
          const preflightStartedAt = Date.now();
          await this.preflightInteractiveCapture({
            captureTarget,
            label,
            sessionId,
          });
          console.log('[DesktopService] preflightInteractiveCapture timing', {
            sessionId,
            employeeId,
            streamId,
            requestedTransport,
            totalMs: Date.now() - preflightStartedAt,
          });
        }

        // Interactive remote desktop must be able to revive an ended stream even
        // after the underlying task session is no longer "active". Let the
        // normal startup path republish the stream as running before we mark it
        // interactive; pre-marking it active prevents ensureDesktopStreamStarted
        // from recreating the live-stream snapshot.
        const ensureStartedAt = Date.now();
        await this.ensureDesktopStreamStarted({
          employeeId,
          sessionId,
          streamId,
          label,
          streamType,
          captureTarget,
          allowInactiveSession: true,
          startCaptureLoop: requestedTransport !== 'webrtc',
        });
        const ensureDesktopStreamMs = Date.now() - ensureStartedAt;
        this.activeDesktopStreams.add(key);
        this.interactiveStreams.add(key); // Interactive streams bypass session-active checks.
        this.desktopStreamCaptureTargets.set(key, captureTarget);
        this.desktopStreamLabels.set(key, label);
        this.streamLastActivity.set(key, Date.now());

        // Set faster capture interval for interactive mode
        const intervalMs =
          requestedTransport === 'webrtc'
            ? Math.max(100, params.intervalMs ?? 100)
            : Math.max(
                DesktopService.MIN_FRAME_CAPTURE_INTERVAL_MS,
                params.intervalMs ?? DesktopService.STREAM_CAPTURE_INTERVAL_MS
              );
        this.streamCaptureIntervals.set(key, intervalMs);
        this.desktopStreamTransportModes.set(key, requestedTransport);

        // Refresh app metadata if needed
        if (captureTarget.type === 'app') {
          await this.refreshAppCaptureTargetMetadata(captureTarget, { force: true });
        }

        // Stop any existing frame loop before changing transport. WebRTC live
        // playback must stay on the native media track; tool actions are
        // responsible for explicit before/after screenshot proof.
        const stopCaptureStartedAt = Date.now();
        await this.stopDesktopCaptureForStream(key);
        const stopDesktopCaptureMs = Date.now() - stopCaptureStartedAt;

        const startFrameCaptureStartedAt = Date.now();
        if (requestedTransport !== 'webrtc') {
          void this.startDesktopStreamCaptureLoop({
            employeeId,
            sessionId,
            streamId,
            streamType,
            label,
          });
        }
        const startFrameCaptureKickoffMs = Date.now() - startFrameCaptureStartedAt;

        // Enable interactive mode for faster frame broadcasts
        this.liveStreamControllerService!.setInteractiveMode(employeeId, sessionId, streamId, true);

        console.log('[DesktopService] startInteractiveCapture timing', {
          sessionId,
          employeeId,
          streamId,
          streamType,
          requestedTransport,
          ensureDesktopStreamMs,
          stopDesktopCaptureMs,
          startFrameCaptureKickoffMs,
          totalMs: Date.now() - startedAt,
        });

        if (requestedTransport === 'webrtc') {
          console.log(`✅ [DesktopService] Started interactive WebRTC transport for ${streamId}`);
          return { success: true };
        }

        console.log(
          `✅ [DesktopService] Started interactive capture for ${streamId} (${intervalMs}ms interval)`
        );
        return { success: true };
      } catch (error) {
        console.error('❌ [DesktopService] Failed to start interactive capture:', error);
        return {
          success: false,
          message: error instanceof Error ? error.message : 'Unknown error',
        };
      } finally {
        this.interactiveStartInFlight.delete(key);
      }
    })();

    this.interactiveStartInFlight.set(key, startPromise);
    return startPromise;
  }

  private async preflightInteractiveCapture(params: {
    captureTarget: DesktopStreamCaptureTarget;
    label: string;
    sessionId: string;
  }): Promise<void> {
    if (!this.desktopCapturerService) {
      throw new Error('Desktop capture service is not available');
    }

    if (params.captureTarget.type !== 'display') {
      return;
    }

    await this.desktopCapturerService.captureDisplayScreenshotBuffer(
      params.captureTarget.displayId,
      {
        format: 'png',
        width: 640,
        height: 360,
        sessionId: params.sessionId,
      }
    );
  }

  /**
   * Stop interactive capture mode for a stream.
   * This removes the interactive flag and resets the capture interval.
   */
  stopInteractiveCapture(params: { employeeId: string; sessionId: string; streamId: string }): void {
    const { employeeId, sessionId, streamId } = params;
    const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);

    // Remove interactive mode flag
    this.interactiveStreams.delete(key);

    // Reset capture interval to default
    this.streamCaptureIntervals.delete(key);
    this.desktopStreamTransportModes.delete(key);

    // Disable interactive mode in live stream controller
    if (this.liveStreamControllerService) {
      this.liveStreamControllerService.setInteractiveMode(employeeId, sessionId, streamId, false);
    }

    if (!shouldCaptureSessionLiveStreams(sessionId)) {
      void this.stopDesktopCaptureForStream(key);
    }

    console.log(`🔄 [DesktopService] Stopped interactive capture for ${streamId}`);
  }

  async seedInteractiveStreamFrame(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    streamType: VisualDesktopStreamType;
    captureTarget: DesktopStreamCaptureTarget;
    label?: string;
    streamTransport?: StreamTransportMode;
    metadata?: Record<string, unknown>;
  }): Promise<{ hostPath: string; timestamp: number } | null> {
    const label =
      params.label ??
      (params.captureTarget.type === 'display'
        ? `Display ${params.captureTarget.displayId}`
        : (params.captureTarget.appName ?? params.captureTarget.appId ?? 'App'));
    try {
      return await this.captureFrameForTarget({
        employeeId: params.employeeId,
        sessionId: params.sessionId,
        streamId: params.streamId,
        streamType: params.streamType,
        label,
        captureTarget: params.captureTarget,
        streamTransport: params.streamTransport ?? 'webrtc',
        metadata:
          params.captureTarget.type === 'display'
            ? {
                displayId: params.captureTarget.displayId,
                captureSource: 'interactive_stream_seed',
                ...params.metadata,
              }
            : {
                appId: params.captureTarget.appId,
                windowId: params.captureTarget.windowId,
                appName: params.captureTarget.appName,
                captureSource: 'interactive_stream_seed',
                ...params.metadata,
              },
      });
    } catch (error) {
      console.warn(
        `⚠️ [DesktopService] Failed to seed interactive stream frame for ${params.streamId}:`,
        error
      );
      return null;
    }
  }

  /**
   * Capture a desktop frame and write it to the source directory for continuous persistence
   */
  async captureDesktopFrame(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    displayId: string;
    label?: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ hostPath: string; timestamp: number } | null> {
    if (!this.desktopCapturerService) {
      console.warn('⚠️  [DesktopService] WindowRecordingService not available');
      return null;
    }

    try {
      const { employeeId, sessionId, streamId, displayId } = params;
      const streamLabel = params.label ?? `Display ${displayId}`;
      const captureMetadata = params.metadata;
      const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);

      // Don't restart streams that were explicitly stopped
      const wasExplicitlyStopped =
        !this.activeDesktopStreams.has(key) &&
        !this.desktopStreamCaptureTargets.has(key) &&
        !this.hasDesktopStreamStateForAnyAgent(sessionId, streamId);
      if (wasExplicitlyStopped) {
        console.log(`[DesktopService] Skipping capture for stopped desktop stream: ${streamId}`);
        return null;
      }

      await this.ensureDesktopStreamStarted({
        employeeId,
        sessionId,
        streamId,
        label: streamLabel,
        streamType: 'desktop',
        captureTarget: { type: 'display', displayId },
      });
      this.streamLastActivity.set(key, Date.now());

      return await this.captureFrameForTarget({
        employeeId,
        sessionId,
        streamId,
        streamType: 'desktop',
        label: streamLabel,
        captureTarget: { type: 'display', displayId },
        metadata: {
          ...captureMetadata,
          displayId,
          captureSource: captureMetadata?.captureSource ?? 'desktop_tool',
        },
      });
    } catch (error) {
      console.error('❌ [DesktopService] Failed to capture desktop frame:', error);
      return null;
    }
  }

  /**
   * Capture an app window frame and write it to the source directory for continuous persistence
   */
  async captureAppFrame(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    appId: string;
    windowId: number | string;
    tabId?: string;
    tabName?: string;
    label?: string;
    appName?: string;
    windowName?: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ hostPath: string; timestamp: number } | null> {
    if (!this.desktopCapturerService) {
      console.warn('⚠️  [DesktopService] WindowRecordingService not available');
      return null;
    }

    try {
      const { employeeId, sessionId, streamId, appId, windowId } = params;
      const streamLabel = params.label ?? params.appName ?? appId ?? 'App';
      const captureMetadata = params.metadata;
      const key = this.getDesktopStreamKey(employeeId, sessionId, streamId);

      // Don't restart streams that were explicitly stopped
      const wasExplicitlyStopped =
        !this.activeDesktopStreams.has(key) &&
        !this.desktopStreamCaptureTargets.has(key) &&
        !this.hasDesktopStreamStateForAnyAgent(sessionId, streamId);
      if (wasExplicitlyStopped) {
        console.log(`[DesktopService] Skipping capture for stopped app stream: ${streamId}`);
        return null;
      }

      await this.ensureDesktopStreamStarted({
        employeeId,
        sessionId,
        streamId,
        label: streamLabel,
        streamType: 'app',
        captureTarget: {
          type: 'app',
          appId,
          windowId,
          tabId: params.tabId,
          tabName: params.tabName,
          appName: params.appName,
          windowName: params.windowName,
        },
      });
      this.streamLastActivity.set(key, Date.now());

      return await this.captureFrameForTarget({
        employeeId,
        sessionId,
        streamId,
        streamType: 'app',
        label: streamLabel,
        captureTarget: {
          type: 'app',
          appId,
          windowId,
          tabId: params.tabId,
          tabName: params.tabName,
          appName: params.appName,
          windowName: params.windowName,
        },
        metadata: {
          ...captureMetadata,
          appId,
          windowId,
          ...(params.tabId ? { tabId: params.tabId } : {}),
          ...(params.tabName ? { tabName: params.tabName } : {}),
          captureSource: captureMetadata?.captureSource ?? 'app_tool',
        },
      });
    } catch (error) {
      console.error('❌ [DesktopService] Failed to capture app frame:', error);
      return null;
    }
  }

  private captureTargetsEqual(
    a: DesktopStreamCaptureTarget,
    b: DesktopStreamCaptureTarget
  ): boolean {
    if (a.type !== b.type) {
      return false;
    }

    if (a.type === 'display' && b.type === 'display') {
      return String(a.displayId) === String(b.displayId);
    }

    if (a.type === 'app' && b.type === 'app') {
      return (
        a.appId === b.appId &&
        String(a.windowId) === String(b.windowId) &&
        (a.tabId ?? null) === (b.tabId ?? null)
      );
    }

    return false;
  }


  private getCaptureCacheKey(target?: DesktopStreamCaptureTarget | null): string | null {
    if (!target) {
      return null;
    }
    if (target.type === 'display') {
      return `display:${String(target.displayId)}`;
    }
    const windowSegment =
      target.windowId !== undefined && target.windowId !== null
        ? String(target.windowId)
        : 'unknown';
    return `app:${target.appId}:${windowSegment}`;
  }

  private enforceCaptureCacheLimit(): void {
    while (this.captureCache.size > DesktopService.MAX_CAPTURE_CACHE_ENTRIES) {
      const oldestEntry = this.captureCache.entries().next();
      if (!oldestEntry.done) {
        this.captureCache.delete(oldestEntry.value[0]);
      } else {
        break;
      }
    }
  }

  private async cacheCaptureFrame(
    target: DesktopStreamCaptureTarget,
    hostPath: string,
    metadata: Record<string, unknown>,
    format: 'webp' | 'jpeg' | 'png'
  ): Promise<void> {
    const cacheKey = this.getCaptureCacheKey(target);
    if (!cacheKey) {
      return;
    }
    try {
      const buffer = await fs.promises.readFile(hostPath);
      this.captureCache.set(cacheKey, {
        buffer,
        metadata: { ...metadata },
        format,
        timestamp: Date.now(),
      });
      this.enforceCaptureCacheLimit();
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to cache capture for ${cacheKey}:`, error);
    }
  }

  private async cacheCaptureFrameFromBuffer(
    target: DesktopStreamCaptureTarget,
    buffer: Buffer,
    metadata: Record<string, unknown>,
    format: 'webp' | 'jpeg' | 'png'
  ): Promise<void> {
    const cacheKey = this.getCaptureCacheKey(target);
    if (!cacheKey) {
      return;
    }
    try {
      this.captureCache.set(cacheKey, {
        buffer,
        metadata: { ...metadata },
        format,
        timestamp: Date.now(),
      });
      this.enforceCaptureCacheLimit();
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to cache capture for ${cacheKey}:`, error);
    }
  }

  private async refreshAppCaptureTargetMetadata(
    target: Extract<DesktopStreamCaptureTarget, { type: 'app' }>,
    options?: { force?: boolean }
  ): Promise<void> {
    const numericWindowId = this.resolveWindowNumericId(target.windowId);
    if (numericWindowId === null) {
      return;
    }

    const now = Date.now();
    const lastUpdated = target.cachedWindowInfo?.lastUpdated ?? 0;
    if (
      !options?.force &&
      now - lastUpdated < DesktopService.WINDOW_METADATA_REFRESH_INTERVAL_MS &&
      target.cachedWindowInfo?.numericId
    ) {
      return;
    }

    if (!this.windowManagementService) {
      target.cachedWindowInfo = {
        ...(target.cachedWindowInfo ?? {}),
        numericId: numericWindowId,
        lastUpdated: now,
      };
      return;
    }

    try {
      const windowInfo = await this.windowManagementService.getWindowById(numericWindowId);
      if (!windowInfo) {
        target.cachedWindowInfo = {
          ...(target.cachedWindowInfo ?? {}),
          numericId: numericWindowId,
          isOnScreen: false,
          lastUpdated: now,
        };
        return;
      }

      let appIcon: string | null | undefined;
      if (windowInfo.appId) {
        appIcon = this.windowManagementService.getCachedAppIcon(windowInfo.appId);
        if (typeof appIcon === 'undefined') {
          try {
            appIcon = await this.windowManagementService.getAppIconBase64(windowInfo.appId);
          } catch {
            appIcon = null;
          }
        }
      }

      target.cachedWindowInfo = {
        numericId: numericWindowId,
        bounds: windowInfo.bounds
          ? {
              x: windowInfo.bounds.x,
              y: windowInfo.bounds.y,
              width: windowInfo.bounds.width,
              height: windowInfo.bounds.height,
            }
          : target.cachedWindowInfo?.bounds,
        appName: windowInfo.appName ?? target.appName ?? target.appId,
        windowName:
          windowInfo.title ??
          target.windowName ??
          windowInfo.appName ??
          target.appName ??
          target.appId,
        appIcon: typeof appIcon === 'undefined' ? target.cachedWindowInfo?.appIcon : appIcon,
        isOnScreen:
          typeof windowInfo.isOnScreen === 'boolean'
            ? windowInfo.isOnScreen
            : target.cachedWindowInfo?.isOnScreen,
        lastUpdated: now,
      };

      // Update root-level identity fields if they were placeholders and we now have real values
      // This ensures stale "unknown-app" values get replaced with actual app info
      const isPlaceholderAppId = !target.appId || target.appId === 'unknown-app';
      if (isPlaceholderAppId && windowInfo.appId) {
        target.appId = windowInfo.appId;
      }
      const isPlaceholderWindowId = !target.windowId || target.windowId === 'unknown';
      if (isPlaceholderWindowId && windowInfo.id) {
        target.windowId = String(windowInfo.id);
      }

      target.appName = target.cachedWindowInfo.appName ?? target.appName;
      target.windowName = target.cachedWindowInfo.windowName ?? target.windowName;
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to refresh window metadata:', error);
      target.cachedWindowInfo = {
        ...(target.cachedWindowInfo ?? {}),
        numericId: numericWindowId,
        lastUpdated: now,
      };
    }
  }

  private async seedStreamFromCache(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    streamType: VisualDesktopStreamType;
    label: string;
    captureTarget: DesktopStreamCaptureTarget;
  }): Promise<boolean> {
    const cacheKey = this.getCaptureCacheKey(params.captureTarget);
    if (!cacheKey) {
      return false;
    }
    const cached = this.captureCache.get(cacheKey);
    if (!cached) {
      return false;
    }
    try {
      const streamIdStr = String(params.streamId ?? '');
      const resourceId = streamIdStr.split(':').pop();
      if (!resourceId) {
        return false;
      }
      const baseSegments =
        params.streamType === 'desktop'
          ? ['sessions', params.sessionId, 'desktop', resourceId]
          : ['sessions', params.sessionId, 'app', resourceId];

      const framesDir = this.storageManager.getFullFilePath(
        [...baseSegments, 'cached-frames'],
        { ensureDirectory: true }
      );

      // Seeds are immutable session/resource assets: restarting a stream must not
      // allocate another copy of identical bytes or overwrite historical evidence.
      const buffer = Buffer.from(cached.buffer);
      const matchesFormat =
        (cached.format === 'png' && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) ||
        (cached.format === 'jpeg' && buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) ||
        (cached.format === 'webp' && buffer.subarray(0, 4).toString() === 'RIFF' &&
          buffer.subarray(8, 12).toString() === 'WEBP');
      if (!matchesFormat) return false;
      const extension =
        cached.format === 'png' ? '.png' : cached.format === 'jpeg' ? '.jpg' : '.webp';
      const digest = createHash('sha256').update(buffer).digest('hex');
      const filename = `${digest}${extension}`;
      const hostPath = path.join(framesDir, filename);
      await fs.promises.writeFile(hostPath, buffer, { flag: 'wx', mode: 0o600 }).catch(error => {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      });
      const before = await fs.promises.lstat(hostPath);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 ||
          before.size !== buffer.length ||
          (typeof process.getuid === 'function' && before.uid !== process.getuid())) return false;
      const handle = await fs.promises.open(
        hostPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
      );
      try {
        const opened = await handle.stat();
        if (opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) return false;
        const existing = await handle.readFile();
        const after = await fs.promises.lstat(hostPath);
        if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino ||
            after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
            after.ctimeMs !== before.ctimeMs || !existing.equals(buffer) ||
            createHash('sha256').update(existing).digest('hex') !== digest) return false;
      } finally {
        await handle.close();
      }

      await this.publishDesktopFrame({
        employeeId: params.employeeId,
        sessionId: params.sessionId,
        streamId: streamIdStr,
        hostPath,
        metadata: { ...cached.metadata, cacheSource: cacheKey },
      });

      console.log(
        `🗂️ [DesktopService] Seeded desktop stream ${streamIdStr} with cached frame (${cacheKey})`
      );
      return true;
    } catch (error) {
      console.warn(
        `⚠️ [DesktopService] Failed to seed stream ${params.streamId} from cache:`,
        error
      );
      return false;
    }
  }

  private buildWindowSessionId(windowId: number | string): string {
    // Window ID is just the CGWindowNumber as string
    return String(windowId);
  }

  private resolveWindowNumericId(windowId: number | string | undefined): number | null {
    const id = parseNativeWindowReference(windowId);
    return id ? Number(id) : null;
  }

  private startDesktopStreamCaptureLoop(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    streamType: VisualDesktopStreamType;
    label: string;
  }): void {
    const key = this.getDesktopStreamKey(params.employeeId, params.sessionId, params.streamId);
    if (this.desktopStreamCaptureLoopHandles.has(key)) {
      console.log(
        `[DesktopService] Capture loop already exists for ${params.streamId}, skipping start`
      );
      return;
    }

    console.log(`[DesktopService] Starting capture loop for ${params.streamId} (${params.label})`);
    const nextToken = (this.desktopStreamCaptureLoopTokens.get(key) ?? 0) + 1;
    this.desktopStreamCaptureLoopTokens.set(key, nextToken);
    this.desktopStreamCaptureLoopHandles.set(key, null);
    void this.runDesktopStreamCaptureLoop(params, nextToken).catch(error => {
      console.warn('⚠️  [DesktopService] Desktop stream capture loop failed:', error);
    });
  }


  private async runDesktopStreamCaptureLoop(
    params: {
      employeeId: string;
      sessionId: string;
      streamId: string;
      streamType: VisualDesktopStreamType;
      label: string;
    },
    captureLoopToken: number
  ): Promise<void> {
    const key = this.getDesktopStreamKey(params.employeeId, params.sessionId, params.streamId);
    const isCurrentLoop = (): boolean =>
      (this.desktopStreamCaptureLoopTokens.get(key) ?? 0) === captureLoopToken;
    if (!isCurrentLoop()) {
      return;
    }
    const streamTransport = this.desktopStreamTransportModes.get(key) ?? 'frames';
    const isAlwaysOn = this.alwaysOnDesktopStreams.has(key);
    const isInteractive = this.interactiveStreams.has(key);
    const keepAliveForWebRtc = streamTransport === 'webrtc';

    // Check if session is still active - stop capturing if session ended.
    // Interactive and WebRTC streams bypass this check so they can remain
    // available after the originating tool invocation completes.
    if (!isInteractive && !keepAliveForWebRtc && !isSessionActive(params.sessionId)) {
      console.log(
        `🛑 [DesktopService] Capture loop exiting for ${params.streamId} (session no longer active)`
      );
      this.desktopStreamCaptureLoopHandles.delete(key);
      this.desktopStreamCaptureTargets.delete(key);
      this.activeDesktopStreams.delete(key);
      this.pausedDesktopStreams.delete(key);
      return;
    }

    // Only capture while tools are actively executing.
    // If the session is waiting for approval/user action, or otherwise idle,
    // keep stream state but stop the loop so we don't emit frames.
    if (
      !isInteractive &&
      !keepAliveForWebRtc &&
      !shouldCaptureSessionLiveStreams(params.sessionId)
    ) {
      verboseLog(
        `🛑 [DesktopService] Capture loop exiting for ${params.streamId} (no active tool execution)`
      );
      this.desktopStreamCaptureLoopHandles.delete(key);
      return;
    }

    if (this.pausedDesktopStreams.has(key)) {
      verboseLog(
        `⏸️  [DesktopService] Capture loop exiting for ${params.streamId} (session temporarily paused)`
      );
      this.desktopStreamCaptureLoopHandles.delete(key);
      return;
    }

    const target = this.desktopStreamCaptureTargets.get(key);
    if (!target) {
      verboseLog(
        `🛑 [DesktopService] Capture loop exiting for ${params.streamId} (no target found at start)`
      );
      this.desktopStreamCaptureLoopHandles.delete(key);
      this.pausedDesktopStreams.delete(key);
      return;
    }

    if (target.type === 'app') {
      await this.refreshAppCaptureTargetMetadata(target);
    }

    const scheduleNextRun = () => {
      if (!isCurrentLoop()) {
        this.desktopStreamCaptureLoopHandles.delete(key);
        return;
      }
      if (this.pausedDesktopStreams.has(key)) {
        verboseLog(
          `⏸️  [DesktopService] Capture loop for ${params.streamId} is paused; skipping next run`
        );
        this.desktopStreamCaptureLoopHandles.delete(key);
        return;
      }

      // Use per-stream interval if set, otherwise use default
      const intervalMs = this.getCaptureIntervalMs(key, streamTransport);
      const timeout = setTimeout(() => {
        if (!isCurrentLoop()) {
          this.desktopStreamCaptureLoopHandles.delete(key);
          return;
        }
        if (this.pausedDesktopStreams.has(key)) {
          verboseLog(
            `⏸️  [DesktopService] Capture loop for ${params.streamId} paused before restart`
          );
          this.desktopStreamCaptureLoopHandles.delete(key);
          return;
        }
        // Interactive and WebRTC streams bypass session-active checks.
        if (
          !this.interactiveStreams.has(key) &&
          !keepAliveForWebRtc &&
          !isSessionActive(params.sessionId)
        ) {
          console.log(
            `🛑 [DesktopService] Skipping capture restart for ${params.streamId} (session inactive)`
          );
          this.desktopStreamCaptureLoopHandles.delete(key);
          return;
        }
        if (
          !this.interactiveStreams.has(key) &&
          !keepAliveForWebRtc &&
          !shouldCaptureSessionLiveStreams(params.sessionId)
        ) {
          verboseLog(
            `🛑 [DesktopService] Skipping capture restart for ${params.streamId} (no active tool execution)`
          );
          this.desktopStreamCaptureLoopHandles.delete(key);
          return;
        }
        void this.runDesktopStreamCaptureLoop(params, captureLoopToken);
      }, intervalMs);
      timeout.unref?.();
      this.desktopStreamCaptureLoopHandles.set(key, timeout);
    };

    // Always capture frames regardless of focus state - we want to show the app state even when not focused

    let captureResult: { hostPath: string; timestamp: number } | null = null;
    let captureError: unknown = null;
    try {
      captureResult = await this.captureFrameForTarget({
        ...params,
        captureTarget: target,
        streamTransport,
        metadata:
          target.type === 'display'
            ? { displayId: target.displayId, captureSource: 'live_stream' }
            : {
                appId: target.appId,
                windowId: target.windowId,
                appName: target.appName,
                captureSource: 'live_stream',
              },
      });
    } catch (error) {
      captureError = error;
      console.warn('⚠️  [DesktopService] Failed to capture live stream frame:', error);
      if (this.shouldStopStreamAfterError(error)) {
        if (this.shouldFailStreamFastForCaptureError(error)) {
          console.warn(
            `⚠️ [DesktopService] Capture infrastructure unavailable for stream ${params.streamId}; stopping stream to avoid retry storm.`
          );
          await this.stopDesktopStream(
            params.employeeId,
            params.sessionId,
            params.streamId,
            'error',
            params.label,
            params.streamType
          );
          this.streamErrorCounts.delete(key);
          return;
        }
        const recovered = await this.tryRecoverCaptureTarget({
          ...params,
          key,
          captureTarget: target,
        });
        if (recovered) {
          this.streamErrorCounts.delete(key);
          scheduleNextRun();
          return;
        }
        const consecutiveErrors = (this.streamErrorCounts.get(key) ?? 0) + 1;
        this.streamErrorCounts.set(key, consecutiveErrors);
        if (consecutiveErrors >= DesktopService.MAX_CONSECUTIVE_CAPTURE_ERRORS) {
          await this.stopDesktopStream(
            params.employeeId,
            params.sessionId,
            params.streamId,
            'error',
            params.label,
            params.streamType
          );
          this.streamErrorCounts.delete(key);
          return;
        }
        console.warn(
          `⚠️ [DesktopService] Capture error for stream ${params.streamId} (attempt ${consecutiveErrors}/${DesktopService.MAX_CONSECUTIVE_CAPTURE_ERRORS}). Retrying before stopping stream.`
        );
        scheduleNextRun();
        return;
      }
    }

    if (!isCurrentLoop()) {
      this.desktopStreamCaptureLoopHandles.delete(key);
      return;
    }

    if (!captureResult) {
      if (!captureError && this.shouldStopStreamAfterError('capture_returned_null')) {
        const recovered = await this.tryRecoverCaptureTarget({
          ...params,
          key,
          captureTarget: target,
        });
        if (recovered) {
          this.streamErrorCounts.delete(key);
          scheduleNextRun();
          return;
        }
        const consecutiveErrors = (this.streamErrorCounts.get(key) ?? 0) + 1;
        this.streamErrorCounts.set(key, consecutiveErrors);
        if (consecutiveErrors >= DesktopService.MAX_CONSECUTIVE_CAPTURE_ERRORS) {
          await this.stopDesktopStream(
            params.employeeId,
            params.sessionId,
            params.streamId,
            'error',
            params.label,
            params.streamType
          );
          this.streamErrorCounts.delete(key);
          return;
        }
        console.warn(
          `⚠️ [DesktopService] Capture returned null for stream ${params.streamId} (attempt ${consecutiveErrors}/${DesktopService.MAX_CONSECUTIVE_CAPTURE_ERRORS}). Retrying without tearing down stream.`
        );
        scheduleNextRun();
        return;
      }
      scheduleNextRun();
      return;
    }

    this.streamErrorCounts.delete(key);

    if (!this.desktopStreamCaptureTargets.has(key)) {
      console.log(
        `🛑 [DesktopService] Capture loop exiting for ${params.streamId} (target removed during capture)`
      );
      this.desktopStreamCaptureLoopHandles.delete(key);
      this.pausedDesktopStreams.delete(key);
      return;
    }

    // Check for inactivity timeout
    const lastActivity = this.streamLastActivity.get(key);
    const skipInactivityTimeout =
      params.streamType === 'desktop' ||
      params.streamType === 'app' ||
      params.streamType === 'browser';
    if (
      !isAlwaysOn &&
      !skipInactivityTimeout &&
      lastActivity &&
      Number.isFinite(DesktopService.STREAM_INACTIVITY_TIMEOUT_MS)
    ) {
      const inactiveMs = Date.now() - lastActivity;
      if (inactiveMs > DesktopService.STREAM_INACTIVITY_TIMEOUT_MS) {
        console.log(
          `🛑 [DesktopService] Auto-stopping ${params.streamType} stream ${params.streamId} due to ${inactiveMs}ms of inactivity`
        );
        // Ensure we break the loop by returning after stop
        await this.stopDesktopStream(
          params.employeeId,
          params.sessionId,
          params.streamId,
          'inactivity_timeout',
          params.label,
          params.streamType
        );
        this.streamErrorCounts.delete(key);
        return;
      }
    }

    scheduleNextRun();
  }

  private shouldStopStreamAfterError(error: unknown): boolean {
    if (error === 'capture_returned_null') {
      return true;
    }
    if (!error) {
      return false;
    }
    const code = typeof (error as any)?.code === 'string' ? (error as any).code : undefined;
    if (code === SCREEN_CAPTURE_WINDOW_NOT_FOUND_CODE) {
      return true;
    }
    const message =
      typeof (error as any)?.message === 'string'
        ? (error as any).message
        : typeof error === 'string'
          ? error
          : '';
    if (!message) {
      return false;
    }
    return (
      /window not found/i.test(message) ||
      /could not create image from window/i.test(message) ||
      /screencapture(?:[^A-Za-z]+)failed/i.test(message) ||
      /screen capture helper exited before becoming ready/i.test(message) ||
      /screen capture helper failed to become ready/i.test(message) ||
      /screencapturekit helper not available/i.test(message) ||
      /capture timed out/i.test(message)
    );
  }

  private shouldFailStreamFastForCaptureError(error: unknown): boolean {
    if (!error) {
      return false;
    }
    const message =
      typeof (error as any)?.message === 'string'
        ? (error as any).message
        : typeof error === 'string'
          ? error
          : '';
    if (!message) {
      return false;
    }
    return (
      /screen capture helper exited before becoming ready/i.test(message) ||
      /screen capture helper failed to become ready/i.test(message) ||
      /screencapturekit helper not available/i.test(message) ||
      /desktopCapturer not available/i.test(message)
    );
  }

  private async tryRecoverCaptureTarget(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    streamType: VisualDesktopStreamType;
    label: string;
    key: string;
    captureTarget: DesktopStreamCaptureTarget;
  }): Promise<boolean> {
    const target = params.captureTarget;
    if (target.type !== 'app') {
      return false;
    }
    if (!this.windowManagementService) {
      return false;
    }

    try {
      const windowId = parseNativeWindowReference(target.windowId);
      if (!windowId) return false;
      const resolved = await this.windowManagementService.resolveWindow(windowId, target.appId, { strict: true });
      if (!resolved || resolved.appId !== target.appId ||
          parseNativeWindowReference(resolved.windowNumber ?? resolved.id) !== windowId) return false;
      const numericId = Number(windowId);

      const bounds = resolved.bounds
        ? {
            x: resolved.bounds.x,
            y: resolved.bounds.y,
            width: resolved.bounds.width,
            height: resolved.bounds.height,
          }
        : target.cachedWindowInfo?.bounds;

      target.cachedWindowInfo = {
        ...(target.cachedWindowInfo ?? {}),
        numericId,
        bounds,
        appName: resolved.appName ?? target.cachedWindowInfo?.appName ?? target.appName,
        windowName:
          resolved.title ??
          target.cachedWindowInfo?.windowName ??
          target.windowName ??
          resolved.appName,
        isOnScreen:
          typeof resolved.isOnScreen === 'boolean'
            ? resolved.isOnScreen
            : target.cachedWindowInfo?.isOnScreen,
        lastUpdated: Date.now(),
      };
      target.appName = target.cachedWindowInfo.appName ?? target.appName;
      target.windowName = target.cachedWindowInfo.windowName ?? target.windowName;

      this.desktopStreamCaptureTargets.set(params.key, target);

      console.log(
        `🔁 [DesktopService] Recovered window ${windowId} for stream ${params.streamId}`
      );
      return true;
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to recover capture target after error:', error);
      return false;
    }
  }

  private async stopDesktopCaptureForStream(key: string): Promise<void> {
    const nextToken = (this.desktopStreamCaptureLoopTokens.get(key) ?? 0) + 1;
    this.desktopStreamCaptureLoopTokens.set(key, nextToken);
    const handle = this.desktopStreamCaptureLoopHandles.get(key);
    if (handle) {
      console.log(`   Clearing timeout handle for ${key}`);
      clearTimeout(handle);
    } else {
      console.log(
        `   No timeout handle found for ${key} (may already be stopped or handle was null)`
      );
    }
    this.desktopStreamCaptureLoopHandles.delete(key);
  }

  private async captureFrameForTarget(params: {
    employeeId: string;
    sessionId: string;
    streamId: string;
    streamType: VisualDesktopStreamType;
    label: string;
    captureTarget: DesktopStreamCaptureTarget;
    metadata?: Record<string, unknown>;
    streamTransport?: StreamTransportMode;
  }): Promise<{ hostPath: string; timestamp: number } | null> {
    if (!this.desktopCapturerService) {
      console.warn('⚠️  [DesktopService] WindowRecordingService not available');
      return null;
    }

    const streamIdStr = String(params.streamId ?? '');
    const sanitizedStreamId = this.sanitizeFilenameSegment(streamIdStr, 'stream');
    const resourceId = streamIdStr.split(':').pop();
    if (!resourceId) {
      console.warn('⚠️  [DesktopService] Invalid streamId - no resource ID found');
      return null;
    }

    if (params.captureTarget.type === 'app') {
      await this.refreshAppCaptureTargetMetadata(params.captureTarget);
    }

    const streamTransport = params.streamTransport ?? 'frames';
    const isWebRtcFrame = streamTransport === 'webrtc';
    // ScreenCaptureKit currently emits PNG buffers in WindowRecordingService.
    // Keep stream filenames/mime aligned with real bytes to avoid decode failures.
    const captureFormat: 'webp' | 'jpeg' | 'png' = 'png';
    const quality = 100;
    const timestamp = Date.now();
    const filename = `frame-${timestamp}-${Math.random().toString(36).slice(2, 8)}.${captureFormat}`;
    let hostPath = '';
    let persistedHostPath = '';
    let screenshotBuffer: Buffer | undefined;
    let windowInfoForMetadata: {
      title?: string;
      appName?: string;
      bounds?: { x?: number; y?: number; width?: number; height?: number };
      numericId?: number | string;
      isOnScreen?: boolean;
    } | null = null;

    const baseSegments =
      params.streamType === 'desktop'
        ? ['sessions', params.sessionId, 'desktop', resourceId]
        : ['sessions', params.sessionId, 'app', resourceId];
    const framesDir = this.storageManager.getFullFilePath(
      [...baseSegments, 'live-stream', params.streamType, sanitizedStreamId],
      { ensureDirectory: true }
    );
    persistedHostPath = path.join(framesDir, filename);

    if (params.captureTarget.type === 'display') {
      if (isWebRtcFrame) {
        screenshotBuffer = await this.desktopCapturerService.captureDisplayScreenshotBuffer(
          params.captureTarget.displayId,
          {
            format: captureFormat,
            quality,
            sessionId: params.sessionId,
            allowRetry: false,
          }
        );
        await fs.promises.writeFile(persistedHostPath, screenshotBuffer);
        hostPath = persistedHostPath;
      } else {
        hostPath = persistedHostPath;
        await this.desktopCapturerService.captureDisplayScreenshot(
          params.captureTarget.displayId,
          hostPath,
          {
            format: captureFormat,
            quality,
            sessionId: params.sessionId,
          }
        );
      }
    } else {
      const windowInfo = await this.buildWindowCaptureInfo(params.captureTarget);
      if (!windowInfo) {
        console.warn('⚠️  [DesktopService] Unable to resolve window info for capture');
        return null;
      }
      windowInfoForMetadata = windowInfo;
      if (isWebRtcFrame) {
        screenshotBuffer = await this.desktopCapturerService.captureWindowScreenshotBuffer(
          windowInfo,
          {
            format: captureFormat,
            quality,
            allowFocus: false,
            sessionId: params.sessionId,
            allowRetry: false,
          }
        );
        await fs.promises.writeFile(persistedHostPath, screenshotBuffer);
        hostPath = persistedHostPath;
      } else {
        hostPath = persistedHostPath;
        // Use JPEG at moderate quality to speed up single captures.
        await this.desktopCapturerService.captureWindowScreenshot(windowInfo, hostPath, {
          format: captureFormat,
          quality,
          allowFocus: false,
          sessionId: params.sessionId,
        });
      }
    }

    if (!hostPath) {
      return null;
    }

    const metadataForPublish: Record<string, any> = {
      ...(params.metadata ?? {}),
      streamType: params.streamType,
    };
    // Add identity info to metadata so publishDesktopFrame can derive streamType
    if (params.captureTarget.type === 'app') {
      metadataForPublish.appId = params.captureTarget.appId;
      metadataForPublish.windowId = params.captureTarget.windowId;
      if (!metadataForPublish.appName && params.captureTarget.appName) {
        metadataForPublish.appName = params.captureTarget.appName;
      }
      if (windowInfoForMetadata?.appName && !metadataForPublish.appName) {
        metadataForPublish.appName = windowInfoForMetadata.appName;
      }
      if (windowInfoForMetadata?.title) {
        metadataForPublish.windowTitle = windowInfoForMetadata.title;
      }
    } else {
      metadataForPublish.displayId = params.captureTarget.displayId;
    }

    if (params.captureTarget.type === 'display') {
      try {
        const displayInfo = await this.resolveDisplayInfo(params.captureTarget.displayId);
        if (displayInfo?.bounds) {
          metadataForPublish.displayBounds = { ...displayInfo.bounds };
          if (metadataForPublish.viewportWidth === undefined) {
            metadataForPublish.viewportWidth = displayInfo.bounds.width;
          }
          if (metadataForPublish.viewportHeight === undefined) {
            metadataForPublish.viewportHeight = displayInfo.bounds.height;
          }
          if (displayInfo.bounds.x !== undefined && metadataForPublish.offsetX === undefined) {
            metadataForPublish.offsetX = displayInfo.bounds.x;
          }
          if (displayInfo.bounds.y !== undefined && metadataForPublish.offsetY === undefined) {
            metadataForPublish.offsetY = displayInfo.bounds.y;
          }
        }
      } catch {
        // Ignore display lookup failures - frames will still be published.
      }
    } else {
      const metadataWindowBounds = windowInfoForMetadata?.bounds;
      if (metadataWindowBounds) {
        metadataForPublish.displayBounds = { ...metadataWindowBounds };
        if (metadataForPublish.viewportWidth === undefined) {
          metadataForPublish.viewportWidth = metadataWindowBounds.width;
        }
        if (metadataForPublish.viewportHeight === undefined) {
          metadataForPublish.viewportHeight = metadataWindowBounds.height;
        }
        if (metadataWindowBounds.x !== undefined && metadataForPublish.offsetX === undefined) {
          metadataForPublish.offsetX = metadataWindowBounds.x;
        }
        if (metadataWindowBounds.y !== undefined && metadataForPublish.offsetY === undefined) {
          metadataForPublish.offsetY = metadataWindowBounds.y;
        }
      }
    }

    if (isWebRtcFrame) {
      if (screenshotBuffer) {
        void this.cacheCaptureFrameFromBuffer(
          params.captureTarget,
          screenshotBuffer,
          metadataForPublish,
          captureFormat
        );
      }
    } else {
      void this.cacheCaptureFrame(
        params.captureTarget,
        hostPath,
        metadataForPublish,
        captureFormat
      );
    }

    await this.publishDesktopFrame({
      employeeId: params.employeeId,
      sessionId: params.sessionId,
      streamId: streamIdStr,
      hostPath,
      metadata: metadataForPublish,
      forceFrameBroadcast: metadataForPublish.source === 'user',
    });

    void this.prunePersistedLiveStreamFrames(framesDir);

    return { hostPath, timestamp };
  }

  private async prunePersistedLiveStreamFrames(
    framesDir: string,
    maxFrames = DesktopService.MAX_PERSISTED_LIVE_STREAM_FRAMES
  ): Promise<void> {
    if (!framesDir || maxFrames <= 0) {
      return;
    }

    try {
      const entries = await fs.promises.readdir(framesDir, { withFileTypes: true });
      const frameNames = entries
        .filter(entry => entry.isFile() && entry.name.startsWith('frame-'))
        .map(entry => entry.name)
        .sort();
      if (frameNames.length <= maxFrames) {
        return;
      }

      const staleNames = frameNames.slice(0, frameNames.length - maxFrames);
      await Promise.all(
        staleNames.map(name => fs.promises.rm(path.join(framesDir, name), { force: true }))
      );
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to prune persisted live-stream frames:', error);
    }
  }




  private async buildWindowCaptureInfo(
    target: Extract<DesktopStreamCaptureTarget, { type: 'app' }>
  ): Promise<{
    id: string;
    numericId?: number | string;
    appId: string;
    appName?: string;
    bounds?: { x?: number; y?: number; width: number; height: number };
  } | null> {
    const windowId = this.resolveWindowNumericId(target.windowId);
    if (windowId === null) {
      return null;
    }
    const numericWindowId = windowId;

    let bounds: { x?: number; y?: number; width: number; height: number } | undefined;
    try {
      const windowInfo = await this.getWindowById(numericWindowId, target.appId);
      if (windowInfo?.bounds) {
        bounds = {
          x: windowInfo.bounds.x,
          y: windowInfo.bounds.y,
          width: windowInfo.bounds.width,
          height: windowInfo.bounds.height,
        };
      }
    } catch (error) {
      console.warn('⚠️  [DesktopService] Failed to lookup window bounds for capture:', error);
    }

    return {
      id: this.buildWindowSessionId(numericWindowId),
      numericId: numericWindowId,
      appId: target.appId,
      appName: target.appName ?? target.appId,
      bounds,
    };
  }

  /**
   * Check if desktop automation is available on this platform
   */
  async isAvailable(): Promise<boolean> {
    return await this.automation.isAvailable();
  }

  /**
   * Get detailed availability status including permission state
   */
  async getAvailabilityStatus(): Promise<{
    available: boolean;
    reason?:
      | 'permission_denied'
      | 'permission_unknown'
      | 'not_implemented'
      | 'platform_unsupported';
    message?: string;
  }> {
    if (this.automation.getAvailabilityStatus) {
      return await this.automation.getAvailabilityStatus();
    }
    // Fallback for implementations that don't support detailed status
    const available = await this.automation.isAvailable();
    return {
      available,
      reason: available ? undefined : 'not_implemented',
      message: available
        ? undefined
        : `Desktop automation is not available on ${process.platform}.`,
    };
  }

  /**
   * Request permissions and wait for them to be granted
   * Returns true if permissions are granted within the timeout
   */
  async requestAndWaitForPermissions(options?: {
    timeoutMs?: number;
    pollIntervalMs?: number;
  }): Promise<boolean> {
    if (this.automation.requestAndWaitForPermissions) {
      return await this.automation.requestAndWaitForPermissions(options);
    }
    // Fallback - just check if available
    return await this.automation.isAvailable();
  }

  /**
   * Get the automation method being used
   */
  getAutomationMethod(): string {
    return this.automation.getAutomationMethod();
  }

  /**
   * Get all connected displays information
   */
  async getDisplays(): Promise<DisplayInfo[]> {
    return await this.automation.getDisplays();
  }

  /**
   * Retrieve currently open desktop windows, optionally filtered by app identifier
   */
  async getWindows(appIdentifier?: string): Promise<DesktopWindow[]> {
    // Optimization: If appId is provided, only query windows for that app
    // This is handled by the underlying implementation, but let's ensure it's efficient
    return await this.automation.getWindows(appIdentifier);
  }

  /**
   * Return the current frontmost window, optionally scoped to a specific application.
   * Falls back to the first window in the list if the platform cannot mark frontmost state.
   */
  async getFrontmostWindow(appIdentifier?: string): Promise<DesktopWindow | null> {
    try {
      const windows = await this.getWindows(appIdentifier);
      if (!windows || windows.length === 0) {
        return null;
      }

      return selectFrontmostDesktopWindow(windows);
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to resolve frontmost window:', error);
      return null;
    }
  }

  private toDesktopWindowFromEnumerated(
    window: {
      id: string;
      title: string;
      appName: string;
      ownerName: string;
      appId: string;
      pid?: number;
      isFrontmost?: boolean;
      bounds?: { x: number; y: number; width: number; height: number };
    },
    fallbackAppId?: string
  ): DesktopWindow | null {
    const numericId = Number(window.id);
    if (!Number.isFinite(numericId) || numericId <= 0) {
      return null;
    }
    return {
      id: numericId,
      numericId,
      title: window.title || window.appName || window.ownerName || window.appId,
      appId: window.appId || fallbackAppId || window.appName || '',
      ownerName: window.ownerName || window.appName || window.appId || '',
      ownerProcessId: window.pid,
      bounds: window.bounds ?? { x: 0, y: 0, width: 1, height: 1 },
      isFrontmost: Boolean(window.isFrontmost),
      platform: process.platform,
    };
  }

  /**
   * Find a window by its ID, optionally scoped to a bundle ID
   */
  async getWindowById(windowId: number, appId?: string): Promise<DesktopWindow | null> {
    const matchesId = (window: DesktopWindow): boolean => {
      const rawId = window.id ?? window.numericId;
      const numericId = typeof rawId === 'number' ? rawId : Number(rawId);
      return Number.isFinite(numericId) && numericId === windowId;
    };
    const matchesListedId = (value: unknown): boolean => {
      if (value === windowId || Number(value) === windowId) {
        return true;
      }
      const digits = String(value ?? '').match(/\d+/g);
      return Boolean(digits?.some(part => Number(part) === windowId));
    };
    const fromListedApplications = async (
      applications: Array<{
        name?: string;
        appId?: string;
        windows?: Array<{
          id?: string | number;
          title?: string;
          bounds?: DesktopWindow['bounds'];
          isFrontmost?: boolean;
          windowNumber?: number;
        }>;
      }>
    ): Promise<DesktopWindow | null> => {
      for (const app of applications) {
        for (const window of app.windows ?? []) {
          if (!matchesListedId(window.id) && !matchesListedId(window.windowNumber)) {
            continue;
          }
          const converted = this.toDesktopWindowFromEnumerated(
            {
              id: String(window.id ?? window.windowNumber ?? windowId),
              title: window.title || '',
              appName: app.name || '',
              ownerName: app.name || '',
              appId: app.appId || '',
              isFrontmost: Boolean(window.isFrontmost),
              bounds: window.bounds ?? { x: 0, y: 0, width: 1, height: 1 },
            },
            appId || app.appId
          );
          if (converted) {
            return converted;
          }
        }
      }
      return null;
    };
    // Prefer the same snapshot `p1_desktop list` uses. Do not depend on DI for this:
    // the list tool imports `listRunningApplications` directly from `./window`.
    if (typeof this.windowManagementService?.listRunningApplications === 'function') {
      try {
        const listed = await fromListedApplications(
          (await this.windowManagementService.listRunningApplications()) ?? []
        );
        // macOS app input must bind the exact native process. Application summaries
        // omit pid; continue to the native window lookup instead of losing ownership.
        if (listed && (process.platform !== 'darwin' || listed.ownerProcessId)) {
          return listed;
        }
      } catch (error) {
        console.warn('⚠️ [DesktopService] Listed-window lookup failed:', error);
      }
    }
    if (process.platform === 'win32') {
      try {
        const listed = await fromListedApplications((await listWindowRunningApplications()) ?? []);
        if (listed) {
          return listed;
        }
      } catch (error) {
        console.warn('⚠️ [DesktopService] Direct listed-window lookup failed:', error);
      }
    }
    if (typeof this.windowManagementService?.getWindowById === 'function') {
      try {
        const enumerated = await this.windowManagementService.getWindowById(windowId, {
          includeOffScreen: true,
        });
        const converted = enumerated ? this.toDesktopWindowFromEnumerated(enumerated, appId) : null;
        if (converted) {
          return converted;
        }
      } catch (error) {
        console.warn('⚠️ [DesktopService] Direct windowId lookup failed:', error);
      }
    }
    if (typeof this.automation.inspectWindowHandle === 'function') {
      try {
        const inspected = await this.automation.inspectWindowHandle(windowId);
        if (inspected) {
          if (appId && !inspected.appId) {
            inspected.appId = appId;
          }
          return inspected;
        }
      } catch (error) {
        console.warn('⚠️ [DesktopService] Window handle inspection failed:', error);
      }
    }
    // Native enumerators and serialized SDK responses can surface CGWindow IDs as either
    // numbers or decimal strings. Treat both representations as the same canonical numeric
    // identity so an ID returned by `list` is always accepted by the next targeted action.
    if (appId) {
      const scoped = await this.getWindows(appId);
      const scopedMatch = scoped.find(matchesId);
      if (scopedMatch) {
        return scopedMatch;
      }
    }
    // Windows hwnds are globally unique. If the appId/appName filter dropped a window
    // that `list` just returned (for example cmd.exe vs "Windows Command Processor"),
    // resolve it from the unscoped snapshot instead of failing the click.
    const windows = await this.getWindows();
    return windows.find(matchesId) ?? null;
  }

  /**
   * Focus a specific window
   */
  async focusWindow(
    appIdentifier: string,
    windowId: number,
    processName: string,
    processId?: number
  ): Promise<boolean> {
    this.checkPlatformSupported();
    const caller = new Error().stack
      ?.split('\n')
      .slice(2)
      .find(line => !line.includes('desktop-automation-service'))
      ?.trim();
    console.info(
      '[FocusAudit]',
      JSON.stringify({
        appIdentifier,
        windowId,
        processName,
        processId: processId ?? null,
        sessionId: getSessionIdFromContext() ?? null,
        caller: caller ?? null,
      })
    );
    return await this.automation.focusWindow(windowId, appIdentifier, processName, processId);
  }

  /**
   * Set window position and/or size
   */
  async setWindowBounds(
    windowId: number,
    appId: string,
    bounds: { x: number; y: number; width: number; height: number },
    ensureVisible: boolean = true,
    windowHint?: DesktopWindow
  ): Promise<boolean> {
    this.checkPlatformSupported();

    // If ensureVisible is true, adjust bounds to ensure window is on screen
    const adjustedBounds = { ...bounds };
    if (ensureVisible) {
      const displays = await this.getDisplays();
      const primaryDisplay = displays.find(d => d.primary) || displays[0];
      if (primaryDisplay) {
        const { bounds: screenBounds } = primaryDisplay;

        // Ensure window is not off-screen to the left or top
        adjustedBounds.x = Math.max(screenBounds.x, adjustedBounds.x);
        adjustedBounds.y = Math.max(screenBounds.y, adjustedBounds.y);

        // Ensure window is not off-screen to the right or bottom
        // Leave at least 100px visible
        const maxX = screenBounds.x + screenBounds.width - 100;
        const maxY = screenBounds.y + screenBounds.height - 100;
        adjustedBounds.x = Math.min(maxX, adjustedBounds.x);
        adjustedBounds.y = Math.min(maxY, adjustedBounds.y);

        // Ensure width and height fit on screen
        adjustedBounds.width = Math.min(adjustedBounds.width, screenBounds.width);
        adjustedBounds.height = Math.min(adjustedBounds.height, screenBounds.height);
      }
    }

    return await this.automation.setWindowBounds(windowId, appId, adjustedBounds, windowHint);
  }

  /**
   * Validate coordinates are within screen bounds
   */
  async validateCoordinates(x: number, y: number): Promise<CoordinateValidation> {
    const displays = await this.getDisplays();

    // Check if coordinates fall within any display
    for (const display of displays) {
      const { bounds } = display;
      if (
        x >= bounds.x &&
        x < bounds.x + bounds.width &&
        y >= bounds.y &&
        y < bounds.y + bounds.height
      ) {
        return { valid: true };
      }
    }

    // If not within any display, provide suggestion
    const totalBounds = displays.reduce(
      (acc, display) => ({
        minX: Math.min(acc.minX, display.bounds.x),
        minY: Math.min(acc.minY, display.bounds.y),
        maxX: Math.max(acc.maxX, display.bounds.x + display.bounds.width),
        maxY: Math.max(acc.maxY, display.bounds.y + display.bounds.height),
      }),
      { minX: 0, minY: 0, maxX: 0, maxY: 0 }
    );

    return {
      valid: false,
      reason: ERROR_MESSAGES.INVALID_COORDINATES,
      suggestedBounds: totalBounds,
    };
  }

  /**
   * Register a new screen recording
   */
  registerRecording(sessionId: string, state: RecordingState): void {
    this.recordings.set(sessionId, state);
    verboseLog(
      `🎥 [DesktopService] Registered recording for session ${sessionId} (PID: ${state.pid})`
    );
  }

  /**
   * Get active recording for a session
   */
  getRecording(sessionId: string): RecordingState | undefined {
    return this.recordings.get(sessionId);
  }

  /**
   * Remove recording from tracking
   */
  removeRecording(sessionId: string): void {
    this.recordings.delete(sessionId);
    void this.clearPersistedRecording(sessionId);
    verboseLog(`🗑️  [DesktopService] Removed recording for session ${sessionId}`);
  }

  /**
   * Get all active recordings
   */
  getAllRecordings(): RecordingState[] {
    return Array.from(this.recordings.values());
  }

  /**
   * Stop a recording by killing its process
   */
  async stopRecording(recording: RecordingState | number): Promise<void> {
    await stopRecordingProcess(recording);
  }

  /**
   * Cleanup all recordings (called on shutdown)
   */
  async cleanupAllRecordings(): Promise<void> {
    const recordings = this.getAllRecordings();

    for (const recording of recordings) {
      try {
        await this.stopRecording(recording);
        this.recordings.delete(recording.sessionId);
        await this.clearPersistedRecording(recording.sessionId);
        verboseLog(`🗑️  [DesktopService] Removed recording for session ${recording.sessionId}`);
      } catch (error) {
        console.error(
          `⚠️ [DesktopService] Failed to cleanup recording for session ${recording.sessionId}:`,
          error
        );
      }
    }

    verboseLog(`🧹 [DesktopService] Cleaned up ${recordings.length} recordings`);

    for (const key of Array.from(this.activeDesktopStreams.values())) {
      if (!this.liveStreamControllerService) {
        break;
      }
      const [employeeId, sessionId, streamId] = key.split(':');
      if (employeeId && sessionId && streamId) {
        await this.stopDesktopStream(employeeId, sessionId, streamId);
      }
    }
  }

  /** Stop background work before HMR discards this service graph. */
  disposeForHmr(): void {
    if (this.disposedForHmr) return;
    this.disposedForHmr = true;
    this.systemPrompts.close();

    if (this.recordingLivenessSweepHandle) {
      clearInterval(this.recordingLivenessSweepHandle);
      this.recordingLivenessSweepHandle = null;
    }
    if (this.deviceThumbnailCaptureHandle) {
      clearInterval(this.deviceThumbnailCaptureHandle);
      this.deviceThumbnailCaptureHandle = null;
    }
    if (this.deviceThumbnailInitialCaptureHandle) {
      clearTimeout(this.deviceThumbnailInitialCaptureHandle);
      this.deviceThumbnailInitialCaptureHandle = null;
    }

    for (const handle of this.desktopStreamCaptureLoopHandles.values()) {
      if (handle) clearTimeout(handle);
    }
    this.desktopStreamCaptureLoopHandles.clear();
    this.desktopStreamCaptureLoopTokens.clear();
    this.captureCache.clear();
    this.activeDesktopStreams.clear();
    this.interactiveStreams.clear();
    this.pausedDesktopStreams.clear();
    this.alwaysOnDesktopStreams.clear();
    desktopServiceInstances.delete(this);
  }

  /**
   * Check if current platform is supported for desktop automation
   */
  checkPlatformSupported(): void {
    const supported = ['darwin', 'win32', 'linux'];
    if (!supported.includes(process.platform)) {
      throw new Error(`Desktop automation is not supported on platform: ${process.platform}`);
    }
  }

  /**
   * @deprecated Use checkPlatformSupported() instead
   * Kept for backwards compatibility
   */
  checkMacOS(): void {
    if (process.platform !== 'darwin') {
      throw new Error(ERROR_MESSAGES.NOT_MACOS);
    }
  }

  /**
   * Click at screen coordinates
   * Delegates to platform-specific automation implementation
   */
  async click(x: number, y: number, clickType: ClickActionType, holdMs?: number): Promise<void> {
    if (clickType === 'touchpad_expand') {
      await this.touchpadExpand(x, y);
      return;
    }

    return await this.automation.click(x, y, clickType, holdMs);
  }

  /**
   * Perform the macOS touchpad expand (smart zoom) gesture at the current cursor location
   */
  async touchpadExpand(x: number, y: number): Promise<void> {
    this.checkPlatformSupported();

    if (typeof this.automation.touchpadExpand === 'function') {
      await this.automation.touchpadExpand(x, y);
      return;
    }

    throw new Error('Touchpad expand gesture is not supported on this platform.');
  }

  /**
   * Type text with optional delay between characters
   * Delegates to platform-specific automation implementation
   */
  async type(text: string, delay: number = 0): Promise<void> {
    return await this.automation.type(text, delay);
  }

  /**
   * Send a key code with optional modifiers to the frontmost application.
   * Uses Swift/CoreGraphics on macOS.
   * @param keyCode - The virtual key code (e.g., 36 for Return, 5 for G)
   * @param modifiers - Optional modifier keys
   */
  async sendKey(keyCode: number, modifiers?: KeyModifierState): Promise<void> {
    const macAutomation = this.getMacAutomation();
    if (!macAutomation || typeof macAutomation.sendKey !== 'function') {
      throw new Error('sendKey is only supported on macOS');
    }
    return await macAutomation.sendKey(keyCode, modifiers);
  }

  async sendKeyAction(options: {
    keys: string[];
    action?: DesktopKeyAction;
    holdMs?: number;
    modifiers?: KeyModifierState;
  }): Promise<void> {
    const keys = options.keys
      .map(key => (typeof key === 'string' ? key.trim().toLowerCase() : ''))
      .filter(key => key.length > 0);
    if (keys.length === 0) {
      throw new Error('At least one key is required');
    }

    const action = options.action ?? 'press';
    const modifiers = options.modifiers;
    const hasModifiers = Boolean(
      modifiers?.shift || modifiers?.control || modifiers?.option || modifiers?.command
    );
    const holdMs = Math.max(0, Math.round(options.holdMs ?? DEFAULT_KEY_HOLD_MS));

    if (action === 'down') {
      if (!hasModifiers) {
        await this.sendModifierEvents('down', modifiers);
      }
      for (const key of keys) {
        await this.automation.keyEvent(key, 'down', hasModifiers ? modifiers : undefined);
      }
      return;
    }

    if (action === 'up') {
      for (const key of [...keys].reverse()) {
        await this.automation.keyEvent(key, 'up', hasModifiers ? modifiers : undefined);
      }
      if (!hasModifiers) {
        await this.sendModifierEvents('up', modifiers);
      }
      return;
    }

    if (!hasModifiers) {
      await this.sendModifierEvents('down', modifiers);
    }
    for (const key of keys) {
      await this.automation.keyEvent(key, 'down', hasModifiers ? modifiers : undefined);
    }
    if (holdMs > 0) {
      await new Promise(resolve => setTimeout(resolve, holdMs));
    }
    for (const key of [...keys].reverse()) {
      await this.automation.keyEvent(key, 'up', hasModifiers ? modifiers : undefined);
    }
    if (!hasModifiers) {
      await this.sendModifierEvents('up', modifiers);
    }
  }

  // =============================================================================
  // Background Input Methods
  // These methods send input directly to a process without bringing it to the
  // foreground, enabling non-disruptive automation where supported.
  // =============================================================================

  /**
   * Type text into a specific process without bringing it to foreground (macOS only).
   * Uses CGEventPostToPid for non-disruptive background input.
   *
   * @param pid - Process ID to send keystrokes to
   * @param text - Text to type
   * @param options - Optional settings for typing behavior
   * @returns Result indicating success or failure
   */
  async typeToProcess(
    pid: number,
    text: string,
    options?: { charDelayMs?: number; pressEnter?: boolean; windowNumber?: number; sensitive?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'typeToProcess')) {
      return {
        success: false,
        error: 'Background typing is not supported on this platform',
      };
    }
    return await this.automation.typeToProcess(pid, text, options);
  }

  async replaceTextInProcess(
    pid: number,
    text: string,
    options: { windowNumber: number; pressEnter?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'replaceTextInProcess')) {
      return {
        success: false,
        error: 'Verified exact-window text replacement is not supported on this platform',
      };
    }
    return await this.automation.replaceTextInProcess(pid, text, options);
  }

  async replaceBrowserAddressInProcess(
    pid: number,
    text: string,
    options: { windowNumber: number; pressEnter?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'replaceBrowserAddressInProcess')) {
      return {
        success: false,
        error: 'Verified browser address replacement is not supported on this platform',
      };
    }
    return await this.automation.replaceBrowserAddressInProcess(pid, text, options);
  }

  /**
   * Click at coordinates within a specific process without bringing it to foreground (macOS only).
   * Uses CGEventPostToPid for non-disruptive background input.
   *
   * @param pid - Process ID to send click to
   * @param x - X coordinate (relative to window origin)
   * @param y - Y coordinate (relative to window origin)
   * @param clickType - Type of click (left, right, double)
   * @returns Result indicating success or failure
   */
  async clickInProcess(
    pid: number,
    x: number,
    y: number,
    clickType?: 'left' | 'right' | 'double',
    options?: { windowNumber?: number }
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'clickInProcess')) {
      return {
        success: false,
        error: 'Background clicking is not supported on this platform',
      };
    }
    return await this.automation.clickInProcess(pid, x, y, clickType, options);
  }

  /**
   * Scroll within a specific process without bringing it to foreground (macOS only).
   * Uses CGEventPostToPid for non-disruptive background input.
   *
   * @param pid - Process ID to send the scroll event to
   * @param amount - Scroll distance in pixels
   * @param direction - Scroll direction
   * @returns Result indicating success or failure
   */
  async scrollInProcess(
    pid: number,
    amount: number,
    direction: 'up' | 'down' | 'left' | 'right'
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'scrollInProcess')) {
      return {
        success: false,
        error: 'Background scrolling is not supported on this platform',
      };
    }
    return await this.automation.scrollInProcess(pid, amount, direction);
  }

  /**
   * Send a key event to a specific process without bringing it to foreground (macOS only).
   * Uses CGEventPostToPid for non-disruptive background input.
   *
   * @param pid - Process ID to send key to
   * @param keyCode - macOS virtual key code
   * @param modifiers - Optional modifier keys
   * @returns Result indicating success or failure
   */
  async sendKeyToProcess(
    pid: number,
    keyCode: number | DesktopKey,
    options?: KeyModifierState & { windowNumber?: number }
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'sendKeyToProcess')) {
      return {
        success: false,
        error: 'Background key sending is not supported on this platform',
      };
    }
    const resolvedKeyCode = typeof keyCode === 'number' ? keyCode : this.resolveKeyCode(keyCode);
    return await this.automation.sendKeyToProcess(pid, resolvedKeyCode, options);
  }

  /**
   * Get the process ID (PID) of a running application by its bundle ID (macOS only).
   *
   * @param bundleId - Bundle identifier of the application (e.g., "com.apple.Terminal")
   * @returns Process ID if found, null otherwise
   */
  async getPidByBundleId(appId: string): Promise<number | null> {
    if (!automationHasMethod(this.automation, 'getPidByBundleId')) {
      return null;
    }
    return await this.automation.getPidByBundleId(appId);
  }

  async openTerminalWindow(options: {
    workingDirectory?: string;
    initialCommand?: string;
    terminalApp?: TerminalAppTarget;
  }): Promise<void> {
    const homeDir = os.homedir();
    const expandedWorkingDir =
      options.workingDirectory && options.workingDirectory.trim().length > 0
        ? options.workingDirectory.replace(/^~/, homeDir)
        : homeDir;
    const normalizedCommand = options.initialCommand?.trim();
    const targetApp: TerminalAppTarget = options.terminalApp ?? 'terminal';

    if (process.platform === 'darwin') {
      if (targetApp === 'terminal') {
        const tempDir = path.join(os.tmpdir(), 'aglit-terminal-launch');
        await fs.promises.mkdir(tempDir, { recursive: true });

        const scriptId = `launch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.sh`;
        const scriptPath = path.join(tempDir, scriptId);
        const scriptLines = ['#!/bin/bash', `cd "${expandedWorkingDir}"`];
        if (normalizedCommand) {
          scriptLines.push(normalizedCommand);
        }
        scriptLines.push('exec "$SHELL"');

        await fs.promises.writeFile(scriptPath, `${scriptLines.join('\n')}\n`, { mode: 0o755 });
        const escapedPath = scriptPath.replace(/"/g, '\\"');
        const osaCommand =
          `osascript -e 'tell application "Terminal" to do script "bash ${escapedPath}"' ` +
          `-e 'tell application "Terminal" to activate'`;

        try {
          await execAsync(osaCommand);
        } finally {
          setTimeout(() => {
            fs.promises.unlink(scriptPath).catch(() => undefined);
          }, 5000);
        }
        return;
      }

      if (targetApp === 'iterm2') {
        const shellCommands = [`cd "${expandedWorkingDir}"`];
        if (normalizedCommand) {
          shellCommands.push(normalizedCommand);
        }
        shellCommands.push('exec $SHELL');
        const combined = shellCommands.join(' && ');
        const osaScript = [
          'tell application "iTerm"',
          'activate',
          'set newWindow to (create window with default profile)',
          'tell current session of newWindow',
          `write text "${escapeAppleScriptLiteral(combined)}"`,
          'end tell',
          'end tell',
        ].join('\n');
        await execAsync(`osascript -e ${JSON.stringify(osaScript)}`);
        return;
      }
    }

    if (process.platform === 'win32') {
      const tempDir = path.join(os.tmpdir(), 'aglit-terminal-launch');
      await fs.promises.mkdir(tempDir, { recursive: true });

      const scriptId = `launch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.cmd`;
      const scriptPath = path.join(tempDir, scriptId);
      const scriptLines = ['@echo off', `cd /d "${expandedWorkingDir}"`];
      if (normalizedCommand) {
        scriptLines.push(normalizedCommand);
      }
      await fs.promises.writeFile(scriptPath, `${scriptLines.join('\r\n')}\r\n`, 'utf8');

      await new Promise<void>((resolve, reject) => {
        const launcher = spawn(
          'cmd.exe',
          ['/d', '/s', '/c', 'start', '', 'cmd.exe', '/k', scriptPath],
          {
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          }
        );

        let settled = false;
        const settle = (callback: () => void) => {
          if (settled) return;
          settled = true;
          callback();
        };

        launcher.once('error', error => {
          settle(() => reject(error));
        });

        launcher.once('spawn', () => {
          launcher.unref();
          settle(() => resolve());
        });
      });

      setTimeout(() => {
        fs.promises.unlink(scriptPath).catch(() => undefined);
      }, 15_000);
      return;
    }

    const terminals = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'xterm'];
    const shellCommands = [`cd "${expandedWorkingDir}"`];
    if (normalizedCommand) {
      shellCommands.push(normalizedCommand);
    }
    shellCommands.push('exec bash');
    const shellPayload = shellCommands.join(' && ');

    for (const terminal of terminals) {
      try {
        await execAsync(`which ${terminal}`);
        if (terminal === 'xterm') {
          await execAsync(`${terminal} -e bash -lc ${JSON.stringify(shellPayload)}`);
        } else {
          await execAsync(
            `${terminal} --working-directory="${expandedWorkingDir}" -e bash -lc ${JSON.stringify(shellPayload)}`
          );
        }
        return;
      } catch {
        // Try next terminal emulator
      }
    }

    throw new Error('No supported terminal emulator found on this system');
  }

  async pressKey(options: {
    key: DesktopKey;
    appId?: string | null;
    windowId?: number | null;
    pid?: number | null;
    modifiers?: KeyModifierState;
  }): Promise<boolean> {
    if (!automationHasMethod(this.automation, 'sendKeyToProcess')) {
      throw new Error('Key input automation is not available on this platform');
    }

    const targetPid = await this.resolveTargetPid({
      pid: options.pid,
      appId: options.appId ?? null,
      windowId: options.windowId ?? null,
    });

    if (!targetPid) {
      throw new Error('Unable to resolve target process for key input');
    }

    const keyCode = this.resolveKeyCode(options.key);
    const result = await this.automation.sendKeyToProcess(targetPid, keyCode, {
      ...options.modifiers,
      ...(options.windowId ? { windowNumber: options.windowId } : {}),
    });
    return result?.success !== false;
  }

  /**
   * Move cursor to coordinates
   * Delegates to platform-specific automation implementation
   */
  async moveCursor(x: number, y: number): Promise<void> {
    return await this.automation.moveCursor(x, y);
  }

  async moveCursorInProcess(
    pid: number,
    x: number,
    y: number
  ): Promise<{ success: boolean; error?: string }> {
    if (!automationHasMethod(this.automation, 'moveCursorInProcess')) {
      return { success: false, error: 'Process-scoped cursor movement is not supported' };
    }
    return await this.automation.moveCursorInProcess(pid, x, y);
  }

  /**
   * Scroll in a direction
   * Delegates to platform-specific automation implementation
   */
  async scroll(amount: number, direction: 'up' | 'down' | 'left' | 'right'): Promise<void> {
    return await this.automation.scroll(amount, direction);
  }

  /**
   * Drag from one point to another
   * Delegates to platform-specific automation implementation
   */
  async drag(fromX: number, fromY: number, toX: number, toY: number): Promise<void> {
    return await this.automation.drag(fromX, fromY, toX, toY);
  }

  async mouseDown(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    if (this.automation.mouseDown) {
      return await this.automation.mouseDown(x, y, clickType);
    }
    return await this.automation.click(x, y, clickType, 60);
  }

  async mouseDrag(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    if (this.automation.mouseDrag) {
      return await this.automation.mouseDrag(x, y, clickType);
    }
    return await this.automation.moveCursor(x, y);
  }

  async mouseUp(x: number, y: number, clickType: ClickType = 'left'): Promise<void> {
    if (this.automation.mouseUp) {
      return await this.automation.mouseUp(x, y, clickType);
    }
    return await this.automation.moveCursor(x, y);
  }

  /**
   * Get cursor position
   * Delegates to platform-specific automation implementation
   */
  async getCursorPosition(): Promise<{ x: number; y: number }> {
    return await this.automation.getCursorPosition();
  }

  async getCursorShape(): Promise<Awaited<
    ReturnType<NonNullable<IDesktopAutomation['getCursorShape']>>
  > | null> {
    if (automationHasMethod(this.automation, 'getCursorShape')) {
      return await this.automation.getCursorShape();
    }
    return null;
  }

  async openApplicationWithAutomation(
    options: DesktopApplicationLaunchOptions
  ): Promise<DesktopApplicationLaunchResult | null> {
    if (automationHasMethod(this.automation, 'openApplication')) {
      return await this.automation.openApplication(options);
    }
    return null;
  }

  async closeApplication(appId: string, force?: boolean): Promise<void> {
    if (automationHasMethod(this.automation, 'closeApplication')) {
      return await this.automation.closeApplication(appId, force);
    }
    throw new Error('closeApplication is not supported on this platform');
  }

  /**
   * Open a URL in the default or specified browser.
   * Delegates to the platform automation backend (open/start/xdg-open).
   */
  async openUrl(
    url: string,
    options?: { browserAppId?: string; background?: boolean }
  ): Promise<{ success: boolean; error?: string }> {
    if (automationHasMethod(this.automation, 'openUrl')) {
      return await this.automation.openUrl(url, options);
    }
    // Fallback: use child_process for the current platform
    try {
      const { exec } = await import('child_process');
      const { promisify } = await import('util');
      const execAsync = promisify(exec);

      if (process.platform === 'darwin') {
        await execAsync(`open "${url}"`, { timeout: 10000 });
      } else if (process.platform === 'win32') {
        await execAsync(`start "" "${url.replace(/"/g, '%22')}"`, { timeout: 10000 });
      } else {
        await execAsync(`xdg-open "${url}"`, { timeout: 10000 });
      }
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message || String(error) };
    }
  }

  /**
   * Close a specific window by ID within an application
   */
  async closeWindow(appId: string, windowId: number | string): Promise<void> {
    if (automationHasMethod(this.automation, 'closeWindow')) {
      return await this.automation.closeWindow(appId, windowId);
    }
    // Fallback: close the entire application
    console.warn(
      `⚠️ [DesktopService] closeWindow not implemented, falling back to closeApplication`
    );
    return await this.closeApplication(appId, false);
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[] | null> {
    if (automationHasMethod(this.automation, 'listRunningApplications')) {
      return await this.automation.listRunningApplications();
    }
    return null;
  }

  async prepareSystemPromptInput(): Promise<void> {
    if (!automationHasMethod(this.automation, 'prepareSystemPromptInput')) {
      throw Error('Guarded system prompt input is unavailable');
    }
    await this.automation.prepareSystemPromptInput();
  }

  async captureSystemPromptFrame(
    scope: SystemPromptScope,
    prompt: { app_id: string; window_id: number; pid: number }
  ): Promise<string | null> {
    if (!this.desktopCapturerService) return null;
    // Use the same native identity snapshot as prompt inspection. The general
    // window lookup can return application-list entries without an owner PID.
    const matches = (await this.getWindows(prompt.app_id)).filter(window =>
      Number(window.id) === prompt.window_id && window.ownerProcessId === prompt.pid &&
      window.appId === prompt.app_id
    );
    if (matches.length !== 1) return null;
    const window = matches[0];
    const buffer = await this.desktopCapturerService.captureWindowScreenshotBuffer({
      id: String(prompt.window_id), numericId: prompt.window_id,
      appId: prompt.app_id, appName: window.ownerName, bounds: window.bounds,
    }, {
      format: 'png', allowFocus: false, allowRetry: false, sessionId: scope.sessionId,
    });
    const filename = `prompt-${randomUUID()}.png`;
    const directory = this.storageManager.getFullFilePath(
      ['agents', scope.employeeId, 'sessions', scope.sessionId, 'system-prompts'],
      { ensureDirectory: true }
    );
    await fs.promises.writeFile(path.join(directory, filename), buffer, { flag: 'wx', mode: 0o600 });
    return `/session-assets/${encodeURIComponent(scope.employeeId)}/${encodeURIComponent(scope.sessionId)}/system-prompts/${filename}`;
  }

  async inspectSystemPrompt(scope: SystemPromptScope, authorize: () => Promise<void>,
    signal?: AbortSignal, targetAppId?: string) {
    return this.systemPrompts.inspect(scope, authorize, signal, targetAppId);
  }

  async respondSystemPrompt(scope: SystemPromptScope, challengeId: string, response: 'allow_once' | 'deny',
    authorize: () => Promise<void>, credential: () => Promise<SystemPromptCredential | null>, signal?: AbortSignal) {
    return this.systemPrompts.respond(scope, challengeId, response, authorize, credential, signal);
  }

  closeSystemPrompts(scope: SystemPromptScope): void { this.systemPrompts.close(scope); }

  async getAccessibilityTree(
    request: AccessibilityTreeRequest
  ): Promise<AccessibilityTreeResponse | null> {
    if (automationHasMethod(this.automation, 'getAccessibilityTree')) {
      return await this.automation.getAccessibilityTree(request);
    }
    return null;
  }

  /**
   * Select a menu item on the target application or system menu bar
   */
  async selectMenuItem(request: MenuSelectionRequest): Promise<boolean> {
    return await this.automation.selectMenuItem(request);
  }

  /**
   * Inspect menu structure metadata for grounding and planning
   */
  async getMenuStructure(request: MenuStructureRequest): Promise<MenuItemNode[]> {
    return await this.automation.getMenuStructure(request);
  }

  /**
   * Session history management methods
   */

  private resolveKeyCode(key: DesktopKey): number {
    const method = this.automation.getAutomationMethod() as AutomationMethod;
    const keyCode = DESKTOP_KEY_CODE_MAP[key]?.[method];
    if (typeof keyCode !== 'number') {
      throw new Error(`Key "${key}" is not supported for automation method ${method}`);
    }
    return keyCode;
  }

  private async sendModifierEvents(direction: 'down' | 'up', modifiers?: KeyModifierState) {
    if (!modifiers) {
      return;
    }

    const ordered: Array<{ enabled: boolean | undefined; key: string }> = [
      { enabled: modifiers.command, key: 'command' },
      { enabled: modifiers.control, key: 'control' },
      { enabled: modifiers.option, key: 'option' },
      { enabled: modifiers.shift, key: 'shift' },
    ];

    const active = ordered.filter(entry => entry.enabled);
    const sequence = direction === 'down' ? active : [...active].reverse();
    for (const entry of sequence) {
      await this.automation.keyEvent(entry.key, direction);
    }
  }

  private async resolveTargetPid(options: {
    pid?: number | null;
    appId?: string | null;
    windowId?: number | null;
  }): Promise<number | null> {
    if (typeof options.pid === 'number' && Number.isFinite(options.pid) && options.pid > 0) {
      return options.pid;
    }

    if (options.windowId !== undefined && options.windowId !== null) {
      const window = await this.getWindowById(options.windowId, options.appId ?? undefined);
      if (window?.ownerProcessId) {
        return window.ownerProcessId;
      }
    }

    if (options.appId) {
      const pid = await this.getPidByBundleId(options.appId);
      if (pid) {
        return pid;
      }
    }

    const frontmostWindow = await this.getFrontmostWindow(options.appId ?? undefined);
    return frontmostWindow?.ownerProcessId ?? null;
  }

  private getAgentHistoryMap(employeeId: string): Map<string, DesktopSessionRecord> {
    let history = this.sessionHistory.get(employeeId);
    if (!history) {
      history = new Map();
      this.sessionHistory.set(employeeId, history);
      // Load persisted history from disk
      this.loadSessionHistoryFromDisk(employeeId, history);
    }
    return history;
  }

  private getSessionHistoryFilePath(employeeId: string): string {
    const storageManager = this.storageManager as FileStorageManager;
    const userDataRoot = storageManager.userDataPath;
    const historyDir = path.join(userDataRoot, '.desktop-session-history');
    if (!fs.existsSync(historyDir)) {
      fs.mkdirSync(historyDir, { recursive: true });
    }
    return path.join(historyDir, `${employeeId}.json`);
  }

  private loadSessionHistoryFromDisk(
    employeeId: string,
    history: Map<string, DesktopSessionRecord>
  ): void {
    try {
      const historyPath = this.getSessionHistoryFilePath(employeeId);
      if (fs.existsSync(historyPath)) {
        const data = fs.readFileSync(historyPath, 'utf-8');
        const records: DesktopSessionRecord[] = JSON.parse(data);
        for (const record of records) {
          history.set(record.sessionId, record);
        }
        verboseLog(
          `📂 [DesktopService] Loaded ${records.length} session records for agent ${employeeId}`
        );
      }
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to load session history for ${employeeId}:`, error);
    }
  }

  private saveSessionHistoryToDisk(employeeId: string): void {
    try {
      const history = this.sessionHistory.get(employeeId);
      if (!history || history.size === 0) {
        return;
      }

      const records = Array.from(history.values());
      const historyPath = this.getSessionHistoryFilePath(employeeId);
      fs.writeFileSync(historyPath, JSON.stringify(records, null, 2), 'utf-8');
      verboseLog(
        `💾 [DesktopService] Saved ${records.length} session records for agent ${employeeId}`
      );
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to save session history for ${employeeId}:`, error);
    }
  }

  /**
   * Register session start in history
   */
  registerSessionStart(
    sessionId: string,
    employeeId: string,
    appName?: string,
    appId?: string,
    display?: number
  ): void {
    const history = this.getAgentHistoryMap(employeeId);
    const record: DesktopSessionRecord = {
      sessionId,
      employeeId,
      startTime: new Date().toISOString(),
      status: 'active',
      appName,
      appId,
      display,
    };
    history.set(sessionId, record);
    this.saveSessionHistoryToDisk(employeeId);
    verboseLog(`📝 [DesktopService] Registered session start: ${sessionId}`);
  }

  /**
   * Finalize session with recording paths
   */
  finalizeSession(
    sessionId: string,
    employeeId: string,
    recordingPath?: string,
    thumbnailPath?: string,
    status: 'ended' | 'failed' = 'ended'
  ): void {
    const history = this.getAgentHistoryMap(employeeId);
    let record = history.get(sessionId);

    if (!record) {
      // Create record if it doesn't exist
      record = {
        sessionId,
        employeeId,
        startTime: new Date().toISOString(),
        status,
      };
      history.set(sessionId, record);
    }

    const endTime = new Date();
    record.endTime = endTime.toISOString();
    record.status = status;
    record.recordingPath = recordingPath;
    record.thumbnailPath = thumbnailPath;

    if (record.startTime) {
      const startTime = new Date(record.startTime);
      record.duration = Math.round((endTime.getTime() - startTime.getTime()) / 1000);
    }

    this.saveSessionHistoryToDisk(employeeId);
    verboseLog(`✅ [DesktopService] Finalized session: ${sessionId}`);
  }

  /**
   * Get all sessions for an agent
   */
  getAgentSessions(employeeId: string): DesktopSessionRecord[] {
    const history = this.getAgentHistoryMap(employeeId);
    return Array.from(history.values()).sort(
      (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
    );
  }

  /**
   * Get a specific session
   */
  getSession(sessionId: string, employeeId: string): DesktopSessionRecord | undefined {
    const history = this.getAgentHistoryMap(employeeId);
    return history.get(sessionId);
  }

  /**
   * Get all sessions across all agents
   */
  getAllSessions(): DesktopSessionRecord[] {
    const allSessions: DesktopSessionRecord[] = [];
    for (const history of this.sessionHistory.values()) {
      allSessions.push(...Array.from(history.values()));
    }
    return allSessions.sort(
      (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
    );
  }

  /**
   * Get session folder path for desktop recordings
   */
  getSessionFolderPath(
    sessionId: string,
    employeeId: string,
    category: 'desktop' | 'app' = 'desktop'
  ): string {
    if (!employeeId) {
      throw new Error('Agent ID is required for desktop session management');
    }
    const categoryDir = category === 'app' ? 'apps' : 'desktop';
    return this.storageManager.getFullFilePath(['sessions', sessionId, categoryDir], {
      ensureDirectory: true,
    });
  }

  /**
   * Generate session asset URI for a file
   */
  generateSessionAssetUri(
    sessionId: string,
    employeeId: string,
    filename: string,
    category: 'desktop' | 'app' = 'desktop'
  ): string {
    const encodedAgent = encodeURIComponent(employeeId);
    const encodedSession = encodeURIComponent(sessionId);
    const encodedFilename = encodeURIComponent(filename);
    const categorySegment = category === 'app' ? 'apps' : 'desktop';
    return `/session-assets/sessions/${encodedSession}/${categorySegment}/${encodedFilename}`;
  }

  /**
   * Generate expected recording path for a stream (to be used for frontend polling before synthesis completes)
   */
  generateExpectedRecordingPath(
    sessionId: string,
    employeeId: string,
    streamId: string,
    category: 'desktop' | 'app' = 'desktop'
  ): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const baseName = this.sanitizeFilenameSegment(streamId, 'app');
    const videoFilename = `${baseName}-${timestamp}.webm`;
    return this.generateSessionAssetUri(sessionId, employeeId, videoFilename, category);
  }

  /**
   * Generate thumbnail from video using ffmpeg
   */
  async generateThumbnail(videoPath: string, outputPath: string): Promise<boolean> {
    try {
      const { execFile } = require('child_process');
      const { promisify } = require('util');
      const execFileAsync = promisify(execFile);
      const ffmpegBinary = PathManager.getFfmpegBinaryPath();

      // Extract first frame at 1 second into the video
      await execFileAsync(ffmpegBinary, [
        '-i',
        videoPath,
        '-ss',
        '00:00:01',
        '-vframes',
        '1',
        '-vf',
        'scale=320:-1',
        '-y',
        outputPath,
      ]);

      return fs.existsSync(outputPath);
    } catch (error) {
      console.warn(`⚠️ [DesktopService] Failed to generate thumbnail:`, error);
      return false;
    }
  }

  private sanitizeFilenameSegment(value: string | undefined, fallback: string): string {
    const normalized = (value ?? fallback).replace(/[^a-zA-Z0-9-_]+/g, '_');
    const condensed = normalized.replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    return condensed.length > 0 ? condensed.toLowerCase() : fallback;
  }

  private async synthesizeVideoFromImage(
    imagePath: string,
    outputPath: string,
    options?: {
      durationSeconds?: number;
      maxWidth?: number;
      fps?: number;
      preset?: string;
      crf?: number;
    }
  ): Promise<boolean> {
    try {
      const { execFile } = require('child_process');
      const { promisify } = require('util');
      const execFileAsync = promisify(execFile);

      const durationSeconds = Math.min(Math.max(options?.durationSeconds ?? 2, 1), 10);
      const maxWidth = Math.max(Math.floor(options?.maxWidth ?? 1600), 640);
      const fps = Math.min(Math.max(options?.fps ?? 15, 6), 30);
      const crf = Math.max(12, Math.min(options?.crf ?? 20, 30));
      const ffmpegBinary = PathManager.getFfmpegBinaryPath();

      await execFileAsync(ffmpegBinary, [
        '-y',
        '-loop',
        '1',
        '-i',
        imagePath,
        '-vf',
        `scale='min(${maxWidth},iw)':-2,setsar=1,pad=ceil(iw/2)*2:ceil(ih/2)*2`,
        '-c:v',
        'libvpx-vp9',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-crf',
        String(crf),
        '-b:v',
        '0',
        '-r',
        String(fps),
        '-t',
        String(durationSeconds),
        '-pix_fmt',
        'yuv420p',
        outputPath,
      ]);

      return fs.existsSync(outputPath);
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to synthesize desktop recording via ffmpeg:', error);
      return false;
    }
  }

  private async copyThumbnailFromImage(imagePath: string, outputPath: string): Promise<boolean> {
    try {
      await fs.promises.copyFile(imagePath, outputPath);
      return true;
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to copy desktop thumbnail image:', error);
      return false;
    }
  }

  private async locateDesktopRecordingAssets(
    sessionId: string,
    employeeId: string,
    category: 'desktop' | 'app' = 'desktop'
  ): Promise<{ recordingHostPath?: string; thumbnailHostPath?: string }> {
    try {
      const sessionPath = this.getSessionFolderPath(sessionId, employeeId, category);
      const entries = await fs.promises.readdir(sessionPath);

      let latestVideo: { path: string; mtime: number } | null = null;
      let latestThumbnail: { path: string; mtime: number } | null = null;

      for (const entry of entries) {
        const absolutePath = path.join(sessionPath, entry);
        let stats: fs.Stats;
        try {
          stats = await fs.promises.stat(absolutePath);
        } catch {
          continue;
        }
        if (!stats.isFile()) {
          continue;
        }
        const extension = path.extname(entry).toLowerCase();
        if (['.webm', '.mp4', '.mov', '.m4v', '.mpg', '.mpeg'].includes(extension)) {
          if (!latestVideo || stats.mtimeMs > latestVideo.mtime) {
            latestVideo = { path: absolutePath, mtime: stats.mtimeMs };
          }
          continue;
        }
        if (['.webp', '.png', '.jpg', '.jpeg'].includes(extension)) {
          if (!latestThumbnail || stats.mtimeMs > latestThumbnail.mtime) {
            latestThumbnail = { path: absolutePath, mtime: stats.mtimeMs };
          }
        }
      }

      return {
        recordingHostPath: latestVideo?.path,
        thumbnailHostPath: latestThumbnail?.path,
      };
    } catch (error) {
      console.warn(
        `⚠️ [DesktopService] Failed to locate desktop recording assets for ${sessionId}:`,
        error
      );
      return {};
    }
  }

  async ensureDesktopRecordingAssetsFromImage(
    sessionId: string,
    employeeId: string,
    streamId: string,
    imagePath?: string | null,
    options?: {
      videoFilename?: string;
      thumbnailFilename?: string;
      maxWidth?: number;
      durationSeconds?: number;
      fps?: number;
      preset?: string;
      targetCategory?: 'desktop' | 'app';
    }
  ): Promise<{ recordingPath?: string; thumbnailPath?: string; durationMs?: number } | null> {
    const targetCategory = options?.targetCategory ?? 'desktop';
    const existing = await this.locateDesktopRecordingAssets(sessionId, employeeId, targetCategory);
    let recordingPath: string | undefined;
    let thumbnailPath: string | undefined;
    let recordingDurationMs: number | undefined;
    const sessionPath = this.getSessionFolderPath(sessionId, employeeId, targetCategory);

    if (existing.recordingHostPath && fs.existsSync(existing.recordingHostPath)) {
      recordingPath = this.generateSessionAssetUri(
        sessionId,
        employeeId,
        path.basename(existing.recordingHostPath),
        targetCategory
      );
    }
    if (existing.thumbnailHostPath && fs.existsSync(existing.thumbnailHostPath)) {
      thumbnailPath = this.generateSessionAssetUri(
        sessionId,
        employeeId,
        path.basename(existing.thumbnailHostPath),
        targetCategory
      );
    }

    const hasExistingAssets = Boolean(recordingPath && thumbnailPath);

    const sanitizedStreamId = this.sanitizeFilenameSegment(streamId, 'stream');
    const frameAssetsDir = this.storageManager.getFullFilePath(
      ['sessions', sessionId, 'live-streams', sanitizedStreamId, 'frames'],
      { ensureDirectory: false }
    );
    const frameFiles = await this.collectFrameFiles(frameAssetsDir);

    if (frameFiles.length > 1 && frameAssetsDir) {
      const frameExtension = this.resolveFrameExtension(frameFiles);
      const startIndex = this.extractFrameIndex(frameFiles[0]);
      const fps = this.inferFrameRate(frameFiles.length, options?.durationSeconds, options?.fps);
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const baseName = this.sanitizeFilenameSegment(streamId, 'app');
      const videoFilename =
        typeof options?.videoFilename === 'string' && options.videoFilename.trim().length > 0
          ? options.videoFilename.trim()
          : `${baseName}-${timestamp}.webm`;
      const thumbnailFilename =
        typeof options?.thumbnailFilename === 'string' &&
        options.thumbnailFilename.trim().length > 0
          ? options.thumbnailFilename.trim()
          : `${baseName}-${timestamp}.webp`;
      const videoHostPath = path.join(sessionPath, videoFilename);
      const thumbnailHostPath = path.join(sessionPath, thumbnailFilename);

      // Generate expected recording path BEFORE synthesis starts so frontend can poll it
      const expectedRecordingPath = this.generateSessionAssetUri(
        sessionId,
        employeeId,
        videoFilename,
        targetCategory
      );
      recordingPath = expectedRecordingPath;

      const synthesizedVideo = await this.synthesizeVideoFromFrames(
        frameAssetsDir,
        frameExtension,
        startIndex,
        videoHostPath,
        {
          fps,
          maxWidth: options?.maxWidth,
          preset: options?.preset,
        }
      );

      if (synthesizedVideo) {
        recordingPath = this.generateSessionAssetUri(
          sessionId,
          employeeId,
          videoFilename,
          targetCategory
        );
        recordingDurationMs = Math.round((frameFiles.length / Math.max(fps, 1)) * 1000);
        const firstFramePath = path.join(frameAssetsDir, frameFiles[0]);
        const synthesizedThumbnail = await this.copyThumbnailFromImage(
          firstFramePath,
          thumbnailHostPath
        );
        if (synthesizedThumbnail) {
          thumbnailPath = this.generateSessionAssetUri(
            sessionId,
            employeeId,
            thumbnailFilename,
            targetCategory
          );
        }
        await this.cleanupFrameDirectory(frameAssetsDir, frameFiles);
        if (recordingPath) {
          this.promoteRecordingAsset(employeeId, sessionId, streamId, {
            recordingPath,
            thumbnailPath,
            durationMs: recordingDurationMs,
          });
        }
      } else {
        await fs.promises.rm(videoHostPath, { force: true }).catch(() => {});
      }

      if (recordingPath || thumbnailPath) {
        this.finalizeSession(sessionId, employeeId, recordingPath, thumbnailPath);
        return {
          recordingPath: recordingPath ?? undefined,
          thumbnailPath: thumbnailPath ?? undefined,
          durationMs: recordingDurationMs,
        };
      }
    }

    const hasSource = imagePath && fs.existsSync(imagePath);
    if (!hasSource) {
      if (hasExistingAssets) {
        this.finalizeSession(sessionId, employeeId, recordingPath, thumbnailPath);
        return { recordingPath, thumbnailPath };
      }
      return null;
    }

    const sourceExt = path.extname(imagePath!).toLowerCase();
    const isImageSource = ['.png', '.jpg', '.jpeg', '.webp'].includes(sourceExt);
    const isVideoSource = ['.mp4', '.mov', '.webm', '.m4v', '.mpg', '.mpeg'].includes(sourceExt);

    if (!isImageSource && !isVideoSource) {
      return hasExistingAssets ? { recordingPath, thumbnailPath } : null;
    }

    if (isVideoSource) {
      const originalExtension = path.extname(imagePath!) || '.mp4';
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const baseName = this.sanitizeFilenameSegment(streamId, 'app');
      const videoFilename = `${baseName}-${timestamp}${originalExtension}`;
      const hostVideoPath = path.join(sessionPath, videoFilename);

      await fs.promises.mkdir(path.dirname(hostVideoPath), { recursive: true });
      await fs.promises.copyFile(imagePath!, hostVideoPath);

      recordingPath = this.generateSessionAssetUri(
        sessionId,
        employeeId,
        videoFilename,
        targetCategory
      );
      if (
        !thumbnailPath &&
        existing.thumbnailHostPath &&
        fs.existsSync(existing.thumbnailHostPath)
      ) {
        thumbnailPath = this.generateSessionAssetUri(
          sessionId,
          employeeId,
          path.basename(existing.thumbnailHostPath),
          targetCategory
        );
      }

      if (recordingPath) {
        this.promoteRecordingAsset(employeeId, sessionId, streamId, {
          recordingPath,
          thumbnailPath,
        });
      }

      this.finalizeSession(sessionId, employeeId, recordingPath, thumbnailPath);

      return {
        recordingPath,
        thumbnailPath,
      };
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const baseName = this.sanitizeFilenameSegment(streamId, 'app');
    const videoFilename =
      typeof options?.videoFilename === 'string' && options.videoFilename.trim().length > 0
        ? options.videoFilename.trim()
        : `${baseName}-${timestamp}.mp4`;
    const thumbnailFilename =
      typeof options?.thumbnailFilename === 'string' && options.thumbnailFilename.trim().length > 0
        ? options.thumbnailFilename.trim()
        : `${baseName}-${timestamp}.png`;
    const videoHostPath = path.join(sessionPath, videoFilename);
    const thumbnailHostPath = path.join(sessionPath, thumbnailFilename);

    let synthesizedVideo = false;
    let synthesizedThumbnail = false;

    synthesizedVideo = await this.synthesizeVideoFromImage(imagePath!, videoHostPath, {
      durationSeconds: options?.durationSeconds,
      maxWidth: options?.maxWidth,
      fps: options?.fps,
      preset: options?.preset,
    });
    if (!synthesizedVideo) {
      await fs.promises.rm(videoHostPath, { force: true }).catch(() => {});
    }

    synthesizedThumbnail = await this.copyThumbnailFromImage(imagePath!, thumbnailHostPath);
    if (!synthesizedThumbnail) {
      await fs.promises.rm(thumbnailHostPath, { force: true }).catch(() => {});
    }

    if (synthesizedVideo) {
      recordingPath = this.generateSessionAssetUri(
        sessionId,
        employeeId,
        videoFilename,
        targetCategory
      );
    }
    if (synthesizedThumbnail) {
      thumbnailPath = this.generateSessionAssetUri(
        sessionId,
        employeeId,
        thumbnailFilename,
        targetCategory
      );
    }

    if (!recordingPath && thumbnailPath) {
      recordingPath = thumbnailPath;
    }

    if (!recordingPath && !thumbnailPath) {
      return null;
    }

    if (synthesizedVideo && recordingPath) {
      this.promoteRecordingAsset(employeeId, sessionId, streamId, {
        recordingPath,
        thumbnailPath,
        durationMs: recordingDurationMs,
      });
    }

    this.finalizeSession(sessionId, employeeId, recordingPath, thumbnailPath);

    return {
      recordingPath: recordingPath ?? undefined,
      thumbnailPath: thumbnailPath ?? undefined,
      durationMs: recordingDurationMs,
    };
  }

  private promoteRecordingAsset(
    employeeId: string,
    sessionId: string,
    streamId: string,
    asset: { recordingPath: string; thumbnailPath?: string | null; durationMs?: number }
  ): void {
    try {
      if (!this.liveStreamStateService) {
        return;
      }
      const { recordingPath, thumbnailPath, durationMs } = asset;
      if (!recordingPath || recordingPath.trim().length === 0) {
        return;
      }
      this.liveStreamStateService.promoteRecordingAsset(employeeId, sessionId, streamId, {
        recordingPath,
        thumbnailPath: thumbnailPath ?? undefined,
        durationMs,
      });
    } catch (error) {
      console.warn('⚠️ [DesktopService] Failed to promote synthesized recording asset:', error);
    }
  }

  private async collectFrameFiles(framesDir?: string): Promise<string[]> {
    if (!framesDir) {
      return [];
    }
    try {
      const entries = await fs.promises.readdir(framesDir, { withFileTypes: true });
      return entries
        .filter(entry => entry.isFile() && entry.name.startsWith('frame-'))
        .map(entry => entry.name)
        .sort();
    } catch {
      return [];
    }
  }

  private resolveFrameExtension(frameFiles: string[]): string {
    for (const name of frameFiles) {
      const ext = path.extname(name).toLowerCase().replace('.', '');
      if (ext) {
        return ext;
      }
    }
    return 'png';
  }

  private extractFrameIndex(fileName: string): number {
    const match = fileName.match(/frame-(\d+)\.[^.]+$/);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  private inferFrameRate(
    frameCount: number,
    durationSeconds?: number,
    requestedFps?: number
  ): number {
    const fallback = requestedFps && Number.isFinite(requestedFps) ? requestedFps : 6;
    if (frameCount <= 1) {
      return Math.max(1, Math.min(Math.round(fallback), 30));
    }
    if (durationSeconds && durationSeconds > 0) {
      const inferred = frameCount / durationSeconds;
      return Math.max(1, Math.min(Math.round(inferred), 30));
    }
    return Math.max(1, Math.min(Math.round(fallback), 30));
  }

  private async synthesizeVideoFromFrames(
    framesDir: string,
    extension: string,
    startIndex: number,
    outputPath: string,
    options: { fps: number; maxWidth?: number; preset?: string; crf?: number }
  ): Promise<boolean> {
    try {
      const { execFile } = require('child_process');
      const { promisify } = require('util');
      const execFileAsync = promisify(execFile);

      const fps = Math.max(1, Math.min(Math.round(options.fps), 30));
      const maxWidth = Math.max(Math.floor(options.maxWidth ?? 1600), 640);
      const crf = Math.max(12, Math.min(options.crf ?? 20, 30));
      const patternPath = path.join(framesDir, `frame-%06d.${extension}`).replace(/\\/g, '/');
      const ffmpegBinary = PathManager.getFfmpegBinaryPath();

      await execFileAsync(ffmpegBinary, [
        '-y',
        '-framerate',
        String(fps),
        '-start_number',
        String(startIndex),
        '-i',
        patternPath,
        '-vf',
        `scale='min(${maxWidth},iw)':-2,setsar=1,pad=ceil(iw/2)*2:ceil(ih/2)*2`,
        '-c:v',
        'libvpx-vp9',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-crf',
        String(crf),
        '-b:v',
        '0',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        outputPath,
      ]);

      return fs.existsSync(outputPath);
    } catch (error) {
      console.warn(
        '⚠️ [DesktopService] Failed to synthesize desktop recording from frames via ffmpeg:',
        error
      );
      return false;
    }
  }

  private async cleanupFrameDirectory(framesDir: string, frameFiles: string[]): Promise<void> {
    if (!framesDir || frameFiles.length === 0) {
      return;
    }
    await Promise.all(
      frameFiles.map(fileName => fs.promises.rm(path.join(framesDir, fileName), { force: true }))
    );
    await fs.promises.rm(path.join(framesDir, 'metadata.json'), { force: true }).catch(() => {});
  }

  /**
   * Update capture settings for a live desktop/app stream.
   * This controls the interval at which the DesktopService capture loop runs.
   *
   * @param windowId - The windowId identifying the stream (e.g., "display:1" for desktop, "window:123" for apps)
   * @param options - Settings to update (intervalMs for capture frequency)
   * @returns true if a matching stream was found and updated, false otherwise
   */
  updateStreamCaptureSettings(windowId: string, options: { intervalMs?: number }): boolean {
    // Find streams matching this windowId
    // Stream keys are in format: employeeId:sessionId:streamId
    // We need to find keys where the streamId contains the windowId
    let foundMatch = false;

    for (const key of this.activeDesktopStreams) {
      // The streamId (third part of the key) typically contains the windowId
      // e.g., key = "agent-123:session-456:desktop:display1" or similar
      const parts = key.split(':');
      if (parts.length < 3) continue;

      // Check if this stream matches the windowId
      // windowId is now just the display number (e.g., "1"), streamId might be "desktop:display1"
      const streamId = parts.slice(2).join(':');

      // Match various formats:
      // - windowId="1" matches streamId containing "display1"
      // - windowId="123" for apps matches streamId containing "window123"
      const normalizedWindowId = windowId.replace(/[:\s]/g, '');
      const normalizedStreamId = streamId.replace(/[:\s]/g, '');

      if (
        normalizedStreamId.includes(normalizedWindowId) ||
        streamId.includes(windowId) ||
        key.includes(windowId)
      ) {
        foundMatch = true;

        if (options.intervalMs !== undefined && Number.isFinite(options.intervalMs)) {
          const clampedInterval = Math.max(100, Math.min(options.intervalMs, 10000));
          this.streamCaptureIntervals.set(key, clampedInterval);
          console.log(
            `📸 [DesktopService] Updated capture interval for ${key} to ${clampedInterval}ms`
          );
        }
      }
    }

    if (!foundMatch) {
      console.log(
        `⚠️ [DesktopService] No active stream found matching windowId="${windowId}". Active streams: ${Array.from(this.activeDesktopStreams).join(', ') || '(none)'}`
      );
    }

    return foundMatch;
  }

  boostCaptureRateForRecording(display: number | string): void {
    this.setDisplayCaptureInterval(display, DesktopService.RECORDING_CAPTURE_INTERVAL_MS);
  }

  restoreDefaultCaptureRate(display: number | string): void {
    this.setDisplayCaptureInterval(display, DesktopService.STREAM_CAPTURE_INTERVAL_MS);
  }

  private setDisplayCaptureInterval(display: number | string, intervalMs: number): void {
    const windowId = this.toDisplayWindowId(display);
    this.updateStreamCaptureSettings(windowId, { intervalMs });

    if (this.desktopCapturerService) {
      this.desktopCapturerService.updateCaptureSettings(windowId, { intervalMs });
    }
  }

  private toDisplayWindowId(display: number | string): string {
    if (typeof display === 'number' && Number.isFinite(display)) {
      return `display:${Math.trunc(display)}`;
    }
    const trimmed = String(display ?? '').trim();
    if (!trimmed) {
      return 'display:1';
    }
    if (trimmed.startsWith('display')) {
      return trimmed.includes(':') ? trimmed : `display:${trimmed.replace(/^display:?/, '')}`;
    }
    return `display:${trimmed}`;
  }
}
