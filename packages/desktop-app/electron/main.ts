import './computer-use-environment';
import { setWindowsLauncherAppId } from './windows-launchers';
import { desktopEnvironment } from './desktop-environment';
import {miniComputerCliRuntime} from './mini-computer-environment';
import 'reflect-metadata';
import { RemoteDesktopHostService } from '../api/src/services/core/desktop/remote-desktop-host-service';

import {initializeMiniComputerCli} from './mini-computer-cli';
import { initializeRemoteSecurityWindow } from './remote-security-window';
import { initializeTeamAdmissionPrompt } from './team-admission-prompt';
import { startRendererMemoryGovernor } from './renderer-memory-governor';
import { formatTeamDisplayName } from '@aglit-ai/runtime-api/provider/teams';
import { registerLocalFolderSyncCatalogRoute } from '../api/src/routers/folder-sync-catalog-router';
import { createLocalModelConnectionsRouter } from '../api/src/routers/local-model-connections-router';

import { registerNativeChatReads } from './native-chat-read';
import { captureInterruptedComputerUseChats, initializeComputerUse, initializeComputerUseHistory, isComputerUse, readComputerUseTrayState } from './computer-use';
import { setComputerUseWindowMode } from './computer-use-window';
import { getComputerUsePermissionStatus, requestComputerUsePermissions } from './computer-use-permissions';
import { getComputerUseBrowserStatus, refreshComputerUseBrowserRegistration } from './computer-use-browser-setup';
import { browserWarningIcon, configureComputerUseTray, setDesktopTrayIdentity } from './computer-use-tray';
import { openComputerUseSetupTerminal } from './computer-use-setup-terminal';
import { executeComputerUseControl, COMPUTER_USE_CONTROL_PATH } from '../api/src/services/sdk/computer-use-control';
import { configureSourceDevelopmentSdkOperator, isSourceDevelopmentSdkRuntime } from '../api/source-development-sdk-operator';
import { mountSourceDevelopmentModelCatalog } from '../api/source-development-model-catalog';
import { runtimeApiAuthorization } from '../api/src/middleware/local-sdk-http-authorization';
import { createLocalApiAuthorization, createLocalRequestGuard } from '../api/src/middleware/local-api-guard';
import { admitLocalSdkVoiceUpgrade } from '../api/src/middleware/local-sdk-voice-authorization';
import { createCustomerGuestConsoleRouter } from '../api/src/routers/customer-guest-console-router';
import { isProviderMediaFanoutEnabled } from '../shared/remote-media/remote-media-transport-policy';
import { findAvailablePort, findOperatingSystemPort, isPortAvailable, runtimeListenerPorts } from './listener-ports';
import { customerVmHostHttpBoundary, isCustomerVmOnlyHost } from '../api/src/middleware/customer-vm-host-boundary';
import { readCustomerGuestModelEnvironment } from './customer-guest-model-config';
import { setupGuestMicrophoneCable } from './guest-microphone-cable-setup';
import { setupMicrophoneCable } from './microphone-cable-setup';
import { mountCustomerModelCatalog } from '../api/src/services/provider/customer-model-catalog';
import { readCustomerGuestLocalOwner, matchesCustomerGuestLocalConfigurationReceipt } from '../api/src/services/user/customer-guest-local-owner';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { createNativeCaptureConsentRuntime } from '../../host-setup-shared/src/contracts/native-capture-consent-source';
import { closeCustomerNativeAutomationPreparation } from '../api/src/services/core/desktop/customer-native-automation-preparation';
import { admittedCustomerDevelopmentSource } from './customer-development-control';
import { protectConsoleOutput } from '../shared/runtime/console-output';
import { createDesktopCaptureSourceQuery } from './desktop-capture-source-query';
import { registerDesktopWebAuthnIpc } from './desktop-webauthn-ipc';
import {
  CUSTOMER_HOST_PROFILE_NAME,
  assertFreshCustomerProfileEnvironment,
  configureCustomerHostProfile,
  isCustomerHostPackage,
  isPrivateCustomerProfile,
  prepareWindowsCustomerHostProfile,
} from './customer-host-package';
import {
  LocalMacGuestController,
  canControlLocalMacGuest,
  type LocalMacGuestOptions,
} from './local-mac-guest';
import { exec, execFile, spawn, spawnSync } from 'child_process';
import { matchRoute as matchTerminalControlRoute, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import { getLocalAppAuthorizationHeaders, getLocalSdkAuthorizationHeaders, hasValidLocalSdkHttpAuthorization, LOCAL_APP_AUTHORIZATION_HEADER, markAuthenticatedLocalSdkRequest } from '../api/src/services/sdk/local-sdk-authorization';
import { randomBytes, randomInt, randomUUID } from 'crypto';
import * as dotenv from 'dotenv';
import dns from 'dns';
import type { Event, IpcMainInvokeEvent, WebContents } from 'electron';
import log from 'electron-log/main';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import * as url from 'url';
import { promisify } from 'util';
import { getRemoteInfraConfig, resetRemoteInfraConfigCache } from '../api/src/config/remote-config';
import { getDesktopBuildInfo, getDesktopBuildInfoSummary } from '../api/src/build-info';
import { RemoteSessionService } from '../api/src/services/remote/remote-session-service';
import { registerLocalPersistentPublisherOrchestrator } from '../api/src/services/remote/persistent-publisher-orchestrator';
import {
  dispatchWebRtcInput,
  type WebRtcInputMessage,
} from '../api/src/services/core/desktop/remote-desktop-webrtc-input-dispatch';
import { registerVoiceScreen } from '../api/src/services/provider/voice-screen';
import { assertNativeWebRtcFrameTarget } from './native-webrtc-frame-target';
import { createNativeWebRtcAudioTransport } from './native-webrtc-audio-transport';
import { createNativeWebRtcVideoTransport } from './native-webrtc-video-transport';
import { verifyScreenControlExecutable } from '../api/src/services/core/screen-control-native';
import {
  RemoteDesktopWebRtcService,
  filterWebRtcSessionsForCurrentRuntimeGeneration,
} from '../api/src/services/core/desktop/remote-desktop-webrtc-service';
import {
  attachRemoteDesktopHostRendererRecovery,
  createRemoteDesktopWebRtcRequestForwarder,
  isRemoteDesktopHostRendererUrl,
} from './remote-desktop-webrtc-request-forwarder';
import {
  startLocalSdkServer,
  stopLocalSdkServer,
  type LocalSdkServerHandle,
} from '../api/src/services/sdk/local-sdk-server';
import { resolveLocalSdkUnixEndpoint } from '../api/src/services/sdk/local-sdk-endpoint';
import { callLocalSdkIpc } from '@aglit-ai/sdk';
import { applyBundledRuntimeOverrides, setRuntimeMode } from '../shared/runtime/runtime-env';
import { assertIsolatedDevUserDataPath } from '../shared/user-data-isolation';
import { NativeExecutionAdmission } from '../api/src/services/native-execution-admission';
import { folderSync } from '../api/src/services/devices/folder-sync-service';
import { matchDesktopCaptureScreenSource } from './desktop-capture-source-resolver';
import { createElectronPersistentDesktopPublisherLifecycle } from './persistent-desktop-publisher-process';
import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';
import { setupScreenOverlayHandlers } from './screen-overlay';
import {
  isRestartResourceProcessCommand,
  isBridgeResourceProcessCommand,
  isProviderProcessCommand,
  isPreservedRestartResourceProcessCommand,
  shouldPreserveRestartResourcesOnAppRestart,
  selectStaleBridgeResourcePids,
  normalizeProcessCommand,
} from './restart-resource-preservation';
import { belongsToOtherAglitEnvironment, killOwnCloudflaredProcesses } from './aglit-environment-processes';
protectConsoleOutput();

export const logger = log;
const execAsync = promisify(exec);
const WINDOWS_STARTUP_PROCESS_COMMAND_TIMEOUT_MS = 2500;
const EARLY_MAIN_ERROR_LOG_PATH = path.join(os.tmpdir(), 'aglit-early-main-error.log');

const appendEarlyMainErrorLog = (kind: string, value: unknown): void => {
  try {
    const message =
      value instanceof Error
        ? `${value.name}: ${value.message}\n${value.stack || ''}`
        : typeof value === 'string'
          ? value
          : JSON.stringify(value, null, 2);
    fs.appendFileSync(
      EARLY_MAIN_ERROR_LOG_PATH,
      `[${new Date().toISOString()}] ${kind}\n${message}\n\n`,
      'utf8'
    );
  } catch {
    // Keep startup crash logging best-effort only.
  }
};

const execWindowsStartupProcessCommand = async (command: string): Promise<string> => {
  const { stdout } = await execAsync(command, {
    timeout: WINDOWS_STARTUP_PROCESS_COMMAND_TIMEOUT_MS,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout || '';
};

process.on('uncaughtException', error => {
  appendEarlyMainErrorLog('uncaughtException', error);
});

process.on('unhandledRejection', reason => {
  appendEarlyMainErrorLog('unhandledRejection', reason);
});
const DEFAULT_SERVER_PORT = 49117;
const ONE_DAY_IN_MS = 24 * 60 * 60 * 1000;
// A review reads back 48 hours; archives are also capped by count and total bytes.
const DEFAULT_LOG_RETENTION_DAYS = 3;
const DEFAULT_LOG_TOTAL_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const resolveLogTotalMaxBytes = (): number => {
  const rawValue = (
    process.env.AGLIT_LOG_TOTAL_MAX_BYTES ??
    process.env.AGLIT_LOG_ARCHIVE_MAX_BYTES ??
    ''
  ).trim();
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return DEFAULT_LOG_TOTAL_MAX_BYTES;
};
const WINDOWS_APP_USER_MODEL_ID = 'ai.aglit.desktop';
function detectImageMimeType(buffer: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' {
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return 'image/png';
}

async function captureWindowsGdiDisplayFrameBuffer({
  displayId,
  width,
  height,
}: {
  displayId: number;
  width?: number;
  height?: number;
}): Promise<Buffer> {
  if (process.platform !== 'win32') {
    throw new Error('Windows GDI capture fallback is only available on Windows');
  }
  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$displayId = ${Math.max(1, Math.round(displayId || 1))}
$targetWidth = ${width && Number.isFinite(width) && width > 0 ? Math.round(width) : 0}
$targetHeight = ${height && Number.isFinite(height) && height > 0 ? Math.round(height) : 0}
$screens = [System.Windows.Forms.Screen]::AllScreens
if (-not $screens -or $screens.Length -lt 1) { throw 'No Windows screens are available for GDI capture' }
$index = [Math]::Min([Math]::Max($displayId - 1, 0), $screens.Length - 1)
$bounds = $screens[$index].Bounds
$sourceBitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($sourceBitmap)
try {
  $graphics.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size)
} finally {
  $graphics.Dispose()
}
$outputBitmap = $sourceBitmap
if ($targetWidth -gt 0 -and $targetHeight -gt 0 -and ($targetWidth -ne $bounds.Width -or $targetHeight -ne $bounds.Height)) {
  $resized = New-Object System.Drawing.Bitmap $targetWidth, $targetHeight
  $resizeGraphics = [System.Drawing.Graphics]::FromImage($resized)
  try {
    $resizeGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $resizeGraphics.DrawImage($sourceBitmap, 0, 0, $targetWidth, $targetHeight)
  } finally {
    $resizeGraphics.Dispose()
    $sourceBitmap.Dispose()
  }
  $outputBitmap = $resized
}
$memory = New-Object System.IO.MemoryStream
try {
  $outputBitmap.Save($memory, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  [Console]::Out.Write([Convert]::ToBase64String($memory.ToArray()))
} finally {
  $memory.Dispose()
  $outputBitmap.Dispose()
}
`;
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  const { stdout } = await execAsync(`powershell.exe -NoProfile -EncodedCommand ${encoded}`, {
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  const base64 = stdout.trim();
  if (!base64) {
    throw new Error('Windows GDI capture fallback returned no image data');
  }
  return Buffer.from(base64, 'base64');
}

let systemSuspendListenerRegistered = false;

const resolveEvaluationPublisher = (): { start: () => void; stop: () => void } | null => {
  if (
    process.env.AGLIT_DISABLE_EVALUATION_PUBLISHER === '1' ||
    process.env.AGLIT_SUPERVISED_GENERATION === '1'
  ) {
    return null;
  }
  try {
    const evaluationPublisherModule =
      require('../api/src/services/agent/evaluation-publish-service') as {
        EvaluationPublishService?: unknown;
      };
    const EvaluationPublishService = evaluationPublisherModule.EvaluationPublishService;
    if (!EvaluationPublishService) {
      return null;
    }
    return container.resolve(
      EvaluationPublishService as new (...args: any[]) => {
        start: () => void;
        stop: () => void;
      }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('evaluation-publish-service') && message.includes('Cannot find module')) {
      return null;
    }
    throw error;
  }
};

// -----------------------------------------------------------------------------
// Startup profiling (writes to userData/logs/startup-profile.jsonl)
// Goal: Provide timestamped evidence for slow Windows startup (no speculation).
// -----------------------------------------------------------------------------
const STARTUP_PROFILE_T0_MS = Date.now();
// Get user data path with tilde expansion (env may not be loaded yet)
// This constructs the expected Electron userData path before app is loaded
// Shared task data uses the packaged remote API; early runtime paths stay isolated.
function resolveUserDataAppNameEarly(): string {
  if (desktopEnvironment) return desktopEnvironment.profileName;
  if (isComputerUse()) return path.join(isDevModeEarly() ? 'Aglit Computer Use (Dev)' : 'Aglit Computer Use', 'profile');
  if (isCustomerHostPackage({
    packaged: Boolean(process.versions.electron) && !process.defaultApp,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
  })) return CUSTOMER_HOST_PROFILE_NAME;
  if (isDevModeEarly()) {
    return 'Aglit AI (Dev)';
  }
  return 'Aglit AI';
}

function rewriteManagedDevUserDataPathEarly(userDataPath: string): string {
  const packaged =
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI')
      : process.platform === 'win32'
        ? path.join(
            process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
            'Aglit AI'
          )
        : path.join(os.homedir(), '.config', 'Aglit AI');
  if (isDevModeEarly()) {
    for (const name of ['Aglit AI', 'Aglit Computer Use']) {
      assertIsolatedDevUserDataPath(userDataPath, path.join(path.dirname(packaged), name));
    }
  }
  return userDataPath;
}

function getUserDataPathEarly(): string {
  if (isCustomerHostPackage({
    packaged: Boolean(process.versions.electron) && !process.defaultApp,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
  })) assertFreshCustomerProfileEnvironment();
  const override = process.env.AGLIT_USER_DATA_PATH;
  if (override) {
    const expanded = override.startsWith('~/')
      ? path.join(os.homedir(), override.slice(2))
      : override;
    return rewriteManagedDevUserDataPathEarly(expanded);
  }
  // Construct the expected Electron userData path based on app name
  // macOS: ~/Library/Application Support/{app.name}
  // Windows: %APPDATA%/{app.name}
  // Linux: ~/.config/{app.name}
  const appName = resolveUserDataAppNameEarly();
  if (process.platform === 'darwin') {
    return rewriteManagedDevUserDataPathEarly(
      path.join(os.homedir(), 'Library', 'Application Support', appName)
    );
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return rewriteManagedDevUserDataPathEarly(path.join(appData, appName));
  } else {
    return rewriteManagedDevUserDataPathEarly(path.join(os.homedir(), '.config', appName));
  }
}

function getRuntimeChannelEarly(): string {
  const explicit = (process.env.AGLIT_RUNTIME_CHANNEL || '').trim().toLowerCase();
  if (explicit) {
    if (explicit === 'development') return 'dev';
    if (explicit === 'production' || explicit === 'stable' || explicit === 'latest') return 'prod';
    if (explicit === 'beta' || explicit === 'alpha' || explicit === 'preview') return 'canary';
    return explicit.replace(/[^a-z0-9_-]/g, '');
  }
  if (isDevModeEarly()) {
    return 'dev';
  }
  const updateChannel = (process.env.AGLIT_UPDATE_CHANNEL || '').trim().toLowerCase();
  if (
    updateChannel &&
    !['latest', 'stable', 'prod', 'production', 'default'].includes(updateChannel)
  ) {
    return 'canary';
  }
  const userDataPath = (process.env.AGLIT_USER_DATA_PATH || '').toLowerCase();
  if (userDataPath.includes('canary')) {
    return 'canary';
  }
  return 'prod';
}

function getDefaultRuntimeToolsRootEarly(): string {
  const override = (process.env.AGLIT_RUNTIME_TOOLS_ROOT || '').trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(
    getUserDataPathEarly(),
    'runtime-tools',
    getRuntimeChannelEarly(),
    `${process.platform}-${process.arch}`
  );
}

function configureRuntimeNodePath(logLabel: string): void {
  try {
    const nodePathEntries = new Set<string>();
    const runtimeToolsRoot = (process.env.AGLIT_RUNTIME_TOOLS_ROOT || '').trim();
    const effectiveRuntimeToolsRoot = runtimeToolsRoot || getDefaultRuntimeToolsRootEarly();
    if (effectiveRuntimeToolsRoot) {
      const runtimeToolsNodeModules = path.join(effectiveRuntimeToolsRoot, 'node_modules');
      if (fs.existsSync(runtimeToolsNodeModules)) {
        nodePathEntries.add(path.resolve(runtimeToolsNodeModules));
      }
    }
    const runtimeRoot = (process.env.AGLIT_RUNTIME_ROOT || '').trim();
    if (runtimeRoot) {
      const runtimeNodeModules = path.join(runtimeRoot, 'node_modules');
      if (fs.existsSync(runtimeNodeModules)) {
        nodePathEntries.add(path.resolve(runtimeNodeModules));
      }
    }
    if (process.env.NODE_PATH) {
      for (const value of process.env.NODE_PATH.split(path.delimiter)) {
        const trimmed = value.trim();
        if (trimmed) {
          nodePathEntries.add(trimmed);
        }
      }
    }
    const resolvedEntries = Array.from(nodePathEntries);
    if (resolvedEntries.length === 0) {
      return;
    }
    process.env.NODE_PATH = resolvedEntries.join(path.delimiter);
    const moduleAny = require('module') as any;
    if (moduleAny && moduleAny.Module && typeof moduleAny.Module._initPaths === 'function') {
      moduleAny.Module._initPaths();
    }
    console.log(
      `✅ [Runtime] NODE_PATH configured (${resolvedEntries.length} entries) during ${logLabel}`
    );
  } catch (error) {
    console.warn(
      `⚠️ [Runtime] Failed to configure NODE_PATH during ${logLabel}:`,
      error instanceof Error ? error.message : error
    );
  }
}

const STARTUP_PROFILE_PATH = path.join(getUserDataPathEarly(), 'logs', 'startup-profile.jsonl');
const STARTUP_PROFILE_MAX_BYTES = 4 * 1024 * 1024;
let startupProfilePrepared = false;

function prepareStartupProfile(): void {
  if (startupProfilePrepared) return;
  if (isCustomerHostPackage({
    packaged: Boolean(process.versions.electron) && !process.defaultApp,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
  })) {
    // Recursive creation of logs would otherwise create the profile as 0755,
    // before configureCustomerHostProfile can establish its private directory.
    const profile = path.dirname(path.dirname(STARTUP_PROFILE_PATH));
    if (process.platform === 'win32') prepareWindowsCustomerHostProfile(profile);
    else fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
    if (!isPrivateCustomerProfile(profile)) return;
  }
  fs.mkdirSync(path.dirname(STARTUP_PROFILE_PATH), { recursive: true });
  startupProfilePrepared = true;
  try {
    const stats = fs.statSync(STARTUP_PROFILE_PATH);
    if (stats.size < STARTUP_PROFILE_MAX_BYTES) return;
    const rotatedPath = `${STARTUP_PROFILE_PATH}.1`;
    fs.rmSync(rotatedPath, { force: true });
    fs.renameSync(STARTUP_PROFILE_PATH, rotatedPath);
  } catch {
    // Missing files and concurrent generation rotation are both safe.
  }
}

function appendStartupProfile(event: string, extra?: Record<string, unknown>): void {
  try {
    prepareStartupProfile();
    const entry = {
      t: new Date().toISOString(),
      msSinceStart: Date.now() - STARTUP_PROFILE_T0_MS,
      pid: process.pid,
      event,
      ...(extra ?? {}),
    };
    fs.appendFileSync(STARTUP_PROFILE_PATH, `${JSON.stringify(entry)}${os.EOL}`, 'utf8');
  } catch {
    // Never let profiling break startup.
  }
}

function logStartupMilestone(event: string, extra?: Record<string, unknown>): void {
  appendStartupProfile(event, extra);
  try {
    const suffix = extra ? ` ${JSON.stringify(extra)}` : '';
    console.log(`[StartupMilestone] ${event}${suffix}`);
  } catch {
    console.log(`[StartupMilestone] ${event}`);
  }
}

function isBundledExecPath(execPathStr: string): boolean {
  if (!execPathStr) {
    return false;
  }

  if (execPathStr.includes('.app/Contents/MacOS/')) {
    return true;
  }

  try {
    const execDir = path.dirname(execPathStr);
    const appAsarPath = path.join(execDir, 'resources', 'app.asar');
    if (fs.existsSync(appAsarPath)) {
      return true;
    }
  } catch {
    // Ignore filesystem errors and fall back to dev detection.
  }

  return false;
}

appendStartupProfile('main_ts_loaded', {
  platform: process.platform,
  arch: process.arch,
  execPath: process.execPath,
  argv: process.argv.slice(0, 30),
  node: process.versions.node,
  electron: (process.versions as any).electron,
  chrome: (process.versions as any).chrome,
  isDevModeEarly: isDevModeEarly(),
});

// Early development mode detection for logging (before full isDev detection later in the file)
// This mirrors the logic in the isDev const defined later, but is available at logging init time
function isDevModeEarly(): boolean {
  // Check NODE_ENV first
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.NODE_ENV === 'development') return true;

  // If NODE_ENV is undefined, use path-based detection
  const execPathStr = process.execPath || process.argv[0] || '';

  if (isBundledExecPath(execPathStr)) return false;

  // If running from dist-electron or node_modules/.bin, it's likely development
  if (execPathStr.includes('dist-electron') || execPathStr.includes('node_modules/.bin/electron'))
    return true;

  // Default to development for safety
  return true;
}

// AGLIT_USER_DATA_PATH is set after Electron app is imported (see below)
// using app.getPath('userData') for platform-standard paths

// App URI scheme - defaults to aglit-ai-dev in development and aglit-ai in production,
// unless explicitly overridden via AGLIT_APP_SCHEME.
const APP_SCHEME = isDevModeEarly()
  ? process.env.AGLIT_DEV_APP_SCHEME || 'aglit-ai-dev'
  : process.env.AGLIT_APP_SCHEME || 'aglit-ai';
if (isDevModeEarly() && APP_SCHEME === 'aglit-ai') {
  throw new Error('Development must use its own application URL scheme');
}

const WINDOWS_SYSTEM_ROOT = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
const WINDOWS_SYSTEM32 =
  process.platform === 'win32' ? path.join(WINDOWS_SYSTEM_ROOT, 'System32') : null;
const WINDOWS_POWERSHELL =
  process.platform === 'win32'
    ? path.join(WINDOWS_SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0')
    : null;

const ADDITIONAL_BINARY_PATHS = [
  '/usr/local/bin',
  '/opt/homebrew/bin',
  path.join(getUserDataPathEarly(), 'bin'),
  path.join(os.homedir(), '.local', 'bin'),
  WINDOWS_SYSTEM32,
  WINDOWS_POWERSHELL,
];

const ensureSystemBinaryPaths = (): void => {
  const existingEntries = process.env.PATH ? process.env.PATH.split(path.delimiter) : [];
  const normalized = new Set(existingEntries.filter(Boolean));
  let mutated = false;

  for (const candidate of ADDITIONAL_BINARY_PATHS) {
    if (!candidate) {
      continue;
    }

    try {
      if (!fs.existsSync(candidate)) {
        continue;
      }
    } catch {
      continue;
    }

    if (normalized.has(candidate)) {
      continue;
    }

    existingEntries.push(candidate);
    normalized.add(candidate);
    mutated = true;
  }

  if (mutated) {
    process.env.PATH = existingEntries.join(path.delimiter);
    console.log('🔧 [Runtime] Added dependency binary paths to PATH');
  }
};

ensureSystemBinaryPaths();
// Self-automation check must be a function to read env AFTER dotenv loads
const isSelfAutomationEnabled = (): boolean => {
  const envVal =
    `${process.env.AGLIT_ELECTRON_AUTOMATION ?? process.env.AGLIT_SELF_AUTOMATION ?? ''}`
      .trim()
      .toLowerCase();
  // Chromium's debugging port has no authentication. An installed Production app opens
  // it only when asked to; Dev and Staging keep it for host-page diagnostics.
  if (envVal === '') return !app?.isPackaged || Boolean(desktopEnvironment);
  return envVal === '1' || envVal === 'true' || envVal === 'on';
};
const SELF_AUTOMATION_DEFAULT_PORT = 45315;
const SELF_AUTOMATION_PORT_MIN = 42001;
const SELF_AUTOMATION_PORT_MAX = 62000;
let selfAutomationProxyServer: http.Server | null = null;
let localSdkServer: net.Server | null = null;
let localSdkServerConfig: LocalSdkServerHandle['config'] | null = null;
let sdkXpcBrokerProcess: import('child_process').ChildProcess | null = null;
let sdkXpcBrokerRestartTimer: NodeJS.Timeout | null = null;
const sdkXpcBrokerRestartAttempts = 0;
let sdkConsentServer: net.Server | null = null;
const resolveLogRetentionDays = (): number => {
  const rawValue = (
    process.env.AGLIT_LOG_RETENTION_DAYS ??
    process.env.AGLIT_LOG_FILE_RETENTION_DAYS ??
    ''
  ).trim();
  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return DEFAULT_LOG_RETENTION_DAYS;
};

// Maximum number of rotated log files to keep (prevents disk exhaustion)
const MAX_ROTATED_LOG_FILES = 20;

const cleanupArchivedLogs = (
  directory: string | undefined,
  activeFileName: string | undefined,
  retentionWindowMs: number,
  maxFiles: number = MAX_ROTATED_LOG_FILES,
  maxTotalBytes: number = resolveLogTotalMaxBytes()
): void => {
  if (!directory || !activeFileName || retentionWindowMs <= 0) {
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }

  const now = Date.now();
  const { name: baseName, ext } = path.parse(activeFileName);
  const timestampedPrefix = `${baseName}-`;
  const legacyPrefix = `${baseName}.old`;

  // Collect all rotated log files with their stats
  const retainedFiles: Array<{ fullPath: string; mtimeMs: number; sizeBytes: number }> = [];

  entries.forEach(entry => {
    if (!entry.isFile()) {
      return;
    }
    const fileName = entry.name;
    const looksLikeTimestamped = fileName.startsWith(timestampedPrefix) && fileName.endsWith(ext);
    const looksLikeLegacy = fileName.startsWith(legacyPrefix);
    const isActiveFile = fileName === activeFileName;
    if (!isActiveFile && !looksLikeTimestamped && !looksLikeLegacy) {
      return;
    }

    const fullPath = path.join(directory, fileName);
    let stats: fs.Stats;
    try {
      stats = fs.statSync(fullPath);
    } catch {
      return;
    }

    // Remove archived files older than retention window. Keep active logs governed by rotation.
    if (!isActiveFile && now - stats.mtimeMs > retentionWindowMs) {
      try {
        fs.rmSync(fullPath);
      } catch {
        // Ignore cleanup errors so logging never fails.
      }
      return;
    }

    retainedFiles.push({ fullPath, mtimeMs: stats.mtimeMs, sizeBytes: stats.size });
  });

  // If we still have more than maxFiles, remove the oldest ones
  let rotatedFiles = retainedFiles.filter(file => path.basename(file.fullPath) !== activeFileName);
  if (rotatedFiles.length > maxFiles) {
    // Sort by modification time (oldest first)
    rotatedFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toRemove = rotatedFiles.slice(0, rotatedFiles.length - maxFiles);
    for (const file of toRemove) {
      try {
        fs.rmSync(file.fullPath);
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  rotatedFiles = retainedFiles.filter(
    file => path.basename(file.fullPath) !== activeFileName && fs.existsSync(file.fullPath)
  );
  const activeFiles = retainedFiles.filter(
    file => path.basename(file.fullPath) === activeFileName && fs.existsSync(file.fullPath)
  );
  rotatedFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let retainedBytes = [...rotatedFiles, ...activeFiles].reduce(
    (sum, file) => sum + file.sizeBytes,
    0
  );
  for (const file of rotatedFiles) {
    if (retainedBytes <= maxTotalBytes) {
      break;
    }
    try {
      fs.rmSync(file.fullPath);
      retainedBytes -= file.sizeBytes;
    } catch {
      // Ignore cleanup errors so logging never fails.
    }
  }
};

const ORPHAN_PROCESS_LIST_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
// Immutable generation paths plus the packaged Node and MCP script paths can exceed 360
// characters before their first semantic argument. Keep the process snapshot bounded, but retain
// enough of each command to classify session IDs and deploy-canary markers reliably.
const ORPHAN_PROCESS_COMMAND_MAX_CHARS = 2048;
const ORPHAN_PROCESS_LIST_COMMAND = `/bin/ps -ax -o pid=,ppid=,stat=,command= | /usr/bin/cut -c 1-${ORPHAN_PROCESS_COMMAND_MAX_CHARS}`;
const STALE_RESTART_RESOURCE_REAPER_INITIAL_DELAY_MS = Math.max(
  15_000,
  Number.parseInt(process.env.AGLIT_STALE_RESTART_RESOURCE_REAPER_INITIAL_DELAY_MS || '', 10) ||
    60_000
);
const STALE_RESTART_RESOURCE_REAPER_INTERVAL_MS = Math.max(
  60_000,
  Number.parseInt(process.env.AGLIT_STALE_RESTART_RESOURCE_REAPER_INTERVAL_MS || '', 10) ||
    5 * 60_000
);
let staleRestartResourceReaperStarted = false;

const isLikelyAglitProcessCommand = (command: string): boolean => {
  // Never another environment's app (Staging cleanup must not stop Production).
  if (!command || belongsToOtherAglitEnvironment(command)) return false;
  const normalized = normalizeProcessCommand(command);
  return (
    normalized.includes('/aglit ai.app/contents/') ||
    normalized.includes('/aglit ai (dev).app/contents/') ||
    normalized.includes('/aglit-ai/') ||
    normalized.includes('/aglit ai/aglit ai.exe') ||
    normalized.includes('/aglit ai (dev)/aglit ai.exe') ||
    normalized.includes('aglit-ai-dev-runtime-emulation') ||
    normalized.includes('aglit-smoke-release-userdata')
  );
};

const parsePortValue = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt((value || '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const isLikelyAglitCloudflaredCommand = (command: string): boolean => {
  if (!command || belongsToOtherAglitEnvironment(command)) return false;
  const normalized = normalizeProcessCommand(command);
  if (!normalized.includes('cloudflared') || !normalized.includes(' tunnel ')) {
    return false;
  }

  const candidatePorts = [
    parsePortValue(process.env.REMOTE_ACCESS_SERVER_PORT, 49118),
    parsePortValue(process.env.SERVER_PORT || process.env.PORT, 49117),
    parsePortValue(process.env.REMOTE_CHAT_PORT, 49119),
  ];

  return candidatePorts.some(
    port =>
      normalized.includes(`127.0.0.1:${port}`) ||
      normalized.includes(`localhost:${port}`) ||
      normalized.includes(`http://127.0.0.1:${port}`) ||
      normalized.includes(`http://localhost:${port}`)
  );
};

/**
 * Kill orphan child processes that may have been left behind.
 * This is limited to replaceable capture/browser helpers. Provider CLIs and their MCP stdio
 * processes are never app-owned cleanup targets, so long-running sessions survive generation
 * swaps and reconnect through the stable supervisor.
 */
const killOrphanChildProcesses = async (
  phase: 'startup' | 'shutdown' = 'shutdown',
  options: { includePreservedProviders?: boolean } = {}
): Promise<void> => {
  const { includePreservedProviders = false } = options;
  if (process.platform === 'win32') {
    try {
      const psCommand =
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
      const stdout = await execWindowsStartupProcessCommand(
        `powershell -NoProfile -Command "${psCommand}"`
      );
      const raw = (stdout || '').trim();
      if (!raw) {
        return;
      }

      const parsed = JSON.parse(raw);
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      const alivePids = new Set<number>();
      for (const entry of entries) {
        const pid = Number.parseInt(String(entry?.ProcessId ?? ''), 10);
        if (Number.isFinite(pid) && pid > 0) {
          alivePids.add(pid);
        }
      }

      let killedCount = 0;
      for (const entry of entries) {
        const pid = Number.parseInt(String(entry?.ProcessId ?? ''), 10);
        const ppid = Number.parseInt(String(entry?.ParentProcessId ?? ''), 10);
        const command = String(entry?.CommandLine ?? '');
        if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
          continue;
        }

        const normalizedCommand = normalizeProcessCommand(command);
        const isPreservedRestartResource =
          !includePreservedProviders && isPreservedRestartResourceProcessCommand(command);
        const isPatternMatch =
          !isPreservedRestartResource &&
          isRestartResourceProcessCommand(normalizedCommand);
        const isRendererLike =
          normalizedCommand.includes('aglit ai.exe" --type=') ||
          normalizedCommand.includes('aglit ai (dev).exe" --type=');
        const isAglitProcess =
          isLikelyAglitProcessCommand(command) || isLikelyAglitCloudflaredCommand(command);
        const parentMissing = Number.isFinite(ppid) && ppid > 0 && !alivePids.has(ppid);

        const shouldKill =
          isAglitProcess &&
          (phase === 'shutdown'
            ? isPatternMatch || isRendererLike
            : (isPatternMatch || isRendererLike) && parentMissing);

        if (!shouldKill) {
          continue;
        }

        try {
          process.kill(pid, 'SIGTERM');
          killedCount++;
          setTimeout(() => {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {
              // Process may have already exited
            }
          }, 500);
        } catch {
          // Process may have already exited
        }
      }

      if (killedCount > 0) {
        console.log(`🧹 [DesktopApp] Killed ${killedCount} orphan child processes during ${phase}`);
      }
    } catch (error) {
      console.warn('⚠️ [DesktopApp] Failed to enumerate orphan processes on Windows:', error);
    }
    return;
  }

  try {
    const { stdout } = await execAsync(ORPHAN_PROCESS_LIST_COMMAND, {
      maxBuffer: ORPHAN_PROCESS_LIST_MAX_BUFFER_BYTES,
    });
    const lines = (stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);

    type PosixProcessEntry = {
      pid: number;
      ppid: number;
      stat: string;
      command: string;
      normalizedCommand: string;
      isPatternMatch: boolean;
      isAglitProcess: boolean;
      isStopped: boolean;
      isParentOrphaned: boolean;
    };
    const parsedEntries: PosixProcessEntry[] = [];

    for (const line of lines) {
      // Parse: PID PPID STAT COMMAND
      const match = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
      if (!match) continue;

      const [, pidStr, ppidStr, stat, command] = match;
      const pid = parseInt(pidStr, 10);
      const ppid = parseInt(ppidStr, 10);
      if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) continue;

      const normalizedCommand = normalizeProcessCommand(command);
      parsedEntries.push({
        pid,
        ppid,
        stat,
        command,
        normalizedCommand,
        isStopped: stat.includes('T'),
        isParentOrphaned: Number.isFinite(ppid) && ppid === 1,
        isPatternMatch:
          (includePreservedProviders || !isPreservedRestartResourceProcessCommand(command)) &&
          isRestartResourceProcessCommand(normalizedCommand),
        isAglitProcess:
          isLikelyAglitProcessCommand(command) || isLikelyAglitCloudflaredCommand(command),
      });
    }

    // On startup, first identify parent/root stale candidates (usually orphaned provider CLIs).
    // Then also terminate matched children in the same pass so stale process chains are removed
    // without requiring another restart cycle.
    const startupRootCandidates = new Set<number>();
    if (phase === 'startup') {
      for (const entry of parsedEntries) {
        if (
          entry.isPatternMatch &&
          entry.isAglitProcess &&
          (entry.isStopped || entry.isParentOrphaned)
        ) {
          startupRootCandidates.add(entry.pid);
        }
      }
    }

    let killedCount = 0;
    for (const entry of parsedEntries) {
      const hasStartupTargetParent = phase === 'startup' && startupRootCandidates.has(entry.ppid);
      const shouldKill =
        entry.isPatternMatch &&
        entry.isAglitProcess &&
        (phase === 'shutdown' ||
          entry.isStopped ||
          entry.isParentOrphaned ||
          hasStartupTargetParent);

      if (shouldKill) {
        try {
          process.kill(entry.pid, 'SIGTERM');
          killedCount++;
          // Give SIGTERM a moment, then SIGKILL
          setTimeout(() => {
            try {
              process.kill(entry.pid, 'SIGKILL');
            } catch {
              // Process may have already exited
            }
          }, 500);
        } catch {
          // Process may have already exited
        }
      }
    }

    if (killedCount > 0) {
      console.log(`🧹 [DesktopApp] Killed ${killedCount} orphan child processes during ${phase}`);
    }
  } catch (error) {
    console.warn('⚠️ [DesktopApp] Failed to enumerate orphan processes:', error);
  }
};

const reapStaleRestartResourceProcesses = async (): Promise<number> => {
  if (!shouldPreserveRestartResourcesOnAppRestart()) {
    return 0;
  }

  if (process.platform === 'win32') {
    try {
      const psCommand =
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
      const stdout = await execWindowsStartupProcessCommand(
        `powershell -NoProfile -Command "${psCommand}"`
      );
      const raw = (stdout || '').trim();
      if (!raw) {
        return 0;
      }

      const parsed = JSON.parse(raw);
      const entries = (Array.isArray(parsed) ? parsed : [parsed])
        .map(entry => ({
          pid: Number.parseInt(String(entry?.ProcessId ?? ''), 10),
          ppid: Number.parseInt(String(entry?.ParentProcessId ?? ''), 10),
          command: String(entry?.CommandLine ?? ''),
        }))
        .filter(entry => Number.isFinite(entry.pid) && entry.pid > 0 && entry.pid !== process.pid)
        .filter(
          entry =>
            !belongsToOtherAglitEnvironment(entry.command) &&
            (isProviderProcessCommand(entry.command) ||
              (isBridgeResourceProcessCommand(entry.command) &&
                isLikelyAglitProcessCommand(entry.command)))
        );

      const pids = selectStaleBridgeResourcePids(entries);
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGTERM');
          setTimeout(() => {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {
              // Process may have already exited.
            }
          }, 1000);
        } catch {
          // Process may have already exited.
        }
      }
      if (pids.length > 0) {
        console.log(`🧹 [DesktopApp] Reaped ${pids.length} stale restart resource processes`);
      }
      return pids.length;
    } catch (error) {
      console.warn('⚠️ [DesktopApp] Failed to reap stale Windows restart resources:', error);
      return 0;
    }
  }

  try {
    const { stdout } = await execAsync(
      `/bin/ps -ax -o pid=,ppid=,stat=,command= | /usr/bin/cut -c 1-${ORPHAN_PROCESS_COMMAND_MAX_CHARS}`,
      {
        maxBuffer: ORPHAN_PROCESS_LIST_MAX_BUFFER_BYTES,
      }
    );
    const entries = (stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const match = line.match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
        if (!match) {
          return null;
        }
        const [, pidStr, ppidStr, stat, command] = match;
        return {
          pid: Number.parseInt(pidStr, 10),
          ppid: Number.parseInt(ppidStr, 10),
          stat,
          command,
        };
      })
      .filter(
        (entry): entry is { pid: number; ppid: number; stat: string; command: string } =>
          entry !== null &&
          Number.isFinite(entry.pid) &&
          entry.pid > 0 &&
          entry.pid !== process.pid &&
          !belongsToOtherAglitEnvironment(entry.command) &&
          (isProviderProcessCommand(entry.command) ||
            (isBridgeResourceProcessCommand(entry.command) &&
              isLikelyAglitProcessCommand(entry.command)))
      );

    const pids = selectStaleBridgeResourcePids(entries);
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM');
        setTimeout(() => {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // Process may have already exited.
          }
        }, 1000);
      } catch {
        // Process may have already exited.
      }
    }
    if (pids.length > 0) {
      console.log(`🧹 [DesktopApp] Reaped ${pids.length} stale restart resource processes`);
    }
    return pids.length;
  } catch (error) {
    console.warn('⚠️ [DesktopApp] Failed to reap stale restart resources:', error);
    return 0;
  }
};

const startStaleRestartResourceReaper = (): void => {
  if (staleRestartResourceReaperStarted) {
    return;
  }
  staleRestartResourceReaperStarted = true;

  const runReaper = () => {
    void reapStaleRestartResourceProcesses();
  };

  const initialTimer = setTimeout(runReaper, STALE_RESTART_RESOURCE_REAPER_INITIAL_DELAY_MS);
  initialTimer.unref?.();
  const interval = setInterval(runReaper, STALE_RESTART_RESOURCE_REAPER_INTERVAL_MS);
  interval.unref?.();
};

// Only this Desktop's tunnels: a machine-wide `taskkill /IM cloudflared.exe`
// also cut the other environment's (e.g. Production's) remote access.
const killCloudflaredProcesses = (): boolean => killOwnCloudflaredProcesses(isLikelyAglitCloudflaredCommand);

const listOtherAglitProcessPids = async (): Promise<number[]> => {
  const pids = new Set<number>();

  if (process.platform === 'win32') {
    try {
      const psCommand =
        'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress';
      const stdout = await execWindowsStartupProcessCommand(
        `powershell -NoProfile -Command "${psCommand}"`
      );
      const raw = (stdout || '').trim();
      if (!raw) {
        return [];
      }

      const parsed = JSON.parse(raw);
      const entries = Array.isArray(parsed) ? parsed : [parsed];
      for (const entry of entries) {
        const pid = Number.parseInt(String(entry?.ProcessId ?? ''), 10);
        const command = String(entry?.CommandLine ?? '');
        if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
          continue;
        }
        if (!command) {
          continue;
        }
        if (isLikelyAglitProcessCommand(command) || isAglitProcessCommand(command)) {
          pids.add(pid);
        }
      }
      return Array.from(pids);
    } catch (error) {
      console.warn('⚠️ [EmergencyKill] Failed to enumerate Windows processes:', error);
      return [];
    }
  }

  try {
    const { stdout } = await execAsync('/bin/ps -ax -o pid=,command=');
    const lines = (stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);

    for (const line of lines) {
      const match = line.match(/^(\d+)\s+(.*)$/);
      if (!match) {
        continue;
      }
      const [, pidStr, command] = match;
      const pid = Number.parseInt(pidStr, 10);
      if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
        continue;
      }
      if (isLikelyAglitProcessCommand(command) || isAglitProcessCommand(command)) {
        pids.add(pid);
      }
    }
  } catch (error) {
    console.warn('⚠️ [EmergencyKill] Failed to enumerate POSIX processes:', error);
  }

  return Array.from(pids);
};

const terminateProcessTree = async (pid: number): Promise<void> => {
  if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) {
    return;
  }

  if (process.platform === 'win32') {
    try {
      await execAsync(`taskkill /PID ${pid} /T /F`);
      return;
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process may have already exited.
      }
      return;
    }
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Process group may not exist.
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Process may have already exited.
  }

  await new Promise(resolve => setTimeout(resolve, 200));

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Process group may already be terminated.
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Process may already be terminated.
  }
};

const emergencyKillAllAglitProcesses = async (): Promise<{
  success: boolean;
  emergency: boolean;
  providerInvocationsKilled: number;
  childProcessCleanupAttempted: boolean;
  cloudflaredTerminationAttempted: boolean;
  terminatedOtherAglitPids: number[];
  selfTerminationScheduled: boolean;
  message: string;
}> => {
  let providerInvocationsKilled = 0;
  try {
    providerInvocationsKilled = killAllProviderInvocations('SIGKILL', {
      includePreservedProviders: true,
    });
  } catch (error) {
    console.warn('⚠️ [EmergencyKill] Failed to kill provider invocations:', error);
  }

  try {
    await killOrphanChildProcesses('shutdown', { includePreservedProviders: true });
  } catch (error) {
    console.warn('⚠️ [EmergencyKill] Failed orphan child cleanup:', error);
  }

  const cloudflaredTerminationAttempted = killCloudflaredProcesses();

  const terminatedOtherAglitPids: number[] = [];
  const otherPids = await listOtherAglitProcessPids();
  for (const pid of otherPids) {
    try {
      await terminateProcessTree(pid);
      terminatedOtherAglitPids.push(pid);
    } catch (error) {
      console.warn(`⚠️ [EmergencyKill] Failed to terminate PID ${pid}:`, error);
    }
  }

  // The kill switch is a deliberate stop: record it so the updater's crash
  // relaunch (packages/cli/src/update-worker.cjs) does not start the app again.
  try { (app as any)?.emit?.('aglit-deliberate-exit'); } catch { /* Best effort. */ }
  const shutdownTimer = setTimeout(() => {
    try {
      app?.exit?.(1);
    } catch (error) {
      console.warn('⚠️ [EmergencyKill] app.exit failed:', error);
    }
    process.exit(1);
  }, 800);
  shutdownTimer.unref?.();

  return {
    success: true,
    emergency: true,
    providerInvocationsKilled,
    childProcessCleanupAttempted: true,
    cloudflaredTerminationAttempted,
    terminatedOtherAglitPids,
    selfTerminationScheduled: true,
    message: 'Emergency kill switch activated. Aglit shutdown scheduled.',
  };
};

const rotateLogWithRetention = (
  file: any,
  options: { retentionWindowMs: number; maxSizeBytes: number }
): void => {
  const currentPath = typeof file?.toString === 'function' ? file.toString() : '';
  if (!currentPath) {
    return;
  }

  const parsed = path.parse(currentPath);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archiveFileName = `${parsed.name}-${timestamp}-pid${process.pid}${parsed.ext}`;
  const archivePath = path.join(parsed.dir, archiveFileName);

  try {
    fs.renameSync(currentPath, archivePath);
  } catch {
    const fallbackCrop = Math.min(Math.round(options.maxSizeBytes / 4) || 0, 256 * 1024);
    try {
      file?.crop?.(Math.max(fallbackCrop, 64 * 1024));
    } catch {
      // Ignore crop failures and keep current log.
    }
    return;
  }

  cleanupArchivedLogs(parsed.dir, `${parsed.name}${parsed.ext}`, options.retentionWindowMs);
  if (process.platform === 'darwin') {
    try { void require('../shared/diagnostic-log-budget.cjs').enforceAglitLogBudget().catch(() => {}); }
    catch { /* Diagnostics must not interrupt the running application. */ }
  }
};

const parsePortFromEnv = (name: string, fallback: number): number => {
  const raw = (process.env[name] || '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 65535) {
    return fallback;
  }
  return parsed;
};

const waitForPortToFree = async (port: number, attempts = 12, delayMs = 250): Promise<boolean> => {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const available = await isPortAvailable(port, '127.0.0.1');
    if (available) {
      return true;
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
  return false;
};

const resolveListeningPidsForPort = async (port: number): Promise<number[]> => {
  if (process.platform === 'win32') {
    try {
      const stdout = await execWindowsStartupProcessCommand('netstat -ano -p tcp');
      const pids = new Set<number>();
      const lines = (stdout || '').split(/\r?\n/);

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.toUpperCase().startsWith('TCP')) {
          continue;
        }

        const parts = line.split(/\s+/);
        if (parts.length < 5) {
          continue;
        }

        const localAddress = parts[1] || '';
        const state = (parts[3] || '').toUpperCase();
        const pidRaw = parts[4] || '';
        if (!localAddress.endsWith(`:${port}`) || state !== 'LISTENING') {
          continue;
        }

        const pid = Number.parseInt(pidRaw, 10);
        if (Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
          pids.add(pid);
        }
      }

      return Array.from(pids);
    } catch {
      return [];
    }
  }

  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return [];
  }

  try {
    const { stdout } = await execAsync(`/usr/sbin/lsof -nP -t -iTCP:${port} -sTCP:LISTEN`);
    return (stdout || '')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => Number.parseInt(line, 10))
      .filter(pid => Number.isFinite(pid) && pid > 0 && pid !== process.pid);
  } catch {
    return [];
  }
};

const resolveProcessCommand = async (pid: number): Promise<string> => {
  if (process.platform === 'win32') {
    try {
      const stdout = await execWindowsStartupProcessCommand(
        `powershell -NoProfile -Command "$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue; if ($p) { $p.CommandLine }"`
      );
      const commandLine = (stdout || '').trim();
      if (commandLine) {
        return commandLine;
      }
    } catch {
      // Fall through to Get-Process fallback.
    }

    try {
      const stdout = await execWindowsStartupProcessCommand(
        `powershell -NoProfile -Command "$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.Path }"`
      );
      return (stdout || '').trim();
    } catch {
      return '';
    }
  }

  try {
    const { stdout } = await execAsync(`/bin/ps -p ${pid} -o command=`);
    return (stdout || '').trim();
  } catch {
    return '';
  }
};

const isAglitProcessCommand = (command: string): boolean => {
  if (!command || belongsToOtherAglitEnvironment(command)) return false;
  const normalized = normalizeProcessCommand(command);
  return (
    normalized.includes('/aglit ai.app/contents/') ||
    normalized.includes('/aglit ai (dev).app/contents/') ||
    normalized.includes('/dist-electron/desktop-app/') ||
    normalized.includes('/aglit ai/aglit ai.exe') ||
    normalized.includes('/aglit ai (dev)/aglit ai.exe') ||
    normalized.includes('/release/win-unpacked/')
  );
};

const isSafeStartupCleanupTarget = (command: string): boolean => {
  if (!isAglitProcessCommand(command)) return false;
  if (process.env.NODE_ENV === 'production') return true;

  const normalized = normalizeProcessCommand(command);
  return (
    normalized.includes('/aglit ai (dev).app/contents/') ||
    normalized.includes('/dist-dev-electron/desktop-app/') ||
    normalized.includes('/.cache/dev-electron-dist/')
  );
};

/**
 * Ensure startup ports are free by terminating stale Aglit processes from a previous run.
 * This helps recover from crashed/stranded instances that still hold listeners.
 */
const cleanupStaleStartupListeners = async (): Promise<void> => {
  if (process.env.AGLIT_DISABLE_STARTUP_PORT_CLEANUP === '1') {
    return;
  }
  if (shouldSkipStartupPortCleanup()) {
    console.log(
      'ℹ️ [Startup] Skipping stale listener cleanup because multi-instance/canary port isolation is enabled.'
    );
    return;
  }

  const ports = [
    parsePortFromEnv('SERVER_PORT', DEFAULT_SERVER_PORT),
    parsePortFromEnv('REMOTE_ACCESS_SERVER_PORT', 49118),
    parsePortFromEnv('REMOTE_CHAT_PORT', 49119),
  ];

  const busyPorts = new Set<number>();
  for (const port of ports) {
    // eslint-disable-next-line no-await-in-loop
    const available = await isPortAvailable(port, '127.0.0.1');
    if (!available) {
      busyPorts.add(port);
    }
  }

  if (busyPorts.size === 0) {
    return;
  }

  const pids = new Set<number>();
  for (const port of busyPorts) {
    // eslint-disable-next-line no-await-in-loop
    const listeners = await resolveListeningPidsForPort(port);
    listeners.forEach(pid => pids.add(pid));
  }

  if (pids.size === 0) {
    console.warn(
      `⚠️ [Startup] Ports busy (${Array.from(busyPorts).join(', ')}) but owner PID lookup failed`
    );
    return;
  }

  const terminated: number[] = [];
  for (const pid of pids) {
    // eslint-disable-next-line no-await-in-loop
    const command = await resolveProcessCommand(pid);
    if (!isSafeStartupCleanupTarget(command)) {
      console.warn(`⚠️ [Startup] Port owner PID ${pid} is outside this runtime channel. Skipping.`);
      continue;
    }

    try {
      process.kill(pid, 'SIGTERM');
      terminated.push(pid);
    } catch {
      // Process may already have exited.
    }
  }

  if (terminated.length === 0) {
    console.warn('⚠️ [Startup] No stale Aglit listeners were terminated.');
    return;
  }

  await new Promise(resolve => setTimeout(resolve, 600));
  for (const pid of terminated) {
    try {
      process.kill(pid, 0);
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited after SIGTERM.
    }
  }

  const stillBusy: number[] = [];
  for (const port of busyPorts) {
    // eslint-disable-next-line no-await-in-loop
    const freed = await waitForPortToFree(port);
    if (!freed) {
      stillBusy.push(port);
    }
  }

  if (stillBusy.length > 0) {
    console.warn(`⚠️ [Startup] Ports still busy after cleanup: ${stillBusy.join(', ')}`);
  } else {
    console.log(
      `✅ [Startup] Cleared stale listeners on ports: ${Array.from(busyPorts).join(', ')} (pids: ${terminated.join(', ')})`
    );
  }
};

// Conditional Electron imports - only when running in Electron context
let BrowserWindow: any,
  nativeTheme: typeof import('electron').nativeTheme,
  Menu: any,
  Notification: any,
  Tray: any,
  nativeImage: any,
  dialog: any,
  app: any,
  ipcMain: any,
  electronDesktopCapturer: any,
  protocol: any,
  electronScreen: any,
  electronSession: any,
  systemPreferences: any,
  powerSaveBlocker: any,
  powerMonitor: any,
  globalShortcut: any;

try {
  // Only import Electron if we're in an Electron context
  const electron = require('electron');
  BrowserWindow = electron.BrowserWindow;
  nativeTheme = electron.nativeTheme;
  Menu = electron.Menu;
  Notification = electron.Notification;
  Tray = electron.Tray;
  nativeImage = electron.nativeImage;
  dialog = electron.dialog;
  app = electron.app;

  // Set app name based on dev/prod mode for platform-standard userData paths
  // This must happen before any getPath() calls
  const appNameSuffix = isDevModeEarly() ? ' (Dev)' : '';
  if (!configureCustomerHostProfile(app)) {
    app.setName(desktopEnvironment?.productName || `Aglit Computer Use${appNameSuffix}`);
    // Keep existing profiles when the visible app name changes.
    app.setPath('userData', path.join(app.getPath('appData'), resolveUserDataAppNameEarly()));
  }
  if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
    const appUserModelId = desktopEnvironment?.appId || (isComputerUse() ? 'ai.aglit.computer-use' : WINDOWS_APP_USER_MODEL_ID);
    app.setAppUserModelId(appUserModelId);
    setWindowsLauncherAppId(appUserModelId);
  }

  // Allow overriding Electron's profile/userData directory for smoke tests,
  // managed supervisors, and supervised runtime generations. AGLIT_USER_DATA_PATH
  // remains the shared Aglit storage root used by sessions/tasks/provider
  // recovery; AGLIT_ELECTRON_USER_DATA_PATH only controls Chromium/Electron
  // profile state so concurrent generations do not fight over a profile lock.
  // This must be set before any app.getPath('userData') calls (and before Electron spawns
  // Chromium helpers that inherit --user-data-dir).
  const userDataOverride = (
    process.env.AGLIT_ELECTRON_USER_DATA_PATH ||
    process.env.AGLIT_USER_DATA_PATH ||
    ''
  ).trim();
  if (userDataOverride) {
    const resolved = userDataOverride.startsWith('~/')
      ? path.join(os.homedir(), userDataOverride.slice(2))
      : userDataOverride;
    // Reject conflicting ownership before creation; never swallow this guard in
    // the best-effort Electron profile setup below.
    rewriteManagedDevUserDataPathEarly(resolved);
    try {
      fs.mkdirSync(resolved, { recursive: true });
      app.setPath('userData', resolved);
    } catch (error) {
      console.warn('⚠️ [Startup] Failed to apply Electron userData override:', error);
    }
  }

  process.env.AGLIT_IS_PACKAGED = app.isPackaged ? '1' : '0';
  process.env.AGLIT_DISABLE_STANDALONE_SERVER_AUTOSTART = '1';

  // Set AGLIT_USER_DATA_PATH for API server and other processes that don't have access to app.
  // If a shared storage path was provided, preserve it; Electron may be using a separate
  // per-generation profile path via AGLIT_ELECTRON_USER_DATA_PATH.
  if (!(process.env.AGLIT_USER_DATA_PATH || '').trim()) {
    process.env.AGLIT_USER_DATA_PATH = app.getPath('userData');
  }
  process.env.AGLIT_ELECTRON_USER_DATA_PATH = app.getPath('userData');

  ipcMain = electron.ipcMain;
  electronDesktopCapturer = electron.desktopCapturer;
  electronSession = electron.session;
  protocol = electron.protocol;
  electronScreen = electron.screen;
  powerMonitor = electron.powerMonitor;
  globalShortcut = electron.globalShortcut;
  if (protocol?.registerSchemesAsPrivileged) {
    try {
      protocol.registerSchemesAsPrivileged([
        {
          scheme: APP_SCHEME,
          privileges: {
            secure: true,
            standard: true,
            supportFetchAPI: true,
            corsEnabled: false,
          },
        },
      ]);
      console.log(`✅ [Protocol] Registered ${APP_SCHEME}:// as privileged scheme`);
    } catch (schemeError) {
      console.warn(
        `⚠️ [Protocol] Failed to register ${APP_SCHEME} as privileged scheme:`,
        schemeError
      );
    }
  }
  systemPreferences = electron.systemPreferences;
  powerSaveBlocker = electron.powerSaveBlocker;

  try {
    const declaredVersion = readDesktopPackageVersion();
    if (
      declaredVersion &&
      typeof declaredVersion === 'string' &&
      !app?.isPackaged &&
      typeof app?.setVersion === 'function'
    ) {
      app.setVersion(declaredVersion);
      console.log(`🔧 [Version] Dev app version overridden to ${declaredVersion}`);
    }
  } catch (error) {
    console.warn('⚠️ [Version] Failed to override dev app version:', error);
  }
} catch (error) {
  // Running as pure Node.js (Claude Desktop scenario)
  if (['AGLIT_CUSTOMER_PROFILE_DENIED', 'AGLIT_DEV_PROFILE_DENIED'].includes((error as { code?: string })?.code || '')) throw error;
  console.log('🔧 Running as pure Node.js MCP server (no Electron context)');
}

const resolveConsoleLogLevel = (): false | string => {
  const configuredLevel = process.env.AGLIT_LOG_CONSOLE_LEVEL?.trim();
  if (!configuredLevel || configuredLevel === '0' || configuredLevel.toLowerCase() === 'false') {
    return false;
  }

  return configuredLevel;
};

// Configure logging so bundled builds persist diagnostics to disk
try {
  log.initialize({ spyRendererConsole: false, preload: true });
  log.catchErrors({ showDialog: false });

  const fileLevel = (process.env.AGLIT_LOG_FILE_LEVEL ||
    process.env.AGLIT_LOG_LEVEL ||
    'warn') as any;
  const consoleLevel = resolveConsoleLogLevel() as any;

  log.transports.file.level = fileLevel;
  log.transports.console.level = consoleLevel;
  log.transports.file.maxSize = 5 * 1024 * 1024; // 5 MB rolling files (reduced from 10MB)

  const logRetentionDays = resolveLogRetentionDays();
  const logRetentionWindowMs = logRetentionDays * ONE_DAY_IN_MS;
  log.transports.file.archiveLogFn = file =>
    rotateLogWithRetention(file, {
      retentionWindowMs: logRetentionWindowMs,
      maxSizeBytes: log.transports.file.maxSize,
    });

  const logDir = path.join(getUserDataPathEarly(), 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  log.transports.file.resolvePathFn = () => path.join(logDir, 'main.log');

  // Disable IPC transport to prevent feedback loops (main -> renderer -> main)
  // Renderer logs are only forwarded if AGLIT_RENDERER_CONSOLE_FORWARDING is set
  log.transports.ipc.level = false;

  Object.assign(console, log.functions);
  protectConsoleOutput(console, []);


  try {
    const targetFile = log.transports.file.getFile();
    const resolvedPath = targetFile?.path;
    if (resolvedPath) {
      cleanupArchivedLogs(
        path.dirname(resolvedPath),
        path.basename(resolvedPath),
        logRetentionWindowMs
      );
    }
    log.info(`electron-log initialized. Writing to ${resolvedPath ?? 'unknown file'}`);
  } catch (resolveError) {
    log.warn('electron-log initialized, but failed to resolve log file path:', resolveError);
  }
} catch (logInitError) {
  console.warn(
    '⚠️ Failed to initialize electron-log. Falling back to console output only:',
    logInitError
  );
}

// The file logger owns its diagnostic bound in every app mode, including
// Computer Use and console-only fallback. API startup may run independently.

const rendererConsoleLevelMap: Record<number, 'info' | 'warn' | 'error'> = {
  0: 'info', // console.log / console.info
  1: 'warn', // console.warn
  2: 'error', // console.error
  3: 'error',
};

const parseDesktopCaptureNumericId = (value: string | null | undefined): number | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const direct = Number.parseInt(trimmed, 10);
  if (Number.isFinite(direct)) {
    return direct;
  }
  const match = trimmed.match(/(\d+)/);
  if (!match?.[1]) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
};

const resolveDesktopCaptureSourceForStream = async (params: {
  streamId: string;
  streamType?: 'desktop' | 'app' | 'browser';
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
}): Promise<{
  sourceId: string;
  sourceName: string;
  targetType: 'screen' | 'window';
  displayBounds?: { x?: number; y?: number; width: number; height: number };
  captureWidth?: number;
  captureHeight?: number;
  scaleFactor?: number;
} | null> => {
  if (!electronDesktopCapturer || typeof electronDesktopCapturer.getSources !== 'function') {
    return null;
  }

  if (process.platform === 'darwin') {
    const screenRecordingStatus = PermissionManager.getScreenRecordingStatus(systemPreferences);
    if (screenRecordingStatus !== 'granted') {
      console.warn(
        '[DesktopCapture] Electron screen recording preflight is non-granted; continuing to source lookup',
        {
          status: screenRecordingStatus,
          reason:
            'Managed macOS images may have valid ScreenCaptureKit/TCC grants while Electron reports a stale media access status.',
        }
      );
    }
  }

  const DESKTOP_CAPTURE_SOURCE_LOOKUP_TIMEOUT_MS = 15000;
  const DESKTOP_CAPTURE_DIRECT_LOOKUP_TIMEOUT_MS = 5000;
  const DESKTOP_CAPTURE_QUEUED_LOOKUP_TIMEOUT_MS = 8000;

  const getSourcesWithTimeout = async (
    options: Electron.SourcesOptions,
    timeoutMs = DESKTOP_CAPTURE_SOURCE_LOOKUP_TIMEOUT_MS,
    sourceOptions?: { preferDirect?: boolean }
  ): Promise<Electron.DesktopCapturerSource[]> => {
    const startedAt = Date.now();
    const remainingMs = () => Math.max(1000, timeoutMs - (Date.now() - startedAt));
    const withTimeout = async <T>(
      promise: Promise<T>,
      label: string,
      budgetMs: number
    ): Promise<T> =>
      await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          setTimeout(() => {
            reject(new Error(`${label} timed out after ${budgetMs}ms`));
          }, budgetMs);
        }),
      ]);

    const fallbackGetSources = async (
      budgetMs: number
    ): Promise<Electron.DesktopCapturerSource[]> =>
      await withTimeout(
        queryDesktopCaptureSources(options, budgetMs),
        'desktopCapturer.getSources',
        budgetMs
      );

    const queuedGetSources = async (
      budgetMs: number
    ): Promise<Electron.DesktopCapturerSource[] | null> => {
      try {
        const windowRecordingService =
          container.resolve<WindowRecordingService>(WindowRecordingService);
        const queueGetSources = (windowRecordingService as any)?.queueGetSources;
        if (typeof queueGetSources === 'function') {
          return await withTimeout(
            queueGetSources.call(windowRecordingService, options, { disableCache: false }),
            'queueGetSources',
            budgetMs
          );
        }
      } catch (error) {
        if (sourceOptions?.preferDirect) {
          console.warn('[DesktopCapture] Queued desktop source lookup fallback failed', error);
        }
      }
      return null;
    };

    if (sourceOptions?.preferDirect) {
      try {
        return await fallbackGetSources(
          Math.min(DESKTOP_CAPTURE_DIRECT_LOOKUP_TIMEOUT_MS, remainingMs())
        );
      } catch (error) {
        const queuedSources = await queuedGetSources(
          Math.min(DESKTOP_CAPTURE_QUEUED_LOOKUP_TIMEOUT_MS, remainingMs())
        );
        if (queuedSources) {
          console.warn(
            '[DesktopCapture] Direct desktop source lookup failed; using queued fallback',
            error
          );
          return queuedSources;
        }
        throw error;
      }
    }

    const queuedSources = await queuedGetSources(
      Math.min(DESKTOP_CAPTURE_QUEUED_LOOKUP_TIMEOUT_MS, remainingMs())
    );
    if (queuedSources) {
      return queuedSources;
    }

    return await fallbackGetSources(remainingMs());
  };

  const streamId = params.streamId.trim();
  if (!streamId) {
    return null;
  }

  const hintedDisplayId =
    typeof params.displayId === 'number' && Number.isFinite(params.displayId)
      ? String(params.displayId)
      : null;
  // Registered device streams represent one control surface, so an app target
  // must capture its exact window rather than the display underneath it.
  const exactWindowCapture = params.streamType === 'app' && streamId.startsWith('device:');
  const explicitWindowId =
    typeof params.windowId === 'string' && params.windowId.trim().length > 0
      ? params.windowId.trim()
      : null;
  const explicitAppId =
    typeof params.appId === 'string' && params.appId.trim().length > 0 ? params.appId.trim() : null;
  const explicitAppName =
    typeof params.appName === 'string' && params.appName.trim().length > 0
      ? params.appName.trim()
      : null;
  const explicitWindowTitle =
    typeof params.windowTitle === 'string' && params.windowTitle.trim().length > 0
      ? params.windowTitle.trim()
      : null;
  let resolvedTargetWindowBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null = null;

  if (
    params.streamType === 'desktop' ||
    hintedDisplayId ||
    streamId.toLowerCase().startsWith('display-')
  ) {
    const displayId = hintedDisplayId ?? streamId.slice('display-'.length).trim();
    if (!displayId) {
      return null;
    }
    const sources = await getSourcesWithTimeout(
      {
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
        fetchWindowIcons: false,
      },
      DESKTOP_CAPTURE_SOURCE_LOOKUP_TIMEOUT_MS,
      { preferDirect: true }
    );
    let displays: Array<{ id: string | number; primary: boolean }> = [];
    try {
      const electronScreen = require('electron')?.screen;
      const primaryDisplayId = electronScreen?.getPrimaryDisplay?.()?.id;
      const allDisplays = electronScreen?.getAllDisplays?.();
      if (Array.isArray(allDisplays)) {
        displays = allDisplays
          .map((display: any) => ({
            id: display?.id,
            primary:
              display?.id != null &&
              primaryDisplayId != null &&
              String(display.id) === String(primaryDisplayId),
          }))
          .filter(display => display.id != null);
      }
    } catch {
      // Best-effort display metadata lookup for Windows display index mapping.
    }
    const match = matchDesktopCaptureScreenSource({
      sources,
      requestedDisplayId: displayId,
      platform: process.platform,
      displays,
    });
    const parsedDisplayId = Number.parseInt(displayId, 10);
    const displayMetrics = getDisplayMetricsForDesktopCapture(
      typeof params.displayId === 'number' && Number.isFinite(params.displayId)
        ? params.displayId
        : Number.isFinite(parsedDisplayId)
          ? parsedDisplayId
          : null
    );
    return match
      ? {
          sourceId: String(match.id),
          sourceName: String(match.name ?? ''),
          targetType: 'screen',
          ...(displayMetrics ?? {}),
        }
      : null;
  }

  let targetNumericId = parseDesktopCaptureNumericId(explicitWindowId ?? streamId);
  if ((params.streamType === 'app' || params.streamType === 'browser') && targetNumericId != null) {
    try {
      const desktopService = container.resolve<any>('DesktopService');
      const candidateIdentifiers = [explicitAppId, explicitAppName].filter(
        (value): value is string => Boolean(value)
      );
      const candidateWindowLists = await Promise.all(
        (candidateIdentifiers.length > 0 ? candidateIdentifiers : [undefined]).map(identifier =>
          desktopService?.getWindows?.(identifier)
        )
      );
      const appWindows = candidateWindowLists.flatMap((windows: any) =>
        Array.isArray(windows) ? windows : []
      );
      const candidateWindow =
        appWindows.find((window: any) => {
          const id =
            typeof window?.id === 'number' && Number.isFinite(window.id)
              ? window.id
              : typeof window?.numericId === 'number' && Number.isFinite(window.numericId)
                ? window.numericId
                : null;
          return id === targetNumericId;
        }) ?? null;
      if (candidateWindow?.bounds) {
        resolvedTargetWindowBounds = {
          x: Number(candidateWindow.bounds.x) || 0,
          y: Number(candidateWindow.bounds.y) || 0,
          width: Number(candidateWindow.bounds.width) || 0,
          height: Number(candidateWindow.bounds.height) || 0,
        };
      }
    } catch {
      // Best-effort lookup; fall through to existing source matching below.
    }
  }
  if (!resolvedTargetWindowBounds && (explicitAppId || explicitAppName || explicitWindowTitle)) {
    try {
      const desktopService = container.resolve<any>('DesktopService');
      const candidateIdentifiers = [explicitAppId, explicitAppName].filter(
        (value): value is string => Boolean(value)
      );
      const candidateWindowLists = await Promise.all(
        (candidateIdentifiers.length > 0 ? candidateIdentifiers : [undefined]).map(identifier =>
          desktopService?.getWindows?.(identifier)
        )
      );
      const appWindows = candidateWindowLists.flatMap((windows: any) =>
        Array.isArray(windows) ? windows : []
      );
      const normalizedTitle = explicitWindowTitle?.toLowerCase() ?? null;
      const titleExactMatch = normalizedTitle
        ? appWindows.find((window: any) => {
            const title =
              typeof window?.title === 'string' ? window.title.trim().toLowerCase() : '';
            return title.length > 0 && title === normalizedTitle;
          })
        : null;
      const titleContainsMatch = normalizedTitle
        ? appWindows.find((window: any) => {
            const title =
              typeof window?.title === 'string' ? window.title.trim().toLowerCase() : '';
            return title.length > 0 && title.includes(normalizedTitle);
          })
        : null;
      const candidateWindow =
        titleExactMatch ??
        titleContainsMatch ??
        appWindows.find((window: any) => window?.isFrontmost) ??
        appWindows[0] ??
        (await desktopService?.getFrontmostWindow?.(explicitAppId ?? explicitAppName)) ??
        null;
      const resolvedWindowId =
        candidateWindow &&
        typeof candidateWindow.id === 'number' &&
        Number.isFinite(candidateWindow.id)
          ? candidateWindow.id
          : candidateWindow &&
              typeof candidateWindow.numericId === 'number' &&
              Number.isFinite(candidateWindow.numericId)
            ? candidateWindow.numericId
            : null;
      if (resolvedWindowId != null) {
        targetNumericId = resolvedWindowId;
      }
      if (candidateWindow?.bounds) {
        resolvedTargetWindowBounds = {
          x: Number(candidateWindow.bounds.x) || 0,
          y: Number(candidateWindow.bounds.y) || 0,
          width: Number(candidateWindow.bounds.width) || 0,
          height: Number(candidateWindow.bounds.height) || 0,
        };
      }
    } catch {
      // Best-effort lookup; fall through to desktop capturer matching below.
    }
  }

  const findWindowCaptureSource = async (): Promise<Electron.DesktopCapturerSource | null> => {
    const sources = await getSourcesWithTimeout({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    });
    const normalizedWindowTitle = explicitWindowTitle?.trim().toLowerCase() ?? null;
    const idMatch =
      sources.find((source: any) => {
        const sourceId = String(source?.id ?? '');
        if (sourceId === streamId) {
          return true;
        }
        if (explicitWindowId && sourceId === explicitWindowId) {
          return true;
        }
        const sourceNumericId = parseDesktopCaptureNumericId(sourceId);
        return targetNumericId !== null && sourceNumericId === targetNumericId;
      }) ?? null;
    const titleExactMatch =
      normalizedWindowTitle == null
        ? null
        : (sources.find((source: any) => {
            const sourceName =
              typeof source?.name === 'string' ? source.name.trim().toLowerCase() : '';
            return sourceName.length > 0 && sourceName === normalizedWindowTitle;
          }) ?? null);
    const titleContainsMatch =
      normalizedWindowTitle == null
        ? null
        : (sources.find((source: any) => {
            const sourceName =
              typeof source?.name === 'string' ? source.name.trim().toLowerCase() : '';
            return sourceName.length > 0 && sourceName.includes(normalizedWindowTitle);
          }) ?? null);
    return exactWindowCapture ? idMatch : idMatch ?? titleExactMatch ?? titleContainsMatch ?? null;
  };

  if (
    !exactWindowCapture &&
    (params.streamType === 'app' || params.streamType === 'browser') &&
    resolvedTargetWindowBounds &&
    resolvedTargetWindowBounds.width > 0 &&
    resolvedTargetWindowBounds.height > 0
  ) {
    try {
      const electronScreen = require('electron')?.screen;
      const displays = electronScreen?.getAllDisplays?.();
      const targetCenterX = resolvedTargetWindowBounds.x + resolvedTargetWindowBounds.width / 2;
      const targetCenterY = resolvedTargetWindowBounds.y + resolvedTargetWindowBounds.height / 2;
      const containingDisplay = Array.isArray(displays)
        ? displays.find((display: any) => {
            const bounds = display?.bounds;
            return (
              bounds &&
              targetCenterX >= bounds.x &&
              targetCenterX < bounds.x + bounds.width &&
              targetCenterY >= bounds.y &&
              targetCenterY < bounds.y + bounds.height
            );
          })
        : null;
      if (containingDisplay?.id != null) {
        const screenSources = await getSourcesWithTimeout({
          types: ['screen'],
          thumbnailSize: { width: 0, height: 0 },
          fetchWindowIcons: false,
        });
        const match = matchDesktopCaptureScreenSource({
          sources: screenSources,
          requestedDisplayId: String(containingDisplay.id),
          platform: process.platform,
          displays: displays
            .map((display: any) => ({
              id: display?.id,
              primary: Boolean(
                display?.id != null && electronScreen?.getPrimaryDisplay?.()?.id === display?.id
              ),
            }))
            .filter((display: any) => display.id != null),
        });
        if (match) {
          return {
            sourceId: String(match.id),
            sourceName: String(match.name ?? ''),
            targetType: 'screen',
          };
        }
      }
    } catch {
      // Fall back to window capture if display resolution fails.
    }
  }
  const match = await findWindowCaptureSource();
  return match
    ? {
        sourceId: String(match.id),
        sourceName: String(match.name ?? ''),
        targetType: 'window',
      }
    : null;
};

type PendingDisplayMediaTarget = {
  captureConsentRequestId?: string;
  streamId: string;
  streamType?: 'desktop' | 'app' | 'browser';
  appId?: string;
  appName?: string;
  windowId?: string;
  windowTitle?: string;
  displayId?: number | null;
  captureSpeakerAudio?: boolean;
  requestedAt: number;
};

const pendingDisplayMediaTargetsByWebContentsId = new Map<number, PendingDisplayMediaTarget>();
let displayMediaRequestHandlerConfigured = false;

const getDisplayMediaRequestWebContentsId = (request: any): number | null => {
  try {
    const frame = request?.frame;
    if (!frame || frame.detached) return null;
    const contents = require('electron').webContents.fromFrame(frame);
    return contents && !contents.isDestroyed() && Number.isSafeInteger(contents.id) && contents.id > 0
      ? contents.id : null;
  } catch { return null; }
};

const cleanupPendingDisplayMediaTargets = (): void => {
  const staleBefore = Date.now() - 30_000;
  for (const [id, target] of pendingDisplayMediaTargetsByWebContentsId.entries()) {
    if (target.requestedAt < staleBefore) {
      pendingDisplayMediaTargetsByWebContentsId.delete(id);
    }
  }
};

const getPendingDisplayMediaTargetForRequest = (
  webContentsId: number | null
): { key: number | null; target: PendingDisplayMediaTarget | null; usedFallback: boolean } => {
  if (webContentsId != null) {
    const target = pendingDisplayMediaTargetsByWebContentsId.get(webContentsId);
    if (target) {
      return { key: webContentsId, target, usedFallback: false };
    }
  }

  const now = Date.now();
  const recentTargets = [...pendingDisplayMediaTargetsByWebContentsId.entries()]
    .filter(([, target]) => now - target.requestedAt <= 5_000)
    .sort((left, right) => right[1].requestedAt - left[1].requestedAt);
  const [fallbackKey, fallbackTarget] = recentTargets[0] ?? [];
  return {
    key: typeof fallbackKey === 'number' ? fallbackKey : null,
    target: fallbackTarget ?? null,
    usedFallback: Boolean(fallbackTarget),
  };
};

const getDesktopDisplaysForCapture = (): Array<{
  id: string;
  primary: boolean;
}> => {
  try {
    const electronScreen = require('electron')?.screen;
    const primaryDisplayId = electronScreen?.getPrimaryDisplay?.()?.id;
    const displays = electronScreen?.getAllDisplays?.();
    if (!Array.isArray(displays)) {
      return [];
    }
    return displays
      .map((display: any) => ({
        id: display?.id != null ? String(display.id) : '',
        primary:
          display?.id != null &&
          primaryDisplayId != null &&
          String(display.id) === String(primaryDisplayId),
      }))
      .filter(display => display.id.length > 0)
      .sort((left, right) => {
        if (left.primary !== right.primary) {
          return left.primary ? -1 : 1;
        }
        return left.id.localeCompare(right.id, undefined, { numeric: true });
      });
  } catch {
    return [];
  }
};

const getDisplayBoundsForRemoteDesktopCursor = (
  displayId?: number | null
): { x: number; y: number; width: number; height: number } | null => {
  try {
    const primaryDisplayId = electronScreen?.getPrimaryDisplay?.()?.id;
    const displays = electronScreen?.getAllDisplays?.();
    if (!Array.isArray(displays) || displays.length === 0) {
      return null;
    }
    const sortedDisplays = displays.slice().sort((left: any, right: any) => {
      const leftPrimary =
        left?.id != null &&
        primaryDisplayId != null &&
        String(left.id) === String(primaryDisplayId);
      const rightPrimary =
        right?.id != null &&
        primaryDisplayId != null &&
        String(right.id) === String(primaryDisplayId);
      if (leftPrimary !== rightPrimary) {
        return leftPrimary ? -1 : 1;
      }
      return String(left?.id ?? '').localeCompare(String(right?.id ?? ''), undefined, {
        numeric: true,
      });
    });
    const requestedIndex =
      typeof displayId === 'number' && Number.isFinite(displayId)
        ? Math.max(0, Math.trunc(displayId) - 1)
        : 0;
    const display =
      sortedDisplays.find((candidate: any) => String(candidate?.id ?? '') === String(displayId)) ??
      sortedDisplays[requestedIndex] ??
      sortedDisplays[0];
    const bounds = display?.bounds;
    if (
      !bounds ||
      typeof bounds.x !== 'number' ||
      typeof bounds.y !== 'number' ||
      typeof bounds.width !== 'number' ||
      typeof bounds.height !== 'number'
    ) {
      return null;
    }
    return {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    };
  } catch {
    return null;
  }
};

const getDisplayMetricsForDesktopCapture = (
  displayId?: number | null
): {
  displayBounds: { x: number; y: number; width: number; height: number };
  captureWidth: number;
  captureHeight: number;
  scaleFactor: number;
} | null => {
  try {
    const primaryDisplayId = electronScreen?.getPrimaryDisplay?.()?.id;
    const displays = electronScreen?.getAllDisplays?.();
    if (!Array.isArray(displays) || displays.length === 0) {
      return null;
    }
    const sortedDisplays = displays.slice().sort((left: any, right: any) => {
      const leftPrimary =
        left?.id != null &&
        primaryDisplayId != null &&
        String(left.id) === String(primaryDisplayId);
      const rightPrimary =
        right?.id != null &&
        primaryDisplayId != null &&
        String(right.id) === String(primaryDisplayId);
      if (leftPrimary !== rightPrimary) {
        return leftPrimary ? -1 : 1;
      }
      return String(left?.id ?? '').localeCompare(String(right?.id ?? ''), undefined, {
        numeric: true,
      });
    });
    const requestedIndex =
      typeof displayId === 'number' && Number.isFinite(displayId)
        ? Math.max(0, Math.trunc(displayId) - 1)
        : 0;
    const display =
      sortedDisplays.find((candidate: any) => String(candidate?.id ?? '') === String(displayId)) ??
      sortedDisplays[requestedIndex] ??
      sortedDisplays[0];
    const bounds = display?.bounds;
    if (
      !bounds ||
      typeof bounds.x !== 'number' ||
      typeof bounds.y !== 'number' ||
      typeof bounds.width !== 'number' ||
      typeof bounds.height !== 'number'
    ) {
      return null;
    }
    const scaleFactor =
      typeof display?.scaleFactor === 'number' && Number.isFinite(display.scaleFactor)
        ? Math.max(1, display.scaleFactor)
        : 1;
    return {
      displayBounds: {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
      captureWidth: Math.max(1, Math.round(bounds.width * scaleFactor)),
      captureHeight: Math.max(1, Math.round(bounds.height * scaleFactor)),
      scaleFactor,
    };
  } catch {
    return null;
  }
};

const createSyntheticDesktopCaptureSource = (
  pendingTarget: PendingDisplayMediaTarget | null
): { id: string; name: string; display_id?: string } | null => {
  if (!pendingTarget || pendingTarget.streamType !== 'desktop') {
    return null;
  }

  const displays = getDesktopDisplaysForCapture();
  const requestedDisplayId =
    typeof pendingTarget.displayId === 'number' && Number.isFinite(pendingTarget.displayId)
      ? String(pendingTarget.displayId)
      : typeof pendingTarget.streamId === 'string' &&
          pendingTarget.streamId.toLowerCase().startsWith('display-')
        ? pendingTarget.streamId.slice('display-'.length).trim()
        : '';
  const requestedIndex = /^\d+$/.test(requestedDisplayId)
    ? Math.max(0, Number.parseInt(requestedDisplayId, 10) - 1)
    : 0;
  const display =
    displays.find(candidate => candidate.id === requestedDisplayId) ??
    displays[requestedIndex] ??
    displays[0] ??
    null;
  const screenIndex = display
    ? Math.max(
        0,
        displays.findIndex(candidate => candidate.id === display.id)
      )
    : requestedIndex;
  return {
    id: `screen:${screenIndex}:0`,
    name: `Screen ${screenIndex + 1}`,
    ...(display ? { display_id: display.id } : {}),
  };
};

const resolveDesktopDisplayMediaSource = async (
  pendingTarget: PendingDisplayMediaTarget | null
): Promise<any | null> => {
  if (
    !pendingTarget ||
    pendingTarget.streamType !== 'desktop' ||
    !electronDesktopCapturer?.getSources
  ) {
    return null;
  }

  const sources = await getDesktopCaptureSourcesForDisplayMediaHandler({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 },
    fetchWindowIcons: false,
  });
  if (!Array.isArray(sources) || sources.length === 0) {
    return null;
  }

  const requestedDisplayId =
    typeof pendingTarget.displayId === 'number' && Number.isFinite(pendingTarget.displayId)
      ? String(pendingTarget.displayId)
      : typeof pendingTarget.streamId === 'string' &&
          pendingTarget.streamId.toLowerCase().startsWith('display-')
        ? pendingTarget.streamId.slice('display-'.length).trim()
        : '';
  const requestedIndex = /^\d+$/.test(requestedDisplayId)
    ? Math.max(0, Number.parseInt(requestedDisplayId, 10) - 1)
    : 0;

  return (
    sources.find((candidate: any) => String(candidate?.display_id ?? '') === requestedDisplayId) ??
    sources.find((candidate: any) =>
      String(candidate?.id ?? '').startsWith(`screen:${requestedIndex}:`)
    ) ??
    sources[requestedIndex] ??
    sources[0] ??
    null
  );
};

const queryDesktopCaptureSources = createDesktopCaptureSourceQuery<
  Electron.SourcesOptions,
  Electron.DesktopCapturerSource[]
>(
  (options: Electron.SourcesOptions) => electronDesktopCapturer!.getSources(options),
  () =>
    process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
);

const getDesktopCaptureSourcesForDisplayMediaHandler = async (
  options: Electron.SourcesOptions,
  timeoutMs = 12000
): Promise<Electron.DesktopCapturerSource[]> => {
  return queryDesktopCaptureSources(options, timeoutMs);
};

const configureDesktopDisplayMediaRequestHandler = (): void => {
  if (displayMediaRequestHandlerConfigured || !electronSession?.defaultSession) {
    return;
  }
  const setHandler = electronSession.defaultSession.setDisplayMediaRequestHandler;
  if (typeof setHandler !== 'function') {
    console.warn(
      '[DesktopCapture] Electron session.setDisplayMediaRequestHandler is unavailable; WebRTC speaker audio will use legacy capture fallback.'
    );
    displayMediaRequestHandlerConfigured = true;
    return;
  }

  const rejectDisplayMediaRequest = (
    callback: (selection: any) => void,
    context: Record<string, unknown>
  ): void => {
    try {
      callback({});
    } catch (error) {
      console.warn('[DesktopCapture] Failed to reject getDisplayMedia request', {
        ...context,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  try {
    setHandler.call(
      electronSession.defaultSession,
      async (request: any, callback: (selection: any) => void) => {
        cleanupPendingDisplayMediaTargets();
        const webContentsId = getDisplayMediaRequestWebContentsId(request);
        const pendingTargetMatch = getPendingDisplayMediaTargetForRequest(webContentsId);
        const pendingTarget = pendingTargetMatch.target;

        try {
          let nativeConsent: { assertCurrent: () => Promise<void> } | undefined;
          if (process.platform === 'darwin' && process.env.AGLIT_LOCAL_GUEST === '1') {
            const held = pendingTarget?.captureConsentRequestId
              ? displayMediaConsents.get(pendingTarget.captureConsentRequestId) : undefined;
            if (!held || pendingTargetMatch.usedFallback || held.sender.id !== webContentsId ||
                held.frame !== request?.frame || !isOriginalCaptureHostFrame(held.sender, held.frame))
              throw Error('Original native display request required');
            nativeConsent = held;
            await nativeConsent.assertCurrent();
          }
          let selectedSource: any = await resolveDesktopDisplayMediaSource(pendingTarget);
          const source =
            !selectedSource && pendingTarget
              ? await resolveDesktopCaptureSourceForStream({
                  streamId: pendingTarget.streamId,
                  streamType: pendingTarget.streamType,
                  appId: pendingTarget.appId,
                  appName: pendingTarget.appName,
                  windowId: pendingTarget.windowId,
                  windowTitle: pendingTarget.windowTitle,
                  displayId:
                    typeof pendingTarget.displayId === 'number' &&
                    Number.isFinite(pendingTarget.displayId)
                      ? pendingTarget.displayId
                      : null,
                })
              : null;

          if (source && electronDesktopCapturer?.getSources) {
            const resolvedSources = await getDesktopCaptureSourcesForDisplayMediaHandler({
              types: [source.targetType],
              thumbnailSize: { width: 0, height: 0 },
              fetchWindowIcons: false,
            });
            selectedSource =
              resolvedSources.find((candidate: any) => String(candidate?.id) === source.sourceId) ??
              null;
          }
          const exactWindowCapture = pendingTarget?.streamType === 'app' &&
            pendingTarget.streamId.startsWith('device:');
          if (!selectedSource && !exactWindowCapture && electronDesktopCapturer?.getSources) {
            try {
              const fallbackSources = await getDesktopCaptureSourcesForDisplayMediaHandler({
                types: ['screen'],
                thumbnailSize: { width: 0, height: 0 },
                fetchWindowIcons: false,
              });
              selectedSource = fallbackSources[0] ?? null;
            } catch (error) {
              console.warn(
                '[DesktopCapture] Source enumeration failed for getDisplayMedia request',
                {
                  webContentsId,
                  error: error instanceof Error ? error.message : String(error),
                }
              );
            }
          }
          if (!selectedSource) {
            console.warn('[DesktopCapture] No source available for getDisplayMedia request', {
              webContentsId,
              hasPendingTarget: Boolean(pendingTarget),
            });
            rejectDisplayMediaRequest(callback, { webContentsId });
            return;
          }

          const wantsAudio =
            pendingTarget?.captureSpeakerAudio === true && request?.audioRequested !== false;
          await nativeConsent?.assertCurrent();
          console.log('[DesktopCapture] Granting getDisplayMedia request', {
            webContentsId,
            pendingTargetKey: pendingTargetMatch.key,
            usedPendingTargetFallback: pendingTargetMatch.usedFallback,
            streamId: pendingTarget?.streamId ?? null,
            streamType: pendingTarget?.streamType ?? null,
            sourceId: selectedSource.id ?? null,
            sourceName: selectedSource.name ?? null,
            audio: wantsAudio ? 'loopback' : false,
          });
          try {
            callback({
              video: selectedSource,
              ...(wantsAudio ? { audio: 'loopback' } : {}),
            });
          } catch (error) {
            console.warn('[DesktopCapture] Failed to grant getDisplayMedia request', {
              webContentsId,
              sourceId: selectedSource.id ?? null,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        } catch (error) {
          console.warn('[DesktopCapture] getDisplayMedia request handler failed', {
            webContentsId,
            error: error instanceof Error ? error.message : String(error),
          });
          rejectDisplayMediaRequest(callback, { webContentsId });
        } finally {
          if (pendingTargetMatch.key != null) {
            pendingDisplayMediaTargetsByWebContentsId.delete(pendingTargetMatch.key);
          }
        }
      },
      { useSystemPicker: false }
    );
    displayMediaRequestHandlerConfigured = true;
  } catch (error) {
    displayMediaRequestHandlerConfigured = true;
    console.warn('[DesktopCapture] Failed to configure getDisplayMedia request handler', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> =>
  await Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(message)), timeoutMs).unref?.();
    }),
  ]);

const parseBoolEnv = (value: string | undefined, defaultValue = false): boolean => {
  if (typeof value !== 'string') {
    return defaultValue;
  }

  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return defaultValue;
  }

  if (['1', 'true', 'yes', 'on'].includes(normalized)) {
    return true;
  }
  if (['0', 'false', 'no', 'off'].includes(normalized)) {
    return false;
  }
  return defaultValue;
};

const shouldForwardRendererConsole = parseBoolEnv(
  process.env.AGLIT_RENDERER_CONSOLE_FORWARDING,
  false
);
const rendererConsoleFilter = (process.env.AGLIT_RENDERER_CONSOLE_FILTER || '').trim();
const rendererConsoleRateLimit = Math.max(
  1,
  parseInt(process.env.AGLIT_RENDERER_CONSOLE_RATE_LIMIT ?? '200', 10) || 200
);
const rendererConsoleRateWindowMs = Math.max(
  500,
  parseInt(process.env.AGLIT_RENDERER_CONSOLE_RATE_WINDOW_MS ?? '5000', 10) || 5000
);

type RendererRateWindow = {
  count: number;
  windowStart: number;
  notified: boolean;
};

const rendererRateWindows = new Map<string, RendererRateWindow>();

const attachWebContentsConsoleLogging = (webContents: WebContents | undefined, label: string) => {
  if (!webContents) {
    return;
  }

  if (!shouldForwardRendererConsole) {
    if (label === 'remote-desktop-host') {
      // Dropped input is otherwise invisible: keep its rate-limited reason in the log file.
      webContents.on('console-message', (_event: any, _level: number, message: string) => {
        if (message.startsWith('[RemoteDesktopWebRtcHost] Ignored viewer input:')) log.warn(message);
      });
    }
    return;
  }

  const shouldLogMessage = (): boolean => {
    const now = Date.now();
    const window = rendererRateWindows.get(label) ?? {
      count: 0,
      windowStart: now,
      notified: false,
    };

    if (now - window.windowStart > rendererConsoleRateWindowMs) {
      window.windowStart = now;
      window.count = 0;
      window.notified = false;
    }

    if (window.count >= rendererConsoleRateLimit) {
      if (!window.notified) {
        log.warn(
          `[Renderer:${label}] rate limit reached (${rendererConsoleRateLimit} msgs/${rendererConsoleRateWindowMs}ms).` +
            ' Additional logs suppressed.'
        );
        window.notified = true;
      }
      rendererRateWindows.set(label, window);
      return false;
    }

    window.count += 1;
    rendererRateWindows.set(label, window);
    return true;
  };

  const consoleHandler = (
    _event: any,
    level: number,
    message: string,
    line: number,
    sourceId: string
  ) => {
    const ignoredRendererLogPatterns = [
      'Electron Security Warning (Insecure Content-Security-Policy)',
      '[SessionOverlay Preload] Ready (multi-window support with lazy sessions)',
      '🎤 [Preload] Setting up onVoiceCommand listener',
      '🎤 [Preload:main] Setting up onUserMessage listener',
      '🎤 [Preload] Removing onVoiceCommand listener',
    ];
    if (ignoredRendererLogPatterns.some(pattern => message.includes(pattern))) {
      return;
    }

    if (rendererConsoleFilter && !message.includes(rendererConsoleFilter)) {
      return;
    }

    if (!shouldLogMessage()) {
      return;
    }

    const resolvedLevel = rendererConsoleLevelMap[level] ?? 'info';
    const scopedMessage = `[Renderer:${label}] ${message}${
      sourceId ? ` (${sourceId}:${line || 0})` : ''
    }`;

    try {
      const loggerFn = (log as any)[resolvedLevel] ?? log.info;
      loggerFn.call(log, scopedMessage);
    } catch {
      log.info(scopedMessage);
    }
  };

  const processGoneHandler = (_event: any, details: Record<string, unknown>) => {
    log.warn(`[Renderer:${label}] render process gone`, details);
  };

  const cleanup = () => {
    try {
      webContents.removeListener('console-message', consoleHandler);
      webContents.removeListener('render-process-gone' as any, processGoneHandler as any);
    } catch (error) {
      log.warn(`[Renderer:${label}] failed to remove console listeners`, error);
    }
  };

  webContents.on('console-message', consoleHandler);
  webContents.on('render-process-gone' as any, processGoneHandler as any);
  webContents.once('destroyed', cleanup);
};

// Import API services and routers from the centralized API package
import { AutoUpdaterService } from "../api/src/services/core/auto-updater-service";
import { BaseRouter } from "../api/src/utils/base-router";
import { BrowserProfileService } from "../api/src/services/profile/browser-profile-service";
import { ChatHistoryService } from "../api/src/services/chat/chat-history-service";
import { ChatOrchestratorService } from "../api/src/services/chat/chat-orchestrator-service";
import { ConversationSearchService } from "../api/src/services/chat/conversation-search-service";
import { createAgentRouter } from "../api/src/routers/agent-router";
import { createChatsRouter } from "../api/src/routers/chats-router";
import { createDesktopSessionRouter } from "../api/src/routers/desktop-session-router";
import { createCanonicalUserApiRouter } from "../api/src/server";
import { createPerformanceMetricsRouter } from "../api/src/routers/performance-metrics-router";
import { createPublicApiRouter } from "../api/src/routers/public-api-router";
import { createPushNotificationRouter } from "../api/src/routers/push-notification-router";
import { createRemoteAccessManagementRouter } from "../api/src/routers/remote-access-management-router";
import { createRemoteUserAccessRouter } from "../api/src/routers/remote-user-access-router";
import { createSessionAssetsRouter } from "../api/src/routers/session-assets-router";
import { createSessionLiveStreamRouter } from "../api/src/routers/session-live-stream-router";
import { createSetupRouter } from "../api/src/routers/setup-router";
import { createSubscriptionRouter } from "../api/src/routers/subscription-router";
import { createSystemRouter } from "../api/src/routers/system-router";
import { createTerminalSessionsRouter } from "../api/src/routers/terminal-sessions-router";
import { createUserOAuthRouter } from "../api/src/routers/user-oauth-router";
import { createUserToolsRouter as createUserRouter } from "../api/src/routers/user-tools-router";
import { createUserSettingsRouter } from "../api/src/routers/user-settings-router";
import { DesktopAppProfileService } from "../api/src/services/profile/desktop-app-profile-service";
import { DesktopAppSecurityService } from "../api/src/services/core/desktop/desktop-app-security-service";
import { DesktopService } from "../api/src/services/core/desktop-automation-service";
import { killProviderInvocation } from "../api/src/services/chat/chat-orchestrator-service";
import { LiveStreamEventStore } from "../api/src/runtime/desktop-streams";
import { OAuthManager } from "../api/src/services/tool/auth/oauth-manager";
import { PushNotificationService } from "../api/src/services/remote/push-notification-service";
import { RemoteAccessService } from "../api/src/services/remote/remote-access-service";
import { RouteRegistry } from "../api/src/utils/route-registry";
import { setupCSRFMiddleware } from "../api/src/middleware/csrf-middleware";
import { startRemoteAccessServer } from "../api/src/remote-access-server";
import { loadTeamEdition } from "../api/src/edition/load";
import { startRemoteWebhookServer } from "../api/src/remote-webhook-server";
import { StreamStateRepository } from "../api/src/runtime/desktop-streams";
import { SubscriptionProxyService as SubscriptionService } from "../api/src/services/subscription/subscription-proxy-service";
import { onIncomingControlDisabled, SystemSettingsService } from "../api/src/services/system-settings-service";
import { TaskExecutionService } from "../api/src/services/task/task-execution-service";
import { TaskService } from "../api/src/services/task/task-service";
import { TerminalService } from "../api/src/services/core/terminal/terminal-automation-service";
import { ToolMetricsService } from "../api/src/services/tool/tool-metrics-service";
import { ToolsProviderService } from "../api/src/services/tool/tools-provider-service";
import { UserInformationService } from "../api/src/services/user/user-information-service";
import { WindowRecordingService } from "../api/src/services/core/window";
import { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { initializeWindowsSystemPromptRuntime } from '../api/src/services/core/system-prompt/windows-system-prompt-runtime';
import { ensureConfiguredNativeBrowserExtension } from '../api/src/services/core/browser/native-browser-extension-setup';

import { ProviderProcessManagerService } from '../api/src/services/provider/provider-process-manager-service';
import {
  RuntimeSupervisorAlreadyRunningError,
  startRuntimeGenerationSupervisor,
} from '../api/src/services/deploy/runtime-generation-supervisor';
import { startDevLogJanitor } from '../api/src/services/dev/dev-log-janitor';
import { recordDesktopStartupPhase } from '../api/src/utils/desktop-startup-phase';

import { getFetch } from '../api/src/utils/fetch';
import { PathManager } from '../api/src/utils/path-manager';
import { PermissionManager } from '../api/src/utils/permission-manager';
import { resolveDesktopDistDir } from '../api/src/utils/dist-path-resolver';
import { mountDesktopBundledAssets } from '../api/src/utils/desktop-bundled-assets';
import {mountCustomerDevelopmentRenderer} from '../api/src/utils/customer-development-renderer';

const rawSelfAutomationId =
  process.env.AGLIT_ELECTRON_AUTOMATION_ID ??
  process.env.AGLIT_SELF_AUTOMATION_ID ??
  process.env.AGLIT_APP_INSTANCE_ID ??
  process.env.npm_lifecycle_event ??
  'default';
const SELF_AUTOMATION_APP_ID = PathManager.normalizeElectronAutomationAppId(rawSelfAutomationId);

const closeSelfAutomationProxy = async () => {
  if (!selfAutomationProxyServer) {
    return;
  }

  await new Promise<void>(resolve => {
    selfAutomationProxyServer?.close(() => resolve());
  }).catch(error => {
    console.warn('⚠️ [SelfAutomation] Failed to close proxy server:', error);
  });

  selfAutomationProxyServer = null;
};

function readDesktopPackageVersion(): string | null {
  const candidates = new Set<string>();
  const workspaceRoot =
    typeof PathManager.findWorkspaceRoot === 'function' ? PathManager.findWorkspaceRoot() : null;

  if (workspaceRoot) {
    candidates.add(path.join(workspaceRoot, 'packages', 'desktop-app', 'package.json'));
    candidates.add(path.join(workspaceRoot, 'package.json'));
  }

  const installPath =
    typeof PathManager.getAppInstallationPath === 'function'
      ? PathManager.getAppInstallationPath()
      : null;

  if (installPath) {
    candidates.add(path.join(installPath, 'package.json'));
    candidates.add(path.join(installPath, 'app.asar', 'package.json'));
  }

  candidates.add(path.join(__dirname, '..', '..', '..', 'package.json'));
  candidates.add(path.join(process.cwd(), 'package.json'));

  for (const candidate of candidates) {
    try {
      if (!candidate || !fs.existsSync(candidate)) {
        continue;
      }
      const raw = fs.readFileSync(candidate, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed?.version && typeof parsed.version === 'string') {
        return parsed.version;
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

const rewriteDebuggerPayload = (
  body: string,
  host: string,
  publicPort: number,
  token: string
): string => {
  try {
    const data = JSON.parse(body);
    const rewriteEntry = (entry: any) => {
      if (!entry || typeof entry !== 'object') {
        return;
      }

      if (typeof entry.webSocketDebuggerUrl === 'string') {
        try {
          const wsUrl = new url.URL(entry.webSocketDebuggerUrl);
          wsUrl.hostname = host;
          wsUrl.port = String(publicPort);
          if (token) {
            wsUrl.searchParams.set('token', token);
          }
          entry.webSocketDebuggerUrl = wsUrl.toString();
        } catch {
          // Ignore URL rewrite failures
        }
      }
    };

    if (Array.isArray(data)) {
      data.forEach(rewriteEntry);
    } else {
      rewriteEntry(data);
    }

    return JSON.stringify(data);
  } catch (error) {
    console.warn('⚠️ [SelfAutomation] Failed to rewrite debugger payload:', error);
    return body;
  }
};

const createSelfAutomationProxy = async (params: {
  host: string;
  publicPort: number;
  targetPort: number;
  token: string;
}) => {
  await closeSelfAutomationProxy();

  const { host, publicPort, targetPort, token } = params;

  const server = http.createServer((req, res) => {
    if (!req.url) {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Bad Request');
      return;
    }

    const incomingUrl = new url.URL(req.url, `http://${host}:${publicPort}`);
    const providedToken =
      incomingUrl.searchParams.get('token') ||
      (Array.isArray(req.headers['x-aglit-token'])
        ? req.headers['x-aglit-token'][0]
        : req.headers['x-aglit-token']) ||
      '';

    if (providedToken !== token) {
      res.writeHead(401, { 'content-type': 'text/plain' });
      res.end('Unauthorized');
      return;
    }

    incomingUrl.searchParams.delete('token');
    const forwardPath = `${incomingUrl.pathname}${incomingUrl.search}`;

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    headers.host = `${host}:${targetPort}`;
    headers['accept-encoding'] = 'identity';

    const proxyReq = http.request(
      {
        hostname: host,
        port: targetPort,
        method: req.method,
        path: forwardPath,
        headers,
      },
      proxyRes => {
        const chunks: Buffer[] = [];
        proxyRes.on('data', chunk => chunks.push(chunk));
        proxyRes.on('end', () => {
          const rawBody = Buffer.concat(chunks);
          const headersToSend: http.OutgoingHttpHeaders = { ...proxyRes.headers };
          let responseBody = rawBody;
          const contentType = Array.isArray(proxyRes.headers['content-type'])
            ? proxyRes.headers['content-type'][0]
            : proxyRes.headers['content-type'];
          const shouldRewrite =
            forwardPath.startsWith('/json') && contentType?.includes('application/json');

          if (shouldRewrite) {
            const rewritten = rewriteDebuggerPayload(
              rawBody.toString('utf-8'),
              host,
              publicPort,
              token
            );
            responseBody = Buffer.from(rewritten, 'utf-8');
            headersToSend['content-length'] = Buffer.byteLength(rewritten).toString();
            headersToSend['content-encoding'] = 'identity';
          }

          res.writeHead(proxyRes.statusCode ?? 500, headersToSend);
          res.end(responseBody);
        });
      }
    );

    proxyReq.on('error', error => {
      console.warn('⚠️ [SelfAutomation] Proxy HTTP error:', error);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' });
      }
      res.end('Proxy Error');
    });

    req.on('aborted', () => {
      proxyReq.destroy();
    });

    req.pipe(proxyReq);
  });

  server.on('upgrade', (req, socket, head) => {
    if (!req.url) {
      socket.destroy();
      return;
    }

    const incomingUrl = new url.URL(req.url, `http://${host}:${publicPort}`);
    const providedToken = incomingUrl.searchParams.get('token') || '';

    if (providedToken !== token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    incomingUrl.searchParams.delete('token');
    const forwardPath = `${incomingUrl.pathname}${incomingUrl.search}`;

    const proxySocket = net.connect(targetPort, host, () => {
      const headers = { ...req.headers } as Record<string, string | string[]>;
      headers.host = `${host}:${targetPort}`;
      const headerLines = Object.entries(headers)
        .map(([key, value]) => {
          if (Array.isArray(value)) {
            return value.map(item => `${key}: ${item}`).join('\r\n');
          }
          return `${key}: ${value}`;
        })
        .join('\r\n');

      proxySocket.write(`GET ${forwardPath} HTTP/${req.httpVersion}\r\n${headerLines}\r\n\r\n`);
      if (head && head.length > 0) {
        proxySocket.write(head);
      }
      socket.pipe(proxySocket);
      proxySocket.pipe(socket);
    });

    proxySocket.on('error', error => {
      console.warn('⚠️ [SelfAutomation] Proxy upgrade error:', error);
      socket.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(publicPort, host, () => {
      console.log(
        `🛰️ [SelfAutomation] Proxy listening on ${host}:${publicPort} → ${host}:${targetPort}`
      );
      resolve();
    });
  }).catch(error => {
    server.close();
    throw error;
  });

  selfAutomationProxyServer = server;
};

const ensureSelfAutomationDebugging = () => {
  const configPath = PathManager.getElectronAutomationConfigPath(SELF_AUTOMATION_APP_ID);

  if (!isSelfAutomationEnabled()) {
    void closeSelfAutomationProxy();
    try {
      if (fs.existsSync(configPath)) {
        fs.rmSync(configPath, { force: true });
        console.log('🧹 [SelfAutomation] Disabled; removed stale config file');
      }
    } catch (cleanupError) {
      console.warn('⚠️ [SelfAutomation] Failed to clean config file:', cleanupError);
    }
    return;
  }

  console.log(`🆔 [SelfAutomation] Instance ID: ${SELF_AUTOMATION_APP_ID}`);

  const host = '127.0.0.1';
  const requestedPublicPort = Number.parseInt(
    process.env.AGLIT_ELECTRON_DEBUG_PORT ?? process.env.AGLIT_SELF_DEBUG_PORT ?? '',
    10
  );
  const randomPublicStart = randomInt(SELF_AUTOMATION_PORT_MIN, SELF_AUTOMATION_PORT_MAX);
  const randomInternalStart = randomInt(SELF_AUTOMATION_PORT_MIN, SELF_AUTOMATION_PORT_MAX);
  const token = randomBytes(24).toString('hex');

  void (async () => {
    try {
      const reservedPorts = runtimeListenerPorts(process.env);
      if (Number.isFinite(requestedPublicPort) && reservedPorts.has(requestedPublicPort)) {
        throw new Error(
          `Self-automation port ${requestedPublicPort} is reserved for a runtime listener`
        );
      }
      const automaticPort = async (start: number, otherPort?: number): Promise<number> => {
        try { return await findAvailablePort(start, host, 20, reservedPorts); }
        catch (error) {
          // Explicit requests and installed apps retain their original failure
          // behavior. Source Dev can hit an entire Windows excluded range.
          if (Number.isFinite(requestedPublicPort) || process.platform !== 'win32' ||
              process.env.NODE_ENV !== 'development' || app?.isPackaged ||
              !require('../shared/computer-use-development.cjs').readComputerUseDevelopment()) throw error;
          return findOperatingSystemPort(host, otherPort ? new Set([...reservedPorts, otherPort]) : reservedPorts);
        }
      };
      const chromePort = await automaticPort(randomInternalStart);
      let publicPort = Number.isFinite(requestedPublicPort)
        ? requestedPublicPort
        : await automaticPort(randomPublicStart, chromePort);

      if (publicPort === chromePort) {
        publicPort = await automaticPort(publicPort + 1, chromePort);
      }

      app?.commandLine?.appendSwitch?.('remote-debugging-port', `${chromePort}`);
      app?.commandLine?.appendSwitch?.('remote-debugging-address', host);

      await createSelfAutomationProxy({
        host,
        publicPort,
        targetPort: chromePort,
        token,
      });

      const payload = {
        port: publicPort,
        host,
        updatedAt: new Date().toISOString(),
        pid: process.pid,
        token,
        appId: SELF_AUTOMATION_APP_ID,
      };

      try {
        fs.writeFileSync(configPath, JSON.stringify(payload, null, 2), 'utf-8');
        try {
          fs.chmodSync(configPath, 0o600);
        } catch (permError) {
          console.warn('⚠️ [SelfAutomation] Failed to tighten config permissions:', permError);
        }
        console.log(
          `🛰️ [SelfAutomation] Instance "${SELF_AUTOMATION_APP_ID}" listening on ${host}:${publicPort}`
        );
        console.log(
          `🔐 [SelfAutomation] Attachments require the shared token and browserId electron-automation:${SELF_AUTOMATION_APP_ID}`
        );
      } catch (error) {
        console.warn('⚠️ [SelfAutomation] Failed to persist config file:', error);
      }
    } catch (error) {
      console.warn('⚠️ [SelfAutomation] Failed to configure remote debugging:', error);
    }
  })();
};

// NOTE: ensureSelfAutomationDebugging() is called AFTER env files are loaded (see below)
// const { PermissionManager } = require('../api/dist/utils/permission-manager') as {
//   PermissionManager: typeof PermissionManagerType;
// };

// RSA services

// Tool approval service
import { PausedToolService } from '../api/src/runtime/desktop-approvals';

// Agent management service
import { EmployeeManagementService } from '../api/src/services/agent/employee-management-service';

// Live stream orchestration
import type { ActiveSessionSnapshot, AgentConfig, LiveStream } from '@aglit-ai/types';
import {
  emitEventToSession,
  getActiveProviderInvocations,
  killAllProviderInvocations,
  killProcessBySessionId,
  removePersistedInvocationsForSession,
  waitForSessionCompletion,
} from '../api/src/services/chat/chat-orchestrator-service';
import { LiveStreamControllerService } from '../api/src/services/live-stream/live-stream-controller-service';

const resolveEnvPreset = (): 'development' | 'production' => {
  if (process.env.NODE_ENV === 'production') {
    return 'production';
  }
  if (process.env.NODE_ENV === 'development') {
    return 'development';
  }

  const execPath = process.execPath || process.argv[0] || '';
  if (isBundledExecPath(execPath)) {
    return 'production';
  }

  return 'development';
};

// Prefer IPv4 on macOS so localhost resolves to 127.0.0.1 when dev servers bind IPv4.
if (process.platform === 'darwin' && process.env.NODE_ENV !== 'production') {
  try {
    dns.setDefaultResultOrder('ipv4first');
  } catch (error) {
    console.warn('⚠️ [Env] Failed to prefer IPv4 DNS resolution:', error);
  }
}

const tryLoadEnvFile = (envPath: string) => {
  try {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath });
      console.log(`🌱 [Env] Loaded ${envPath}`);
      return true;
    }
  } catch (error) {
    console.warn(`⚠️ [Env] Failed to load ${envPath}:`, error);
  }
  return false;
};

// Load environment variables from project root
// Find project root by looking for package.json
let currentDir = __dirname;
let projectRoot = '';
while (currentDir !== path.dirname(currentDir)) {
  if (fs.existsSync(path.join(currentDir, 'package.json'))) {
    const packageJson = require(path.join(currentDir, 'package.json'));
    if (packageJson.name === 'aglit-ai-monorepo') {
      projectRoot = currentDir;
      break;
    }
  }
  currentDir = path.dirname(currentDir);
}

const envPreset = resolveEnvPreset();
const presetFileName = envPreset === 'production' ? '.env.production' : '.env.development';
const platformSuffix =
  process.platform === 'darwin'
    ? 'macos'
    : process.platform === 'win32'
      ? 'windows'
      : process.platform === 'linux'
        ? 'linux'
        : process.platform;
const platformEnvFileName = `.env.${platformSuffix}`;
const platformPresetFileName = `${presetFileName}.${platformSuffix}`;

const candidateDirs = new Set<string>();
if (projectRoot) {
  candidateDirs.add(projectRoot);
}

[
  path.join(__dirname, '../../../../'),
  path.join(__dirname, '../../../'),
  process.cwd(),
  // Never load .env files from the packaged Resources directory.
  // If a secret accidentally lands in the build-time env files, bundling them
  // into the app leaks credentials to every download.
].forEach(dir => {
  if (dir && fs.existsSync(dir)) {
    candidateDirs.add(dir);
  }
});

const candidateFiles = new Set<string>();
for (const dir of candidateDirs) {
  candidateFiles.add(path.join(dir, '.env'));
  candidateFiles.add(path.join(dir, platformEnvFileName));
  candidateFiles.add(path.join(dir, platformPresetFileName));
  candidateFiles.add(path.join(dir, presetFileName));
}

let envLoaded = false;
for (const file of candidateFiles) {
  envLoaded = tryLoadEnvFile(file) || envLoaded;
}

if (!envLoaded) {
  console.warn('⚠️ [Env] No environment file could be loaded. Using defaults.');
}

// Native launch composition owns identity; legacy JSON preferences never enroll a runtime.
if (process.env.AGLIT_LOCAL_GUEST === '1' && process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID)
  throw new Error('Local guest cannot use a launch-supplied device identity');
if (process.env.AGLIT_LOCAL_GUEST === '1' && process.platform === 'darwin') {
  const customerModelEnvironment = readCustomerGuestModelEnvironment(getUserDataPathEarly());
  if (customerModelEnvironment) {
    const owner = readCustomerGuestLocalOwner();
    if (!owner || owner.kind !== 'customer-local-guest-owner-v1') throw new Error('Original native guest required');
    Object.assign(process.env, customerModelEnvironment);
    const lifetime = new AbortController();
    const assertModelOwner = () => {
      if (JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
        throw new Error('Original native model connection changed');
    };
    mountCustomerModelCatalog({ environment: () => {
      assertModelOwner();
      const current = readCustomerGuestModelEnvironment(getUserDataPathEarly());
      if (!current) throw new Error('Original native model connection unavailable');
      // A native broker restart republishes its private connection. Future Codex
      // launches must use that same admitted connection instead of the boot snapshot.
      Object.assign(process.env, current);
      return current;
    }, signal: lifetime.signal, assertOwner: async () => { assertModelOwner(); } });
    app.once('will-quit', () => lifetime.abort());
  }
}

const isTrayOnlyDesktop = (): boolean => isComputerUse() || isDevModeEarly();
const shouldStartHiddenForManagedRuntime = (): boolean => {
  if (miniComputerCliRuntime) return true;
  if (isTrayOnlyDesktop()) return true;
  // Native Mac guests keep the hidden shell and its Electron bridge initialized.
  return process.platform === 'darwin' && process.env.AGLIT_LOCAL_GUEST === '1';
};

const shouldKeepManagedRendererHotWhenHidden = (): boolean =>
  shouldStartHiddenForManagedRuntime() &&
  // Capture, WebRTC publishing, and input dispatch live in dedicated unthrottled
  // host/publisher renderers. Keeping the hidden product shell unthrottled as well
  // duplicates compositor and timer work on managed Macs and can starve input.
  // Preserve an explicit escape hatch for diagnostics that truly need a hot shell.
  parseBoolEnv(process.env.AGLIT_MANAGED_KEEP_RENDERER_HOT_WHEN_HIDDEN, false);

const shouldSkipManagedLocalWindowAtStartup = (): boolean =>
  parseBoolEnv(process.env.AGLIT_SKIP_LOCAL_WINDOW, false) ||
  (shouldStartHiddenForManagedRuntime() &&
    !parseBoolEnv(process.env.AGLIT_MANAGED_CREATE_LOCAL_WINDOW, false) &&
    process.platform === 'linux');

const shouldSuppressLocalProductShellReveal = (): boolean => isTrayOnlyDesktop() ||
  shouldStartHiddenForManagedRuntime() &&
  !parseBoolEnv(process.env.AGLIT_MANAGED_CREATE_LOCAL_WINDOW, false);

// For managed remote/headless guests (and the supervisor process that orchestrates
// zero-downtime generations), force the app to be an "accessory" with no Dock icon
// *as early as possible* during main process evaluation. On macOS, calling dock.hide()
// and setActivationPolicy('accessory') before whenReady / first window / activation
// prevents the Aglit icon from ever appearing in the guest's Dock or app switcher.
// The LaunchAgent for managed devices (`ai.aglit.desktop.managed`) passes the flags
// and env vars; supervised generations inherit them. This must be early because later
// calls (inside createWindow or focus handlers) can be too late or get reverted.
if (process.platform === 'darwin' && shouldStartHiddenForManagedRuntime()) {
  try {
    if (app.dock && typeof app.dock.hide === 'function') {
      app.dock.hide();
    }
    if (typeof (app as any).setActivationPolicy === 'function') {
      (app as any).setActivationPolicy('accessory');
    }
    if (typeof app.hide === 'function') {
      app.hide();
    }
  } catch {
    // May be too early for some APIs or not a full app context yet; the
    // applyManagedHiddenAppShellForStartup + createWindow paths will retry.
  }
}

if (envPreset === 'development' && !process.env.AGLIT_SDK_XPC_ONLY) {
  process.env.AGLIT_SDK_XPC_ONLY = '0';
}

const appendRendererJsHeapLimit = (): void => {
  if (!app?.commandLine) {
    return;
  }
  const configuredLimit = (process.env.AGLIT_ELECTRON_RENDERER_OLD_SPACE_MB || '').trim();
  const rawLimit = configuredLimit;
  const limitMb = Number.parseInt(rawLimit, 10);
  if (!Number.isFinite(limitMb) || limitMb <= 0) {
    return;
  }
  const boundedLimitMb = Math.max(512, Math.min(limitMb, 8192));
  const extraJsFlags = (process.env.AGLIT_ELECTRON_JS_FLAGS || '').trim();
  const jsFlags = [`--max-old-space-size=${boundedLimitMb}`, extraJsFlags]
    .filter(Boolean)
    .join(' ');
  app.commandLine.appendSwitch('js-flags', jsFlags);
  console.log(`[Performance] Electron renderer JS heap limit set to ${boundedLimitMb} MB`);
};

appendRendererJsHeapLimit();

const disableElectronHardwareAcceleration = (): void => {
  const launchedAsManagedRuntime = process.argv.some(arg =>
    ['--aglit-runtime-supervisor', '--aglit-managed-runtime'].includes(arg)
  );
  const managedRuntime = launchedAsManagedRuntime;
  let disableByDefault = process.platform === 'linux' && managedRuntime;
  if (process.platform === 'darwin' && managedRuntime) {
    // Prefer software rendering with managed virtual GPUs. The explicit
    // hardware-acceleration preference below still takes precedence.
    const virtualization = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.hv_vmm_present'], {
      encoding: 'utf8',
      timeout: 1000,
      maxBuffer: 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    disableByDefault = virtualization.status === 0 &&
      typeof virtualization.stdout === 'string' && virtualization.stdout.trim() === '1';
  }
  if (!parseBoolEnv(process.env.AGLIT_DISABLE_ELECTRON_HARDWARE_ACCELERATION, disableByDefault)) {
    return;
  }
  if (!app) {
    return;
  }
  app.disableHardwareAcceleration?.();
  if (!app.commandLine) {
    return;
  }
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.commandLine.appendSwitch('disable-gpu-rasterization');
  app.commandLine.appendSwitch('disable-zero-copy');
  app.commandLine.appendSwitch('disable-accelerated-2d-canvas');
  app.commandLine.appendSwitch('disable-accelerated-video-decode');
  app.commandLine.appendSwitch('disable-accelerated-video-encode');
  const disableWebRtcHardwareAcceleration = parseBoolEnv(
    process.env.AGLIT_DISABLE_WEBRTC_HARDWARE_ACCELERATION,
    false
  );
  if (disableWebRtcHardwareAcceleration) {
    app.commandLine.appendSwitch('disable-webrtc-hw-decoding');
    app.commandLine.appendSwitch('disable-webrtc-hw-encoding');
  }
  console.log('[Performance] Disabled Chromium GPU acceleration', {
    disableWebRtcHardwareAcceleration,
  });
};

disableElectronHardwareAcceleration();

// Adds Chromium features to --disable-features without dropping ones already
// set on the command line (for example DirectXCapturer from the guest launcher).
const disableChromiumFeatures = (...features: string[]): void => {
  if (!app?.commandLine) return;
  const disabled = new Set(
    app.commandLine
      .getSwitchValue('disable-features')
      .split(',')
      .map((feature: string) => feature.trim())
      .filter(Boolean),
  );
  for (const feature of features) disabled.add(feature);
  app.commandLine.appendSwitch('disable-features', [...disabled].join(','));
};

if (process.platform === 'win32') {
  // WebRTC hides local IPs behind mDNS names, which makes the network service
  // listen on 0.0.0.0:5353. Windows Firewall then asks about every new runtime
  // path after an update. Streams send real host candidates already, so the
  // listener is not needed and no inbound rule is asked for.
  disableChromiumFeatures('WebRtcHideLocalIpsWithMdns');
}

if (
  app?.commandLine &&
  (parseBoolEnv(process.env.AGLIT_DISABLE_BACKGROUND_THROTTLING, false) ||
    shouldKeepManagedRendererHotWhenHidden())
) {
  // Keep Chromium from backgrounding/occluding the renderer when the explicit
  // escape hatch is enabled. Managed Linux defaults to throttled hidden UI so
  // idle lab VMs do not spin on X11; opt in when renderer-hot behavior is needed.
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  if (process.platform === 'win32') {
    disableChromiumFeatures('CalculateNativeWinOcclusion');
  }
  console.log('[Performance] Disabled Chromium renderer backgrounding for hidden/remote runtime');
}

// Reset remote config cache to pick up newly loaded env vars
// This must happen BEFORE any code calls getManagementApiBaseUrl()
resetRemoteInfraConfigCache();
const remoteConfig = getRemoteInfraConfig();
console.log('🌐 [Env] Remote config loaded:', {
  managementApiUrl: remoteConfig.managementApiUrl,
  domainRoot: remoteConfig.domainRoot,
  appHostname: remoteConfig.appHostname,
  tunnelProvider: remoteConfig.tunnelProviderId,
});

// Initialize self-automation AFTER env files are loaded so AGLIT_SELF_AUTOMATION is respected
ensureSelfAutomationDebugging();

// Enhanced development/production detection
const isDev = (() => {
  // Check NODE_ENV first
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.NODE_ENV === 'development') return true;

  // If NODE_ENV is undefined, use path-based detection
  const execPath = process.execPath || process.argv[0] || '';

  if (isBundledExecPath(execPath)) return false;

  // If running from dist-electron or node_modules/.bin, it's likely development
  if (execPath.includes('dist-electron') || execPath.includes('node_modules/.bin/electron'))
    return true;

  // Default to development for safety
  return true;
})();

const runtimeMode = isDev ? 'development' : 'bundled';
setRuntimeMode(runtimeMode);

const resolveRuntimeChannel = (): string => {
  const explicit = (process.env.AGLIT_RUNTIME_CHANNEL || '').trim().toLowerCase();
  if (explicit) {
    if (['dev', 'development'].includes(explicit)) return 'dev';
    if (['prod', 'production', 'stable', 'latest'].includes(explicit)) return 'prod';
    if (['canary', 'beta', 'alpha', 'preview', 'nightly'].includes(explicit)) return 'canary';
    return explicit.replace(/[^a-z0-9_-]/g, '');
  }

  if (isDev) {
    return 'dev';
  }

  const updateChannel = (process.env.AGLIT_UPDATE_CHANNEL || '').trim().toLowerCase();
  if (
    updateChannel &&
    !['latest', 'stable', 'prod', 'production', 'default'].includes(updateChannel)
  ) {
    return 'canary';
  }

  return 'prod';
};

process.env.AGLIT_RUNTIME_CHANNEL = resolveRuntimeChannel();

const getElectronAppId = (): string =>
  process.env.ELECTRON_APP_ID?.trim() ||
  (runtimeMode === 'development' ? 'ai.aglit.desktop.dev' : 'ai.aglit.desktop');

const resolveSdkXpcServiceName = (): string =>
  process.env.AGLIT_SDK_XPC_SERVICE_NAME?.trim() || `${getElectronAppId()}.sdk.broker`;

const resolveSdkXpcLaunchAgentLabel = (): string =>
  process.env.AGLIT_SDK_XPC_SERVICE_NAME?.trim() || `${getElectronAppId()}.sdk.broker`;

const LEGACY_SDK_XPC_LAUNCH_AGENT_LABELS = [
  'ai.aglit.sdk.broker',
  'ai.aglit.desktop.sdk.broker',
];

const resolveSdkXpcLaunchAgentPathForLabel = (label: string): string => {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
};

const resolveSdkXpcLaunchAgentPath = (): string => {
  return resolveSdkXpcLaunchAgentPathForLabel(resolveSdkXpcLaunchAgentLabel());
};

const resolveKnownSdkXpcLaunchAgentLabels = (): string[] => {
  if (desktopEnvironment || isDev) return [resolveSdkXpcLaunchAgentLabel()];
  const configured = process.env.AGLIT_SDK_XPC_SERVICE_NAME?.trim();
  return Array.from(
    new Set(
      [resolveSdkXpcLaunchAgentLabel(), configured, ...LEGACY_SDK_XPC_LAUNCH_AGENT_LABELS].filter(
        (value): value is string => Boolean(value)
      )
    )
  );
};

// launchctl waits for the broker to exit, and the broker reaches back into this
// process while it stops. Synchronous launchctl calls froze the main thread until
// launchd's 5 s exit timeout, twice per start: ~10-20 s before the API listened
// (measured 2026-12-08 on Staging Macs). Run broker changes off the main thread,
// one at a time and in order.
let sdkXpcLaunchctlQueue: Promise<void> = Promise.resolve();
// Bumped by every start and stop; a queued load for an older config is skipped.
let sdkXpcBrokerGeneration = 0;
const runLaunchctl = (args: string[]): Promise<{ status: number | null; stderr: string }> =>
  new Promise(resolve => {
    let stderr = '';
    let child: import('child_process').ChildProcess;
    try {
      child = spawn('launchctl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      resolve({ status: null, stderr: error instanceof Error ? error.message : String(error) });
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.stderr?.on('data', chunk => {
      if (stderr.length < 2000) stderr += String(chunk);
    });
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ status: null, stderr: error.message });
    });
    child.on('close', status => {
      clearTimeout(timer);
      resolve({ status, stderr });
    });
  });
const queueSdkXpcLaunchctl = (work: () => Promise<void>): Promise<void> => {
  sdkXpcLaunchctlQueue = sdkXpcLaunchctlQueue.then(work).catch(error => {
    console.warn('⚠️ [LocalSDK] SDK XPC launch agent change failed:', error);
  });
  return sdkXpcLaunchctlQueue;
};

const bootoutKnownSdkXpcLaunchAgents = async (): Promise<void> => {
  if (process.platform !== 'darwin') {
    return;
  }
  const uid = process.getuid?.();
  if (uid == null) {
    console.warn('⚠️ [LocalSDK] Failed to bootout SDK XPC launch agents: unable to resolve current user id');
    return;
  }
  const domain = `gui/${uid}`;
  for (const label of resolveKnownSdkXpcLaunchAgentLabels()) {
    const plistPath = resolveSdkXpcLaunchAgentPathForLabel(label);
    // Try both label and plist path to handle partially-loaded states.
    await runLaunchctl(['bootout', `${domain}/${label}`]);
    await runLaunchctl(['bootout', domain, plistPath]);
  }
};

const resolveSdkXpcBrokerLogPath = (): string => {
  return path.join(PathManager.getUserDataPath(), 'logs', 'aglit-sdk-extension.log');
};

const buildSdkXpcLaunchAgentPlist = (options: {
  brokerPath: string;
  socketEndpoint: string;
  socketToken: string;
  consentSocket: string;
  trustedAppsPath: string;
  serviceName: string;
  logPath: string;
  allowedParentPaths?: string;
  allowUnsignedClient?: boolean;
}): string => {
  const allowedTeamId = process.env.AGLIT_SDK_ALLOWED_TEAM_ID?.trim() || 'JXF6MR68Q8';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${resolveSdkXpcLaunchAgentLabel()}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${options.brokerPath}</string>
  </array>
  <key>MachServices</key>
  <dict>
    <key>${options.serviceName}</key>
    <true/>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${options.logPath}</string>
  <key>StandardErrorPath</key>
  <string>${options.logPath}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>AGLIT_SDK_SOCKET_ENDPOINT</key>
    <string>${options.socketEndpoint}</string>
    <key>AGLIT_SDK_SOCKET_TOKEN</key>
    <string>${options.socketToken}</string>
    <key>AGLIT_SDK_CONSENT_SOCKET</key>
    <string>${options.consentSocket}</string>
    <key>AGLIT_SDK_TRUSTED_APPS_PATH</key>
    <string>${options.trustedAppsPath}</string>
    <key>AGLIT_SDK_XPC_SERVICE_NAME</key>
    <string>${options.serviceName}</string>
    <key>AGLIT_SDK_ALLOWED_TEAM_ID</key>
    <string>${allowedTeamId}</string>
    <key>AGLIT_SDK_ALLOWED_PARENT_IDS</key>
    <string>${getElectronAppId()}</string>
    ${
      options.allowUnsignedClient
        ? `
    <key>AGLIT_SDK_ALLOW_UNSIGNED_CLIENT</key>
    <string>1</string>`
        : ''
    }
    ${
      options.allowedParentPaths
        ? `
    <key>AGLIT_SDK_ALLOWED_PARENT_PATHS</key>
    <string>${options.allowedParentPaths}</string>`
        : ''
    }
  </dict>
</dict>
</plist>
`;
};

const ensureSdkXpcLaunchAgent = (generation: number): void => {
  if (!shouldUseXpcOnly()) {
    return;
  }
  if (!localSdkServerConfig?.endpoint || !localSdkServerConfig?.token) {
    console.warn('⚠️ [LocalSDK] SDK XPC launch agent missing socket config.');
    return;
  }

  const brokerPath = PathManager.getSdkXpcBrokerPath();
  if (!fs.existsSync(brokerPath)) {
    console.warn('⚠️ [LocalSDK] SDK XPC broker not found:', brokerPath);
    return;
  }

  const plistPath = resolveSdkXpcLaunchAgentPath();
  const serviceName = resolveSdkXpcServiceName();
  const label = resolveSdkXpcLaunchAgentLabel();
  const logPath = resolveSdkXpcBrokerLogPath();
  const allowUnsignedClient =
    process.env.AGLIT_SDK_ALLOW_UNSIGNED_CLIENT?.trim() === '1' ||
    (runtimeMode === 'development' && process.env.AGLIT_SDK_ALLOW_UNSIGNED_CLIENT?.trim() !== '0');
  // Include both the actual execPath and the node_modules Electron path
  // In dev mode, Electron may be copied to .cache/dev-electron-dist/
  // Try to find the monorepo root by looking for node_modules/electron relative to execPath
  let nodeModulesElectron: string | undefined;
  if (process.execPath.includes('.cache/dev-electron-dist')) {
    // Dev mode with cached Electron - find the monorepo root
    const cacheIndex = process.execPath.indexOf('.cache/dev-electron-dist');
    const desktopAppDir = process.execPath.substring(0, cacheIndex);
    const monorepoRoot = path.resolve(desktopAppDir, '..', '..');
    nodeModulesElectron = path.join(
      monorepoRoot,
      'node_modules',
      'electron',
      'dist',
      'Electron.app',
      'Contents',
      'MacOS',
      'Electron'
    );
  }
  const allowedParentPaths = [
    process.execPath,
    nodeModulesElectron,
    PathManager.getNodeExecutablePath(),
  ]
    .filter((value): value is string => Boolean(value))
    .map(value => value.trim())
    .filter(Boolean)
    .join(',');

  const plistContents = buildSdkXpcLaunchAgentPlist({
    brokerPath,
    socketEndpoint: localSdkServerConfig.endpoint,
    socketToken: localSdkServerConfig.token,
    consentSocket: resolveSdkConsentSocketPath(),
    trustedAppsPath: resolveTrustedAppsPath(),
    serviceName,
    logPath,
    allowedParentPaths: allowedParentPaths.length > 0 ? allowedParentPaths : undefined,
    allowUnsignedClient,
  });

  try {
    fs.mkdirSync(path.dirname(plistPath), { recursive: true });
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(plistPath, plistContents, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to write SDK XPC launch agent plist:', error);
    return;
  }

  const uid = process.getuid?.();
  if (uid == null) {
    console.warn('⚠️ [LocalSDK] Failed to bootstrap SDK XPC launch agent: unable to resolve current user id');
    return;
  }
  const domain = `gui/${uid}`;
  void queueSdkXpcLaunchctl(async () => {
    // A newer SDK config rewrote the plist; its own queued load applies it.
    if (generation !== sdkXpcBrokerGeneration) return;
    await bootoutKnownSdkXpcLaunchAgents();
    // The plist sets RunAtLoad, so bootstrap starts the broker. A kickstart -k after
    // it only killed and restarted the broker it had just started.
    const bootstrap = await runLaunchctl(['bootstrap', domain, plistPath]);
    if (bootstrap.status !== 0) {
      console.warn(`⚠️ [LocalSDK] launchctl bootstrap failed: ${bootstrap.stderr}`);
      await runLaunchctl(['kickstart', '-k', `${domain}/${label}`]);
    }
    console.log(`🔐 [LocalSDK] SDK XPC launch agent ready (${serviceName})`);
  });
};

const resolveSdkConsentSocketPath = (): string => {
  const override = process.env.AGLIT_SDK_CONSENT_SOCKET_PATH;
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  const ipcDir =
    process.env.AGLIT_SDK_IPC_DIR?.trim() || path.join(PathManager.getUserDataPath(), 'ipc');
  return resolveLocalSdkUnixEndpoint(ipcDir, 'sdk-consent');
};

const resolveTrustedAppsPath = (): string => {
  const override = process.env.AGLIT_SDK_TRUSTED_APPS_PATH;
  if (override && override.trim()) {
    return path.resolve(override.trim());
  }
  return path.join(PathManager.getUserDataPath(), 'security', 'trusted-apps.json');
};

type TrustedAppEntry = {
  teamId: string;
  bundleId: string;
  executablePath?: string;
  addedAt: string;
};

const loadTrustedApps = (): TrustedAppEntry[] => {
  const filePath = resolveTrustedAppsPath();
  if (!fs.existsSync(filePath)) {
    return [];
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: number; apps?: TrustedAppEntry[] };
    return Array.isArray(parsed.apps) ? parsed.apps : [];
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to read trusted apps:', error);
    return [];
  }
};

const saveTrustedApps = (apps: TrustedAppEntry[]): void => {
  const filePath = resolveTrustedAppsPath();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, apps }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to save trusted apps:', error);
  }
};

const isTrustedSdkRequester = (params: {
  bundleId: string;
  teamId: string;
  executablePath?: string | null;
}): boolean => {
  const normalizedExecutable = params.executablePath ? path.resolve(params.executablePath) : null;
  return loadTrustedApps().some(app => {
    if (
      params.bundleId !== 'Unknown' &&
      params.teamId !== 'Unknown' &&
      app.bundleId === params.bundleId &&
      app.teamId === params.teamId
    ) {
      return true;
    }
    if (normalizedExecutable && app.executablePath) {
      return path.resolve(app.executablePath) === normalizedExecutable;
    }
    return false;
  });
};

const shouldUseXpcOnly = (): boolean => {
  if (process.platform !== 'darwin') {
    return false;
  }
  return process.env.AGLIT_SDK_XPC_ONLY !== '0';
};

const stopSdkXpcBrokerProcess = (): void => {
  if (sdkXpcBrokerProcess) {
    try {
      sdkXpcBrokerProcess.kill('SIGTERM');
    } catch (error) {
      console.warn('⚠️ [LocalSDK] Failed to stop SDK XPC broker:', error);
    }
    sdkXpcBrokerProcess = null;
  }
  if (sdkXpcBrokerRestartTimer) {
    clearTimeout(sdkXpcBrokerRestartTimer);
    sdkXpcBrokerRestartTimer = null;
  }
};

// Quit must not wait on launchd (see runLaunchctl). An update restart leaves the
// broker loaded: the next runtime reloads it with its new socket config within
// seconds, and a detached bootout could race that reload. Any other quit unloads
// it from a detached launchctl that outlives this process.
const stopSdkXpcBroker = (): void => {
  stopSdkXpcBrokerProcess();
  sdkXpcBrokerGeneration += 1;
  if (!shouldUseXpcOnly() || process.platform !== 'darwin' || quitForUpdateInProgress) {
    return;
  }
  const uid = process.getuid?.();
  if (uid == null) {
    return;
  }
  for (const label of resolveKnownSdkXpcLaunchAgentLabels()) {
    try {
      spawn('launchctl', ['bootout', `gui/${uid}/${label}`], { detached: true, stdio: 'ignore' }).unref();
    } catch (error) {
      console.warn('⚠️ [LocalSDK] Failed to unload SDK XPC launch agent:', error);
    }
  }
};

const stopSdkConsentServer = (): void => {
  if (!sdkConsentServer) {
    return;
  }
  try {
    sdkConsentServer.close();
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to stop SDK consent server:', error);
  }
  sdkConsentServer = null;
};

const startSdkConsentServer = (): void => {
  if (!shouldUseXpcOnly()) {
    return;
  }
  if (sdkConsentServer) {
    return;
  }
  const socketPath = resolveSdkConsentSocketPath();
  try {
    if (fs.existsSync(socketPath)) {
      fs.unlinkSync(socketPath);
    }
  } catch (error) {
    console.warn('⚠️ [LocalSDK] Failed to clear SDK consent socket:', error);
  }

  sdkConsentServer = net.createServer(socket => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', async chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }
        let payload: any;
        try {
          payload = JSON.parse(line);
        } catch {
          socket.end();
          continue;
        }

        const bundleId = String(payload.bundleId || 'Unknown');
        const teamId = String(payload.teamId || 'Unknown');
        const executablePath = payload.executablePath ? String(payload.executablePath) : null;
        const pid = payload.pid ? Number(payload.pid) : null;

        console.log(
          `🔐 [LocalSDK] Consent request from ${bundleId} (team: ${teamId}${pid ? `, pid: ${pid}` : ''})`
        );

        const displayName =
          bundleId !== 'Unknown'
            ? bundleId
            : executablePath
              ? path.basename(executablePath)
              : 'Unknown app';
        const detailLines = [
          `Bundle ID: ${bundleId}`,
          `Team ID: ${teamId}`,
          pid ? `PID: ${pid}` : null,
          executablePath ? `Executable: ${executablePath}` : null,
        ].filter(Boolean);

        if (isTrustedSdkRequester({ bundleId, teamId, executablePath })) {
          console.log(`🔐 [LocalSDK] Consent auto-approved for trusted app ${displayName}`);
          socket.write(`${JSON.stringify({ decision: 'allow_always' })}\n`);
          socket.end();
          continue;
        }

        try {
          await app?.whenReady?.();
          app?.focus?.({ steal: true });
          if (mainWindow) {
            if (mainWindow.isMinimized?.()) {
              mainWindow.restore();
            }
            mainWindow.show?.();
            mainWindow.focus?.();
          }
        } catch (error) {
          console.warn('⚠️ [LocalSDK] Failed to focus app for consent prompt:', error);
        }

        let decision = 'deny';
        try {
          const parentWindow =
            (mainWindow as any) ||
            (BrowserWindow?.getFocusedWindow?.() as any) ||
            (BrowserWindow?.getAllWindows?.() ?? [])[0];
          const result = await dialog.showMessageBox(parentWindow, {
            type: 'warning',
            buttons: ['Deny', 'Allow Once', 'Always Allow'],
            defaultId: 0,
            cancelId: 0,
            title: 'Aglit Mini Computer Access Request',
            message: `${displayName} wants to control Aglit on your computer.`,
            detail: `This can give full access to your computer and can be very dangerous. Only grant permission to trusted apps.\n\n${detailLines.join('\n')}`,
            noLink: true,
          });

          if (result.response === 1) {
            decision = 'allow_once';
          } else if (result.response === 2) {
            decision = 'allow_always';
            if (bundleId !== 'Unknown' || teamId !== 'Unknown' || executablePath) {
              const apps = loadTrustedApps();
              const normalizedExecutable = executablePath
                ? path.resolve(executablePath)
                : undefined;
              const isDuplicate = apps.some(app => {
                if (app.bundleId && app.teamId && bundleId !== 'Unknown' && teamId !== 'Unknown') {
                  return app.bundleId === bundleId && app.teamId === teamId;
                }
                if (normalizedExecutable && app.executablePath) {
                  return path.resolve(app.executablePath) === normalizedExecutable;
                }
                return false;
              });
              if (!isDuplicate) {
                apps.push({
                  bundleId,
                  teamId,
                  executablePath: normalizedExecutable ?? undefined,
                  addedAt: new Date().toISOString(),
                });
                saveTrustedApps(apps);
              }
            }
          }
        } catch (error) {
          console.warn('⚠️ [LocalSDK] Failed to display consent prompt:', error);
        }

        console.log(`🔐 [LocalSDK] Consent decision for ${bundleId}: ${decision}`);
        socket.write(`${JSON.stringify({ decision })}\n`);
        socket.end();
      }
    });
  });

  sdkConsentServer.listen(socketPath, () => {
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch (error) {
      console.warn('⚠️ [LocalSDK] Failed to chmod SDK consent socket:', error);
    }
  });
};

const startSdkXpcBroker = (): void => {
  if (!shouldUseXpcOnly()) {
    return;
  }
  stopSdkXpcBrokerProcess();
  ensureSdkXpcLaunchAgent(++sdkXpcBrokerGeneration);
};

if (runtimeMode === 'bundled') {
  applyBundledRuntimeOverrides([
    'SERVER_PORT',
    'SERVER_HOST',
    'VITE_API_PORT',
    'VITE_API_HOST',
    'VITE_API_BASE_URL',
    'VITE_WEB_APP_PORT',
    'VITE_DESKTOP_APP_PORT',
  ]);
  console.log(
    `🌐 [Runtime] Bundled mode detected. Using SERVER_PORT=${process.env.SERVER_PORT}, VITE_DESKTOP_APP_PORT=${process.env.VITE_DESKTOP_APP_PORT}, VITE_API_BASE_URL=${process.env.VITE_API_BASE_URL}`
  );
} else {
  console.log('🌐 [Runtime] Development mode detected. Using base port configuration');
}

// Runtime files are now used directly from the asar bundle, no copying needed

// Global variables
let mainWindow: any = null;
/** The product's native operator is bound to an owned, original local-app main frame. */
const isOwnedLocalProductFrame = (contents: any, frame: any): boolean => {
  try {
    if (!contents || contents.isDestroyed() || !frame || frame.detached || frame !== contents.mainFrame) return false;
    if (!(mainWindow && !mainWindow.isDestroyed() && contents === mainWindow.webContents)) return false;
    const port = Number(process.env.SERVER_PORT || 49117);
    const dev = new URL(process.env.VITE_DEV_SERVER_URL || `http://${process.env.VITE_DESKTOP_APP_HOST || '127.0.0.1'}:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`);
    const origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`,
      ...(isDev && ['localhost', '127.0.0.1'].includes(dev.hostname) ? [dev.origin] : [])]);
    const current = new URL(frame.url);
    return origins.has(current.origin) && current.href === contents.getURL() &&
      !current.username && !current.password && !current.searchParams.has('aglitRemoteDesktopHost');
  } catch { return false; }
};
let remoteDesktopHostWindow: any = null;
let remoteDesktopHostDocumentUrl: string | null = null;
let managedDesktopHostWindow: any = null;
let managedDesktopHostDocumentUrl: string | null = null;
let displayMediaConsentRuntime: ReturnType<typeof createNativeCaptureConsentRuntime> | undefined;
const displayMediaConsentStarts = new Set<Promise<unknown>>();
const displayMediaConsents = new Map<string, {
  sender: any; frame: any; assertCurrent: () => Promise<void>;
  close: (cancel: boolean) => Promise<unknown>;
}>();
const isOriginalCaptureHostFrame = (sender: any, frame: any): boolean => {
  try {
    return Boolean(sender && !sender.isDestroyed() && frame && !frame.detached &&
      frame === sender.mainFrame && [
        [remoteDesktopHostWindow, remoteDesktopHostDocumentUrl],
        [managedDesktopHostWindow, managedDesktopHostDocumentUrl],
      ].some(([host, documentUrl]) => host && !host.isDestroyed() && documentUrl &&
        host.webContents === sender && frame.url === documentUrl && sender.getURL() === documentUrl));
  } catch { return false; }
};
const beginCustomerDisplayMediaConsent = async (event: any, payload: {
  streamId?: string; streamType?: string; webrtcSessionId?: string;
} & Record<string, unknown>): Promise<string | undefined> => {
  if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST !== '1') return;
  // Warm capture has no live signaling record and cannot acquire this capability.
  if (payload.webrtcSessionId === undefined) return;
  if (Object.keys(payload).some(key => !['streamId','streamType','webrtcSessionId','appId','appName',
      'windowId','windowTitle','displayId','captureSpeakerAudio'].includes(key)))
    throw Error('Closed native capture target required');
  const sender = event.sender, frame = event.senderFrame;
  if (!isOriginalCaptureHostFrame(sender, frame) || (app as any).isQuitting ||
      typeof payload.webrtcSessionId !== 'string') throw Error('Original native capture request required');
  const owner = readCustomerGuestLocalOwner();
  if (owner?.kind !== 'customer-local-guest-owner-v1') throw Error('Original native capture owner required');
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const receipt = await storage.get('customer-local-guest-configuration-v1', 'agent');
  if (!matchesCustomerGuestLocalConfigurationReceipt(receipt, owner)) throw Error('Configured native capture owner required');
  const deviceId = getLocalSessionDeviceId();
  const service = container.resolve(RemoteDesktopWebRtcService);
  const rtc = service.getSession(payload.webrtcSessionId);
  if (!rtc || rtc.sessionId !== payload.webrtcSessionId || rtc.employeeId !== receipt.employeeId || rtc.streamId !== payload.streamId ||
      rtc.target?.streamType !== payload.streamType ||
      rtc.target?.registeredDeviceId && rtc.target.registeredDeviceId !== deviceId ||
      rtc.target?.primaryLaptopDeviceId && rtc.target.primaryLaptopDeviceId !== deviceId)
    throw Error('Original native signaling target required');
  for (const key of ['appId','appName','windowId','windowTitle','displayId','captureSpeakerAudio'] as const)
    if ((payload[key] ?? (key === 'captureSpeakerAudio' ? false : null)) !==
        (rtc.target?.[key] ?? (key === 'captureSpeakerAudio' ? false : null)))
      throw Error('Original native capture target required');
  const rtcTarget = JSON.stringify([rtc.sessionId, rtc.chatSessionId, rtc.employeeId, rtc.streamId, rtc.target]);
  const assertCurrent = async () => {
    if ((app as any).isQuitting || !isOriginalCaptureHostFrame(sender, frame) ||
        JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner) ||
        getLocalSessionDeviceId() !== deviceId ||
        JSON.stringify(await storage.get('customer-local-guest-configuration-v1', 'agent')) !== JSON.stringify(receipt))
      throw Error('Original native capture owner changed');
    const current = service.getSession(payload.webrtcSessionId!);
    if (!current || JSON.stringify([current.sessionId,current.chatSessionId,current.employeeId,current.streamId,current.target]) !== rtcTarget)
      throw Error('Original native signaling target changed');
    if (!isOriginalCaptureHostFrame(sender, frame) || JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
      throw Error('Original native capture frame changed');
  };
  await assertCurrent();
  if (displayMediaConsents.size + displayMediaConsentStarts.size >= 16) throw Error('Bounded native capture requests required');
  const starting = (async () => {
    const watch = await (displayMediaConsentRuntime ??= createNativeCaptureConsentRuntime()).acquire();
    try {
      if (!watch.ready) throw Error('Native capture consent watcher unavailable');
      await assertCurrent(); return watch;
    } catch (error) { await watch.stop(); throw error; }
  })();
  displayMediaConsentStarts.add(starting);
  let watch: Awaited<typeof starting>;
  try { watch = await starting; } finally { displayMediaConsentStarts.delete(starting); }
  const requestId = randomUUID();
  let closing: Promise<unknown> | undefined;
  const cleanup = () => {
    sender.removeListener('destroyed', cancel);
    sender.removeListener('render-process-gone', cancel);
    if (displayMediaConsents.get(requestId) === entry) displayMediaConsents.delete(requestId);
  };
  const entry = { sender, frame, assertCurrent, close: (cancelled: boolean) => {
    if (!closing) closing = (async () => {
      try {
        if (cancelled) return await watch.stop();
        try { await assertCurrent(); } catch { return await watch.stop(); }
        return await watch.complete();
      } finally { cleanup(); }
    })();
    return closing;
  } };
  const cancel = () => { void entry.close(true); };
  displayMediaConsents.set(requestId, entry);
  sender.once('destroyed', cancel);
  sender.once('render-process-gone', cancel);
  void watch.done.then(cleanup, cleanup);
  return requestId;
};
const remoteDesktopHostRendererRecoveries = new Map<any,
  ReturnType<typeof attachRemoteDesktopHostRendererRecovery>>();
const installRemoteDesktopHostRendererRecovery = (
  host: any, documentUrl: string, isCurrent: () => boolean
): void => {
  const recovery = attachRemoteDesktopHostRendererRecovery({
    window: host, documentUrl, isCurrent,
    isQuitting: () => Boolean((app as any).isQuitting || beforeQuitCleanupPromise ||
      beforeQuitCleanupCompleted || gracefulQuitRequestedFromSignal || quitForUpdateInProgress),
    onReloaded: () => {
      void waitForRemoteDesktopHostRendererBoot(host).then(() => {
        if(!isCurrent()||host.isDestroyed())return;
        container.resolve(RemoteDesktopHostService).setRendererReady(true);
        remoteDesktopWebRtcRequestForwarder.flush();
      }).catch(() => {
        if(isCurrent())container.resolve(RemoteDesktopHostService).setRendererReady(false);
      });
    },
    onError: error => console.warn('[RemoteDesktopWebRtc] Hidden host renderer reload failed:', error),
  });
  remoteDesktopHostRendererRecoveries.set(host, recovery);
  host.once('closed', () => {
    if (remoteDesktopHostRendererRecoveries.get(host) === recovery)
      remoteDesktopHostRendererRecoveries.delete(host);
  });
};
let disposeDesktopWebAuthn: ReturnType<typeof registerDesktopWebAuthnIpc> | null = null;
const collectRemoteDesktopHostWindows = (): any[] => {
  const windows: any[] = [];
  const consider = (win: any) => {
    if (!win || win.isDestroyed?.() || windows.includes(win)) {
      return;
    }
    windows.push(win);
  };
  consider(remoteDesktopHostWindow);
  try {
    const currentUrl =
      typeof mainWindow?.webContents?.getURL === 'function' ? mainWindow.webContents.getURL() : '';
    if (isRemoteDesktopHostRendererUrl(currentUrl)) {
      consider(mainWindow);
    }
  } catch {
    // URL reads can race while the renderer is still loading.
  }
  return windows;
};
const remoteDesktopWebRtcRequestForwarder = createRemoteDesktopWebRtcRequestForwarder({
  getHostWindows: collectRemoteDesktopHostWindows,
  recoverOriginalHost: async () => {
    if (!remoteDesktopHostDocumentUrl || deliberateUserQuitRequested || quitForUpdateInProgress) return;
    await ensureRemoteDesktopHostWindow(new URL(remoteDesktopHostDocumentUrl).origin);
  },
  onError: (error, payload) => {
    console.warn('[RemoteDesktopWebRtc] Failed to push WebRTC request to isolated host', {
      streamId: payload.streamId,
      webrtcSessionId: payload.webrtcSessionId,
      chatSessionId: payload.chatSessionId,
      error,
    });
  },
});
remoteDesktopWebRtcRequestForwarder.start();
onIncomingControlDisabled(() => {
  // Removing session metadata cannot disconnect an established peer-to-peer stream.
  remoteDesktopWebRtcRequestForwarder.stop();
  for (const host of collectRemoteDesktopHostWindows()) {
    try {
      if (host === remoteDesktopHostWindow && host !== mainWindow) host.destroy();
      else host.webContents.reloadIgnoringCache();
    } catch (error) { console.warn('[RemoteDesktopWebRtc] Host teardown failed', error); }
  }
  remoteDesktopWebRtcRequestForwarder.start();
});
let servicesInitialized = false;
let supervisedGenerationKeepAliveInterval: NodeJS.Timeout | null = null;

const ensureSupervisedGenerationKeepAlive = (): void => {
  if (!isSupervisedRuntimeGeneration || supervisedGenerationKeepAliveInterval) {
    return;
  }
  supervisedGenerationKeepAliveInterval = setInterval(() => {
    // Supervised managed generations must remain alive while the runtime supervisor probes
    // desktop capture readiness and routes remote sessions, even when their local window is hidden.
  }, 60_000);
};
const pendingDeepLinks: string[] = [];
let processingPendingDeepLinks = false;
let autoUpdaterService: AutoUpdaterService | null = null;
let sleepBlockerId: number | null = null;
let appSuspensionBlockerId: number | null = null;
let statusTray: any = null;
let trayMenuUpdateTimer: NodeJS.Timeout | null = null;
let emergencyKillSwitchInFlight = false;
let quitForUpdateInProgress = false;
let deliberateUserQuitRequested = false;

const buildRemoteDesktopHostUrl = (baseUrl: string): string => {
  // The source guest API already proxies Vite assets. Keep its publisher and
  // credentialed raw capture on one origin; the renderer-only Vite server
  // cannot authorize capture or answer the supervisor's CORS preflight.
  if (isDev && process.env.AGLIT_LOCAL_GUEST === '1') {
    const apiPort = Number(process.env.SERVER_PORT || 49117);
    if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535)
      throw new Error('Original guest publisher API port required');
    baseUrl = `http://127.0.0.1:${apiPort}`;
  }
  if (isDev && process.env.AGLIT_LOCAL_GUEST !== '1' && process.env.VITE_DEV_SERVER_URL) {
    const rendererUrl = new URL(process.env.VITE_DEV_SERVER_URL);
    // Recovery callers may pass only the origin. Retain the configured SPA base
    // so Vite cannot redirect away from the exact document capture is bound to.
    if (rendererUrl.origin === new URL(baseUrl).origin) baseUrl = rendererUrl.href;
  }
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
  // The dev Vite proxy reserves `/remote-desktop-host` for remote-access API routing.
  // Keep the hidden renderer on the SPA root and select its dedicated surface by query.
  return `${normalizedBase}/?aglitRemoteDesktopHost=1`;
};

// Report the peer's selected candidate pair, using only the product's existing
// host telemetry. Keep addresses, credentials and session identifiers in the renderer.
async function readRemoteDesktopMediaTransport() {
  const unavailable = { status: 'unavailable', direct: 0, turn: 0, negotiating: 0, unknown: 0 };
  const host = remoteDesktopHostWindow;
  if (!host || host.isDestroyed() || host.webContents.isDestroyed()) return unavailable;
  const contents = host.webContents, originalUrl = contents.getURL();
  if (!URL.canParse(originalUrl) || new URL(originalUrl).searchParams.get('aglitRemoteDesktopHost') !== '1')
    return unavailable;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      contents.executeJavaScript(`(() => {
        const raw = document.getElementById('aglit-remote-desktop-host-debug')?.textContent;
        const active = raw ? JSON.parse(raw).activeRequests : null;
        if (!Array.isArray(active)) return null;
        const counts = { direct: 0, turn: 0, negotiating: 0, unknown: 0 };
        const now = Date.now();
        for (const session of active) {
          if ((session.streamType ?? 'desktop') !== 'desktop' ||
              session.connectionState === 'closed' || session.connectionState === 'failed') continue;
          if (session.connectionState !== 'connected') {
            counts.negotiating++;
            continue;
          }
          const { sampledAt, route } = session.selectedMediaRoute ?? {};
          if (!Number.isFinite(sampledAt) || sampledAt > now || now - sampledAt > 15_000) {
            counts.unknown++;
          } else if (route === 'turn') {
            counts.turn++;
          } else if (route === 'direct') {
            counts.direct++;
          } else {
            counts.unknown++;
          }
        }
        return counts;
      })()`),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1_000); }),
    ]);
    if (!result || host !== remoteDesktopHostWindow || contents.isDestroyed() || contents.getURL() !== originalUrl ||
        ![result.direct, result.turn, result.negotiating, result.unknown].every(value =>
          Number.isSafeInteger(value) && value >= 0))
      return unavailable;
    return { status: 'observed', direct: result.direct, turn: result.turn,
      negotiating: result.negotiating, unknown: result.unknown };
  } catch {
    return unavailable;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readComputerUseTransportStatus() {
  const remote = container.resolve<RemoteAccessService>('RemoteAccessService');
  const [api, media] = await Promise.all([remote.readDeviceTransportStatus(), readRemoteDesktopMediaTransport()]);
  return { api, media };
}

type RemoteDesktopHostRendererBootProbe = {
  pathname: string;
  hasElectronInvoke: boolean;
  hostEligible: boolean;
  pendingPollScheduled: boolean;
};

const waitForRemoteDesktopHostRendererBoot = async (
  hostWindow: NonNullable<typeof remoteDesktopHostWindow>
): Promise<RemoteDesktopHostRendererBootProbe> => {
  const contents = hostWindow.webContents;
  void contents.executeJavaScript(`JSON.stringify({stage:window.__AGLIT_MAIN_STAGE__??null,readyState:document.readyState,hasElectronInvoke:Boolean(window.electronAPI?.invoke),hostMounted:Boolean(document.getElementById('aglit-remote-desktop-host-debug'))})`).then(
    (snapshot: unknown)=>console.info('[RemoteDesktopWebRtc] Initial host boot state',snapshot),
    ()=>console.warn('[RemoteDesktopWebRtc] Initial host boot state unavailable'));
  const result = await new Promise<Partial<RemoteDesktopHostRendererBootProbe> | null>((resolve, reject) => {
    const timer = setTimeout(() => fail('Isolated WebRTC host renderer did not become ready within 35 seconds'), 35000);
    const cleanup = () => {
      clearTimeout(timer);
      hostWindow.removeListener('closed', onClosed);
      contents.removeListener('render-process-gone', onRendererGone);
      contents.removeListener('did-fail-load', onLoadFailed);
      app.removeListener('will-quit', onQuit);
    };
    const fail = (message: string) => { cleanup(); reject(new Error(message)); };
    const onClosed = () => fail('Isolated WebRTC host window closed before readiness');
    const onRendererGone = () => fail('Isolated WebRTC host renderer exited before readiness');
    const onLoadFailed = (_event: unknown, _code: number, _description: string, _url: string, isMainFrame: boolean) => {
      if (isMainFrame) fail('Isolated WebRTC host document failed before readiness');
    };
    const onQuit = () => fail('Isolated WebRTC host startup cancelled by shutdown');
    hostWindow.once('closed', onClosed);
    contents.once('render-process-gone', onRendererGone);
    contents.on('did-fail-load', onLoadFailed);
    app.once('will-quit', onQuit);
    if (hostWindow.isDestroyed() || contents.isDestroyed() || remoteDesktopHostWindow !== hostWindow) {
      onClosed(); return;
    }
    // Cold development compilation may outlast document load. Only the actual
    // React host and its pending-session poll establish renderer readiness.
    void Promise.resolve().then(() => contents.executeJavaScript(
    `(() => new Promise(resolve => {
      const deadline = Date.now() + 30000;
      const readProbe = () => {
        const node = document.getElementById('aglit-remote-desktop-host-debug');
        let state = null;
        try {
          state = node?.textContent ? JSON.parse(node.textContent) : null;
        } catch {
          state = null;
        }
        const probe = {
          pathname: window.location.pathname || '',
          hasElectronInvoke: Boolean(window.electronAPI?.invoke),
          hostEligible: state?.hostEligible === true,
          pendingPollScheduled: state?.pendingPollScheduled === true,
        };
        if ((probe.hostEligible && probe.pendingPollScheduled) || Date.now() >= deadline) {
          resolve(probe);
          return;
        }
        window.setTimeout(readProbe, 100);
      };
      readProbe();
    }))()`,
    true
    )).then((probe: Partial<RemoteDesktopHostRendererBootProbe> | null) => {
      if (hostWindow.isDestroyed() || remoteDesktopHostWindow !== hostWindow) { onClosed(); return; }
      cleanup(); resolve(probe);
    }, (error: unknown) => { cleanup(); reject(error); });
  });

  if (!result?.hostEligible || !result?.pendingPollScheduled)
    throw new Error('Isolated WebRTC host renderer unavailable: ' + JSON.stringify(result));

  return {
    pathname: typeof result?.pathname === 'string' ? result.pathname : '',
    hasElectronInvoke: result?.hasElectronInvoke === true,
    hostEligible: result?.hostEligible === true,
    pendingPollScheduled: result?.pendingPollScheduled === true,
  };
};

/**
 * Direct WebRTC signaling needs a renderer with capture privileges to consume
 * the persisted offer and publish the host answer. Managed generations can run
 * with the main window hidden or absent, so the normal App provider is not a
 * reliable host boundary. Keep one isolated, unthrottled host renderer alive.
 */
let remoteDesktopHostWindowStartPromise: Promise<void> | null = null;
const ensureRemoteDesktopHostWindow = async (baseUrl: string): Promise<void> => {
  if (!BrowserWindow) return;
  if (remoteDesktopHostWindow && !remoteDesktopHostWindow.isDestroyed?.()) {
    await remoteDesktopHostWindowStartPromise;
    remoteDesktopWebRtcRequestForwarder.flush();
    return;
  }

  remoteDesktopHostWindow = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    title: 'Aglit Mini Computer — Remote Desktop Host',
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  });
  remoteDesktopHostWindow.on('page-title-updated', (event: Event) => {
    event.preventDefault();
    remoteDesktopHostWindow?.setTitle('Aglit Mini Computer — Remote Desktop Host');
  });
  remoteDesktopHostWindow.webContents.on('did-start-navigation', (_event:any,_url:string,inPlace:boolean,mainFrame:boolean) => {
    if(mainFrame&&!inPlace)container.resolve(RemoteDesktopHostService).setRendererReady(false);
  });
  remoteDesktopHostWindow.webContents.on('render-process-gone', () => container.resolve(RemoteDesktopHostService).setRendererReady(false));
  remoteDesktopHostWindow.on('closed', () => {
    container.resolve(RemoteDesktopHostService).setRendererReady(false);
    remoteDesktopHostWindow = null;
  });
  try {
    attachWebContentsConsoleLogging(remoteDesktopHostWindow.webContents, 'remote-desktop-host');
    remoteDesktopHostWindow.webContents.setBackgroundThrottling?.(false);
  } catch (error) {
    console.warn('[RemoteDesktopWebRtc] Failed to configure isolated host renderer:', error);
  }
  const hostUrl = buildRemoteDesktopHostUrl(baseUrl);
  remoteDesktopHostDocumentUrl = new URL(hostUrl).href;
  const hostWindow = remoteDesktopHostWindow;
  const startup = (async () => {
  try {
    console.log('[RemoteDesktopWebRtc] Loading isolated host renderer', { hostUrl });
    // Host readiness sometimes takes ~26 s with nothing recorded in between; these two
    // marks say whether the page load or the React host's first poll is the slow part.
    const loadStart = Date.now();
    await hostWindow.loadURL(hostUrl);
    logStartupMilestone('remoteDesktopHostWindow_loaded', { durationMs: Date.now() - loadStart });
    const bootStart = Date.now();
    const probe = await waitForRemoteDesktopHostRendererBoot(hostWindow);
    logStartupMilestone('remoteDesktopHostWindow_booted', { durationMs: Date.now() - bootStart });
    if (remoteDesktopHostWindow !== hostWindow || hostWindow.isDestroyed())
      throw new Error('Original isolated WebRTC host window changed');
    console.log('[RemoteDesktopWebRtc] Isolated host renderer ready', probe);
    container.resolve(RemoteDesktopHostService).setRendererReady(true);
    installRemoteDesktopHostRendererRecovery(hostWindow, remoteDesktopHostDocumentUrl,
      () => remoteDesktopHostWindow === hostWindow);
    remoteDesktopWebRtcRequestForwarder.flush();
  } catch (error) {
    if (!hostWindow.isDestroyed()) hostWindow.destroy();
    if (remoteDesktopHostWindow === hostWindow) remoteDesktopHostWindow = null;
    throw error;
  }
  })();
  remoteDesktopHostWindowStartPromise = startup;
  try { await startup; }
  finally {
    if (remoteDesktopHostWindowStartPromise === startup) remoteDesktopHostWindowStartPromise = null;
  }
};

let gracefulQuitRequestedFromSignal = false;
let checkpointStartingComputerUseChats: (() => Promise<void>) | undefined;
let beforeQuitCleanupPromise: Promise<void> | null = null;
let beforeQuitCleanupCompleted = false;
const TRAY_REFRESH_INTERVAL_MS = 15000;
const MAX_TRAY_SESSION_MENU_ITEMS = 6;
const TRAY_VISIBLE_AGENT_CACHE_TTL_MS = 30000;
const ESC_FORCE_QUIT_PRESS_COUNT = 10;
const ESC_FORCE_QUIT_RESET_MS = 10000;
const ROOT_EMPLOYEE_ID = 'root-agent';
let trayVisibleAgentCache: {
  fetchedAt: number;
  agents: Array<{ id: string; name: string }>;
} | null = null;
let escForceQuitPressCount = 0;
let escForceQuitLastPressAt = 0;
let macDemoModeActive = false;
let macDemoModeEnabled = false;
let macDemoModeEscapeShortcutRegistered = false;
let macDemoModeVisibleWindowIds = new Set<number>();

function queueDeepLink(url: string, source: string): void {
  const normalizedUrl = typeof url === 'string' ? url.trim() : '';
  if (!normalizedUrl) {
    return;
  }
  if (pendingDeepLinks.includes(normalizedUrl)) {
    console.log(`🔗 [DeepLink] Skipping duplicate queued URL from ${source}:`, normalizedUrl);
    return;
  }
  pendingDeepLinks.push(normalizedUrl);
  console.log(`🔗 [DeepLink] Queued URL from ${source}:`, normalizedUrl);
}

async function processPendingDeepLinks(): Promise<void> {
  if (processingPendingDeepLinks || pendingDeepLinks.length === 0 || !servicesInitialized) {
    return;
  }
  processingPendingDeepLinks = true;
  try {
    while (pendingDeepLinks.length > 0) {
      const url = pendingDeepLinks.shift();
      if (!url) {
        continue;
      }
      await handleDeepLink(url);
    }
  } catch (error) {
    console.error('❌ [DeepLink] Failed processing queued URLs:', error);
  } finally {
    processingPendingDeepLinks = false;
  }
}

/**
 * Prevent display from sleeping when Anywhere Access is active.
 * This ensures screen streaming and app automation continue working
 * when the device would otherwise go to sleep.
 */
function preventDisplaySleep(): void {
  if (!powerSaveBlocker) {
    console.log('⚠️ [SleepPrevention] powerSaveBlocker not available (non-Electron context)');
    return;
  }
  if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
    console.log('ℹ️ [SleepPrevention] Display sleep prevention already active');
    return;
  }
  sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
  if (appSuspensionBlockerId === null || !powerSaveBlocker.isStarted(appSuspensionBlockerId)) {
    appSuspensionBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  }
  console.log(
    `🔋 [SleepPrevention] Display sleep prevention enabled (display blocker ID: ${sleepBlockerId}, app blocker ID: ${appSuspensionBlockerId})`
  );
}

/**
 * Allow display to sleep again when Anywhere Access is disabled.
 */
function allowDisplaySleep(): void {
  if (!powerSaveBlocker) {
    return;
  }
  if (sleepBlockerId !== null && powerSaveBlocker.isStarted(sleepBlockerId)) {
    powerSaveBlocker.stop(sleepBlockerId);
    console.log(
      `🔋 [SleepPrevention] Display sleep prevention disabled (blocker ID: ${sleepBlockerId})`
    );
    sleepBlockerId = null;
  }
  if (appSuspensionBlockerId !== null && powerSaveBlocker.isStarted(appSuspensionBlockerId)) {
    powerSaveBlocker.stop(appSuspensionBlockerId);
    console.log(
      `🔋 [SleepPrevention] App suspension prevention disabled (blocker ID: ${appSuspensionBlockerId})`
    );
    appSuspensionBlockerId = null;
  }
}

const getServerPortNumber = (): number => {
  const candidate = Number.parseInt(
    process.env.SERVER_PORT || process.env.PORT || `${DEFAULT_SERVER_PORT}`,
    10
  );
  return Number.isFinite(candidate) ? candidate : DEFAULT_SERVER_PORT;
};

const logMacDockState = (reason: string): void => {
  if (process.platform !== 'darwin') {
    return;
  }
  try {
    const dockVisible =
      app.dock && typeof (app.dock as { isVisible?: () => boolean }).isVisible === 'function'
        ? (app.dock as { isVisible: () => boolean }).isVisible()
        : 'unknown';
    const activationPolicy =
      typeof (app as { getActivationPolicy?: () => unknown }).getActivationPolicy === 'function'
        ? (app as { getActivationPolicy: () => unknown }).getActivationPolicy()
        : 'unknown';
    const allWindows = BrowserWindow.getAllWindows().map(
      (win: InstanceType<typeof BrowserWindow>) => ({
        title: win.getTitle(),
        visible: win.isVisible(),
        focused: win.isFocused(),
        minimized: win.isMinimized(),
        destroyed: win.isDestroyed(),
      })
    );
    console.log('[DockDebug]', {
      reason,
      dockVisible,
      activationPolicy,
      appReady: app.isReady(),
      hidden: typeof app.isHidden === 'function' ? app.isHidden() : 'unknown',
      mainWindow: mainWindow
        ? {
            visible: mainWindow.isVisible(),
            focused: mainWindow.isFocused(),
            minimized: mainWindow.isMinimized(),
            destroyed: mainWindow.isDestroyed(),
          }
        : null,
      windowCount: allWindows.length,
      windows: allWindows,
    });
  } catch (error) {
    console.warn('[DockDebug] Failed to collect dock state', {
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

function focusMainApplicationWindow(options?: { forceReveal?: boolean }): void {
  if (isMacDemoModeHidden() && !options?.forceReveal) {
    console.log('[DemoMode] Suppressing app focus while Demo Mode is active.');
    return;
  }
  if (isTrayOnlyDesktop() || (shouldSuppressLocalProductShellReveal() && !options?.forceReveal)) {
    console.log(
      '[ManagedRuntime] Suppressing local product shell reveal; hosted web/mobile is the UI.'
    );
    return;
  }
  if (
    process.platform === 'darwin' &&
    !isMacDemoModeHidden() &&
    app.dock &&
    typeof app.dock.show === 'function'
  ) {
    if (
      shouldStartHiddenForManagedRuntime() &&
      typeof (app as { setActivationPolicy?: (policy: string) => void }).setActivationPolicy ===
        'function'
    ) {
      try {
        (app as { setActivationPolicy: (policy: string) => void }).setActivationPolicy('regular');
      } catch (error) {
        console.warn('⚠️ [Tray] Failed to restore managed app activation policy:', error);
      }
    }
    app.dock.show();
  }
  logMacDockState('focusMainApplicationWindow:before');
  if (mainWindow) {
    try {
      mainWindow.setFocusable(true);
    } catch {
      // Ignore platform/builds that do not support focusable toggles.
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  } else if (!isMCPOnly) {
    void createWindow({ mode: 'local' }).catch(error => {
      console.error('❌ Failed to recreate main window from tray:', error);
    });
  }

  if (app && typeof app.focus === 'function') {
    try {
      app.focus({ steal: true });
    } catch (error) {
      console.warn('⚠️ [Tray] Failed to focus Electron app:', error);
    }
  }
  logMacDockState('focusMainApplicationWindow:after');
}

const showTrayNotification = (title: string, body: string) => {
  if (
    !Notification ||
    (typeof Notification.isSupported === 'function' && !Notification.isSupported())
  ) {
    console.log(`🔔 [Tray Notification] ${title}: ${body}`);
    return;
  }
  try {
    const notification = new Notification({ title, body });
    notification.show();
  } catch (error) {
    console.warn('⚠️ [Tray] Failed to show notification:', error);
  }
};

const getTrayIconImage = (): any => {
  if (!nativeImage) {
    return null;
  }
  try {
    const iconNames =
      process.platform === 'darwin'
        ? ['aglit-trayTemplate.png', 'icon-32x32.png']
        : process.platform === 'win32'
          ? ['icon.ico', 'icon-32x32.png']
          : ['icon-32x32.png'];
    for (const iconName of iconNames) {
      const iconPath = PathManager.getDesktopResourcesPath('assets', 'icons', iconName);
      const image = nativeImage.createFromPath(iconPath);
      if (image && typeof image.isEmpty === 'function' && !image.isEmpty()) {
        if (process.platform === 'darwin') {
          image.setTemplateImage(true);
        }
        return image;
      }
    }
    return null;
  } catch (error) {
    console.warn('⚠️ [Tray] Failed to load tray icon:', error);
    return null;
  }
};

const getActiveSessionsForTray = (): ActiveSessionSnapshot[] => {
  if (!servicesInitialized) {
    return [];
  }
  return getActiveProviderInvocations().filter(
    session => (session.status ?? 'active') === 'active'
  );
};

const buildTraySessionLabel = (session: ActiveSessionSnapshot, index: number): string => {
  const sessionTitle =
    typeof session.title === 'string' && session.title.trim().length > 0
      ? session.title.trim()
      : `Session ${session.sessionId?.slice?.(-6) ?? index + 1}`;
  const agentLabel = session.agentName || session.employeeId || 'Agent';
  return `${index + 1}. ${sessionTitle} • ${agentLabel}`;
};

const getVisibleAgentsForTray = async (): Promise<Array<{ id: string; name: string }>> => {
  if (!servicesInitialized) {
    return [];
  }

  const now = Date.now();
  if (
    trayVisibleAgentCache &&
    now - trayVisibleAgentCache.fetchedAt < TRAY_VISIBLE_AGENT_CACHE_TTL_MS
  ) {
    return trayVisibleAgentCache.agents;
  }

  try {
    const employeeManagementService = container.resolve(EmployeeManagementService);
    const agents = await employeeManagementService.getAllAgents(false);
    const visibleAgents = agents
      .filter((agent: AgentConfig) => {
        if (agent.hidden === true || agent.disabled === true) {
          return false;
        }
        if (agent.id !== ROOT_EMPLOYEE_ID && Array.isArray(agent.categories)) {
          return !agent.categories.includes('System');
        }
        return true;
      })
      .map(agent => ({
        id: agent.id,
        name:
          typeof agent.name === 'string' && agent.name.trim().length > 0
            ? agent.name.trim()
            : agent.id,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    trayVisibleAgentCache = { fetchedAt: now, agents: visibleAgents };
    return visibleAgents;
  } catch (error) {
    console.warn('⚠️ [Tray] Failed to resolve visible agents:', error);
    return trayVisibleAgentCache?.agents ?? [];
  }
};

const openNewChatFromTray = async (
  agent: { id: string; name: string },
  mode: 'text' | 'voice'
): Promise<void> => {
  if (isMacDemoModeHidden()) {
    showTrayNotification('Aglit', 'Demo Mode is active. Press Escape 10 times to reveal it.');
    return;
  }
  try {
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (isMCPOnly) {
        showTrayNotification('Aglit', 'Chat UI is unavailable in MCP-only mode.');
        return;
      }
      await createWindow({ mode: 'local' });
    }

    if (!mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Main window unavailable');
    }

    mainWindow.webContents.send('deep-link-navigate', { view: 'chat', employeeId: agent.id });
    focusMainApplicationWindow({ forceReveal: true });
} catch (error) {
    console.error(`❌ [Tray] Failed to open ${mode} chat for ${agent.id}:`, error);
    showTrayNotification('Aglit', `Could not open ${mode} chat for ${agent.name}.`);
  }
};

const openActiveSessionFromTray = async (session: ActiveSessionSnapshot): Promise<void> => {
  if (isMacDemoModeHidden()) {
    showTrayNotification('Aglit', 'Demo Mode is active. Press Escape 10 times to reveal it.');
    return;
  }
  const sessionId =
    typeof session.sessionId === 'string' && session.sessionId.trim().length > 0
      ? session.sessionId.trim()
      : '';
  if (!sessionId) {
    showTrayNotification('Aglit', 'This session cannot be opened from the tray.');
    return;
  }

  const params = new URLSearchParams();
  if (typeof session.employeeId === 'string' && session.employeeId.trim().length > 0) {
    params.set('employeeId', session.employeeId.trim());
  }
  params.set('mode', 'text');
  const query = params.toString();
  const deepLinkUrl = `${APP_SCHEME}://chats/${encodeURIComponent(sessionId)}${query ? `?${query}` : ''}`;

  try {
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (isMCPOnly) {
        showTrayNotification('Aglit', 'Chat UI is unavailable in MCP-only mode.');
        return;
      }
      await createWindow({ mode: 'local' });
    }
    await handleDeepLink(deepLinkUrl);
  } catch (error) {
    console.error('❌ [Tray] Failed to open active session from tray:', error);
    showTrayNotification('Aglit', 'Could not open the selected session.');
  }
};

const forceQuitAglitAiFromEscape = (): void => {
  console.warn('🛑 [Safety] Escape key pressed 10 times. Forcing app shutdown.');
  (app as any).isQuitting = true;
  try {
    destroyStatusTray();
  } catch {
    // Best effort.
  }
  try {
    app?.quit?.();
  } catch {
    // Fall back to hard exit below.
  }
  setTimeout(() => {
    try {
      app?.exit?.(0);
    } catch {
      process.exit(0);
    }
  }, 500);
};

const resetEscapeSequence = (): void => {
  escForceQuitPressCount = 0;
  escForceQuitLastPressAt = 0;
};

const registerEscapeSequencePress = (): boolean => {
  const now = Date.now();
  if (now - escForceQuitLastPressAt > ESC_FORCE_QUIT_RESET_MS) {
    escForceQuitPressCount = 0;
  }
  escForceQuitLastPressAt = now;
  escForceQuitPressCount += 1;
  return escForceQuitPressCount >= ESC_FORCE_QUIT_PRESS_COUNT;
};

const isMacDemoModeSupported = (): boolean => process.platform === 'darwin';

const isMacDemoModeHidden = (): boolean => isMacDemoModeSupported() && macDemoModeActive;

const isAppShellHiddenForStartup = (): boolean =>
  isMacDemoModeHidden() || shouldStartHiddenForManagedRuntime();

const applyManagedHiddenAppShellForStartup = (reason: string): void => {
  if (process.platform !== 'darwin' || !shouldStartHiddenForManagedRuntime()) {
    return;
  }
  try {
    if (typeof app.hide === 'function') {
      app.hide();
    }
    if (typeof (app as any).setActivationPolicy === 'function') {
      (app as any).setActivationPolicy('accessory');
    }
    if (app.dock && typeof app.dock.hide === 'function') {
      app.dock.hide();
    }
  } catch (error) {
    console.warn('⚠️ [ManagedRuntime] Failed to hide managed app shell:', error);
  }
  logMacDockState(`managed-start-hidden:${reason}`);
};

const applyDemoModeWindowHiddenState = (window: any): void => {
  if (!window || window.isDestroyed?.()) {
    return;
  }
  try {
    if (typeof window.setSkipTaskbar === 'function') {
      window.setSkipTaskbar(true);
    }
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to hide window from task switcher:', error);
  }
  try {
    if (typeof window.hide === 'function') {
      window.hide();
    }
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to hide window:', error);
  }
};

const applyDemoModeWindowVisibleState = (window: any, options?: { focus?: boolean }): void => {
  if (!window || window.isDestroyed?.()) {
    return;
  }
  try {
    if (typeof window.setSkipTaskbar === 'function') {
      window.setSkipTaskbar(false);
    }
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to restore window task-switcher state:', error);
  }
  try {
    if (typeof window.isMinimized === 'function' && window.isMinimized()) {
      window.restore();
    }
    if (options?.focus) {
      window.show();
      window.focus();
      return;
    }
    if (typeof window.showInactive === 'function') {
      window.showInactive();
    } else {
      window.show();
    }
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to reveal window:', error);
  }
};

const unregisterMacDemoModeEscapeShortcut = (): void => {
  if (!globalShortcut || !macDemoModeEscapeShortcutRegistered) {
    return;
  }
  try {
    globalShortcut.unregister('Escape');
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to unregister Escape shortcut:', error);
  }
  macDemoModeEscapeShortcutRegistered = false;
};

const restoreFromMacDemoMode = async (): Promise<{
  success: boolean;
  hidden: boolean;
  error?: string;
}> => {
  if (!isMacDemoModeSupported()) {
    return { success: true, hidden: false };
  }

  macDemoModeActive = false;
  resetEscapeSequence();
  unregisterMacDemoModeEscapeShortcut();

  if (isTrayOnlyDesktop()) {
    macDemoModeVisibleWindowIds.clear();
    return { success: true, hidden: false };
  }

  try {
    if (typeof (app as any).setActivationPolicy === 'function') {
      (app as any).setActivationPolicy('regular');
    }
    if (app.dock && typeof app.dock.show === 'function') {
      app.dock.show();
    }
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to restore Dock visibility:', error);
  }

  const windows = BrowserWindow.getAllWindows().filter((window: any) => !window.isDestroyed());
  const visibleWindowIds = new Set(macDemoModeVisibleWindowIds);
  macDemoModeVisibleWindowIds = new Set<number>();

  for (const window of windows) {
    try {
      if (typeof window.setSkipTaskbar === 'function') {
        window.setSkipTaskbar(false);
      }
    } catch {
      // Best effort.
    }
  }

  let restoredAnyWindow = false;
  for (const window of windows) {
    const shouldShow =
      visibleWindowIds.size === 0 ? window === mainWindow : visibleWindowIds.has(window.id);
    if (!shouldShow) {
      continue;
    }
    applyDemoModeWindowVisibleState(window, { focus: window === mainWindow && !restoredAnyWindow });
    restoredAnyWindow = true;
  }

  if (!restoredAnyWindow && mainWindow && !mainWindow.isDestroyed()) {
    applyDemoModeWindowVisibleState(mainWindow, { focus: true });
    restoredAnyWindow = true;
  }

  if (!restoredAnyWindow && !isMCPOnly) {
    try {
      await createWindow({ mode: 'local' });
      restoredAnyWindow = true;
    } catch (error) {
      return {
        success: false,
        hidden: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  try {
    if (typeof app.focus === 'function') {
      app.focus({ steal: true });
    }
  } catch {
    // Best effort.
  }

  logMacDockState('demo-mode:restore');
  return { success: true, hidden: false };
};

const trackMacDemoModeEscapeSequence = (): void => {
  if (!isMacDemoModeHidden()) {
    return;
  }
  if (registerEscapeSequencePress()) {
    resetEscapeSequence();
    void restoreFromMacDemoMode();
  }
};

const ensureMacDemoModeEscapeShortcutRegistered = (): boolean => {
  if (!globalShortcut) {
    return false;
  }
  if (macDemoModeEscapeShortcutRegistered) {
    return true;
  }
  try {
    const registered = globalShortcut.register('Escape', () => {
      trackMacDemoModeEscapeSequence();
    });
    macDemoModeEscapeShortcutRegistered = registered;
    return registered;
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to register Escape shortcut:', error);
    return false;
  }
};

const enterMacDemoMode = async (): Promise<{
  success: boolean;
  hidden: boolean;
  error?: string;
}> => {
  if (!isMacDemoModeSupported()) {
    return { success: true, hidden: false };
  }
  if (macDemoModeActive) {
    return { success: true, hidden: true };
  }
  if (!ensureMacDemoModeEscapeShortcutRegistered()) {
    return {
      success: false,
      hidden: false,
      error: 'Failed to register the Escape restore shortcut for Demo Mode.',
    };
  }

  resetEscapeSequence();
  macDemoModeVisibleWindowIds = new Set(
    BrowserWindow.getAllWindows()
      .filter((window: any) => !window.isDestroyed() && window.isVisible())
      .map((window: any) => window.id)
  );
  macDemoModeActive = true;

  for (const window of BrowserWindow.getAllWindows()) {
    applyDemoModeWindowHiddenState(window);
  }

  try {
    if (typeof app.hide === 'function') {
      app.hide();
    }
    if (typeof (app as any).setActivationPolicy === 'function') {
      (app as any).setActivationPolicy('accessory');
    }
    if (app.dock && typeof app.dock.hide === 'function') {
      app.dock.hide();
    }
  } catch (error) {
    console.warn('⚠️ [DemoMode] Failed to hide app shell:', error);
  }

  logMacDockState('demo-mode:enter');
  return { success: true, hidden: true };
};

const resolveMacDemoModeEnabled = async (overrides?: {
  developerModeEnabled?: boolean;
  demoModeEnabled?: boolean;
}): Promise<boolean> => {
  if (!isMacDemoModeSupported()) {
    return false;
  }

  let developerModeEnabled = overrides?.developerModeEnabled;
  let demoModeEnabled = overrides?.demoModeEnabled;

  if (typeof developerModeEnabled !== 'boolean' || typeof demoModeEnabled !== 'boolean') {
    try {
      const systemSettingsService = container.resolve(SystemSettingsService);
      const settings = await systemSettingsService.getSettings();
      if (typeof developerModeEnabled !== 'boolean') {
        developerModeEnabled = settings.developerModeEnabled === true;
      }
      if (typeof demoModeEnabled !== 'boolean') {
        demoModeEnabled = settings.demoModeEnabled === true;
      }
    } catch (error) {
      console.warn('⚠️ [DemoMode] Failed to resolve demo mode settings:', error);
      return false;
    }
  }

  return developerModeEnabled === true && demoModeEnabled === true;
};

const syncMacDemoMode = async (overrides?: {
  developerModeEnabled?: boolean;
  demoModeEnabled?: boolean;
}): Promise<{ success: boolean; hidden: boolean; enabled: boolean; error?: string }> => {
  const enabled = await resolveMacDemoModeEnabled(overrides);

  const shouldRestoreFromDemoMode = macDemoModeEnabled || macDemoModeActive;

  if (!enabled) {
    macDemoModeEnabled = false;
    if (!shouldRestoreFromDemoMode) {
      return { success: true, hidden: false, enabled: false };
    }
    const restoreResult = await restoreFromMacDemoMode();
    return { ...restoreResult, enabled: false };
  }

  const enterResult = await enterMacDemoMode();
  macDemoModeEnabled = enabled && enterResult.success;
  return { ...enterResult, enabled: macDemoModeEnabled };
};

const STARTUP_DEMO_MODE_TIMEOUT_MS = 2000;

const syncMacDemoModeForStartup = async (): Promise<{
  success: boolean;
  hidden: boolean;
  enabled: boolean;
  error?: string;
}> => {
  appendStartupProfile('demoModeSync_start');
  const timeoutResult = await Promise.race([
    syncMacDemoMode(),
    new Promise<{ success: boolean; hidden: boolean; enabled: boolean; error: string }>(resolve => {
      setTimeout(() => {
        resolve({
          success: false,
          hidden: false,
          enabled: false,
          error: `Startup demo mode sync timed out after ${STARTUP_DEMO_MODE_TIMEOUT_MS}ms`,
        });
      }, STARTUP_DEMO_MODE_TIMEOUT_MS);
    }),
  ]);
  appendStartupProfile('demoModeSync_end', {
    success: timeoutResult.success,
    hidden: timeoutResult.hidden,
    enabled: timeoutResult.enabled,
    timedOut:
      timeoutResult.error ===
      `Startup demo mode sync timed out after ${STARTUP_DEMO_MODE_TIMEOUT_MS}ms`,
  });
  return timeoutResult;
};

const trackEscapeForceQuitSequence = (input: any): void => {
  const inputType = String(input?.type ?? '').toLowerCase();
  if (inputType !== 'keydown') {
    return;
  }
  const key = String(input?.key ?? '').toLowerCase();
  if (key !== 'escape' || Boolean(input?.isAutoRepeat)) {
    return;
  }
  if (registerEscapeSequencePress()) {
    resetEscapeSequence();
    forceQuitAglitAiFromEscape();
  }
};

const scheduleTrayMenuRefresh = () => {
  if (trayMenuUpdateTimer) {
    clearTimeout(trayMenuUpdateTimer);
    trayMenuUpdateTimer = null;
  }
  trayMenuUpdateTimer = setTimeout(() => {
    void refreshStatusTrayMenu();
  }, TRAY_REFRESH_INTERVAL_MS);
};

const getTrayEnvironment = () => desktopEnvironment?.environment ?? (isDevModeEarly() ? 'dev' : null);

let computerUseTrayRefresh: Promise<void> | undefined;
let browserWarningTray: typeof statusTray;
let changingTrayAccess = false;

function updateBrowserWarning(tray: typeof statusTray, disconnected?: boolean) {
  const warn = disconnected !== false;
  if (warn === (browserWarningTray === tray)) return;
  const image = warn ? browserWarningIcon() : getTrayIconImage();
  if (!image) return;
  tray.setImage(image);
  browserWarningTray = warn ? tray : null;
  console.warn('[Tray] Chrome extension warning:', disconnected === undefined ? 'status unavailable' : warn ? 'disconnected' : 'cleared');
}

const refreshComputerUseTrayMenu = () => {
  if (computerUseTrayRefresh) return computerUseTrayRefresh;
  const tray = statusTray;
  const environment = getTrayEnvironment();
  const control = (body: Record<string, string>) => executeComputerUseControl({
    method: 'POST', path: COMPUTER_USE_CONTROL_PATH, body,
  }, new AbortController().signal);
  const run = (action: () => Promise<unknown>, errorMessage: string) => {
    void action().catch(() => showTrayNotification('Aglit', errorMessage));
  };

  computerUseTrayRefresh = (async () => {
    if (miniComputerCliRuntime) {
      // Guests have their own account, update and shutdown controls on the host.
      const { connected } = await getComputerUseBrowserStatus();
      if (statusTray !== tray) return;
      const label = connected ? 'Chrome extension connected' : 'Chrome extension disconnected';
      updateBrowserWarning(tray, !connected);
      tray.setToolTip('Aglit Mini Computer — ' + label);
      const items: Electron.MenuItemConstructorOptions[] = [{ label, enabled: false }];
      if (!connected) items.push({ label: 'Run aglit browser setup in this VM', enabled: false });
      tray.setContextMenu(Menu.buildFromTemplate(items));
      return;
    }
    const state = await readComputerUseTrayState?.().catch(error => {
      console.warn('[Tray] Could not read Computer Use tray state:', error);
      return undefined;
    });
    if (statusTray !== tray) return;
    const actions = {
      openConsole: () => run(() => control({ action: 'open-web', environment: environment ?? 'production' }),
        'Could not open Console. Check your sign-in and Anywhere Access settings.'),
      signIn: () => run(async () => {
        const result = await control({ action: 'login' }) as { opened?: boolean };
        if (result.opened === false) throw new Error('Sign-in browser did not open');
      }, 'Could not start sign-in. Run aglit init to choose a sign-in method.'),
      repairControls: () => run(() => openComputerUseSetupTerminal(environment ?? 'production', true),
        'Could not open control repair in Terminal. Run init --repair with the CLI for this installation.'),
      finishSetup: () => run(() => openComputerUseSetupTerminal(environment ?? 'production'),
        'Could not open setup in Terminal. Run aglit init for this installation.'),
      setLocalPreference: (setting: 'remote-control' | 'project-sync', enabled: boolean) => run(async () => {
        if (changingTrayAccess) return;
        changingTrayAccess = true;
        try {
          configureComputerUseTray(tray, environment, actions, state, true);
          await control(setting === 'project-sync'
            ? { action: 'project-sync', enabled: String(enabled) }
            : { action: enabled ? 'enable' : 'disable' });
        } finally {
          changingTrayAccess = false;
          await computerUseTrayRefresh;
          await refreshStatusTrayMenu();
        }
      }, 'Could not change this setting. Check local approval and sign-in.'),
      restartForUpdate: () => run(async () => {
        const result = await control({ action: 'update-prepare' }) as { busy?: boolean; busyReason?: string };
        if (result.busy) showTrayNotification('Aglit', `The update waits for ${result.busyReason || 'running work'}.`);
      }, 'Could not restart for the update.'),
      quit: () => app.quit(),
    };
    updateBrowserWarning(tray, state?.browserDisconnected);
    configureComputerUseTray(tray, environment, actions, state, changingTrayAccess);
  })().catch(error => {
    console.warn('[Tray] Could not build the Computer Use tray menu:', error);
  }).finally(() => {
    computerUseTrayRefresh = undefined;
    if (statusTray) scheduleTrayMenuRefresh();
  });
  return computerUseTrayRefresh;
};

const refreshStatusTrayMenu = async (): Promise<void> => {
  if (!statusTray || !Menu) {
    return;
  }

  if (isComputerUse() || miniComputerCliRuntime) {
    await refreshComputerUseTrayMenu();
    return;
  }

  if (isTrayOnlyDesktop()) {
    setDesktopTrayIdentity(statusTray, getTrayEnvironment());
    statusTray.setContextMenu(Menu.buildFromTemplate([{ label: 'Console', click: () => {
      const consoleProcess = spawn('aglit-dev', ['console'], {
        env: {
          ...process.env,
          AGLIT_CLI_ENVIRONMENT: 'dev',
          PATH: [path.join(os.homedir(), '.local', 'bin'), process.env.PATH].filter(Boolean).join(path.delimiter),
        },
        shell: process.platform === 'win32',
        stdio: 'ignore',
        windowsHide: true,
      });
      const onError = () => showTrayNotification('Aglit', 'Could not open Console. Check aglit-dev console and try again.');
      consoleProcess.once('error', onError);
      consoleProcess.once('exit', code => { if (code !== 0) onError(); });
    } }]));
    return;
  }
  const activeSessions = getActiveSessionsForTray();
  const visibleAgents = await getVisibleAgentsForTray();
  const template: any[] = [];

  template.push({
    label: 'New Text Chat',
    submenu:
      visibleAgents.length > 0
        ? visibleAgents.map(agent => ({
            label: agent.name,
            click: () => {
              void openNewChatFromTray(agent, 'text');
            },
          }))
        : [{ label: 'No visible agents', enabled: false }],
  });

  template.push({
    label: 'New Voice Chat',
    submenu:
      visibleAgents.length > 0
        ? visibleAgents.map(agent => ({
            label: agent.name,
            click: () => {
              void openNewChatFromTray(agent, 'voice');
            },
          }))
        : [{ label: 'No visible agents', enabled: false }],
  });

  template.push({ type: 'separator' });

  if (activeSessions.length === 0) {
    template.push({ label: 'No active sessions', enabled: false });
  } else {
    activeSessions.slice(0, MAX_TRAY_SESSION_MENU_ITEMS).forEach((session, index) => {
      const canOpenSession =
        typeof session.sessionId === 'string' && session.sessionId.trim().length > 0;
      template.push({
        label: buildTraySessionLabel(session, index),
        enabled: canOpenSession,
        click: canOpenSession
          ? () => {
              void openActiveSessionFromTray(session);
            }
          : undefined,
      });
    });
    if (activeSessions.length > MAX_TRAY_SESSION_MENU_ITEMS) {
      template.push({
        label: `+${activeSessions.length - MAX_TRAY_SESSION_MENU_ITEMS} more sessions`,
        enabled: false,
      });
    }
  }

  template.push({ type: 'separator' });

  template.push({
    label: emergencyKillSwitchInFlight
      ? 'Activating emergency kill switch...'
      : 'Emergency Kill Switch',
    enabled: !emergencyKillSwitchInFlight,
    click: () => {
      void activateEmergencyKillSwitchFromTray();
    },
  });

  template.push({ type: 'separator' });

  template.push({
    label: isMacDemoModeHidden() ? 'Demo Mode active. Press Escape 10x to reveal' : 'Show Aglit',
    enabled: !isMacDemoModeHidden(),
    click: () => {
      // Show dock icon if hidden
      if (!isMacDemoModeHidden() && app.dock && typeof app.dock.show === 'function') {
        app.dock.show();
      }
      focusMainApplicationWindow();
    },
  });

  template.push({ type: 'separator' });
  template.push({
    label: 'Quit Aglit',
    click: () => {
      app?.quit?.();
    },
  });

  try {
    const menu = Menu.buildFromTemplate(template);
    statusTray.setContextMenu(menu);
  } catch (error) {
    console.warn('⚠️ [Tray] Failed to build tray menu:', error);
  } finally {
    scheduleTrayMenuRefresh();
  }
};

const destroyStatusTray = () => {
  if (trayMenuUpdateTimer) {
    clearTimeout(trayMenuUpdateTimer);
    trayMenuUpdateTimer = null;
  }
  if (statusTray) {
    try {
      statusTray.destroy();
    } catch (error) {
      console.warn('⚠️ [Tray] Failed to destroy status tray:', error);
    }
    statusTray = null;
  }
};

const activateEmergencyKillSwitchFromTray = async (): Promise<void> => {
  if (emergencyKillSwitchInFlight) {
    return;
  }
  emergencyKillSwitchInFlight = true;
  await refreshStatusTrayMenu();

  try {
    showTrayNotification('Aglit', 'Activating Emergency Kill Switch...');
    const fetch = await getFetch();
    const port = getServerPortNumber();
    const response = await fetch(`http://localhost:${port}/system/emergency-kill-switch`, {
      method: 'POST',
      headers: getLocalSdkAuthorizationHeaders(),
    });
    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}${errorBody ? ` - ${errorBody}` : ''}`);
    }

    const payload = (await response.json()) as { success?: boolean; error?: string };
    if (payload.success !== true) {
      throw new Error(payload?.error || 'Emergency kill switch failed');
    }
  } catch (error) {
    console.error('❌ [Tray] Failed to activate emergency kill switch from tray:', error);
    showTrayNotification('Aglit', 'Emergency Kill Switch failed. Check logs for details.');
  } finally {
    emergencyKillSwitchInFlight = false;
    await refreshStatusTrayMenu();
  }
};

const initializeStatusTray = async (): Promise<void> => {
  if ((process.platform !== 'darwin' && process.platform !== 'win32') || !Tray) {
    return;
  }
  if (statusTray) {
    await refreshStatusTrayMenu();
    return;
  }

  const trayIcon = getTrayIconImage();
  if (!trayIcon) {
    console.warn('⚠️ [Tray] Tray icon unavailable. Skipping status tray creation.');
    return;
  }

  statusTray = new Tray(trayIcon);
  setDesktopTrayIdentity(statusTray, getTrayEnvironment(), ' — Manage running sessions');
  if (typeof statusTray.setIgnoreDoubleClickEvents === 'function') {
    statusTray.setIgnoreDoubleClickEvents(true);
  }

  if (typeof statusTray.on === 'function') {
    statusTray.on('click', () => {
      if (typeof statusTray.popUpContextMenu === 'function') {
        statusTray.popUpContextMenu();
      } else {
        focusMainApplicationWindow();
      }
    });
  }

  await refreshStatusTrayMenu();
};

const activeProviderInvocationStreams = new Map<
  string,
  {
    abort: () => void;
    cleanup: () => void;
    webContentsId?: number;
  }
>();
const providerInvocationDestroyHandlers = new WeakSet<WebContents>();

const ensureProviderInvocationDestroyHandler = (webContents: WebContents | undefined): void => {
  if (!webContents || providerInvocationDestroyHandlers.has(webContents)) {
    return;
  }
  providerInvocationDestroyHandlers.add(webContents);
  const webContentsId = webContents.id;
  webContents.once('destroyed', () => {
    for (const stream of activeProviderInvocationStreams.values()) {
      if (stream.webContentsId === webContentsId) {
        stream.abort();
      }
    }
  });
};

type SetupPermissionKind =
  | 'screen-recording'
  | 'system-audio'
  | 'accessibility'
  | 'photos'
  | 'camera'
  | 'microphone'
  | 'apple-events'
  | 'local-network'
  | 'bluetooth'
  | 'files-and-folders'
  | 'network-volumes'
  | 'removable-volumes';

type SetupPermissionStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

const SETUP_PERMISSION_KINDS: readonly SetupPermissionKind[] = [
  'screen-recording',
  'system-audio',
  'accessibility',
  'photos',
  'camera',
  'microphone',
  'apple-events',
  'local-network',
  'bluetooth',
  'files-and-folders',
  'network-volumes',
  'removable-volumes',
];

const SETUP_PERMISSION_PRIVACY_ANCHORS: Partial<Record<SetupPermissionKind, string>> = {
  'screen-recording': 'Privacy_ScreenCapture',
  'system-audio': 'Privacy_ScreenCapture',
  accessibility: 'Privacy_Accessibility',
  photos: 'Privacy_Photos',
  camera: 'Privacy_Camera',
  microphone: 'Privacy_Microphone',
  'apple-events': 'Privacy_Automation',
  'local-network': 'Privacy_LocalNetwork',
  bluetooth: 'Privacy_Bluetooth',
  'files-and-folders': 'Privacy_FilesAndFolders',
  'network-volumes': 'Privacy_NetworkVolumes',
  'removable-volumes': 'Privacy_RemovableVolumes',
};

const normalizeSetupPermissionStatus = (
  value: unknown,
  fallback: SetupPermissionStatus = 'unknown'
): SetupPermissionStatus => {
  if (
    value === 'not-determined' ||
    value === 'granted' ||
    value === 'denied' ||
    value === 'restricted' ||
    value === 'unknown'
  ) {
    return value;
  }
  return fallback;
};

const getMediaPermissionStatus = (mediaType: 'camera' | 'microphone'): SetupPermissionStatus => {
  try {
    if (typeof systemPreferences?.getMediaAccessStatus !== 'function') {
      return 'unknown';
    }
    return normalizeSetupPermissionStatus(systemPreferences.getMediaAccessStatus(mediaType));
  } catch (error) {
    console.warn(`⚠️ [Permissions] Failed to get ${mediaType} permission status:`, error);
    return 'unknown';
  }
};

const getPhotosLibraryPermissionStatus = async (): Promise<SetupPermissionStatus> => {
  if (process.platform !== 'darwin') {
    return 'unknown';
  }

  try {
    return normalizeSetupPermissionStatus(await PermissionManager.getPhotosLibraryStatus());
  } catch (error) {
    console.warn('⚠️ [Permissions] Failed to get Photos library permission status:', error);
    return 'unknown';
  }
};

const getDesktopFolderPermissionStatus = async (): Promise<SetupPermissionStatus> => {
  if (process.platform !== 'darwin') {
    return 'unknown';
  }

  const desktopPath = path.join(os.homedir(), 'Desktop');
  try {
    await fs.promises.access(desktopPath, fs.constants.F_OK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') {
      return 'unknown';
    }
    if (code === 'EPERM' || code === 'EACCES') {
      return 'denied';
    }
    return 'unknown';
  }

  try {
    await fs.promises.access(desktopPath, fs.constants.R_OK);
    return 'granted';
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EPERM' || code === 'EACCES') {
      return 'denied';
    }
    return 'not-determined';
  }
};

const openSetupPermissionSettings = async (permission: SetupPermissionKind): Promise<boolean> => {
  if (permission === 'screen-recording') {
    const { shell } = require('electron');
    return PermissionManager.openScreenRecordingSettings(shell);
  }
  if (permission === 'accessibility') {
    const { shell } = require('electron');
    return PermissionManager.openAccessibilitySettings(shell);
  }

  const anchor = SETUP_PERMISSION_PRIVACY_ANCHORS[permission];
  if (!anchor) {
    return false;
  }

  try {
    const { shell } = require('electron');
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
    return true;
  } catch (error) {
    console.warn(`⚠️ [Permissions] Failed to open settings for ${permission}:`, error);
    return false;
  }
};

const getMacOSSetupPermissionStatus = async (): Promise<{
  supported: boolean;
  screenRecording: SetupPermissionStatus;
  accessibility: SetupPermissionStatus;
  photos: SetupPermissionStatus;
  camera: SetupPermissionStatus;
  microphone: SetupPermissionStatus;
  appleEvents: SetupPermissionStatus;
  localNetwork: SetupPermissionStatus;
  bluetooth: SetupPermissionStatus;
  filesAndFolders: SetupPermissionStatus;
  networkVolumes: SetupPermissionStatus;
  removableVolumes: SetupPermissionStatus;
}> => {
  const supported = process.platform === 'darwin' && Boolean(systemPreferences);
  if (!supported) {
    return {
      supported: false,
      screenRecording: 'unknown',
      accessibility: 'unknown',
      photos: 'unknown',
      camera: 'unknown',
      microphone: 'unknown',
      appleEvents: 'unknown',
      localNetwork: 'unknown',
      bluetooth: 'unknown',
      filesAndFolders: 'unknown',
      networkVolumes: 'unknown',
      removableVolumes: 'unknown',
    };
  }

  return {
    supported: true,
    screenRecording: normalizeSetupPermissionStatus(
      PermissionManager.getScreenRecordingStatus(systemPreferences)
    ),
    accessibility: normalizeSetupPermissionStatus(
      await PermissionManager.checkAccessibilityStatus()
    ),
    photos: normalizeSetupPermissionStatus(await getPhotosLibraryPermissionStatus()),
    camera: getMediaPermissionStatus('camera'),
    microphone: getMediaPermissionStatus('microphone'),
    appleEvents: 'not-determined',
    localNetwork: 'not-determined',
    bluetooth: 'not-determined',
    filesAndFolders: normalizeSetupPermissionStatus(await getDesktopFolderPermissionStatus()),
    networkVolumes: 'not-determined',
    removableVolumes: 'not-determined',
  };
};

const requestMacOSSetupPermission = async (
  permission: SetupPermissionKind
): Promise<{
  supported: boolean;
  permission: SetupPermissionKind;
  granted: boolean;
  openedSettings: boolean;
  status: SetupPermissionStatus;
  error?: string;
}> => {
  const supported = process.platform === 'darwin' && Boolean(systemPreferences);
  if (!supported) {
    return {
      supported: false,
      permission,
      granted: false,
      openedSettings: false,
      status: 'unknown',
      error: 'macOS permissions are only available in the desktop app on macOS.',
    };
  }

  try {
    if (permission === 'system-audio') {
      // Screen Recording does not prove the separate CoreAudio Tap grant.
      // The capture request owns the OS prompt; denied audio needs this pane.
      return {
        supported: true,
        permission,
        granted: false,
        openedSettings: await openSetupPermissionSettings(permission),
        status: 'unknown',
      };
    }
    if (permission === 'screen-recording') {
      const initialStatus = PermissionManager.getScreenRecordingStatus(systemPreferences);
      if (initialStatus === 'granted') {
        return {
          supported: true,
          permission,
          granted: true,
          openedSettings: false,
          status: initialStatus,
        };
      }

      const requestResult =
        await PermissionManager.requestScreenRecordingPermission(systemPreferences, electronDesktopCapturer);
      let nextStatus = PermissionManager.getScreenRecordingStatus(systemPreferences);
      let openedSettings = false;

      if (!requestResult.granted) {
        const { shell } = require('electron');
        openedSettings = await PermissionManager.openScreenRecordingSettings(shell);
        nextStatus = PermissionManager.getScreenRecordingStatus(systemPreferences);
      }

      return {
        supported: true,
        permission,
        granted: nextStatus === 'granted',
        openedSettings,
        status: normalizeSetupPermissionStatus(nextStatus),
        ...(requestResult.error ? { error: requestResult.error } : {}),
      };
    }

    if (permission === 'accessibility') {
      const initialStatus = normalizeSetupPermissionStatus(
        await PermissionManager.checkAccessibilityStatus()
      );
      if (initialStatus === 'granted') {
        return {
          supported: true,
          permission,
          granted: true,
          openedSettings: false,
          status: initialStatus,
        };
      }

      // Register the actual Electron application and show the native consent
      // prompt before falling back to the pane for a previously denied grant.
      systemPreferences.isTrustedAccessibilityClient(true);
      const openedSettings = await openSetupPermissionSettings(permission);
      const nextStatus = normalizeSetupPermissionStatus(
        await PermissionManager.checkAccessibilityStatus()
      );

      return {
        supported: true,
        permission,
        granted: nextStatus === 'granted',
        openedSettings,
        status: nextStatus,
      };
    }

    if (permission === 'photos') {
      const initialStatus = normalizeSetupPermissionStatus(
        await getPhotosLibraryPermissionStatus()
      );
      if (initialStatus === 'granted') {
        return {
          supported: true,
          permission,
          granted: true,
          openedSettings: false,
          status: initialStatus,
        };
      }

      let requestError: string | undefined;
      const photosCandidates = [
        path.join(os.homedir(), 'Pictures', 'Photos Library.photoslibrary'),
        path.join(os.homedir(), 'Pictures', 'Photos Library.photoslibrary', 'originals'),
        path.join(os.homedir(), 'Pictures', 'Photos Library.photoslibrary', 'scopes'),
        path.join(
          os.homedir(),
          'Pictures',
          'Photos Library.photoslibrary',
          'resources',
          'derivatives',
          'masters'
        ),
      ];
      for (const candidate of photosCandidates) {
        try {
          await fs.promises.readdir(candidate);
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code;
          if (code && code !== 'ENOENT') {
            requestError = error instanceof Error ? error.message : String(error);
          }
        }
      }

      let nextStatus = normalizeSetupPermissionStatus(await getPhotosLibraryPermissionStatus());
      let openedSettings = false;
      if (nextStatus !== 'granted') {
        openedSettings = await openSetupPermissionSettings(permission);
        nextStatus = normalizeSetupPermissionStatus(await getPhotosLibraryPermissionStatus());
      }

      return {
        supported: true,
        permission,
        granted: nextStatus === 'granted',
        openedSettings,
        status: nextStatus,
        ...(requestError ? { error: requestError } : {}),
      };
    }

    if (permission === 'files-and-folders') {
      const desktopPath = path.join(os.homedir(), 'Desktop');
      const initialStatus = normalizeSetupPermissionStatus(
        await getDesktopFolderPermissionStatus()
      );
      if (initialStatus === 'granted') {
        return {
          supported: true,
          permission,
          granted: true,
          openedSettings: false,
          status: initialStatus,
        };
      }

      let requestError: string | undefined;
      try {
        // Trigger Desktop folder TCC prompt on first access for packaged macOS app.
        await fs.promises.readdir(desktopPath);
      } catch (error) {
        requestError = error instanceof Error ? error.message : String(error);
      }

      let nextStatus = normalizeSetupPermissionStatus(await getDesktopFolderPermissionStatus());
      let openedSettings = false;
      if (nextStatus !== 'granted') {
        openedSettings = await openSetupPermissionSettings(permission);
        nextStatus = normalizeSetupPermissionStatus(await getDesktopFolderPermissionStatus());
      }

      return {
        supported: true,
        permission,
        granted: nextStatus === 'granted',
        openedSettings,
        status: nextStatus,
        ...(requestError ? { error: requestError } : {}),
      };
    }

    if (permission === 'camera' || permission === 'microphone') {
      const mediaType = permission;
      const initialStatus = getMediaPermissionStatus(mediaType);
      if (initialStatus === 'granted') {
        return {
          supported: true,
          permission,
          granted: true,
          openedSettings: false,
          status: initialStatus,
        };
      }

      let requestError: string | undefined;
      if (typeof systemPreferences?.askForMediaAccess === 'function') {
        try {
          await systemPreferences.askForMediaAccess(mediaType);
        } catch (error) {
          requestError = error instanceof Error ? error.message : String(error);
        }
      }

      let nextStatus = getMediaPermissionStatus(mediaType);
      let openedSettings = false;
      if (nextStatus !== 'granted') {
        openedSettings = await openSetupPermissionSettings(permission);
        nextStatus = getMediaPermissionStatus(mediaType);
      }

      return {
        supported: true,
        permission,
        granted: nextStatus === 'granted',
        openedSettings,
        status: nextStatus,
        ...(requestError ? { error: requestError } : {}),
      };
    }

    const openedSettings = await openSetupPermissionSettings(permission);

    return {
      supported: true,
      permission,
      granted: false,
      openedSettings,
      status: 'not-determined',
      ...(!openedSettings
        ? {
            error:
              'Unable to open this permission pane automatically. Open System Settings > Privacy & Security manually.',
          }
        : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      supported: true,
      permission,
      granted: false,
      openedSettings: false,
      status: 'unknown',
      error: message,
    };
  }
};

const requestStartupMacOSPermissions = async (): Promise<void> => {
  console.log(
    '[Startup][Permissions] Skipping all startup permission prompts (strict lazy tool-triggered mode).'
  );
  appendStartupProfile('startup_permissions_skipped', {
    reason: 'strict_lazy_tool_triggered_mode',
  });
};

/**
 * Register app-level IPC handlers (version, focus, quit).
 * These are mode-agnostic and should be registered for all app modes.
 */
let localGuestWindow: any = null;
let customerGuestAuthority: import('./customer-mac-guest-provisioning').CustomerGuestAuthority | undefined;
let customerTartResolver: (() => Promise<string>) | undefined;
let openCustomerGuest: ((options: LocalMacGuestOptions) => Promise<unknown>) | undefined;
const localMacGuest = new LocalMacGuestController(status => {
  BrowserWindow.getAllWindows().forEach((window: any) => {
    if (window !== localGuestWindow && !window.isDestroyed()) {
      window.webContents.send('vm-execution:status-changed', status);
    }
  });
}, { resolve: async options => {
  if (!customerGuestAuthority) throw new Error('Complete native customer VM enrollment first');
  return customerGuestAuthority.resolve(options);
} }, async () => {
  if (!customerTartResolver) throw new Error('Verified native Tart installation required');
  return customerTartResolver();
});

const registerAppLevelIpcHandlers = () => {
  const assertHostRenderer = (event: IpcMainInvokeEvent): void => {
    if (
      !mainWindow ||
      event.sender.isDestroyed() ||
      !canControlLocalMacGuest({
        senderIsMainWindow: event.sender === mainWindow.webContents,
        frameIsMainFrame:
          Boolean(event.senderFrame) && event.senderFrame === mainWindow.webContents.mainFrame,
        frameUrl: event.senderFrame?.url || '',
        currentUrl: mainWindow.webContents.getURL(),
        apiPort: Number(process.env.SERVER_PORT || 49117),
        devPort: isDev ? Number(process.env.VITE_DESKTOP_APP_PORT || 5174) : undefined,
      })
    ) {
      throw new Error('Guest control is restricted to the local host window');
    }
  };
  ipcMain.removeHandler('vm-execution:status');
  ipcMain.handle('vm-execution:status', (event: IpcMainInvokeEvent) => {
    assertHostRenderer(event);
    return localMacGuest.getStatus();
  });
  ipcMain.removeHandler('vm-execution:switch');
  ipcMain.handle('vm-execution:switch', async (event: IpcMainInvokeEvent, input: unknown) => {
    assertHostRenderer(event);
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('Invalid guest action');
    const request = input as Record<string, unknown>;
    if (Object.keys(request).some(key => !['mode', 'guest', 'vmId'].includes(key)))
      throw new Error('Unknown guest action');
    if (request.mode === 'local') {
      if (
        request.guest !== undefined ||
        (request.vmId !== undefined && typeof request.vmId !== 'string')
      )
        throw new Error('Invalid stop request');
      const status = await localMacGuest.stop(
        typeof request.vmId === 'string' ? request.vmId : undefined
      );
      const window = localGuestWindow;
      localGuestWindow = null;
      window?.close();
      return { success: true, ...status };
    }
    if (request.mode !== 'remote') throw new Error('Invalid guest mode');
    if (request.vmId !== undefined) throw new Error('Use guest settings for the VM name');
    if (!openCustomerGuest) throw new Error('Customer guest window unavailable');
    return openCustomerGuest(request.guest as LocalMacGuestOptions);
  });
  openCustomerGuest = async options => {
    const { status, url, token } = await localMacGuest.start(options);
    const guestOrigin = new URL(url).origin;
    const window = new BrowserWindow({
      title: 'Aglit Mini Computer — Local Guest',
      width: 1280,
      height: 800,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        partition: `local-guest-${Date.now()}`,
      },
    });
    localGuestWindow = window;
    const allowedUrl = (target: string): boolean => {
      try {
        return new URL(target).origin === guestOrigin;
      } catch {
        return false;
      }
    };
    window.webContents.session.webRequest.onBeforeSendHeaders(
      (
        details: { url: string; requestHeaders: Record<string, string> },
        callback: (result: { requestHeaders: Record<string, string> }) => void
      ) => {
        callback({
          requestHeaders: allowedUrl(details.url)
            ? { ...details.requestHeaders, 'x-aglit-local-guest-token': token }
            : details.requestHeaders,
        });
      }
    );
    window.webContents.on('will-navigate', (event: Event, target: string) => {
      if (!allowedUrl(target)) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.on('closed', () => {
      if (localGuestWindow === window) {
        localGuestWindow = null;
        void localMacGuest.stop();
      }
    });
    try {
      await window.loadURL(url);
      window.showInactive();
      return { success: true, ...status };
    } catch (error) {
      window.close();
      await localMacGuest.stop();
      throw error;
    }
  };
  // Version handler
  ipcMain.removeHandler('app:get-version');
  ipcMain.handle('app:get-version', () => {
    try {
      const path = require('path');
      const packageJsonPath = path.join(__dirname, '..', '..', '..', 'package.json');
      const packageJson = require(packageJsonPath);
      console.log(`📦 App version from package.json: ${packageJson.version}`);
      return packageJson.version || app.getVersion();
    } catch (error) {
      console.warn('Failed to read version from package.json:', error);
      return app.getVersion();
    }
  });

  // Focus handler (for OAuth success page)
  ipcMain.removeHandler('app:focus');
  ipcMain.handle('app:focus', async () => {
    try {
      focusMainApplicationWindow();
      if (mainWindow) {
        // Force a z-order bump on Windows when minimized/hidden.
        if (process.platform === 'win32') {
          mainWindow.setAlwaysOnTop(true);
          mainWindow.setAlwaysOnTop(false);
        }
        console.log('✅ Main process: Successfully focused main window');
        return { success: true };
      }
      console.log('❌ Main process: No main window to focus');
      return { success: false, error: 'No main window available' };
    } catch (error) {
      console.error('❌ Main process: Failed to focus window:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  ipcMain.removeHandler('app:get-runtime-profile');
  ipcMain.handle('app:get-runtime-profile', async () => {
    try {
      const cpuCoreCount = Math.max(1, os.cpus().length);
      const rawAppMetrics: any[] =
        process.versions?.electron && typeof app.getAppMetrics === 'function'
          ? app.getAppMetrics()
          : [];

      const processMetrics = rawAppMetrics.map((metric: any) => {
        const cpuPercentRaw =
          typeof metric.cpu?.percentCPUUsage === 'number' ? metric.cpu.percentCPUUsage : 0;
        const workingSetKb =
          typeof metric.memory?.workingSetSize === 'number' ? metric.memory.workingSetSize : 0;
        return {
          pid: metric.pid,
          type: metric.type,
          cpuPercentRaw: Math.round(cpuPercentRaw * 10) / 10,
          cpuPercentNormalized: Math.round((Math.max(0, cpuPercentRaw) / cpuCoreCount) * 10) / 10,
          workingSetMB: Math.round((Math.max(0, workingSetKb) * 1024) / 1024 / 1024),
          privateMB: Math.round(
            ((typeof metric.memory?.privateBytes === 'number' ? metric.memory.privateBytes : 0) *
              1024) /
              1024 /
              1024
          ),
          creationTime: metric.creationTime,
        };
      });

      const totalCpuPercentRaw =
        Math.round(
          processMetrics.reduce((sum: number, metric: any) => sum + metric.cpuPercentRaw, 0) * 10
        ) / 10;

      const windows = BrowserWindow.getAllWindows().map((window: any) => {
        const bounds = window.getBounds();
        return {
          id: window.id,
          visible: window.isVisible(),
          focused: window.isFocused(),
          minimized: window.isMinimized(),
          destroyed: window.isDestroyed(),
          title: window.getTitle(),
          bounds,
          webContentsId: window.webContents.id,
          url: window.webContents.getURL(),
        };
      });

      const topProcesses = [...processMetrics]
        .sort((a, b) => b.cpuPercentRaw - a.cpuPercentRaw)
        .slice(0, 8);

      return {
        success: true,
        data: {
          timestamp: new Date().toISOString(),
          cpuCoreCount,
          totalCpuPercentRaw,
          totalCpuPercentNormalized: Math.round((totalCpuPercentRaw / cpuCoreCount) * 10) / 10,
          processMetrics,
          topProcesses,
          windows,
          mainProcess: {
            pid: process.pid,
            memory: process.memoryUsage(),
          },
          systemIdleSeconds:
            powerMonitor && typeof powerMonitor.getSystemIdleTime === 'function'
              ? powerMonitor.getSystemIdleTime()
              : null,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.removeHandler('app:open-settings');
  ipcMain.handle(
    'app:open-settings',
    async (_event: IpcMainInvokeEvent, args?: { tab?: string }) => {
      try {
        focusMainApplicationWindow();
        if (mainWindow) {
          if (process.platform === 'win32') {
            mainWindow.setAlwaysOnTop(true);
            mainWindow.setAlwaysOnTop(false);
          }
          mainWindow.webContents.send('app:open-settings', { tab: args?.tab });
          return { success: true };
        }
        return { success: false, error: 'No main window available' };
      } catch (error) {
        console.error('❌ Main process: Failed to open settings', error);
        return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
      }
    }
  );

  ipcMain.removeHandler('app:sync-demo-mode');
  ipcMain.handle(
    'app:sync-demo-mode',
    async (
      _event: IpcMainInvokeEvent,
      args?: { developerModeEnabled?: boolean; demoModeEnabled?: boolean }
    ) => {
      try {
        return await syncMacDemoMode(args);
      } catch (error) {
        return {
          success: false,
          hidden: isMacDemoModeHidden(),
          enabled: macDemoModeEnabled,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.removeHandler('app:macos-permissions-status');
  ipcMain.handle('app:macos-permissions-status', async () => {
    try {
      return await getMacOSSetupPermissionStatus();
    } catch (error) {
      console.warn('⚠️ [Permissions] Failed to get setup permission status:', error);
      return {
        supported: false,
        screenRecording: 'not-determined' as const,
        accessibility: 'unknown' as const,
        photos: 'unknown' as const,
        camera: 'unknown' as const,
        microphone: 'unknown' as const,
        appleEvents: 'unknown' as const,
        localNetwork: 'unknown' as const,
        bluetooth: 'unknown' as const,
        filesAndFolders: 'unknown' as const,
        networkVolumes: 'unknown' as const,
        removableVolumes: 'unknown' as const,
      };
    }
  });

  ipcMain.removeHandler('app:macos-permissions-request');
  ipcMain.handle(
    'app:macos-permissions-request',
    async (_event: IpcMainInvokeEvent, args?: { permission?: SetupPermissionKind }) => {
      const permission = args?.permission;
      if (!args || typeof args !== 'object' || Array.isArray(args) ||
          Object.keys(args).some(key => key !== 'permission') ||
          !permission || !SETUP_PERMISSION_KINDS.includes(permission)) {
        return {
          supported: process.platform === 'darwin' && Boolean(systemPreferences),
          permission: permission ?? 'screen-recording',
          granted: false,
          openedSettings: false,
          status: 'unknown',
          error: 'Unknown permission type.',
        };
      }

      return await requestMacOSSetupPermission(permission);
    }
  );

  ipcMain.removeHandler('desktop-capture:get-source-id-for-stream');
  ipcMain.removeHandler('remote-desktop:get-cursor-position');
  let lastRemoteDesktopCursorShape: string = 'default';
  let lastRemoteDesktopCursorShapeAt = 0;
  const REMOTE_DESKTOP_CURSOR_SHAPE_REFRESH_MS = 250;
  ipcMain.handle(
    'remote-desktop:get-cursor-position',
    async (_event: IpcMainInvokeEvent, payload?: { displayId?: number | null }) => {
      try {
        const point = electronScreen?.getCursorScreenPoint?.();
        if (!point || typeof point.x !== 'number' || typeof point.y !== 'number') {
          throw new Error('No cursor position returned');
        }
        const now = Date.now();
        if (now - lastRemoteDesktopCursorShapeAt >= REMOTE_DESKTOP_CURSOR_SHAPE_REFRESH_MS) {
          lastRemoteDesktopCursorShapeAt = now;
          const desktopService = container.resolve<DesktopService>(DesktopService);
          void desktopService
            .getCursorShape()
            .then(shape => {
              if (typeof shape === 'string' && shape.trim()) {
                lastRemoteDesktopCursorShape = shape;
              }
            })
            .catch(() => undefined);
        }
        const displayId =
          typeof payload?.displayId === 'number' && Number.isFinite(payload.displayId)
            ? Math.trunc(payload.displayId)
            : null;
        return {
          success: true,
          x: point.x,
          y: point.y,
          cursorShape: lastRemoteDesktopCursorShape,
          displayId,
          displayBounds: getDisplayBoundsForRemoteDesktopCursor(displayId),
          updatedAt: now,
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.handle(
    'remote-desktop:dispatch-webrtc-input',
    async (
      _event: IpcMainInvokeEvent,
      payload?: {
        employeeId?: string;
        sessionId?: string;
        streamId?: string;
        webrtcSessionId?: string;
        message?: WebRtcInputMessage;
      }
    ) => {
      const employeeId = typeof payload?.employeeId === 'string' ? payload.employeeId.trim() : '';
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      const streamId = typeof payload?.streamId === 'string' ? payload.streamId.trim() : '';
      const webrtcSessionId =
        typeof payload?.webrtcSessionId === 'string' ? payload.webrtcSessionId.trim() : '';
      if (!sessionId || !streamId || !webrtcSessionId || !payload?.message) {
        return {
          success: false,
          error: 'sessionId, streamId, webrtcSessionId, and message are required',
        };
      }
      if (
        payload.message.target.chatSessionId !== sessionId ||
        payload.message.target.streamId !== streamId ||
        payload.message.target.webrtcSessionId !== webrtcSessionId
      ) {
        return { success: false, error: 'WebRTC input target identity does not match IPC scope' };
      }
      try {
        // Input is a latency-sensitive hot path. Per-packet console output can
        // block Electron's main process, so keep it behind the explicit debug
        // flag for every input type (including type/key batches).
        const shouldLogInputDispatch = process.env.AGLIT_WEBRTC_INPUT_DEBUG === '1';
        if (shouldLogInputDispatch) {
          console.log('[remote-desktop:dispatch-webrtc-input] received', {
            sessionId,
            streamId,
            webrtcSessionId,
            employeeId: employeeId || null,
            type: payload.message.type,
            target: payload.message.target,
          });
        }
        await dispatchWebRtcInput(employeeId || null, sessionId, payload.message);
        if (shouldLogInputDispatch) {
          console.log('[remote-desktop:dispatch-webrtc-input] handled by dispatch path', {
            sessionId,
            type: payload.message.type,
          });
        }
        return { success: true };
      } catch (error) {
        console.warn('[remote-desktop:dispatch-webrtc-input] failed', {
          sessionId,
          type: payload.message.type,
          error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  const isTrustedWebRtcHost = (event: IpcMainInvokeEvent): boolean => {
      // Managed generations use their main window exclusively as the isolated
      // host. A normal product window must never acquire this credential lease.
      const hosts = [
        [remoteDesktopHostWindow, remoteDesktopHostDocumentUrl],
        [managedDesktopHostWindow, managedDesktopHostDocumentUrl],
      ] as const;
      return hosts.some(([host, documentUrl]) => Boolean(
        host && !host.isDestroyed() && documentUrl &&
        event.sender === host.webContents &&
        event.senderFrame === event.sender.mainFrame &&
        event.senderFrame?.url === documentUrl
      ));
  };
  const permitHostRelayCandidate = async (event: IpcMainInvokeEvent, sessionId: string, candidate: string) => {
    if (!isTrustedWebRtcHost(event) || !container.isRegistered('RemoteAccessService')) return;
    await container.resolve<RemoteAccessService>('RemoteAccessService')
      .permitRemoteDesktopTurnHostCandidate(sessionId, candidate);
  };

  disposeDesktopWebAuthn?.();
  disposeDesktopWebAuthn = registerDesktopWebAuthnIpc({
    ipcMain,
    userDataPath: PathManager.getUserDataPath(),
    isTrustedHost: isTrustedWebRtcHost,
    getSession: sessionId => container.resolve(RemoteDesktopWebRtcService).getSession(sessionId),
  });

  // Renderer waits are bounded; old renderers that send no waitMs answer immediately.
  const clampWebRtcWaitMs = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(value, 25_000)) : 0;
  ipcMain.removeHandler('remote-desktop:webrtc-list-pending-sessions');
  ipcMain.handle(
    'remote-desktop:webrtc-list-pending-sessions',
    async (_event: IpcMainInvokeEvent, payload?: { since?: number; waitMs?: number }) => {
      try {
        const webrtc = container.resolve(RemoteDesktopWebRtcService);
        const since =
          typeof payload?.since === 'number' && Number.isFinite(payload.since) ? payload.since : 0;
        const deadline = Date.now() + clampWebRtcWaitMs(payload?.waitMs);
        let sessions = await filterWebRtcSessionsForCurrentRuntimeGeneration(
          webrtc.listSessionsSince(since)
        );
        // Hold discovery until a session changes instead of the renderer re-asking every second.
        while (!sessions.length && Date.now() < deadline) {
          await webrtc.waitForChange(deadline - Date.now());
          sessions = await filterWebRtcSessionsForCurrentRuntimeGeneration(
            webrtc.listSessionsSince(since)
          );
        }
        return {
          success: true,
          sessions,
        };
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc][IPC] list-pending-sessions failed', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.removeHandler('remote-desktop:webrtc-get-host-events');
  ipcMain.handle(
    'remote-desktop:webrtc-get-host-events',
    async (
      _event: IpcMainInvokeEvent,
      payload?: { sessionId?: string; since?: number; waitMs?: number }
    ) => {
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      if (!sessionId) {
        return { success: false, error: 'sessionId is required' };
      }
      try {
        const webrtc = container.resolve(RemoteDesktopWebRtcService);
        const since =
          typeof payload?.since === 'number' && Number.isFinite(payload.since) ? payload.since : 0;
        const deadline = Date.now() + clampWebRtcWaitMs(payload?.waitMs);
        let result = webrtc.getEventsSince(sessionId, since, 'host');
        while (result && !result.events.length && Date.now() < deadline) {
          await webrtc.waitForChange(deadline - Date.now());
          result = webrtc.getEventsSince(sessionId, since, 'host');
        }
        if (!result) {
          return { success: false, error: 'Session not found' };
        }
        return {
          success: true,
          events: result.events,
          session: {
            viewerLastSeenAt: result.session.viewerLastSeenAt,
            hostLastSeenAt: result.session.hostLastSeenAt,
            updatedAt: result.session.updatedAt,
            hasAnswer: Boolean(result.session.answerSdp),
          },
        };
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc][IPC] get-host-events failed', {
          sessionId,
          since: payload?.since,
          error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.removeHandler('remote-desktop:webrtc-set-host-answer');
  ipcMain.handle(
    'remote-desktop:webrtc-set-host-answer',
    async (event: IpcMainInvokeEvent, payload?: { sessionId?: string; sdp?: string }) => {
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      const sdp = typeof payload?.sdp === 'string' ? payload.sdp : '';
      if (!sessionId || !sdp) {
        return { success: false, error: 'sessionId and sdp are required' };
      }
      try {
        const webrtc = container.resolve(RemoteDesktopWebRtcService);
        for (const candidate of sdp.split(/\r?\n/).filter(line => line.startsWith('a=candidate:')).slice(0, 32)) {
          await permitHostRelayCandidate(event, sessionId, candidate);
        }
        const result = webrtc.setAnswer(sessionId, 'host', sdp);
        if (!result) {
          console.warn('[RemoteDesktopWebRtc][IPC] set-host-answer miss', {
            sessionId,
          });
          return { success: false, error: 'Session not found' };
        }
        console.log('[RemoteDesktopWebRtc][IPC] set-host-answer', {
          sessionId,
          sdpLength: sdp.length,
        });
        return { success: true };
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc][IPC] set-host-answer failed', {
          sessionId,
          error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.removeHandler('remote-desktop:webrtc-add-host-ice-candidate');
  ipcMain.handle(
    'remote-desktop:webrtc-add-host-ice-candidate',
    async (event: IpcMainInvokeEvent, payload?: { sessionId?: string; candidate?: unknown }) => {
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      if (!sessionId || !payload?.candidate) {
        return { success: false, error: 'sessionId and candidate are required' };
      }
      try {
        const webrtc = container.resolve(RemoteDesktopWebRtcService);
        const candidate = (payload.candidate as { candidate?: unknown }).candidate;
        if (typeof candidate === 'string') await permitHostRelayCandidate(event, sessionId, candidate);
        const result = webrtc.addIceCandidate(sessionId, 'host', payload.candidate);
        if (!result) {
          console.warn('[RemoteDesktopWebRtc][IPC] add-host-ice-candidate miss', {
            sessionId,
          });
          return { success: false, error: 'Session not found' };
        }
        console.log('[RemoteDesktopWebRtc][IPC] add-host-ice-candidate', {
          sessionId,
        });
        return { success: true };
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc][IPC] add-host-ice-candidate failed', {
          sessionId,
          error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.removeHandler('remote-desktop:webrtc-report-host-error');
  ipcMain.handle(
    'remote-desktop:webrtc-report-host-error',
    async (
      _event: IpcMainInvokeEvent,
      payload?: {
        sessionId?: string;
        message?: string;
        code?: string;
        recoverable?: boolean;
        permission?: string;
        openedSettings?: boolean;
      }
    ) => {
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
      if (!sessionId || !message) {
        return { success: false, error: 'sessionId and message are required' };
      }
      try {
        const webrtc = container.resolve(RemoteDesktopWebRtcService);
        const result = webrtc.reportError(sessionId, 'host', {
          message,
          ...(typeof payload?.code === 'string' && payload.code.trim().length > 0
            ? { code: payload.code.trim() }
            : {}),
          ...(typeof payload?.recoverable === 'boolean'
            ? { recoverable: payload.recoverable }
            : {}),
          ...(typeof payload?.permission === 'string' && payload.permission.trim().length > 0
            ? { permission: payload.permission.trim() }
            : {}),
          ...(typeof payload?.openedSettings === 'boolean'
            ? { openedSettings: payload.openedSettings }
            : {}),
        });
        if (!result) {
          console.warn('[RemoteDesktopWebRtc][IPC] report-host-error miss', {
            sessionId,
            message,
          });
          return { success: false, error: 'Session not found' };
        }
        console.warn('[RemoteDesktopWebRtc][IPC] report-host-error', {
          sessionId,
          message,
          code: payload?.code ?? null,
          permission: payload?.permission ?? null,
        });
        return { success: true };
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc][IPC] report-host-error failed', {
          sessionId,
          message,
          error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  // Handler for renderer host to signal it has started for a webrtcSessionId (used by connect handler to await and avoid race).
  if (!(globalThis as any).pendingWebrtcHostReady) {
    (globalThis as any).pendingWebrtcHostReady = new Map<
      string,
      { resolve: (success: boolean) => void; timer: NodeJS.Timeout }
    >();
  }
  ipcMain.removeHandler('remote-desktop:webrtc-host-ready');
  ipcMain.handle(
    'remote-desktop:webrtc-host-ready',
    async (
      _event: IpcMainInvokeEvent,
      payload?: { webrtcSessionId?: string; success?: boolean; hostAttemptId?: string }
    ) => {
      const webrtcSessionId =
        typeof payload?.webrtcSessionId === 'string' ? payload.webrtcSessionId.trim() : '';
      const success = payload?.success !== false;
      if (webrtcSessionId && success) container.resolve(RemoteDesktopHostService).setRendererReady(true);
      if (webrtcSessionId) {
        const pendingMap = (globalThis as any).pendingWebrtcHostReady;
        const p = pendingMap?.get(webrtcSessionId);
        // A delayed failure must never clear a replacement waiter for the same session.
        if (p && (success || (payload?.hostAttemptId && payload.hostAttemptId === p.hostAttemptId))) {
          clearTimeout(p.timer);
          pendingMap.delete(webrtcSessionId);
          p.resolve(success);
        }
      }
      // For supervised generations (managed deploys), mark desktopCaptureReady on the supervisor
      // as soon as the first desktop/app webrtc host succeeds without error. This implements the
      // "or when a desktop webrtc host succeeds" path so that live rdw-* pins can migrate to the
      // new gen and old gens can be reaped safely only after the new one has proven capture works.
      // Complements explicit /report-desktop-ready calls and makes graceful deploys robust.
      if (
        success &&
        webrtcSessionId &&
        process.env.AGLIT_DEPLOY_GENERATION_ID &&
        process.env.AGLIT_RUNTIME_SUPERVISOR_PORT
      ) {
        const already = (globalThis as any).__aglitDesktopCaptureReadyReported;
        if (!already) {
          (globalThis as any).__aglitDesktopCaptureReadyReported = true;
          const genId = process.env.AGLIT_DEPLOY_GENERATION_ID;
          const supHost = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
          const supPort = process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
          const url = `http://${supHost}:${supPort}/__aglit/deploy/report-desktop-ready`;
          const body = JSON.stringify({ generationId: genId });
          try {
            const headers = {
              'content-type': 'application/json',
              ...getLocalSdkAuthorizationHeaders(),
            };
            if (typeof fetch === 'function') {
              void fetch(url, {
                method: 'POST',
                headers,
                body,
              }).catch(() => {});
            } else {
              const httpMod = require('http');
              const req = httpMod.request(url, { method: 'POST', headers }, () => {});
              req.on('error', () => {});
              req.write(body);
              req.end();
            }
          } catch {}
        }
      }
      return { success: true };
    }
  );

  registerVoiceScreen(({ callId, employeeId, sessionId }) => new Promise(resolve => {
    const requestId = randomUUID();
    const reply = 'remote-desktop:voice-frames:' + requestId;
    const finish = (frames: string[]) => {
      clearTimeout(deadline);
      ipcMain.removeListener(reply, receive);
      resolve(frames);
    };
    const receive = (event: Electron.IpcMainEvent, id: string, frames: unknown) => {
      if (!isOriginalCaptureHostFrame(event.sender, event.senderFrame) || typeof id !== 'string' ||
          !Array.isArray(frames) || frames.length < 1 || frames.length > 2 ||
          !frames.every(frame => typeof frame === 'string' && frame.length <= 400000 &&
            frame.startsWith('data:image/jpeg;base64,/9j/') && /^[A-Za-z0-9+/]+={0,2}$/.test(frame.slice(23)))) return;
      const session = container.resolve(RemoteDesktopWebRtcService).getSession(id);
      if (session?.chatSessionId === sessionId && session.employeeId === employeeId) finish(frames);
    };
    const deadline = setTimeout(() => finish([]), 1800);
    ipcMain.on(reply, receive);
    for (const host of [remoteDesktopHostWindow, managedDesktopHostWindow]) {
      const sender = host?.isDestroyed() === false ? host.webContents : undefined;
      if (sender && isOriginalCaptureHostFrame(sender, sender.mainFrame))
        sender.send('remote-desktop:voice-frames', { requestId, sessionId, employeeId, callId });
    }
  }));

  ipcMain.removeHandler('remote-desktop:webrtc-peer-state');
  ipcMain.handle(
    'remote-desktop:webrtc-peer-state',
    async (
      _event: IpcMainInvokeEvent,
      payload?: {
        webrtcSessionId?: string;
        connectionState?: 'connected' | 'disconnected' | 'failed' | 'closed';
      }
    ) => {
      const sessionId =
        typeof payload?.webrtcSessionId === 'string' ? payload.webrtcSessionId.trim() : '';
      const connectionState = payload?.connectionState;
      if (
        !sessionId ||
        (connectionState !== 'connected' &&
          connectionState !== 'disconnected' &&
          connectionState !== 'failed' &&
          connectionState !== 'closed')
      ) {
        return { success: false, error: 'webrtcSessionId and connectionState are required' };
      }
      const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
      const supervisorPort = process.env.AGLIT_RUNTIME_SUPERVISOR_PORT?.trim();
      if (!generationId || !supervisorPort) {
        return { success: true, reported: false };
      }
      const supervisorHost = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
      const url = `http://${supervisorHost}:${supervisorPort}/__aglit/deploy/report-webrtc-peer-state`;
      const body = JSON.stringify({ generationId, sessionId, connectionState });
      try {
        const headers = {
          'content-type': 'application/json',
          ...getLocalSdkAuthorizationHeaders(),
        };
        if (typeof fetch === 'function') {
          await fetch(url, {
            method: 'POST',
            headers,
            body,
          });
        } else {
          await new Promise<void>((resolve, reject) => {
            const httpMod = require('http');
            const req = httpMod.request(url, { method: 'POST', headers }, () => resolve());
            req.on('error', reject);
            req.write(body);
            req.end();
          });
        }
        return { success: true, reported: true };
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc][IPC] failed to report peer state to supervisor', {
          generationId,
          sessionId,
          connectionState,
          error,
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );
  // A separate read-only channel lets a newer renderer reject older native hosts
  // before invoking the legacy frame handler, which may still capture in Electron.
  // Installs the virtual microphone device when a viewer shares their microphone
  // and none exists yet. An administrator on this computer approves the prompt.
  // The host page's console is not in the app log; record how routing ended.
  ipcMain.removeHandler('remote-desktop:microphone-route-status');
  ipcMain.handle('remote-desktop:microphone-route-status', (event: IpcMainInvokeEvent,
    payload?: { ok?: boolean; device?: string; message?: string }) => {
    if (!isOriginalCaptureHostFrame(event.sender, event.senderFrame)) throw Error('Original capture host required');
    const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 200) : '';
    if (payload?.ok === true) console.info('[ViewerMicrophone] Routed to', text(payload.device));
    else console.error('[ViewerMicrophone] Not routed:', text(payload?.message));
    return { success: true };
  });
  ipcMain.removeHandler('remote-desktop:setup-microphone-cable');
  ipcMain.handle('remote-desktop:setup-microphone-cable', (event: IpcMainInvokeEvent) => {
    if ((app as any).isQuitting || !isOriginalCaptureHostFrame(event.sender, event.senderFrame))
      throw Error('Original capture host required');
    return setupMicrophoneCable({
      packaged: app.isPackaged,
      helperPath: () => PathManager.getScreenCaptureHelperPath(),
    }).then(result => {
      console.info('[ViewerMicrophone] Device setup', JSON.stringify(result));
      return result;
    });
  });
  ipcMain.removeHandler('remote-desktop:webrtc-capture-capabilities');
  ipcMain.handle('remote-desktop:webrtc-capture-capabilities', (
    event: IpcMainInvokeEvent, payload?: Parameters<typeof assertNativeWebRtcFrameTarget>[0]
  ) => {
    if (process.platform !== 'darwin' || (app as any).isQuitting ||
        !isOriginalCaptureHostFrame(event.sender, event.senderFrame))
      throw Error('Original native capture host required');
    assertNativeWebRtcFrameTarget(payload ?? {},
      container.resolve(RemoteDesktopWebRtcService).getSession(payload?.sessionId ?? ''),
      getLocalSessionDeviceId());
    return {success:true, screenControlCaptureBridgeVersion:1};
  });
  // A CLI-installed mini computer captures through Screen Control, not Electron's
  // display media, so the consent watch in beginCustomerDisplayMediaConsent never
  // runs for it. macOS records capture approval per app location, and each runtime
  // update installs to a new one, so its prompts return after every update with no
  // person in the mini computer to answer them. Resolve those exact prompts while a
  // capture starts, and once after start-up, when the updated runtime first touches
  // capture and macOS asks. Capture itself never waits on this.
  let miniComputerCaptureConsentWatching = false;
  const watchMiniComputerCaptureConsent = () => {
    if (process.platform !== 'darwin' || !miniComputerCliRuntime || miniComputerCaptureConsentWatching) return;
    miniComputerCaptureConsentWatching = true;
    void (async () => {
      const watch = await (displayMediaConsentRuntime ??= createNativeCaptureConsentRuntime()).acquire();
      if (!watch.ready) {
        const result = await watch.stop();
        console.warn('[ScreenControl] Mini computer capture consent watch unavailable:', result?.reason ?? result?.status);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 25_000));
      const result = await watch.complete();
      console.info('[ScreenControl] Mini computer capture consent watch finished:', result?.status,
        result?.reason ?? '', result?.allowedCaptureDialogs ?? 0);
    })().catch(error => console.warn('[ScreenControl] Mini computer capture consent watch failed:',
      error instanceof Error ? error.message : String(error)))
      .finally(() => { miniComputerCaptureConsentWatching = false; });
  };
  setTimeout(watchMiniComputerCaptureConsent, 8_000).unref();
  const verifyRegisteredCaptureWindow = async (
    payload: Parameters<typeof assertNativeWebRtcFrameTarget>[0],
    ownerProcessId: number | undefined,
  ) => {
    if (ownerProcessId === undefined) return;
    const windows = await container.resolve(DesktopService).getWindows();
    if (!windows.some(window => String(window.id) === payload.windowId &&
        window.ownerProcessId === ownerProcessId && window.appId === payload.appId)) {
      throw Error('Registered control window changed; reconnect before capture');
    }
  };
  const handleNativeWebRtcVideo = createNativeWebRtcVideoTransport(() =>
    verifyScreenControlExecutable(PathManager.getScreenCaptureHelperPath()),
    watchMiniComputerCaptureConsent
  );
  ipcMain.removeHandler('remote-desktop:webrtc-capture-video');
  ipcMain.handle('remote-desktop:webrtc-capture-video', async (
    event: IpcMainInvokeEvent, payload: Parameters<typeof handleNativeWebRtcVideo>[0]
  ) => {
    if (!payload || process.platform !== 'darwin' ||
        !isOriginalCaptureHostFrame(event.sender, event.senderFrame)) {
      throw Error('Original native capture host required');
    }
    const assertAuthorized = () => {
      if ((app as any).isQuitting || !isOriginalCaptureHostFrame(event.sender, event.senderFrame)) {
        throw Error('Original native capture host required');
      }
      return assertNativeWebRtcFrameTarget(payload,
        container.resolve(RemoteDesktopWebRtcService).getSession(payload.sessionId ?? ''),
        getLocalSessionDeviceId());
    };
    if (payload.operation === 'start') {
      const ownerProcessId = assertAuthorized();
      await verifyRegisteredCaptureWindow(payload, ownerProcessId);
      if (assertAuthorized() !== ownerProcessId) {
        throw Error('Registered control window changed; reconnect before capture');
      }
    }
    return handleNativeWebRtcVideo(payload, event, assertAuthorized);
  });
  const handleNativeWebRtcAudio = createNativeWebRtcAudioTransport();
  ipcMain.removeHandler('remote-desktop:webrtc-capture-frame');
  ipcMain.handle(
    'remote-desktop:webrtc-capture-frame',
    async (
      _event: IpcMainInvokeEvent,
      payload?: {
        sessionId?: string;
        chatSessionId?: string;
        employeeId?: string;
        streamId?: string;
        registeredDeviceId?: string;
        primaryLaptopDeviceId?: string;
        captureSpeakerAudio?: boolean;
        operation?: 'audio-start' | 'audio-read' | 'audio-stop';
        audioCaptureId?: string;
        streamType?: 'desktop' | 'app' | 'browser';
        displayId?: number | null;
        windowId?: string;
        windowTitle?: string;
        appId?: string;
        appName?: string;
        width?: number;
        height?: number;
      }
    ) => {
      const captureStartMs = Date.now();
      try {
        const assertNativeTarget = () => {
          if (process.platform !== 'darwin') return;
          if (!isOriginalCaptureHostFrame(_event.sender, _event.senderFrame) || (app as any).isQuitting)
            throw Error('Original native capture host required');
          return assertNativeWebRtcFrameTarget(payload ?? {},
            container.resolve(RemoteDesktopWebRtcService).getSession(payload?.sessionId ?? ''),
            getLocalSessionDeviceId());
        };
        const windowRecordingService =
          container.resolve<WindowRecordingService>(WindowRecordingService);
        if (payload?.operation) {
          if (process.platform !== 'darwin') throw Error('Native audio requires macOS');
          return await handleNativeWebRtcAudio(payload.operation, payload, _event,
            windowRecordingService, assertNativeTarget);
        }
        const ownerProcessId = assertNativeTarget();
        if (ownerProcessId !== undefined && payload) {
          await verifyRegisteredCaptureWindow(payload, ownerProcessId);
          if (assertNativeTarget() !== ownerProcessId) {
            throw Error('Registered control window changed; reconnect before capture');
          }
        }
        const streamType =
          payload?.streamType === 'desktop' ||
          payload?.streamType === 'app' ||
          payload?.streamType === 'browser'
            ? payload.streamType
            : 'desktop';
        const width =
          typeof payload?.width === 'number' && Number.isFinite(payload.width) && payload.width > 0
            ? Math.round(payload.width)
            : undefined;
        const height =
          typeof payload?.height === 'number' &&
          Number.isFinite(payload.height) &&
          payload.height > 0
            ? Math.round(payload.height)
            : undefined;
        const sessionId =
          typeof payload?.sessionId === 'string' && payload.sessionId.trim().length > 0
            ? payload.sessionId.trim()
            : undefined;

        let buffer: Buffer;
        if (streamType === 'desktop') {
          const displayId =
            typeof payload?.displayId === 'number' && Number.isFinite(payload.displayId)
              ? payload.displayId
              : 1;
          try {
            buffer = await withTimeout(
              windowRecordingService.captureDisplayScreenshotBuffer(displayId, {
                nativeOwnerOnly: process.platform === 'darwin',
                format: 'jpeg',
                quality: 90,
                width,
                height,
                sessionId,
              }),
              12000,
              'Timed out capturing desktop frame for WebRTC'
            );
          } catch (error) {
            if (process.platform === 'win32') {
              console.warn(
                '[RemoteDesktopWebRtc] desktop frame capture failed; using Windows GDI fallback',
                {
                  sessionId,
                  streamType,
                  displayId,
                  width,
                  height,
                  error: error instanceof Error ? error.message : String(error),
                }
              );
              buffer = await withTimeout(
                captureWindowsGdiDisplayFrameBuffer({ displayId, width, height }),
                12000,
                'Timed out capturing Windows GDI desktop frame for WebRTC'
              );
            } else {
              throw error;
            }
          }
        } else {
          const windowId =
            typeof payload?.windowId === 'string' && payload.windowId.trim().length > 0
              ? payload.windowId.trim()
              : '';
          if (!windowId) {
            return { success: false, error: 'windowId is required for app/browser capture' };
          }
          buffer = await withTimeout(
            windowRecordingService.captureWindowScreenshotBuffer(
              {
                id: windowId,
                title: typeof payload?.windowTitle === 'string' ? payload.windowTitle : undefined,
                appId: typeof payload?.appId === 'string' ? payload.appId : undefined,
                appName: typeof payload?.appName === 'string' ? payload.appName : undefined,
              },
              {
                format: 'jpeg',
                quality: 90,
                width,
                height,
                sessionId,
                nativeOwnerOnly: process.platform === 'darwin',
                allowBoundsFallback: process.platform === 'darwin' ? false : undefined,
              }
            ),
            12000,
            'Timed out capturing window frame for WebRTC'
          );
        }

        assertNativeTarget();
        const response = {
          success: true,
          mimeType: detectImageMimeType(buffer),
          dataBase64: buffer.toString('base64'),
        };
        const elapsedMs = Date.now() - captureStartMs;
        if (elapsedMs >= 500) {
          console.log('[RemoteDesktopWebRtc] capture_frame_slow', {
            sessionId,
            streamType,
            displayId: payload?.displayId ?? null,
            windowId: payload?.windowId ?? null,
            width,
            height,
            bufferBytes: buffer.length,
            elapsedMs,
          });
        }
        return response;
      } catch (error) {
        console.warn('[RemoteDesktopWebRtc] capture_frame_failed', {
          sessionId:
            typeof payload?.sessionId === 'string' && payload.sessionId.trim().length > 0
              ? payload.sessionId.trim()
              : null,
          streamType: payload?.streamType ?? null,
          displayId: payload?.displayId ?? null,
          windowId: payload?.windowId ?? null,
          width: payload?.width ?? null,
          height: payload?.height ?? null,
          elapsedMs: Date.now() - captureStartMs,
          error: error instanceof Error ? error.message : String(error),
        });
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  ipcMain.handle(
    'desktop-capture:get-source-id-for-stream',
    async (
      _event: IpcMainInvokeEvent,
      payload?: {
        streamId?: string;
        streamType?: 'desktop' | 'app' | 'browser';
        appId?: string;
        appName?: string;
        windowId?: string;
        windowTitle?: string;
        displayId?: number | null;
      }
    ) => {
      const streamId = typeof payload?.streamId === 'string' ? payload.streamId.trim() : '';
      if (!streamId) {
        return { success: false, error: 'streamId is required' };
      }

      try {
        const source = await resolveDesktopCaptureSourceForStream({
          streamId,
          streamType:
            payload?.streamType === 'desktop' ||
            payload?.streamType === 'app' ||
            payload?.streamType === 'browser'
              ? payload.streamType
              : undefined,
          appId: typeof payload?.appId === 'string' ? payload.appId : undefined,
          appName: typeof payload?.appName === 'string' ? payload.appName : undefined,
          windowId: typeof payload?.windowId === 'string' ? payload.windowId : undefined,
          windowTitle: typeof payload?.windowTitle === 'string' ? payload.windowTitle : undefined,
          displayId:
            typeof payload?.displayId === 'number' && Number.isFinite(payload.displayId)
              ? payload.displayId
              : null,
        });
        if (!source) {
          const fallbackMetrics =
            (payload?.streamType ?? 'desktop') === 'desktop'
              ? getDisplayMetricsForDesktopCapture(
                  typeof payload?.displayId === 'number' && Number.isFinite(payload.displayId)
                    ? payload.displayId
                    : null
                )
              : null;
          return {
            success: false,
            error: `No desktop capture source found for ${streamId}`,
            ...(fallbackMetrics ?? {}),
          };
        }
        return {
          success: true,
          sourceId: source.sourceId,
          sourceName: source.sourceName,
          targetType: source.targetType,
          ...('displayBounds' in source ? { displayBounds: (source as any).displayBounds } : {}),
          ...('captureWidth' in source ? { captureWidth: (source as any).captureWidth } : {}),
          ...('captureHeight' in source ? { captureHeight: (source as any).captureHeight } : {}),
          ...('scaleFactor' in source ? { scaleFactor: (source as any).scaleFactor } : {}),
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  );

  configureDesktopDisplayMediaRequestHandler();
  ipcMain.removeHandler('desktop-capture:set-display-media-target-for-stream');
  ipcMain.handle(
    'desktop-capture:set-display-media-target-for-stream',
    async (
      event: IpcMainInvokeEvent,
      payload?: {
        streamId?: string;
        streamType?: 'desktop' | 'app' | 'browser';
        appId?: string;
        appName?: string;
        windowId?: string;
        windowTitle?: string;
        displayId?: number | null;
        captureSpeakerAudio?: boolean;
        webrtcSessionId?: string;
      }
    ) => {
      const streamId = typeof payload?.streamId === 'string' ? payload.streamId.trim() : '';
      if (!streamId) {
        return { success: false, error: 'streamId is required' };
      }
      let captureConsentRequestId: string | undefined;
      try { captureConsentRequestId = await beginCustomerDisplayMediaConsent(event, payload!); }
      catch { return { success: false, error: 'Original native capture consent unavailable' }; }
      pendingDisplayMediaTargetsByWebContentsId.set(event.sender.id, {
        ...(captureConsentRequestId ? { captureConsentRequestId } : {}),
        streamId,
        streamType:
          payload?.streamType === 'desktop' ||
          payload?.streamType === 'app' ||
          payload?.streamType === 'browser'
            ? payload.streamType
            : undefined,
        appId: typeof payload?.appId === 'string' ? payload.appId : undefined,
        appName: typeof payload?.appName === 'string' ? payload.appName : undefined,
        windowId: typeof payload?.windowId === 'string' ? payload.windowId : undefined,
        windowTitle: typeof payload?.windowTitle === 'string' ? payload.windowTitle : undefined,
        displayId:
          typeof payload?.displayId === 'number' && Number.isFinite(payload.displayId)
            ? payload.displayId
            : null,
        captureSpeakerAudio: payload?.captureSpeakerAudio === true,
        requestedAt: Date.now(),
      });
      cleanupPendingDisplayMediaTargets();
      const targetDisplayId =
        typeof payload?.displayId === 'number' && Number.isFinite(payload.displayId)
          ? payload.displayId
          : streamId.toLowerCase().startsWith('display-')
            ? Number.parseInt(streamId.slice('display-'.length).trim(), 10)
            : null;
      return {
        success: true,
        ...(captureConsentRequestId ? { captureConsentRequestId } : {}),
        ...(getDisplayMetricsForDesktopCapture(targetDisplayId) ?? {}),
      };
    }
  );

  ipcMain.removeHandler('desktop-capture:complete-display-media-request');
  ipcMain.handle('desktop-capture:complete-display-media-request', async (event: IpcMainInvokeEvent, payload: unknown) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
        Object.keys(payload).join(',') !== 'requestId' || typeof (payload as any).requestId !== 'string')
      return { success: false };
    const entry = displayMediaConsents.get((payload as any).requestId);
    if (!entry || entry.sender !== event.sender || entry.frame !== event.senderFrame ||
        !isOriginalCaptureHostFrame(event.sender, event.senderFrame)) return { success: false };
    await entry.close(false);
    return { success: true };
  });

  // Quit handler
  ipcMain.removeHandler('app:quit');
  ipcMain.handle('app:quit', async () => {
    try {
      console.log('🛑 Main process: Quit requested');
      app.quit();
      return { success: true };
    } catch (error) {
      console.error('❌ Main process: Failed to quit:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  console.log('✅ [IPC] App-level handlers registered');
};

function checkRemoteHealthOnce(localPort: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port: localPort,
        path: '/health',
        timeout: 4000,
      },
      res => {
        const status = res.statusCode ?? 0;
        res.resume();
        if (status >= 200 && status < 300) {
          resolve();
        } else {
          reject(new Error(`Health endpoint returned status ${status}`));
        }
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Health check timed out'));
    });
  });
}

async function waitForRemoteHealth(localPort: number, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: any;

  while (Date.now() < deadline) {
    try {
      await checkRemoteHealthOnce(localPort);
      return;
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }

  throw lastError ?? new Error('Remote health check timed out');
}

function broadcastExecutionModeChange(mode: 'local' | 'remote', extra?: { error?: string }) {
  const payload = extra ? { mode, ...extra } : { mode };
  BrowserWindow.getAllWindows().forEach((window: any) => {
    try {
      window.webContents.send('vm-execution:mode-changed', payload);
    } catch (error) {
      console.warn('⚠️ [ExecutionMode] Failed to broadcast mode change:', error);
    }
  });
}

const hasQuarantineAttribute = (targetPath: string): boolean => {
  const result = spawnSync('xattr', ['-p', 'com.apple.quarantine', targetPath], {
    stdio: 'ignore',
  });
  return result.status === 0;
};

const removeQuarantineAttribute = (targetPath: string): void => {
  if (!targetPath || !fs.existsSync(targetPath) || !hasQuarantineAttribute(targetPath)) {
    return;
  }
  const result = spawnSync('xattr', ['-d', 'com.apple.quarantine', targetPath], {
    stdio: 'ignore',
  });
  if (result.status !== 0) {
    console.warn(`⚠️ Failed to remove quarantine attribute from ${targetPath}`);
  }
};

// macOS Gatekeeper workaround: clear quarantine on launch-critical executables only.
// Avoid recursive xattr over the full app bundle during every managed restart.
if (process.platform === 'darwin') {
  try {
    const appBundlePath = path.resolve(process.execPath, '../../..');
    const resourcesPath = path.join(appBundlePath, 'Contents', 'Resources', 'app');
    [
      appBundlePath,
      process.execPath,
      path.join(resourcesPath, 'dist-electron', 'runtime', 'node'),
      path.join(resourcesPath, 'dist-electron', 'desktop-app', 'bin', 'screen-capture-helper.app'),
      path.join(
        resourcesPath,
        'dist-electron',
        'desktop-app',
        'bin',
        'screen-capture-helper.app',
        'Contents',
        'MacOS',
        'screen-capture-helper'
      ),
    ].forEach(removeQuarantineAttribute);
  } catch (error) {
    console.warn('⚠️ Failed to remove quarantine attributes:', error);
  }
}

// Detect if we're running as MCP server for Claude Desktop
// When Claude Desktop runs this, it expects stdio MCP only, no Express server
const isElectronContext = !!app; // Electron app object is available
const runtimeChannelForSingleInstance = (process.env.AGLIT_RUNTIME_CHANNEL || '')
  .trim()
  .toLowerCase();
const isLocalDevRuntime = process.env.AGLIT_PRODUCTION_RUNTIME_RELEASE !== '1' && (
  (!app.isPackaged && process.env.NODE_ENV !== 'production') ||
  (!app.isPackaged && !!process.env.AGLIT_ELECTRON_DIST_DIR) ||
  (!app.isPackaged && !!process.env.AGLIT_DESKTOP_DIST_DIR));
const allowMultipleInstancesDefault =
  runtimeChannelForSingleInstance === 'canary' ||
  (process.env.AGLIT_USER_DATA_PATH || '').toLowerCase().includes('canary');
const allowMultipleInstances = parseBoolEnv(
  process.env.AGLIT_ALLOW_MULTIPLE_INSTANCES,
  allowMultipleInstancesDefault
);
const isSupervisedRuntimeGeneration = process.env.AGLIT_SUPERVISED_GENERATION === '1';
// Retain only diagnostic eligibility from genuine startup admission. Shutdown
// revokes that admission before signaling this process; rechecking it then
// would hide the fixed cleanup phase that the owner needs to diagnose a hold.
const sourceShutdownDiagnostics = (() => {
  try { return Boolean(admittedCustomerDevelopmentSource()); }
  catch { return false; }
})();
let sourceQuitObservationCount = 0;
const observeSourceQuitLifecycle = (
  phase: 'before-quit' | 'main-window-close' | 'main-window-closed' | 'will-prevent-unload' | 'will-quit',
  event?: { defaultPrevented?: boolean }
): void => {
  if (!sourceShutdownDiagnostics || sourceQuitObservationCount >= 32) return;
  try {
    fs.writeSync(2, JSON.stringify({
      kind: 'aglit-development-quit-lifecycle-v1', sequence: ++sourceQuitObservationCount,
      pid: process.pid, phase, supervised: isSupervisedRuntimeGeneration,
      signalRequested: gracefulQuitRequestedFromSignal, updateRequested: quitForUpdateInProgress,
      installingUpdate: Boolean((app as any).isInstallingUpdate),
      cleanupStarted: beforeQuitCleanupPromise !== null, cleanupCompleted: beforeQuitCleanupCompleted,
      isQuitting: Boolean((app as any).isQuitting),
      ...(event ? { defaultPrevented: Boolean(event.defaultPrevented) } : {}),
    }) + '\n');
  } catch { /* Observation cannot change window or quit policy. */ }
};

const scheduleActiveRuntimeStartup = (): void => {
  if (!isSupervisedRuntimeGeneration) {
    installManagedChromeExtensionResources();
    return;
  }

  const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
  const supervisorPort = Number.parseInt(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT || '', 10);
  const supervisorHost = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
  if (!generationId || !Number.isFinite(supervisorPort) || supervisorPort <= 0) {
    console.warn(
      '[Startup] Supervised Codex recovery is waiting for valid generation/supervisor identity.'
    );
    return;
  }

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let checkInFlight = false;
  let activeStartupScheduled = false;
  const checkActiveGeneration = async (): Promise<void> => {
    if (activeStartupScheduled || checkInFlight) {
      return;
    }
    checkInFlight = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1_000);
    timeout.unref?.();
    try {
      const response = await fetch(
        `http://${supervisorHost}:${supervisorPort}/__aglit/deploy/status`,
        {
          signal: controller.signal,
          headers: { Accept: 'application/json', ...getLocalSdkAuthorizationHeaders() },
        }
      );
      if (!response.ok) {
        return;
      }
      const payload = (await response.json()) as {
        supervisor?: { activeGenerationId?: unknown };
      };
      if (payload.supervisor?.activeGenerationId !== generationId) {
        return;
      }
      activeStartupScheduled = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
        installManagedChromeExtensionResources();
    } catch {
      // Promotion can briefly make the supervisor status endpoint unavailable. Keep polling the
      // stable endpoint; a candidate must never recover sessions before it becomes active.
    } finally {
      clearTimeout(timeout);
      checkInFlight = false;
    }
  };

  void checkActiveGeneration();
  pollTimer = setInterval(() => {
    void checkActiveGeneration();
  }, 2_000);
  pollTimer.unref?.();
};

// Browser setup runs only after this generation becomes active. Prewarming must
// not change a serving guest's browser integration.
function installManagedChromeExtensionResources(): void {
  if (miniComputerCliRuntime) {
    // Only the active generation may replace a retired native host or show a tray.
    if (process.platform === 'darwin') {
      try { refreshComputerUseBrowserRegistration(); }
      catch { console.warn('[Mini Computer] Run aglit browser setup to restore Chrome registration.'); }
    }
    void initializeStatusTray().catch(() => console.warn('[Mini Computer] Chrome tray unavailable.'));
  }
  // Run after active-generation admission in both Dev and packaged runtimes.
  void ensureConfiguredNativeBrowserExtension().catch(() => {
    console.warn('[NativeBrowserSetup] Automatic browser setup is pending; native browser acceptance remains open.');
  });
}
if (isElectronContext && app?.isPackaged) {
  console.log('[Startup] Single-instance policy', {
    allowMultipleInstances,
    deployGenerationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
    electronUserDataPath: process.env.AGLIT_ELECTRON_USER_DATA_PATH || null,
    isSupervisedRuntimeGeneration,
    runtimeChannel: runtimeChannelForSingleInstance || null,
  });
}
const shouldRunRuntimeSupervisor =
  !isSupervisedRuntimeGeneration && process.argv.includes('--aglit-runtime-supervisor');
const shouldUseStartupPortIsolation = (): boolean =>
  isLocalDevRuntime ||
  allowMultipleInstances ||
  runtimeChannelForSingleInstance === 'canary' ||
  (process.env.AGLIT_USER_DATA_PATH || '').toLowerCase().includes('canary');
const shouldSkipStartupPortCleanup = (): boolean =>
  allowMultipleInstances ||
  runtimeChannelForSingleInstance === 'canary' ||
  (process.env.AGLIT_USER_DATA_PATH || '').toLowerCase().includes('canary');

const applyStartupPortIsolationDefaults = (): void => {
  if (!shouldUseStartupPortIsolation()) {
    return;
  }
  if (!(process.env.SERVER_PORT || '').trim()) {
    process.env.SERVER_PORT = '49217';
  }
  if (!(process.env.REMOTE_ACCESS_SERVER_PORT || '').trim()) {
    process.env.REMOTE_ACCESS_SERVER_PORT = '49218';
  }
  if (!(process.env.REMOTE_CHAT_PORT || '').trim()) {
    process.env.REMOTE_CHAT_PORT = '49219';
  }
  if (!(process.env.REMOTE_WEBHOOK_PORT || '').trim()) {
    process.env.REMOTE_WEBHOOK_PORT = '49220';
  }
  if (!(process.env.ELECTRON_BRIDGE_PORT || '').trim()) {
    process.env.ELECTRON_BRIDGE_PORT = '49221';
  }
};
applyStartupPortIsolationDefaults();

const shouldEnforceSingleInstance =
  isElectronContext &&
  !!app &&
  app.isPackaged &&
  !isDevModeEarly() &&
  !allowMultipleInstances &&
  !isSupervisedRuntimeGeneration &&
  !shouldRunRuntimeSupervisor;
if (shouldEnforceSingleInstance) logStartupMilestone('single_instance_lock_enter');
const hasSingleInstanceLock = shouldEnforceSingleInstance ? app.requestSingleInstanceLock() : true;
if (shouldEnforceSingleInstance) logStartupMilestone('single_instance_lock_exit', { acquired: hasSingleInstanceLock });
if (shouldEnforceSingleInstance && !hasSingleInstanceLock) {
  console.warn('âš ï¸ [DesktopApp] Another instance is already running. Exiting this one.');
  app.quit();
}
const shouldStartElectronApp =
  isElectronContext && hasSingleInstanceLock && !shouldRunRuntimeSupervisor;

// Dependencies (python, cloudflared, ffmpeg, whisper, piper, etc.) are now
// managed through Settings → Dependencies dialog instead of auto-installing at startup

let runtimeEnsurePromise: Promise<boolean> | null = null;

async function ensureRuntime(stage: 'electron' | 'node') {
  if (String(process.env.AGLIT_SKIP_STARTUP_RUNTIME_ENSURE || '').trim() === '1') {
    configureRuntimeNodePath(`ensureRuntime:${stage}:skipped`);
    console.warn(`⚠️  Skipping startup runtime ensure during ${stage} startup`);
    return true;
  }

  if (runtimeEnsurePromise) {
    try {
      await runtimeEnsurePromise;
    } catch {
      // Parent call already logged the failure
    }
    return;
  }

  runtimeEnsurePromise = (async () => {
    type InstallerEntry = {
      name: string;
      installer: () => Promise<boolean>;
    };

    const installers: InstallerEntry[] = [];

    // Node runtime is now shipped in the packaged runtime bundle
    // (dist-electron/runtime/node), so there is no separate installer step here.

    if (installers.length === 0) {
      console.warn(`⚠️  No runtime installers available during ${stage} startup`);
      return false;
    }

    let overallSuccess = true;
    for (const entry of installers) {
      try {
        const success = await entry.installer();
        if (!success) {
          overallSuccess = false;
          console.warn(`⚠️  ${entry.name} installer reported failure during ${stage} startup`);
        }
      } catch (error) {
        overallSuccess = false;
        console.warn(
          `⚠️  ${entry.name} installer failed during ${stage} startup:`,
          error instanceof Error ? error.message : error
        );
      }
    }

    configureRuntimeNodePath(`ensureRuntime:${stage}`);

    return overallSuccess;
  })();

  try {
    const success = await runtimeEnsurePromise;
    if (success) {
      console.log(`✅ Runtime assets ensured during ${stage} startup`);
    } else {
      console.warn(`⚠️  Runtime assets may be incomplete after ${stage} startup`);
    }
  } finally {
    runtimeEnsurePromise = null;
  }
}

const isMCPOnly =
  (process.argv.includes('--mcp-only') || process.env.MCP_MODE === 'true' || !isElectronContext) && // Running as pure Node.js (Claude Desktop scenario)
  process.env.FORCE_EXPRESS_SERVER !== 'true'; // Allow forcing Express server even in Node.js mode

// Debug logging for mode detection
console.log('🔍 [DEBUG] Mode detection:', {
  isDev,
  isMCPOnly,
  isElectronContext,
  'process.argv': process.argv,
  NODE_ENV: process.env.NODE_ENV,
  MCP_MODE: process.env.MCP_MODE,
  'stdout.isTTY': process.stdout.isTTY,
});

// mainWindow variable now declared at top of file
let mcpRouter: any = null;
let expressApp: any = null;
let httpServer: any = null;
let remoteAccessHttpServer: any = null;
let remoteWebhookHttpServer: any = null;
let electronBridgeServer: any = null;
let sessionAssetProtocolRegistered = false;

function registerSessionAssetProtocol(storageManager: FileStorageManager): void {
  if (sessionAssetProtocolRegistered || !protocol) {
    return;
  }

  const userDataRoot = path.resolve(storageManager.userDataPath);

  try {
    const schemePrefix = `${APP_SCHEME}://`;
    protocol.registerFileProtocol(APP_SCHEME, (request: any, callback: any) => {
      try {
        const raw = request.url.startsWith(schemePrefix)
          ? request.url.slice(schemePrefix.length)
          : request.url;

        // Handle session asset requests ({scheme}://session/...)
        if (raw.startsWith('session/')) {
          const relativePath = raw.slice('session/'.length);
          const decoded = decodeURIComponent(relativePath).replace(/^\/+/g, '');
          const candidatePath = path.resolve(userDataRoot, decoded);

          if (!candidatePath.startsWith(userDataRoot)) {
            console.warn(
              `⚠️ [Protocol] Denied ${APP_SCHEME} session request for path outside userData root:`,
              candidatePath
            );
            callback({ error: -10 });
            return;
          }

          callback({ path: candidatePath });
          return;
        }

        // For other paths (like oauth callbacks), return error - they should be handled elsewhere
        console.warn(`⚠️ [Protocol] Unhandled ${APP_SCHEME}:// path:`, raw);
        callback({ error: -6 });
      } catch (error) {
        console.warn(`⚠️ [Protocol] Failed to resolve ${APP_SCHEME} request:`, error);
        callback({ error: -6 });
      }
    });

    sessionAssetProtocolRegistered = true;
    console.log(`✅ [Protocol] ${APP_SCHEME} file protocol registered`);
  } catch (error) {
    console.warn(`⚠️ [Protocol] Failed to register ${APP_SCHEME} protocol:`, error);
  }
}

const shouldResetMacPermissionsOnDevStart = (): boolean =>
  process.platform === 'darwin' &&
  isDev &&
  process.env.AGLIT_RESET_MAC_PERMISSIONS_ON_DEV_START === '1';

const resetMacPermissionsOnDevStart = async (): Promise<void> => {
  if (!shouldResetMacPermissionsOnDevStart()) {
    return;
  }

  const bundleIds = new Set(
    [
      getElectronAppId(),
      app.getBundleID?.(),
      'ai.aglit.desktop',
      'ai.aglit.desktop.dev',
      'com.github.Electron',
      'screen-capture-helper',
    ]
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean)
  );

  if (bundleIds.size === 0) {
    return;
  }

  console.log(
    `🔁 [DevPermissions] Resetting macOS TCC permissions for ${bundleIds.size} bundle id(s)...`
  );

  const tccutilBinary = fs.existsSync('/usr/bin/tccutil') ? '/usr/bin/tccutil' : 'tccutil';
  for (const bundleId of bundleIds) {
    const result = spawnSync(tccutilBinary, ['reset', 'All', bundleId], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    if (result.status === 0) {
      console.log(`✅ [DevPermissions] Reset permissions for ${bundleId}`);
      continue;
    }
    const errorText = result.stderr?.trim() || result.stdout?.trim();
    console.warn(
      `⚠️ [DevPermissions] Failed to reset permissions for ${bundleId}: ${errorText || `exit ${result.status}`}`
    );
  }
};

async function initializeServices() {
  loadTeamEdition();
  const sourceSdkConfigPath = process.env.AGLIT_API_SDK_IPC_CONFIG_PATH ||
    path.join(PathManager.getUserDataPath(), 'ipc', 'sdk-ipc.json');
  configureSourceDevelopmentSdkOperator(PathManager.getUserDataPath(), sourceSdkConfigPath);
  if (isSourceDevelopmentSdkRuntime()) process.env.AGLIT_API_SDK_IPC_CONFIG_PATH = sourceSdkConfigPath;
  // Initialize services
  const serviceTimings: Record<string, number> = {};
  const startTime = Date.now();
  const logTiming = (name: string, start: number) => {
    const elapsed = Date.now() - start;
    serviceTimings[name] = elapsed;
    if (elapsed > 100) {
      console.log(`⏱️ [Startup] ${name}: ${elapsed}ms`);
    }
  };

  try {
    logStartupMilestone('initializeServices_enter');
    console.log('🔧 Initializing services...');

    // Initialize system dependencies (run in background)
    // DependencyInstallationService removed - dependency installation disabled

    // Start MCP Service immediately (don't wait for Express server)
    try {
      console.log('🚀 Starting MCP Service immediately...');

      // Create and register StorageManager first (required by all other services)
      const storageManager = new FileStorageManager();
      container.registerInstance('StorageManager', storageManager);

      // Also register as StorageInterface for services that expect the interface
      container.registerInstance('StorageInterface', storageManager);

      // Register same instance as FileStorageManager for services that specifically need it
      container.registerInstance('FileStorageManager', storageManager);
      console.log('✅ StorageManager, StorageInterface, and FileStorageManager registered');
      recordDesktopStartupPhase('stores_open');

      if (process.platform === 'win32' && (process.env.AGLIT_LOCAL_GUEST === '1' || process.argv.includes('--computer-use'))) {
        // Electron has its own service bootstrap; reuse the same receipt-bound
        // runtime initializer as the standalone API, including source profiles.
        void Promise.resolve().then(async () => {
          const guest = process.env.AGLIT_LOCAL_GUEST === '1';
          if (guest && readCustomerGuestLocalOwner(storageManager.userDataPath)?.kind !== 'customer-windows-local-guest-owner-v1') return;
          const resources = guest ? path.join(path.dirname(storageManager.userDataPath), 'application', 'resources')
            : process.resourcesPath;
          const result = await initializeWindowsSystemPromptRuntime(storageManager.userDataPath, resources);
          console.log('[Desktop] Windows system-prompt runtime:', result.state);
        }).catch(() => console.warn('[Desktop] Windows system-prompt runtime: unavailable'));
      }


      // The installed native supervisor owns local-guest model/browser workers.
      // Runtime generations consume its private broker; they never acquire it.

      registerSessionAssetProtocol(storageManager);


      // Initialize and register SessionHistoryService (depends on StorageManager)
      const sessionService = container.resolve<ChatHistoryService>(ChatHistoryService);
      container.registerInstance('SessionService', sessionService);
      console.log('✅ SessionService initialized and registered');

      // Initialize and register ConversationSearchService (depends on StorageManager)
      const conversationSearchService =
        container.resolve<ConversationSearchService>(ConversationSearchService);
      container.registerInstance('ConversationSearchService', conversationSearchService);
      console.log('✅ ConversationSearchService initialized and registered');

      // Initialize and register browser profile policy
      const browserProfileService = container.resolve<BrowserProfileService>(BrowserProfileService);
      container.registerInstance('BrowserProfileService', browserProfileService);
      console.log('✅ BrowserProfileService initialized and registered');

      // Register LiveStreamEventStore and StreamStateRepository BEFORE LiveStreamControllerService
      // (LiveStreamControllerService depends on these services)
      const liveStreamEventStore = container.resolve(LiveStreamEventStore);
      if (!container.isRegistered(LiveStreamEventStore)) {
        container.registerInstance(LiveStreamEventStore, liveStreamEventStore);
      }
      console.log('✅ LiveStreamEventStore initialized and registered');

      const liveStreamStateService = container.isRegistered('StreamStateRepository')
        ? container.resolve<StreamStateRepository>('StreamStateRepository')
        : container.resolve(StreamStateRepository);

      // Register with both tokens if not already registered
      if (!container.isRegistered('StreamStateRepository')) {
        container.registerInstance('StreamStateRepository', liveStreamStateService);
      }
      if (!container.isRegistered(StreamStateRepository)) {
        container.registerInstance(StreamStateRepository, liveStreamStateService);
      }
      console.log('✅ StreamStateRepository initialized and registered');

      // Use existing singleton if already registered, otherwise create and register
      const liveStreamControllerService = container.isRegistered('LiveStreamControllerService')
        ? container.resolve<LiveStreamControllerService>('LiveStreamControllerService')
        : container.resolve(LiveStreamControllerService);

      // Register with both tokens if not already registered
      if (!container.isRegistered('LiveStreamControllerService')) {
        container.registerInstance('LiveStreamControllerService', liveStreamControllerService);
      }
      if (!container.isRegistered(LiveStreamControllerService)) {
        container.registerInstance(LiveStreamControllerService, liveStreamControllerService);
      }
      console.log('✅ LiveStreamControllerService initialized and registered');

      // Initialize and register desktop capture and human input
      const desktopService = new DesktopService(storageManager, liveStreamControllerService);
      container.registerInstance('DesktopService', desktopService);
      container.registerInstance(DesktopService, desktopService);
      console.log('✅ DesktopService initialized and registered');


      const desktopAppProfileService =
        container.resolve<DesktopAppProfileService>(DesktopAppProfileService);
      container.registerInstance('DesktopAppProfileService', desktopAppProfileService);

      // Initialize and register WindowRecordingService
      const desktopCapturerService =
        container.resolve<WindowRecordingService>(WindowRecordingService);
      container.registerInstance('WindowRecordingService', desktopCapturerService);
      console.log('✅ WindowRecordingService initialized and registered');
      console.log('🧊 Screenshot worker prewarm skipped (lazy on first capture request)');

      // Register and resolve core services using dependency injection
      const oauthManager = container.resolve<OAuthManager>(OAuthManager);

      // Register terminal support services before TerminalService (which depends on them)
      const { TerminalSecurityService } =
        await import('../api/src/services/core/terminal/terminal-security-service');
      const { TerminalBacklogService } =
        await import('../api/src/services/core/terminal/terminal-backlog-service');
      const terminalSecurityService =
        container.resolve<InstanceType<typeof TerminalSecurityService>>(TerminalSecurityService);
      const terminalBacklogService =
        container.resolve<InstanceType<typeof TerminalBacklogService>>(TerminalBacklogService);
      container.registerInstance('TerminalSecurityService', terminalSecurityService);
      container.registerInstance('TerminalBacklogService', terminalBacklogService);

      const terminalService = container.resolve<TerminalService>(TerminalService);
      const systemSettingsService = container.resolve<SystemSettingsService>(SystemSettingsService);

      // Register core services in container first
      container.registerInstance('OAuthManager', oauthManager);
      container.registerInstance('TerminalService', terminalService);
      container.registerInstance('SystemSettingsService', systemSettingsService);
      container.registerInstance(SystemSettingsService, systemSettingsService);
      await systemSettingsService.getSettings();
      const nativeExecutionAdmission = new NativeExecutionAdmission(storageManager, systemSettingsService);
      systemSettingsService.registerExecutionAdmission(nativeExecutionAdmission);

      // Initialize PausedToolService (needed by EmployeeManagementService)
      const toolApprovalService = new PausedToolService(storageManager);
      container.registerInstance('PausedToolService', toolApprovalService);
      container.registerInstance(PausedToolService, toolApprovalService);
      console.log('✅ Tool approval service initialized');

      // Initialize RemoteAccessService early so dependent services can receive it
      const remoteAccessService = container.resolve<RemoteAccessService>(RemoteAccessService);
      container.registerInstance('RemoteAccessService', remoteAccessService);
      console.log('✅ Remote access service initialized');

      // Listen for tunnel lifecycle events to manage display sleep prevention
      // When Anywhere Access tunnels are active, prevent display sleep for screen streaming
      remoteAccessService.on('tunnel-started', () => {
        console.log('🔗 [RemoteAccess] Tunnel started - enabling display sleep prevention');
        preventDisplaySleep();
      });
      remoteAccessService.on('tunnel-stopped', () => {
        console.log('🔗 [RemoteAccess] Tunnel stopped - disabling display sleep prevention');
        allowDisplaySleep();
      });

      const remoteSessionService = container.resolve(RemoteSessionService);
      container.registerInstance('RemoteSessionService', remoteSessionService);
      container.registerInstance(RemoteSessionService, remoteSessionService);
      console.log('✅ Remote session service initialized');

      // Initialize EmployeeManagementService first (needed by tool providers)
      const agentMgmtStart = Date.now();
      const employeeManagementService = new EmployeeManagementService(
        null as any,
        storageManager,
        toolApprovalService,
        liveStreamControllerService,
        remoteAccessService,

        systemSettingsService
      );
      {
        const start = Date.now();
        appendStartupProfile('agentManagementService_initialize_start');
        await employeeManagementService.initializeAsync();
        appendStartupProfile('agentManagementService_initialize_end', {
          durationMs: Date.now() - start,
        });
      }
      container.registerInstance('EmployeeManagementService', employeeManagementService);
      container.registerInstance(EmployeeManagementService, employeeManagementService);
      if (isElectronContext) initializeComputerUseHistory();
      remoteAccessService.startAfterEmployeeInitialization();
      logTiming('EmployeeManagementService', agentMgmtStart);
      console.log('✅ Agent management service initialized and agents loaded from disk');

      const desktopAppSecurityService =
        container.resolve<DesktopAppSecurityService>(DesktopAppSecurityService);
      container.registerInstance('DesktopAppSecurityService', desktopAppSecurityService);

      logTiming('ServicesBeforeExpress', startTime);




      try {
        const settings = await systemSettingsService.getSettings();
        const workerEnabled = settings?.vmExecutionConfig?.workerMode !== false;
        void remoteAccessService.setWorkerModeEnabled(workerEnabled).catch(error => {
          console.warn(
            '[Startup] Failed to configure remote access worker mode in background:',
            error instanceof Error ? error.message : error
          );
        });
      } catch (error) {
        console.warn(
          '[Startup] Failed to ensure user remote access after initialization:',
          error instanceof Error ? error.message : error
        );
      }

      // Initialize ToolsProviderService with manual instantiation to avoid circular dependencies
      console.log('🔧 Preparing ToolsProviderService instance...');
      const toolsProviderService = container.resolve<ToolsProviderService>(ToolsProviderService);
      container.registerInstance('ToolsProviderService', toolsProviderService);
      employeeManagementService.setToolsProviderService(toolsProviderService);
      console.log('✅ ToolsProviderService resolved and registered');

      const toolMetricsService = container.resolve<ToolMetricsService>(ToolMetricsService);
      container.registerInstance('ToolMetricsService', toolMetricsService);
      console.log('✅ ToolMetricsService initialized');

      const providerProcessManager = container.resolve<ProviderProcessManagerService>(
        ProviderProcessManagerService
      );
      container.registerInstance('ProviderProcessManagerService', providerProcessManager);
      // Backward compatibility token
      container.registerInstance('ProviderInvocationService', providerProcessManager);
      container.registerInstance(ProviderProcessManagerService, providerProcessManager);
      console.log('✅ Provider process manager service initialized and registered');

      // All installed environments qualify their own Pipeline parent. Scoped
      // environments still have no production update feed.
      if (isElectronContext) {
        autoUpdaterService = new AutoUpdaterService(storageManager);
        // Clear cache if app version changed (prevents stale asset issues after updates)
        autoUpdaterService.checkAndClearCacheOnVersionChange();
        container.registerInstance('AutoUpdaterService', autoUpdaterService);
        // Managed/headless generations never create a product window. Updating
        // belongs to the runtime lifecycle; renderer attachment is independent.
        const pipelineRuntime = await import('../api/src/services/core/device-pipeline-runtime');
        autoUpdaterService.setPipelineControllerStandaloneQualification(() =>
          shouldEnforceSingleInstance && hasSingleInstanceLock && app.isPackaged &&
          app.isReady() && app.hasSingleInstanceLock());
        pipelineRuntime.configureDevicePipelineInstalledRuntimeUpdater(autoUpdaterService.createPipelineControllerUpdateAdapter());
        autoUpdaterService.setPipelineControllerActivationGuard(updateKey => pipelineRuntime.prepareDevicePipelineInstalledPromotion(updateKey));
        // Computer Use updates are coordinated by the private npm CLI updater.
        if (!desktopEnvironment && !isComputerUse()) autoUpdaterService.enableAutoUpdater();
        console.log('✅ Auto-updater service initialized');
      }

      // Defer tool cache refresh to after window shows (can take 8+ seconds with ML model loading)
      // The cache will be refreshed lazily when first needed, or in background after startup
      console.log('🔧 Deferring tools provider cache refresh to background...');
      setTimeout(async () => {
        try {
          console.log('🔧 [Background] Refreshing tools provider cache...');
          await toolsProviderService.refreshToolCache();
          console.log('✅ [Background] Tools provider cache primed');
        } catch (err) {
          console.warn('⚠️ [Background] Tool cache refresh failed:', err);
        }
      }, 5000); // Delay 5 seconds to let window show first

      // StorageInterface already registered above with StorageManager

      // Initialize and register UserInformationService
      const userInformationService =
        container.resolve<UserInformationService>(UserInformationService);
      container.registerInstance('UserInformationService', userInformationService);
      if (employeeManagementService?.setUserInformationService) {
        employeeManagementService.setUserInformationService(userInformationService);
      }
      console.log('✅ User information service initialized');

      // Initialize and register PushNotificationService
      const pushNotificationService =
        container.resolve<PushNotificationService>(PushNotificationService);
      container.registerInstance('PushNotificationService', pushNotificationService);
      if (employeeManagementService?.setPushNotificationService) {
        employeeManagementService.setPushNotificationService(pushNotificationService);
      }
      console.log('✅ Push notification service initialized');

      // UserToolsService already initialized before ToolsProviderService.initialize() above

      // Initialize SubscriptionProxyService
      const subscriptionProxyService = container.resolve<SubscriptionService>(SubscriptionService);
      container.registerInstance('SubscriptionProxyService', subscriptionProxyService);
      console.log('✅ Subscription proxy service initialized');

      // Tunnel integration services removed - using TryCloudflareService directly

      type RemoteAccessState = {
        subdomain: string;
        subdomainHash: string;
        publicKey: string;
        privateKey: string; // Added for RSA signature generation
        fingerprint: string;
        tunnelId?: string;
        tunnelUrl?: string;
        status: 'generated' | 'verified' | 'tunnel-created' | 'enabled';
      };

      const remoteAccessState = new Map<string, RemoteAccessState>();

      console.log('✅ RSA, domain and agent status services initialized');

      // Create MCP HTTP router with simple API key authentication
      // const mcpRouterInstance = await createMCPHttpRouter({});

      // mcpRouter = mcpRouterInstance; // Store the router instance

      console.log('✅ MCP Server started successfully');

      // If running in MCP-only mode (Claude Desktop), skip Express server
      if (isMCPOnly) {
        console.log('🔧 Running in MCP-only mode for Claude Desktop');
        console.log('✅ MCP Service and Express Server started successfully');
        console.log('Available integrations:');
        console.log('  ✅ Google Workspace');
        console.log('✅ All services initialized successfully');
        servicesInitialized = true; // Mark as initialized before returning
        return; // Exit early, don't start Express server or Electron UI
      }

      // Start the Express server.
      const expressStart = Date.now();
      console.log('🚀 Starting Express Server...');

      // Create Express app
      const express = require('express');
      const cors = require('cors');
      const helmet = require('helmet');

      expressApp = express();
      // The desktop window in Dev loads from 127.0.0.1 or the Vite dev server, a different
      // origin from this API. It is listed here; shared routers no longer echo any origin.
      const desktopWindowOrigins = [
        `http://127.0.0.1:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`,
        `http://127.0.0.1:${process.env.VITE_APP_PORT || '6173'}`,
        `http://${process.env.VITE_DESKTOP_APP_HOST || '127.0.0.1'}:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`,
        process.env.VITE_DEV_SERVER_URL,
      ].flatMap(value => {
        try { return value ? [new URL(value).origin] : []; } catch { return []; }
      });
      expressApp.use(createLocalRequestGuard('desktop', desktopWindowOrigins));
      expressApp.use(customerVmHostHttpBoundary);
      // Bundled interface files, the only content served without a credential.
      let publicUi: any = null;
      // A page load of a client route (/chats, /tasks, ...) is a document request, not an
      // API call. Serve the renderer before API routing: /chats also names the "list chats"
      // API, so reloading a chat page returned {"error":"local_sdk_unauthorized"}. Only the
      // static index.html is served here; API requests never send Sec-Fetch-Dest: document.
      let serveRendererDocument: ((req: any, res: any, next: any) => void) | null = null;
      expressApp.use((req: any, res: any, next: any) => {
        if (
          !serveRendererDocument ||
          req.method !== 'GET' ||
          req.headers['sec-fetch-dest'] !== 'document' ||
          !String(req.headers.accept || '').includes('text/html') ||
          req.path.endsWith('.html') ||
          /^\/(?:api|mcp|remote-access|health|__aglit|proxy|assets)(?:\/|$)/.test(req.path)
        ) {
          return next();
        }
        return serveRendererDocument(req, res, next);
      });

      // Debug flag for verbose logging (set DEBUG_LOGS=true to enable full request/response logging)
      const DEBUG_LOGS = process.env.DEBUG_LOGS === 'true' && !isCustomerVmOnlyHost();

      // Add comprehensive request/response logging middleware FIRST
      if (DEBUG_LOGS) {
        expressApp.use((req: any, res: any, next: any) => {
          const startTime = Date.now();

          // Capture the full path immediately before any other middleware can modify it
          const originalPath = req.originalUrl || req.url || req.path;
          const hostHeader = req.get('Host') || '';

          // Capture response data
          const originalSend = res.send;
          const originalJson = res.json;
          const originalEnd = res.end;
          let responseBody = '';

          res.send = function (body: any) {
            responseBody = typeof body === 'string' ? body : JSON.stringify(body);
            return originalSend.call(this, body);
          };

          res.json = function (obj: any) {
            responseBody = JSON.stringify(obj);
            return originalJson.call(this, obj);
          };

          res.end = function (chunk?: any, encoding?: any) {
            if (chunk && !responseBody) {
              responseBody = typeof chunk === 'string' ? chunk : chunk.toString();
            }
            return originalEnd.call(this, chunk, encoding);
          };

          // Log everything in one line when response finishes
          res.on('finish', async () => {
            const duration = Date.now() - startTime;
            const reqBody = req.body ? JSON.stringify(req.body) : '';
            const employeeId = req.resolvedAgent?.employeeId;

            // Build full URL - prefer stable subdomain URL over tunnel URL
            let fullUrl = originalPath;

            if (employeeId && remoteAccessSvc) {
              try {
                // Get the agent's mapping to find the stable subdomain hash
                const mapping = await remoteAccessSvc.getRemoteAccessMapping(employeeId);
                if (mapping?.subdomainHash) {
                  // Use the stable aglit.ai subdomain instead of tunnel URL
                  fullUrl = `https://${mapping.subdomainHash}.aglit.ai${originalPath}`;
                } else {
                  // Fallback to host header
                  const protocol = req.protocol || 'http';
                  fullUrl = hostHeader
                    ? `${protocol}://${hostHeader}${originalPath}`
                    : originalPath;
                }
              } catch (error) {
                // Fallback to host header on error
                const protocol = req.protocol || 'http';
                fullUrl = hostHeader ? `${protocol}://${hostHeader}${originalPath}` : originalPath;
              }
            } else {
              // No agent, use host header
              const protocol = req.protocol || 'http';
              fullUrl = hostHeader ? `${protocol}://${hostHeader}${originalPath}` : originalPath;
            }

            // Add agent context if available
            const agentContext = employeeId ? ` | AGENT: ${employeeId}` : '';

            console.log(
              `📋 [FULL] ${req.method} ${fullUrl} ${res.statusCode} ${duration}ms${agentContext} | REQ_BODY: ${reqBody} | RES_BODY: ${responseBody}`
            );
          });

          next();
        });
      } else {
        // Minimal logging - just method, path, and status code
        expressApp.use((req: any, res: any, next: any) => {
          const startTime = Date.now();
          res.on('finish', () => {
            const duration = Date.now() - startTime;
            const isFrameAsset =
              req.method === 'GET' &&
              (req.path.includes('/frames/frame-') ||
                /\.(jpg|jpeg|png|gif|webp|mp4)$/i.test(req.path));
            if (isFrameAsset && res.statusCode >= 200 && res.statusCode < 400) {
              return;
            }
            // Health checks are polled continuously and are not read by agents.
            if (req.method === 'GET' && req.path === '/health' && res.statusCode < 400) {
              return;
            }
            console.log(`📋 ${req.method} ${req.path} ${res.statusCode} ${duration}ms`);
          });
          next();
        });
      }

      // Set the Express app in RemoteAccessService for router mounting
      const remoteAccessSvc = container.resolve('RemoteAccessService') as RemoteAccessService;
      remoteAccessSvc.setMainExpressApp();

      // CSP middleware with wildcard for *.aglit.ai domains
      // IMPORTANT: Keep in sync with index.html meta CSP - browsers enforce the intersection of both
      expressApp.use((req: any, res: any, next: any) => {
        const csp =
          "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' blob: http://localhost:* http://127.0.0.1:* https://static.cloudflareinsights.com https://www.googletagmanager.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https: file: http://localhost:* http://127.0.0.1:* aglit-ai: https://www.google-analytics.com; media-src 'self' data: blob: http://localhost:* http://127.0.0.1:* https: file: aglit-ai:; connect-src 'self' blob: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:* https://api.anthropic.com https://*.googleapis.com https://accounts.google.com https://cloudflareinsights.com https://www.google-analytics.com https://region1.google-analytics.com https://analytics.google.com https://region1.analytics.google.com https://stats.g.doubleclick.net https://www.googletagmanager.com https://*.aglit.ai wss://*.aglit.ai https://*.trycloudflare.com wss://*.trycloudflare.com; worker-src 'self' blob:; frame-src 'self' http://localhost:* http://127.0.0.1:* https:; form-action 'self' 'unsafe-inline' https://*.aglit.ai https://54742686000f9a2d5423f70e6b01761ebb160ce5.aglit.ai https://*.trycloudflare.com https://claude.ai https://chatgpt.com https://playground.ai.cloudflare.com https://claude.ai;";
        res.setHeader('Content-Security-Policy', csp);

        // DEBUG: Log CSP for HTML requests to help diagnose VRM loading issues
        if (req.path === '/' || req.path.endsWith('.html')) {
          const hasBlobInConnectSrc = csp.includes("connect-src 'self' blob:");
          console.log(`🔒 [CSP] ${req.path} - blob in connect-src: ${hasBlobInConnectSrc}`);
        }

        if (DEBUG_LOGS) {
          console.log('✅ [CSP] Applied CSP with *.aglit.ai wildcard for form-action');
        }
        next();
      });

      // Setup other helmet middleware (without CSP since we handle it above)
      expressApp.use(
        helmet({
          contentSecurityPolicy: false, // Disable helmet CSP since we handle it dynamically
          frameguard: false, // Disable X-Frame-Options to allow our proxy content to be embedded in iframes
          crossOriginResourcePolicy: { policy: 'cross-origin' }, // Allow cross-origin requests for assets
        })
      );
      const desktopAppPort = process.env.VITE_DESKTOP_APP_PORT || '5174';
      console.log(
        `🔧 [CORS] Configuring CORS for desktop app on port: ${desktopAppPort} (from env: ${process.env.VITE_DESKTOP_APP_PORT})`
      );
      // Web app port (console.aglit.ai in prod, localhost:6173 in dev)
      const webAppPort = process.env.VITE_APP_PORT || '6173';
      console.log(
        `🔧 [CORS] Configuring CORS for web app on port: ${webAppPort} (from env: ${process.env.VITE_APP_PORT})`
      );
      expressApp.use(
        cors({
          origin: [
            ...desktopWindowOrigins,
            `http://localhost:${desktopAppPort}`,
            'http://localhost:5174', // Explicit fallback for desktop app
            `http://localhost:${webAppPort}`, // Web app (Anywhere Access iframe)
            'http://localhost:6173', // Explicit fallback for web app
            'http://localhost:5173', // Landing page
            'http://localhost:3000',
          ],
          credentials: true,
        })
      );
      // The allowlist above is this server's whole CORS policy. Shared routers also serve the
      // remote access server, which echoes any origin; they must not widen the policy here.
      expressApp.use((_req: any, res: any, next: any) => {
        res.locals.localApiCorsPolicy = true;
        next();
      });
      expressApp.use(express.json({ limit: '50mb' }));
      expressApp.use(express.urlencoded({ extended: true, limit: '50mb' }));
      // Match standalone guest admission before all local HTTP routers. IPC remains separate.
      expressApp.use(runtimeApiAuthorization);
      // Every other local route needs a credential, declared or not.
      expressApp.use(createLocalApiAuthorization('desktop', () => publicUi));
      expressApp.use('/', createCustomerGuestConsoleRouter());

      // Log request bodies for POST/PUT requests (after body parsing) - only in debug mode
      if (DEBUG_LOGS) {
        expressApp.use((req: any, res: any, next: any) => {
          if (['POST', 'PUT', 'PATCH'].includes(req.method) && req.body) {
            console.log(
              `📥 [REQUEST BODY] ${req.method} ${req.url}:`,
              JSON.stringify(req.body, null, 2)
            );
          }
          next();
        });
      }

      // Setup CSRF middleware for external routers that need REST access
      setupCSRFMiddleware(expressApp);
      console.log('✅ CSRF middleware setup for external REST access');

      // Remote access routing (subdomain, MCP, OAuth, chat) is now handled by
      // the separate Remote Access Server on port 49118
      // This main server only handles local UI and internal API routes

      // Native state outlives source handler generations. This boundary is only
      // enabled by the verified source-profile loader, never an installed app.
      const sourceRouterHandoff = require('../api/native-source-router-handoff').createNativeSourceRouterHandoff(
        process.env.AGLIT_DEV_SOURCE_API === '1', {
          employeeManagementService, toolsProviderService, toolMetricsService, oauthManager,
          storageManager, remoteAccessService, chatHistoryService: sessionService,
          conversationSearchService, userInformationService, pushNotificationService,
          desktopService, desktopCapturerService, terminalService,
        });

      // Create agent and user routers first (needed by chat router)
      console.log('🔧 Creating agent router...');
      const agentRouter = sourceRouterHandoff.construct("/agents", () => createAgentRouter(
        {
          employeeManagementService,
        },
        {
          prefix: 'agents',
        }
      )) as any; // Type as any to access the exposed methods
      console.log('✅ Agent router created');

      // ChatOrchestratorService needed for later use
      const sessionOrchestratorService = container.resolve(ChatOrchestratorService);

      console.log('🔧 Creating user router...');
      const userRouter = sourceRouterHandoff.construct("/user", () => createUserRouter(
        {
          oauthManager,
          toolsProviderService,
          toolMetricsService,
        },
        {
          prefix: 'user',
        }
      ));
      console.log('✅ User router created');

      // Create OAuth router
      console.log('🔧 Creating OAuth router...');
      const oauthRouter = sourceRouterHandoff.construct("/oauth", () => createUserOAuthRouter({
        storageManager: storageManager,
      }));
      console.log('✅ OAuth router created');

      console.log('🔧 Creating canonical user API router...');
      const canonicalUserApiRouter = createCanonicalUserApiRouter(storageManager);
      console.log('✅ Canonical user API router created');

      // Create subscription router
      console.log('🔧 Creating subscription router...');
      const subscriptionRouter = sourceRouterHandoff.construct("/subscriptions", () => createSubscriptionRouter({
        storageManager: storageManager,
      }));
      console.log('✅ Subscription router created');

      // Same installed profile, real native callbacks. Managed/guest/dev entries
      // do not mount customer host approval ingress or initialize its resources.
      // Load native-only dependencies after confirming a packaged Electron entry.
      const customerHostModule = app?.isPackaged && isCustomerHostPackage({
        packaged: true,
        platform: process.platform,
        resourcesPath: process.resourcesPath,
      }) ? await import('./customer-host-session') : undefined;
      const customerRuntime = customerHostModule?.isCustomerHostRuntime();
      const profile = process.env.AGLIT_USER_DATA_PATH;
      // Every Desktop build (Store or downloaded) owns VM setup; local Dev opts in.
      const isDirectVmOwner = () => (app.isPackaged || process.env.AGLIT_LOCAL_DESKTOP_VM === '1') &&
        !customerHostModule && !isCustomerVmOnlyHost() &&
        process.env.AGLIT_LOCAL_GUEST !== '1' &&
        !process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() && profile === storageManager.userDataPath &&
        profile === process.env.AGLIT_USER_DATA_PATH;
      if (profile && isDirectVmOwner() && process.platform === 'darwin' && process.arch === 'arm64') {
        const { createDesktopMacVmModule } = await import('./desktop-mac-vm-module');
        const { registerDesktopVmModule } = await import('../api/src/services/computers/vm');
        registerDesktopVmModule(profile, 'darwin', createDesktopMacVmModule({
          profile, version: app.getVersion(), assertRuntime() {
            if (!isDirectVmOwner()) throw new Error('Original Desktop VM owner required');
          },
        }));
      }
      if (profile && isDirectVmOwner() && process.platform === 'win32' && process.arch === 'x64') {
        const { hasDesktopWindowsVmManifest } = await import('./desktop-windows-vm-runtime');
        if (hasDesktopWindowsVmManifest()) {
          const { createDesktopWindowsVmModule } = await import('./desktop-windows-vm-module');
          const { registerDesktopVmModule } = await import('../api/src/services/computers/vm');
          registerDesktopVmModule(profile, 'win32', createDesktopWindowsVmModule({
            profile, getWindow: () => mainWindow ?? null, assertRuntime() {
              if (!isDirectVmOwner()) throw new Error('Original Desktop VM owner required');
            },
          }));
        } else console.warn('[Desktop VM] Windows VM engine manifest is missing from this build');
      }
      if (isDirectVmOwner()) {
        const { registerVmCliNativeControl } = await import('../api/src/services/sdk/computer-use-control');
        const { executeVmCliControl } = await import('../api/src/services/computers/control');
        const employees = container.resolve(EmployeeManagementService);
        registerVmCliNativeControl(async request => {
          if (!isDirectVmOwner()) throw Error('Original Desktop VM owner required.');
          const employeeId = (await employees.getInstalledEmployee()).id;
          return executeVmCliControl(request, {
            employeeId,
            async assertCurrent() {
              if (!isDirectVmOwner() || (await employees.getInstalledEmployee()).id !== employeeId || !isDirectVmOwner())
                throw Error('The owning Desktop profile or installed employee changed.');
            },
          });
        });
      }
      const customerAccounts = customerRuntime && customerHostModule
        ? (await import('./customer-local-accounts')).mountCustomerLocalAccounts(storageManager, () => {
            if (!customerHostModule.isCustomerHostRuntime()) throw new Error('Packaged customer owner runtime required');
          }, { oauthWindow: () => mainWindow })
        : undefined;
      const customerHostSession = customerRuntime && customerHostModule
        ? customerHostModule.mountCustomerHostSession({
            storage: storageManager,
            chats: sessionService,
            tasks: container.resolve(TaskService),
            origin: `http://localhost:${parseInt(process.env.SERVER_PORT || '49117', 10)}`,
            accounts: ownerId => {
              if (!customerAccounts) throw new Error('Protected customer accounts unavailable');
              return customerAccounts.list(ownerId);
            },
          })
        : undefined;
      if (customerHostSession) {
        container.registerInstance('CustomerHostSessionService', customerHostSession.service);
      }
      // Configure canonical parsers before any pipeline runtime startup.
      if (process.platform === 'win32') {
        const protocol = await import('../../host-setup-shared/src/contracts/customer-host-pipeline-exchange');
        (await import('../api/src/services/core/device-pipeline-runtime')).configureDevicePipelineHostProtocol({
          parseInput: protocol.parseCustomerHostPipelineExchangeInput,
          parseOwner: protocol.parseCustomerHostPipelineOwner,
          parseObservation: protocol.parseCustomerHostPipelineObservation,
        });
      }
      const pipelineRequired = !customerRuntime && !isCustomerVmOnlyHost();
      const pipelineRuntime = await import('../api/src/services/core/device-pipeline-runtime');
      pipelineRuntime.configureDevicePipelineNativeRetirement(pipelineRequired);
      if (pipelineRequired) {
        pipelineRuntime.startDevicePipelineRuntime();
      }
      const customerHostPipelineRouter = process.platform === 'win32'
        ? (await import('../api/src/routers/customer-host-pipeline-router')).createCustomerHostPipelineRouter({
            parseInput: (await import('../../host-setup-shared/src/contracts/customer-host-pipeline-exchange')).parseCustomerHostPipelineExchangeInput,
          }) : undefined;
      const customerHostVmControlRouter = process.env.AGLIT_LOCAL_GUEST === '1'
        ? (await import('../api/src/routers/customer-host-vm-control-router')).createCustomerHostVmControlRouter({
            storage: storageManager, chats: sessionService, tasks: container.resolve(TaskService),
            parseInput: (await import('../../host-setup-shared/src/contracts/customer-host-vm-control')).parseCustomerHostVmControlExchangeInput,
          }) : undefined;
      const customerGuestSessionRouter = process.env.AGLIT_LOCAL_GUEST === '1'
        ? (await import('../api/src/routers/customer-guest-session-router')).createCustomerGuestSessionRouter({
            storage: storageManager, chats: sessionService, tasks: container.resolve(TaskService),
          }) : undefined;
      if (customerAccounts) app.once('before-quit', customerAccounts.dispose);
      const customerGuestConfigurationRouter = process.env.AGLIT_LOCAL_GUEST === '1'
        ? (await import('../api/src/routers/customer-guest-configuration-router')).createCustomerGuestConfigurationRouter(
            new (await import('../api/src/services/user/customer-guest-configuration-service')).CustomerGuestConfigurationService(
              storageManager, employeeManagementService)) : undefined;
      const focusCustomerGuestWindow = async (): Promise<boolean> => {
              if (!customerSetup?.custody) return false;
              const enrolled = await customerSetup.custody.current();
              const status = localMacGuest.getStatus();
              const window = localGuestWindow;
              if (enrolled.state !== 'enrolled' || !enrolled.vmId || status.vmId !== enrolled.vmId ||
                  status.state === 'stopped' || !window || window.isDestroyed() ||
                  window.webContents.isDestroyed()) return false;
              window.show();
              window.focus();
              return true;
      };
      const customerSetup = customerAccounts && customerRuntime
        ? (await import('./customer-setup-main')).mountCustomerSetup({
            storage: storageManager,
            accounts: customerAccounts,
            guestModels: input => import('./customer-guest-model-selection').then(module => module.startCustomerGuestModelSelection(input)),
            window: () => mainWindow,
            origin: `http://localhost:${parseInt(process.env.SERVER_PORT || '49117', 10)}`,
            status: () => localMacGuest.getStatus(),
            startGuest: async options => {
              if (!openCustomerGuest) throw new Error('Customer guest window unavailable');
              return openCustomerGuest(options);
            },
            stopGuest: async () => {
              const status = await localMacGuest.stop();
              const window = localGuestWindow; localGuestWindow = null; window?.close();
              return status;
            },
            focusGuestWindow: focusCustomerGuestWindow,
            openProduct: async () => {
              if (!await focusCustomerGuestWindow()) throw new Error('Start the original mini computer before opening its desktop');
            },
          })
        : undefined;
      if (customerSetup && 'authority' in customerSetup) {
        customerGuestAuthority = customerSetup.authority;
        const custody = customerSetup.custody;
        if (custody && 'tartExecutable' in custody) customerTartResolver = () => custody.tartExecutable();
      }

      // Create user settings router
      console.log('🔧 Creating user settings router...');
      const userSettingsRouter = sourceRouterHandoff.construct("/user/settings", () => createUserSettingsRouter({
        userService: userInformationService,
        storageManager: storageManager,
        localAccounts: customerAccounts ? ownerId => customerAccounts.list(ownerId) : undefined,
      }));
      console.log('✅ User settings router created');

      // Create public API router
      console.log('🔧 Creating public API router...');
      const publicApiRouter = sourceRouterHandoff.construct("/public", () => createPublicApiRouter({
        employeeManagementService,
        sessionsService: sessionService,
        conversationSearchService,
        userService: userInformationService,
        storageManager: storageManager,
        remoteAccessService,
      }));
      console.log('✅ Public API router created');

      // Create remote user access router (OAuth-authenticated full user access)
      console.log('🔧 Creating remote user access router...');
      const remoteUserAccessRouter = sourceRouterHandoff.construct("/remote-user-access", () => createRemoteUserAccessRouter({
        employeeManagementService,
        sessionsService: sessionService,
        userService: userInformationService,
        storageManager: storageManager,
        remoteAccessService,
      }));
      console.log('✅ Remote user access router created');

      // Create push notification router (OAuth-authenticated device registration)
      console.log('🔧 Creating push notification router...');
      const pushNotificationRouter = sourceRouterHandoff.construct("/me/push", () => createPushNotificationRouter({
        userService: userInformationService,
        storageManager: storageManager,
        pushNotificationService,
      }));
      console.log('✅ Push notification router created');

      // Create and mount the system router
      const systemRouter = sourceRouterHandoff.construct("/system", () => createSystemRouter({ storageManager }));

      // Create and mount the performance metrics router
      console.log('🔧 Creating performance metrics router...');
      const performanceMetricsRouter = sourceRouterHandoff.construct("/performance", () => createPerformanceMetricsRouter());
      console.log('✅ Performance metrics router created');

      // Create and mount the remote access management router
      const remoteAccessRouter = sourceRouterHandoff.construct("/remote-access", () => createRemoteAccessManagementRouter());

      // Create and mount the setup router
      const setupRouter = sourceRouterHandoff.construct("/system/setup", () => createSetupRouter({
        enableSetupAPI: true,
      }));

      // Create and mount the desktop session router
      const desktopSessionRouter = sourceRouterHandoff.construct("/desktop-sessions", () => createDesktopSessionRouter({
        desktopService,
        desktopCapturerService,
      }));

      // Note: Terminal profile and desktop app profile routers removed
      // Functionality migrated to first-party tools (see tool-schemas/system.yaml)

      // Create and mount the terminal sessions router
      const terminalSessionsRouter = sourceRouterHandoff.construct("/terminal/sessions", () => createTerminalSessionsRouter({
        terminalService,
      }));

      // Note: live-stream-interaction routes are now mounted inside chats router

      // Create and mount the chats router (combines session history + provider invocation functionality)
      // All dependencies are resolved from the DI container
      console.log('🔧 Creating chats router...');
      const chatsRouter = sourceRouterHandoff.construct("/chats", () => createChatsRouter());
      console.log('✅ Chats router created');

      // Conversation search indexing is lazy. Eager startup indexing used to hydrate complete
      // tool outputs and terminal buffers from every changed session before the app was usable.
      // Search requests invoke the bounded indexer only when the user actually searches.

      console.log('🔧 Creating session assets router...');
      const liveStreamStateServiceForAssets =
        container.resolve<StreamStateRepository>('StreamStateRepository');
      const buildSessionAssetsRouter = (prefix: string) => sourceRouterHandoff.construct("/session-assets", () => createSessionAssetsRouter(
        {
          storageManager,
          liveStreamStateService: liveStreamStateServiceForAssets,
          captureLatestDeviceFrame: async () => {
            const windowRecordingService =
              container.resolve<WindowRecordingService>(WindowRecordingService);
            const displayIndex = windowRecordingService.getPrimaryDisplayIndex();
            return windowRecordingService.captureDisplayScreenshotBuffer(displayIndex, {
              format: 'jpeg',
              quality: 82,
              width: 360,
              height: 225,
              sessionId: 'device-latest-frame',
            });
          },
        },
        {
          prefix,
        }
      ));
      const sessionAssetsRouter = buildSessionAssetsRouter('session-assets');
      const privateAssetsRouter = buildSessionAssetsRouter('assets');
      console.log('✅ Session assets router created');

      console.log('🔧 Creating session live stream router...');
      // Services already registered earlier - just resolve them
      const liveStreamEventStoreForRouter =
        container.resolve<LiveStreamEventStore>(LiveStreamEventStore);
      const liveStreamStateServiceForRouter =
        container.resolve<StreamStateRepository>('StreamStateRepository');

      const sessionLiveStreamRouter = sourceRouterHandoff.construct("/session-live-streams", () => createSessionLiveStreamRouter(
        {
          liveStreamEventStore: liveStreamEventStoreForRouter,
          liveStreamStateService: liveStreamStateServiceForRouter,
          terminalService,
        },
        {
          prefix: 'session-live-streams',
        }
      ));
      console.log('✅ Session live stream router created');

      console.log('🔧 Creating bug report router...');

      console.log('✅ Bug report router created');

      // Create and mount the tasks router
      console.log('🔧 Creating tasks router...');
      const taskService = container.resolve<TaskService>(TaskService);
      const taskScheduler = container.resolve(TaskExecutionService);
      // TaskExecutionService uses a cross-generation PID lease, so candidates may start it
      // safely. Disabling every supervised generation leaves managed deployments without any
      // scheduler because the lightweight supervisor intentionally does not load app services.
      const disableTaskScheduler = process.env.AGLIT_DISABLE_TASK_SCHEDULER === '1';
      const disableEvaluationPublisher =
        process.env.AGLIT_DISABLE_EVALUATION_PUBLISHER === '1' ||
        process.env.AGLIT_SUPERVISED_GENERATION === '1';
      // Start evaluation publisher (daily)
      if (!disableEvaluationPublisher) {
        try {
          resolveEvaluationPublisher()?.start();
        } catch (error) {
          console.warn('⚠️ [App] Failed to start evaluation publisher:', error);
        }
      }
      if (!disableTaskScheduler) {
        taskScheduler.start();
      }
      // Cleanup only after a quit has survived the supervised generation's before-quit guard.
      // Electron invokes before-quit listeners in registration order, so doing this work there
      // stopped the scheduler before the later generation guard could reject an incidental quit.
      app?.on?.('will-quit', async () => {
        customerSetup?.dispose();
        disposeDesktopWebAuthn?.();
        disposeDesktopWebAuthn = null;
        if (customerHostSession) await customerHostSession.dispose();
        console.log('🛑 [App] Shutting down services...');
        taskScheduler.stop();
        try {
          resolveEvaluationPublisher()?.stop();
        } catch (error) {
          console.warn('⚠️ [App] Failed to stop evaluation publisher:', error);
        }

        // Shut down remote access resources (gateway proxies, tunnels, heartbeats)
        try {
          const remoteAccessService = container.resolve(RemoteAccessService);
          await remoteAccessService.shutdown();
        } catch (error) {
          console.warn(
            '⚠️ [App] Failed to shutdown remote access service:',
            error instanceof Error ? error.message : error
          );
        }

        stopSdkXpcBroker();
        stopSdkConsentServer();
        stopLocalSdkServer(localSdkServer);
      });

      // Task router removed - functionality consolidated into p1_system_task tool

      // Remote MCP state management (security-first: disabled by default)
      let remoteMCPEnabled = false;
      let activeRouterPaths: string[] = [];

      // Security-first: only enable remote MCP when explicitly requested
      const enableRemoteMCP = async () => {
        if (remoteMCPEnabled) {
          console.log('⚠️ Remote MCP already enabled');
          return { success: false, message: 'Remote MCP already enabled' };
        }

        try {
          console.log('🔐 Enabling remote MCP access...');

          // No OAuth routers needed - all OAuth functionality is in mcp-http-router
          activeRouterPaths = [];
          remoteMCPEnabled = true;

          console.log('✅ Remote MCP access enabled');
          return {
            success: true,
            message: 'Remote MCP access enabled',
            timestamp: new Date().toISOString(),
            endpoints: activeRouterPaths,
          };
        } catch (error) {
          console.error('❌ Failed to enable remote MCP:', error);
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      };

      // Security: immediate disable capability
      const disableRemoteMCP = async () => {
        if (!remoteMCPEnabled) {
          console.log('⚠️ Remote MCP already disabled');
          return { success: false, message: 'Remote MCP already disabled' };
        }

        try {
          console.log('🛑 Disabling remote MCP access...');

          // OAuth tokens are managed by mcp-http-router - no cleanup needed

          // Remove routers from Express app (note: this is a simplified approach)
          // In production, you'd want a more sophisticated router management system
          activeRouterPaths.forEach(path => {
            try {
              const routerIndex = (expressApp._router?.stack || []).findIndex(
                (layer: any) => layer.regexp && layer.regexp.test(path)
              );
              if (routerIndex !== -1) {
                expressApp._router.stack.splice(routerIndex, 1);
              }
            } catch (routerError) {
              console.warn(`⚠️ Could not remove router for path ${path}:`, routerError);
            }
          });

          // Reset state
          remoteMCPEnabled = false;
          activeRouterPaths = [];

          console.log('✅ Remote MCP access disabled');
          return {
            success: true,
            message: 'Remote MCP access disabled',
            timestamp: new Date().toISOString(),
          };
        } catch (error) {
          console.error('❌ Failed to disable remote MCP:', error);
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Unknown error',
          };
        }
      };

      const emergencyKillRemoteMCP = async () => {
        console.log('🚨 EMERGENCY: Terminating all remote MCP access');
        const result = await disableRemoteMCP();

        // Additional emergency measures
        killCloudflaredProcesses();

        return { ...result, emergency: true };
      };

      const emergencyKillSwitch = async () => {
        console.log('🚨 EMERGENCY: Activating full Aglit kill switch');

        let remoteMcpResult: Record<string, unknown> | null = null;
        try {
          remoteMcpResult = await disableRemoteMCP();
        } catch (error) {
          console.warn('⚠️ [EmergencyKill] Failed to disable remote MCP before kill:', error);
        }

        const result = await emergencyKillAllAglitProcesses();
        return {
          ...result,
          remoteMcpDisabled: Boolean(remoteMcpResult?.success),
          remoteMcp: remoteMcpResult ?? undefined,
        };
      };

      // Connect remote MCP control functions to system router
      if (typeof systemRouter.setRemoteMCPCallbacks === 'function') {
        sourceRouterHandoff.configure('/system', systemRouter, (router: ReturnType<typeof createSystemRouter>) => router.setRemoteMCPCallbacks({
          enable: enableRemoteMCP,
          disable: disableRemoteMCP,
          emergency: emergencyKillRemoteMCP,
          status: () => ({
            enabled: remoteMCPEnabled,
            available: true,
            activeRouterPaths: activeRouterPaths,
            timestamp: new Date().toISOString(),
          }),
        }));
        console.log('✅ Remote MCP control callbacks registered with system router');
      } else {
        console.warn('⚠️ System router does not support remote MCP callbacks');
      }

      if (typeof systemRouter.setEmergencyKillSwitchCallbacks === 'function') {
        sourceRouterHandoff.configure('/system', systemRouter, (router: ReturnType<typeof createSystemRouter>) => router.setEmergencyKillSwitchCallbacks({
          activate: emergencyKillSwitch,
        }));
        console.log('✅ Emergency kill switch callbacks registered with system router');
      } else {
        console.warn('⚠️ System router does not support emergency kill switch callbacks');
      }

      // 404 handler (removed verbose logging)

      // Add health check endpoint
      expressApp.get('/health', async (req: any, res: any) => {
        res.json({
          status: 'ok',
          localGuestSafe: await nativeExecutionAdmission.isCustomerGuestSafe(),
          generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
          timestamp: new Date().toISOString(),
          buildInfo: getDesktopBuildInfoSummary(),
          mcpServer: 'running',
          services: ['mcp', 'agents', 'models', 'chat'],
        });
      });

      // Add batch agent status endpoint for efficient polling
      expressApp.post('/api/agent-status/batch', async (req: any, res: any) => {
        try {
          const { employeeIds } = req.body;
          if (!Array.isArray(employeeIds)) {
            return res.status(400).json({ error: 'employeeIds must be an array' });
          }

          const statusMap: Record<string, any> = {};

          for (const employeeId of employeeIds) {
            const status = await remoteAccessService.ensureAgentStatus(employeeId);

            statusMap[employeeId] = status
              ? {
                  isOnline: status.isOnline,
                  lastHeartbeat: status.lastHeartbeat,
                  employeeId: status.employeeId,
                  subdomainHash: status.subdomainHash,
                }
              : {
                  isOnline: false,
                  lastHeartbeat: null,
                  employeeId,
                  subdomainHash: null,
                };
          }

          res.json(statusMap);
        } catch (error: any) {
          console.error('❌ [AGENT_STATUS_BATCH] Error:', error);
          res.status(500).json({ error: 'Internal server error' });
        }
      });

      // Add agent status endpoint for OnlineStatusIndicator (single agent compatibility)
      expressApp.get('/api/agent-status/:employeeId', async (req: any, res: any) => {
        try {
          const { employeeId } = req.params;
          // Reduced log verbosity - only log for single agent requests
          // console.log(`📊 [AGENT_STATUS] Getting status for agent: ${employeeId}`);

          const status = await remoteAccessService.ensureAgentStatus(employeeId);

          if (!status) {
            console.log(
              `📊 [AGENT_STATUS] Agent ${employeeId} not registered for remote access, returning offline`
            );
            res.json({
              isOnline: false,
              lastHeartbeat: null,
            });
            return;
          }

          console.log(`📊 [AGENT_STATUS] Agent ${employeeId} status:`, {
            isOnline: status.isOnline,
            lastHeartbeat: status.lastHeartbeat.toISOString(),
          });

          res.json({
            isOnline: status.isOnline,
            lastHeartbeat: status.lastHeartbeat.toISOString(),
          });
        } catch (error) {
          console.error(
            `❌ [AGENT_STATUS] Failed to get agent status for ${req.params.employeeId}:`,
            error
          );
          res.status(500).json({
            error: 'Failed to get agent status',
            isOnline: false,
            lastHeartbeat: null,
          });
        }
      });

      // Mount routers
      // IMPORTANT: Mount parameterized routes BEFORE static routes for proper matching

      // Shared subdomain app removed - each agent now has its own Express app with OAuth
      // OAuth endpoints are handled by RemoteAccessService per-agent Express apps

      // Mount MCP router with versioned URL structure: /employee-id/versions/version-id/mcp/*
      // expressApp.use('/:employeeId/versions/:versionId/mcp', (req: any, res: any, next: any) => {
      //   // Skip if employeeId matches reserved static route names
      //   const { employeeId, versionId } = req.params;
      //   const reservedNames = ['mcp', 'agents', 'users', 'chats', 'models', 'proxy', 'health'];

      //   if (reservedNames.includes(employeeId)) {
      //     return next('route');
      //   }

      //   // Add agent and version info to request for MCP router to use
      //   req.employeeId = employeeId;
      //   req.agentVersion = versionId;
      //   console.log(`🔍 [MCP Route] Matched versioned agent route with employeeId: ${employeeId}, version: ${versionId}`);
      //   next();
      // }, mcpRouterInstance);

      // Mount static routes AFTER parameterized routes
      // Helper function to validate router before mounting
      const validateAndMountRouter = (path: string, router: any, name: string) => {
        if (typeof router === 'function') {
          expressApp.use(path, sourceRouterHandoff.wrap(path, router, name));
        } else {
          console.error(`❌ Invalid ${name} router - not a function:`, router);
          throw new Error(`${name} router is not a valid Express router function`);
        }
      };

      // validateAndMountRouter('/mcp', mcpRouterInstance, 'MCP'); // Direct MCP path for external clients
      validateAndMountRouter('/agents', agentRouter, 'Agents');
      validateAndMountRouter('/api/agents', agentRouter, 'Agents (API compatibility)');
      validateAndMountRouter('/user/settings', userSettingsRouter, 'User Settings');
      if (customerHostPipelineRouter)
        validateAndMountRouter('/', customerHostPipelineRouter, 'Original Host Pipeline Exchange');
      if (customerHostVmControlRouter)
        validateAndMountRouter('/', customerHostVmControlRouter, 'Original Host VM Control');
      if (customerGuestSessionRouter)
        validateAndMountRouter('/', customerGuestSessionRouter, 'Customer Guest Session Authority');
      if (customerGuestConfigurationRouter)
        validateAndMountRouter('/', customerGuestConfigurationRouter, 'Customer Guest Configuration');
      if (customerAccounts) {
        validateAndMountRouter('/local-model-accounts', customerAccounts.router, 'Protected Local Model Accounts');
      }
      if (customerHostSession) {
        validateAndMountRouter('/', customerHostSession.router, 'Customer Host Session');
      }
      validateAndMountRouter('/user', userRouter, 'User');
      validateAndMountRouter('/', canonicalUserApiRouter, 'Canonical User API');
      validateAndMountRouter(
        '/api',
        canonicalUserApiRouter,
        'Canonical User API (API compatibility)'
      );
      validateAndMountRouter('/oauth', oauthRouter, 'OAuth');
      validateAndMountRouter('/api', oauthRouter, 'OAuth API');
      validateAndMountRouter('/subscriptions', subscriptionRouter, 'Subscription');
      validateAndMountRouter('/public', publicApiRouter, 'Public API');
      validateAndMountRouter('/remote-user-access', remoteUserAccessRouter, 'Remote User Access');
      validateAndMountRouter('/me/push', pushNotificationRouter, 'Push Notifications');
      // Mount setup routes before the broader /system router so the specific
      // /system/setup paths aren't swallowed by the generic handler.
      validateAndMountRouter('/system/setup', setupRouter, 'Setup');
      validateAndMountRouter('/setup', setupRouter, 'Setup (Legacy)');
      validateAndMountRouter('/system', systemRouter, 'System');
      validateAndMountRouter('/models', sourceRouterHandoff.construct("/models", () => createLocalModelConnectionsRouter(storageManager)), 'Local Model Settings');
      registerLocalFolderSyncCatalogRoute(storageManager);
      validateAndMountRouter('/remote-access', remoteAccessRouter, 'Remote Access');
      // Note: live-stream-interactions is now mounted inside chats router at /chats/live-streams

      // Note: /chat route is now handled by the separate Remote Access Server on port 49118
      // Note: /browser-profiles, /terminals/profiles, /desktop-app-profiles routes
      // migrated to first-party tools (see tool-schemas/system.yaml)

      validateAndMountRouter('/desktop-sessions', desktopSessionRouter, 'Desktop Session');
      // Mount unified chats router (session history + provider invocation)
      validateAndMountRouter('/chats', chatsRouter, 'Chats');
      validateAndMountRouter('/api/chats', chatsRouter, 'Chats (API compatibility)');
      // The hidden capture renderer uses the bundled frontend too. Its public
      // CSS/JS must not enter the private session-asset authorization middleware.
      const customerDevelopmentRenderer=mountCustomerDevelopmentRenderer(expressApp);
      mountDesktopBundledAssets(expressApp, resolveDesktopDistDir(), app?.isPackaged === true);
      const bundledUi = express.Router();
      mountCustomerDevelopmentRenderer(bundledUi);
      mountDesktopBundledAssets(bundledUi, resolveDesktopDistDir(), app?.isPackaged === true);
      validateAndMountRouter('/assets', privateAssetsRouter, 'Private Assets');
      validateAndMountRouter('/session-assets', sessionAssetsRouter, 'Session Assets');
      validateAndMountRouter(
        '/session-live-streams',
        sessionLiveStreamRouter,
        'Session Live Streams'
      );
      // Session layouts router removed (deprecated)
      // VM routers removed - VMs too slow and can't screenshare
      // Domain router removed - functionality consolidated into RemoteAccessService
      // OAuth Server router removed - OAuth discovery handled by MCP router
      validateAndMountRouter('/terminal/sessions', terminalSessionsRouter, 'Terminal Sessions');

      sourceRouterHandoff.start();
      app?.once('will-quit', () => { void sourceRouterHandoff.close(); });

      // Cleanup endpoint for finalizing sessions on MCP server shutdown
      expressApp.post('/cleanup', async (req: any, res: any) => {
        try {
          console.log('🧹 [Main] /cleanup requested - will finalize all active sessions');

          if (!(app as any).isQuitting) {
            console.warn('⚠️ [Main] /cleanup ignored (app is not shutting down)');
            res.json({
              success: true,
              total: 0,
              message: 'Cleanup skipped (app not shutting down)',
              timestamp: new Date().toISOString(),
            });
            return;
          }

          // Get active session count before responding
          const activeSessions = getActiveProviderInvocations();
          console.log(`🧹 [Main] Found ${activeSessions.length} active sessions to finalize`);

          // Respond immediately so UI doesn't get stuck
          res.json({
            success: true,
            total: activeSessions.length,
            message: 'Cleanup initiated in background',
            timestamp: new Date().toISOString(),
          });

          // Do finalization work in background after responding
          setImmediate(async () => {
            try {
              // Resolve services from container
              const liveStreamControllerService = container.resolve(LiveStreamControllerService);
              const liveStreamEventStore = container.resolve(LiveStreamEventStore);
              const storageManager = container.resolve<any>('StorageManager');

              // Resolve optional services for finalization
              let terminalService: any;
              try {
                terminalService = container.resolve<any>('TerminalService');
              } catch {
                terminalService = undefined;
              }

              let desktopService: any;
              try {
                desktopService = container.resolve<any>('DesktopService');
              } catch {
                desktopService = undefined;
              }

              let desktopCapturerService: any;
              try {
                desktopCapturerService = container.resolve<any>('WindowRecordingService');
              } catch {
                desktopCapturerService = undefined;
              }

              // Finalize each session
              const finalizedSessions: string[] = [];
              const errors: Array<{ sessionId: string; error: string }> = [];

              for (const session of activeSessions) {
                if (!session.sessionId || !session.employeeId) {
                  console.warn(
                    '⚠️ [Main] Skipping session with missing sessionId or employeeId:',
                    session
                  );
                  continue;
                }

                try {
                  console.log(
                    `🧹 [Main] Finalizing session ${session.sessionId} for agent ${session.employeeId}`
                  );

                  const gracefullyFinished = await waitForSessionCompletion(
                    session.sessionId,
                    3600000
                  );
                  if (!gracefullyFinished) {
                    console.log(
                      `⏱️ [Main] Session ${session.sessionId} still active after grace period – forcing termination`
                    );
                    killProcessBySessionId(session.sessionId, 'SIGTERM');
                  } else {
                    console.log(
                      `✅ [Main] Session ${session.sessionId} completed during cleanup grace period`
                    );
                  }

                  // Finalize session replay
                  await liveStreamControllerService.finalizeSessionBeforeCancel({
                    sessionId: session.sessionId,
                    employeeId: session.employeeId,
                    desktopService,
                    desktopCapturerService,
                    terminalService,
                    storageManager,
                  });

                  // Record session_stop event
                  const stopTimestamp = Date.now();
                  const stopEvent: LiveStream = {
                    type: 'session_stop',
                    streamId: session.sessionId,
                    appId: 'session',
                    appName: 'Session',
                    windowId: session.sessionId,
                    windowName: 'Session',
                    status: 'ended',
                    timestamp: stopTimestamp,
                    sessionId: session.sessionId,
                    employeeId: session.employeeId,
                  };

                  await liveStreamEventStore.appendEvent(
                    session.employeeId,
                    session.sessionId,
                    stopEvent
                  );

                  // Emit event to session
                  emitEventToSession(session.sessionId, {
                    type: 'session_stop',
                    status: 'stopped',
                    reason: 'cleanup',
                    timestamp: new Date(stopTimestamp).toISOString(),
                    employeeId: session.employeeId,
                    sessionId: session.sessionId,
                  });

                  // Clean up persisted invocations
                  removePersistedInvocationsForSession(session.sessionId);

                  finalizedSessions.push(session.sessionId);
                  console.log(`✅ [Main] Successfully finalized session ${session.sessionId}`);
                } catch (error: any) {
                  const errorMsg = error?.message || 'Unknown error';
                  console.warn(`⚠️ [Main] Failed to finalize session ${session.sessionId}:`, error);
                  errors.push({ sessionId: session.sessionId, error: errorMsg });
                }
              }

              console.log(
                `🧹 [Main] Cleanup complete: finalized ${finalizedSessions.length} of ${activeSessions.length} sessions`
              );
              if (errors.length > 0) {
                console.warn(`⚠️ [Main] Cleanup had ${errors.length} errors:`, errors);
              }
            } catch (error: any) {
              console.warn('⚠️ [Main] Background cleanup failed:', error);
            }
          });
        } catch (error: any) {
          console.warn('⚠️ [Main] Cleanup handler failed:', error);
          res.status(500).json({
            success: false,
            error: error?.message || 'Failed to perform cleanup',
            timestamp: new Date().toISOString(),
          });
        }
      });

      // Register global IPC handler for all routers
      BaseRouter.registerGlobalIPCHandler(isOwnedLocalProductFrame);
      ipcMain.removeHandler('desktop-vm:available');
      ipcMain.handle('desktop-vm:available', async (event: IpcMainInvokeEvent) => {
        const vmPlatform = process.platform === 'darwin' || process.platform === 'win32' ? process.platform : null;
        const gate = !vmPlatform ? 'platform' : !profile ? 'profile' : !isDirectVmOwner() ? 'owner'
          : !isOwnedLocalProductFrame(event.sender, event.senderFrame) ? 'frame' : null;
        if (gate || !vmPlatform || !profile) {
          console.warn(`[Desktop VM] Setup unavailable: ${gate} check failed`);
          return false;
        }
        const { desktopVmModule } = await import('../api/src/services/computers/vm');
        const module = desktopVmModule(profile, vmPlatform);
        if (!module) console.warn(`[Desktop VM] Setup unavailable: no ${vmPlatform} VM engine registered`);
        const admission = await module?.checkAvailability?.();
        return admission?.ok === true && isDirectVmOwner() &&
          isOwnedLocalProductFrame(event.sender, event.senderFrame);
      });
      ipcMain.removeHandler('desktop-vm:control');
      ipcMain.handle('desktop-vm:control', async (event: IpcMainInvokeEvent, request: unknown) => {
        const sender = event.sender;
        const frame = event.senderFrame;
        const assertFrame = () => {
          if ((process.platform !== 'darwin' && process.platform !== 'win32') || !isDirectVmOwner() || !isOwnedLocalProductFrame(sender, frame) ||
              !frame || new URL(frame.url).pathname !== '/setup/local-employee')
            throw Error('Virtual machine controls require the original Desktop setup window.');
        };
        assertFrame();
        const { requireApplicationAuthorization } = await import('../api/src/services/user/account-server-service');
        const { executeDesktopVmControl } = await import('../api/src/services/computers/control');
        const storage = container.resolve(FileStorageManager);
        const employees = container.resolve(EmployeeManagementService);
        const account = await requireApplicationAuthorization(storage);
        const employeeId = (await employees.getInstalledEmployee()).id;
        const assertCurrent = async () => {
          assertFrame();
          const employee = await employees.getInstalledEmployee();
          const current = await requireApplicationAuthorization(storage);
          if (current.origin !== account.origin || current.session.user.id !== account.session.user.id || employee.id !== employeeId)
            throw Error('The Desktop account or installed employee changed. Reopen Virtual machines.');
          assertFrame();
        };
        return executeDesktopVmControl(request, { employeeId, assertCurrent });
      });
      const localChatSettings = container.resolve(SystemSettingsService);
      logStartupMilestone('native_execution_admission_start');
      await localChatSettings.admitLocalExecution().catch(() => {});
      logStartupMilestone('native_execution_admission_end');
      // Account bootstrap is available before a chat/session exists, only to the
      // same owned product frame admitted for native local presentation.
      ipcMain.removeHandler('account-server:manage');
      ipcMain.removeHandler('account-server:dev-email');
      ipcMain.handle('account-server:dev-email', async (event: IpcMainInvokeEvent, input: unknown) => {
        if (!event.senderFrame || !isOwnedLocalProductFrame(event.sender, event.senderFrame))
          throw Error('Email sign-in requires the local Aglit window.');
        const { localDevEmailSignIn } = await import('../api/src/services/user/account-server-service');
        return localDevEmailSignIn(container.resolve(FileStorageManager), input);
      });
      ipcMain.handle('account-server:manage', async (event: IpcMainInvokeEvent, input: unknown) => {
        if (!event.senderFrame || !isOwnedLocalProductFrame(event.sender, event.senderFrame))
          throw new Error('Account server setup requires the local Aglit window.');
        const { accountServerController } = await import('../api/src/services/user/account-server-service');
        return accountServerController(container.resolve(FileStorageManager)).run(input as import('../../host-setup-shared/src/account-server/controller').AccountServerAction);
      });
      registerNativeChatReads({
        ipcMain,
        ownsFrame: isOwnedLocalProductFrame,
        routingEpoch: () => localChatSettings.getLocalChatReadEpoch(),
        admitRead: () => localChatSettings.admitLocalExecution(),
        deviceId: async () => getLocalSessionDeviceId(),
        subscribeRouting: listener => localChatSettings.subscribeLocalChatRouting(listener),
        read: path => BaseRouter.handleApiRequest({ method: 'GET', path }, { isIpc: true }),
      });

      try {
        const sdkHandle = startLocalSdkServer({
          onConfigChanged: updatedConfig => {
            localSdkServerConfig = updatedConfig;
            startSdkXpcBroker();
          },
        });
        localSdkServer = sdkHandle?.server ?? null;
        localSdkServerConfig = sdkHandle?.config ?? null;
        if (localSdkServer?.listening) recordDesktopStartupPhase('sdk_ipc_ready');
        else localSdkServer?.once('listening', () => recordDesktopStartupPhase('sdk_ipc_ready'));
        startSdkConsentServer();
        startSdkXpcBroker();
      } catch (error) {
        console.warn('⚠️ [LocalSDK] Failed to start local SDK IPC server:', error);
      }

      // Source model admission needs the private IPC credential written above.
      logStartupMilestone('source_model_catalog_start');
      await mountSourceDevelopmentModelCatalog();
      logStartupMilestone('source_model_catalog_end');

      // Add installation info endpoint directly
      expressApp.get('/installation-info', (req: any, res: any) => {
        try {
          const installationInfo = {
            appInstallationPath: PathManager.getAppInstallationPath(),
            mcpStandalonePath: PathManager.getMCPStandalonePath(),
            mcpStandaloneRelativePath: PathManager.getMCPStandaloneRelativePath(),
            nodeExecutablePath: PathManager.getNodeExecutablePath(),
            environment: {
              AGLIT_AI_PATH: process.env.AGLIT_AI_PATH || null,
              NODE_ENV: process.env.NODE_ENV || 'production',
            },
          };

          console.log('📍 [Main] Installation info requested:', installationInfo);

          res.json({
            success: true,
            installation: installationInfo,
            timestamp: new Date().toISOString(),
          });
        } catch (error) {
          console.error('❌ [Main] Failed to get installation info:', error);
          res.status(500).json({
            success: false,
            error: error instanceof Error ? error.message : 'Failed to get installation info',
            timestamp: new Date().toISOString(),
          });
        }
      });

      // App focus endpoint
      expressApp.post('/app/focus', async (req: any, res: any) => {
        try {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
            if (app) app.focus({ steal: true }); // macOS specific
          }
          res.json({ success: true });
        } catch (error) {
          res.status(500).json({ success: false, error: 'Failed to focus app' });
        }
      });

      // Serve screenshots statically
      const screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
      expressApp.use(
        '/screenshots',
        express.static(screenshotDir, {
          maxAge: '1h', // Cache for 1 hour
          setHeaders: (res: any) => {
            res.set('Access-Control-Allow-Origin', '*');
            res.set('Access-Control-Allow-Methods', 'GET');
            res.set('Access-Control-Allow-Headers', 'Content-Type');
          },
        })
      );

      // Serve built frontend assets statically (images, CSS, JS)
      // Always serve static files - needed for published chat pages even in dev mode.
      // Use the shared dist resolver so packaged runtime does not fall back to a stale extracted bundle.
      const distDir = resolveDesktopDistDir();
      console.log(`📁 [STATIC] Serving static assets from: ${distDir}`);

      const serveRemoteDesktopHostPage = (_req: any, res: any, next: any) => {
        const indexPath = path.join(resolveDesktopDistDir(), 'index.html');
        try {
          if (fs.existsSync(indexPath)) {
            console.log('📄 [RemoteDesktopWebRtc] Serving isolated host page');
            res.type('html').send(fs.readFileSync(indexPath, 'utf8'));
            return;
          }
        } catch (error) {
          console.warn('[RemoteDesktopWebRtc] Failed to serve isolated host page:', error);
        }
        next();
      };
      expressApp.get('/remote-desktop-host', serveRemoteDesktopHostPage);
      bundledUi.get('/remote-desktop-host', serveRemoteDesktopHostPage);

      // In packaged app, serve from the unpacked directory FIRST for large binary files (VRM, FBX models)
      // These are extracted via asarUnpack in electron-builder config to avoid streaming issues with asar
      // The unpacked middleware must come first so it takes precedence for files that exist in both locations
      if (app?.isPackaged && distDir.includes('.asar')) {
        const unpackedDistDir = distDir.replace('.asar', '.asar.unpacked');
        console.log(`📁 [STATIC] Serving unpacked assets (priority) from: ${unpackedDistDir}`);
        const unpackedUiFiles = express.static(unpackedDistDir, {
          maxAge: 0,
          setHeaders: (res: any) => {
            res.set('Access-Control-Allow-Origin', '*');
            res.set('Access-Control-Allow-Methods', 'GET');
            res.set('Access-Control-Allow-Headers', 'Content-Type');
            res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.set('Pragma', 'no-cache');
          },
        });
        expressApp.use('/', unpackedUiFiles);
        bundledUi.use('/', unpackedUiFiles);
      }

      // Serve from the main dist directory (inside asar for packaged app)
      const uiFiles = express.static(distDir, {
        maxAge: 0,
        setHeaders: (res: any) => {
          res.set('Access-Control-Allow-Origin', '*');
          res.set('Access-Control-Allow-Methods', 'GET');
          res.set('Access-Control-Allow-Headers', 'Content-Type');
          res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.set('Pragma', 'no-cache');
        },
      });
      expressApp.use('/', uiFiles);
      bundledUi.use('/', uiFiles);
      publicUi = bundledUi;

      const serveRendererIndex = (req: any, res: any, next: any) => {
        if(customerDevelopmentRenderer){void customerDevelopmentRenderer(req,res);return;}
        const indexPath = path.join(distDir, 'index.html');
        if (fs.existsSync(indexPath)) {
          console.log(`📄 [SPA] Serving index.html for client route: ${req.path}`);
          // HTTP client routes resolve Vite's relative assets from the origin root.
          const html = fs.readFileSync(indexPath, 'utf8');
          res.type('html').send(html.replace(/<head(?:\s[^>]*)?>/i, '$&<base href="/">'));
        } else {
          next();
        }
      };
      serveRendererDocument = serveRendererIndex;

      // SPA fallback - serve index.html for client-side routes
      // This ensures React Router routes work in production when served by Express
      // Note: Using {*splat} syntax for path-to-regexp v8+ compatibility ('*' alone is no longer valid)
      expressApp.get('{*splat}', (req: any, res: any, next: any) => {
        // Skip API routes and other server endpoints
        if (
          req.path.startsWith('/api/') ||
          req.path.startsWith('/mcp/') ||
          req.path.startsWith('/remote-access/api/') ||
          req.path.startsWith('/agents/') ||
          req.path.startsWith('/chats/') ||
          req.path.startsWith('/health') ||
          req.path.startsWith('/users/') ||
          req.path.startsWith('/models/') ||
          req.path.startsWith('/proxy/') ||
          req.path.startsWith('/system/') ||
          req.path.startsWith('/domains/') ||
          req.path.startsWith('/voice/') ||
          req.path.startsWith('/tools/')
        ) {
          return next();
        }
        // Skip .html file requests - let express.static serve them directly
        // Serve the product renderer and native screen overlay.
        if (req.path.endsWith('.html')) {
          return next();
        }
        return serveRendererIndex(req, res, next);
      });

      // Start the Express server
      let port = Number.parseInt(process.env.SERVER_PORT || `${DEFAULT_SERVER_PORT}`, 10);
      const host = process.env.SERVER_HOST || '127.0.0.1'; // Default to loopback; override via SERVER_HOST if needed

      if (isDev || shouldUseStartupPortIsolation()) {
        const explicitPort = process.env.SERVER_PORT;
        if (!explicitPort || Number.parseInt(explicitPort, 10) === DEFAULT_SERVER_PORT) {
          const availablePort = await findAvailablePort(port, host);
          if (availablePort !== port) {
            console.warn(
              `⚠️ [Server] Port ${port} is in use. Automatically switching to ${availablePort}.`
            );
            port = availablePort;
            process.env.SERVER_PORT = String(port);
            if (
              !process.env.AGLIT_API_URL ||
              process.env.AGLIT_API_URL.endsWith(`:${DEFAULT_SERVER_PORT}`)
            ) {
              process.env.AGLIT_API_URL = `http://localhost:${port}`;
            }
            if (
              !process.env.VITE_API_BASE_URL ||
              process.env.VITE_API_BASE_URL.endsWith(`:${DEFAULT_SERVER_PORT}`)
            ) {
              process.env.VITE_API_BASE_URL = `http://localhost:${port}`;
            }
          }
        }
      }

      {
        const listenStart = Date.now();
        logStartupMilestone('express_listen_start', { host, port });
        await new Promise<void>((resolve, reject) => {
          httpServer = expressApp.listen(port, host, () => {
            console.log(`🚀 Main Server (Local UI) running on http://${host}:${port}`);
            console.log(`📊 Health check: http://${host}:${port}/health`);
            console.log(`🤖 Agent endpoints: http://${host}:${port}/agents/*`);
            console.log(`👤 User endpoints: http://${host}:${port}/users/*`);
            console.log(`💬 Chat endpoints: http://${host}:${port}/chats/*`);
            console.log(`🧠 Model endpoints: http://${host}:${port}/models/*`);
            console.log(`🌐 Proxy endpoints: http://${host}:${port}/proxy/*`);
            console.log(`⚙️  System endpoints: http://${host}:${port}/system/*`);
            console.log(`🔑 Domain verification: http://${host}:${port}/domains/*`);
            console.log(`📊 Agent status: http://${host}:${port}/api/agent-status/:employeeId`);
            console.log(`🎤 Voice WebSocket: ws://${host}:${port}/voice/ws`);
            console.log(`⚠️  This server is for LOCAL UI only - not exposed to internet`);

            // Set up WebSocket server for voice streaming
            try {
              const { WebSocketServer } = require('ws');
              const {
                voiceWebSocketService,
              } = require('../api/src/services/voice/voice-websocket-service');

              const wss = new WebSocketServer({ noServer: true });
              voiceWebSocketService.initialize(wss);

              // Handle WebSocket upgrade requests
              httpServer.on('upgrade', (request: any, socket: any, head: any) => {
                const url = new URL(request.url || '', `http://${request.headers.host}`);
                const pathname = url.pathname;

                // Voice WebSocket endpoint
                if (pathname === '/voice/ws') {
                  const admission = admitLocalSdkVoiceUpgrade(request);
                  if (admission !== 101) {
                    socket.end(`HTTP/1.1 ${admission} ${admission === 401 ? 'Unauthorized' : 'Bad Request'}\r\nConnection: close\r\n\r\n`);
                    return;
                  }
                  wss.handleUpgrade(request, socket, head, (ws: any) => {
                    wss.emit('connection', ws, request);
                  });
                } else {
                  // Not a recognized WebSocket endpoint
                  socket.destroy();
                }
              });

              console.log('✅ Voice WebSocket server initialized');

              // STT warmup is handled by the API server startup to avoid duplicate prewarm calls.
            } catch (wsError) {
              console.warn('⚠️ Failed to initialize Voice WebSocket server:', wsError);
            }

            // Production startup validation
            if (!isDev) {
              console.log(`📦 [PRODUCTION] API routers initialized successfully`);
              console.log(`📦 [PRODUCTION] Server startup validated - all endpoints active`);
            }

            // Create IPC handlers AFTER the server is listening
            console.log('🔧 IPC handlers now provided by BaseRouter system');
            // const ipcAdapter = createCommonIPCHandlers(expressApp, `http://${host}:${port}`); // Now using BaseRouter system
            console.log('✅ IPC handlers available via BaseRouter');

            // Add a simple test IPC handler to verify basic functionality
            ipcMain.handle('testIPC', async (event: any, args: any) => {
              return { success: true, message: 'IPC is working!', args };
            });

            // Add Node.js path handler
            ipcMain.handle('getNodePath', async () => {
              return {
                success: true,
                nodePath: process.execPath,
                nodeVersion: process.version,
                platform: process.platform,
                arch: process.arch,
              };
            });

            // Add notification handler
            ipcMain.handle('showNotification', async (event: any, args: any) => {
              try {
                const { title, body, silent = false } = args;

                // Normalize to strings to avoid invalid payloads (e.g., objects/buffers)
                const normalizedTitle =
                  typeof title === 'string' && title.trim().length > 0 ? title : 'Aglit';
                const normalizedBody =
                  typeof body === 'string' && body.trim().length > 0 ? body : 'Message completed';

                // Check if notifications are supported
                if (!Notification.isSupported()) {
                  console.warn('📢 [Main] Notifications not supported on this platform');
                  return { success: false, message: 'Notifications not supported' };
                }

                // On macOS, check if we have notification permission
                if (process.platform === 'darwin' && systemPreferences) {
                  try {
                    const notificationStatus =
                      systemPreferences.getMediaAccessStatus('screen-recording');
                    console.log(
                      '📢 [Main] macOS notification permission status (using screen-recording as proxy):',
                      notificationStatus
                    );
                  } catch (statusError) {
                    // Older macOS builds may not support this media type; don't block notifications.
                    console.warn(
                      '⚠️ [Main] Unable to query macOS notification permission status:',
                      statusError
                    );
                  }
                }

                console.log('📢 [Main] Showing notification:', {
                  title: normalizedTitle,
                  body: normalizedBody,
                });

                const notification = new Notification({
                  title: normalizedTitle,
                  body: normalizedBody,
                  silent: silent,
                  timeoutType: 'default',
                });

                notification.show();

                console.log('📢 [Main] Notification.show() called successfully');

                // Focus the window when notification is clicked
                notification.on('click', () => {
                  console.log('📢 [Main] Notification clicked');
                  if (mainWindow) {
                    if (mainWindow.isMinimized()) mainWindow.restore();
                    mainWindow.focus();
                  }
                });

                // Add event listeners to track notification lifecycle
                notification.on('show', () => {
                  console.log('📢 [Main] Notification shown event fired');
                });

                notification.on('close', () => {
                  console.log('📢 [Main] Notification closed event fired');
                });

                return { success: true, message: 'Notification shown' };
              } catch (error) {
                console.error('❌ [Main] Failed to show notification:', error);
                return {
                  success: false,
                  error: error instanceof Error ? error.message : 'Unknown error',
                };
              }
            });

            ipcMain.handle(
              'context-menu:show-edit',
              async (event: any, options: { readOnly?: boolean } = {}) => {
                try {
                  const browserWindow = BrowserWindow.fromWebContents(event.sender);
                  if (!browserWindow) {
                    return { success: false, message: 'No window available' };
                  }

                  const isReadOnly = Boolean(options.readOnly);
                  const menuTemplate = [
                    { role: 'undo', enabled: !isReadOnly },
                    { role: 'redo', enabled: !isReadOnly },
                    { type: 'separator' },
                    { role: 'cut', enabled: !isReadOnly },
                    { role: 'copy' },
                    { role: 'paste', enabled: !isReadOnly },
                    { type: 'separator' },
                    { role: 'selectAll' },
                  ];

                  const menu = Menu.buildFromTemplate(menuTemplate);
                  menu.popup({ window: browserWindow });
                  return { success: true };
                } catch (error) {
                  console.error('⚠️ [Main] Failed to show edit context menu:', error);
                  return {
                    success: false,
                    error: error instanceof Error ? error.message : String(error),
                  };
                }
              }
            );

            // Enable provider invocation streaming over IPC
            ipcMain.removeAllListeners('provider-invocations:stream:cancel');
            ipcMain.on(
              'provider-invocations:stream:cancel',
              (_cancelEvent: any, payload: { streamId?: string }) => {
                const streamId = payload?.streamId;
                if (!streamId) {
                  return;
                }

                console.log(`🛑 [IPC] Cancelling provider invocation stream: ${streamId}`);

                // First, kill the CLI process in the backend
                try {
                  const killed = killProviderInvocation(streamId);
                  if (killed) {
                    console.log(
                      `✅ [IPC] Successfully killed CLI process for streamId: ${streamId}`
                    );
                  }
                } catch (killError) {
                  console.warn('⚠️ [IPC] Failed to kill CLI process:', killError);
                }

                // Then abort the stream to clean up frontend
                const stream = activeProviderInvocationStreams.get(streamId);
                if (stream) {
                  try {
                    stream.abort();
                  } catch (abortError) {
                    console.warn(
                      '⚠️ [IPC] Failed to abort provider invocation stream:',
                      abortError
                    );
                  }
                }
              }
            );

            ipcMain.removeHandler('provider-invocations:stream');
            ipcMain.handle(
              'provider-invocations:stream',
              async (
                ipcEvent: any,
                args: {
                  employeeId?: string;
                  query?: string;
                  attachments?: Array<{
                    name: string;
                    mimeType: string;
                    size: number;
                    base64: string;
                  }>;
                  sessionId?: string;
                  streamId?: string;
                  queuedMessageId?: string;
                  suppressUserMessageLog?: boolean;
                  reconnect?: boolean;
                  voiceMode?: boolean;
                  hidden?: boolean;
                  autoApproveTools?: boolean;
                }
              ) => {
                if (!isOwnedLocalProductFrame(ipcEvent.sender, ipcEvent.senderFrame)) {
                  throw new Error('Native chat requires the original owned product frame');
                }
                const {
                  employeeId,
                  query,
                  attachments,
                  sessionId,
                  streamId,
                  queuedMessageId,
                  suppressUserMessageLog,
                  reconnect,
                  voiceMode,
                  hidden,
                  autoApproveTools,
                } = args || {};

                // If reconnect is true with sessionId, skip query validation
                if (reconnect && sessionId && employeeId) {
                  // Allow reconnection without query
                } else if (!employeeId || !query) {
                  throw new Error('employeeId and query are required');
                }

                const routePath = '/chats/stream';
                const registry = RouteRegistry.getInstance();
                const routeMatch = registry.getRouteWithParams('POST', routePath);

                if (!routeMatch) {
                  throw new Error(`chat stream route not found for ${routePath}`);
                }

                const { route } = routeMatch;
                const webContents = ipcEvent.sender;
                const rendererFrame = ipcEvent.senderFrame;
                const resolvedStreamId =
                  streamId || `provider-invocations:stream:${Date.now().toString(16)}`;

                const requestEmitter = new EventEmitter();
                const responseEmitter = new EventEmitter();

                let responseError: unknown;
                let statusCode = 200;
                let headersSent = false;
                let writableEnded = false;
                let streamBuffer = '';
                let parsedCount = 0;
                let streamTerminated = false;
                let sendFailureLogged = false;

                const terminateStream = () => {
                  if (streamTerminated) {
                    return;
                  }
                  streamTerminated = true;
                  writableEnded = true;
                  streamBuffer = '';
                  try {
                    requestEmitter.emit('aborted');
                    responseEmitter.emit('close');
                  } finally {
                    cleanup();
                  }
                };

                const sendToRenderer = (payload: any) => {
                  if (!resolvedStreamId || streamTerminated) {
                    return false;
                  }

                  if (!isOwnedLocalProductFrame(webContents, rendererFrame)) {
                    terminateStream();
                    return false;
                  }

                  try {
                    const targetFrame = rendererFrame || webContents?.mainFrame;
                    const frameDestroyed =
                      !targetFrame ||
                      (targetFrame as any)?.detached === true ||
                      (typeof (targetFrame as any).isDestroyed === 'function'
                        ? (targetFrame as any).isDestroyed()
                        : (targetFrame as any)?.destroyed === true);
                    if (frameDestroyed) {
                      terminateStream();
                      return false;
                    }
                  } catch {
                    terminateStream();
                    return false;
                  }

                  try {
                    const targetFrame = rendererFrame || webContents?.mainFrame;
                    if (targetFrame && typeof (targetFrame as any).send === 'function') {
                      (targetFrame as any).send(resolvedStreamId, payload);
                    } else {
                      webContents.send(resolvedStreamId, payload);
                    }
                    return true;
                  } catch (sendError) {
                    if (!sendFailureLogged) {
                      sendFailureLogged = true;
                      console.warn(
                        '⚠️ [IPC] Failed to deliver one-shot stream payload:',
                        sendError
                      );
                    }
                    terminateStream();
                    return false;
                  }
                };

                const flushStreamBuffer = () => {
                  if (!streamBuffer || streamTerminated) {
                    return;
                  }

                  const segments = streamBuffer.split('\n\n');
                  streamBuffer = segments.pop() || '';

                  for (const segment of segments) {
                    const trimmed = segment.trim();
                    if (!trimmed || !trimmed.startsWith('data: ')) {
                      continue;
                    }

                    const payload = trimmed.slice(6);

                    try {
                      const parsedPayload = JSON.parse(payload);
                      if (parsedCount < 5) {
                        parsedCount += 1;
                        console.log('📨 [IPC] Provider stream payload (local)', {
                          streamId: resolvedStreamId,
                          type:
                            parsedPayload && typeof parsedPayload === 'object'
                              ? (parsedPayload as { type?: string }).type
                              : undefined,
                        });
                      }
                      if (!sendToRenderer(parsedPayload)) {
                        return;
                      }
                    } catch (parseError) {
                      console.warn(
                        '⚠️ [IPC] Failed to parse SSE payload for provider invocation stream:',
                        parseError
                      );
                      if (!sendToRenderer({ type: 'raw', data: payload })) {
                        return;
                      }
                    }
                  }
                };

                const cleanup = () => {
                  activeProviderInvocationStreams.delete(resolvedStreamId);
                };

                const requestBody: Record<string, any> = {
                  query,
                  streamId: resolvedStreamId, // Pass streamId for process tracking
                };

                if (sessionId) {
                  requestBody.sessionId = sessionId;
                }

                if (typeof queuedMessageId === 'string' && queuedMessageId.trim()) {
                  requestBody.queuedMessageId = queuedMessageId;
                }

                if (suppressUserMessageLog) {
                  requestBody.suppressUserMessageLog = suppressUserMessageLog;
                }

                if (reconnect) {
                  requestBody.reconnect = reconnect;
                }

                if (attachments && attachments.length > 0) {
                  requestBody.attachments = attachments;
                }

                if (typeof voiceMode === 'boolean') {
                  requestBody.voiceMode = voiceMode;
                }

                if (hidden) {
                  requestBody.hidden = hidden;
                }

                if (typeof autoApproveTools === 'boolean') {
                  requestBody.autoApproveTools = autoApproveTools;
                }

                const req: any = Object.assign(requestEmitter, {
                  params: {},
                  body: requestBody,
                  method: 'POST',
                  path: routePath,
                  headers: {},
                  query: { employeeId },
                });

                const res: any = Object.assign(responseEmitter, {
                  status: (code: number) => {
                    statusCode = code;
                    return res;
                  },
                  json: (data: any) => {
                    if (streamTerminated) {
                      return res;
                    }
                    headersSent = true;
                    responseError = data?.error;
                    writableEnded = true;
                    streamTerminated = true;
                    responseEmitter.emit('close');
                    return res;
                  },
                  setHeader: () => res,
                  write: (chunk: any) => {
                    if (writableEnded || streamTerminated) {
                      return false;
                    }
                    headersSent = true;
                    const text = typeof chunk === 'string' ? chunk : chunk?.toString?.() || '';
                    streamBuffer += text;
                    flushStreamBuffer();
                    return true;
                  },
                  end: () => {
                    if (streamTerminated) {
                      return res;
                    }
                    if (streamBuffer) {
                      streamBuffer += '\n\n';
                      flushStreamBuffer();
                    }
                    writableEnded = true;
                    streamTerminated = true;
                    responseEmitter.emit('close');
                    return res;
                  },
                });

                Object.defineProperty(res, 'headersSent', {
                  get: () => headersSent,
                });

                Object.defineProperty(res, 'writableEnded', {
                  get: () => writableEnded,
                });

                ensureProviderInvocationDestroyHandler(webContents);

                activeProviderInvocationStreams.set(resolvedStreamId, {
                  abort: () => {
                    terminateStream();
                  },
                  cleanup,
                  webContentsId: webContents?.id,
                });

                try {
                  // The renderer never receives or selects this credential. Mark only this
                  // original code-owned request after the existing private SDK verifier accepts it.
                  if (!isOwnedLocalProductFrame(webContents, rendererFrame)) {
                    throw new Error('Native chat product frame changed');
                  }
                  req.headers = { ...getLocalSdkAuthorizationHeaders(), accept: 'text/event-stream' };
                  if (!hasValidLocalSdkHttpAuthorization(req.headers)) {
                    throw new Error('Native chat SDK authorization unavailable');
                  }
                  markAuthenticatedLocalSdkRequest(req);
                  await route.handler(req, res);

                  if (statusCode >= 400) {
                    return {
                      success: false,
                      status: statusCode,
                      error: typeof responseError === 'string' ? responseError : 'Native chat request failed.',
                    };
                  }

                  return { success: true, streamId: resolvedStreamId };
                } catch (handlerError) {
                  console.error('❌ [IPC] provider invocation handler failed:', handlerError);

                  throw handlerError;
                } finally {
                  cleanup();
                }
              }
            );

            // Renderer receives SSE bytes, never the local SDK credential. Requests
            // still pass the real HTTP authorization middleware and route guards.
            const runtimeIpcStreams = new Map<string, { senderId: number; controller: AbortController; credit: boolean; resume?: () => void }>();
            const assertTerminalStreamRenderer = (event: any): void => {
              if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
                  event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Terminal stream requires the owned main renderer');
              const current = new URL(event.senderFrame.url);
              const port = Number(process.env.SERVER_PORT || 49117);
              const dev = new URL(process.env.VITE_DEV_SERVER_URL || `http://${process.env.VITE_DESKTOP_APP_HOST || '127.0.0.1'}:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`);
              const origins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`, ...(isDev && ['localhost', '127.0.0.1'].includes(dev.hostname) ? [dev.origin] : [])]);
              if (!origins.has(current.origin) || current.username || current.password || current.searchParams.has('aglitRemoteDesktopHost')) throw new Error('Untrusted terminal stream renderer origin');
            };
            ipcMain.removeHandler('runtime-stream:start');
            ipcMain.handle('runtime-stream:start', async (event: any, args: unknown) => {
              assertTerminalStreamRenderer(event);
              if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Invalid terminal stream request');
              const input = args as Record<string, unknown>;
              if (Object.keys(input).some(key => !['streamId', 'terminalId', 'employeeId', 'sessionId', 'deviceId', 'routeKind', 'nativeRequest', 'webrtcSessionId', 'since'].includes(key))) throw new Error('Unknown runtime stream input');
              if (typeof input.streamId !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.streamId)) throw new Error('Invalid stream receipt');
              const routeKind = input.routeKind ?? 'terminal';
              if (!['terminal', 'setup', 'system_setup', 'task_changes', 'native_workspace', 'webrtc_viewer_events'].includes(routeKind as string)) throw new Error('Invalid runtime stream route kind');
              const webRtcViewerEvents = routeKind === 'webrtc_viewer_events';
              if (webRtcViewerEvents) {
                if (Object.keys(input).some(key => !['streamId', 'routeKind', 'employeeId', 'sessionId', 'webrtcSessionId', 'since'].includes(key)) ||
                    typeof input.sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,256}$/.test(input.sessionId) ||
                    typeof input.webrtcSessionId !== 'string' || !/^rdw-[a-z0-9-]{1,80}$/.test(input.webrtcSessionId) ||
                    typeof input.since !== 'number' || !Number.isSafeInteger(input.since) || input.since < 0) {
                  throw new Error('Invalid WebRTC viewer event scope');
                }
              } else if (input.webrtcSessionId !== undefined || input.since !== undefined) {
                throw new Error('Unexpected WebRTC viewer event scope');
              }
              if (routeKind === 'native_workspace') {
                if (Object.keys(input).some(key => !['streamId', 'routeKind', 'nativeRequest'].includes(key)) ||
                    !input.nativeRequest || typeof input.nativeRequest !== 'object' || Array.isArray(input.nativeRequest)) throw new Error('Closed native stream request required');
                const nativeRequest = input.nativeRequest as Record<string, unknown>;
                if (Object.keys(nativeRequest).sort().join(',') !== 'operation,target_device_id' || typeof nativeRequest.target_device_id !== 'string' ||
                    !nativeRequest.target_device_id || nativeRequest.target_device_id.length > 128 || JSON.stringify(nativeRequest).length > 2 * 1024 * 1024 ||
                    !nativeRequest.operation || typeof nativeRequest.operation !== 'object' || (nativeRequest.operation as {stream?:unknown}).stream !== true) throw new Error('Invalid native peer stream request');
              } else if (input.nativeRequest !== undefined) throw new Error('Unexpected native peer stream request');
              if (routeKind === 'task_changes' && ['terminalId', 'employeeId', 'sessionId', 'deviceId'].some(key => input[key] !== undefined)) throw new Error('Task changes require the original local runtime scope');
              for (const key of ['terminalId', 'employeeId', 'sessionId']) {
                if (routeKind === 'task_changes' || routeKind === 'native_workspace') continue;
                if (webRtcViewerEvents && key === 'terminalId') continue;
                if (!webRtcViewerEvents && routeKind !== 'terminal' && key !== 'terminalId' && input[key] === undefined) continue;
                if (typeof input[key] !== 'string' || !(input[key] as string).trim() || (input[key] as string).length > 256 || /[\x00-\x1f]/.test(input[key] as string)) throw new Error('Invalid terminal stream scope');
              }
              if (input.deviceId !== undefined && (typeof input.deviceId !== 'string' || !/^[a-f0-9]{16}$/i.test(input.deviceId))) throw new Error('Invalid terminal device selector');
              if (runtimeIpcStreams.has(input.streamId) || runtimeIpcStreams.size >= 16) throw new Error('Terminal stream capacity exceeded');
              const streamId = input.streamId;
              const controller = new AbortController();
              const sender = event.sender;
              const frame = event.senderFrame;
              const receipt = { senderId: sender.id, controller, credit: false } as { senderId: number; controller: AbortController; credit: boolean; resume?: () => void };
              runtimeIpcStreams.set(streamId, receipt);
              const cancel = () => controller.abort();
              sender.once('destroyed', cancel);
              sender.once('did-start-navigation', cancel);
              const cleanup = () => {
                controller.abort(); runtimeIpcStreams.delete(streamId);
                sender.removeListener('destroyed', cancel); sender.removeListener('did-start-navigation', cancel);
              };
              const waitForPull = async (): Promise<void> => {
                if (controller.signal.aborted) throw new Error('Terminal stream canceled');
                if (receipt.credit) { receipt.credit = false; return; }
                await new Promise<void>((resolve, reject) => {
                  const aborted = () => { receipt.resume = undefined; reject(new Error('Terminal stream canceled')); };
                  receipt.resume = () => { controller.signal.removeEventListener('abort', aborted); receipt.resume = undefined; resolve(); };
                  controller.signal.addEventListener('abort', aborted, { once: true });
                });
              };
              const deliver = (payload: unknown): void => {
                if (sender.isDestroyed() || frame.detached || sender.mainFrame !== frame) { cancel(); return; }
                frame.send(`runtime-stream:data:${streamId}`, payload);
              };
              const port = Number(process.env.SERVER_PORT || 49117);
              if (!Number.isInteger(port) || port < 1 || port > 65535) { cleanup(); throw new Error('Invalid local runtime port'); }
              const routePath = webRtcViewerEvents
                ? `/chats/${encodeURIComponent(input.sessionId as string)}/remote-desktop/webrtc/sessions/${encodeURIComponent(input.webrtcSessionId as string)}/events`
                : routeKind === 'native_workspace' ? '/system/native-workspace/stream' : routeKind === 'task_changes' ? '/chats/active' : routeKind === 'terminal' ? `/terminal/sessions/${encodeURIComponent(input.terminalId as string)}/stream`
                : `${routeKind === 'system_setup' ? '/system' : ''}/setup/terminal/${encodeURIComponent(input.terminalId as string)}/stream`;
              const url = new URL(routePath, `http://127.0.0.1:${port}`);
              if (routeKind === 'task_changes') url.searchParams.set('tasksOnly', 'true');
              if (input.employeeId) url.searchParams.set('employeeId', input.employeeId as string);
              if (webRtcViewerEvents) {
                url.searchParams.set('role', 'viewer');
                url.searchParams.set('since', String(input.since));
              } else if (input.sessionId) {
                url.searchParams.set('sessionId', input.sessionId as string);
              }
              if (input.deviceId) url.searchParams.set('deviceId', input.deviceId as string);
              const connectTimeout = setTimeout(cancel, 15000);
              try {
                const response = await fetch(url, { method: routeKind === 'terminal' || routeKind === 'native_workspace' ? 'POST' : 'GET', headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', ...getLocalSdkAuthorizationHeaders() }, ...(routeKind === 'native_workspace' ? { body: JSON.stringify(input.nativeRequest) } : routeKind === 'terminal' ? { body: '{}' } : {}), redirect: 'error', signal: controller.signal });
                clearTimeout(connectTimeout);
                if (!response.ok) { cleanup(); return { status: response.status }; }
                if (!response.body) { cleanup(); throw new Error('Local terminal stream body is missing'); }
                if ((!response.headers.get('content-type') || routeKind !== 'native_workspace' && !response.headers.get('content-type')?.includes('text/event-stream')) || response.headers.get('x-aglit-encrypted') === '1') { cleanup(); throw new Error('Unexpected local terminal stream format'); }
                void (async () => {
                  const reader = response.body!.getReader();
                  try {
                    let next = await reader.read();
                    while (!next.done && !controller.signal.aborted) {
                      // Credit follows ReadableStream pull, so replay size and live
                      // bursts cannot create an unbounded Electron message queue.
                      for (let offset = 0; offset < next.value.byteLength; offset += 65536) {
                        await waitForPull();
                        deliver({ type: 'chunk', bytes: next.value.slice(offset, offset + 65536) });
                      }
                      next = await reader.read();
                    }
                    if (!controller.signal.aborted) deliver({ type: 'end' });
                  } catch {
                    if (!controller.signal.aborted) { try { deliver({ type: 'error' }); } catch {} }
                  } finally { reader.releaseLock(); cleanup(); }
                })();
                return { status: response.status, ...(routeKind === 'native_workspace' ? { headers: { 'content-type': response.headers.get('content-type')! } } : {}) };
              } catch (error) { clearTimeout(connectTimeout); cleanup(); throw error; }
            });
            ipcMain.removeHandler('runtime-stream:pull');
            ipcMain.handle('runtime-stream:pull', (event: any, streamId: unknown) => {
              assertTerminalStreamRenderer(event);
              if (typeof streamId !== 'string' || !/^[a-f0-9-]{36}$/i.test(streamId)) throw new Error('Invalid stream receipt');
              const receipt = runtimeIpcStreams.get(streamId);
              // A final pull can race the end event after owned cleanup. This is
              // a read-only no-op and does not create or authorize a stream.
              if (!receipt) return { active: false };
              if (receipt.senderId !== event.sender.id) throw new Error('Terminal stream receipt is not owned by this renderer');
              if (receipt.resume) receipt.resume(); else receipt.credit = true;
              return { active: true };
            });
            ipcMain.removeHandler('runtime-stream:cancel');
            ipcMain.handle('runtime-stream:cancel', (event: any, streamId: unknown) => {
              assertTerminalStreamRenderer(event);
              if (typeof streamId !== 'string' || !/^[a-f0-9-]{36}$/i.test(streamId)) throw new Error('Invalid stream receipt');
              const stream = runtimeIpcStreams.get(streamId);
              if (stream && stream.senderId !== event.sender.id) throw new Error('Terminal stream receipt is not owned by this renderer');
              stream?.controller.abort();
            });

            // These generated local SDK controls must traverse HTTP middleware,
            // never the generic IPC router's unauthenticated mock request.
            const terminalControlOperations = new Set([
              'requestNativeWorkspace',
              'createSetupTerminal', 'createSetupTerminalSystem',
              'bootstrapSetupDependencies', 'bootstrapSetupDependenciesSystem',
              'launchSetupProviderLogin', 'launchSetupProviderLoginSystem',
              'readSetupTerminalHistory', 'readSetupTerminalHistorySystem',
              'inputSetupTerminal', 'inputSetupTerminalSystem',
              'resizeSetupTerminal', 'resizeSetupTerminalSystem',
              'sendTerminalInputPublic', 'resizeTerminalSessionPublic',
            ]);
            const TerminalControlAjv = require('ajv');
            const terminalControlAjv = new (TerminalControlAjv.default ?? TerminalControlAjv)({ strict: false, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false });
            const terminalControlValidators = new Map<string, (body: unknown) => boolean>();
            let activeTerminalControls = 0;
            ipcMain.removeHandler('terminal-controls:request');
            ipcMain.handle('terminal-controls:request', async (event: any, value: unknown) => {
              assertTerminalStreamRenderer(event);
              if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid terminal control request');
              const input = value as Record<string, unknown>;
              if (Object.keys(input).some(key => !['method', 'path', 'body'].includes(key)) ||
                  typeof input.method !== 'string' || typeof input.path !== 'string' || input.path.length > 4096 || !input.path.startsWith('/')) throw new Error('Unknown terminal control request options');
              const target = new URL(input.path, 'http://aglit.invalid');
              if (target.origin !== 'http://aglit.invalid' || target.hash || target.username || target.password) throw new Error('Invalid terminal control target');
              const matched = matchTerminalControlRoute(input.method, target.pathname);
              if (!matched || !terminalControlOperations.has(matched.operationId)) throw new Error('Unsupported private terminal control');
              const definition = RUNTIME_API_ROUTE_DEFS[matched.operationId];
              if (!definition.security.includes('localSdk') || definition.method !== input.method) throw new Error('Terminal control security contract unavailable');
              for (const [key, content] of target.searchParams) {
                if (!definition.queryParams.includes(key) || target.searchParams.getAll(key).length !== 1 || !content) throw new Error('Unknown or duplicate terminal control query');
              }
              const body = input.body ?? {};
              if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Terminal control body must be an object');
              const operation = matched.operationId.replace(/System$/, '');
              const schema = definition.requestBodySchema ?? (input.method === 'GET' ? { type: 'object', additionalProperties: false } : null);
              if (!schema) throw new Error('Terminal control body security contract unavailable');
              let validate = terminalControlValidators.get(matched.operationId);
              if (!validate) { validate = terminalControlAjv.compile(schema); terminalControlValidators.set(matched.operationId, validate!); }
              if (!validate!(body)) throw new Error('Invalid terminal control body');
              if ((body as Record<string, unknown>).testCliPath !== undefined && !isDev) throw new Error('Fixture CLI paths require development mode');
              const serialized = JSON.stringify(body);
              if (Buffer.byteLength(serialized) > 2 * 1024 * 1024 || activeTerminalControls >= 8) throw new Error('Terminal control capacity exceeded');
              const port = Number(process.env.SERVER_PORT || 49117);
              if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid local runtime port');
              const controller = new AbortController();
              const cancel = () => controller.abort();
              const sender = event.sender;
              sender.once('destroyed', cancel); sender.once('did-start-navigation', cancel);
              const timeout = setTimeout(cancel, operation === 'bootstrapSetupDependencies' ? 300000 : 120000);
              let dispatched = false;
              activeTerminalControls++;
              try {
                const authorization = getLocalSdkAuthorizationHeaders();
                dispatched = true;
                const response = await fetch(`http://127.0.0.1:${port}${target.pathname}${target.search}`, {
                  method: input.method, headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...authorization },
                  ...(input.method === 'GET' ? {} : { body: serialized }), redirect: 'error', signal: controller.signal,
                });
                if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Unexpected terminal control response');
                const reader = response.body?.getReader();
                if (!reader) throw new Error('Terminal control response body missing');
                const chunks: Uint8Array[] = []; let bytes = 0;
                try { while (true) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > 32 * 1024 * 1024) { cancel(); throw new Error('Terminal history response exceeded its bound'); } chunks.push(next.value); } }
                finally { reader.releaseLock(); }
                const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                return { status: response.status, data: payload, outcomeUnconfirmed: input.method !== 'GET' && response.status >= 500 };
              } catch {
                return { status: null, error: 'Terminal control response unavailable', outcomeUnconfirmed: dispatched && input.method !== 'GET' };
              } finally {
                activeTerminalControls--; clearTimeout(timeout); cancel();
                sender.removeListener('destroyed', cancel); sender.removeListener('did-start-navigation', cancel);
              }
            });

            // Add active sessions stream handler
            ipcMain.removeHandler('provider-invocations:active-sessions-stream');
            ipcMain.handle(
              'provider-invocations:active-sessions-stream',
              async (ipcEvent: any, args: { streamId: string }) => {
                const { streamId } = args || {};
                if (!streamId) {
                  throw new Error('streamId is required');
                }

                const routePath = '/chats/active';
                const registry = RouteRegistry.getInstance();
                const routeMatch = registry.getRouteWithParams('GET', routePath);

                if (!routeMatch) {
                  throw new Error(`active sessions stream route not found for ${routePath}`);
                }

                const { route } = routeMatch;
                const webContents = ipcEvent.sender;
                const rendererFrame = ipcEvent.senderFrame;

                const requestEmitter = new EventEmitter();
                const responseEmitter = new EventEmitter();

                let streamBuffer = '';
                let writableEnded = false;
                let streamTerminated = false;
                let sendFailureLogged = false;
                let handleRendererDestroyed: (() => void) | null = null;

                const terminateStream = () => {
                  if (streamTerminated) {
                    return;
                  }
                  streamTerminated = true;
                  writableEnded = true;
                  if (handleRendererDestroyed) {
                    webContents?.removeListener?.('destroyed', handleRendererDestroyed);
                    handleRendererDestroyed = null;
                  }
                  requestEmitter.emit('aborted');
                  responseEmitter.emit('close');
                };

                const sendToRenderer = (payload: any): boolean => {
                  if (!streamId) {
                    return false;
                  }

                  if (webContents?.isDestroyed?.()) {
                    terminateStream();
                    return false;
                  }

                  try {
                    const targetFrame = rendererFrame || webContents?.mainFrame;
                    const frameDestroyed =
                      !targetFrame ||
                      (targetFrame as any)?.detached === true ||
                      (typeof (targetFrame as any).isDestroyed === 'function'
                        ? (targetFrame as any).isDestroyed()
                        : (targetFrame as any)?.destroyed === true);
                    if (frameDestroyed) {
                      terminateStream();
                      return false;
                    }
                  } catch {
                    terminateStream();
                    return false;
                  }

                  try {
                    const targetFrame = rendererFrame || webContents?.mainFrame;
                    if (targetFrame && typeof (targetFrame as any).send === 'function') {
                      (targetFrame as any).send(streamId, payload);
                    } else {
                      webContents.send(streamId, payload);
                    }
                    return true;
                  } catch (sendError) {
                    if (sendFailureLogged) {
                      terminateStream();
                      return false;
                    }
                    sendFailureLogged = true;
                    console.warn(
                      '[IPC] Failed to deliver active sessions stream payload:',
                      sendError
                    );
                    terminateStream();
                    return false;
                  }
                };

                let sentDisconnect = false;
                const sendDisconnect = (reason: string) => {
                  if (sentDisconnect || streamTerminated) {
                    return;
                  }
                  sentDisconnect = true;
                  sendToRenderer({ type: 'disconnect', reason });
                };

                const flushStreamBuffer = () => {
                  if (!streamBuffer || streamTerminated) {
                    return;
                  }

                  const segments = streamBuffer.split('\n\n');
                  streamBuffer = segments.pop() || '';

                  for (const segment of segments) {
                    const trimmed = segment.trim();
                    if (!trimmed || !trimmed.startsWith('data: ')) {
                      continue;
                    }

                    const payload = trimmed.slice(6);

                    try {
                      if (streamTerminated) {
                        return;
                      }
                      if (!sendToRenderer(JSON.parse(payload))) {
                        return;
                      }
                    } catch (parseError) {
                      console.warn(
                        '[IPC] Failed to parse active sessions stream event:',
                        parseError
                      );
                    }
                  }
                };

                const mockRequest: any = {
                  ...requestEmitter,
                  method: 'GET',
                  url: routePath,
                  params: {},
                  query: {},
                  body: {},
                  headers: {},
                  get: (headerName: string) => '',
                  on: (event: string, handler: (...args: any[]) => void) => {
                    requestEmitter.on(event, handler);
                    return mockRequest;
                  },
                };

                const mockResponse: any = {
                  ...responseEmitter,
                  statusCode: 200,
                  headersSent: false,
                  writableEnded: false,
                  setHeader: (name: string, value: string | number | readonly string[]) => {
                    return mockResponse;
                  },
                  flushHeaders: () => {},
                  write: (chunk: string) => {
                    if (writableEnded || streamTerminated) {
                      return false;
                    }
                    streamBuffer += chunk;
                    flushStreamBuffer();
                    return !streamTerminated;
                  },
                  end: (chunk?: string) => {
                    if (chunk) {
                      streamBuffer += chunk;
                      flushStreamBuffer();
                    }
                    if (streamBuffer) {
                      flushStreamBuffer();
                    }
                    writableEnded = true;
                    mockResponse.emit('finish');
                    streamTerminated = true;
                  },
                  on: (event: string, handler: (...args: any[]) => void) => {
                    responseEmitter.on(event, handler);
                    return mockResponse;
                  },
                  emit: (event: string, ...args: any[]) => {
                    responseEmitter.emit(event, ...args);
                  },
                };

                responseEmitter.on('finish', () => sendDisconnect('stream_end'));
                responseEmitter.on('close', () => sendDisconnect('stream_end'));
                requestEmitter.on('aborted', () => sendDisconnect('stream_aborted'));
                handleRendererDestroyed = () => terminateStream();
                webContents?.once?.('destroyed', handleRendererDestroyed);

                try {
                  await route.handler(mockRequest, mockResponse);
                } catch (error) {
                  console.error('[IPC] Active sessions stream error:', error);
                  sendToRenderer({
                    type: 'error',
                    error: error instanceof Error ? error.message : 'Unknown error',
                  });
                } finally {
                  if (streamTerminated && handleRendererDestroyed) {
                    webContents?.removeListener?.('destroyed', handleRendererDestroyed);
                    handleRendererDestroyed = null;
                  }
                }
              }
            );

            // Session event subscriptions belong to the exact renderer that opened them.
            const nativeSessionEventStreams = new Map<string, {
              frame: unknown;
              close: () => void;
            }>();
            ipcMain.removeHandler('provider-invocations:session-events-cancel');
            ipcMain.handle('provider-invocations:session-events-cancel', (event: IpcMainInvokeEvent, sessionId: unknown) => {
              if (!isOwnedLocalProductFrame(event.sender, event.senderFrame) || typeof sessionId !== 'string') return;
              const stream = nativeSessionEventStreams.get(`${event.sender.id}:${sessionId}`);
              if (stream && stream.frame === event.senderFrame) stream.close();
            });
            ipcMain.removeHandler('provider-invocations:session-events-stream');
            ipcMain.handle(
              'provider-invocations:session-events-stream',
              async (ipcEvent: any, args: { sessionId: string; employeeId: string; eventCursor?: string }) => {
                if (!isOwnedLocalProductFrame(ipcEvent.sender, ipcEvent.senderFrame)) {
                  throw new Error('Native session events require the original owned product frame');
                }
                const { sessionId, employeeId, eventCursor } = args || {};
                if (typeof sessionId !== 'string' || !sessionId.trim() ||
                    typeof employeeId !== 'string' || !employeeId.trim()) {
                  throw new Error('sessionId and employeeId are required');
                }

                const routePath = `/chats/${encodeURIComponent(sessionId)}/events/stream`;
                const registry = RouteRegistry.getInstance();
                const routeMatch = registry.getRouteWithParams('GET', routePath);

                if (!routeMatch) {
                  throw new Error(`session events stream route not found for ${routePath}`);
                }

                const { route, params } = routeMatch;
                const webContents = ipcEvent.sender;
                const rendererFrame = ipcEvent.senderFrame;
                const streamKey = `${webContents.id}:${sessionId}`;
                nativeSessionEventStreams.get(streamKey)?.close();

                const requestEmitter = new EventEmitter();
                const responseEmitter = new EventEmitter();

                let streamBuffer = '';
                let writableEnded = false;
                let parsedCount = 0;
                let streamTerminated = false;
                let sendFailureLogged = false;
                const cleanup = () => {
                  if (nativeSessionEventStreams.get(streamKey) === registration) {
                    nativeSessionEventStreams.delete(streamKey);
                  }
                  webContents.removeListener('destroyed', terminateStream);
                  webContents.removeListener('did-navigate', terminateStream);
                };

                const terminateStream = () => {
                  if (streamTerminated) {
                    return;
                  }
                  streamTerminated = true;
                  writableEnded = true;
                  cleanup();
                  requestEmitter.emit('aborted');
                  responseEmitter.emit('close');
                };

                const sendToRenderer = (payload: any): boolean => {
                  if (!sessionId) {
                    return false;
                  }

                  if (!isOwnedLocalProductFrame(webContents, rendererFrame)) {
                    terminateStream();
                    return false;
                  }

                  try {
                    const targetFrame = rendererFrame || webContents?.mainFrame;
                    const frameDestroyed =
                      !targetFrame ||
                      (targetFrame as any)?.detached === true ||
                      (typeof (targetFrame as any).isDestroyed === 'function'
                        ? (targetFrame as any).isDestroyed()
                        : (targetFrame as any)?.destroyed === true);
                    if (frameDestroyed) {
                      terminateStream();
                      return false;
                    }
                  } catch {
                    terminateStream();
                    return false;
                  }

                  try {
                    const targetFrame = rendererFrame || webContents?.mainFrame;
                    if (targetFrame && typeof (targetFrame as any).send === 'function') {
                      (targetFrame as any).send(sessionId, payload);
                    } else {
                      webContents.send(sessionId, payload);
                    }
                    return true;
                  } catch (sendError) {
                    if (sendFailureLogged) {
                      terminateStream();
                      return false;
                    }
                    sendFailureLogged = true;
                    console.warn(
                      '[IPC] Failed to deliver session events stream payload:',
                      sendError
                    );
                    terminateStream();
                    return false;
                  }
                };

                let sentDisconnect = false;
                const sendDisconnect = (reason: string) => {
                  if (sentDisconnect || streamTerminated) {
                    return;
                  }
                  sentDisconnect = true;
                  sendToRenderer({ type: 'disconnect', reason });
                };

                const flushStreamBuffer = () => {
                  if (!streamBuffer || streamTerminated) {
                    return;
                  }

                  const segments = streamBuffer.split('\n\n');
                  streamBuffer = segments.pop() || '';

                  for (const segment of segments) {
                    const trimmed = segment.trim();
                    if (!trimmed || !trimmed.startsWith('data: ')) {
                      continue;
                    }

                    const payload = trimmed.slice(6);

                    try {
                      const parsedPayload = JSON.parse(payload);
                      if (parsedCount < 5) {
                        parsedCount += 1;
                        console.log('[IPC] Session events payload', {
                          sessionId,
                          type:
                            parsedPayload && typeof parsedPayload === 'object'
                              ? (parsedPayload as { type?: string }).type
                              : undefined,
                        });
                      }
                      if (streamTerminated) {
                        return;
                      }
                      if (!sendToRenderer(parsedPayload)) {
                        return;
                      }
                    } catch (parseError) {
                      console.warn(
                        '[IPC] Failed to parse session events stream event:',
                        parseError
                      );
                    }
                  }
                };

                const authorization = getLocalSdkAuthorizationHeaders();
                if (!hasValidLocalSdkHttpAuthorization(authorization)) {
                  throw new Error('Native session events SDK authorization unavailable');
                }
                const headers = { ...authorization, accept: 'text/event-stream' };
                const mockRequest: any = Object.assign(requestEmitter, {
                  method: 'GET',
                  url: routePath,
                  params,
                  query: { employeeId: employeeId.trim(), eventCursor },
                  body: {},
                  headers,
                  get: (name: string) => (headers as Record<string, string>)[name.toLowerCase()],
                });
                markAuthenticatedLocalSdkRequest(mockRequest);

                const mockResponse: any = Object.assign(responseEmitter, {
                  statusCode: 200,
                  headersSent: false,
                  setHeader: (name: string, value: string | number | readonly string[]) => {
                    return mockResponse;
                  },
                  flushHeaders: () => {},
                  write: (chunk: string) => {
                    if (writableEnded || streamTerminated) {
                      return false;
                    }
                    streamBuffer += chunk;
                    flushStreamBuffer();
                    return !streamTerminated;
                  },
                  end: (chunk?: string) => {
                    if (chunk) {
                      streamBuffer += chunk;
                      flushStreamBuffer();
                    }
                    if (streamBuffer) {
                      flushStreamBuffer();
                    }
                    writableEnded = true;
                    responseEmitter.emit('finish');
                    streamTerminated = true;
                    cleanup();
                  },
                });
                Object.defineProperty(mockResponse, 'writableEnded', { get: () => writableEnded });

                responseEmitter.on('finish', () => sendDisconnect('stream_end'));
                responseEmitter.on('close', () => sendDisconnect('stream_end'));
                requestEmitter.on('aborted', () => sendDisconnect('stream_aborted'));
                const registration = { frame: rendererFrame, close: terminateStream };
                nativeSessionEventStreams.set(streamKey, registration);
                webContents.once('destroyed', terminateStream);
                webContents.once('did-navigate', terminateStream);

                try {
                  await route.handler(mockRequest, mockResponse);
                } catch (error) {
                  console.error('[IPC] Session events stream error:', error);
                  sendToRenderer({
                    type: 'error',
                    error: error instanceof Error ? error.message : 'Unknown error',
                  });
                  terminateStream();
                }
              }
            );
            console.log('[IPC] Session events stream handler registered (local API mode)');

            // Register shared app-level handlers (version, focus, quit)
            registerAppLevelIpcHandlers();


            // Note: Avatar Overlay mode handlers are initialized earlier in createWindow()
            // to ensure they're available before the renderer tries to use them

            // Initialize system auth IPC handlers (Touch ID, etc.)
            setupSystemAuthHandlers();

            // Initialize auto-updater IPC handlers
            setupAutoUpdaterHandlers();

            // Default agents are now initialized automatically in agent-router.ts via DEFAULT_AGENTS config
            console.log(
              '✅ Executive Assistant agent initialized with default tools via agent service'
            );

            console.log('🎉 MCP Server and Express Server are now ready!');
            resolve();
          });

          httpServer.on('error', (error: Error) => {
            console.error('❌ Failed to start Express server:', error);
            reject(error);
          });
        });
        recordDesktopStartupPhase('api_listening');
        logStartupMilestone('express_listen_end', {
          host,
          port,
          durationMs: Date.now() - listenStart,
        });
      }

      // Electron owns its HTTP startup; the standalone API entry point is not invoked here.
      startDevLogJanitor();
      if (isDirectVmOwner()) {
        const { resumeInterruptedVmsAfterStartup } = await import('../api/src/services/computers/interrupted-vm-resume');
        resumeInterruptedVmsAfterStartup(storageManager);
      }
      // Resume the shared device-owned sync engine in Electron as in API bootstrap.
      folderSync(storageManager);

      logTiming('ExpressServer', expressStart);
      console.log('✅ MCP Service and Express Server started successfully');

      // Start the Remote Access Server (separate server for published agents)
      // The Cloudflare tunnel points directly to this server
      console.log('\n🔧 Starting Remote Access Server...');
      try {
        const remoteAccessPort = parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
        {
          const start = Date.now();
          logStartupMilestone('remoteAccessServer_start', { port: remoteAccessPort });
          const remoteAccessServerResult = await startRemoteAccessServer({
            port: remoteAccessPort,
          });
          remoteAccessHttpServer = remoteAccessServerResult?.server ?? remoteAccessServerResult;
          logStartupMilestone('remoteAccessServer_end', {
            port: remoteAccessPort,
            durationMs: Date.now() - start,
          });
        }
        console.log('✅ Remote Access Server started successfully');
      } catch (remoteServerError) {
        console.error('❌ Failed to start Remote Access Server:', remoteServerError);
        console.error('⚠️  Published agents (MCP/Chat) will not be accessible');
        // Don't fail startup if remote access server fails
      }

      console.log('\n🔧 Starting Remote Webhook Server...');
      try {
        const remoteWebhookPort = parseInt(process.env.REMOTE_WEBHOOK_PORT || '49120', 10);
        {
          const start = Date.now();
          logStartupMilestone('remoteWebhookServer_start', { port: remoteWebhookPort });
          const remoteWebhookServerResult = await startRemoteWebhookServer({
            port: remoteWebhookPort,
          });
          remoteWebhookHttpServer = remoteWebhookServerResult?.server ?? remoteWebhookServerResult;
          logStartupMilestone('remoteWebhookServer_end', {
            port: remoteWebhookPort,
            durationMs: Date.now() - start,
          });
        }
        console.log('✅ Remote Webhook Server started successfully');
      } catch (remoteWebhookError) {
        console.error('❌ Failed to start Remote Webhook Server:', remoteWebhookError);
        console.error('⚠️  Webhook triggers will not be accessible');
      }

      console.log('Available integrations:');

      // Log available providers
      if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
        console.log('  ✅ Google Workspace');
      } else {
        console.log('  ⚠️  Google Workspace (not configured)');
      }

      const totalTime = Date.now() - startTime;
      logStartupMilestone('initializeServices_total', {
        totalTimeMs: totalTime,
        serviceTimings,
      });
      console.log(`⏱️ [Startup] Total initializeServices: ${totalTime}ms`);
      console.log('✅ All services initialized successfully');
    } catch (err) {
      console.error('⚠️ Failed to start MCP Service and Express Server:', err);
      throw err;
    }
  } catch (error) {
    console.error('❌ Failed to initialize services:', error);
    throw error;
  }
}

function getWindowsIconPath(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  // In packaged builds, extraResources puts assets under process.resourcesPath/assets/
  // In dev, the ico is at <repo>/assets/icons/icon.ico
  const workspaceRoot =
    typeof PathManager.findWorkspaceRoot === 'function' ? PathManager.findWorkspaceRoot() : null;
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'assets', 'icons', 'icon.ico') : '',
    workspaceRoot ? path.join(workspaceRoot, 'assets', 'icons', 'icon.ico') : '',
    path.join(__dirname, '..', '..', '..', '..', 'assets', 'icons', 'icon.ico'),
    path.join(__dirname, '..', '..', '..', 'assets', 'icons', 'icon.ico'),
    path.join(__dirname, '..', '..', 'assets', 'icons', 'icon.ico'),
    path.join(__dirname, '..', 'assets', 'icons', 'icon.ico'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function createWindow(options?: { mode?: 'local' | 'remote'; remoteUrl?: string }) {
  const mode = options?.mode ?? 'local';
  const preloadPath = mode === 'remote' ? undefined : path.join(__dirname, isCustomerVmOnlyHost() ? 'customer-setup-preload.js' : 'preload.js');
  const windowTitle = desktopEnvironment?.productName || (isComputerUse() ? `Aglit Computer Use${isDev ? ' (Dev)' : ''}` : isDev ? 'Aglit Mini Computer (Dev)' : 'Aglit Mini Computer');
  const disableBackgroundThrottling =
    parseBoolEnv(process.env.AGLIT_DISABLE_BACKGROUND_THROTTLING, false) ||
    shouldKeepManagedRendererHotWhenHidden();
  const startHidden = isAppShellHiddenForStartup();
  const managedHostOnlyWindow = mode === 'local' && startHidden && isSupervisedRuntimeGeneration;
  let windowsHostWarmup: { startedAt: number; pending: Promise<void>; current(): boolean } | undefined;
  if (
    process.platform === 'darwin' &&
    !startHidden &&
    app.dock &&
    typeof app.dock.show === 'function'
  ) {
    app.dock.show();
  }
  logMacDockState('createWindow:enter');

  appendStartupProfile('createWindow_enter', {
    mode,
    isDev,
    serverPort: process.env.SERVER_PORT,
  });

  mainWindow = new BrowserWindow({
    show: !startHidden,
    width: 900,
    height: 700,
    // Match the device theme so native window corners do not flash the opposite color.
    backgroundColor: managedHostOnlyWindow
      ? '#000000'
      : nativeTheme?.shouldUseDarkColors
        ? '#161617'
        : '#ffffff',
    title: windowTitle,
    // Keep Windows caption buttons in the system title bar, outside the renderer's toolbar.
    ...(process.platform === 'win32'
      ? {
          icon: getWindowsIconPath(),
        }
      : {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 10, y: 4 } as any,
        }),
    resizable: true,
    minimizable: true,
    maximizable: true,
    closable: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false, // Keep disabled for security
      webSecurity: true, // Keep enabled for security
      allowRunningInsecureContent: false, // Keep disabled for security
      plugins: false, // Disable plugins for security
      experimentalFeatures: false,
      webviewTag: false, // Disable unless specifically needed
      nativeWindowOpen: false, // Prevent new window creation
      // Throttle hidden/minimized renderers so background mode stays low impact.
      backgroundThrottling: !disableBackgroundThrottling,
      // Accept first mouse click when window is inactive (macOS)
      // Allows clicking from overlay to main window in one click
      acceptFirstMouse: true,
      // Add proper Content Security Policy
      additionalArguments: ['--enable-features=ElectronSerialChooser,ElectronWebUSB'],
    },
  });

  appendStartupProfile('browserWindow_created', {
    mode,
    bounds: mainWindow.getBounds(),
    hiddenForManagedRuntime: shouldStartHiddenForManagedRuntime(),
  });

  if (startHidden) {
    applyDemoModeWindowHiddenState(mainWindow);
    applyManagedHiddenAppShellForStartup('createWindow');
  }

  const setMainWindowBackgroundThrottling = (throttle: boolean, reason: string) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }
    if (disableBackgroundThrottling) {
      return;
    }
    const desiredState = throttle;
    const webContents = mainWindow.webContents as typeof mainWindow.webContents & {
      setBackgroundThrottling?: (enabled: boolean) => void;
    };
    if (typeof webContents.setBackgroundThrottling === 'function') {
      webContents.setBackgroundThrottling(desiredState);
      console.log('[Performance] Main window background throttling updated.', {
        enabled: desiredState,
        reason,
      });
    }
  };

  mainWindow.once('show', () => {
    appendStartupProfile('browserWindow_show');
    logMacDockState('mainWindow:show');
    try {
      mainWindow?.setFocusable(true);
    } catch {
      // Ignore unsupported platforms/builds.
    }
    setMainWindowBackgroundThrottling(false, 'show');
  });

  mainWindow.on('hide', () => {
    logMacDockState('mainWindow:hide');
    setMainWindowBackgroundThrottling(true, 'hide');
  });

  mainWindow.on('focus', () => {
    logMacDockState('mainWindow:focus');
    try {
      mainWindow?.setFocusable(true);
    } catch {
      // Ignore unsupported platforms/builds.
    }
    setMainWindowBackgroundThrottling(false, 'focus');
  });

  mainWindow.on('blur', () => {
    logMacDockState('mainWindow:blur');
    setMainWindowBackgroundThrottling(true, 'blur');
  });

  mainWindow.on('minimize', () => {
    setMainWindowBackgroundThrottling(true, 'minimize');
  });

  mainWindow.on('restore', () => {
    try {
      mainWindow?.setFocusable(true);
    } catch {
      // Ignore unsupported platforms/builds.
    }
    setMainWindowBackgroundThrottling(false, 'restore');
  });

  mainWindow.webContents.once('dom-ready', () => {
    appendStartupProfile('webContents_dom_ready', { url: mainWindow?.webContents?.getURL() });
  });

  mainWindow.webContents.once('did-finish-load', () => {
    appendStartupProfile('webContents_did_finish_load', { url: mainWindow?.webContents?.getURL() });
  });

  attachWebContentsConsoleLogging(mainWindow.webContents, 'main-window');

  const applyAppTitle = (rawTitle?: string) => {
    // The shared renderer title must not rename the standalone Desktop product.
    if (desktopEnvironment || isComputerUse()) return windowTitle;
    const baseTitle = (rawTitle && rawTitle.trim().length > 0 ? rawTitle : 'Aglit Mini Computer')
      .replace(/^Aglit(?: AI)?(?! Mini Computer)(?=$|[\s—–:-])/, 'Aglit Mini Computer');
    if (!isDev || baseTitle.includes('(Dev)')) return baseTitle;
    if (baseTitle.startsWith('Aglit')) return baseTitle.replace('Aglit Mini Computer', 'Aglit Mini Computer (Dev)');
    return `${baseTitle} (Dev)`;
  };

  mainWindow.on('page-title-updated', (event: Event, title: string) => {
    event.preventDefault();
    mainWindow?.setTitle(applyAppTitle(title));
  });
  mainWindow.setTitle(applyAppTitle(mainWindow.getTitle()));

  const allowProdDevtools = process.env.AGLIT_OPEN_DEVTOOLS === '1';
  const disableDevtoolsInProduction = !isDev && !allowProdDevtools;
  if (disableDevtoolsInProduction) {
    // Prevent opening DevTools/inspect shortcuts in production builds.
    mainWindow.webContents.on('before-input-event', (event: Event, input: any) => {
      const key = String(input?.key ?? '').toLowerCase();
      const modifier = Boolean(input?.meta) || Boolean(input?.control);
      const opensDevTools =
        key === 'f12' ||
        (modifier && Boolean(input?.alt) && (key === 'i' || key === 'j')) ||
        (modifier && Boolean(input?.shift) && (key === 'i' || key === 'j' || key === 'c'));
      if (opensDevTools) {
        event.preventDefault();
      }
    });

    // Block default webContents context menus to avoid inspect-element entries.
    mainWindow.webContents.on('context-menu', (event: Event) => {
      event.preventDefault();
    });

    mainWindow.webContents.on('devtools-opened', () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
        return;
      }
      mainWindow.webContents.closeDevTools();
    });
  }

  // Create application menu
  const viewSubmenu: any[] = [{ role: 'reload' }, { role: 'forceReload' }];
  if (!disableDevtoolsInProduction) {
    viewSubmenu.push({
      label: 'Toggle Developer Tools',
      accelerator: process.platform === 'darwin' ? 'Cmd+D' : 'Ctrl+D',
      click: () => {
        if (mainWindow) {
          mainWindow.webContents.toggleDevTools();
        }
      },
    });
  }
  viewSubmenu.push(
    { type: 'separator' },
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' }
  );

  const template: any = [
    {
      label: 'File',
      submenu: [{ role: 'quit' }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: viewSubmenu,
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];

  if (process.platform === 'darwin') {
    template.unshift({
      label: app.getName(),
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideothers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });

    // Window menu
    template[4].submenu = [
      { role: 'close' },
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      { role: 'front' },
    ];
  }

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  // Register global shortcut to open root agent chat (Cmd+Shift+L on macOS, Ctrl+Shift+L on Windows/Linux)
  if (globalShortcut && !isCustomerVmOnlyHost()) {
    const shortcutKey = process.platform === 'darwin' ? 'Command+Shift+L' : 'Control+Shift+L';
    const registered = globalShortcut.register(shortcutKey, async () => {
      if (isMacDemoModeHidden()) {
        console.log('[DemoMode] Ignoring root-agent shortcut while Demo Mode is active.');
        return;
      }
      console.log('🎯 [GlobalShortcut] Opening root agent chat via', shortcutKey);
      try {
        // Open the root agent in text mode
        await handleDeepLink(`${APP_SCHEME}://chats`);
} catch (error) {
        console.error('❌ [GlobalShortcut] Failed to open root agent chat:', error);
      }
    });
    if (registered) {
      console.log('✅ [GlobalShortcut] Registered', shortcutKey, 'to open root agent chat');
    } else {
      console.warn('⚠️ [GlobalShortcut] Failed to register', shortcutKey);
    }
  }

  // Initialize Avatar Overlay mode handlers before the renderer loads (so invoke calls don't race)
  if (!isCustomerVmOnlyHost()) {
    setupScreenOverlayHandlers();
  }
  if (powerMonitor && !systemSuspendListenerRegistered) {
    systemSuspendListenerRegistered = true;
    powerMonitor.on('suspend', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('system:suspend');
      }
    });
    powerMonitor.on('lock-screen', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('system:suspend');
      }
    });
    powerMonitor.on('resume', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('system:resume');
      }
    });
    powerMonitor.on('unlock-screen', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('system:resume');
      }
    });
  }
  if (mode === 'remote') {
    const targetUrl = options?.remoteUrl;
    if (!targetUrl) {
      throw new Error('Remote execution requested but no remoteUrl provided.');
    }
    console.log(`🌐 [Remote Mode] Loading remote UI from ${targetUrl}`);
    await mainWindow.loadURL(targetUrl);
  } else if (isDev) {
    const devFrontendHost = process.env.VITE_DESKTOP_APP_HOST || '127.0.0.1';
    const devFrontendPort = process.env.VITE_DESKTOP_APP_PORT || '5174';
    const serverPort = process.env.SERVER_PORT || '49117';
    const devAppURL =
      process.env.VITE_DEV_SERVER_URL || `http://${devFrontendHost}:${devFrontendPort}`;
    const devURL = managedHostOnlyWindow ? buildRemoteDesktopHostUrl(devAppURL) : devAppURL;
    if (managedHostOnlyWindow) {
      managedDesktopHostWindow = mainWindow;
      managedDesktopHostDocumentUrl = new URL(devURL).href;
    }
    const devFallbackUrl = `http://127.0.0.1:${serverPort}`;
    if (process.platform === 'win32' && mode === 'local' &&
        !managedHostOnlyWindow && !isCustomerVmOnlyHost()) {
      // Load the isolated host alongside the visible Dev UI, rather than
      // serializing two cold module graphs before it can answer an offer.
      void ensureRemoteDesktopHostWindow(new URL(devAppURL).origin).catch(error => {
        console.warn('[RemoteDesktopWebRtc] Early Windows Dev host startup failed:', error);
      });
    }

    // Wait for frontend server to be available
    const waitForFrontend = async (url: string, maxRetries = 30, retryDelay = 1000) => {
      for (let i = 0; i < maxRetries; i++) {
        const attemptStart = Date.now();
        appendStartupProfile('loadURL_attempt', { url, attempt: i + 1, maxRetries });
        try {
          await mainWindow!.loadURL(url);
          appendStartupProfile('loadURL_success', {
            url,
            attempt: i + 1,
            durationMs: Date.now() - attemptStart,
          });
          console.log('✅ Frontend server connected successfully');
          return;
        } catch (error) {
          if (i < maxRetries - 1) {
            console.log(`⏳ Waiting for frontend server... (${i + 1}/${maxRetries})`);
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          } else {
            console.error('❌ Failed to connect to frontend server after maximum retries');
            throw error;
          }
        }
      }
    };

    const allowDevFrontendFallback = String(process.env.AGLIT_DEV_ALLOW_UI_FALLBACK || '0') === '1';
    const devFrontendInitialRetryCount = Math.max(
      1,
      Number.parseInt(
        process.env.AGLIT_DEV_FRONTEND_CONNECT_RETRIES || (allowDevFrontendFallback ? '30' : '120'),
        10
      ) || (allowDevFrontendFallback ? 30 : 120)
    );
    const devFrontendInitialRetryDelayMs = Math.max(
      100,
      Number.parseInt(process.env.AGLIT_DEV_FRONTEND_CONNECT_RETRY_DELAY_MS || '500', 10) || 500
    );
    const devFrontendFallbackReconnectAttempts = Math.max(
      1,
      Number.parseInt(process.env.AGLIT_DEV_FRONTEND_RECONNECT_ATTEMPTS || '120', 10) || 120
    );
    const devFrontendFallbackReconnectDelayMs = Math.max(
      100,
      Number.parseInt(process.env.AGLIT_DEV_FRONTEND_RECONNECT_DELAY_MS || '1000', 10) || 1000
    );

    const reconnectToUrl = (
      label: string,
      url: string,
      attempt = 1,
      onSuccess?: () => void
    ): void => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        return;
      }
      if (attempt > devFrontendFallbackReconnectAttempts) {
        console.warn(
          `⚠️ Timed out reconnecting to ${label} after ${devFrontendFallbackReconnectAttempts} attempts`
        );
        return;
      }

      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed()) {
          return;
        }

        void mainWindow
          .loadURL(url)
          .then(() => {
            console.log(`✅ Reconnected to ${label}`);
            onSuccess?.();
          })
          .catch((error: unknown) => {
            if (attempt === 1 || attempt % 10 === 0) {
              console.log(
                `⏳ Retrying ${label} reconnect... (${attempt}/${devFrontendFallbackReconnectAttempts})`
              );
            }
            if (attempt >= devFrontendFallbackReconnectAttempts) {
              console.warn(
                `⚠️ Could not reconnect to ${label} after ${devFrontendFallbackReconnectAttempts} attempts`,
                error
              );
              return;
            }
            reconnectToUrl(label, url, attempt + 1, onSuccess);
          });
      }, devFrontendFallbackReconnectDelayMs);
    };

    const reconnectToDevFrontend = (attempt = 1): void => {
      reconnectToUrl('Vite dev frontend from fallback UI', devURL, attempt);
    };

    try {
      await waitForFrontend(devURL, devFrontendInitialRetryCount, devFrontendInitialRetryDelayMs);
    } catch (error) {
      if (!allowDevFrontendFallback) {
        console.error(
          `❌ Dev frontend unavailable at ${devURL}. Refusing to fall back to the non-HMR Express UI in dev mode.`,
          error
        );
        throw error;
      }
      console.warn(
        `⚠️ Dev frontend unavailable at ${devURL}. Falling back to local Express UI at ${devFallbackUrl}.`,
        error
      );
      try {
        await waitForFrontend(
          devFallbackUrl,
          devFrontendInitialRetryCount,
          devFrontendInitialRetryDelayMs
        );
        console.log('✅ Loaded fallback Express UI in dev mode');
      } catch (fallbackError) {
        console.warn(
          `⚠️ Fallback Express UI unavailable at ${devFallbackUrl}. Retrying until the local API is ready.`,
          fallbackError
        );
        reconnectToUrl('fallback Express UI', devFallbackUrl);
      }
      reconnectToDevFrontend();
    }
    if (process.env.AGLIT_OPEN_DEVTOOLS === '1') {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    if (allowProdDevtools) {
      console.log('🛠️ [DevTools] Production devtools enabled via AGLIT_OPEN_DEVTOOLS=1');
    }
    // Load from Express server (avoids file:// protocol CSP issues)
    const serverPort = parseInt(process.env.SERVER_PORT || '49117', 10);
    const productionAppURL = `http://localhost:${serverPort}`;
    const productionURL = managedHostOnlyWindow
      ? buildRemoteDesktopHostUrl(productionAppURL)
      : isCustomerHostPackage({ packaged: app.isPackaged, platform: process.platform,
          resourcesPath: process.resourcesPath })
        ? `${productionAppURL}/setup/local-employee`
        : productionAppURL;
    if (managedHostOnlyWindow) {
      managedDesktopHostWindow = mainWindow;
      managedDesktopHostDocumentUrl = new URL(productionURL).href;
    }

    console.log(`📁 Loading built frontend from Express server: ${productionURL}`);

    // Wait for Express server to be ready
    const waitForServer = async (url: string, maxRetries = 30, retryDelay = 500) => {
      for (let i = 0; i < maxRetries; i++) {
        const attemptStart = Date.now();
        appendStartupProfile('loadURL_attempt', { url, attempt: i + 1, maxRetries });
        try {
          await mainWindow!.loadURL(url);
          appendStartupProfile('loadURL_success', {
            url,
            attempt: i + 1,
            durationMs: Date.now() - attemptStart,
          });
          console.log('✅ Frontend loaded from Express server successfully');
          return;
        } catch (error) {
          if (i >= maxRetries - 1) {
            appendStartupProfile('loadURL_error', {
              url,
              attempt: i + 1,
              durationMs: Date.now() - attemptStart,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          if (i < maxRetries - 1) {
            console.log(`⏳ Waiting for Express server... (${i + 1}/${maxRetries})`);
            await new Promise(resolve => setTimeout(resolve, retryDelay));
          } else {
            console.error('❌ Failed to connect to Express server after maximum retries');
            throw error;
          }
        }
      }
    };

    if (process.platform === 'win32' && isComputerUse() && mode === 'local' &&
        !managedHostOnlyWindow && !isCustomerVmOnlyHost() && productionURL === productionAppURL) {
      // Start the isolated renderer once the original shell commits its local document,
      // while the rest of the shell loads. Never use an uncommitted navigation target.
      const shell = mainWindow.webContents;
      const current = () => !shell.isDestroyed() && isOwnedLocalProductFrame(shell, shell.mainFrame) &&
        new URL(shell.getURL()).origin === productionAppURL && httpServer?.listening && httpServer.address()?.port === serverPort &&
        !(app as any).isQuitting && !quitForUpdateInProgress && !deliberateUserQuitRequested;
      const warmHost = () => {
        if (!current() || shell.getURL() !== productionAppURL + '/') return;
        windowsHostWarmup = {
          startedAt: Date.now(), current,
          pending: ensureRemoteDesktopHostWindow(new URL(shell.getURL()).origin)
            .catch(error => console.warn('[RemoteDesktopWebRtc] Early Windows host startup failed:', error)),
        };
      };
      shell.once('did-navigate', warmHost);
      try { await waitForServer(productionURL); }
      finally { shell.removeListener('did-navigate', warmHost); }
    } else {
      await waitForServer(productionURL);
    }
    if (allowProdDevtools) {
      mainWindow.webContents.openDevTools({ mode: 'detach' });
    }
  }

  // Configure external link handling - open all links in native browser
  mainWindow.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
    if (isCustomerVmOnlyHost() && !isCustomerAuthenticationUrl(url)) return { action: 'deny' };
    if (!isCustomerVmOnlyHost()) console.log('🔗 Intercepting window.open for URL:', url);
    // Open in native browser
    if (isExternalBrowserUrl(url, 'window-open')) {
      const { shell } = require('electron');
      shell.openExternal(url);
    }
    // Prevent creating new Electron windows
    return { action: 'deny' };
  });

  // Handle new window navigation - redirect to native browser
  mainWindow.webContents.on('new-window', (event: any, navigationUrl: string) => {
    if (!isCustomerVmOnlyHost()) console.log('🔗 Intercepting new-window for URL:', navigationUrl);
    event.preventDefault();
    if (isCustomerVmOnlyHost() && !isCustomerAuthenticationUrl(navigationUrl)) return;
    if (!isExternalBrowserUrl(navigationUrl, 'new-window')) return;
    const { shell } = require('electron');
    shell.openExternal(navigationUrl);
  });

  // Handle all external navigation - redirect to native browser
  mainWindow.webContents.on('will-navigate', (event: any, navigationUrl: string) => {
    const parsedUrl = new URL(navigationUrl);
    const currentUrl = mainWindow.webContents.getURL();
    const currentParsedUrl = new URL(currentUrl);

    // Allow navigation within the same origin (our app)
    if (parsedUrl.origin === currentParsedUrl.origin) {
      if (!isCustomerVmOnlyHost()) console.log('🔗 Allowing same-origin navigation:', navigationUrl);
      return;
    }

    // Redirect external links to native browser
    if (!isCustomerVmOnlyHost()) console.log('🔗 Redirecting external navigation to native browser:', navigationUrl);
    event.preventDefault();
    if (isCustomerVmOnlyHost() && !isCustomerAuthenticationUrl(navigationUrl)) return;
    if (!isExternalBrowserUrl(navigationUrl, 'will-navigate')) return;
    const { shell } = require('electron');
    shell.openExternal(navigationUrl);
  });

  // Handle traffic light visibility
  let trafficLightVisible = false;

  const showTrafficLights = () => {
    if (mainWindow && !trafficLightVisible) {
      (mainWindow as any).setTrafficLightPosition({ x: 4, y: 4 });
      trafficLightVisible = true;
    }
  };

  const hideTrafficLights = () => {
    if (mainWindow && trafficLightVisible) {
      // Move off-screen to hide
      (mainWindow as any).setTrafficLightPosition({ x: -100, y: 4 });
      trafficLightVisible = false;
    }
  };

  // Initially hide traffic lights
  setTimeout(hideTrafficLights, 100);

  // Show/hide based on mouse position
  ipcMain.removeAllListeners('traffic-lights-hover');
  ipcMain.on('traffic-lights-hover', (event: any, isHovering: any) => {
    if (isHovering) {
      showTrafficLights();
    } else {
      // Delay hiding to prevent flicker
      setTimeout(() => {
        if (!trafficLightVisible) return;
        hideTrafficLights();
      }, 500);
    }
  });

  // macOS retains its background window convention. Windows Close requests
  // actual shutdown; explicit Exit is never held until background work drains.
  mainWindow.on('close', (event: any) => {
    observeSourceQuitLifecycle('main-window-close', event);
    if (
      process.platform === 'darwin' &&
      !app.isQuitting
    ) {
      logMacDockState('mainWindow:close:before-hide');
      event.preventDefault();
      mainWindow?.hide();
      logMacDockState('mainWindow:close:after-hide');
      return;
    }

    if (process.platform !== 'darwin' && !app.isQuitting) {
      event.preventDefault();
      deliberateUserQuitRequested = true;
      (app as any).isQuitting = true;
      app.quit();
      return;
    }
  });

  const createdMainWindow = mainWindow;
  createdMainWindow.webContents.on('will-prevent-unload', (event: any) => {
    observeSourceQuitLifecycle('will-prevent-unload', event);
    if (deliberateUserQuitRequested) event.preventDefault();
  });
  createdMainWindow.on('closed', () => {
    observeSourceQuitLifecycle('main-window-closed');
    if (managedDesktopHostWindow === createdMainWindow) {
      managedDesktopHostWindow = null;
      managedDesktopHostDocumentUrl = null;
    }
    if (mainWindow === createdMainWindow) mainWindow = null;
  });

  // Set up auto-updater with main window
  if (autoUpdaterService) {
    autoUpdaterService.setMainWindow(mainWindow);
    console.log('✅ Auto-updater attached to main window');
  }

  if (mode !== 'remote' && !managedHostOnlyWindow && !isCustomerVmOnlyHost()) {
    // Start the hidden WebRTC host in the background: requests queue in the forwarder until it is
    // ready, and waiting here held startup (and update acceptance) for up to 26 s on busy Macs.
    try {
      const hostStart = windowsHostWarmup?.startedAt ?? Date.now();
      const startHost = async () => {
        if (windowsHostWarmup) {
          // A failed warmup releases its window. Retry through the normal startup
          // path if the same shell is still on our origin, even after an in-app route change.
          await windowsHostWarmup.pending;
          if (!windowsHostWarmup.current()) return;
        }
        const loadedOrigin = new URL(mainWindow.webContents.getURL()).origin;
        await ensureRemoteDesktopHostWindow(loadedOrigin);
        logStartupMilestone('remoteDesktopHostWindow_ready', { durationMs: Date.now() - hostStart });
      };
      void startHost().catch(error => console.warn('[RemoteDesktopWebRtc] Failed to start isolated host renderer:', error));
    } catch (error) {
      console.warn('[RemoteDesktopWebRtc] Failed to start isolated host renderer:', error);
    }
  } else if (managedHostOnlyWindow) {
    installRemoteDesktopHostRendererRecovery(createdMainWindow, managedDesktopHostDocumentUrl!,
      () => mainWindow === createdMainWindow && managedDesktopHostWindow === createdMainWindow);
    remoteDesktopWebRtcRequestForwarder.flush();
  }
}

// Startup logic - different for supervised runtime, Electron, and pure Node.js
if (shouldRunRuntimeSupervisor) {
  app
    .whenReady()
    .then(async () => {
      // Ensure the supervisor process itself is hidden (no Dock icon) for managed
      // guests. The early top-level block above does the best-effort sync hide;
      // this guarantees it after the app is ready and also covers any policy resets.
      if (process.platform === 'darwin' && shouldStartHiddenForManagedRuntime()) {
        applyManagedHiddenAppShellForStartup('supervisor-ready');
      }
      const managedDeviceId = (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim();
      let persistentPublisherLifecycle;
      if (managedDeviceId && isProviderMediaFanoutEnabled()) {
        configureDesktopDisplayMediaRequestHandler();
        persistentPublisherLifecycle = createElectronPersistentDesktopPublisherLifecycle({
          BrowserWindow,
          ipcMain,
          userDataPath: PathManager.getUserDataPath(),
          deviceId: managedDeviceId,
          publicApiBaseUrl:
            process.env.AGLIT_APP_ORIGIN?.trim() ||
            process.env.AGLIT_PUBLIC_API_BASE_URL?.trim() ||
            '',
          prepareCapture(webContentsId, request) {
            pendingDisplayMediaTargetsByWebContentsId.set(webContentsId, {
              streamId: request.streamId,
              streamType: request.streamType,
              appId: request.appId,
              appName: request.appName,
              windowId: request.windowId,
              windowTitle: request.windowTitle,
              displayId: request.displayId,
              captureSpeakerAudio: false,
              requestedAt: Date.now(),
            });
          },
          async dispatchInput(request, packet) {
            const message = packet as WebRtcInputMessage;
            if (!message?.type || !message.target) {
              throw new Error('Cloudflare Realtime input packet is missing type or target');
            }
            await dispatchWebRtcInput(request.employeeId, request.sessionId, message);
          },
        });
      }
      const supervisor = await startRuntimeGenerationSupervisor({
        stableMainPort: Number(process.env.SERVER_PORT || 49117),
        ...(persistentPublisherLifecycle ? { persistentPublisherLifecycle } : {}),
      });
      if (isDevModeEarly()) {
        await initializeStatusTray();
      }
      app.on('activate', () => {
        if (!isTrayOnlyDesktop()) void supervisor.focusActiveGeneration();
      });
    })
    .catch((error: unknown) => {
      if (error instanceof RuntimeSupervisorAlreadyRunningError) {
        console.warn(`[DeploySupervisor] ${error.message}; exiting duplicate startup.`);
        app.exit(0);
        return;
      }
      console.error('[DeploySupervisor] Failed to start runtime supervisor:', error);
      app.exit(1);
    });
} else if (shouldStartElectronApp) {
  // Electron application startup
  app.whenReady().then(async () => {
    logStartupMilestone('electron_whenReady_enter', { isPackaged: app.isPackaged });
    recordDesktopStartupPhase('process_start');
    recordDesktopStartupPhase('app_ready');
    logStartupMilestone('interrupted_chat_capture_enter');
    const interruptedComputerUseChats = await captureInterruptedComputerUseChats();
    logStartupMilestone('interrupted_chat_capture_exit', { count: interruptedComputerUseChats.length });
    if (isDev && process.platform === 'darwin') startRendererMemoryGovernor();
    try {
      // Source Dev keeps its signed Electron container between source generations.
      // Refresh its Dock icon from the current assets without modifying that container.
      if (process.platform === 'darwin' && process.defaultApp && process.env.AGLIT_DEV_SOURCE_ROOT) {
        const icon = nativeImage.createFromPath(
          path.join(process.env.AGLIT_DEV_SOURCE_ROOT, 'assets/icons/icon-dev.png')
        );
        if (!icon.isEmpty()) app.dock?.setIcon(icon);
      }
      // The desktop tool targets this renderer through the macOS accessibility tree when it must
      // interact without activating the app. Electron otherwise enables renderer accessibility
      // lazily, leaving only native title-bar controls visible. Electron requires this call after
      // readiness; calling it during module initialization aborts the Electron API setup.
      if (typeof app.setAccessibilitySupportEnabled === 'function') {
        app.setAccessibilitySupportEnabled(true);
      }
      await resetMacPermissionsOnDevStart();

      // Configure Cloudflare Analytics header fix for Electron (must be before window loads)
      const { session } = require('electron');
      const shouldDebugAnalyticsRequests = process.env.AGLIT_ANALYTICS_DEBUG === '1';

      if (shouldDebugAnalyticsRequests) {
        const analyticsUrlPatterns = [
          'https://www.googletagmanager.com/*',
          'https://www.google-analytics.com/*',
          'https://region1.google-analytics.com/*',
          'https://analytics.google.com/*',
          'https://region1.analytics.google.com/*',
        ];

        session.defaultSession.webRequest.onBeforeRequest(
          { urls: analyticsUrlPatterns },
          (details: any, callback: any) => {
            log.info(`[AnalyticsDebug] -> ${details.method || 'GET'} ${details.url}`);
            callback({});
          }
        );

        session.defaultSession.webRequest.onCompleted(
          { urls: analyticsUrlPatterns },
          (details: any) => {
            log.info(
              `[AnalyticsDebug] <- ${details.statusCode} ${details.method || 'GET'} ${details.url}`
            );
          }
        );

        session.defaultSession.webRequest.onErrorOccurred(
          { urls: analyticsUrlPatterns },
          (details: any) => {
            log.warn(
              `[AnalyticsDebug] xx ${details.error} ${details.method || 'GET'} ${details.url}`
            );
          }
        );
      }

      // Spoof origin as aglit.ai for Cloudflare Analytics
      session.defaultSession.webRequest.onBeforeSendHeaders((details: any, callback: any) => {
        // A browser WebSocket cannot set private SDK headers. Bind only the fixed local voice
        // endpoint to our original product main frame or a registered chat overlay frame.
        try {
          const target = new URL(details.url);
          const port = Number(process.env.SERVER_PORT || 49117);
          const localVoiceTarget = details.resourceType === 'webSocket' &&
            target.protocol === 'ws:' && ['127.0.0.1', 'localhost'].includes(target.hostname) &&
            target.port === String(port) && target.pathname === '/voice/ws';
          const devApiOrigin = isDev ? new URL(process.env.VITE_DEV_SERVER_URL ||
            `http://${process.env.VITE_DESKTOP_APP_HOST || '127.0.0.1'}:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`).origin : null;
          const capturePath = target.pathname.replace(/^\/api\//, '/');
          const registeredCapture = details.method === 'GET' && target.protocol === 'http:' &&
            ['127.0.0.1', 'localhost'].includes(target.hostname) &&
            (target.port === String(port) || target.origin === devApiOrigin) &&
            ['getRegisteredDeviceWebRtcVideo', 'getRegisteredDeviceWebRtcFrame'].includes(
              matchTerminalControlRoute('GET', capturePath)?.operationId ?? '');
          // Every local publisher keeps SDK credentials in main. The backend still
          // checks the enrolled employee, attachment and live signaling tuple.
          if (localVoiceTarget || registeredCapture) {
            for (const key of Object.keys(details.requestHeaders)) {
              if (key.toLowerCase() === 'x-aglit-sdk-authorization') delete details.requestHeaders[key];
            }
            const contents = require('electron').webContents.fromId(details.webContentsId);
            const frame = details.frame;
            const captureHost = registeredCapture && [
              [remoteDesktopHostWindow, remoteDesktopHostDocumentUrl],
              [managedDesktopHostWindow, managedDesktopHostDocumentUrl],
            ].some(([host, documentUrl]) => host && !host.isDestroyed() && documentUrl &&
              contents === host.webContents && frame === contents.mainFrame && frame?.url === documentUrl);
            if (details.method === 'GET' && (registeredCapture ? captureHost : isOwnedLocalProductFrame(contents, frame)) &&
                !target.username && !target.password && !target.hash) {
              Object.assign(details.requestHeaders, getLocalSdkAuthorizationHeaders());
            }
          }
          // The app's own window identifies itself on its other local requests. Page content
          // can neither read nor choose this value.
          const localApiTarget = ['http:', 'ws:'].includes(target.protocol) &&
            ((['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === String(port)) ||
              target.origin === devApiOrigin);
          for (const key of Object.keys(details.requestHeaders)) {
            if (key.toLowerCase() === LOCAL_APP_AUTHORIZATION_HEADER) delete details.requestHeaders[key];
          }
          if (localApiTarget && !target.username && !target.password) {
            const contents = require('electron').webContents.fromId(details.webContentsId);
            if (isOwnedLocalProductFrame(contents, details.frame) || isOriginalCaptureHostFrame(contents, details.frame)) {
              Object.assign(details.requestHeaders, getLocalAppAuthorizationHeaders());
            }
          }
        } catch {
          // No credential is injected when the owned frame or local runtime is unavailable.
        }
        if (details.url.includes('cloudflareinsights.com/cdn-cgi/rum')) {
          details.requestHeaders['Content-Type'] = 'application/json';
          details.requestHeaders['Origin'] = 'https://aglit.ai';
          details.requestHeaders['Referer'] = 'https://aglit.ai/';
          if (!details.requestHeaders['Accept']) {
            details.requestHeaders['Accept'] = 'application/json, */*';
          }
        }
        callback({ requestHeaders: details.requestHeaders });
      });

      // Intercept and modify payload to replace localhost URLs with aglit.ai URLs
      session.defaultSession.webRequest.onBeforeRequest((details: any, callback: any) => {
        if (details.url.includes('cloudflareinsights.com/cdn-cgi/rum') && details.uploadData) {
          try {
            const uploadData = details.uploadData[0];
            const debugPayload = process.env.AGLIT_DEBUG_CLOUDFLARE === '1';
            if (uploadData && uploadData.bytes) {
              let payloadStr = uploadData.bytes.toString('utf8');
              const desktopPort = process.env.VITE_DESKTOP_APP_PORT || '5174';
              const loopbackOrigins = [
                `http://localhost:${desktopPort}`,
                `http://127.0.0.1:${desktopPort}`,
              ];
              for (const loopbackOrigin of loopbackOrigins) {
                const escapedOrigin = loopbackOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const originPattern = new RegExp(`${escapedOrigin}/`, 'g');
                const bareOriginPattern = new RegExp(escapedOrigin, 'g');
                const bareHostPattern = new RegExp(
                  loopbackOrigin.replace(/^https?:\/\//, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                  'g'
                );
                payloadStr = payloadStr.replace(originPattern, 'https://aglit.ai/');
                payloadStr = payloadStr.replace(bareOriginPattern, 'https://aglit.ai');
                payloadStr = payloadStr.replace(bareHostPattern, 'aglit.ai');
              }

              try {
                const payload = JSON.parse(payloadStr);
                if (payload.url && payload.url.includes('localhost')) {
                  payload.url = payload.url.replace(
                    new RegExp(`http://localhost:${desktopPort}`, 'g'),
                    'https://aglit.ai'
                  );
                }
                if (payload.referrer && payload.referrer.includes('localhost')) {
                  payload.referrer = payload.referrer.replace(
                    new RegExp(`http://localhost:${desktopPort}`, 'g'),
                    'https://aglit.ai'
                  );
                }
                payloadStr = JSON.stringify(payload);
              } catch (parseError) {
                // Payload is not JSON, use string replacement
              }

              const modifiedBuffer = Buffer.from(payloadStr, 'utf8');
              callback({
                uploadData: [{ ...uploadData, bytes: modifiedBuffer }],
              });
              return;
            }
          } catch (error) {
            console.warn('📊 Failed to modify RUM payload:', error);
          }
        }
        callback({});
      });

      let hasLoggedCorsFix = false;
      session.defaultSession.webRequest.onHeadersReceived((details: any, callback: any) => {
        if (details.url.includes('cloudflareinsights.com/cdn-cgi/rum')) {
          if (!hasLoggedCorsFix) {
            console.log('📊 Fixing Cloudflare CORS response to allow localhost origin');
            hasLoggedCorsFix = true;
          }
          const responseHeaders = { ...(details.responseHeaders || {}) };
          delete responseHeaders['Access-Control-Allow-Origin'];
          delete responseHeaders['access-control-allow-origin'];
          delete responseHeaders['Access-Control-Allow-Methods'];
          delete responseHeaders['Access-Control-Allow-Headers'];
          delete responseHeaders['Access-Control-Allow-Credentials'];
          const requestOrigin =
            details.requestHeaders?.Origin || details.requestHeaders?.origin || null;
          responseHeaders['Access-Control-Allow-Origin'] = [
            requestOrigin || `http://127.0.0.1:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`,
          ];
          responseHeaders['Access-Control-Allow-Methods'] = [
            'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          ];
          responseHeaders['Access-Control-Allow-Headers'] = ['Content-Type, Accept, Origin'];
          responseHeaders['Access-Control-Allow-Credentials'] = ['true'];
          callback({ responseHeaders });
        } else {
          callback({});
        }
      });

      // Extract bundled Python venvs in the background (non-blocking).
      // Keep this in-process so failures are visible in main logs on every platform.
      if (String(process.env.AGLIT_SKIP_STARTUP_VENV_EXTRACTION || '').trim() === '1') {
        appendStartupProfile('extractBundledVenvs_skipped', {
          reason: 'AGLIT_SKIP_STARTUP_VENV_EXTRACTION',
        });
      } else {
        void (async () => {
          const extractStart = Date.now();
          appendStartupProfile('extractBundledVenvs_start');
          try {
            let extractVenvs: {
              main: () => Promise<{ extracted: number; skipped: number; failed: number }>;
            } | null = null;
            const extractorCandidates = [
              '../scripts/extract-bundled-venvs',
              '../api/scripts/extract-bundled-venvs',
            ];
            for (const candidate of extractorCandidates) {
              try {
                extractVenvs = require(candidate);
                break;
              } catch {
                // Try next candidate.
              }
            }
            if (!extractVenvs || typeof extractVenvs.main !== 'function') {
              throw new Error('extract-bundled-venvs script is unavailable in runtime bundle');
            }

            const result = await extractVenvs.main();
            // Prepare the pinned model runtime while onboarding is visible, so
            // the first conversation does not own its download/install delay.
            if (!PathManager.isDevMode()) {
              const { ensureModelPythonRuntime } = await import('../api/src/utils/model-python-runtime');
              await ensureModelPythonRuntime();
            }
            appendStartupProfile('extractBundledVenvs_end', {
              durationMs: Date.now() - extractStart,
              extracted: result?.extracted ?? null,
              skipped: result?.skipped ?? null,
              failed: result?.failed ?? null,
            });
            if ((result?.extracted ?? 0) > 0) {
              console.log(
                `📦 [Startup] Extracted ${result.extracted} bundled Python environment(s)`
              );
            }
            if ((result?.failed ?? 0) > 0) {
              console.warn(
                `⚠️ [Startup] Bundled Python environment extraction reported failures (${result.failed})`
              );
            }
          } catch (extractError) {
            appendStartupProfile('extractBundledVenvs_end', {
              durationMs: Date.now() - extractStart,
              error: extractError instanceof Error ? extractError.message : String(extractError),
            });
            console.warn(
              '⚠️ [Startup] Bundled Python environment extraction failed:',
              extractError instanceof Error ? extractError.message : extractError
            );
          }
        })();
      }

      // Additional startup permission requests run after window creation in packaged macOS builds.

      // Dependencies managed through Settings → Dependencies dialog
      setupExternalUrlHandlers();
      {
        const start = Date.now();
        const waitBudgetMs = 1500;
        logStartupMilestone('ensureRuntime_start', { stage: 'electron' });
        const runtimeEnsurePromise = ensureRuntime('electron')
          .then(() => {
            logStartupMilestone('ensureRuntime_end', {
              stage: 'electron',
              durationMs: Date.now() - start,
            });
          })
          .catch(error => {
            logStartupMilestone('ensureRuntime_end', {
              stage: 'electron',
              durationMs: Date.now() - start,
              error: error instanceof Error ? error.message : String(error),
            });
            console.warn(
              '[Startup] Runtime ensure failed while running in background:',
              error instanceof Error ? error.message : error
            );
          });

        const completedWithinBudget = await Promise.race([
          runtimeEnsurePromise.then(() => true),
          new Promise<boolean>(resolve => setTimeout(() => resolve(false), waitBudgetMs)),
        ]);
        if (!completedWithinBudget) {
          logStartupMilestone('ensureRuntime_deferred', {
            stage: 'electron',
            waitBudgetMs,
          });
          console.log(
            `[Startup] Runtime ensure still running after ${waitBudgetMs}ms; continuing startup in background`
          );
        }
      }
      {
        const start = Date.now();
        logStartupMilestone('cleanupStaleStartupListeners_start');
        await cleanupStaleStartupListeners();
        logStartupMilestone('cleanupStaleStartupListeners_end', {
          durationMs: Date.now() - start,
        });
      }
      {
        logStartupMilestone('killOrphanChildProcesses_skipped', {
          reason: 'startup-must-not-signal-live-providers',
        });
        console.log(
          '[Startup] Skipping orphan process cleanup on launch; live provider trees must keep running.'
        );
      }

      // Initialize services (this starts Express server)
      let localPersistentPublisherLifecycle:
        | ReturnType<typeof createElectronPersistentDesktopPublisherLifecycle>
        | undefined;
      const localManagedDeviceId = !isSupervisedRuntimeGeneration
        ? (process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim()
        : '';
      if (localManagedDeviceId && isProviderMediaFanoutEnabled()) {
        try {
          configureDesktopDisplayMediaRequestHandler();
          localPersistentPublisherLifecycle = createElectronPersistentDesktopPublisherLifecycle({
            BrowserWindow,
            ipcMain,
            userDataPath: PathManager.getUserDataPath(),
            deviceId: localManagedDeviceId,
            publicApiBaseUrl:
              process.env.AGLIT_APP_ORIGIN?.trim() ||
              process.env.AGLIT_PUBLIC_API_BASE_URL?.trim() ||
              '',
            prepareCapture(webContentsId, request) {
              pendingDisplayMediaTargetsByWebContentsId.set(webContentsId, {
                streamId: request.streamId,
                streamType: request.streamType,
                appId: request.appId,
                appName: request.appName,
                windowId: request.windowId,
                windowTitle: request.windowTitle,
                displayId: request.displayId,
                captureSpeakerAudio: false,
                requestedAt: Date.now(),
              });
            },
            async dispatchInput(request, packet) {
              const message = packet as WebRtcInputMessage;
              if (!message?.type || !message.target) {
                throw new Error('Cloudflare Realtime input packet is missing type or target');
              }
              await dispatchWebRtcInput(request.employeeId, request.sessionId, message);
            },
          });
          const buildInfo = getDesktopBuildInfo();
          await localPersistentPublisherLifecycle.reconcile({
            appPath: __filename,
            fingerprint:
              buildInfo?.publisherFingerprint?.trim() ||
              `local-dev-${buildInfo?.buildId || 'source'}`,
          });
          registerLocalPersistentPublisherOrchestrator(request =>
            localPersistentPublisherLifecycle!.orchestrate(request)
          );
          app.once('before-quit', () => {
            registerLocalPersistentPublisherOrchestrator(null);
            void localPersistentPublisherLifecycle?.close();
          });
          console.log('[PersistentDesktopPublisher] Local lifecycle ready');
        } catch (error) {
          registerLocalPersistentPublisherOrchestrator(null);
          void localPersistentPublisherLifecycle?.close();
          localPersistentPublisherLifecycle = undefined;
          console.warn(
            '[PersistentDesktopPublisher] Local lifecycle unavailable; continuing without it',
            error
          );
        }
      }
      {
        const start = Date.now();
        logStartupMilestone('initializeServices_start');
        await initializeServices();
        logStartupMilestone('initializeServices_end', { durationMs: Date.now() - start });
      }
      servicesInitialized = true;
      initializeMiniComputerCli(interruptedComputerUseChats, readComputerUseTransportStatus);
      initializeRemoteSecurityWindow(container.resolve(RemoteSessionService), path.join(__dirname, 'remote-security-preload.js'), async () => {
        const settings = container.resolve(SystemSettingsService);
        const { remoteAccessDeviceId } = await settings.getSettings();
        if (!remoteAccessDeviceId) return;
        const { readEnrolledAccountDevices } = await import('../api/src/services/remote/personal-device-enrollment');
        const devices = await readEnrolledAccountDevices(container.resolve<FileStorageManager>('StorageManager'));
        if ((await settings.getSettings()).remoteAccessDeviceId !== remoteAccessDeviceId) return;
        const team = devices.find(device => device.deviceId === remoteAccessDeviceId)?.employeeTeam;
        if (typeof team?.name === 'string' && team.name.trim()) return formatTeamDisplayName(team.name, team.ownerEmail);
      });
      initializeTeamAdmissionPrompt(container.resolve<FileStorageManager>('StorageManager'), async () =>
        (await container.resolve(SystemSettingsService).getSettings()).remoteAccessDeviceId || undefined);
      await initializeComputerUse({
        registerChatShutdownCheckpoint: checkpoint => { checkpointStartingComputerUseChats = checkpoint; },
        permissions: getComputerUsePermissionStatus,
        readTransportStatus: readComputerUseTransportStatus,
        windowVisible: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
        setWindowMode: mode => setComputerUseWindowMode(mode, {
          getWindow: () => mainWindow,
          createWindow: () => createWindow({ mode: 'local' }),
          focusWindow: () => focusMainApplicationWindow({ forceReveal: true }),
        }),
        requestPermissions: options => requestComputerUsePermissions({ ...options, permissionAppName: app.getName() }),
      }, interruptedComputerUseChats);
      ensureSupervisedGenerationKeepAlive();
      startStaleRestartResourceReaper();
      scheduleActiveRuntimeStartup();
      // Electron initializes services independently of the standalone API.
      // A pending Desktop update must leave queued input available for rollback.
      if (!isMCPOnly) {
        const { startFollowUpRecovery } = await import('../api/src/services/chat/follow-up-dispatch-runtime');
        const activationHold = path.join(PathManager.getUserDataPath(), '..', 'update-activation.json');
        startFollowUpRecovery(() =>
          !quitForUpdateInProgress && !gracefulQuitRequestedFromSignal && !beforeQuitCleanupPromise &&
          !(app as any).isQuitting && !fs.existsSync(activationHold)
        );
      }

      const demoModeState = await syncMacDemoModeForStartup();
      if (!demoModeState.success) {
        console.warn('⚠️ [DemoMode] Failed to apply startup Demo Mode state:', demoModeState.error);
      }

      // Create window AFTER Express server is ready. Managed Linux lab VMs run
      // remote-access services without a hidden local app shell to avoid idle X11 churn.
      const skipManagedLocalWindow = shouldSkipManagedLocalWindowAtStartup();
      if (!isMCPOnly && !skipManagedLocalWindow) {
        {
          const start = Date.now();
          logStartupMilestone('createWindow_start', { mode: 'local' });
          if (!isComputerUse() || !mainWindow || mainWindow.isDestroyed()) await createWindow({ mode: 'local' });
          logStartupMilestone('createWindow_end', { durationMs: Date.now() - start });
        }
        if (process.platform === 'darwin' && !isComputerUse() && !isCustomerHostPackage({
          packaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath,
        }) && !isCustomerVmOnlyHost()) {
          const audioLifetime = new AbortController();
          const audioWindow = mainWindow;
          let audioOwner: ReturnType<typeof readCustomerGuestLocalOwner> | undefined;
          app.once('will-quit', () => audioLifetime.abort());
          void setupGuestMicrophoneCable({
            profile: PathManager.getUserDataPath(), signal: audioLifetime.signal,
            assertCurrent: () => {
              if (!audioWindow || audioWindow.isDestroyed() || mainWindow !== audioWindow)
                throw Error('Original desktop window required for guest audio setup');
              if (process.env.AGLIT_LOCAL_GUEST === '1') {
                const currentOwner = readCustomerGuestLocalOwner();
                if (!currentOwner || (audioOwner !== undefined &&
                    JSON.stringify(currentOwner) !== JSON.stringify(audioOwner)))
                  throw Error('Original guest enrollment required for audio setup');
                audioOwner ??= currentOwner;
              }
            },
          }).then(receipt => {
            if (!receipt || audioLifetime.signal.aborted || !audioWindow ||
                audioWindow.isDestroyed() || mainWindow !== audioWindow) return;
            // The hidden guest must keep servicing Host requests during audio setup.
            if (receipt.state === 'awaiting-administrator' || receipt.restartRequired) {
              showTrayNotification('Finish microphone setup',
                (receipt.state === 'awaiting-administrator'
                  ? 'Finish the BlackHole 2ch installer in your mini computer. '
                  : 'Save your work and restart your mini computer. ') +
                'Then select BlackHole 2ch in the app that needs your shared microphone.');
            }
          }).catch(error => {
            console.warn('[GuestAudioSetup] Microphone setup unavailable:', error.message);
            if (!audioLifetime.signal.aborted && audioWindow && !audioWindow.isDestroyed() &&
                mainWindow === audioWindow) {
              showTrayNotification('Microphone setup needs attention',
                'Check your connection and the BlackHole installer in your mini computer, then reopen Aglit to retry.');
            }
          });
        }
        try {
          const { startElectronBridgeServer } = require('./electron-bridge-server');
          electronBridgeServer = await startElectronBridgeServer({
            host: '127.0.0.1',
            mainWindow,
            autoUpdaterService,
            orchestratePersistentPublisher: (request: PersistentDesktopPublisherOrchestration) => {
              if (!localPersistentPublisherLifecycle) {
                throw new Error('Publisher lifecycle unavailable');
              }
              return localPersistentPublisherLifecycle.orchestrate(request);
            },
            getLocalBridgeToken: () => {
              const configPath =
                process.env.AGLIT_API_SDK_IPC_CONFIG_PATH?.trim() ||
                process.env.AGLIT_SDK_IPC_CONFIG_PATH?.trim() ||
                path.join(PathManager.getUserDataPath(), 'ipc', 'sdk-ipc.json');
              try {
                const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
                  token?: unknown;
                };
                return typeof parsed.token === 'string' && parsed.token.trim()
                  ? parsed.token.trim()
                  : null;
              } catch {
                return null;
              }
            },
            openChatSession: async ({
              sessionId,
              employeeId,
              mode,
              skipIntroPhrase,
              focus,
            }: {
              sessionId: string;
              employeeId?: string;
              mode?: 'text' | 'voice';
              skipIntroPhrase?: boolean;
              focus?: boolean;
            }) => {
              const params = new URLSearchParams();
              if (employeeId && employeeId.trim()) {
                params.set('employeeId', employeeId.trim());
              }
              params.set('mode', mode === 'text' ? 'text' : 'voice');
              if (skipIntroPhrase) {
                params.set('skipIntroPhrase', '1');
              }
              if (focus === false) {
                params.set('focus', '0');
              }
              const query = params.toString();
              const deepLinkUrl = `${APP_SCHEME}://chats/${encodeURIComponent(sessionId)}${
                query ? `?${query}` : ''
              }`;
              await handleDeepLink(deepLinkUrl);
            },
          });
          console.log(
            `✅ Electron bridge server running on port ${electronBridgeServer?.port ?? 'unknown'}`
          );
        } catch (bridgeError) {
          console.warn('⚠️ [Bridge] Failed to start Electron bridge server:', bridgeError);
        }
        console.log(
          '[Startup][Permissions] Scheduling startup macOS permission checks (lazy no-op guard).'
        );
        void requestStartupMacOSPermissions();
      } else if (skipManagedLocalWindow) {
        recordDesktopStartupPhase('window_skipped');
        logStartupMilestone('createWindow_skipped', { reason: 'managed-runtime-headless' });
        console.log('[ManagedRuntime] Skipping local app window for managed hidden runtime.');
        // Capture still needs its isolated renderer when there is no local app window.
        const hostBase = isDev
          ? process.env.VITE_DEV_SERVER_URL || `http://${process.env.VITE_DESKTOP_APP_HOST || '127.0.0.1'}:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`
          : `http://127.0.0.1:${process.env.SERVER_PORT || '49117'}`;
        try {
          await ensureRemoteDesktopHostWindow(hostBase);
        } catch (error) {
          console.warn('[RemoteDesktopWebRtc] Failed to start headless capture renderer:', error);
        }
      } else {
        console.log('🔧 Running in MCP-only mode - no Electron window created');
      }

      if (!isComputerUse() && (isSupervisedRuntimeGeneration ||
        (!isDevModeEarly() && shouldStartHiddenForManagedRuntime()))) {
        logStartupMilestone('initializeStatusTray_skipped', {
          reason: isSupervisedRuntimeGeneration
            ? 'supervised-runtime-generation'
            : 'background-runtime',
        });
      } else {
        logStartupMilestone('initializeStatusTray_start');
        await initializeStatusTray();
        logStartupMilestone('initializeStatusTray_end');
      }

      const serverPort = parseInt(process.env.SERVER_PORT || '49117');
      console.log(`🔐 OAuth configured for localhost callback on port ${serverPort}`);
      console.log('✅ [Startup] Services initialized, app ready');

      // Handle startup deep links passed in argv (can happen when launched via URL scheme).
      try {
        const schemePrefix = `${APP_SCHEME}://`;
        const deepLinkArg = process.argv.find(
          arg => typeof arg === 'string' && arg.startsWith(schemePrefix)
        );
        if (deepLinkArg) {
          console.log('🔗 [DeepLink] Startup argv deep link:', deepLinkArg);
          queueDeepLink(deepLinkArg, 'startup-argv');
        }
      } catch (error) {
        console.warn('⚠️ [DeepLink] Failed to process startup argv deep link:', error);
      }

      await processPendingDeepLinks();
    } catch (error) {
      console.error('❌ Failed to initialize application:', error);
      if (!isMCPOnly) {
        app.quit();
      } else {
        // In MCP mode, exit with error code for Claude Desktop
        process.exit(1);
      }
    }
  });
} else if (!isElectronContext) {
  // Pure Node.js startup for Claude Desktop
  console.log('🚀 Starting MCP Server in Node.js mode...');
  (async () => {
    // Dependencies (ffmpeg, whisper, piper, etc.) are now managed through
    // Settings → Dependencies dialog instead of auto-installing at startup
    await ensureRuntime('node');

    try {
      await initializeServices();
      servicesInitialized = true; // Mark as initialized
      console.log('✅ MCP Server started successfully in Node.js mode');
      // Keep process running for Claude Desktop stdio communication
    } catch (error) {
      console.error('❌ Failed to initialize MCP server:', error);
      process.exit(1);
    }
  })();
} else {
  console.log('🚫 [DesktopApp] Skipping startup for secondary instance.');
}

/**
 * Handle deep links (aglit-ai:// URLs)
 * Used for OAuth callbacks from Apple Sign In
 */
async function handleDeepLink(url: string): Promise<void> {
  console.log('🔗 [DeepLink] Processing URL:', url);

  try {
    const parsed = new URL(url);

    const userDataDirForDeepLink = app?.getPath ? app.getPath('userData') : null;
    const sendToRendererWhenReady = (channel: string, payload: any) => {
      if (!mainWindow) {
        return;
      }
      const send = () => {
        try {
          mainWindow?.webContents?.send(channel, payload);
        } catch (error) {
          console.warn('⚠️ [DeepLink] Failed to send payload to renderer:', error);
        }
      };

      try {
        // If the page is still loading, wait for did-finish-load to avoid dropping the message.
        if (mainWindow.webContents.isLoadingMainFrame()) {
          if (channel !== 'deep-link-open-chat') {
            mainWindow.webContents.once('did-finish-load', send);
          }
          return;
        }
      } catch {
        // Best-effort.
      }
      send();
    };

    const resolveEmployeeIdForSessionId = (sessionId: string): string | null => {
      if (!userDataDirForDeepLink) {
        return null;
      }
      try {
        const agentsDir = path.join(userDataDirForDeepLink, 'agents');
        if (!fs.existsSync(agentsDir)) {
          return null;
        }
        const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const employeeId = entry.name;
          const sessionPath = path.join(agentsDir, employeeId, 'sessions', sessionId);
          if (fs.existsSync(sessionPath)) {
            return employeeId;
          }
        }
      } catch (error) {
        console.warn('⚠️ [DeepLink] Failed to resolve agent for session:', error);
      }
      return null;
    };

    const ensureMainWindowForDeepLink = async (): Promise<boolean> => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        return true;
      }
      if (isMCPOnly) {
        console.warn('⚠️ [DeepLink] Cannot open chat in MCP-only mode.');
        return false;
      }
      if (shouldSuppressLocalProductShellReveal()) {
        console.log(
          '[DeepLink] Skipping local window create; hosted web/mobile is the product surface.'
        );
        return false;
      }
      try {
        await createWindow({ mode: 'local' });
      } catch (error) {
        console.error('❌ [DeepLink] Failed to create main window for deep link:', error);
        return false;
      }
      return !!mainWindow && !mainWindow.isDestroyed();
    };

    const decodeSegment = (value: string): string => {
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    };

    const normalizeResource = (value: string): string => value.trim().toLowerCase();

    const pathSegments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map(segment => decodeSegment(segment));
    const normalizedHost = normalizeResource(parsed.host || '');

    const matchResourcePath = (resource: string): string[] | null => {
      const normalizedResource = normalizeResource(resource);
      if (normalizedHost === normalizedResource) {
        return pathSegments;
      }
      if (pathSegments.length > 0 && normalizeResource(pathSegments[0]) === normalizedResource) {
        return pathSegments.slice(1);
      }
      return null;
    };

    const focusWindowAndSend = async (
      channel: string,
      payload: any,
      options?: { focus?: boolean }
    ): Promise<void> => {
      const shouldFocus = options?.focus !== false;
      const suppressLocalShell = shouldSuppressLocalProductShellReveal();
      if (!shouldFocus || suppressLocalShell) {
        const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
        if (!targetWindow) {
          console.log(
            suppressLocalShell
              ? '[DeepLink] Skipping local chat window; hosted web/mobile is the product surface.'
              : '[DeepLink] Skipping no-focus chat dispatch because no main window exists'
          );
          return;
        }
        sendToRendererWhenReady(channel, payload);
        return;
      }

      if (await ensureMainWindowForDeepLink()) {
        if (isMacDemoModeHidden()) {
          console.log('[DeepLink] Revealing Demo Mode for focused deep-link dispatch.');
          await restoreFromMacDemoMode();
        }
        focusMainApplicationWindow();
        sendToRendererWhenReady(channel, payload);
      }
    };

    const navigateToView = async (payload: {
      view: 'home' | 'aglits' | 'agents' | 'tasks' | 'chat' | 'container' | 'browser';
      sourceUrl?: string;
      searchQuery?: string;
      employeeId?: string;
      taskId?: string;
      containerProfileId?: string;
      browserProfileId?: string;
      workspaceId?: string;
      resourceType?: 'agent' | 'task' | 'custom_tool';
      resourceId?: string;
    }): Promise<void> => {
      await focusWindowAndSend('deep-link-navigate', payload);
    };

    const openSession = async (sessionIdRaw: string): Promise<void> => {
      const sessionId = decodeSegment((sessionIdRaw || '').trim());
      if (!sessionId) {
        console.warn('⚠️ [DeepLink] session deep link missing sessionId:', url);
        return;
      }

      const explicitEmployeeId = parsed.searchParams.get('employeeId')?.trim() || null;
      const employeeId = explicitEmployeeId || resolveEmployeeIdForSessionId(sessionId);
      const modeParam = parsed.searchParams.get('mode')?.trim().toLowerCase();
      const mode = modeParam === 'voice' ? 'voice' : 'text';
      const focusRequested =
        parsed.searchParams.get('focus')?.trim().toLowerCase() === '0' ||
        parsed.searchParams.get('focus')?.trim().toLowerCase() === 'false'
          ? false
          : true;
      const skipIntroPhrase =
        parsed.searchParams.get('skipIntroPhrase')?.trim().toLowerCase() === '1' ||
        parsed.searchParams.get('skipIntroPhrase')?.trim().toLowerCase() === 'true';

      if (!focusRequested) {
        console.log(
          `💬 [DeepLink] Background session launch requested - sessionId: ${sessionId}, employeeId: ${employeeId ?? ''}`
        );
        return;
      }

      if (!employeeId) {
        console.warn('⚠️ [DeepLink] Session deep link could not resolve employeeId:', {
          sessionId,
          url,
        });
        await focusWindowAndSend('deep-link-open-chat', {
          sessionId,
          employeeId: '',
          mode,
          skipIntroPhrase,
          focus: true,
        });
        return;
      }

      console.log(
        `💬 [DeepLink] Open session requested - sessionId: ${sessionId}, employeeId: ${employeeId}`
      );
      await focusWindowAndSend('deep-link-open-chat', {
        sessionId,
        employeeId,
        mode,
        skipIntroPhrase,
        focus: true,
      });
    };

    const resolveSearchQuery = (segments: string[]): string => {
      const fromQuery =
        parsed.searchParams.get('q')?.trim() || parsed.searchParams.get('query')?.trim();
      if (fromQuery) {
        return fromQuery;
      }
      if (segments.length > 1) {
        return decodeSegment(segments.slice(1).join('/')).trim();
      }
      return '';
    };

    const sessionSegments = matchResourcePath('sessions');
    if (sessionSegments) {
      if (sessionSegments.length === 0) {
        await navigateToView({ view: 'chat', sourceUrl: url });
        return;
      }
      if (normalizeResource(sessionSegments[0]) === 'search') {
        const query = resolveSearchQuery(sessionSegments);
        if (!query) {
          console.warn('⚠️ [DeepLink] sessions/search deep link missing query parameter:', url);
        }
        await navigateToView({
          view: 'chat',
          sourceUrl: url,
          searchQuery: query || undefined,
          employeeId: parsed.searchParams.get('employeeId')?.trim() || undefined,
        });
        return;
      }
      await openSession(sessionSegments[0]);
      return;
    }

    const chatSegments = matchResourcePath('chats') || matchResourcePath('chat');
    if (chatSegments) {
      if (chatSegments.length === 0) {
        await navigateToView({ view: 'chat', sourceUrl: url });
        return;
      }
      if (normalizeResource(chatSegments[0]) === 'search') {
        const query = resolveSearchQuery(chatSegments);
        if (!query) {
          console.warn('⚠️ [DeepLink] chats/search deep link missing query parameter:', url);
        }
        await navigateToView({
          view: 'chat',
          sourceUrl: url,
          searchQuery: query || undefined,
          employeeId: parsed.searchParams.get('employeeId')?.trim() || undefined,
        });
        return;
      }
      await openSession(chatSegments[0]);
      return;
    }

    const tasksSegments = matchResourcePath('tasks');
    if (tasksSegments) {
      const taskId = tasksSegments[0]?.trim();
      await navigateToView({
        view: 'tasks',
        sourceUrl: url,
        ...(taskId ? { taskId: decodeSegment(taskId) } : {}),
      });
      return;
    }

    const containerProfilesSegments = matchResourcePath('container-profiles');
    if (containerProfilesSegments) {
      const containerProfileId = containerProfilesSegments[0]?.trim();
      await navigateToView({
        view: 'container',
        sourceUrl: url,
        ...(containerProfileId ? { containerProfileId: decodeSegment(containerProfileId) } : {}),
      });
      return;
    }

    const browserProfilesSegments =
      matchResourcePath('browser-profiles') || matchResourcePath('browser-profiless');
    if (browserProfilesSegments) {
      const browserProfileId = browserProfilesSegments[0]?.trim();
      await navigateToView({
        view: 'browser',
        sourceUrl: url,
        ...(browserProfileId ? { browserProfileId: decodeSegment(browserProfileId) } : {}),
      });
      return;
    }

    const navigateSegments = matchResourcePath('navigate');
    if (navigateSegments && navigateSegments.length > 0) {
      const viewSegment = normalizeResource(navigateSegments[0]);
      if (
        viewSegment === 'home' ||
        viewSegment === 'aglits' ||
        viewSegment === 'agents' ||
        viewSegment === 'tasks' ||
        viewSegment === 'chat' ||
        viewSegment === 'container' ||
        viewSegment === 'browser'
      ) {
        await navigateToView({
          view: viewSegment,
          sourceUrl: url,
          ...(viewSegment === 'chat'
            ? {
                searchQuery: parsed.searchParams.get('q')?.trim() || undefined,
                employeeId: parsed.searchParams.get('employeeId')?.trim() || undefined,
              }
            : {}),
        });
        return;
      }
      console.warn('⚠️ [DeepLink] Unsupported navigate view segment:', { viewSegment, url });
      return;
    }

    // Handle Aglits deep links.
    // - aglit-ai://aglits/{workspaceId}?resourceType=agent|task|custom_tool&resourceId=<id>
    // - aglit-ai://aglits => navigate to Aglits page
    const aglitsSegments = matchResourcePath('aglits');
    if (aglitsSegments) {
      const workspaceId = aglitsSegments[0]?.trim()
        ? decodeSegment(aglitsSegments[0].trim())
        : null;
      const resourceTypeRaw = parsed.searchParams.get('resourceType')?.trim().toLowerCase() || '';
      const resourceType =
        resourceTypeRaw === 'agent' ||
        resourceTypeRaw === 'task' ||
        resourceTypeRaw === 'custom_tool'
          ? resourceTypeRaw
          : undefined;
      const resourceIdParam = parsed.searchParams.get('resourceId')?.trim();
      const resourceId = resourceIdParam ? decodeSegment(resourceIdParam) : undefined;

      await navigateToView({
        view: 'aglits',
        sourceUrl: url,
        ...(workspaceId ? { workspaceId } : {}),
        ...(resourceType ? { resourceType } : {}),
        ...(resourceId ? { resourceId } : {}),
      });
      return;
    }

    // Handle agent deep links.
    // - aglit-ai://agents/{employeeId} => import flow
    // - aglit-ai://agents or aglit-ai:///agents => navigate to Agents page
    const agentSegments = matchResourcePath('agents');
    if (agentSegments) {
      const employeeId = agentSegments[0]?.trim() ? decodeSegment(agentSegments[0].trim()) : null;
      if (employeeId) {
        console.log(`🤖 [DeepLink] Agent import requested - employeeId: ${employeeId}`);
        await focusWindowAndSend('deep-link-agent-import', { employeeId });
        return;
      }
      await navigateToView({ view: 'agents', sourceUrl: url });
      return;
    }

    // Handle OAuth callback: aglit-ai://oauth/apple/callback?apple_id_token=...
    if (
      parsed.host === 'oauth' ||
      parsed.pathname.startsWith('/oauth/') ||
      parsed.pathname.startsWith('oauth/')
    ) {
      const oauthPathSegments =
        normalizedHost === 'oauth'
          ? pathSegments
          : pathSegments.length > 0 && normalizeResource(pathSegments[0]) === 'oauth'
            ? pathSegments.slice(1)
            : [];
      const oauthProvider = normalizeResource(oauthPathSegments[0] || '');
      const oauthAction = normalizeResource(oauthPathSegments[1] || '');
      const params = parsed.searchParams;
      const appleIdToken = params.get('apple_id_token');
      const appleCode = params.get('apple_code');
      const state = params.get('state');
      const appleFirstName = params.get('apple_first_name');
      const appleLastName = params.get('apple_last_name');
      const appleError = params.get('apple_error');
      const facebookCode = params.get('code');
      const facebookError =
        params.get('error_message') || params.get('error_description') || params.get('error');

      if (oauthProvider === 'facebook' && oauthAction === 'callback') {
        if (facebookError) {
          console.error('📘 [DeepLink] Facebook Sign In error:', facebookError);
          if (mainWindow) {
            mainWindow.webContents.send('oauth-error', {
              provider: 'facebook',
              error: facebookError,
            });
          }
          return;
        }

        if (!facebookCode || !state) {
          console.warn('⚠️ [DeepLink] Facebook callback missing code or state:', url);
          return;
        }

        console.log('📘 [DeepLink] Processing Facebook OAuth callback...');
        const serverPort = process.env.SERVER_PORT || '49117';
        const callbackUrl = new URL(`http://localhost:${serverPort}/oauth/facebook/callback`);
        callbackUrl.searchParams.set('code', facebookCode);
        callbackUrl.searchParams.set('state', state);

        const response = await fetch(callbackUrl.toString(), {
          method: 'GET',
        });

        if (response.ok) {
          console.log('✅ [DeepLink] Facebook OAuth completed successfully');
          if (mainWindow) {
            mainWindow.webContents.send('oauth-complete', { provider: 'facebook' });
            mainWindow.focus();
          }
        } else {
          const errorText = await response.text();
          console.error('❌ [DeepLink] Facebook OAuth failed:', errorText);
          if (mainWindow) {
            mainWindow.webContents.send('oauth-error', { provider: 'facebook', error: errorText });
          }
        }
        return;
      }

      if (appleError && oauthProvider === 'apple' && oauthAction === 'callback') {
        console.error('🍎 [DeepLink] Apple Sign In error:', appleError);
        // Show error in main window
        if (mainWindow) {
          mainWindow.webContents.send('oauth-error', { provider: 'apple', error: appleError });
        }
        return;
      }

      if (appleIdToken && oauthProvider === 'apple' && oauthAction === 'callback') {
        console.log('🍎 [DeepLink] Processing Apple OAuth callback...');

        // Call the local OAuth endpoint to complete the sign-in
        const serverPort = process.env.SERVER_PORT || '49117';
        const response = await fetch(`http://localhost:${serverPort}/oauth/apple/callback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...getLocalAppAuthorizationHeaders() },
          body: JSON.stringify({
            idToken: appleIdToken,
            authorizationCode: appleCode || undefined,
            state: state || undefined,
            firstName: appleFirstName || undefined,
            lastName: appleLastName || undefined,
          }),
        });

        if (response.ok) {
          console.log('✅ [DeepLink] Apple OAuth completed successfully');
          // Notify the renderer that OAuth is complete
          if (mainWindow) {
            mainWindow.webContents.send('oauth-complete', { provider: 'apple' });
            mainWindow.focus();
          }
        } else {
          const errorText = await response.text();
          console.error('❌ [DeepLink] Apple OAuth failed:', errorText);
          if (mainWindow) {
            mainWindow.webContents.send('oauth-error', { provider: 'apple', error: errorText });
          }
        }
        return;
      }
    }

    console.log('⚠️ [DeepLink] Unhandled deep link:', url);
  } catch (error) {
    console.error('❌ [DeepLink] Failed to process URL:', error);
  }
}

// Electron-specific event handlers (only when running in Electron context)
if (shouldStartElectronApp) {
  app.on('browser-window-created', (_event: Event, window: any) => {
    if (!window || typeof window.on !== 'function') {
      return;
    }
    if (isMacDemoModeHidden()) {
      applyDemoModeWindowHiddenState(window);
    }
    window.on('show', () => {
      if (isMacDemoModeHidden()) {
        applyDemoModeWindowHiddenState(window);
      }
    });
    window.once('ready-to-show', () => {
      recordDesktopStartupPhase('window_ready');
      if (isMacDemoModeHidden()) {
        applyDemoModeWindowHiddenState(window);
      }
    });
  });

  app.on('web-contents-created', (_event: Event, contents: any) => {
    if (!contents || typeof contents.on !== 'function') {
      return;
    }
    contents.on('before-input-event', (_inputEvent: Event, input: any) => {
      trackEscapeForceQuitSequence(input);
    });
  });

  if (!isComputerUse()) {
  // Register as default protocol handler for the app scheme
  // Dev uses aglit-ai-dev://, production uses aglit-ai://
  // IMPORTANT: our local dev "bundle" is a renamed Electron.app; it only runs the real app when
  // invoked with the JS entrypoint (e.g. dist-electron/.../electron/main.js). macOS deep links
  // will launch the registered bundle without any extra args unless we explicitly register the
  // handler with the entrypoint path (Electron dev-mode style registration).
  try {
    const isProductionEnv = process.env.NODE_ENV === 'production';
    const entryArg = process.argv.length >= 2 ? process.argv[1] : null;
    const entryPath = entryArg ? path.resolve(entryArg) : null;
    const shouldRegisterWithEntrypoint =
      !isProductionEnv && !!entryPath && entryPath.endsWith('.js') && fs.existsSync(entryPath);

    if (shouldRegisterWithEntrypoint) {
      app.setAsDefaultProtocolClient(APP_SCHEME, process.execPath, [entryPath]);
    } else {
      app.setAsDefaultProtocolClient(APP_SCHEME);
    }
  } catch (error) {
    console.warn('⚠️ [DeepLink] Failed to register protocol handler:', error);
    app.setAsDefaultProtocolClient(APP_SCHEME);
  }
  console.log(`✅ [DeepLink] Registered as handler for ${APP_SCHEME}:// URLs`);
  }

  // Handle deep link URL opens (macOS)
  app.on('open-url', (event: Event, url: string) => {
    event.preventDefault();
    console.log('🔗 [DeepLink] Received URL:', url);
    queueDeepLink(url, 'open-url');
    if (!servicesInitialized) {
      return;
    }
    void processPendingDeepLinks();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !isComputerUse()) app.quit();
  });

  app.on('activate', () => {
    if (isMacDemoModeHidden()) {
      logMacDockState('app:activate:demo-mode-hidden');
      return;
    }
    if (shouldSuppressLocalProductShellReveal()) {
      // Local/dev and managed runtimes are a bridge. Product UI is hosted web/mobile.
      logMacDockState('app:activate:hidden-runtime');
      return;
    }
    if (
      shouldStartHiddenForManagedRuntime() &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.webContents.getURL().includes('aglitRemoteDesktopHost=1')
    ) {
      // Managed generations intentionally keep only the dedicated WebRTC host renderer alive.
      // A local app shell is opt-in through AGLIT_MANAGED_CREATE_LOCAL_WINDOW=1.
      logMacDockState('app:activate:managed-host-only');
      return;
    }
    // Restore window when app is activated (e.g., clicking dock icon on macOS)
    // Show dock icon if it was hidden
    if (process.platform === 'darwin' && app.dock && typeof app.dock.show === 'function') {
      app.dock.show();
    }
    logMacDockState('app:activate:before');

    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setFocusable(true);
      } catch {
        // Ignore unsupported platforms/builds.
      }
      mainWindow.show();
      mainWindow.focus();
    } else if (
      !isMCPOnly &&
      !shouldSkipManagedLocalWindowAtStartup() &&
      BrowserWindow.getAllWindows().length === 0
    ) {
      void createWindow({ mode: 'local' }).catch(error => {
        console.error('❌ Failed to restore window on activate:', error);
      });
    }
    logMacDockState('app:activate:after');
  });

  // Handle second instance (focus main window)
  app.on('second-instance', (event: any, argv: string[]) => {
    const suppressLocalShell = shouldSuppressLocalProductShellReveal();
    const managedHostOnlyWindow = Boolean(
      shouldStartHiddenForManagedRuntime() &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.webContents.getURL().includes('aglitRemoteDesktopHost=1')
    );
    // A supervised managed generation may receive second-instance events from deploys,
    // protocol registration, or background tooling. Those events must never turn the hidden
    // WebRTC host renderer into a foreground Aglit window. Explicit user focus continues through
    // the dedicated focus action instead.
    if (
      process.platform === 'darwin' &&
      !isMacDemoModeHidden() &&
      !managedHostOnlyWindow &&
      !suppressLocalShell &&
      app.dock &&
      typeof app.dock.show === 'function'
    ) {
      app.dock.show();
    }
    logMacDockState('app:second-instance:before');
    if (!isMacDemoModeHidden() && !managedHostOnlyWindow && !suppressLocalShell && mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else if (managedHostOnlyWindow || suppressLocalShell) {
      logMacDockState(
        managedHostOnlyWindow
          ? 'app:second-instance:managed-host-only'
          : 'app:second-instance:hidden-runtime'
      );
    }
    logMacDockState('app:second-instance:after');
    try {
      const schemePrefix = `${APP_SCHEME}://`;
      const deepLinkArg = argv.find(arg => typeof arg === 'string' && arg.startsWith(schemePrefix));
      if (deepLinkArg) {
        console.log('🔗 [DeepLink] second-instance argv deep link:', deepLinkArg);
        queueDeepLink(deepLinkArg, 'second-instance');
        if (servicesInitialized) {
          void processPendingDeepLinks();
        }
      }
    } catch (error) {
      console.warn('⚠️ [DeepLink] Failed to process second-instance argv:', error);
    }
  });

  app.on('before-quit-for-update', () => {
    quitForUpdateInProgress = true;
    (app as any).isQuitting = true;
    (app as any).isInstallingUpdate = true;
  });

  const requestGracefulQuitFromSignal = (signal: NodeJS.Signals): void => {
    if (gracefulQuitRequestedFromSignal) {
      return;
    }
    gracefulQuitRequestedFromSignal = true;
    if (sourceShutdownDiagnostics) {
      try { fs.writeSync(2, JSON.stringify({kind: 'aglit-development-main-signal-v1', pid: process.pid, signal}) + '\n'); }
      catch { /* Observation cannot change quit policy. */ }
    }
    console.warn(`🛑 [DesktopApp] Received ${signal}; requesting graceful app quit`);
    try {
      (app as any).isQuitting = true;
      if (typeof app?.quit === 'function') {
        app.quit();
      } else if (typeof app?.exit === 'function') {
        app.exit(0);
      }
    } catch (error) {
      console.warn(`⚠️ [DesktopApp] Graceful quit request failed after ${signal}:`, error);
      try {
        app?.exit?.(0);
      } catch {
        // Ignore process-exit fallback errors.
      }
    }
  };

  const installGracefulQuitSignals = (): void => {
    process.on('SIGTERM', () => requestGracefulQuitFromSignal('SIGTERM'));
    process.on('SIGINT', () => requestGracefulQuitFromSignal('SIGINT'));
  };
  // Electron installs native POSIX signal handlers after loading main.js. Those
  // call app.quit() without setting our supervised signal intent. Register after
  // ready so Node receives the signal and cleanup follows the existing guard.
  if (process.platform === 'win32' || app.isReady()) installGracefulQuitSignals();
  else app.once('ready', installGracefulQuitSignals);

  let ordinaryQuitAttempt: { requestId: string; sent: boolean } | null = null;
  let ordinaryQuitInFlight = false;
  const requestOrdinarySupervisorQuit = async (): Promise<void> => {
    if (ordinaryQuitInFlight) return;
    ordinaryQuitInFlight = true;
    deliberateUserQuitRequested = true;
    const stopLocalUserQuit = (): void => {
      // An unavailable/older controller must not hold the visible application
      // hostage. Keep native cleanup, but stop this original process on request.
      gracefulQuitRequestedFromSignal = true;
      (app as any).isQuitting = true;
      app.quit();
    };
    try {
      const host = process.env.AGLIT_RUNTIME_SUPERVISOR_HOST || '127.0.0.1';
      const port = Number(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT);
      if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host) ||
          !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Original local supervisor unavailable');
      const base = `http://${host === '::1' ? '[::1]' : host}:${port}/__aglit/deploy`;
      const headers = { ...getLocalSdkAuthorizationHeaders(), 'Content-Type': 'application/json' };
      let response: Response;
      if (ordinaryQuitAttempt?.sent) {
        // An uncertain user request is observed under the same occurrence. It
        // never becomes another shutdown mutation or a replacement request ID.
        response = await fetch(`${base}/ordinary-quit?requestId=${ordinaryQuitAttempt.requestId}`, {
          headers, redirect: 'error', signal: AbortSignal.timeout(15000),
        });
      } else {
        const statusResponse = await fetch(`${base}/status`, {
          headers, redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        if (!statusResponse.ok) throw new Error('Original local supervisor status unavailable');
        const status = (await statusResponse.json()) as import('../api/src/services/deploy/runtime-generation-supervisor').RuntimeSupervisorStatusResponse;
        const supervisor = status.supervisor;
        const generationId = process.env.AGLIT_DEPLOY_GENERATION_ID;
        if (status.success !== true || supervisor?.capabilities?.ordinaryQuitVersion !== 1 ||
            supervisor.generations?.[generationId || '']?.pid !== process.pid ||
            !['ready', 'draining'].includes(supervisor.generations?.[generationId || '']?.status || '') ||
            typeof supervisor.process?.pid !== 'number' || !Number.isSafeInteger(supervisor.process.pid) || supervisor.process.pid < 2) {
          throw new Error('Original ordinary Desktop quit owner unavailable');
        }
        ordinaryQuitAttempt = { requestId: randomUUID(), sent: true };
        response = await fetch(`${base}/ordinary-quit`, {
          method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ requestId: ordinaryQuitAttempt.requestId, expectedActiveGenerationId: generationId,
            expectedGenerationPid: process.pid, expectedSupervisorPid: supervisor.process.pid }),
        });
      }
      const result = (await response.json()) as { success?: boolean; accepted?: boolean; status?: string; requestId?: string };
      if (response.ok && result.success === true && result.accepted === true && result.status === 'blocked' &&
          result.requestId === ordinaryQuitAttempt?.requestId) {
        stopLocalUserQuit();
        return;
      }
      if (response.ok && result.success === true && result.accepted === true &&
          result.requestId === ordinaryQuitAttempt?.requestId) {
        // Keep serving until the native owner sends its normal graceful signal.
        console.log('[DesktopApp] Original supervisor accepted deliberate user Quit');
        return;
      }
      if (response.status === 409 && result.requestId === ordinaryQuitAttempt?.requestId) {
        ordinaryQuitAttempt = null;
        stopLocalUserQuit();
        return;
      }
      throw new Error('Original Quit outcome is unconfirmed');
    } catch (error) {
      console.warn('[DesktopApp] Original Quit controller unavailable; stopping the local app:', error);
      stopLocalUserQuit();
    } finally { ordinaryQuitInFlight = false; }
  };

  app.on('will-quit', (event: Event) => observeSourceQuitLifecycle('will-quit', event));

  app.on('before-quit', (event: Event) => {
    observeSourceQuitLifecycle('before-quit', event);
    if (
      isSupervisedRuntimeGeneration &&
      !gracefulQuitRequestedFromSignal &&
      !quitForUpdateInProgress &&
      !(app as any).isInstallingUpdate
    ) {
      event.preventDefault();
      (app as any).isQuitting = false;
      ensureSupervisedGenerationKeepAlive();
      if (app.isPackaged && process.env.NODE_ENV !== 'development' &&
          !process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() &&
          process.env.AGLIT_LOCAL_GUEST !== '1' && !isCustomerVmOnlyHost() && !isCustomerHostPackage({
            packaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath,
          })) {
        void requestOrdinarySupervisorQuit();
        return;
      }
      console.warn(
        '[Startup] Prevented unsignaled quit in supervised runtime generation; keeping candidate alive for deploy/readiness probes.'
      );
      return;
    }
    // Unsignaled local Quit/Exit is user intent. Native update controls and
    // supervised retirement signals keep their own work-preserving policy.
    if (!gracefulQuitRequestedFromSignal && !quitForUpdateInProgress && !(app as any).isInstallingUpdate)
      deliberateUserQuitRequested = true;
    // Mark app as quitting so window close handler doesn't prevent quit
    (app as any).isQuitting = true;
    if (beforeQuitCleanupCompleted) {
      return;
    }
    event.preventDefault();
    if (beforeQuitCleanupPromise) {
      return;
    }

    beforeQuitCleanupPromise = (async () => {
      const isUpdaterQuit = quitForUpdateInProgress;
      const isInstallingUpdate = Boolean((app as any).isInstallingUpdate);
      // Source-only, closed diagnostics bypass the logger so an awaited cleanup
      // cannot conceal its last reached phase. This never changes quit policy.
      type ShutdownPhase = 'begin' | 'native-automation' | 'display-media-starts' |
        'display-media-close' | 'local-servers' | 'window-recordings' |
        'desktop-recordings' | 'provider-invocations' | 'orphan-children' | 'resume-quit';
      let shutdownPhase: ShutdownPhase = 'begin';
      const traceShutdown = (phase: ShutdownPhase, status: 'started' | 'completed' | 'failed' = 'started') => {
        shutdownPhase = phase;
        if (!sourceShutdownDiagnostics) return;
        try { fs.writeSync(2, JSON.stringify({kind: 'aglit-development-main-shutdown-v1', pid: process.pid, phase, status}) + '\n'); }
        catch { /* Diagnostics must never change cleanup or active-work ownership. */ }
      };
      traceShutdown('begin');
      try {
        if (!isUpdaterQuit) await checkpointStartingComputerUseChats?.();
        traceShutdown('native-automation');
        await closeCustomerNativeAutomationPreparation();
        traceShutdown('native-automation', 'completed');
        traceShutdown('display-media-starts');
        await Promise.allSettled(Array.from(displayMediaConsentStarts));
        traceShutdown('display-media-starts', 'completed');
        traceShutdown('display-media-close');
        await Promise.all([
          ...Array.from(displayMediaConsents.values(), request => request.close(true)),
          ...Array.from(remoteDesktopHostRendererRecoveries.values(), recovery => recovery.close()),
        ]);
        traceShutdown('display-media-close', 'completed');
        traceShutdown('local-servers');
        if (supervisedGenerationKeepAliveInterval) {
          clearInterval(supervisedGenerationKeepAliveInterval);
          supervisedGenerationKeepAliveInterval = null;
        }
        destroyStatusTray();
        // Unregister all global shortcuts
        if (globalShortcut) {
          globalShortcut.unregisterAll();
        }
        if (mcpRouter) {
          // MCP HTTP router doesn't need explicit stopping
          mcpRouter = null;
        }
        if (httpServer) {
          // Close the HTTP server
          httpServer.close();
          httpServer = null;
        }
        if (remoteAccessHttpServer) {
          remoteAccessHttpServer.close();
          remoteAccessHttpServer = null;
        }
        if (remoteWebhookHttpServer) {
          remoteWebhookHttpServer.close();
          remoteWebhookHttpServer = null;
        }
        stopSdkXpcBroker();
        stopSdkConsentServer();
        stopLocalSdkServer(localSdkServer);
        if (expressApp) {
          expressApp = null;
        }

        traceShutdown('local-servers', 'completed');
        traceShutdown('window-recordings');
        const hasWindowRecordingService =
          container.isRegistered('WindowRecordingService') ||
          container.isRegistered(WindowRecordingService);
        if (hasWindowRecordingService) {
          try {
            const windowRecordingService = container.isRegistered('WindowRecordingService')
              ? container.resolve<WindowRecordingService>('WindowRecordingService')
              : container.resolve(WindowRecordingService);
            if (typeof windowRecordingService.shutdown === 'function') {
              const shutdownPromise = windowRecordingService.shutdown();
              if (isUpdaterQuit || isInstallingUpdate) {
                await Promise.race([
                  shutdownPromise,
                  new Promise(resolve => {
                    const timeout = setTimeout(resolve, 1500);
                    timeout.unref?.();
                  }),
                ]);
              } else {
                await shutdownPromise;
              }
            }
          } catch (error) {
            console.warn('⚠️ [DesktopApp] Failed to shutdown WindowRecordingService:', error);
          }
        }

        traceShutdown('window-recordings', 'completed');
        traceShutdown('desktop-recordings');
        const hasDesktopService =
          container.isRegistered('DesktopService') || container.isRegistered(DesktopService);
        if (hasDesktopService) {
          try {
            const desktopService = container.isRegistered('DesktopService')
              ? container.resolve<DesktopService>('DesktopService')
              : container.resolve(DesktopService);
            await desktopService.cleanupAllRecordings();
          } catch (error) {
            console.warn('⚠️ [DesktopApp] Failed to cleanup desktop recordings:', error);
          }
        }

        traceShutdown('desktop-recordings', 'completed');
        traceShutdown('provider-invocations');
        // Closing or updating the app is not an explicit Stop request. Provider
        // invocations are never signalled by app-exit cleanup.

        traceShutdown('provider-invocations', 'completed');
        if (!isUpdaterQuit && !isInstallingUpdate) {
          traceShutdown('orphan-children');
          // Kill orphan child processes that may have been left behind
          try {
            await killOrphanChildProcesses();
          } catch (error) {
            console.warn('⚠️ [DesktopApp] Failed to kill orphan child processes:', error);
          }
          traceShutdown('orphan-children', 'completed');
        }
      } catch (error) {
        traceShutdown(shutdownPhase, 'failed');
        // Ignore cleanup errors on exit
        console.warn('Cleanup error:', error);
      } finally {
        beforeQuitCleanupCompleted = true;
        beforeQuitCleanupPromise = null;
        setImmediate(() => {
          traceShutdown('resume-quit');
          try {
            if (isUpdaterQuit || isInstallingUpdate) {
              app.exit(0);
            } else {
              app.quit();
            }
          } catch (error) {
            console.warn('⚠️ [DesktopApp] Failed to resume app quit after cleanup:', error);
            app.exit(0);
          }
        });
      }
    })();
  });
} // End of isElectronContext conditional block

/**
 * Setup system authentication IPC handlers (Touch ID, etc.)
 * These handlers don't depend on the API server and should be registered early.
 */
function setupSystemAuthHandlers() {
  console.log('🔐 Setting up system auth IPC handlers...');
  try {
    ipcMain.removeHandler('app:require-touch-id');
  } catch {
    // Ignore if handler was not registered
  }

  ipcMain.handle('app:require-touch-id', async (_event: any, args: any) => {
    if (process.platform !== 'darwin' || !systemPreferences) {
      return {
        success: false,
        supported: false,
        error: 'Touch ID is only available on macOS.',
      };
    }

    if (typeof systemPreferences.canPromptTouchID !== 'function') {
      return {
        success: false,
        supported: false,
        error: 'Touch ID is unavailable on this device.',
      };
    }

    const canPrompt = systemPreferences.canPromptTouchID();
    if (!canPrompt) {
      return {
        success: false,
        supported: false,
        error: 'Touch ID is not available or not configured.',
      };
    }

    const reason =
      typeof args?.reason === 'string' && args.reason.trim().length > 0
        ? args.reason.trim()
        : 'Authenticate to continue';

    try {
      await systemPreferences.promptTouchID(reason);
      return { success: true, supported: true };
    } catch (error) {
      return {
        success: false,
        supported: true,
        error: error instanceof Error ? error.message : 'Touch ID failed',
      };
    }
  });

  console.log('✅ System auth IPC handlers registered');
}

/**
 * Setup IPC handlers for opening external URLs.
 * These handlers don't depend on the API server and should be registered early.
 */
function isCustomerAuthenticationUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      ['accounts.google.com', 'appleid.apple.com', 'www.facebook.com', 'facebook.com',
        'twitter.com', 'api.twitter.com', 'x.com', 'login.microsoftonline.com'].includes(url.hostname);
  } catch { return false; }
}

// The system opens whatever scheme it is handed (file:, smb:, app handlers),
// so links from the app window reach it only as web or email addresses.
function isExternalBrowserUrl(value: unknown, source: string): boolean {
  let protocol = 'invalid';
  try {
    protocol = new URL(typeof value === 'string' ? value : '').protocol;
  } catch { /* Reported below. */ }
  if (protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:') return true;
  console.warn(`[ExternalLink] Refused to open link source=${source} scheme=${protocol} reason=scheme_not_allowed`);
  return false;
}

function setupExternalUrlHandlers() {
  console.log('🌐 Setting up external URL IPC handlers...');
  try {
    ipcMain.removeHandler('openExternal');
  } catch {
    // Ignore if handler was not registered
  }

  ipcMain.handle('openExternal', async (event: any, url: any) => {
    if (isCustomerVmOnlyHost() && (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame || !isCustomerAuthenticationUrl(url)))
      return { success: false, error: 'Authentication navigation unavailable' };
    if (!isExternalBrowserUrl(url, 'ipc-openExternal'))
      return { success: false, error: 'Only web and email links can be opened' };
    try {
      if (!isCustomerVmOnlyHost()) console.log('📖 Main process: Opening external URL');
      const { shell } = require('electron');
      await shell.openExternal(url);
      console.log('📖 Main process: Successfully opened URL in external browser');
      return { success: true, message: 'URL opened in external browser' };
    } catch (error) {
      if (isCustomerVmOnlyHost()) return { success: false, error: 'Authentication navigation unavailable' };
      console.error('📖 Main process: Failed to open external URL');
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  console.log('✅ External URL IPC handlers registered');
}

/**
 * Setup AutoUpdater IPC handlers
 */
function setupAutoUpdaterHandlers() {
  console.log('🔄 Setting up AutoUpdater IPC handlers...');
  try {
    ipcMain.removeHandler('updater:check-for-updates');
    ipcMain.removeHandler('updater:download-update');
    ipcMain.removeHandler('updater:install-update');
    ipcMain.removeHandler('updater:get-status');
  } catch {
    // Ignore if handlers were not registered
  }

  // Check for updates manually
  ipcMain.handle('updater:check-for-updates', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      await autoUpdaterService.checkForUpdates();
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to check for updates:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // Download update
  ipcMain.handle('updater:download-update', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      await autoUpdaterService.downloadUpdate();
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to download update:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // Apply the verified update through the preserving native supervisor
  ipcMain.handle('updater:install-update', async () => {
    console.log('📥 [IPC] updater:install-update called');
    try {
      if (!autoUpdaterService) {
        console.error('❌ [IPC] Auto-updater service not available');
        return { success: false, error: 'Auto-updater service not available' };
      }
      console.log('📥 [IPC] Calling autoUpdaterService.installUpdate()...');
      const started = autoUpdaterService.installUpdate();
      if (!started) {
        const status = autoUpdaterService.getUpdateStatus();
        const message =
          !status.updateDownloaded && !status.isChecking
            ? 'No downloaded update is ready to install. Download the update first.'
            : 'Failed to start update installation.';
        return { success: false, error: message };
      }
      return { success: true };
    } catch (error) {
      console.error('❌ Failed to install update:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // Get update status
  ipcMain.handle('updater:get-status', async () => {
    try {
      if (!autoUpdaterService) {
        return { success: false, error: 'Auto-updater service not available' };
      }
      const status = autoUpdaterService.getUpdateStatus();
      return { success: true, data: status };
    } catch (error) {
      console.error('❌ Failed to get update status:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  console.log('✅ AutoUpdater IPC handlers setup complete');
}
