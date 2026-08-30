/**
 * Remote Access Server
 *
 * Dedicated Express server for published agents (MCP + Chat).
 * This server is tunneled to the internet via Cloudflare.
 *
 * ONLY exposes:
 * - /remote-access - Remote chat pages
 * - / - MCP protocol endpoints (via subdomain routing)
 * - /.well-known/… - OAuth discovery
 * - OAuth callbacks - Per-agent OAuth flows
 * - Static assets at /assets/… and /remote-access/assets
 * - /health - Health check
 *
 * Does NOT expose any internal routes like /agents, /tasks, /system, etc.
 */

import cookieParser from 'cookie-parser';
import express, { Application, NextFunction, Response, RequestHandler } from 'express';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'stream';
import { container } from 'tsyringe';
import { isAnySessionAssetUri, stripAnySessionAssetScheme } from './config/app-scheme';
import { PathManager } from './utils/path-manager';
import { copyLoopbackAuthorizationHeaders } from './utils/loopback-authorization-headers';
import { createSubdomainResolver } from './middleware/subdomain-resolver-middleware';
import type { RemoteAccessRequest } from './middleware/remote-api-access-security-middleware';
import {
  isRemoteAccessAuthPath,
  resolvePublicRouteAuthState,
} from './routers/remote-access-public-auth';
import { createChatsRouter } from './routers/chats-router';
import { RemoteAccessAssetsServer } from './routers/remote-access-assets-server';
import { createRemoteAccessRouter } from './routers/remote-access-router';
import { createRemoteAccessMcpRouter } from './routers/remote-access-mcp-router';
import { createRemoteAccessWebhookRouter } from './routers/remote-access-webhook-router';
import { createWorkspaceRouter } from './routers/workspaces-router';
import type {
  ConversationSummary,
  RemoteClientSession,
  SessionConversation,
} from '@aglit-ai/types';
import {
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
  REMOTE_ACCESS_PREFIXES,
  ROOT_AGENT_ID,
  buildRuntimeApiPath,
} from '@aglit-ai/types';
import { AgentManagementService } from './services/agent/agent-management-service';
import { ChatHistoryService } from './services/chat/chat-history-service';
import {
  getDrainBlockingProviderInvocations,
  getLastProviderRegistryActivityAt,
  resumePausedSession,
} from './services/chat/chat-orchestrator-service';
import { PendingUserMessageService } from './services/chat/pending-user-message-service';
import { SessionTodoService } from './services/chat/session-todo-service';
import { ComputerMetricsService } from './services/core/computer-metrics-service';
import { FileStorageManager } from './services/core/file-storage-manager';
import { WindowRecordingService } from './services/core/window/window-recording-service';
import { filterDrainBlockingToolExecutions } from './services/deploy/runtime-drain-accounting';
import { TaskSchedulerService } from './services/task/task-scheduler-service';
import { TaskService } from './services/task/task-service';
import { resolveAglitReferenceAccessByReferenceId } from './services/package/aglit-reference-api-key-service';
import { resolveManagedWorkspacePrimaryAgentId } from './services/workspace/workspace-service';
import {
  PUBLIC_CHAT_SESSION_COOKIE,
  RemoteAccessService,
} from './services/remote/remote-access-service';
import { buildPersistentPublisherSupervisorUrl } from './services/remote/persistent-publisher-supervisor';
import { RemoteSessionService } from './services/remote/remote-session-service';
import { PushNotificationService } from './services/remote/push-notification-service';
import {
  compactRemoteSnapshot,
  isRemoteSnapshotFresh,
} from './services/remote/remote-snapshot-cache';
import { PausedToolService } from './services/agent/paused-tool-service';
import { resolveDesktopDistDir } from './utils/dist-path-resolver';
import {
  verifyRemoteWorkerEmailIdentity,
  verifyRemoteWorkerIdentity,
} from './utils/remote-worker-identity';
import { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from './routers/remote-access-public-auth';
import {
  createRemoteWorkerApiGate,
  getVerifiedRemoteWorkerEmail,
} from './routers/remote-worker-api-gate';
import { validateRuntimeApiRoutes } from './utils/runtime-api-route-validator';
import { isViteDevRuntimeAssetPath } from './utils/vite-dev-proxy-paths';
import { configureRemoteAccessServerTimeouts } from './utils/remote-access-server-timeouts';
import { isLoopbackRequestHost } from './utils/loopback-request-host';
import { WebSocketServer } from 'ws';
import { voiceWebSocketService } from './services/voice/voice-websocket-service';
import { getDesktopBuildInfo } from './build-info';
import {
  PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE,
  PUBLIC_API_REMOTE_AUTH_SESSION_HEADER,
  PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM,
} from '@aglit-ai/public-api-client';

const REMOTE_ACCESS_API_PREFIX = '/remote-access/api';
const REMOTE_ACCESS_SHELL_PREFIX = '/remote-access';
const LOOPBACK_SESSION_ASSETS_PROXY_PREFIX = '/session-assets-proxy';
const DEVICE_LATEST_FRAME_AGENT_ID = ROOT_AGENT_ID;
const DEVICE_LATEST_FRAME_SESSION_ID = 'device-latest-frame';
const DEVICE_LATEST_FRAME_SEGMENTS = [
  DEVICE_LATEST_FRAME_AGENT_ID,
  DEVICE_LATEST_FRAME_SESSION_ID,
  'desktop',
  'latest.png',
] as const;
const DEVICE_LATEST_FRAME_SESSION_SEGMENTS = [
  'sessions',
  DEVICE_LATEST_FRAME_SESSION_ID,
  'desktop',
  'latest.png',
] as const;
const shouldLogRemoteAccessInfo = (): boolean => process.env.AGLIT_REMOTE_ACCESS_INFO_LOGS === '1';

const logRemoteAccessInfo = (...args: Parameters<typeof console.log>): void => {
  if (shouldLogRemoteAccessInfo()) {
    console.log(...args);
  }
};

const DEVICE_LATEST_FRAME_CACHE_MS = Math.max(
  0,
  Number.parseInt(process.env.AGLIT_DEVICE_LATEST_FRAME_CACHE_MS || '750', 10) || 750
);
const DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS = Math.max(
  250,
  Number.parseInt(process.env.AGLIT_DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS || '3000', 10) || 3000
);
const DEVICE_LATEST_FRAME_FAILURE_BACKOFF_MS = Math.max(
  1000,
  Number.parseInt(process.env.AGLIT_DEVICE_LATEST_FRAME_FAILURE_BACKOFF_MS || '30000', 10) || 30000
);
let latestDeviceFrameCache: { buffer: Buffer; capturedAt: number } | null = null;
let latestDeviceFrameInFlight: Promise<Buffer> | null = null;
let latestDeviceFrameLastFailure: { failedAt: number; message: string } | null = null;

const getPersistedLatestDeviceFramePath = (): string =>
  path.join(
    PathManager.getUserDataPath(),
    'agents',
    DEVICE_LATEST_FRAME_AGENT_ID,
    'sessions',
    DEVICE_LATEST_FRAME_SESSION_ID,
    'desktop',
    'latest.png'
  );

const getPersistedLatestDeviceFrameMetadataPath = (): string =>
  path.join(
    PathManager.getUserDataPath(),
    'agents',
    DEVICE_LATEST_FRAME_AGENT_ID,
    'sessions',
    DEVICE_LATEST_FRAME_SESSION_ID,
    'desktop',
    'latest.json'
  );

const readPersistedLatestDeviceFrame = async (): Promise<Buffer | null> => {
  try {
    const framePath = getPersistedLatestDeviceFramePath();
    const stat = await fs.promises.stat(framePath);
    if (!stat.isFile() || stat.size <= 0) {
      return null;
    }
    const buffer = await fs.promises.readFile(framePath);
    latestDeviceFrameCache = { buffer, capturedAt: Date.now() };
    return buffer;
  } catch {
    return null;
  }
};

const writePersistedLatestDeviceFrame = async (buffer: Buffer): Promise<void> => {
  try {
    const framePath = getPersistedLatestDeviceFramePath();
    const metadataPath = getPersistedLatestDeviceFrameMetadataPath();
    const updatedAt = new Date().toISOString();
    await fs.promises.mkdir(path.dirname(framePath), { recursive: true });
    await fs.promises.writeFile(framePath, buffer);
    await fs.promises.writeFile(
      metadataPath,
      JSON.stringify(
        {
          updatedAt,
          source: 'remote_access_latest_frame_capture',
          latestFramePath: `/session-assets/${encodeURIComponent(
            DEVICE_LATEST_FRAME_AGENT_ID
          )}/${encodeURIComponent(DEVICE_LATEST_FRAME_SESSION_ID)}/desktop/latest.png`,
        },
        null,
        2
      )
    );
  } catch (error) {
    console.warn('[RemoteAccess] Failed to persist latest device thumbnail:', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
};

const withLatestFrameTimeout = async (capturePromise: Promise<Buffer>): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(
        new Error(
          `Latest device frame capture timed out after ${DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS}ms`
        )
      );
    }, DEVICE_LATEST_FRAME_CAPTURE_TIMEOUT_MS);
    capturePromise.then(resolve, reject).finally(() => clearTimeout(timeout));
  });

const captureLatestDeviceFrameCached = async (): Promise<Buffer> => {
  const now = Date.now();
  if (
    latestDeviceFrameCache &&
    now - latestDeviceFrameCache.capturedAt <= DEVICE_LATEST_FRAME_CACHE_MS
  ) {
    return latestDeviceFrameCache.buffer;
  }
  if (latestDeviceFrameInFlight) {
    return withLatestFrameTimeout(latestDeviceFrameInFlight);
  }
  if (
    latestDeviceFrameLastFailure &&
    now - latestDeviceFrameLastFailure.failedAt <= DEVICE_LATEST_FRAME_FAILURE_BACKOFF_MS
  ) {
    throw new Error(
      `Latest device frame capture is in failure backoff: ${latestDeviceFrameLastFailure.message}`
    );
  }

  latestDeviceFrameInFlight = (async () => {
    const windowRecordingService =
      container.resolve<WindowRecordingService>(WindowRecordingService);
    const displayIndex = windowRecordingService.getPrimaryDisplayIndex();
    const buffer = await windowRecordingService.captureDisplayScreenshotBuffer(displayIndex, {
      format: 'png',
      width: 360,
      height: 225,
      allowRetry: false,
      sessionId: DEVICE_LATEST_FRAME_SESSION_ID,
    });
    latestDeviceFrameCache = { buffer, capturedAt: Date.now() };
    latestDeviceFrameLastFailure = null;
    void writePersistedLatestDeviceFrame(buffer);
    return buffer;
  })()
    .catch(error => {
      latestDeviceFrameLastFailure = {
        failedAt: Date.now(),
        message: error instanceof Error ? error.message : String(error),
      };
      throw error;
    })
    .finally(() => {
      latestDeviceFrameInFlight = null;
    });
  return withLatestFrameTimeout(latestDeviceFrameInFlight);
};

type RemoteAccessResourceHealth = {
  capturedAt: string;
  cpu: {
    systemPercent: number | null;
    aglitPercent: number | null;
  };
  memory: {
    totalBytes: number | null;
    usedBytes: number | null;
    freeBytes: number | null;
    usedPercent: number | null;
    freePercent: number | null;
  };
  disk: {
    path: string;
    totalBytes: number | null;
    usedBytes: number | null;
    freeBytes: number | null;
    usedPercent: number | null;
    freePercent: number | null;
  };
  aglit: {
    memoryUsedBytes: number | null;
    memoryHeapUsedBytes: number | null;
    memoryHeapTotalBytes: number | null;
    diskUsedBytes: number | null;
    processCount: number | null;
    source: string;
  };
};

type RemoteAccessPowerHealth = {
  platform: NodeJS.Platform;
  available: boolean;
  powerSource: string | null;
  percentage: number | null;
  charging: boolean | null;
  charged: boolean | null;
  present: boolean | null;
  timeRemaining: string | null;
  batteryStatus: string | null;
  batteryStatusCode: number | null;
  acOnline: boolean | null;
  adapterWatts: number | null;
  raw: string | null;
  error: string | null;
};

const roundResourcePercent = (value: number): number => Math.round(value * 10) / 10;

const computeFreeBytes = (
  totalBytes: number | null | undefined,
  usedBytes: number | null | undefined
): number | null => {
  if (
    typeof totalBytes !== 'number' ||
    typeof usedBytes !== 'number' ||
    !Number.isFinite(totalBytes) ||
    !Number.isFinite(usedBytes)
  ) {
    return null;
  }
  return Math.max(0, Math.round(totalBytes - usedBytes));
};

const computeFreePercent = (usedPercent: number | null | undefined): number | null => {
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) {
    return null;
  }
  return roundResourcePercent(Math.max(0, Math.min(100, 100 - usedPercent)));
};

const getRemoteAccessResourceHealth = (): RemoteAccessResourceHealth | null => {
  try {
    const computerMetricsService = container.resolve(ComputerMetricsService);
    const metrics = computerMetricsService.getMetrics();
    const memoryFreeBytes = computeFreeBytes(
      metrics.system.memoryTotalBytes,
      metrics.system.memoryUsedBytes
    );
    const diskFreeBytes = computeFreeBytes(
      metrics.system.diskTotalBytes,
      metrics.system.diskUsedBytes
    );

    return {
      capturedAt: metrics.capturedAt,
      cpu: {
        systemPercent: metrics.system.cpuPercent,
        aglitPercent: metrics.aglit.cpuPercent,
      },
      memory: {
        totalBytes: metrics.system.memoryTotalBytes,
        usedBytes: metrics.system.memoryUsedBytes,
        freeBytes: memoryFreeBytes,
        usedPercent: metrics.system.memoryPercent,
        freePercent: computeFreePercent(metrics.system.memoryPercent),
      },
      disk: {
        path: os.homedir(),
        totalBytes: metrics.system.diskTotalBytes,
        usedBytes: metrics.system.diskUsedBytes,
        freeBytes: diskFreeBytes,
        usedPercent: metrics.system.diskPercent,
        freePercent: computeFreePercent(metrics.system.diskPercent),
      },
      aglit: {
        memoryUsedBytes: metrics.aglit.memoryUsedBytes,
        memoryHeapUsedBytes: metrics.aglit.memoryHeapUsedBytes,
        memoryHeapTotalBytes: metrics.aglit.memoryHeapTotalBytes,
        diskUsedBytes: metrics.aglit.diskUsedBytes,
        processCount: metrics.aglit.processCount,
        source: metrics.aglit.source,
      },
    };
  } catch (error) {
    console.warn('⚠️ [RemoteAccess] Failed to collect health resource metrics:', error);
    return null;
  }
};

const createUnavailablePowerHealth = (
  error: string | null = null,
  raw: string | null = null
): RemoteAccessPowerHealth => ({
  platform: process.platform,
  available: false,
  powerSource: null,
  percentage: null,
  charging: null,
  charged: null,
  present: null,
  timeRemaining: null,
  batteryStatus: null,
  batteryStatusCode: null,
  acOnline: null,
  adapterWatts: null,
  raw,
  error,
});

const parsePercent = (value: string | null | undefined): number | null => {
  if (!value) {
    return null;
  }
  const match = value.match(/(\d+(?:\.\d+)?)\s*%?/);
  if (!match) {
    return null;
  }
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
};

const parseMacPowerHealth = (raw: string): RemoteAccessPowerHealth => {
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const sourceMatch = lines[0]?.match(/Now drawing from '([^']+)'/i) ?? null;
  const batteryLine = lines.find(line => /InternalBattery|Battery/i.test(line)) ?? null;
  if (!batteryLine) {
    return createUnavailablePowerHealth(null, raw);
  }

  const percentage = parsePercent(batteryLine);
  const lower = batteryLine.toLowerCase();
  const timeMatch = batteryLine.match(/;\s*([^;]*remaining)\s*(?:present:|$)/i);
  const presentMatch = batteryLine.match(/present:\s*(true|false)/i);
  const charging = /\bcharging\b/.test(lower);
  const charged = /\bcharged\b/.test(lower) || percentage === 100;
  const powerSource = sourceMatch?.[1] ?? null;

  return {
    platform: process.platform,
    available: true,
    powerSource,
    percentage,
    charging,
    charged,
    present: presentMatch ? presentMatch[1].toLowerCase() === 'true' : null,
    timeRemaining: timeMatch?.[1]?.trim() ?? null,
    batteryStatus: batteryLine,
    batteryStatusCode: null,
    acOnline: powerSource ? /AC Power/i.test(powerSource) : null,
    adapterWatts: null,
    raw,
    error: null,
  };
};

const getMacPowerHealth = (): RemoteAccessPowerHealth => {
  const result = spawnSync('/usr/bin/pmset', ['-g', 'batt'], {
    encoding: 'utf8',
    timeout: 1500,
    windowsHide: true,
  });
  const raw = String(result.stdout ?? '') + String(result.stderr ?? '');
  const trimmedRaw = raw.trim();
  if (result.error) {
    return createUnavailablePowerHealth(result.error.message, trimmedRaw || null);
  }
  if (result.status !== 0) {
    return createUnavailablePowerHealth('pmset exited ' + result.status, trimmedRaw || null);
  }
  return parseMacPowerHealth(trimmedRaw);
};

const WINDOWS_BATTERY_STATUS_LABELS: Record<number, string> = {
  1: 'discharging',
  2: 'ac_power',
  3: 'fully_charged',
  4: 'low',
  5: 'critical',
  6: 'charging',
  7: 'charging_high',
  8: 'charging_low',
  9: 'charging_critical',
  10: 'undefined',
  11: 'partially_charged',
};

const getWindowsPowerHealth = (): RemoteAccessPowerHealth => {
  const command = [
    '$battery = Get-CimInstance Win32_Battery | Select-Object -First 1 EstimatedChargeRemaining,BatteryStatus;',
    'if ($null -eq $battery) { @{available=$false} | ConvertTo-Json -Compress; exit 0 }',
    '$battery | ConvertTo-Json -Compress',
  ].join(' ');
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
    }
  );
  const raw = String(result.stdout ?? '') + String(result.stderr ?? '');
  const trimmedRaw = raw.trim();
  if (result.error) {
    return createUnavailablePowerHealth(result.error.message, trimmedRaw || null);
  }
  if (result.status !== 0) {
    return createUnavailablePowerHealth('powershell exited ' + result.status, trimmedRaw || null);
  }

  try {
    const parsed = JSON.parse(result.stdout || '{}') as {
      available?: boolean;
      EstimatedChargeRemaining?: number | null;
      BatteryStatus?: number | null;
    };
    if (parsed.available === false) {
      return createUnavailablePowerHealth(null, trimmedRaw || null);
    }
    const statusCode =
      typeof parsed.BatteryStatus === 'number' && Number.isFinite(parsed.BatteryStatus)
        ? parsed.BatteryStatus
        : null;
    const percentage =
      typeof parsed.EstimatedChargeRemaining === 'number' &&
      Number.isFinite(parsed.EstimatedChargeRemaining)
        ? parsed.EstimatedChargeRemaining
        : null;
    const batteryStatus = statusCode ? (WINDOWS_BATTERY_STATUS_LABELS[statusCode] ?? null) : null;
    const charging = statusCode === 6 || statusCode === 7 || statusCode === 8 || statusCode === 9;
    const charged = statusCode === 3 || percentage === 100;
    const acOnline = statusCode === 2 || charging || charged;

    return {
      platform: process.platform,
      available: true,
      powerSource: acOnline ? 'AC Power' : 'Battery Power',
      percentage,
      charging,
      charged,
      present: true,
      timeRemaining: null,
      batteryStatus,
      batteryStatusCode: statusCode,
      acOnline,
      adapterWatts: null,
      raw: trimmedRaw || null,
      error: null,
    };
  } catch (error) {
    return createUnavailablePowerHealth(
      error instanceof Error ? error.message : 'failed to parse windows battery status',
      trimmedRaw || null
    );
  }
};

const readTrimmedFile = (filePath: string): string | null => {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return null;
  }
};

const getLinuxPowerHealth = (): RemoteAccessPowerHealth => {
  const powerSupplyRoot = '/sys/class/power_supply';
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(powerSupplyRoot);
  } catch (error) {
    return createUnavailablePowerHealth(
      error instanceof Error ? error.message : 'power supply status unavailable'
    );
  }

  const batteryName = entries.find(entry => {
    const type = readTrimmedFile(path.join(powerSupplyRoot, entry, 'type'));
    return type?.toLowerCase() === 'battery' || /^BAT\d+/i.test(entry);
  });

  if (!batteryName) {
    const acName = entries.find(entry => {
      const type = readTrimmedFile(path.join(powerSupplyRoot, entry, 'type'));
      return type?.toLowerCase() === 'mains' || /^AC/i.test(entry);
    });
    const online = acName ? readTrimmedFile(path.join(powerSupplyRoot, acName, 'online')) : null;
    return {
      ...createUnavailablePowerHealth(null),
      powerSource: online === '1' ? 'AC Power' : null,
      acOnline: online === '1' ? true : online === '0' ? false : null,
    };
  }

  const batteryRoot = path.join(powerSupplyRoot, batteryName);
  const status = readTrimmedFile(path.join(batteryRoot, 'status'));
  const present = readTrimmedFile(path.join(batteryRoot, 'present'));
  const capacity = readTrimmedFile(path.join(batteryRoot, 'capacity'));
  const lowerStatus = status?.toLowerCase() ?? '';
  const percentage = capacity ? Number(capacity) : NaN;
  const charging = lowerStatus === 'charging';
  const charged = lowerStatus === 'full' || percentage === 100;

  return {
    platform: process.platform,
    available: true,
    powerSource: charging || charged ? 'AC Power' : 'Battery Power',
    percentage: Number.isFinite(percentage) ? percentage : null,
    charging,
    charged,
    present: present === '1' ? true : present === '0' ? false : null,
    timeRemaining: null,
    batteryStatus: status,
    batteryStatusCode: null,
    acOnline: charging || charged,
    adapterWatts: null,
    raw: null,
    error: null,
  };
};

const getRemoteAccessPowerHealth = (): RemoteAccessPowerHealth => {
  try {
    if (process.platform === 'darwin') {
      return getMacPowerHealth();
    }
    if (process.platform === 'win32') {
      return getWindowsPowerHealth();
    }
    if (process.platform === 'linux') {
      return getLinuxPowerHealth();
    }
    return createUnavailablePowerHealth('unsupported platform: ' + process.platform);
  } catch (error) {
    console.warn('⚠️ [RemoteAccess] Failed to collect health power metrics:', error);
    return createUnavailablePowerHealth(
      error instanceof Error ? error.message : 'failed to collect power metrics'
    );
  }
};

const getFirstTrimmedString = (...values: unknown[]): string | null => {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
      continue;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry !== 'string') {
          continue;
        }
        const trimmed = entry.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
  }
  return null;
};

const extractPublicChatSessionId = (req: any): string | null =>
  getFirstTrimmedString(
    req.headers[PUBLIC_API_REMOTE_AUTH_SESSION_HEADER],
    (req.query as Record<string, unknown> | undefined)?.[
      PUBLIC_API_REMOTE_AUTH_SESSION_QUERY_PARAM
    ],
    (req as any).cookies?.[PUBLIC_API_REMOTE_AUTH_SESSION_COOKIE]
  );

type LoopbackHostRemoteContext = {
  workspaceId: string;
  deviceId: string | null;
  apiKey: string | null;
  remoteOrigin: string;
  updatedAt: number;
};

type LiveStreamStateFrame = {
  path?: string;
  timestamp?: number;
};

type LiveStreamStateSnapshot = {
  streamId?: string;
  frames?: LiveStreamStateFrame[];
  updatedAt?: number;
  status?: string;
};

let cachedChatHistoryService: ChatHistoryService | null = null;
let sessionsServiceResolutionLogged = false;

function setChatHistoryServiceInstance(instance: ChatHistoryService | null): void {
  cachedChatHistoryService = instance;
  sessionsServiceResolutionLogged = false;
}

function getChatHistoryServiceInstance(): ChatHistoryService | null {
  if (cachedChatHistoryService) {
    return cachedChatHistoryService;
  }
  try {
    cachedChatHistoryService = container.resolve(ChatHistoryService);
    sessionsServiceResolutionLogged = false;
    return cachedChatHistoryService;
  } catch (error) {
    if (!sessionsServiceResolutionLogged) {
      console.warn('⚠️ [RemoteAccess] ChatHistoryService unavailable:', error);
      sessionsServiceResolutionLogged = true;
    }
    cachedChatHistoryService = null;
    return null;
  }
}

const extractSessionIdFromSegments = (segments: string[]): string | null => {
  if (segments.length >= 4 && segments[0] === 'agents' && segments[2] === 'sessions') {
    return segments[3];
  }
  if (segments.length >= 3 && segments[0] === 'session-assets') {
    return segments[2];
  }
  if (segments.length >= 2 && segments[0] === 'sessions') {
    return segments[1];
  }
  const sessionsIndex = segments.indexOf('sessions');
  if (sessionsIndex >= 0 && sessionsIndex + 1 < segments.length) {
    return segments[sessionsIndex + 1];
  }
  return null;
};

const ensureExposedHeaders = (res: Response, headers: string[]): void => {
  const existing = res.getHeader('Access-Control-Expose-Headers');
  const current =
    typeof existing === 'string'
      ? existing
          .split(',')
          .map(entry => entry.trim())
          .filter(Boolean)
      : [];
  const normalized = new Set(current.map(value => value.toLowerCase()));
  let updated = false;
  for (const header of headers) {
    const trimmed = header.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (!normalized.has(key)) {
      normalized.add(key);
      current.push(trimmed);
      updated = true;
    }
  }
  if (updated) {
    res.setHeader('Access-Control-Expose-Headers', current.join(', '));
  }
};

const buildLocalSessionAssetsTargetUrl = (
  req: any,
  normalizedPath: string,
  queryParams: URLSearchParams
): string => {
  const mainServerBaseUrl = getLoopbackChatsServerBaseUrl();
  return `${mainServerBaseUrl}/session-assets${normalizedPath}${
    queryParams.size > 0 ? `?${queryParams.toString()}` : ''
  }`;
};

const getLoopbackChatsServerBaseUrl = (): string => {
  const workspaceChatsServerUrl = (process.env.AGLIT_WORKSPACE_CHATS_SERVER_URL || '').trim();
  return workspaceChatsServerUrl.length > 0
    ? workspaceChatsServerUrl.replace(/\/$/, '')
    : `http://127.0.0.1:${Number.parseInt(process.env.SERVER_PORT ?? process.env.PORT ?? '', 10) || 49117}`;
};

const buildLoopbackChatsTargetUrl = (req: any): string => {
  const mainServerBaseUrl = getLoopbackChatsServerBaseUrl();
  const originalUrl = typeof req.originalUrl === 'string' ? req.originalUrl : req.url;
  const suffix = originalUrl.replace(/^\/chats(?=\/|$)/, '') || '/';
  return `${mainServerBaseUrl}/chats${suffix}`;
};

const copyRequestHeadersForLoopbackProxy = (req: any): Record<string, string> => {
  const headers: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(req.headers ?? {})) {
    const key = String(rawKey);
    if (key.toLowerCase() === 'host' || key.toLowerCase() === 'content-length') {
      continue;
    }
    if (Array.isArray(rawValue)) {
      headers[key] = rawValue.join(', ');
      continue;
    }
    if (typeof rawValue === 'string') {
      headers[key] = rawValue;
    }
  }
  return headers;
};

const buildProxyRequestBody = (req: any): BodyInit | undefined => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return undefined;
  }

  if (req.rawBody instanceof Buffer && req.rawBody.length > 0) {
    return new Uint8Array(req.rawBody);
  }

  if (typeof req.body === 'string') {
    return req.body;
  }
  if (req.body instanceof Buffer) {
    return new Uint8Array(req.body);
  }

  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
    return JSON.stringify(req.body);
  }

  return undefined;
};

const proxyLoopbackChatsRoute = async (req: any, res: any): Promise<void> => {
  try {
    const targetUrl = buildLoopbackChatsTargetUrl(req);
    const headers = copyRequestHeadersForLoopbackProxy(req);
    if (typeof req.headers['content-type'] === 'string') {
      headers['Content-Type'] = req.headers['content-type'];
    }

    const response = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: buildProxyRequestBody(req),
    });

    res.status(response.status);
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() === 'transfer-encoding') {
        return;
      }
      res.setHeader(key, value);
    });

    if (response.status === 204 || req.method === 'HEAD') {
      res.end();
      return;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const body = response.body;
      if (!body) {
        res.end();
        return;
      }
      const nodeStream = Readable.fromWeb(body as any);
      nodeStream.pipe(res);
      return;
    }
    if (contentType.includes('application/json')) {
      res.json(await response.json());
      return;
    }
    if (contentType.startsWith('text/')) {
      res.send(await response.text());
      return;
    }

    const buffer = await response.arrayBuffer();
    res.end(Buffer.from(buffer));
  } catch (error) {
    console.error('❌ [RemoteAccess] Failed to proxy loopback chats route:', error);
    res.status(502).json({
      error: 'proxy_error',
      message: error instanceof Error ? error.message : 'Failed to proxy request',
    });
  }
};

const extractSsePayload = (segment: string): any => {
  const lines = segment.split('\n');
  const dataLines = lines
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart());
  const joined = dataLines.join('\n').trim();
  if (!joined) {
    return { raw: segment };
  }
  try {
    return JSON.parse(joined);
  } catch {
    return { raw: joined };
  }
};

const logSsePayloadPreview = (_context: string, _payload: unknown): void => {
  // Logging disabled - SSE payloads are very frequent
};

const isExpectedSseTermination = (error: unknown): boolean => {
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes('terminated') ||
    message.includes('aborted') ||
    message.includes('premature close') ||
    message.includes('socket hang up') ||
    message.includes('econnreset')
  );
};

const pipeEncryptedSseStream = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  res: Response,
  encryptionKey: Buffer,
  contextLabel = 'sse'
): Promise<void> => {
  const remoteSessionService = container.resolve(RemoteSessionService);
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (buffer.trim().length > 0) {
          const payload = extractSsePayload(buffer);
          logSsePayloadPreview(contextLabel, payload);
          const envelope = remoteSessionService.encryptPayloadWithKey(encryptionKey, payload);
          res.write(`data: ${JSON.stringify(envelope)}\n\n`);
        }
        res.end();
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const segments = buffer.split('\n\n');
      buffer = segments.pop() || '';

      for (const segment of segments) {
        if (!segment.trim()) {
          continue;
        }
        const payload = extractSsePayload(segment);
        logSsePayloadPreview(contextLabel, payload);
        const envelope = remoteSessionService.encryptPayloadWithKey(encryptionKey, payload);
        res.write(`data: ${JSON.stringify(envelope)}\n\n`);
      }
    }
  } catch (error) {
    if (isExpectedSseTermination(error)) {
      console.warn('[RemoteAccess] Encrypted SSE stream closed by client/network');
    } else {
      console.error('[RemoteAccess] Encrypted SSE stream failure:', error);
    }
    if (!res.writableEnded) {
      res.end();
    }
  }
};

const extractSessionIdFromCandidate = (candidate: unknown): string | null => {
  if (typeof candidate !== 'string') {
    return null;
  }

  const trimmed = candidate.trim();
  if (!trimmed) {
    return null;
  }

  // Normalize function strips session asset scheme and other prefixes
  const normalize = (value: string) => {
    let working = value;
    // Handle session asset URI scheme (both aglit-ai:// and aglit-ai-dev://)
    if (isAnySessionAssetUri(working)) {
      const stripped = stripAnySessionAssetScheme(working);
      if (stripped !== undefined) {
        working = stripped;
      }
    }
    return working.replace(/^https?:\/\/[^/]+/i, '').replace(/^\/?~\/\.aglit-ai\/?/i, '');
  };

  const tryExtract = (value: string): string | null => {
    const segments = value.split(/[\\/]/).filter(Boolean);
    if (segments.length === 0) {
      return null;
    }
    const sessionId = extractSessionIdFromSegments(segments);
    return sessionId ? sessionId.trim() : null;
  };

  if (trimmed.includes('/session-assets/')) {
    const match = trimmed.match(/\/session-assets\/([^/]+)\/([^/]+)/i);
    if (match && match[2]) {
      try {
        return decodeURIComponent(match[2]);
      } catch {
        return match[2];
      }
    }
  }

  const normalized = normalize(trimmed);
  const candidates = [
    trimmed.startsWith('/') ? trimmed.slice(1) : trimmed,
    normalized.startsWith('/') ? normalized.slice(1) : normalized,
    normalized,
  ];

  for (const value of candidates) {
    const sessionId = tryExtract(value);
    if (sessionId) {
      return sessionId;
    }
  }

  return null;
};

export interface RemoteAccessServerConfig {
  port?: number;
  host?: string;
}

/**
 * Create and configure the remote access Express server
 */
export function createRemoteAccessServer(_config: RemoteAccessServerConfig = {}): Application {
  const app = express();
  const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer): void => {
    if (buf.length > 0) {
      (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
    }
  };

  // Basic middleware
  app.use(express.json({ limit: '50mb', verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));
  app.use(cookieParser());

  // CORS for all remote access endpoints
  // When credentials: 'include' is used by clients, we must:
  // 1. Echo back the Origin header (not use '*')
  // 2. Set Access-Control-Allow-Credentials: true
  app.use((req, res, next) => {
    const origin = req.headers.origin || '*';
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE,
      'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-protocol-version, X-Aglit-Encrypted',
      'Access-Control-Allow-Credentials': 'true',
    });
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  app.use((req, _res, next) => {
    const requestPath =
      typeof req.originalUrl === 'string'
        ? req.originalUrl
        : typeof req.url === 'string'
          ? req.url
          : '';
    if (
      /\/devices\/[^/]+\/(desktop|terminal)(?:[/?]|$)/.test(requestPath) ||
      requestPath.startsWith('/assets/') ||
      requestPath.startsWith('/devices/assets/') ||
      requestPath.startsWith('/remote-access/assets/') ||
      requestPath.startsWith('/chats/assets/')
    ) {
      console.error('[RemoteAccess][Request]', {
        method: req.method,
        url: requestPath,
        hasRemoteSessionHeader:
          typeof req.headers['x-aglit-remote-session'] === 'string' &&
          req.headers['x-aglit-remote-session'].trim().length > 0,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
    }
    next();
  });

  const applyBrowserCorsHeaders = (req: any, res: any) => {
    const originHeader = req?.headers?.origin;
    if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    } else {
      // Non-browser clients (no Origin header)
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Credentials', 'false');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      `Cache-Control, ${REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE}`
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Mcp-Session-Id, mcp-protocol-version, X-Aglit-Encrypted'
    );
  };

  // Handle HEAD / health check probes from Cloudflare tunnel BEFORE any other middleware
  // This prevents the tunnel from restarting due to failed agent resolution on health checks
  app.head('/', (_req, res) => {
    res.status(200).end();
  });

  // Mount subdomain resolver middleware at app level BEFORE all routes
  const subdomainResolver = createSubdomainResolver({
    allowLocalhost: true,
  });
  app.use(subdomainResolver);

  app.use(createRemoteAccessWebhookRouter());

  // Get services from DI container
  const getRemoteAccessService = (): RemoteAccessService =>
    container.resolve<RemoteAccessService>('RemoteAccessService');
  const agentManagementSvc = container.resolve<AgentManagementService>('AgentManagementService');
  const getStorageManager = (): FileStorageManager => {
    try {
      return container.resolve<FileStorageManager>('FileStorageManager');
    } catch {
      return container.resolve<FileStorageManager>('StorageManager');
    }
  };
  const extractExpectedAglitReferenceId = (req: any): string | undefined => {
    const readValue = (raw: unknown): string | undefined => {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== 'string') {
        return undefined;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    };

    const readPathnameValue = (pathname: string): string | undefined => {
      const match = pathname.match(/^\/remote-access\/workspaces\/([^/?#]+)/);
      if (!match) {
        return undefined;
      }
      try {
        return readValue(decodeURIComponent(match[1]));
      } catch {
        return readValue(match[1]);
      }
    };

    const fromParams = readValue(req?.params?.workspaceId);
    if (fromParams) {
      return fromParams;
    }

    const fromQuery = readValue(req?.query?.workspaceId);
    if (fromQuery) {
      return fromQuery;
    }

    const body = req?.body;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const fromBody = readValue((body as { workspaceId?: unknown }).workspaceId);
      if (fromBody) {
        return fromBody;
      }
    }

    const refererRaw = req?.headers?.referer;
    const refererValue =
      typeof refererRaw === 'string'
        ? refererRaw
        : Array.isArray(refererRaw) && typeof refererRaw[0] === 'string'
          ? refererRaw[0]
          : null;
    if (refererValue) {
      try {
        const parsed = new URL(refererValue);
        const fromReferer = readValue(parsed.searchParams.get('workspaceId'));
        if (fromReferer) {
          return fromReferer;
        }
        const fromRefererPath = readPathnameValue(parsed.pathname);
        if (fromRefererPath) {
          return fromRefererPath;
        }
      } catch {
        // Ignore malformed referer.
      }
    }

    const originalUrl =
      typeof req?.originalUrl === 'string'
        ? req.originalUrl
        : typeof req?.url === 'string'
          ? req.url
          : '';
    if (originalUrl) {
      try {
        const parsed = new URL(originalUrl, 'http://localhost');
        const fromPath = readPathnameValue(parsed.pathname);
        if (fromPath) {
          return fromPath;
        }
      } catch {
        const fromPath = readPathnameValue(originalUrl);
        if (fromPath) {
          return fromPath;
        }
      }
    }

    return undefined;
  };

  const extractAgentIdFromApiPath = (req: any): string | null => {
    const readPathAgentId = (pathname: string): string | null => {
      const match = pathname.match(/(?:^|\/)agents\/([^/?#]+)(?:\/|$)/);
      if (!match) {
        return null;
      }
      try {
        return decodeURIComponent(match[1]).trim() || null;
      } catch {
        return match[1]?.trim() || null;
      }
    };

    const body = req?.body;
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const bodyAgentId = (body as { agentId?: unknown }).agentId;
      if (typeof bodyAgentId === 'string' && bodyAgentId.trim().length > 0) {
        return bodyAgentId.trim();
      }
    }

    const queryAgentId = req?.query?.agentId;
    if (typeof queryAgentId === 'string' && queryAgentId.trim().length > 0) {
      return queryAgentId.trim();
    }

    const originalUrl =
      typeof req?.originalUrl === 'string'
        ? req.originalUrl
        : typeof req?.url === 'string'
          ? req.url
          : '';
    if (!originalUrl) {
      return null;
    }

    try {
      const parsed = new URL(originalUrl, 'http://localhost');
      return readPathAgentId(parsed.pathname);
    } catch {
      return readPathAgentId(originalUrl);
    }
  };

  let latestLoopbackHostRemoteContext: LoopbackHostRemoteContext | null = null;

  const extractRequestedDeviceId = (req: any): string | null => {
    const readValue = (raw: unknown): string | null => {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };

    return (
      readValue(req?.query?.deviceId) ||
      readValue(req?.params?.deviceId) ||
      (req?.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? readValue((req.body as { deviceId?: unknown }).deviceId)
        : null) ||
      (() => {
        const refererRaw = req?.headers?.referer;
        const refererValue =
          typeof refererRaw === 'string'
            ? refererRaw
            : Array.isArray(refererRaw) && typeof refererRaw[0] === 'string'
              ? refererRaw[0]
              : null;
        if (!refererValue) {
          return null;
        }
        try {
          return readValue(new URL(refererValue).searchParams.get('deviceId'));
        } catch {
          return null;
        }
      })() ||
      null
    );
  };

  const extractLoopbackApiKey = (req: any): string | null => {
    const readValue = (raw: unknown): string | null => {
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };

    return (
      readValue(req?.query?.apiKey) ||
      readValue(req?.headers?.['x-api-key']) ||
      readValue(req?.headers?.authorization)
        ?.replace(/^Bearer\s+/i, '')
        .trim() ||
      (() => {
        const refererRaw = req?.headers?.referer;
        const refererValue =
          typeof refererRaw === 'string'
            ? refererRaw
            : Array.isArray(refererRaw) && typeof refererRaw[0] === 'string'
              ? refererRaw[0]
              : null;
        if (!refererValue) {
          return null;
        }
        try {
          return readValue(new URL(refererValue).searchParams.get('apiKey'));
        } catch {
          return null;
        }
      })() ||
      null
    );
  };

  const isNonLoopbackOrigin = (raw: string | null | undefined): raw is string => {
    if (!raw) {
      return false;
    }
    try {
      const parsed = new URL(raw);
      const hostname = parsed.hostname.trim().toLowerCase();
      return !(
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname.endsWith('.localhost')
      );
    } catch {
      return false;
    }
  };

  const extractRemoteWorkspaceOrigin = (req: any): string | null => {
    const queryOrigin =
      typeof req?.query?.remoteOrigin === 'string'
        ? req.query.remoteOrigin.trim()
        : Array.isArray(req?.query?.remoteOrigin) && typeof req.query.remoteOrigin[0] === 'string'
          ? req.query.remoteOrigin[0].trim()
          : '';
    if (queryOrigin) {
      try {
        return new URL(queryOrigin).origin;
      } catch {
        return null;
      }
    }

    const originHeader =
      typeof req?.headers?.origin === 'string'
        ? req.headers.origin.trim()
        : Array.isArray(req?.headers?.origin) && typeof req.headers.origin[0] === 'string'
          ? req.headers.origin[0].trim()
          : '';
    if (isNonLoopbackOrigin(originHeader)) {
      return new URL(originHeader).origin;
    }

    const refererHeader =
      typeof req?.headers?.referer === 'string'
        ? req.headers.referer.trim()
        : Array.isArray(req?.headers?.referer) && typeof req.headers.referer[0] === 'string'
          ? req.headers.referer[0].trim()
          : '';
    if (isNonLoopbackOrigin(refererHeader)) {
      return new URL(refererHeader).origin;
    }

    const forwardedHostCandidates = [
      req?.headers?.['x-aglit-original-host'],
      req?.headers?.['x-forwarded-host'],
      req?.headers?.host,
    ];
    for (const candidate of forwardedHostCandidates) {
      const raw =
        typeof candidate === 'string'
          ? candidate
          : Array.isArray(candidate) && typeof candidate[0] === 'string'
            ? candidate[0]
            : null;
      if (!raw) {
        continue;
      }
      const host = raw
        .split(',')
        .map((entry: string) => entry.trim())
        .find(Boolean);
      if (!host) {
        continue;
      }
      const hostname = host.split(':')[0]?.trim().toLowerCase() || '';
      if (
        !hostname ||
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname.endsWith('.localhost')
      ) {
        continue;
      }
      return `https://${host}`;
    }

    const loopbackHost =
      typeof req?.headers?.host === 'string'
        ? req.headers.host.trim()
        : Array.isArray(req?.headers?.host) && typeof req.headers.host[0] === 'string'
          ? req.headers.host[0].trim()
          : '';
    if (loopbackHost) {
      const protocol =
        typeof req?.protocol === 'string' && req.protocol.trim().length > 0 ? req.protocol : 'http';
      return `${protocol}://${loopbackHost}`;
    }

    return null;
  };

  const rememberLoopbackHostRemoteContext = (req: any, apiKey: string | null | undefined): void => {
    const workspaceId = extractExpectedAglitReferenceId(req)?.trim();
    const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const remoteOrigin = extractRemoteWorkspaceOrigin(req);
    if (!workspaceId || !remoteOrigin) {
      return;
    }

    latestLoopbackHostRemoteContext = {
      workspaceId,
      deviceId: extractRequestedDeviceId(req),
      apiKey: trimmedApiKey || null,
      remoteOrigin,
      updatedAt: Date.now(),
    };
  };

  const getLoopbackHostRemoteContext = (): LoopbackHostRemoteContext | null => {
    if (!latestLoopbackHostRemoteContext) {
      return null;
    }
    if (Date.now() - latestLoopbackHostRemoteContext.updatedAt > 30 * 60 * 1000) {
      latestLoopbackHostRemoteContext = null;
      return null;
    }
    return latestLoopbackHostRemoteContext;
  };

  const resolveLoopbackHostRemoteContext = (req: any): LoopbackHostRemoteContext | null => {
    const rememberedContext = getLoopbackHostRemoteContext();
    if (rememberedContext) {
      return rememberedContext;
    }

    const workspaceId = extractExpectedAglitReferenceId(req)?.trim();
    const apiKey = extractLoopbackApiKey(req)?.trim();
    const remoteOrigin = extractRemoteWorkspaceOrigin(req);
    if (!workspaceId || !remoteOrigin) {
      return null;
    }

    return {
      workspaceId,
      deviceId: extractRequestedDeviceId(req),
      apiKey: apiKey || null,
      remoteOrigin,
      updatedAt: Date.now(),
    };
  };

  const buildLoopbackWorkspaceProxyUrl = (
    context: LoopbackHostRemoteContext,
    pathname: string,
    extraQuery?: Record<string, string | null | undefined>
  ): URL => {
    const url = new URL(pathname, context.remoteOrigin);
    url.searchParams.set('workspaceId', context.workspaceId);
    if (context.deviceId) {
      url.searchParams.set('deviceId', context.deviceId);
    }
    for (const [key, value] of Object.entries(extraQuery ?? {})) {
      if (typeof value === 'string' && value.trim().length > 0) {
        url.searchParams.set(key, value.trim());
      }
    }
    return url;
  };

  const resolveWorkspaceReferenceAgentId = async (workspaceId: string): Promise<string | null> => {
    const trimmedWorkspaceId = workspaceId.trim();
    if (!trimmedWorkspaceId) {
      return null;
    }

    try {
      const storageManager = getStorageManager();
      return await resolveManagedWorkspacePrimaryAgentId(storageManager, trimmedWorkspaceId);
    } catch (error) {
      console.warn(
        `⚠️ [RemoteAccess] Failed to resolve primary assistant for workspace ${trimmedWorkspaceId}:`,
        error
      );
    }

    return null;
  };

  const doesSessionExistForAgent = (agentId: string, sessionId: string): boolean => {
    const normalizedAgentId = agentId.trim();
    const normalizedSessionId = sessionId.trim();
    if (!normalizedAgentId || !normalizedSessionId) {
      return false;
    }
    try {
      const storageManager = getStorageManager();
      const sessionPath = path.join(
        storageManager.userDataPath,
        'agents',
        normalizedAgentId,
        'sessions',
        normalizedSessionId
      );
      return fs.existsSync(sessionPath) && fs.statSync(sessionPath).isDirectory();
    } catch {
      return false;
    }
  };

  const doesSessionExistInAgentsRoot = (
    agentsRoot: string,
    agentId: string,
    sessionId: string
  ): boolean => {
    const normalizedAgentId = agentId.trim();
    const normalizedSessionId = sessionId.trim();
    if (!normalizedAgentId || !normalizedSessionId) {
      return false;
    }
    try {
      const sessionPath = path.join(agentsRoot, normalizedAgentId, 'sessions', normalizedSessionId);
      return fs.existsSync(sessionPath) && fs.statSync(sessionPath).isDirectory();
    } catch {
      return false;
    }
  };

  const resolvePersistedSessionAgentCandidates = (
    sessionId: string,
    explicitAgentId?: string | null
  ): string[] => {
    const normalizedSessionId = sessionId.trim();
    const normalizedExplicitAgentId = explicitAgentId?.trim() || '';
    if (!normalizedSessionId) {
      return [];
    }

    if (
      normalizedExplicitAgentId &&
      doesSessionExistForAgent(normalizedExplicitAgentId, normalizedSessionId)
    ) {
      return [normalizedExplicitAgentId];
    }

    try {
      const storageManager = getStorageManager();
      const candidateRoots = new Set<string>([path.join(storageManager.userDataPath, 'agents')]);
      const configParentDir = path.dirname(storageManager.userDataPath);
      if (fs.existsSync(configParentDir)) {
        for (const siblingName of fs.readdirSync(configParentDir)) {
          if (!siblingName || siblingName.startsWith('.')) {
            continue;
          }
          candidateRoots.add(path.join(configParentDir, siblingName, 'agents'));
        }
      }

      const candidates = Array.from(candidateRoots)
        .filter(agentsRoot => fs.existsSync(agentsRoot))
        .flatMap(agentsRoot =>
          fs
            .readdirSync(agentsRoot)
            .filter(entry => entry && !entry.startsWith('.'))
            .filter(agentId =>
              doesSessionExistInAgentsRoot(agentsRoot, agentId, normalizedSessionId)
            )
        );

      if (candidates.length === 0) {
        return [];
      }

      candidates.sort((left, right) => {
        const leftIsExplicit = normalizedExplicitAgentId
          ? left === normalizedExplicitAgentId
          : false;
        const rightIsExplicit = normalizedExplicitAgentId
          ? right === normalizedExplicitAgentId
          : false;
        if (leftIsExplicit !== rightIsExplicit) {
          return leftIsExplicit ? -1 : 1;
        }

        const leftIsRoot = left === 'root-agent';
        const rightIsRoot = right === 'root-agent';
        if (leftIsRoot !== rightIsRoot) {
          return leftIsRoot ? 1 : -1;
        }

        return left.localeCompare(right);
      });

      return candidates;
    } catch {
      return [];
    }
  };

  const resolvePersistedSessionAgentId = (
    sessionId: string,
    explicitAgentId?: string | null
  ): string | null => resolvePersistedSessionAgentCandidates(sessionId, explicitAgentId)[0] ?? null;
  const isReferenceScopedRemoteAccess = (req: any): boolean =>
    req?.apiKeyValidationSource === 'aglit_reference' || Boolean(req?.aglitAccess?.workspaceId);
  const rejectReferenceScopedAccess = (res: any, resourceLabel: string) =>
    res.status(403).json({
      error: 'Forbidden',
      code: 'AGLIT_REFERENCE_SCOPE_ONLY',
      message: `API key is scoped to a package reference and cannot access ${resourceLabel}.`,
    });
  const DEFAULT_DEMO_DOMAIN_ROOT =
    process.env.NODE_ENV === 'production' ? 'demo.aglit.ai' : 'localhost';
  const DEMO_DOMAIN_ROOT =
    (process.env.REMOTE_DEMO_DOMAIN_ROOT || DEFAULT_DEMO_DOMAIN_ROOT).trim().toLowerCase() ||
    DEFAULT_DEMO_DOMAIN_ROOT;
  const isDemoFallbackHost = (req: any): boolean => {
    const candidates = [
      req?.headers?.['x-aglit-original-host'],
      req?.headers?.['x-forwarded-host'],
      req?.headers?.host,
    ];
    for (const candidate of candidates) {
      const raw =
        typeof candidate === 'string'
          ? candidate
          : Array.isArray(candidate) && typeof candidate[0] === 'string'
            ? candidate[0]
            : null;
      if (!raw) {
        continue;
      }
      const tokens = raw
        .split(',')
        .map((entry: string) => entry.trim())
        .filter(Boolean);
      for (const token of tokens) {
        const hostname = token.split(':')[0]?.trim().toLowerCase() || '';
        if (!hostname) {
          continue;
        }
        if (hostname === DEMO_DOMAIN_ROOT || hostname.endsWith(`.${DEMO_DOMAIN_ROOT}`)) {
          return true;
        }
        if (
          hostname === 'localhost' ||
          hostname === '127.0.0.1' ||
          hostname === '::1' ||
          hostname.endsWith('.localhost')
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const isLoopbackHost = (req: any): boolean => isLoopbackRequestHost(req?.headers);

  const requireLoopbackHost: RequestHandler = (req, res, next) => {
    if (isLoopbackHost(req)) {
      next();
      return;
    }
    res.status(403).json({
      error: 'Forbidden',
      message: 'This endpoint is only available on loopback hosts',
    });
  };

  const mountLoopbackOnly = (handler: RequestHandler): RequestHandler => {
    return (req, res, next) => {
      if (!isLoopbackHost(req)) {
        next();
        return;
      }
      handler(req, res, next);
    };
  };

  const getRemoteUserEmail = (req: any): string | null => {
    const headers = req.headers || {};
    const candidates = [
      headers['cf-access-authenticated-user-email'],
      headers['x-cloudflare-oauth-email'],
      headers['x-aglit-user-email'],
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim().toLowerCase();
      }
      if (Array.isArray(candidate) && candidate.length > 0) {
        const value = candidate[0];
        if (typeof value === 'string' && value.trim()) {
          return value.trim().toLowerCase();
        }
      }
    }

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const spoofTargetEmail =
      typeof cookies?.aglit_spoof_target_email === 'string'
        ? cookies.aglit_spoof_target_email.trim().toLowerCase()
        : '';
    if (spoofTargetEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(spoofTargetEmail)) {
      return spoofTargetEmail;
    }

    return null;
  };

  const hasRemoteOwnerContext = (req: any): boolean => {
    const apiKeyHeader = req.headers?.['x-api-key'];
    if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
      return false;
    }
    if (Array.isArray(apiKeyHeader)) {
      const hasValue = apiKeyHeader.some(
        value => typeof value === 'string' && value.trim().length > 0
      );
      if (hasValue) {
        return false;
      }
    }

    const email = getRemoteUserEmail(req);
    if (!email) {
      const hasRemoteSessionBindingHeader =
        typeof req.headers?.['x-aglit-remote-session'] === 'string' &&
        req.headers['x-aglit-remote-session'].trim().length > 0;
      const isWorkspaceScopeRequest =
        typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX);
      const hasWorkspaceOrDeviceScope =
        isWorkspaceScopeRequest &&
        (req.query?.workspaceId ||
          req.query?.deviceId ||
          req.params?.workspaceId ||
          req.params?.deviceId);
      if (hasRemoteSessionBindingHeader && hasWorkspaceOrDeviceScope) {
        return true;
      }
      return false;
    }
    const modeHeaderRaw =
      typeof req.headers?.['x-aglit-auth-mode'] === 'string'
        ? req.headers['x-aglit-auth-mode']
        : Array.isArray(req.headers?.['x-aglit-auth-mode'])
          ? req.headers['x-aglit-auth-mode'][0]
          : null;
    const modeHeader = typeof modeHeaderRaw === 'string' ? modeHeaderRaw.toLowerCase() : null;
    const hasBearerToken =
      typeof req.headers?.authorization === 'string' &&
      req.headers.authorization.toLowerCase().startsWith('bearer ');
    const hasUserTokenHeader =
      typeof req.headers?.['x-aglit-user-token'] === 'string' &&
      req.headers['x-aglit-user-token'].trim().length > 0;

    if (hasBearerToken || hasUserTokenHeader) {
      return true;
    }

    if (!modeHeader) {
      return false;
    }

    return modeHeader === 'oauth' || modeHeader === 'oauth-token' || modeHeader === 'session';
  };

  const ensureAnywhereAccessEnabled: RequestHandler = async (req, res, next) => {
    const remoteUserEmail =
      (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string | undefined)?.trim() ||
      (req.headers['x-cloudflare-oauth-email'] as string | undefined)?.trim() ||
      (req.headers['cf-access-authenticated-user-email'] as string | undefined)?.trim() ||
      '';

    if (!remoteUserEmail) {
      return res.status(401).json({
        error: 'remote_worker_identity_required',
        message: 'Signed Aglit AI worker identity is required for remote settings access.',
      });
    }

    const workerIdentityVerification = verifyRemoteWorkerEmailIdentity(
      req,
      remoteUserEmail.toLowerCase()
    );
    if (!workerIdentityVerification.ok) {
      const status =
        workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
          ? 503
          : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
              workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
            ? 401
            : 403;
      return res.status(status).json({
        error:
          status === 503 ? 'remote_worker_identity_unavailable' : 'remote_worker_identity_invalid',
        code: workerIdentityVerification.code,
        message: workerIdentityVerification.message,
      });
    }

    try {
      await getRemoteAccessService().getUserRemoteAccessInfo();
      next();
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to verify anywhere access state:', error);
      return res.status(500).json({
        error: 'anywhere_access_check_failed',
        message: 'Unable to verify Anywhere Access status. Please retry shortly.',
      });
    }
  };

  const verifyIncomingRemoteWorkerRequest = (
    req: any,
    res: Response
  ): { ok: true; remoteUserEmail: string } | { ok: false } => {
    const remoteUserEmail =
      (req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] as string | undefined)?.trim() ||
      (req.headers['x-cloudflare-oauth-email'] as string | undefined)?.trim() ||
      (req.headers['cf-access-authenticated-user-email'] as string | undefined)?.trim() ||
      '';

    if (!remoteUserEmail) {
      res.status(401).json({
        error: 'remote_worker_identity_required',
        message: 'Signed Aglit AI worker identity is required for remote API access.',
      });
      return { ok: false };
    }

    const workerIdentityVerification = verifyRemoteWorkerIdentity(req, {
      email: remoteUserEmail.toLowerCase(),
      userId: null,
      authMode: 'email',
    });
    if (!workerIdentityVerification.ok) {
      const status =
        workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
          ? 503
          : workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_EXPIRED' ||
              workerIdentityVerification.code === 'REMOTE_WORKER_IDENTITY_REPLAYED'
            ? 401
            : 403;
      res.status(status).json({
        error:
          status === 503 ? 'remote_worker_identity_unavailable' : 'remote_worker_identity_invalid',
        code: workerIdentityVerification.code,
        message: workerIdentityVerification.message,
      });
      return { ok: false };
    }

    return { ok: true, remoteUserEmail };
  };

  const requireVerifiedRemoteWorkerRequest = (
    req: express.Request,
    res: Response
  ): { ok: true; remoteUserEmail: string } | { ok: false } => {
    const remoteUserEmail = getVerifiedRemoteWorkerEmail(req);
    if (remoteUserEmail) {
      return { ok: true, remoteUserEmail };
    }
    return verifyIncomingRemoteWorkerRequest(req, res);
  };

  // The deterministic <deviceId>-api hostname is an internal transport target, but
  // Cloudflare must expose it publicly so the signed public worker can reach the
  // managed desktop. Never let that transport URL become an unauthenticated API
  // surface. The minimal health endpoint remains public so alias recovery can
  // probe it. Do not infer that a request is local from Host/x-forwarded-host:
  // both are client-controlled on a public tunnel and would turn `Host: localhost`
  // into an authentication bypass.
  const requireRemoteWorkerIdentity = createRemoteWorkerApiGate(verifyIncomingRemoteWorkerRequest);

  // API Key authentication middleware for published agents
  const requireApiKey = async (req: any, res: Response, next: NextFunction) => {
    // The consolidated remote-worker gate runs before this middleware for every
    // canonical remote API route. A request that reached this point with its
    // verified marker has already passed the deny-by-default cryptographic
    // identity boundary. Do not send it through the legacy public API-key/resource
    // resolver as well: that resolver is for unsigned public-agent requests and
    // can block internal control calls (notably publisher orchestration) for tens
    // of seconds before they ever reach the local supervisor.
    if (getVerifiedRemoteWorkerEmail(req)) {
      return next();
    }

    const isChatsInitRequest =
      req.method === 'POST' &&
      typeof req.baseUrl === 'string' &&
      req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX) &&
      req.path === '/chats/init';
    const chatsInitStartedAt = Date.now();
    if (isChatsInitRequest) {
      logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:start', {
        baseUrl: req.baseUrl,
        path: req.path,
        hasRemoteOwnerContext: hasRemoteOwnerContext(req),
        hasWorkerSignature:
          typeof req.headers?.['x-aglit-worker-identity-signature'] === 'string' ||
          typeof req.headers?.['x-aglit-worker-email-signature'] === 'string',
        hasModelProxyToken: typeof req.headers?.['x-aglit-model-proxy-token'] === 'string',
      });
    }
    const isPublicChatAuthRoute =
      typeof req.baseUrl === 'string' &&
      req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX) &&
      typeof req.path === 'string' &&
      isRemoteAccessAuthPath(req.path);

    if (isPublicChatAuthRoute) {
      return next();
    }

    const expectedReferenceId = extractExpectedAglitReferenceId(req);
    const isWorkspaceReferenceIconRequest =
      req.method === 'GET' &&
      typeof expectedReferenceId === 'string' &&
      expectedReferenceId.trim().length > 0 &&
      typeof req.path === 'string' &&
      req.path === `/workspaces/${encodeURIComponent(expectedReferenceId.trim())}/icon`;
    const requestedReferenceIdFromPath =
      typeof req.path === 'string'
        ? (req.path.match(/\/workspaces\/([^/]+)\/icon$/)?.[1] ?? '')
        : '';
    const requestedReferenceId =
      (typeof req.params?.workspaceId === 'string' ? req.params.workspaceId.trim() : '') ||
      (requestedReferenceIdFromPath ? decodeURIComponent(requestedReferenceIdFromPath) : '');
    const isWorkspaceScopeRequest =
      typeof req.baseUrl === 'string' && req.baseUrl.startsWith(REMOTE_ACCESS_API_PREFIX);

    if (
      isWorkspaceScopeRequest &&
      expectedReferenceId &&
      requestedReferenceId &&
      expectedReferenceId === requestedReferenceId
    ) {
      return next();
    }

    // For workspace/device-scoped remote access using the remote session binding
    // (from web remote RuntimeAPI or similar), bypass the public/owner resolve
    // so the request reaches the consolidated inner middlewares
    // (the single consolidated remoteAccessSecurity which now internally includes
    // the former two-factor + E2E + session enforcement + decrypt) which properly
    // validate the X-Aglit-Remote-Session token and E2E key.
    const hasRemoteSessionBindingHeader =
      typeof req.headers?.['x-aglit-remote-session'] === 'string' &&
      req.headers['x-aglit-remote-session'].trim().length > 0;
    const hasWorkspaceOrDeviceScope =
      isWorkspaceScopeRequest &&
      (req.query?.workspaceId ||
        req.query?.deviceId ||
        req.params?.workspaceId ||
        req.params?.deviceId);
    if (hasRemoteSessionBindingHeader && hasWorkspaceOrDeviceScope) {
      if (isChatsInitRequest) {
        logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:remote-session-binding', {
          totalMs: Date.now() - chatsInitStartedAt,
        });
      }
      return next();
    }

    const requestHost = (req.get?.('host') || req.hostname || '').trim().toLowerCase();
    const hostWithoutPort = requestHost.split(':')[0] || requestHost;
    const isLoopbackHost =
      hostWithoutPort === 'localhost' ||
      hostWithoutPort === '127.0.0.1' ||
      hostWithoutPort === '::1' ||
      hostWithoutPort.endsWith('.localhost');

    let agentId =
      typeof req.resolvedAgent?.agentId === 'string' && req.resolvedAgent.agentId.trim().length > 0
        ? req.resolvedAgent.agentId.trim()
        : null;

    if (!agentId) {
      const requestAgentId = extractAgentIdFromApiPath(req);
      if (requestAgentId) {
        agentId = requestAgentId;
        req.resolvedAgent = {
          ...(req.resolvedAgent ?? {}),
          agentId: requestAgentId,
          subdomainHash: req.resolvedAgent?.subdomainHash ?? requestAgentId,
          isVerified: req.resolvedAgent?.isVerified ?? false,
        };
      }
    }

    if (!agentId && isLoopbackHost) {
      const queryAgentId =
        typeof req.query?.agentId === 'string' && req.query.agentId.trim().length > 0
          ? req.query.agentId.trim()
          : null;
      if (queryAgentId) {
        agentId = queryAgentId;
        req.resolvedAgent = {
          ...(req.resolvedAgent ?? {}),
          agentId: queryAgentId,
          subdomainHash: `loopback-${queryAgentId}`,
          isVerified: false,
        };
      }
    }

    if (expectedReferenceId) {
      const referenceLookupStartedAt = Date.now();
      const workspaceAgentId = await resolveWorkspaceReferenceAgentId(expectedReferenceId);
      if (isChatsInitRequest) {
        logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:reference-agent', {
          expectedReferenceId,
          resolved: Boolean(workspaceAgentId),
          elapsedMs: Date.now() - referenceLookupStartedAt,
          totalMs: Date.now() - chatsInitStartedAt,
        });
      }
      if (workspaceAgentId) {
        agentId = workspaceAgentId;
        req.resolvedAgent = {
          ...(req.resolvedAgent ?? {}),
          agentId: workspaceAgentId,
          subdomainHash: workspaceAgentId,
          isVerified: true,
        };
      }
    }

    if (!agentId) {
      agentId = ROOT_AGENT_ID;
      req.resolvedAgent = {
        ...(req.resolvedAgent ?? {}),
        agentId: ROOT_AGENT_ID,
        subdomainHash: req.resolvedAgent?.subdomainHash ?? ROOT_AGENT_ID,
        isVerified: req.resolvedAgent?.isVerified ?? false,
      };
    }

    if (isWorkspaceReferenceIconRequest) {
      const referenceAccess = expectedReferenceId
        ? await resolveAglitReferenceAccessByReferenceId(expectedReferenceId, getStorageManager())
        : null;
      req.aglitAccess = referenceAccess ?? null;
      return next();
    }

    if (hasRemoteOwnerContext(req)) {
      if (isChatsInitRequest) {
        logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:remote-owner-context', {
          agentId,
          totalMs: Date.now() - chatsInitStartedAt,
        });
      }
      return next();
    }

    req.agentId = agentId;

    try {
      const loadResourcesStartedAt = Date.now();
      const { chatConfig } = await RemoteAccessAssetsServer.loadChatResources(agentId);
      if (isChatsInitRequest) {
        logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:resources-loaded', {
          agentId,
          elapsedMs: Date.now() - loadResourcesStartedAt,
          totalMs: Date.now() - chatsInitStartedAt,
        });
      }
      const authStateStartedAt = Date.now();
      const authState = await resolvePublicRouteAuthState(req, res, chatConfig);
      if (isChatsInitRequest) {
        logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:auth-state', {
          authenticated: authState.authenticated,
          authMode: authState.authMode,
          requiresEmail: authState.requiresEmail,
          elapsedMs: Date.now() - authStateStartedAt,
          totalMs: Date.now() - chatsInitStartedAt,
        });
      }

      if (!authState.authenticated) {
        if (authState.requiresEmail) {
          return res.status(401).json({
            error: 'Unauthorized',
            message:
              'Email authentication is required. Please authenticate via the remote chat login.',
            requiresEmail: true,
          });
        }

        return res.status(401).json({
          error: 'Unauthorized',
          message: 'API key is required. Please authenticate via the remote chat login.',
        });
      }

      req.aglitAccess = authState.aglitAccess ?? null;
      if (authState.authMode === 'api_key' && authState.apiKey) {
        rememberLoopbackHostRemoteContext(req, authState.apiKey);
      }
      if (isChatsInitRequest) {
        logRemoteAccessInfo('[RemoteAccess] chats/init auth gate:next', {
          agentId,
          totalMs: Date.now() - chatsInitStartedAt,
        });
      }
      return next();
    } catch (error) {
      console.error('❌ [RemoteAccess] Shared public auth resolution error:', error);
      return res.status(500).json({
        error: 'Internal Server Error',
        message: 'Failed to validate remote access authentication.',
      });
    }
  };

  const { staticRouter: workspaceChatStaticRouter, apiRouter: workspaceRuntimeApiRouter } =
    createRemoteAccessRouter();
  const loopbackChatsRouter = createChatsRouter();
  const workspaceRouter = createWorkspaceRouter(undefined, { prefix: 'workspaces' });
  const normalizeSnapshotSegment = (value: unknown, fallback: string): string => {
    const raw = typeof value === 'string' ? value.trim() : '';
    return (raw || fallback).replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 160);
  };
  const snapshotStorageKey = (req: express.Request): string => {
    const deviceId = normalizeSnapshotSegment(req.params.deviceId, 'device');
    const workspaceId = normalizeSnapshotSegment(req.params.workspaceId, 'workspace');
    const kind = normalizeSnapshotSegment(req.params.kind, 'snapshot');
    return `${deviceId}__${workspaceId}__${kind}`;
  };
  const isAllowedSnapshotKind = (kind: unknown): boolean => kind === 'taskboard' || kind === 'chat';
  const getSnapshotStorageManager = (): FileStorageManager => {
    try {
      return container.resolve<FileStorageManager>('FileStorageManager');
    } catch {
      return container.resolve<FileStorageManager>('StorageManager');
    }
  };
  const getRemoteSnapshot = async (req: express.Request, res: express.Response) => {
    try {
      if (!isAllowedSnapshotKind(req.params.kind)) {
        return res.status(400).json({
          success: false,
          error: 'invalid_snapshot_kind',
          message: 'Snapshot kind must be taskboard or chat.',
        });
      }
      const storageManager = getSnapshotStorageManager();
      const storageKey = snapshotStorageKey(req);
      const record = await storageManager.get<{
        snapshot?: Record<string, unknown>;
        savedAt?: number;
      }>('remote-access/snapshots', storageKey);
      const fresh = isRemoteSnapshotFresh(record?.savedAt);
      if (record && !fresh) void storageManager.delete('remote-access/snapshots', storageKey);
      res.json({
        success: true,
        snapshot: fresh ? (record?.snapshot ?? null) : null,
        savedAt: fresh ? record?.savedAt : null,
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to load remote snapshot:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };
  const putRemoteSnapshot = async (req: express.Request, res: express.Response) => {
    try {
      if (!isAllowedSnapshotKind(req.params.kind)) {
        return res.status(400).json({
          success: false,
          error: 'invalid_snapshot_kind',
          message: 'Snapshot kind must be taskboard or chat.',
        });
      }
      const snapshot = req.body?.snapshot;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
        return res.status(400).json({
          success: false,
          error: 'invalid_snapshot',
          message: 'Snapshot payload must be an object.',
        });
      }
      const savedAt =
        typeof (snapshot as { savedAt?: unknown }).savedAt === 'number'
          ? ((snapshot as { savedAt: number }).savedAt as number)
          : Date.now();
      const storageManager = getSnapshotStorageManager();
      await storageManager.put('remote-access/snapshots', snapshotStorageKey(req), {
        snapshot: compactRemoteSnapshot(req.params.kind, snapshot, savedAt),
        savedAt,
      });
      res.json({ success: true, savedAt });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to persist remote snapshot:', error);
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };
  // Encrypted notification image blobs fetched by mobile notification extensions.
  // The canonical remote route is registered immediately after the consolidated
  // worker-identity gate below, before any interactive-session middleware. The
  // opaque token still authorizes only this exact per-device encrypted blob.
  const encryptedNotificationAssetHandler = async (req: any, res: any) => {
    try {
      const assetIdRaw = typeof req.params?.assetId === 'string' ? req.params.assetId : '';
      const tokenRaw = req.query?.token;
      const token =
        typeof tokenRaw === 'string'
          ? tokenRaw
          : Array.isArray(tokenRaw)
            ? tokenRaw.find(value => typeof value === 'string')
            : null;
      const assetId = assetIdRaw.trim();
      const tokenValue = (token ?? '').trim();
      if (!assetId || !tokenValue) {
        return res.status(400).json({
          error: 'bad_request',
          message: 'assetId and token are required',
        });
      }
      const pushNotificationService = container.resolve(PushNotificationService);
      const encryptedAsset = pushNotificationService.getEncryptedNotificationAsset(
        assetId,
        tokenValue
      );
      if (!encryptedAsset) {
        return res.status(404).json({
          error: 'not_found',
          message: 'Encrypted notification asset not found',
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Aglit-Encrypted-Blob', '1');
      return res.status(200).json(encryptedAsset);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to serve encrypted notification asset:', error);
      return res.status(500).json({
        error: 'server_error',
        message:
          error instanceof Error ? error.message : 'Failed to serve encrypted notification asset',
      });
    }
  };

  app.use('/chats', mountLoopbackOnly(loopbackChatsRouter));
  app.use('/chats', mountLoopbackOnly(proxyLoopbackChatsRoute));
  app.use('/workspaces', workspaceRouter);
  // This prefix-level gate must be registered before every canonical remote API
  // route. Route-local gates are insufficient because Express resolves earlier
  // workspace/runtime mounts first.
  app.use(REMOTE_ACCESS_API_PREFIX, requireRemoteWorkerIdentity);
  app.post(`${REMOTE_ACCESS_API_PREFIX}/notification-actions`, async (req: any, res: any) => {
    const authorization =
      typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    const action = typeof req.body?.action === 'string' ? req.body.action.trim() : '';
    const idempotencyKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key'].trim()
        : typeof req.body?.idempotencyKey === 'string'
          ? req.body.idempotencyKey.trim()
          : '';
    const supportedActions = new Set([
      'reply',
      'approve',
      'reject',
      'add_todo',
      'reopen_todo',
      'send_clarification',
    ]);
    if (!token || !idempotencyKey || !supportedActions.has(action)) {
      return res
        .status(401)
        .json({ success: false, error: 'Invalid notification action credential' });
    }
    try {
      const pushService = container.resolve(PushNotificationService);
      const execution = await pushService.executeNotificationAction(
        token,
        action as any,
        idempotencyKey,
        async scope => {
          const suppliedScope = req.body ?? {};
          for (const key of [
            'agentId',
            'sessionId',
            'taskId',
            'todoId',
            'deviceId',
            'workspaceId',
          ]) {
            if (suppliedScope[key] && suppliedScope[key] !== (scope as any)[key]) {
              throw new Error(`Notification action ${key} does not match credential scope`);
            }
          }
          const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
          const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
          const todoService = container.resolve(SessionTodoService);
          const pendingMessages = container.resolve(PendingUserMessageService);
          const history = container.resolve(ChatHistoryService);
          const queueFollowUp = async (message: string) => {
            pendingMessages.queue(scope.sessionId, message, { source: 'notification_action' });
            await history.logUserMessage(scope.sessionId, scope.agentId, {
              content: message,
              timestamp: new Date(),
              metadata: { source: 'notification_action', action },
            });
            return resumePausedSession(scope.sessionId).resumed;
          };
          if (action === 'add_todo') {
            const items = content
              .split(/\r?\n|;/)
              .map((item: string) => item.trim())
              .filter(Boolean);
            if (items.length === 0) throw new Error('At least one todo is required');
            const added = await todoService.addTodos(scope.agentId, scope.sessionId, items);
            return { success: true, action, addedTodoIds: added.addedItems.map(item => item.id) };
          }
          if (action === 'reopen_todo') {
            if (!reason) throw new Error('A reopen reason is required');
            if (!scope.todoId) throw new Error('Todo scope is missing');
            const reopened = await todoService.reopenTodo(
              scope.agentId,
              scope.sessionId,
              scope.todoId,
              reason
            );
            if (!reopened) throw new Error('Scoped todo was not found');
            const resumed = await queueFollowUp(
              `Reopened todo: ${reopened.content}\nReason: ${reason}`
            );
            return { success: true, action, todoId: reopened.id, reopenReason: reason, resumed };
          }
          if (action === 'reply' || action === 'send_clarification') {
            if (!content) throw new Error('Clarification content is required');
            const resumed = await queueFollowUp(content);
            return { success: true, action, sessionId: scope.sessionId, resumed };
          }
          const toolExecutionId = scope.toolExecutionId;
          if (!toolExecutionId) throw new Error('Tool approval scope is missing');
          const pausedTools = container.resolve<PausedToolService>('PausedToolService');
          const agents = container.resolve<AgentManagementService>('AgentManagementService');
          await pausedTools.ensureStorageLoaded();
          const pending =
            pausedTools.getPendingApproval(toolExecutionId) ??
            (await pausedTools.rehydratePendingApproval(toolExecutionId, {
              sessionId: scope.sessionId,
            }));
          if (!pending) {
            return { success: true, action, toolExecutionId, alreadyResolved: true };
          }
          const fallbackToolInfo = {
            toolName: pending.presentation?.resolvedToolId || pending.toolName,
            arguments: pending.arguments,
            sessionId: pending.sessionId || scope.sessionId,
          };
          if (action === 'approve') {
            await agents.approvePendingTool(pending.agentId, pending.id, fallbackToolInfo);
          } else {
            await agents.rejectPendingTool(
              pending.agentId,
              pending.id,
              'Rejected from notification',
              {
                fallbackToolInfo,
              }
            );
          }
          return { success: true, action, toolExecutionId: pending.id };
        }
      );
      console.info('[NotificationActions] Executed action', {
        recipient: getVerifiedRemoteWorkerEmail(req) || 'authenticated-recipient',
        deviceId: req.body?.deviceId,
        content: typeof req.body?.content === 'string' ? req.body.content.slice(0, 500) : undefined,
        action,
        idempotencyResult: execution.idempotent ? 'replayed' : 'executed',
        result: execution.result,
      });
      return res.status(200).json({ success: true, ...execution });
    } catch (error) {
      return res.status(400).json({
        success: false,
        error: error instanceof Error ? error.message : 'Notification action failed',
      });
    }
  });
  app.get(
    `${REMOTE_ACCESS_API_PREFIX}/notification-assets/:assetId`,
    encryptedNotificationAssetHandler
  );
  app.use(`${REMOTE_ACCESS_API_PREFIX}/workspaces`, workspaceRouter);
  app.get(
    `${REMOTE_ACCESS_API_PREFIX}/snapshots/:deviceId/:workspaceId/:kind`,
    requireApiKey,
    getRemoteSnapshot
  );
  app.put(
    `${REMOTE_ACCESS_API_PREFIX}/snapshots/:deviceId/:workspaceId/:kind`,
    requireApiKey,
    putRemoteSnapshot
  );

  const proxyAgentRoutesToMainServer = async (req: any, res: any) => {
    try {
      if (isReferenceScopedRemoteAccess(req)) {
        return rejectReferenceScopedAccess(res, 'agent resources');
      }
      const agentId = req.params.agentId;
      if (!agentId) {
        return res.status(400).json({ error: 'agentId is required' });
      }

      const isChatConfig = req.originalUrl.endsWith('/chat-config');
      // Use type-safe path builder from generated OpenAPI types
      const context = 'remote';
      const targetPath = isChatConfig
        ? buildRuntimeApiPath('getAgentChatConfig', { agentId }, context)
        : buildRuntimeApiPath('getAgent', { agentId }, context);

      const originalQueryIndex = req.originalUrl.indexOf('?');
      const querySuffix =
        originalQueryIndex !== -1 ? req.originalUrl.slice(originalQueryIndex) : '';
      const targetUrl = `${getMainServerUrl()}${targetPath}${querySuffix}`;
      const verifiedRemoteWorkerRequest = requireVerifiedRemoteWorkerRequest(req, res);
      if (!verifiedRemoteWorkerRequest.ok) {
        return;
      }

      const headers: Record<string, string> = {
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        ...(req.headers['x-aglit-authorization']
          ? { 'x-aglit-authorization': req.headers['x-aglit-authorization'] as string }
          : {}),
        ...(req.headers['x-aglit-user-token']
          ? { 'x-aglit-user-token': req.headers['x-aglit-user-token'] as string }
          : {}),
        ...(req.headers['x-aglit-model-proxy-token']
          ? { 'x-aglit-model-proxy-token': req.headers['x-aglit-model-proxy-token'] as string }
          : {}),
        ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
      };
      const cloudflareEmailHeader =
        (req.headers['x-cloudflare-oauth-email'] as string | undefined) ||
        (req.headers['cf-access-authenticated-user-email'] as string | undefined);
      if (cloudflareEmailHeader) {
        headers['x-cloudflare-oauth-email'] = cloudflareEmailHeader;
      }
      if (typeof req.headers['x-aglit-user-email'] === 'string') {
        headers['x-aglit-user-email'] = req.headers['x-aglit-user-email'] as string;
      }
      for (const headerName of [
        'x-aglit-worker-email-version',
        'x-aglit-worker-email-algorithm',
        'x-aglit-worker-email-timestamp',
        'x-aglit-worker-email-nonce',
        'x-aglit-worker-email-signature',
      ]) {
        if (typeof req.headers[headerName] === 'string') {
          headers[headerName] = req.headers[headerName] as string;
        }
      }
      if (typeof req.headers['content-type'] === 'string') {
        headers['Content-Type'] = req.headers['content-type'] as string;
      }

      const bodyAllowed = !['GET', 'HEAD'].includes(req.method);
      const body = bodyAllowed
        ? typeof req.body === 'string' || req.body instanceof Buffer
          ? req.body
          : req.body && Object.keys(req.body).length > 0
            ? JSON.stringify(req.body)
            : undefined
        : undefined;

      const response = await fetch(targetUrl, { method: req.method, headers, body });

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (response.status === 204 || req.method === 'HEAD') {
        res.end();
        return;
      }

      const contentType = response.headers.get('content-type');
      if (contentType?.includes('application/json')) {
        const payload = await response.json();
        res.json(payload);
      } else if (contentType?.startsWith('text/')) {
        const text = await response.text();
        res.send(text);
      } else {
        const buffer = await response.arrayBuffer();
        res.end(Buffer.from(buffer));
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy agent route to main server:', error);
      res.status(502).json({
        error: 'proxy_error',
        message: error instanceof Error ? error.message : 'Failed to proxy request',
      });
    }
  };

  // NOTE: agent metadata and chat-config routes are handled by the canonical remote router.

  // Provider settings endpoints for remote access
  // Import at top of file or inline - using dynamic import for simplicity
  app.get('/api/users/me/provider-models', ensureAnywhereAccessEnabled, async (_req, res) => {
    try {
      const { PROVIDER_MODELS } = await import('@aglit-ai/types');
      res.json({
        success: true,
        models: PROVIDER_MODELS,
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get provider models:', error);
      res.status(500).json({
        success: false,
        error: 'failed_to_get_models',
        message: error instanceof Error ? error.message : 'Failed to get provider models',
      });
    }
  });

  app.get('/api/users/me/computer-metrics', ensureAnywhereAccessEnabled, async (_req, res) => {
    try {
      const computerMetricsService = container.resolve(ComputerMetricsService);
      res.json({
        success: true,
        ...computerMetricsService.getMetrics(),
      });
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to get computer metrics:', error);
      res.status(500).json({
        success: false,
        error: 'failed_to_get_computer_metrics',
        message: error instanceof Error ? error.message : 'Failed to get computer metrics',
      });
    }
  });

  const distDir = resolveDesktopDistDir();

  // Read the generation-scoped main server address at request time. Managed rollouts keep the
  // remote gateway alive while promoting a new generation, so these ports must not be captured
  // before the supervisor has populated the child environment.
  const getMainServerPort = () => process.env.SERVER_PORT || process.env.PORT || '49117';
  const getMainServerHost = () => {
    const configuredHost = (process.env.SERVER_HOST || '').trim();
    if (configuredHost && configuredHost !== '0.0.0.0' && configuredHost !== '::') {
      return configuredHost;
    }
    return '127.0.0.1';
  };
  const getMainServerUrl = () => `http://${getMainServerHost()}:${getMainServerPort()}`;

  const isVersionedRemoteAssetPath = (relativePath: string): boolean => {
    const normalizedPath = relativePath.replace(/^\/+/, '');
    if (normalizedPath.startsWith('company-assets/')) {
      return false;
    }
    const filename = normalizedPath.split('/').pop() ?? '';
    const extensionIndex = filename.lastIndexOf('.');
    if (extensionIndex <= 0) {
      return false;
    }
    const basename = filename.slice(0, extensionIndex);
    return /^[A-Za-z0-9_-]{8,}$/.test(basename);
  };

  // Serve built assets ahead of auth-protected routers so hashed bundles bypass authentication
  // middleware. Resolve the dist directory per request because dev rebuilds can swap between
  // dist-dev and dist after the server has already booted.
  const applyRemoteAssetHeaders = (res: Response, relativePath: string): void => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET');
    res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
    if (isVersionedRemoteAssetPath(relativePath)) {
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      res.removeHeader('Pragma');
      return;
    }
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.set('Pragma', 'no-cache');
  };

  const resolveDesktopAssetPath = (relativePath: string): string | null => {
    const attempted = new Set<string>();
    const candidates: string[] = [];
    const addCandidate = (candidate: string | null | undefined) => {
      if (!candidate) {
        return;
      }
      const resolved = path.resolve(candidate);
      if (attempted.has(resolved)) {
        return;
      }
      attempted.add(resolved);
      candidates.push(resolved);
    };

    const currentDistDir = resolveDesktopDistDir();
    addCandidate(path.join(currentDistDir, 'assets', relativePath));

    const workspaceRoot = PathManager.findWorkspaceRoot?.() ?? process.cwd();
    addCandidate(path.join(workspaceRoot, 'packages/desktop-app/dist-dev/assets', relativePath));
    addCandidate(path.join(workspaceRoot, 'packages/desktop-app/dist/assets', relativePath));
    addCandidate(path.join(process.cwd(), 'packages/desktop-app/dist-dev/assets', relativePath));
    addCandidate(path.join(process.cwd(), 'packages/desktop-app/dist/assets', relativePath));

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    return null;
  };

  const serveDesktopAssetFromMainServer = async (
    req: Parameters<RequestHandler>[0],
    res: Parameters<RequestHandler>[1],
    relativePath: string
  ): Promise<boolean> => {
    const upstream = await fetch(`${getMainServerUrl()}/assets/${relativePath}`, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: {
        Accept: typeof req.headers.accept === 'string' ? req.headers.accept : '*/*',
      },
    });
    if (upstream.status === 404) {
      return false;
    }
    if (!upstream.ok) {
      throw new Error(`Main server asset request failed with HTTP ${upstream.status}`);
    }

    for (const headerName of ['content-type', 'etag', 'last-modified']) {
      const headerValue = upstream.headers.get(headerName);
      if (headerValue) {
        res.set(headerName, headerValue);
      }
    }
    applyRemoteAssetHeaders(res, relativePath);
    res.status(upstream.status);
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    res.send(Buffer.from(await upstream.arrayBuffer()));
    return true;
  };

  const createDynamicAssetsHandler = (mountPoint: string): RequestHandler => {
    const normalizedMountPoint = mountPoint.replace(/\/+$/, '');
    return async (req, res, next) => {
      try {
        // Express removes the matched mount point from req.url while this middleware runs. Using
        // originalUrl here can retain (or duplicate) /assets when nested routers rewrite a public
        // shell request, producing a sibling request for /assets/assets/<hash>.
        const mountedRequestPath = (req.url || req.path || '/').split('?')[0] || '/';
        const relativePath = mountedRequestPath.replace(/^\/+/, '');
        if (!relativePath) {
          next();
          return;
        }

        // The main server owns the promoted generation's UI bundle. Prefer it over filesystem
        // resolution because Electron's ASAR shim can report a stale archived asset as existing
        // even though Express cannot stream that virtual path from the remote gateway.
        if (await serveDesktopAssetFromMainServer(req, res, relativePath)) {
          return;
        }

        const assetPath = resolveDesktopAssetPath(relativePath);
        if (!assetPath) {
          next();
          return;
        }

        applyRemoteAssetHeaders(res, relativePath);
        res.sendFile(assetPath, error => {
          if (error) {
            next(error);
          }
        });
      } catch (error) {
        console.error(
          `❌ [RemoteAccess] Failed to serve asset from ${normalizedMountPoint}:`,
          error
        );
        next(error);
      }
    };
  };

  try {
    ['/assets', '/chats/assets', '/remote-access/assets', '/devices/assets'].forEach(mountPoint => {
      app.use(mountPoint, createDynamicAssetsHandler(mountPoint));
    });
  } catch (error) {
    console.error('❌ [RemoteAccess] Failed to configure static asset serving:', error);
  }

  // Serve logo.png for remote chat (development + bundled)
  const logoPath = path.join(distDir, 'logo.png');
  if (fs.existsSync(logoPath)) {
    ['/logo.png', '/remote-access/logo.png'].forEach(route => {
      app.get(route, (_req, res) => res.sendFile(logoPath));
    });
  } else {
    console.warn(`⚠️ [RemoteAccess] logo.png not found at ${logoPath}`);
  }

  const workspaceRoutePrefixes = ['/workspaces', '/workspaces/'];

  const sendRemoteAccessHealth = (req: any, res: any) => {
    const includeDetails =
      req?.query?.details === '1' ||
      req?.query?.details === 'true' ||
      req?.query?.includeDiagnostics === '1' ||
      req?.query?.includeDiagnostics === 'true';
    const payload: Record<string, unknown> = {
      status: 'ok',
      server: 'remote-access',
      generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
      timestamp: new Date().toISOString(),
      runtime: {
        home: os.homedir(),
        cwd: process.cwd(),
        userDataPath: PathManager.getUserDataPath(),
        runtimeMode: process.env.AGLIT_RUNTIME_MODE || process.env.NODE_ENV || null,
        isPackaged: process.env.AGLIT_IS_PACKAGED === '1',
        managedDevice: process.env.AGLIT_MANAGED_DEVICE === '1',
        deviceId:
          process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID?.trim() ||
          process.env.AGLIT_MANAGED_DEVICE_ID?.trim() ||
          null,
      },
    };

    if (includeDetails) {
      payload.buildInfo = getDesktopBuildInfo();
      payload.resources = getRemoteAccessResourceHealth();
      payload.power = getRemoteAccessPowerHealth();
    }

    res.json(payload);
  };

  app.get(`${REMOTE_ACCESS_API_PREFIX}/health`, sendRemoteAccessHealth);
  app.head(`${REMOTE_ACCESS_API_PREFIX}/health`, (_req, res) => {
    res.status(200).end();
  });
  app.get('/__aglit/runtime/desktop-capture-ready', async (req: any, res: any) => {
    const remoteAddress = String(req.socket?.remoteAddress || '');
    const forwardedFor = String(req.headers?.['x-forwarded-for'] || '');
    const isLoopback =
      remoteAddress === '127.0.0.1' ||
      remoteAddress === '::1' ||
      remoteAddress === '::ffff:127.0.0.1' ||
      forwardedFor === '127.0.0.1' ||
      forwardedFor === '::1';
    if (!isLoopback) {
      return res.status(404).json({ error: 'Not Found' });
    }

    try {
      const timeoutMsRaw = Number.parseInt(String(req.query?.timeoutMs || ''), 10);
      const timeoutMs =
        Number.isFinite(timeoutMsRaw) && timeoutMsRaw > 0 ? Math.min(timeoutMsRaw, 60_000) : 30_000;
      const recordingService = container.resolve(WindowRecordingService);
      if (req.query?.fresh === '1' || req.query?.fresh === 'true') {
        await recordingService.restartScreenCaptureHelper();
      }
      await recordingService.verifyScreenCaptureHelperReady(timeoutMs);
      res.json({
        success: true,
        status: 'ready',
        generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
      });
    } catch (error) {
      res.status(503).json({
        success: false,
        status: 'unavailable',
        generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
  app.get('/__aglit/runtime/drain-status', (req: any, res: any) => {
    const remoteAddress = String(req.socket?.remoteAddress || '');
    const forwardedFor = String(req.headers?.['x-forwarded-for'] || '');
    const isLoopback =
      remoteAddress === '127.0.0.1' ||
      remoteAddress === '::1' ||
      remoteAddress === '::ffff:127.0.0.1' ||
      forwardedFor === '127.0.0.1' ||
      forwardedFor === '::1';
    if (!isLoopback) {
      return res.status(404).json({ error: 'Not Found' });
    }

    // Provider/user-wait state is durable. Only live work that cannot be resumed by a promoted
    // generation may retain this generation.
    const activeProviderInvocations = getDrainBlockingProviderInvocations();
    let activeTaskRuns = 0;
    let activeToolExecutions = 0;
    let activeToolExecutionDetails: ReturnType<
      AgentManagementService['getActiveToolExecutionSummaries']
    > = [];
    try {
      activeTaskRuns = container.resolve(TaskSchedulerService).getDrainBlockingRunCount();
    } catch (error) {
      console.warn('[RemoteAccess] Unable to read active task runs for drain status:', error);
      return res.status(503).json({
        error: 'active_work_state_unavailable',
        generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
      });
    }
    try {
      const agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
      activeToolExecutionDetails = filterDrainBlockingToolExecutions(
        agentManagementService.getActiveToolExecutionSummaries()
      );
      activeToolExecutions = activeToolExecutionDetails.length;
    } catch (error) {
      console.warn('[RemoteAccess] Unable to read active tool executions for drain status:', error);
      return res.status(503).json({
        error: 'active_work_state_unavailable',
        generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
      });
    }
    const activeProviderSessionIds = new Set<string>();
    const activeSessionIds = new Set<string>();
    activeProviderInvocations.forEach(invocation => {
      if (invocation.streamId) activeProviderSessionIds.add(invocation.streamId);
      if (invocation.sessionId) activeProviderSessionIds.add(invocation.sessionId);
    });
    activeProviderSessionIds.forEach(sessionId => activeSessionIds.add(sessionId));
    return res.json({
      generationScoped: true,
      activeProviderInvocations: activeProviderInvocations.length,
      activeTaskRuns,
      activeToolExecutions,
      activeToolExecutionDetails,
      activeWorkCount: activeProviderInvocations.length + activeTaskRuns + activeToolExecutions,
      lastProviderActivityAt: getLastProviderRegistryActivityAt(),
      activeTerminalSessions: 0,
      activeWebRtcSessions: 0,
      activeRemoteSessions: 0,
      activeProviderSessionIds: [...activeProviderSessionIds],
      activeTerminalSessionIds: [],
      activeSessionIds: [...activeSessionIds],
      activeWebRtcSessionIds: [],
      generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
      timestamp: new Date().toISOString(),
    });
  });

  // Loopback-only endpoints for supervisor generation carry-over of remote E2E sessions.
  // These allow the supervisor to migrate active remote session state (including the
  // server ECDH private key material) from a draining generation to the new active one.
  // Once migrated + pins updated, the old gen can fully drain and stop; the new gen
  // continues the live remote-access E2E sessions seamlessly.
  const isLocalRequest = (r: any) => {
    const ra = String(r.socket?.remoteAddress || '');
    const ff = String(r.headers?.['x-forwarded-for'] || '');
    return (
      ra === '127.0.0.1' ||
      ra === '::1' ||
      ra === '::ffff:127.0.0.1' ||
      ff === '127.0.0.1' ||
      ff === '::1'
    );
  };

  app.get('/__aglit/runtime/export-active-remote-sessions', (req: any, res: any) => {
    if (!isLocalRequest(req)) return res.status(404).json({ error: 'Not Found' });
    const rss = container.resolve(RemoteSessionService);
    (rss as any)
      .exportActiveRemoteSessionsForCarryOver()
      .then((sessions: any[]) => {
        res.json({
          sessions,
          generationId: process.env.AGLIT_DEPLOY_GENERATION_ID || null,
          timestamp: new Date().toISOString(),
        });
      })
      .catch((e: any) => res.status(500).json({ error: String(e) }));
  });

  app.post(
    '/__aglit/runtime/import-remote-sessions',
    express.json({ limit: '10mb' }),
    (req: any, res: any) => {
      if (!isLocalRequest(req)) return res.status(404).json({ error: 'Not Found' });
      const { sessions } = req.body || {};
      const rss = container.resolve(RemoteSessionService);
      (rss as any)
        .importRemoteSessionsForCarryOver(sessions || [])
        .then((count: number) => {
          res.json({ success: true, imported: count });
        })
        .catch((e: any) => res.status(500).json({ error: String(e) }));
    }
  );

  app.post(
    '/__aglit/runtime/prune-migrated-remote-sessions',
    express.json(),
    (req: any, res: any) => {
      if (!isLocalRequest(req)) return res.status(404).json({ error: 'Not Found' });
      const { sessionIds } = req.body || {};
      const rss = container.resolve(RemoteSessionService);
      (rss as any)
        .pruneMigratedRemoteSessions(sessionIds || [])
        .then(() => {
          res.json({ success: true });
        })
        .catch((e: any) => res.status(500).json({ error: String(e) }));
    }
  );

  // Canonical remote runtime API
  app.use(REMOTE_ACCESS_API_PREFIX, requireApiKey, workspaceRuntimeApiRouter);
  // Static remote chat pages should render before auth so the login UI can be shown.
  app.use(REMOTE_ACCESS_SHELL_PREFIX, workspaceChatStaticRouter);
  app.use('/devices', workspaceChatStaticRouter);

  app.use(createRemoteAccessWebhookRouter());

  // /chats remains a thin alias for the canonical remote page in local/dev flows.
  const serveRemoteChatPage = (req: any, res: any, next: NextFunction) => {
    const originalUrl = req.url;
    const originalBaseUrl = req.baseUrl;
    const queryIndex = originalUrl.indexOf('?');
    const querySuffix = queryIndex >= 0 ? originalUrl.slice(queryIndex) : '';
    req.baseUrl = REMOTE_ACCESS_SHELL_PREFIX;
    req.url = `/${querySuffix}`;
    (workspaceChatStaticRouter as any).handle(req, res, (err?: unknown) => {
      req.url = originalUrl;
      req.baseUrl = originalBaseUrl;
      if (err) {
        next(err as any);
      }
    });
  };
  // Static chat pages must render even before an API key is provided so the user can submit one.
  app.get('/chats', serveRemoteChatPage);
  app.get('/chats/:sessionId', serveRemoteChatPage);
  app.get('/', (req: any, res: any, next: NextFunction) => {
    const expectedReferenceId = extractExpectedAglitReferenceId(req);
    const resolvedAgentId =
      typeof req.resolvedAgent?.agentId === 'string' ? req.resolvedAgent.agentId.trim() : '';
    if (expectedReferenceId || resolvedAgentId) {
      return serveRemoteChatPage(req, res, next);
    }
    return res.redirect(302, '/chats');
  });

  // Route agent-scoped chat pages to the appropriate scope
  const handleChatRoutes = (req: any, res: any) => {
    const agentId = req.params.agentId || req.query.agentId;
    const sessionId = req.params.sessionId || req.query.sessionId;

    const query = new URLSearchParams(req.query);
    if (agentId && !query.has('agentId')) {
      query.set('agentId', agentId);
    }
    if (sessionId && !query.has('sessionId')) {
      query.set('sessionId', sessionId);
    }

    if (agentId) {
      res.redirect(301, `${REMOTE_ACCESS_SHELL_PREFIX}?${query.toString()}`);
      return;
    }
    res.redirect(301, `/chats${query.toString() ? `?${query.toString()}` : ''}`);
  };

  app.use('/agents/:agentId/chats', handleChatRoutes);
  app.use('/sessions/:sessionId/chat', handleChatRoutes);

  // Serve static assets BEFORE mounting application routers so hashed bundles never hit API routes
  const screenshotDir = path.join(os.tmpdir(), 'aglit-ai-screenshots');
  app.use(
    '/screenshots',
    express.static(screenshotDir, {
      maxAge: '1h',
      setHeaders: (res: any) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET');
        res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
      },
    })
  );

  // Packaged runtimes should never proxy public remote-access pages to Vite,
  // even if NODE_ENV is unset in the launch context.
  const isDev = process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';
  const VITE_DEV_PORT = process.env.VITE_DESKTOP_APP_PORT || '5174';

  // Proxy remote chat pages to Vite dev server in development for rapid iteration
  if (isDev) {
    try {
      // Defer require so production bundle doesn’t need this dependency
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { createProxyMiddleware } = require('http-proxy-middleware');
      const proxyOptions = {
        target: `http://localhost:${VITE_DEV_PORT}`,
        changeOrigin: true,
        ws: true,
        logLevel: 'warn',
      };

      const shouldProxyToVite = (path: string): boolean => {
        const isViteRuntimeAssetPath =
          isViteDevRuntimeAssetPath(path) ||
          path === '/__vite_ping' ||
          path === '/vite.svg' ||
          path === '/favicon.ico';
        if (isViteRuntimeAssetPath) {
          return true;
        }

        if (
          !path.startsWith('/remote-access/') &&
          !path.startsWith('/devices') &&
          !path.startsWith('/workspaces') &&
          !path.startsWith('/chats')
        )
          return false;
        // Don't proxy API routes (handled by Express routers)
        if (path.startsWith('/remote-access/api')) return false;
        if (path.startsWith(REMOTE_ACCESS_API_PREFIX)) return false;
        // Don't proxy static assets - they're served by express.static from dist/assets
        if (path.startsWith('/chats/assets/')) return false;
        if (path.startsWith('/workspaces/assets/')) return false;
        if (path.startsWith('/remote-access/assets/')) return false;
        if (path.startsWith('/devices/assets/')) return false;
        return (
          path.startsWith(REMOTE_ACCESS_SHELL_PREFIX) ||
          path.startsWith('/devices') ||
          path.startsWith('/chats')
        );
      };

      const remoteChatProxy = createProxyMiddleware({
        ...proxyOptions,
        pathFilter: (pathname: string) => shouldProxyToVite(pathname),
      });

      app.use((req, res, next) => {
        const shouldProxyRuntimeAsset = isViteDevRuntimeAssetPath(req.path);
        if (shouldProxyRuntimeAsset) {
          return remoteChatProxy(req, res, next);
        }
        return next();
      });
      app.get('/__vite_ping', remoteChatProxy);
      app.get('/vite.svg', remoteChatProxy);
      app.get('/favicon.ico', remoteChatProxy);

      app.use((req, res, next) => {
        const acceptHeader = typeof req.headers?.accept === 'string' ? req.headers.accept : '';
        const contentTypeHeader =
          typeof req.headers?.['content-type'] === 'string' ? req.headers['content-type'] : '';
        const isChatApiIntent =
          req.path === '/chats/stream' ||
          req.path === '/chats/init' ||
          isRemoteAccessAuthPath(req.path) ||
          req.path === '/chats/active' ||
          req.path.startsWith('/chats/') ||
          req.method !== 'GET' ||
          acceptHeader.includes('application/json') ||
          acceptHeader.includes('text/event-stream') ||
          contentTypeHeader.includes('application/json');
        if (shouldProxyToVite(req.path) && !isChatApiIntent) {
          return remoteChatProxy(req, res, next);
        }
        return next();
      });
    } catch (error: any) {
      console.warn(
        '⚠️ [RemoteAccess] http-proxy-middleware not available; dev proxy for remote chat disabled.',
        error?.message || error
      );
    }
  }

  // Proxy agent session and provider invocation endpoints to main server for published chat agents
  // These endpoints are required before the unified router so API routes short-circuit correctly
  const remoteApiMiddlewares = [requireRemoteWorkerIdentity, requireApiKey] as const;

  const proxyRequestToMainServer = async (
    req: any,
    res: any,
    options: { targetPath?: string } = {}
  ) => {
    try {
      if (
        isReferenceScopedRemoteAccess(req) &&
        !String(req.path || '').startsWith('/workspaces/')
      ) {
        return rejectReferenceScopedAccess(res, 'non-package API routes');
      }
      const verifiedRemoteWorkerRequest = requireVerifiedRemoteWorkerRequest(req, res);
      if (!verifiedRemoteWorkerRequest.ok) {
        return;
      }
      const targetUrl = `${getMainServerUrl()}${options.targetPath ?? req.originalUrl}`;
      const headers = copyLoopbackAuthorizationHeaders(req.headers);
      if (typeof req.headers['content-type'] === 'string') {
        headers['Content-Type'] = req.headers['content-type'] as string;
      }

      const bodyAllowed = !['GET', 'HEAD'].includes(req.method);
      const body = bodyAllowed
        ? typeof req.body === 'string' || req.body instanceof Buffer
          ? req.body
          : req.body && Object.keys(req.body).length > 0
            ? JSON.stringify(req.body)
            : undefined
        : undefined;

      const response = await fetch(targetUrl, { method: req.method, headers, body });

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });

      if (response.status === 204 || req.method === 'HEAD') {
        res.end();
        return;
      }

      const contentType = response.headers.get('content-type');
      if (contentType?.includes('application/json')) {
        const payload = await response.json();
        res.json(payload);
      } else if (contentType?.startsWith('text/')) {
        const text = await response.text();
        res.send(text);
      } else {
        const buffer = await response.arrayBuffer();
        res.end(Buffer.from(buffer));
      }
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy request to main server:', error);
      res.status(502).json({
        error: 'proxy_error',
        message: error instanceof Error ? error.message : 'Failed to proxy request',
      });
    }
  };

  const getFirstHeaderValue = (value: unknown): string | null => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string' && entry.trim().length > 0) {
          return entry.trim();
        }
      }
    }
    return null;
  };

  const hasSignedAssetUrlQuery = (query: Record<string, unknown>): boolean => {
    const sig = query._sig;
    const nonce = query._nonce;
    const timestamp = query._ts;
    return (
      typeof sig === 'string' &&
      sig.trim().length > 0 &&
      typeof nonce === 'string' &&
      nonce.trim().length > 0 &&
      typeof timestamp === 'string' &&
      timestamp.trim().length > 0
    );
  };

  const buildSessionAssetProxyHeaders = (req: any): Record<string, string> => {
    const headers = copyLoopbackAuthorizationHeaders(req);
    const setIfPresent = (sourceName: string, targetName?: string) => {
      const value = getFirstHeaderValue(req.headers?.[sourceName]);
      if (value) {
        headers[targetName ?? sourceName] = value;
      }
    };

    // Preserve range semantics for streamed movie playback.
    setIfPresent('range', 'Range');
    setIfPresent('if-range', 'If-Range');
    setIfPresent('if-none-match', 'If-None-Match');
    setIfPresent('if-modified-since', 'If-Modified-Since');
    setIfPresent('accept', 'Accept');
    setIfPresent('accept-language', 'Accept-Language');
    setIfPresent('accept-encoding', 'Accept-Encoding');

    return headers;
  };

  const streamRawUpstreamResponse = async (
    req: any,
    res: any,
    upstreamResponse: globalThis.Response
  ): Promise<void> => {
    res.status(upstreamResponse.status);
    upstreamResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    if (
      upstreamResponse.status === 204 ||
      upstreamResponse.status === 304 ||
      req.method === 'HEAD'
    ) {
      res.end();
      return;
    }

    if (!upstreamResponse.body) {
      const fallbackBuffer = Buffer.from(await upstreamResponse.arrayBuffer());
      res.end(fallbackBuffer);
      return;
    }

    const reader = upstreamResponse.body.getReader();
    const cancelReader = () => {
      void reader.cancel().catch(() => undefined);
    };
    req.on('close', cancelReader);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value || value.byteLength === 0) {
          continue;
        }
        if (res.writableEnded || res.destroyed) {
          break;
        }
        res.write(Buffer.from(value));
      }
    } finally {
      req.off('close', cancelReader);
      if (!res.writableEnded) {
        res.end();
      }
    }
  };

  // Expose local chat routes so workspace-scoped remote handlers can self-proxy
  // without depending on a separate main desktop API process.
  app.use('/chats', createChatsRouter());

  app.post(
    `${REMOTE_ACCESS_API_PREFIX}/system/remote-desktop/realtime/publisher/orchestrate`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      const verifiedRemoteWorkerRequest = requireVerifiedRemoteWorkerRequest(req, res);
      if (!verifiedRemoteWorkerRequest.ok) {
        return;
      }
      const { orchestrateLocalPersistentPublisher } =
        await import('./services/remote/persistent-publisher-orchestrator');
      if (await orchestrateLocalPersistentPublisher(req.body)) {
        res.json({ success: true, mode: 'local' });
        return;
      }
      const { orchestrateElectronBridgePersistentPublisher } =
        await import('./services/remote/persistent-publisher-orchestrator');
      if (await orchestrateElectronBridgePersistentPublisher(req.body)) {
        res.json({ success: true, mode: 'electron-bridge' });
        return;
      }
      const supervisorPort = Number.parseInt(process.env.AGLIT_RUNTIME_SUPERVISOR_PORT || '', 10);
      if (!Number.isFinite(supervisorPort) || supervisorPort <= 0) {
        res.status(503).json({
          success: false,
          error: 'Persistent publisher supervisor unavailable',
        });
        return;
      }
      try {
        const response = await fetch(
          buildPersistentPublisherSupervisorUrl(
            process.env.AGLIT_RUNTIME_SUPERVISOR_HOST,
            supervisorPort
          ),
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(req.body),
          }
        );
        const payload = await response.json().catch(() => ({}));
        res.status(response.status).json(payload);
      } catch (error) {
        res.status(503).json({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  );

  // Proxy API requests needed by remote chat UI back to the main desktop API
  app.use('/api', async (req: any, res: any) => {
    if (req.method === 'OPTIONS') {
      res.status(200).end();
      return;
    }

    await proxyRequestToMainServer(req, res);
  });

  app.get(
    `${REMOTE_ACCESS_API_PREFIX}/system/user-settings`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      const search =
        typeof req.url === 'string' && req.url.includes('?')
          ? req.url.slice(req.url.indexOf('?'))
          : '';
      await proxyRequestToMainServer(req, res, {
        targetPath: `/api/system/user-settings${search}`,
      });
    }
  );

  app.put(
    `${REMOTE_ACCESS_API_PREFIX}/system/user-settings`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      const search =
        typeof req.url === 'string' && req.url.includes('?')
          ? req.url.slice(req.url.indexOf('?'))
          : '';
      await proxyRequestToMainServer(req, res, {
        targetPath: `/api/system/user-settings${search}`,
      });
    }
  );

  app.get(
    `${REMOTE_ACCESS_API_PREFIX}/system/user-settings/setup-status`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      const search =
        typeof req.url === 'string' && req.url.includes('?')
          ? req.url.slice(req.url.indexOf('?'))
          : '';
      await proxyRequestToMainServer(req, res, {
        targetPath: `/api/system/user-settings/setup-status${search}`,
      });
    }
  );

  // Encrypted notification image blobs fetched by mobile notification extensions.
  // These blobs are already E2E encrypted per device and are unlocked client-side only.
  app.get('/notification-assets/:assetId', encryptedNotificationAssetHandler);

  // Proxy root-level /session-assets requests (requires API key)
  app.use('/session-assets', requireApiKey, async (req: any, res: any) => {
    try {
      const agentId = req.resolvedAgent?.agentId;
      const rawPath = req.path || '/';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

      // Security: Block path traversal attempts
      if (normalizedPath.includes('..')) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Path traversal is not allowed',
        });
      }

      const segments = normalizedPath.split('/').filter(Boolean);
      const isDeviceLatestFrameRequest =
        req.method === 'GET' &&
        ((DEVICE_LATEST_FRAME_SEGMENTS.every((segment, index) => segments[index] === segment) &&
          segments.length === DEVICE_LATEST_FRAME_SEGMENTS.length) ||
          (DEVICE_LATEST_FRAME_SESSION_SEGMENTS.every(
            (segment, index) => segments[index] === segment
          ) &&
            segments.length === DEVICE_LATEST_FRAME_SESSION_SEGMENTS.length));

      if (isReferenceScopedRemoteAccess(req) && !isDeviceLatestFrameRequest) {
        return rejectReferenceScopedAccess(res, 'session assets');
      }

      if (isDeviceLatestFrameRequest) {
        try {
          const buffer = await captureLatestDeviceFrameCached();
          res.setHeader('Cache-Control', 'no-store, max-age=0');
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('X-Aglit-Device-Latest-Frame', 'live-capture');
          return res.status(200).end(buffer);
        } catch (error) {
          const fallbackFrame = await readPersistedLatestDeviceFrame();
          if (fallbackFrame) {
            res.setHeader('Cache-Control', 'no-store, max-age=0');
            res.setHeader('Content-Type', 'image/png');
            res.setHeader('X-Aglit-Device-Latest-Frame', 'persisted-after-capture-error');
            return res.status(200).end(fallbackFrame);
          }
          console.warn('[RemoteAccess] Failed to capture latest device thumbnail:', {
            error: error instanceof Error ? error.message : String(error),
          });

          const queryParams = new URLSearchParams();
          for (const [key, value] of Object.entries(req.query || {})) {
            if (Array.isArray(value)) {
              value.forEach(entry => queryParams.append(key, String(entry)));
            } else if (value !== undefined && value !== null) {
              queryParams.append(key, String(value));
            }
          }
          const targetUrl = buildLocalSessionAssetsTargetUrl(req, normalizedPath, queryParams);
          const response = await fetch(targetUrl, {
            method: req.method,
            headers: buildSessionAssetProxyHeaders(req),
          });
          if (response.ok || response.status === 304) {
            const buffer = Buffer.from(await response.arrayBuffer());
            res.status(response.status);
            response.headers.forEach((value, key) => {
              res.setHeader(key, value);
            });
            res.setHeader('Cache-Control', 'no-store, max-age=0');
            res.setHeader('X-Aglit-Device-Latest-Frame', 'persisted-fallback');
            return res.end(buffer);
          }
        }
      }

      const isCanonicalSessionAssetPath =
        segments.length >= 3 && segments[0] === 'sessions' && Boolean(segments[1]);
      const isLegacyAgentSessionAssetPath =
        Boolean(agentId) && segments.length >= 3 && segments[0] === agentId;

      if (!isCanonicalSessionAssetPath && !isLegacyAgentSessionAssetPath) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Agent ID mismatch for session asset request',
        });
      }

      let requestedSessionId: string | null = null;
      const requestedSessionIdSegment = segments[1] ?? '';
      try {
        requestedSessionId = decodeURIComponent(requestedSessionIdSegment).trim() || null;
      } catch {
        requestedSessionId = requestedSessionIdSegment.trim() || null;
      }

      if (!requestedSessionId) {
        return res.status(400).json({
          error: 'Bad Request',
          message: 'Session ID is required for session asset requests',
        });
      }

      const mapping = await getRemoteAccessService().getRemoteAccessMapping(agentId);
      const allowedSessionIds = new Set<string>();

      const addAllowedSessionId = (value: string | null) => {
        if (typeof value === 'string' && value.trim().length > 0) {
          allowedSessionIds.add(value.trim());
        }
      };

      const collectSnapshotSessionIds = (snapshot: any) => {
        if (!snapshot) {
          return;
        }

        addAllowedSessionId(extractSessionIdFromCandidate(snapshot.sessionId));
        addAllowedSessionId(extractSessionIdFromCandidate(snapshot.src));

        const metadata = snapshot.metadata;
        if (metadata && typeof metadata === 'object') {
          addAllowedSessionId(
            extractSessionIdFromCandidate(
              metadata.sessionId ?? metadata.session_id ?? metadata['session-id']
            )
          );

          const metadataCandidates: Array<unknown> = [
            metadata.sessionAssetUri,
            metadata.sessionAssetURL,
            metadata.screenshotPath,
            metadata.hostScreenshotPath,
            metadata.fileUri,
            metadata.capturePath,
          ];

          metadataCandidates.forEach(candidate => {
            const sessionId = extractSessionIdFromCandidate(candidate);
            if (sessionId) {
              addAllowedSessionId(sessionId);
            }
          });
        }
      };

      const collectFromCollection = (collection: unknown) => {
        if (!collection) {
          return;
        }
        if (Array.isArray(collection)) {
          collection.forEach(collectSnapshotSessionIds);
          return;
        }
        if (typeof collection === 'object') {
          Object.values(collection as Record<string, unknown>).forEach(entry => {
            collectFromCollection(entry);
          });
        }
      };

      collectFromCollection(mapping?.browserSnapshotsBySession);
      collectFromCollection(mapping?.terminalSnapshotsBySession);

      const normalizeSessionAssetPath = (value: unknown): string | null => {
        if (typeof value !== 'string' || !value.trim().startsWith('/session-assets/')) {
          return null;
        }
        try {
          return value
            .trim()
            .split('?')[0]
            .split('/')
            .filter(Boolean)
            .map(segment => decodeURIComponent(segment))
            .join('/');
        } catch {
          return null;
        }
      };
      const requestedAssetPath = normalizeSessionAssetPath(`/session-assets${normalizedPath}`);
      const authorizedTaskImagePaths = new Set<string>();
      const workspaceId =
        typeof req.aglitAccess?.workspaceId === 'string' && req.aglitAccess.workspaceId.trim()
          ? req.aglitAccess.workspaceId.trim()
          : undefined;
      const taskService = container.resolve(TaskService);
      const tasks = await taskService.listTasks({
        ...(workspaceId ? { workspaceId, defaultWorkspaceId: workspaceId } : {}),
        includeLatestRuns: false,
        includeFastRunState: false,
      });
      for (const task of tasks) {
        for (const attachment of task.imageAttachments ?? []) {
          if (attachment.agentId !== agentId) continue;
          const normalizedAttachmentPath = normalizeSessionAssetPath(attachment.imageAssetUri);
          if (normalizedAttachmentPath) {
            authorizedTaskImagePaths.add(normalizedAttachmentPath);
          }
        }
      }
      const isAuthorizedTaskImage =
        requestedAssetPath !== null && authorizedTaskImagePaths.has(requestedAssetPath);
      const isDedicatedTaskImagePath = segments.slice(2).includes('task-images');

      if (
        (!isAuthorizedTaskImage && isDedicatedTaskImagePath) ||
        (!isAuthorizedTaskImage &&
          allowedSessionIds.size > 0 &&
          !allowedSessionIds.has(requestedSessionId))
      ) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Requested session asset is not available for this remote chat session',
        });
      }

      const queryParams = new URLSearchParams();
      for (const [key, value] of Object.entries(req.query || {})) {
        if (Array.isArray(value)) {
          value.forEach(entry => queryParams.append(key, String(entry)));
        } else if (value !== undefined && value !== null) {
          queryParams.append(key, String(value));
        }
      }

      const targetUrl = buildLocalSessionAssetsTargetUrl(req, normalizedPath, queryParams);
      const query = (req.query ?? {}) as Record<string, unknown>;
      const hasUrlSignature = hasSignedAssetUrlQuery(query);
      const response = await fetch(targetUrl, {
        method: req.method,
        headers: buildSessionAssetProxyHeaders(req),
      });

      if (!response.ok && response.status !== 304) {
        const errorBody = await response.text();
        return res.status(response.status).json({
          error: 'asset_proxy_error',
          message: errorBody || `Upstream error ${response.status}`,
        });
      }

      const remoteReq = req as RemoteAccessRequest;
      const shouldReturnRawAsset = hasUrlSignature;

      if (shouldReturnRawAsset) {
        await streamRawUpstreamResponse(req, res, response);
        return;
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (remoteReq.encryptionKey && !shouldReturnRawAsset) {
        const remoteSessionService = container.resolve(RemoteSessionService);
        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        const cacheControl = response.headers.get('cache-control') || 'private, max-age=60';
        const filename = segments.length > 0 ? segments[segments.length - 1] : 'asset.bin';
        const envelope = remoteSessionService.encryptBinaryPayload(
          remoteReq.encryptionKey,
          buffer,
          {
            contentType,
            cacheControl,
            filename,
          }
        );
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('X-Aglit-Encrypted', '1');
        ensureExposedHeaders(res, ['X-Aglit-Encrypted']);
        return res.status(response.status).json(envelope);
      }

      res.status(response.status);
      response.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      res.end(buffer);
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy session asset request:', error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy session asset request',
      });
    }
  });

  const sessionAssetsHandler = async (req: any, res: any) => {
    try {
      const rawPath = req.path || '/';
      const normalizedPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      if (normalizedPath.includes('..')) {
        return res.status(403).json({
          error: 'Forbidden',
          message: 'Path traversal is not allowed',
        });
      }

      const context = resolveLoopbackHostRemoteContext(req);
      if (!context) {
        return res.status(401).json({
          error: 'Unauthorized',
          message: 'Loopback host remote context is unavailable',
        });
      }

      const targetUrl = buildLoopbackWorkspaceProxyUrl(
        context,
        `${REMOTE_ACCESS_API_PREFIX}/session-assets${normalizedPath}`
      );
      const response = await fetch(targetUrl, {
        method: req.method,
        headers: {
          Accept: String(req.headers?.accept || '*/*'),
          ...(context.apiKey ? { 'X-Api-Key': context.apiKey } : {}),
          ...(typeof req.headers?.cookie === 'string' && req.headers.cookie.trim().length > 0
            ? { cookie: req.headers.cookie }
            : {}),
        },
      });

      if (!response.ok && response.status !== 304) {
        const errorBody = await response.text();
        return res.status(response.status).send(errorBody);
      }

      const buffer = Buffer.from(await response.arrayBuffer());
      res.status(response.status);
      response.headers.forEach((value, key) => {
        if (
          key.toLowerCase() === 'transfer-encoding' ||
          key.toLowerCase() === 'content-encoding' ||
          key.toLowerCase() === 'content-length'
        ) {
          return;
        }
        res.setHeader(key, value);
      });
      res.end(buffer);
      return;
    } catch (error) {
      console.error('❌ [RemoteAccess] Failed to proxy session asset request:', error);
      res.status(500).json({
        error: 'Proxy Error',
        message: error instanceof Error ? error.message : 'Failed to proxy session asset request',
      });
    }
  };
  app.use(LOOPBACK_SESSION_ASSETS_PROXY_PREFIX, requireLoopbackHost, sessionAssetsHandler);

  const handleToolApproval = async (
    req: any,
    res: any,
    action: 'approve' | 'reject' | 'approve_all'
  ) => {
    const { toolExecutionId } = req.params;
    if (action !== 'approve_all' && !toolExecutionId) {
      return res.status(400).json({
        error: 'Bad Request',
        message: 'Tool execution ID is required',
      });
    }

    const targetAgentId =
      typeof req.body?.agentId === 'string' && req.body.agentId.trim().length > 0
        ? req.body.agentId.trim()
        : undefined;
    const targetSessionId =
      typeof req.body?.targetSessionId === 'string' && req.body.targetSessionId.trim().length > 0
        ? req.body.targetSessionId.trim()
        : typeof req.body?.sessionId === 'string' && req.body.sessionId.trim().length > 0
          ? req.body.sessionId.trim()
          : undefined;

    if (!targetAgentId) {
      return res.status(400).json({
        success: false,
        error: 'Agent ID is required for tool approval decisions',
      });
    }

    try {
      // The remote HTTP server stays alive across service HMR. String tokens point at the
      // replacement bootstrap graph; class constructor tokens can silently auto-construct a
      // detached AgentManagementService with no PausedToolService and strand approvals.
      const pausedToolService = container.resolve<PausedToolService>('PausedToolService');
      const agentManagementService =
        container.resolve<AgentManagementService>('AgentManagementService');
      await pausedToolService.ensureStorageLoaded();

      const buildFallbackToolInfo = (entry: {
        toolName: string;
        arguments: Record<string, any>;
        sessionId?: string;
        presentation?: { resolvedToolId?: string | null } | null;
      }) => {
        const sessionId = entry.sessionId ?? targetSessionId;
        if (!sessionId) {
          throw new Error(`Missing sessionId for ${action} ${toolExecutionId ?? 'approval batch'}`);
        }
        return {
          toolName: entry.presentation?.resolvedToolId || entry.toolName,
          arguments: entry.arguments,
          sessionId,
        };
      };

      if (action === 'approve_all') {
        if (!targetSessionId) {
          return res.status(400).json({
            success: false,
            error: 'Session ID is required to approve all pending tools',
          });
        }

        const approvedTools: string[] = [];
        const errors: string[] = [];
        const attemptedApprovalIds = new Set<string>();
        const MAX_APPROVE_ALL_PASSES = 6;

        for (let pass = 0; pass < MAX_APPROVE_ALL_PASSES; pass += 1) {
          const pendingBatch = pausedToolService
            .listPendingApprovalsForSession(targetSessionId)
            .filter(entry => entry.status === 'pending' && !attemptedApprovalIds.has(entry.id));
          if (pendingBatch.length === 0) {
            break;
          }
          for (const approval of pendingBatch) {
            attemptedApprovalIds.add(approval.id);
            try {
              await agentManagementService.approvePendingTool(
                approval.agentId,
                approval.id,
                buildFallbackToolInfo(approval)
              );
              approvedTools.push(approval.presentation.displayName || approval.toolName);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              if (message.toLowerCase().includes('not found')) {
                continue;
              }
              errors.push(`${approval.presentation.displayName || approval.toolName}: ${message}`);
            }
          }
        }

        const remainingPendingCount =
          pausedToolService.listPendingApprovalsForSession(targetSessionId).length;
        return res.status(200).json({
          success: true,
          result: {
            action: 'approve_all',
            success: errors.length === 0,
            approvedCount: approvedTools.length,
            remainingPendingCount,
            approvedTools,
            ...(errors.length > 0 ? { errors } : {}),
          },
        });
      }

      let pendingEntry = pausedToolService.getPendingApproval(String(toolExecutionId)) ?? null;
      if (!pendingEntry) {
        pendingEntry =
          (await pausedToolService.rehydratePendingApproval(String(toolExecutionId), {
            ...(targetSessionId ? { sessionId: targetSessionId } : {}),
          })) ?? null;
      }

      if (!pendingEntry) {
        return res.status(200).json({
          success: true,
          result: {
            action,
            success: true,
            alreadyResolved: true,
            toolExecutionId: String(toolExecutionId),
            message: `Tool execution ID "${toolExecutionId}" is already resolved; no pending approval remains.`,
          },
        });
      }

      if (pendingEntry.agentId !== targetAgentId) {
        return res.status(403).json({
          success: false,
          error: 'Pending approval does not belong to the requested agent scope',
        });
      }

      if (action === 'approve') {
        await agentManagementService.approvePendingTool(
          pendingEntry.agentId,
          pendingEntry.id,
          buildFallbackToolInfo(pendingEntry),
          typeof req.body?.manualActionId === 'string' && req.body.manualActionId.trim().length > 0
            ? req.body.manualActionId.trim()
            : undefined
        );
        return res.status(200).json({
          success: true,
          result: {
            action: 'approve',
            success: true,
            toolExecutionId: pendingEntry.id,
            toolName: pendingEntry.presentation.displayName || pendingEntry.toolName,
            message: `Approved tool: ${pendingEntry.presentation.displayName || pendingEntry.toolName}`,
          },
        });
      }

      await agentManagementService.rejectPendingTool(
        pendingEntry.agentId,
        pendingEntry.id,
        typeof req.body?.reason === 'string' ? req.body.reason : undefined,
        {
          fallbackToolInfo: buildFallbackToolInfo(pendingEntry),
        }
      );
      return res.status(200).json({
        success: true,
        result: {
          action: 'reject',
          success: true,
          toolExecutionId: pendingEntry.id,
          toolName: pendingEntry.presentation.displayName || pendingEntry.toolName,
          ...(typeof req.body?.reason === 'string' ? { reason: req.body.reason } : {}),
        },
      });
    } catch (error) {
      console.error(`❌ [RemoteAccess] Tool ${action} error:`, error);
      res.status(500).json({
        error: 'Tool Execution Error',
        message: error instanceof Error ? error.message : `Failed to ${action} tool`,
      });
    }
  };

  app.post(
    `${REMOTE_ACCESS_API_PREFIX}/tools/approval/:toolExecutionId/approve`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      await handleToolApproval(req, res, 'approve');
    }
  );
  app.post(
    `${REMOTE_ACCESS_API_PREFIX}/tools/approval/:toolExecutionId/reject`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      await handleToolApproval(req, res, 'reject');
    }
  );
  app.post(
    `${REMOTE_ACCESS_API_PREFIX}/tools/approval/approve-all`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      await handleToolApproval(req, res, 'approve_all');
    }
  );

  // Proxy tool execution for live stream interact mode (file editing, terminal typing, etc.)
  //
  // Auth differs by access type:
  // - Public chat: requireApiKey middleware (API key or public access)
  // - Canonical remote chat: requireApiKey middleware
  //
  // Route pattern:
  // - /agents/:agentId/tools/execute - explicit agent ID (validated against subdomain)

  // NOTE: /agents/:agentId/tools/execute is now handled through the unified remote-access router
  // and the shared remote-access API forwarding path.

  // Proxy agent-mode (auto-approve) toggle to main server
  app.patch(
    `${REMOTE_ACCESS_API_PREFIX}/chats/:sessionId/agent-mode`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      const { sessionId } = req.params;
      const agentId = req.query?.agentId || req.body?.agentId;

      if (!sessionId || !agentId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId and agentId are required',
        });
      }

      const targetPath = `/chats/${encodeURIComponent(sessionId as string)}/agent-mode?agentId=${encodeURIComponent(agentId as string)}`;

      try {
        const url = `${getMainServerUrl()}${targetPath}`;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        };

        const response = await fetch(url, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(req.body ?? {}),
        });

        const data = await response.json();
        res.status(response.status).json(data);
      } catch (error) {
        console.error('❌ [RemoteAccess] Agent-mode proxy error:', error);
        res.status(500).json({
          success: false,
          error: error instanceof Error ? error.message : 'Failed to update autopilot',
        });
      }
    }
  );

  // Proxy session hydration endpoint with agent context.
  app.get(
    `${REMOTE_ACCESS_API_PREFIX}/remote-session/:sessionId`,
    ...remoteApiMiddlewares,
    async (req: any, res: any) => {
      const agentId = req.resolvedAgent?.agentId;
      const { sessionId } = req.params;

      if (!agentId || !sessionId) {
        return res.status(400).json({
          success: false,
          error: 'agentId and sessionId are required',
        });
      }

      const targetPath = `/chats/${encodeURIComponent(sessionId as string)}?agentId=${encodeURIComponent(
        agentId
      )}`;

      try {
        const url = `${getMainServerUrl()}${targetPath}`;
        const headers: Record<string, string> = {
          ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
          ...(req.headers['x-api-key'] ? { 'x-api-key': req.headers['x-api-key'] as string } : {}),
          Accept: 'application/json',
        };

        const response = await fetch(url, {
          method: 'GET',
          headers,
        });

        const contentType = response.headers.get('content-type');
        response.headers.forEach((value, key) => {
          res.setHeader(key, value);
        });

        res.status(response.status);

        if (contentType?.includes('application/json')) {
          const data = await response.json();
          res.json(data);
        } else {
          const text = await response.text();
          res.send(text);
        }
      } catch (error) {
        console.error('❌ [RemoteAccess] Session hydration proxy error:', error);
        res.status(500).json({
          success: false,
          error:
            error instanceof Error ? error.message : 'Failed to proxy session hydration request',
        });
      }
    }
  );

  // Mount the MCP router at the root
  const mcpRouter = createRemoteAccessMcpRouter();
  app.use('/', mcpRouter);

  // Add robots.txt endpoint for subdomain privacy
  app.get('/robots.txt', (req: any, res: any) => {
    const host = req.get('Host') || '';
    const hostWithoutPort = host.split(':')[0];

    // Only allow indexing on aglit.ai domain, block all others (including tunnels)
    if (!hostWithoutPort.endsWith('.aglit.ai') && hostWithoutPort !== 'aglit.ai') {
      res.type('text/plain');
      res.send('User-agent: *\nDisallow: /');
    } else {
      res.type('text/plain');
      res.send('User-agent: *\nAllow: /');
    }
  });

  // Health check endpoint
  app.get('/health', sendRemoteAccessHealth);

  app.use(
    '/',
    express.static(distDir, {
      maxAge: '1h',
      setHeaders: (res: any) => {
        res.set('Access-Control-Allow-Origin', '*');
        res.set('Access-Control-Allow-Methods', 'GET');
        res.set('Access-Control-Allow-Headers', REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE);
      },
      index: false,
    })
  );

  const sendDesktopAppIndex = (res: any, options?: { injectApiBaseUrl?: string | null }): void => {
    const currentDistDir = resolveDesktopDistDir();
    const indexPath = path.join(currentDistDir, 'index.html');
    if (!fs.existsSync(indexPath)) {
      res.status(404).send('Application bundle not found');
      return;
    }
    if (!options?.injectApiBaseUrl) {
      res.sendFile(indexPath);
      return;
    }

    let html = fs.readFileSync(indexPath, 'utf8');
    const injectedScript = `<script>window.__API_BASE_URL__=${JSON.stringify(options.injectApiBaseUrl)};</script>`;
    if (html.includes('</head>')) {
      html = html.replace('</head>', `${injectedScript}</head>`);
    } else {
      html = `${injectedScript}${html}`;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  };

  // Validate that all registered routes are documented in the OpenAPI schema
  // This fails at startup if there are undocumented routes
  try {
    validateRuntimeApiRoutes(workspaceRuntimeApiRouter, 'remote', {
      onlyPathPrefixes: workspaceRoutePrefixes,
    });
    validateRuntimeApiRoutes(workspaceRuntimeApiRouter, 'remote', {
      skipPathPrefixes: workspaceRoutePrefixes,
    });
  } catch (error) {
    // In production, fail hard. In development, log a warning.
    const isDev = process.env.NODE_ENV !== 'production' && process.env.AGLIT_IS_PACKAGED !== '1';
    if (isDev) {
      console.warn('⚠️ [RemoteAccess] Route validation warning (dev mode):');
      console.warn(error instanceof Error ? error.message : error);
    } else {
      throw error;
    }
  }

  // 404 handler for unknown routes
  app.use((req, res) => {
    res.status(404).json({
      error: 'Not Found',
      message: 'This endpoint is not available on the remote access server',
      path: req.path,
    });
  });

  return app;
}

/**
 * Start the remote access server
 * The Cloudflare tunnel points directly to this server.
 */
export async function startRemoteAccessServer(config: RemoteAccessServerConfig = {}): Promise<any> {
  const port = config.port || parseInt(process.env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  // Keep startup permissions minimal by defaulting to loopback.
  // Override with REMOTE_ACCESS_HOST=0.0.0.0 only when LAN binding is explicitly required.
  const host = config.host || process.env.REMOTE_ACCESS_HOST || '127.0.0.1';

  let remoteAccessSvc: RemoteAccessService | null = null;
  let sessionsService: ChatHistoryService | null = null;
  try {
    remoteAccessSvc = container.resolve<RemoteAccessService>('RemoteAccessService');
  } catch {
    remoteAccessSvc = null;
  }
  try {
    sessionsService = container.resolve(ChatHistoryService);
  } catch {
    sessionsService = null;
  }
  setChatHistoryServiceInstance(sessionsService);

  remoteAccessSvc?.markRemoteGatewayReady('initializing');

  const app = createRemoteAccessServer(config);

  return new Promise<any>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      configureRemoteAccessServerTimeouts(server);

      // Set up WebSocket server for voice streaming
      const wss = new WebSocketServer({ noServer: true });
      voiceWebSocketService.initialize(wss);

      // Handle WebSocket upgrade requests
      server.on('upgrade', async (request, socket, head) => {
        const url = new URL(request.url || '', `http://${request.headers.host}`);
        const pathname = url.pathname;

        // Voice WebSocket endpoint
        if (
          pathname === '/voice/ws' ||
          pathname.startsWith(REMOTE_ACCESS_API_PREFIX + '/voice/ws')
        ) {
          // For remote access paths, validate the remote session token
          const isRemotePath = pathname.startsWith('/remote-access/');
          if (isRemotePath) {
            // Check header first (from worker proxy), then query params (direct connection in local dev)
            const remoteSessionToken =
              (request.headers['x-aglit-remote-session'] as string | undefined)?.trim() ||
              url.searchParams.get('session')?.trim() ||
              '';
            const signature = url.searchParams.get('_sig')?.trim();
            const nonce = url.searchParams.get('_nonce')?.trim();
            const timestamp = url.searchParams.get('_ts')?.trim();
            const hasSignature = Boolean(signature && nonce && timestamp);
            const e2eEnabled = url.searchParams.get('e2e') === '1';

            // Validate the session token (or fall back to device fingerprint + URL signature)
            try {
              const remoteSessionService = container.resolve(RemoteSessionService);
              // Get user email from headers (forwarded by worker) or query param (local dev WebSocket)
              const userEmail =
                (request.headers['x-aglit-user-email'] as string | undefined)?.trim() ||
                url.searchParams.get('email')?.trim() ||
                'websocket-session@local.invalid';
              const clientInstanceId =
                (request.headers['x-aglit-client-instance'] as string | undefined)?.trim() ||
                url.searchParams.get('clientInstanceId')?.trim() ||
                undefined;
              const userAgent = (request.headers['user-agent'] as string | undefined)?.trim();

              let session: RemoteClientSession | null = null;
              let tokenReason: string | undefined;

              if (remoteSessionToken) {
                const tokenResult = await remoteSessionService.validateSessionToken({
                  sessionToken: remoteSessionToken,
                  userEmail,
                });
                session = tokenResult.session;
                tokenReason = tokenResult.reason;
              }

              if (!session) {
                if (hasSignature && signature && nonce && timestamp) {
                  const deviceResult = await remoteSessionService.findActiveSessionForDevice({
                    userEmail,
                    userAgent,
                    clientInstanceId,
                    ipAddress: request.socket?.remoteAddress,
                  });

                  if (deviceResult.session) {
                    const verification = await remoteSessionService.verifyUrlSignature(
                      deviceResult.session.sessionId,
                      pathname,
                      nonce,
                      timestamp,
                      signature
                    );
                    if (verification.valid) {
                      session = deviceResult.session;
                    } else {
                      console.warn(
                        `🚫 [VoiceWS] Invalid device signature for ${pathname} (${verification.reason})`
                      );
                    }
                  }
                }
              }

              if (!session) {
                const reason = tokenReason ?? 'missing_session';
                console.warn(
                  `🚫 [VoiceWS] Rejecting WebSocket: invalid remote session (${reason}) for ${pathname}`
                );
                socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
                socket.destroy();
                return;
              }

              logRemoteAccessInfo(`🎤 [VoiceWS] Remote session auth`, {
                userEmail,
                hasToken: Boolean(remoteSessionToken),
                hasSignature,
                clientInstanceId: clientInstanceId ? clientInstanceId.slice(0, 8) : null,
                sessionId: session.sessionId.slice(0, 8),
                e2eEnabled,
              });

              // Check if E2E encryption is requested
              if (e2eEnabled && session.sessionId) {
                try {
                  const { key } = await remoteSessionService.getEncryptionContext(
                    session.sessionId
                  );
                  // Attach the encryption key to the request for the voice service to use
                  (request as any).__e2eEncryptionKey = key;
                  logRemoteAccessInfo(
                    `🔐 [VoiceWS] Attached encryption key for session ${session.sessionId.slice(0, 8)}`
                  );
                } catch {
                  // Continue without E2E - the voice service will handle missing key
                  console.warn(
                    `⚠️ [VoiceWS] Failed to derive encryption key for session ${session.sessionId.slice(0, 8)}`
                  );
                }
              }
            } catch (error) {
              console.error(`❌ [VoiceWS] Session validation error:`, error);
              socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
              socket.destroy();
              return;
            }
          }

          wss.handleUpgrade(request, socket, head, ws => {
            wss.emit('connection', ws, request);
          });
        } else {
          // Not a recognized WebSocket endpoint
          socket.destroy();
        }
      });

      remoteAccessSvc?.markRemoteGatewayReady('ready');
      resolve(server);
    });

    server.on('error', error => {
      console.error(`❌ Remote Access Server failed to start:`, error);
      reject(error);
    });
  });
}
