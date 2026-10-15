#!/usr/bin/env -S npx ts-node
/**
 * Meridian AI Desktop App Custom Tool
 *
 * Provides automation for the Meridian AI desktop app.
 * Actions:
 * - view: View the app UI and capture a screenshot
 * - open: Open the Meridian AI app
 * - ask_meridian: Ask Meridian a question and return a screenshot plus the AI's reply
 * - send_message: Lower-level send action that uses the same reply flow
 * - get_chat_history: Get the full chat history from the current session
 * - export_csv: Export the current sheet/data as CSV (with formulas)
 * - click: Click at explicit coordinates
 * - type: Type text into the app
 *
 * The ask_meridian path is the primary simple contract: message in, screenshot plus reply out.
 * Use replyTimeoutMs to adjust how long reply collection waits before timing out.
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolveToolInput } from './shared/args';
import {
  runTool,
  sleep,
  unwrapToolResult,
  readToolResultPath,
  readToolResultString,
} from './shared/runtime';
import { runViewAction } from './actions/view';
import { runOpenAction } from './actions/open';
import { runAskMeridianAction } from './actions/ask-meridian';
import { runSendMessageAction } from './actions/send-message';
import { runClickAction } from './actions/click';
import { runTypeAction } from './actions/type';
import { runExportCsvAction } from './actions/export-csv';
import { runGetChatHistoryAction } from './actions/get-chat-history';
import { runNewWindowAction } from './actions/new-window';
import {
  captureMeridianProofWithDesktopFallback as captureMeridianProofWithDesktopFallbackHelper,
  describeMeridianProofSource as describeMeridianProofSourceHelper,
} from './proof';
import { resolveWindowRelativeMeridianPoint } from './coordinates';

type MeridianAppAction =
  | 'view'
  | 'open'
  | 'new_window'
  | 'ask_meridian'
  | 'send_message'
  | 'click'
  | 'type'
  | 'export_csv'
  | 'get_chat_history';

type MeridianAppInput = {
  action: MeridianAppAction;
  message?: string;
  x?: number;
  y?: number;
  text?: string;
  submit?: boolean;
  windowId?: string;
  waitMs?: number;
  waitForReply?: boolean; // Wait for AI reply after sending message
  replyTimeoutMs?: number; // Max time to wait for reply (default 30s)
  includeFormulas?: boolean; // Include formulas in CSV export
};

type WindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type AppWindowEntry = {
  windowId?: string;
  title?: string;
  windowTitle?: string;
  bounds?: unknown;
  vision?: unknown;
};

type RankedWindowEntry = {
  window: AppWindowEntry;
  area: number;
  numericWindowId: number;
  hasTitle: boolean;
};

const MIN_ACTIONABLE_WINDOW_WIDTH = 300;
const MIN_ACTIONABLE_WINDOW_HEIGHT = 200;
const MIN_ACTIONABLE_WINDOW_AREA = MIN_ACTIONABLE_WINDOW_WIDTH * MIN_ACTIONABLE_WINDOW_HEIGHT;

type ScreenshotSize = {
  width: number;
  height: number;
};

type ViewResult = {
  windowId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
};

type DesktopWindowCapture = {
  windowId?: string;
  title?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
};

type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  timestamp?: string;
};

type BrowserFrameRef = {
  sessionAssetUri?: string;
  localPath?: string;
};

type MeridianBrowserSession = {
  windowId: string;
  browserSessionId?: string;
  tabId?: number;
  browserTargetWindowId?: string;
  initialFrame?: BrowserFrameRef;
};

type ListedBrowserSession = {
  sessionId?: string;
  windowId?: string;
  title?: string;
  currentUrl?: string;
  runtime?: string;
};

type MeridianBrowserSessionMatch = ListedBrowserSession & {
  tabId?: number;
};

const extractBrowserSessionId = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const metaSessionId =
    record._meta && typeof record._meta === 'object'
      ? parseString((record._meta as Record<string, unknown>).sessionId)
      : undefined;
  if (metaSessionId) {
    return metaSessionId;
  }
  const directSessionId = parseString(record.sessionId);
  if (directSessionId) {
    return directSessionId;
  }
  const content = Array.isArray(record.content) ? record.content : [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const text = parseString((item as Record<string, unknown>).text);
    if (!text) continue;
    const match = text.match(/"sessionId"\s*:\s*"([^"]+)"/);
    if (match?.[1]) {
      return match[1];
    }
  }
  return undefined;
};

type MeridianComposerTarget = {
  frameUrlIncludes: string;
  textareaSelector: string;
  submitButtonSelector?: string;
  composerValue: string;
  pageText: string;
  title?: string;
  href?: string;
  clickPoint?: { x: number; y: number };
};

type MeridianReplySnapshot = {
  reply: string;
  pageText: string;
  title?: string;
  href?: string;
};

type ElectronAutomationConfig = {
  port: number;
  host?: string;
};

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> => {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
};

const isWindowCaptureFailure = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  return (
    normalized.includes('failed to capture window screenshots') ||
    normalized.includes('denied screen recording access') ||
    normalized.includes('declined tccs') ||
    normalized.includes('screen recording access')
  );
};

const readMeridianChatHistory = async (session: MeridianBrowserSession): Promise<ChatMessage[]> => {
  const result = await executeMeridianBrowserScript<{ messages?: ChatMessage[] }>(
    session,
    `(() => {
      const normalize = value =>
        String(value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\r/g, '')
          .trim();
      const isVisibleElement = element => {
        if (!(element instanceof HTMLElement)) return false;
        if (element.getAttribute('aria-hidden') === 'true') return false;
        const style = window.getComputedStyle(element);
        if (!style || style.display === 'none' || style.visibility === 'hidden') {
          return false;
        }
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const extractText = container => {
        const selectors = ['.message-text', '.meridian-streamdown', 'p'];
        const parts = [];
        for (const selector of selectors) {
          for (const element of container.querySelectorAll(selector)) {
            if (!isVisibleElement(element)) continue;
            const text = normalize(element.innerText || element.textContent || '');
            if (text) {
              parts.push(text);
            }
          }
        }
        if (parts.length > 0) {
          return normalize(parts.join('\\n'));
        }
        return normalize(container.innerText || container.textContent || '');
      };
      const inferRole = container => {
        const className = String(container.className || '').toLowerCase();
        const dataRole =
          String(container.getAttribute('data-role') || '') ||
          String(container.getAttribute('data-message-role') || '');
        const normalizedRole = String(dataRole).toLowerCase();
        if (
          className.includes('assistant') ||
          normalizedRole.includes('assistant') ||
          normalizedRole === 'ai'
        ) {
          return 'assistant';
        }
        if (className.includes('user') || normalizedRole.includes('user')) {
          return 'user';
        }
        return null;
      };
      const containers = Array.from(document.querySelectorAll('.message-item, .message-container'));
      const messages = [];
      for (const container of containers) {
        if (!(container instanceof HTMLElement) || !isVisibleElement(container)) continue;
        const role = inferRole(container);
        if (role !== 'assistant' && role !== 'user') continue;
        const content = extractText(container);
        if (!content) continue;
        messages.push({ role, content });
      }
      return { messages };
    })()`,
    'Read Meridian chat history from the copilot frame',
    undefined,
    { frameUrlIncludes: 'copilot.meridian.ai' }
  );

  return Array.isArray(result?.messages)
    ? result.messages
        .map(message => {
          if (!message || typeof message !== 'object') {
            return null;
          }
          const role = (message as { role?: unknown }).role;
          const content = parseString((message as { content?: unknown }).content);
          if ((role !== 'assistant' && role !== 'user') || !content) {
            return null;
          }
          return {
            role,
            content,
          } as ChatMessage;
        })
        .filter((message): message is ChatMessage => Boolean(message))
    : [];
};

const readMeridianAssistantMessages = async (session: MeridianBrowserSession): Promise<string[]> =>
  (await readMeridianChatHistory(session))
    .filter(message => message.role === 'assistant')
    .map(message => message.content);

type ToolEvidence = {
  beforeSessionAssetUri?: string;
  afterSessionAssetUri?: string;
  beforeLocalPath?: string;
  afterLocalPath?: string;
};

type MeridianAppOutput = {
  success: boolean;
  action: string;
  appId: string;
  windowId?: string;
  previousWindowId?: string;
  browserSessionId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
  sentMessage?: string;
  aiReply?: string; // The AI's response to the sent message
  chatHistory?: ChatMessage[]; // Full chat history
  clickedAt?: { x: number; y: number };
  typedText?: string;
  csvData?: string; // Exported CSV data
  csvPath?: string; // Path where CSV was saved
  evidence?: ToolEvidence;
  error?: string;
};

const MERIDIAN_APP_NAME = 'Meridian';
const MERIDIAN_PRIMARY_APP_ID = 'com.meridian.desktop';
const MERIDIAN_STAGING_APP_ID = 'com.meridian.desktop.staging';
const MERIDIAN_APP_IDS = [MERIDIAN_PRIMARY_APP_ID, MERIDIAN_STAGING_APP_ID] as const;
const meridianAppIdCache = new Map<string, string>();
let lastResolvedMeridianAppId = MERIDIAN_PRIMARY_APP_ID;

const DEFAULT_WAIT_MS = 500;
const MAX_WAIT_MS = 10000;
const DEFAULT_DOWNLOADS_DIR = path.join(os.homedir(), 'Downloads');
const DEFAULT_APP_PATH = '/Applications/Meridian.app';

const normalizeElectronAutomationAppId = (value: string): string =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'default';

const resolveToolUserHomeDir = (): string => {
  const envHome = parseString(process.env.HOME);
  if (envHome && !envHome.includes('/Library/Application Support/Aglit AI/tools/')) {
    return envHome;
  }
  const envUser = parseString(process.env.USER);
  if (envUser && process.platform === 'darwin') {
    return path.join('/Users', envUser);
  }
  return os.homedir();
};

const resolveAglitUserDataPath = (): string => {
  const override = parseString(process.env.AGLIT_USER_DATA_PATH);
  if (override) {
    if (override === '~') {
      return resolveToolUserHomeDir();
    }
    if (override.startsWith('~/')) {
      return path.join(resolveToolUserHomeDir(), override.slice(2));
    }
    return override;
  }
  return path.join(resolveToolUserHomeDir(), 'Library', 'Application Support', 'Aglit AI');
};

const getElectronAutomationConfigPath = (appId: string): string =>
  path.join(
    resolveAglitUserDataPath(),
    'self-automation',
    `${normalizeElectronAutomationAppId(appId)}.json`
  );

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseTabId = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }
  return undefined;
};

const resolveDebuggerTabTarget = (tab: Record<string, unknown> | null): number | undefined => {
  if (!tab) {
    return undefined;
  }
  const explicitTabId = parseTabId(tab.tabId);
  if (explicitTabId !== undefined) {
    return explicitTabId;
  }
  // Electron automation sessions can expose only a zero-based page index.
  return parseTabId(tab.index);
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const normalizeComposerText = (value: string | undefined): string =>
  String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .trim();

const composerMatchesMessage = (
  actual: string | undefined,
  expected: string | undefined
): boolean => normalizeComposerText(actual) === normalizeComposerText(expected);

const getBrowserTargetArgs = (
  session: MeridianBrowserSession
): { windowId: string; tabId?: number } => ({
  windowId: session.browserTargetWindowId || session.windowId,
  ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
});

const toWindowBounds = (value: unknown): WindowBounds | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const x = parseNumber(record.x);
  const y = parseNumber(record.y);
  const width = parseNumber(record.width);
  const height = parseNumber(record.height);
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  return { x, y, width, height };
};

const listMeridianRunningApps = async (): Promise<Array<{ appId?: string; appName?: string }>> => {
  const listAppsResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'list_apps',
      live_stream: false,
    },
    reason: 'List running desktop applications to resolve the active Meridian app id',
  });

  const listAppsResult = unwrapToolResult(listAppsResponse) || {};
  const apps = Array.isArray(listAppsResult.apps)
    ? listAppsResult.apps
    : Array.isArray(listAppsResult.applications)
      ? listAppsResult.applications
      : [];

  return apps.map((app: Record<string, unknown>) => ({
    appId: parseString(app.appId),
    appName: parseString(app.name),
  }));
};

const resolveMeridianAppId = async (windowId?: string): Promise<string> => {
  const cacheKey = windowId ? `window:${windowId}` : 'default';
  const cached = meridianAppIdCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  try {
    const resolveResponse = await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'resolve_app',
        appName: MERIDIAN_APP_NAME,
        live_stream: false,
        ...(windowId ? { windowId } : {}),
      },
      reason: 'Resolve the active Meridian desktop app id',
    });

    const resolveResult = unwrapToolResult(resolveResponse) || {};
    const resolvedAppId = parseString(resolveResult.appId);
    if (resolvedAppId) {
      meridianAppIdCache.set(cacheKey, resolvedAppId);
      if (windowId) {
        meridianAppIdCache.set(`window:${windowId}`, resolvedAppId);
      }
      lastResolvedMeridianAppId = resolvedAppId;
      return resolvedAppId;
    }
  } catch {
    // Fall through to the running-app fallback.
  }

  try {
    const runningApps = await listMeridianRunningApps();
    const fallbackAppId =
      runningApps.find(
        app =>
          app.appId && MERIDIAN_APP_IDS.includes(app.appId as (typeof MERIDIAN_APP_IDS)[number])
      )?.appId || lastResolvedMeridianAppId;
    meridianAppIdCache.set(cacheKey, fallbackAppId);
    return fallbackAppId;
  } catch {
    return lastResolvedMeridianAppId;
  }
};

const readElectronAutomationConfig = (appId: string): ElectronAutomationConfig => {
  const configPath = getElectronAutomationConfigPath(appId);
  const raw = fs.readFileSync(configPath, 'utf-8');
  const data = JSON.parse(raw) as Record<string, unknown>;
  const port = Number(data.port);
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`Invalid electron automation port in ${configPath}`);
  }
  return {
    port,
    host: parseString(data.host) || '127.0.0.1',
  };
};

const executeMeridianElectronFrameScript = async <T>(
  appId: string,
  code: string,
  frameUrlIncludes: string,
  timeoutMs: number
): Promise<T> => {
  const config = readElectronAutomationConfig(appId);
  const listUrl = `http://${config.host || '127.0.0.1'}:${config.port}/json/list`;
  const targetListResponse = await withTimeout(
    fetch(listUrl),
    Math.min(timeoutMs, 5_000),
    'Load Meridian electron automation target list'
  );
  if (!targetListResponse.ok) {
    throw new Error(
      `Failed to enumerate Meridian automation targets: HTTP ${targetListResponse.status}`
    );
  }

  const targetList = (await targetListResponse.json()) as Array<Record<string, unknown>>;
  const needle = frameUrlIncludes.trim().toLowerCase();
  const matchedTarget = targetList.find(target => {
    const targetUrl = String(target.url || '').toLowerCase();
    const targetTitle = String(target.title || '').toLowerCase();
    return targetUrl.includes(needle) || targetTitle.includes(needle);
  });
  const webSocketDebuggerUrl = parseString(matchedTarget?.webSocketDebuggerUrl);
  if (!webSocketDebuggerUrl) {
    throw new Error(
      `No Meridian electron automation target matched "${frameUrlIncludes}". Available targets: ${JSON.stringify(
        targetList.map(target => ({
          type: target.type,
          title: target.title,
          url: target.url,
        }))
      )}`
    );
  }

  const socket = new WebSocket(webSocketDebuggerUrl);
  let nextMessageId = 0;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
    }
  >();

  const closeSocket = () => {
    try {
      socket.close();
    } catch {
      // Best-effort cleanup only.
    }
  };

  try {
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = event => {
          reject(
            new Error(
              event instanceof ErrorEvent
                ? event.message
                : 'Failed to open Meridian electron automation websocket'
            )
          );
        };
      }),
      Math.min(timeoutMs, 5_000),
      'Open Meridian electron automation websocket'
    );

    socket.onmessage = event => {
      try {
        const payload = JSON.parse(String(event.data));
        if (typeof payload?.id === 'number' && pending.has(payload.id)) {
          const entry = pending.get(payload.id)!;
          pending.delete(payload.id);
          if (payload.error) {
            entry.reject(new Error(payload.error.message || 'CDP target evaluation failed'));
          } else {
            entry.resolve(payload.result);
          }
        }
      } catch {
        // Ignore unrelated target notifications.
      }
    };

    const send = async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
      const messageId = ++nextMessageId;
      const response = new Promise<unknown>((resolve, reject) => {
        pending.set(messageId, { resolve, reject });
      });
      socket.send(JSON.stringify({ id: messageId, method, params }));
      return await response;
    };

    await withTimeout(
      send('Runtime.enable'),
      Math.min(timeoutMs, 5_000),
      'Enable Meridian CDP runtime'
    );
    const expression = `(() => {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const fn = new AsyncFunction(${JSON.stringify(`return (${code});`)});
      return fn();
    })()`;
    const evaluation = (await withTimeout(
      send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      }),
      timeoutMs,
      `Execute Meridian frame JavaScript for ${frameUrlIncludes}`
    )) as { result?: { value?: unknown } };
    return evaluation?.result?.value as T;
  } finally {
    closeSocket();
  }
};

const focusMeridianWindow = async (windowId?: string): Promise<void> => {
  const resolvedWindowId = parseString(windowId);
  const appId = await resolveMeridianAppId(resolvedWindowId);
  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'focus',
      appId,
      appName: MERIDIAN_APP_NAME,
      live_stream: false,
      ...(resolvedWindowId ? { windowId: resolvedWindowId } : {}),
      __userInitiated: true,
    },
    reason: 'Focus the Meridian window before debugger-backed interaction',
  });
};

const resolveScreenshotSize = (value: unknown): ScreenshotSize | undefined => {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  try {
    const buffer = fs.readFileSync(value);
    if (buffer.length >= 24 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      if (width > 0 && height > 0) {
        return { width, height };
      }
    }
    if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buffer[offset + 1];
        const segmentLength = buffer.readUInt16BE(offset + 2);
        const isStartOfFrame =
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3 ||
          marker === 0xc5 ||
          marker === 0xc6 ||
          marker === 0xc7 ||
          marker === 0xc9 ||
          marker === 0xca ||
          marker === 0xcb ||
          marker === 0xcd ||
          marker === 0xce ||
          marker === 0xcf;
        if (isStartOfFrame && offset + 8 < buffer.length) {
          const height = buffer.readUInt16BE(offset + 5);
          const width = buffer.readUInt16BE(offset + 7);
          if (width > 0 && height > 0) {
            return { width, height };
          }
          break;
        }
        if (!Number.isFinite(segmentLength) || segmentLength < 2) {
          break;
        }
        offset += 2 + segmentLength;
      }
    }
  } catch {
    // Best-effort only. Callers can fall back to window bounds.
  }
  return undefined;
};

const normalizeInput = (raw: Record<string, unknown>): MeridianAppInput => {
  const action = (parseString(raw.action) || 'view') as MeridianAppAction;
  const allowed: MeridianAppAction[] = [
    'view',
    'open',
    'new_window',
    'ask_meridian',
    'send_message',
    'click',
    'type',
    'export_csv',
    'get_chat_history',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  return {
    action,
    message: parseString(raw.message),
    x: parseNumber(raw.x),
    y: parseNumber(raw.y),
    text: parseString(raw.text),
    submit: parseBoolean(raw.submit),
    windowId: parseString(raw.windowId),
    waitMs: parseNumber(raw.waitMs),
    waitForReply: parseBoolean(raw.waitForReply) ?? true, // Default to waiting for reply
    replyTimeoutMs: parseNumber(raw.replyTimeoutMs) ?? 30000, // Default 30s timeout
    includeFormulas: parseBoolean(raw.includeFormulas) ?? true, // Default to including formulas
  };
};

const openApp = async (input: MeridianAppInput): Promise<{ windowId?: string }> => {
  spawnSync('open', ['-g', '-a', DEFAULT_APP_PATH], {
    stdio: 'ignore',
  });
  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  } else {
    await sleep(DEFAULT_WAIT_MS);
  }
  const initialWindowId = await resolveMeridianWindowIdFromDesktopView({
    windowId: input.windowId,
  });
  if (!initialWindowId) {
    return { windowId: undefined };
  }
  return { windowId: initialWindowId };
};

const listRankedMeridianWindows = async (
  preferredWindowId?: string
): Promise<{
  rankedWindows: RankedWindowEntry[];
  listResult: Record<string, unknown>;
}> => {
  const appId = await resolveMeridianAppId(preferredWindowId);
  const listResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'list',
      appId,
      live_stream: false,
    },
    reason: 'Resolve the live Meridian window id without triggering screenshot capture',
  });

  const listResult = (unwrapToolResult(listResponse) || {}) as Record<string, unknown>;

  let resolvedWindows: AppWindowEntry[] = [];
  try {
    const resolveResponse = await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'resolve_app',
        appName: MERIDIAN_APP_NAME,
        live_stream: false,
        ...(preferredWindowId ? { windowId: preferredWindowId } : {}),
      },
      reason: 'Resolve all visible Meridian windows, including auxiliary window ids',
    });
    const resolveResult = (unwrapToolResult(resolveResponse) || {}) as Record<string, unknown>;
    resolvedWindows = Array.isArray(resolveResult.windows)
      ? (resolveResult.windows as AppWindowEntry[])
      : [];
  } catch {
    resolvedWindows = [];
  }

  const seenWindowIds = new Set<string>();
  const availableWindows = [
    ...resolvedWindows,
    ...(Array.isArray(listResult.windows) ? listResult.windows : []),
  ]
    .filter((window: unknown): window is AppWindowEntry =>
      Boolean(window && typeof window === 'object')
    )
    .filter(window => {
      const windowId = parseString(window.windowId);
      if (!windowId || seenWindowIds.has(windowId)) {
        return false;
      }
      seenWindowIds.add(windowId);
      return true;
    });
  const rankedWindows: RankedWindowEntry[] = availableWindows
    .map((window: AppWindowEntry) => {
      const bounds = toWindowBounds(window?.bounds);
      const area = bounds ? Math.max(0, bounds.width) * Math.max(0, bounds.height) : 0;
      const title = parseString(window?.title) || parseString(window?.windowTitle) || '';
      const numericWindowId = Number(parseString(window?.windowId) || '0');
      return {
        window,
        area,
        numericWindowId,
        hasTitle: title.length > 0,
      };
    })
    .filter((entry: RankedWindowEntry) => entry.numericWindowId > 0)
    .sort((a: RankedWindowEntry, b: RankedWindowEntry) => {
      if (b.area !== a.area) return b.area - a.area;
      if (b.numericWindowId !== a.numericWindowId) return b.numericWindowId - a.numericWindowId;
      return Number(b.hasTitle) - Number(a.hasTitle);
    });

  return { rankedWindows, listResult };
};

const waitForExactMeridianWindow = async (
  preferredWindowId: string,
  options: {
    timeoutMs?: number;
    pollMs?: number;
    reason?: string;
  } = {}
): Promise<RankedWindowEntry | null> => {
  const timeoutMs = Math.max(250, options.timeoutMs ?? 3_000);
  const pollMs = Math.max(100, options.pollMs ?? 400);
  const deadline = Date.now() + timeoutMs;
  let lastVisibleWindowIds: string[] = [];

  while (Date.now() <= deadline) {
    const { rankedWindows } = await listRankedMeridianWindows(preferredWindowId);
    const exactMatch =
      rankedWindows.find(entry => parseString(entry.window?.windowId) === preferredWindowId) ||
      null;
    if (exactMatch) {
      return exactMatch;
    }
    lastVisibleWindowIds = rankedWindows
      .map(entry => parseString(entry.window?.windowId))
      .filter((value): value is string => Boolean(value));
    await sleep(pollMs);
  }

  console.warn(
    `[custom_meridian_app] Requested Meridian window ${preferredWindowId} was not present after ${timeoutMs}ms${options.reason ? ` while ${options.reason}` : ''}. Visible Meridian windows: ${
      lastVisibleWindowIds.length > 0 ? lastVisibleWindowIds.join(', ') : 'none'
    }`
  );
  return null;
};

const resolveMeridianWindowIdFromDesktopView = async (
  options: {
    windowId?: string;
  } = {}
): Promise<string | undefined> => {
  const preferredWindowId = parseString(options.windowId);
  if (preferredWindowId) {
    const exactMatch = await waitForExactMeridianWindow(preferredWindowId, {
      reason: 'resolving an explicit Meridian window id',
    });
    return parseString(exactMatch?.window?.windowId) || preferredWindowId;
  }

  const { rankedWindows, listResult } = await listRankedMeridianWindows(preferredWindowId);
  return parseString(rankedWindows[0]?.window?.windowId) || parseString(listResult.windowId);
};

const isActionableMeridianWindow = (window: AppWindowEntry | undefined | null): boolean => {
  if (!window) return false;
  const bounds = toWindowBounds(window.bounds);
  if (!bounds) return false;
  const width = Math.max(0, bounds.width);
  const height = Math.max(0, bounds.height);
  const area = width * height;
  return (
    width >= MIN_ACTIONABLE_WINDOW_WIDTH &&
    height >= MIN_ACTIONABLE_WINDOW_HEIGHT &&
    area >= MIN_ACTIONABLE_WINDOW_AREA
  );
};

const listMeridianWindowIds = async (): Promise<string[]> => {
  const { rankedWindows } = await listRankedMeridianWindows();
  return rankedWindows
    .map(entry => parseString(entry.window?.windowId))
    .filter((windowId: string | undefined): windowId is string => Boolean(windowId));
};

const resolveLiveMeridianWindowId = async (
  preferredWindowId?: string
): Promise<string | undefined> => {
  return resolveMeridianWindowIdFromDesktopView({ windowId: preferredWindowId });
};

const captureMeridianDesktopView = async (
  input: MeridianAppInput
): Promise<DesktopWindowCapture> => {
  const openResult = input.windowId ? { windowId: input.windowId } : await openApp(input);
  const resolvedWindowId =
    (await resolveMeridianWindowIdFromDesktopView({
      windowId: parseString(input.windowId) || parseString(openResult.windowId),
    })) || undefined;
  const windowId = resolvedWindowId || input.windowId || openResult.windowId || undefined;
  const appId = await resolveMeridianAppId(windowId);
  const viewResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'view',
      appId,
      live_stream: false,
      include_ocr: false,
      ...(windowId ? { windowId } : {}),
    },
    reason: 'Capture the current Meridian window as a screenshot/status check',
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const windows = Array.isArray(viewResult.windows) ? viewResult.windows : [];
  const requestedWindowId = parseString(windowId);
  const firstWindow =
    (requestedWindowId
      ? windows.find((entry: any) => parseString(entry?.windowId) === requestedWindowId)
      : null) ||
    windows[0] ||
    null;

  return {
    windowId: parseString(firstWindow?.windowId) || parseString(viewResult.windowId) || windowId,
    title: parseString(firstWindow?.title) || parseString(firstWindow?.windowTitle),
    screenshotPath:
      parseString(firstWindow?.screenshotPath) || parseString(viewResult.screenshotPath),
    screenshotSessionAssetUri:
      parseString(firstWindow?.screenshotUri) ||
      parseString(firstWindow?.screenshotSessionAssetUri) ||
      parseString(viewResult.screenshotUri) ||
      parseString(viewResult.screenshotSessionAssetUri),
  };
};

const captureMeridianDesktopViewWithOcr = async (
  input: MeridianAppInput
): Promise<
  DesktopWindowCapture & {
    ocrText?: string;
  }
> => {
  const openResult = input.windowId ? { windowId: input.windowId } : await openApp(input);
  const resolvedWindowId =
    (await resolveMeridianWindowIdFromDesktopView({
      windowId: parseString(input.windowId) || parseString(openResult.windowId),
    })) || undefined;
  const windowId = resolvedWindowId || input.windowId || openResult.windowId || undefined;
  const appId = await resolveMeridianAppId(windowId);
  const viewResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'view',
      appId,
      live_stream: false,
      include_ocr: true,
      ...(windowId ? { windowId } : {}),
    },
    reason: 'Capture the Meridian window with OCR for fallback proof',
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const windows = Array.isArray(viewResult.windows) ? viewResult.windows : [];
  const requestedWindowId = parseString(windowId);
  const firstWindow =
    (requestedWindowId
      ? windows.find((entry: any) => parseString(entry?.windowId) === requestedWindowId)
      : null) ||
    windows[0] ||
    null;

  return {
    windowId: parseString(firstWindow?.windowId) || parseString(viewResult.windowId) || windowId,
    title: parseString(firstWindow?.title) || parseString(firstWindow?.windowTitle),
    screenshotPath:
      parseString(firstWindow?.screenshotPath) || parseString(viewResult.screenshotPath),
    screenshotSessionAssetUri:
      parseString(firstWindow?.screenshotUri) ||
      parseString(firstWindow?.screenshotSessionAssetUri) ||
      parseString(viewResult.screenshotUri) ||
      parseString(viewResult.screenshotSessionAssetUri),
    ocrText:
      parseString(readToolResultPath(firstWindow, 'vision', 'ocr', 'text')) ||
      parseString(readToolResultPath(firstWindow, 'ocr', 'text')) ||
      parseString(readToolResultPath(viewResult, 'vision', 'ocr', 'text')) ||
      parseString(readToolResultPath(viewResult, 'ocr', 'text')),
  };
};

const waitForMeridianVisualIdle = async (
  input: MeridianAppInput,
  timeoutMs: number
): Promise<void> => {
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 45_000));
  let sawBusy = false;
  let idlePollCount = 0;

  while (Date.now() < deadline) {
    const desktopView = await captureMeridianDesktopViewWithOcr(input).catch(() => null);
    const normalizedOcr = normalizeComposerText(desktopView?.ocrText || '').toLowerCase();
    const busy =
      normalizedOcr.includes('generating') ||
      normalizedOcr.includes('planning next move') ||
      /\bstop\b/.test(normalizedOcr);

    if (busy) {
      sawBusy = true;
      idlePollCount = 0;
    } else if (!sawBusy) {
      idlePollCount += 1;
      if (idlePollCount >= 2) {
        return;
      }
    } else {
      idlePollCount += 1;
      if (idlePollCount >= 2) {
        return;
      }
    }

    await sleep(1500);
  }
};

const resolveMeridianDesktopComposerTarget = async (
  preferredWindowId?: string
): Promise<{
  appId: string;
  windowId: string;
  bounds: WindowBounds;
  clickX: number;
  clickY: number;
}> => {
  let targetWindow: RankedWindowEntry | null = null;
  let windowId = parseString(preferredWindowId);
  if (preferredWindowId) {
    targetWindow = await waitForExactMeridianWindow(preferredWindowId, {
      timeoutMs: 4_000,
      reason: 'resolving the same-window Meridian desktop composer target',
    });
    if (!targetWindow) {
      throw new Error(
        `Requested Meridian window ${preferredWindowId} is not visible; refusing to retarget desktop fallback to a different Meridian window.`
      );
    }
    windowId = parseString(targetWindow.window?.windowId) || preferredWindowId;
  } else {
    const { rankedWindows, listResult } = await listRankedMeridianWindows(preferredWindowId);
    targetWindow =
      rankedWindows.find(entry => isActionableMeridianWindow(entry.window)) ||
      rankedWindows[0] ||
      null;
    windowId = parseString(targetWindow?.window?.windowId) || parseString(listResult.windowId);
  }
  if (!windowId) {
    throw new Error('Could not resolve a Meridian desktop window id for fallback input.');
  }
  const bounds = toWindowBounds(targetWindow?.window?.bounds);
  if (!bounds) {
    throw new Error(`Could not resolve bounds for Meridian window ${windowId}.`);
  }
  const appId = await resolveMeridianAppId(windowId);
  let clickX = Math.round(bounds.width * 0.5);
  let clickY = Math.round(bounds.height * 0.93);

  try {
    const viewResponse = await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'view',
        appId,
        live_stream: false,
        include_ocr: true,
        windowId,
      },
      reason: 'Resolve the Meridian composer location for same-window desktop fallback',
    });
    const viewResult = unwrapToolResult(viewResponse) || {};
    const windows = Array.isArray(viewResult.windows) ? viewResult.windows : [];
    const targetViewWindow =
      windows.find((entry: any) => parseString(entry?.windowId) === windowId) || windows[0] || null;
    const visionElements = Array.isArray(targetViewWindow?.vision?.elements)
      ? targetViewWindow.vision.elements
      : [];
    const composerElement =
      visionElements
        .filter((entry: any) => entry && typeof entry === 'object')
        .map((entry: any) => {
          const label = `${parseString(entry?.l) || ''} ${parseString(entry?.t) || ''}`
            .trim()
            .toLowerCase();
          const boundsArray = Array.isArray(entry?.b) ? entry.b : [];
          const [x, y, width, height] = boundsArray.map((value: unknown) => parseNumber(value));
          return { label, x, y, width, height };
        })
        .filter(
          (entry: any) =>
            entry.label &&
            (entry.label.includes('ask me anything') ||
              entry.label.includes('message') ||
              entry.label.includes('chat') ||
              entry.label.includes('type')) &&
            entry.x !== undefined &&
            entry.y !== undefined &&
            entry.width !== undefined &&
            entry.height !== undefined &&
            entry.width > 40 &&
            entry.height > 12
        )
        .sort((a: any, b: any) => (b.y as number) - (a.y as number))[0] || null;

    if (composerElement) {
      const normalizedPoint = resolveWindowRelativeMeridianPoint(
        {
          x: (composerElement.x as number) + (composerElement.width as number) / 2,
          y: (composerElement.y as number) + (composerElement.height as number) / 2,
        },
        bounds
      );
      clickX = Math.round(normalizedPoint.x);
      clickY = Math.round(normalizedPoint.y);
    }
  } catch {
    // Fall back to the centered bottom click target.
  }

  return {
    appId,
    windowId,
    bounds,
    clickX,
    clickY,
  };
};

const sendMessageViaDesktopFallback = async (
  input: MeridianAppInput,
  fallbackReason: string
): Promise<{
  sent: boolean;
  message?: string;
  aiReply?: string;
  error?: string;
  windowId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
}> => {
  if (!input.message) {
    return { sent: false, error: 'message is required for send_message action' };
  }

  const { appId, windowId, clickX, clickY } = await resolveMeridianDesktopComposerTarget(
    parseString(input.windowId)
  );
  await focusMeridianWindow(windowId).catch(() => undefined);
  await sleep(200);

  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'click',
      appId,
      windowId,
      x: clickX,
      y: clickY,
      __userInitiated: true,
    },
    reason: 'Focus the Meridian composer via same-window desktop fallback',
  });
  await sleep(150);

  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'key',
      appId,
      windowId,
      key: 'a',
      modifiers: { command: true },
      event: 'press',
      __userInitiated: true,
    },
    reason: 'Select any existing Meridian composer draft before fallback typing',
  }).catch(() => undefined);
  await sleep(80);

  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'key',
      appId,
      windowId,
      key: 'backspace',
      event: 'press',
      __userInitiated: true,
    },
    reason: 'Clear the Meridian composer before fallback typing',
  }).catch(() => undefined);
  await sleep(120);

  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'type',
      appId,
      windowId,
      text: input.message,
      submit_command: true,
      __userInitiated: true,
    },
    reason:
      'Send the Meridian message through the visible composer as a same-window desktop fallback',
  });

  const replyWaitMs = Math.max(2_500, Math.min(input.replyTimeoutMs || 30_000, 20_000));
  await sleep(replyWaitMs);

  const finalView = await captureMeridianDesktopViewWithOcr({
    ...input,
    windowId,
  });
  const normalizedOcr = normalizeComposerText(finalView.ocrText);
  const normalizedPrompt = normalizeComposerText(input.message);
  const ocrReply = normalizedOcr && normalizedOcr !== normalizedPrompt ? normalizedOcr : undefined;

  return {
    sent: true,
    message: input.message,
    aiReply: ocrReply,
    windowId,
    screenshotPath: finalView.screenshotPath,
    screenshotSessionAssetUri: finalView.screenshotSessionAssetUri,
    inspectionSummary: [
      `Sent the Meridian message through the visible app composer in window ${windowId}.`,
      'Captured same-window desktop proof after the fallback send.',
      `Debugger/browser fallback reason: ${fallbackReason}.`,
    ]
      .filter(Boolean)
      .join(' '),
  };
};

const sendMessageViaDesktopFallbackSafely = async (
  input: MeridianAppInput,
  fallbackReason: string
): Promise<{
  sent: boolean;
  message?: string;
  aiReply?: string;
  error?: string;
  windowId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
}> => {
  try {
    return await sendMessageViaDesktopFallback(input, fallbackReason);
  } catch (fallbackError) {
    const fallbackMessage =
      fallbackError instanceof Error
        ? fallbackError.message
        : String(fallbackError ?? 'Unknown error');
    return {
      sent: false,
      message: input.message,
      error: `${fallbackReason} Desktop fallback also failed. ${fallbackMessage}`,
    };
  }
};

const openNewWindow = async (
  input: MeridianAppInput
): Promise<{ windowId?: string; previousWindowId?: string }> => {
  if (!input.windowId) {
    await openApp(input);
  }

  const previousWindowId =
    input.windowId ||
    (await resolveMeridianWindowIdFromDesktopView({ windowId: input.windowId })) ||
    undefined;
  const beforeWindowIds = new Set(await listMeridianWindowIds());
  let lastOpenError: string | undefined;

  const waitForDistinctWindow = async (
    deadline: number
  ): Promise<{ windowId?: string; previousWindowId?: string } | undefined> => {
    let fallbackWindowId: string | undefined;
    while (Date.now() < deadline) {
      await sleep(600);
      const { rankedWindows } = await listRankedMeridianWindows();
      const actionableNewWindow = rankedWindows.find(entry => {
        const windowId = parseString(entry.window?.windowId);
        if (!windowId) return false;
        return (
          windowId !== previousWindowId &&
          !beforeWindowIds.has(windowId) &&
          isActionableMeridianWindow(entry.window)
        );
      });
      const actionableWindowId = parseString(actionableNewWindow?.window?.windowId);
      if (actionableWindowId) {
        return {
          windowId: actionableWindowId,
          previousWindowId,
        };
      }

      const newlyListedWindow = rankedWindows.find(entry => {
        const windowId = parseString(entry.window?.windowId);
        if (!windowId) return false;
        return windowId !== previousWindowId && !beforeWindowIds.has(windowId);
      });
      const newlyListedWindowId = parseString(newlyListedWindow?.window?.windowId);
      if (newlyListedWindowId) {
        fallbackWindowId = newlyListedWindowId;
      }
    }

    if (fallbackWindowId) {
      throw new Error(
        `Meridian opened window ${fallbackWindowId}, but it was not an actionable workbook window.`
      );
    }

    return undefined;
  };

  const tryMenuNewWindow = async (
    menuPath: string[],
    reason: string
  ): Promise<{ windowId?: string; previousWindowId?: string } | undefined> => {
    const appId = await resolveMeridianAppId(previousWindowId);
    await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'select_menu',
        appId,
        menuPath,
        ...(previousWindowId ? { windowId: previousWindowId } : {}),
        __userInitiated: true,
      },
      reason,
    });

    return waitForDistinctWindow(
      Date.now() + Math.max(4_000, Math.min(input.waitMs ?? 8_000, 15_000))
    );
  };

  try {
    const menuWindowResult =
      (await tryMenuNewWindow(
        ['File', 'New Window'],
        'Open a new Meridian window via the app menu'
      )) ||
      (await tryMenuNewWindow(['File', 'New'], 'Open a new Meridian workbook via the app menu'));
    if (menuWindowResult) {
      return menuWindowResult;
    }

    lastOpenError = 'Meridian app-menu window creation did not expose a distinct window id.';
  } catch (error) {
    lastOpenError = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  }

  const shortcutWindowDeadline =
    Date.now() + Math.max(4_000, Math.min(input.waitMs ?? 8_000, 15_000));

  try {
    const appId = await resolveMeridianAppId(previousWindowId);
    await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'key',
        event: 'press',
        key: 'n',
        modifiers: {
          command: true,
        },
        appId,
        ...(previousWindowId ? { windowId: previousWindowId } : {}),
        __userInitiated: true,
      },
      reason: 'Open a new Meridian window via the app shortcut',
    });

    const shortcutWindowResult = await waitForDistinctWindow(shortcutWindowDeadline);
    if (shortcutWindowResult) {
      return shortcutWindowResult;
    }

    lastOpenError = 'Desktop Cmd+N did not expose a distinct Meridian window id.';
  } catch (error) {
    lastOpenError = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  }

  try {
    const browserSession = await resolveMeridianBrowserSession({
      ...input,
      windowId: previousWindowId,
    });
    const browserOpenResult = await runBrowserTool(
      {
        action: 'execute_javascript',
        windowId: browserSession.windowId,
        code: `(() => {
          try {
            const child = window.open(window.location.href, '_blank', 'noopener,noreferrer');
            return { opened: Boolean(child) };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
            return { opened: false, error: message };
          }
        })()`,
      },
      'Open a new Meridian window via the attached browser session',
      browserSession.browserSessionId,
      true
    );
    const browserReturnValue = extractBrowserReturnValue(browserOpenResult);
    const browserOpened =
      parseBoolean(
        browserReturnValue && typeof browserReturnValue === 'object'
          ? (browserReturnValue as Record<string, unknown>).opened
          : undefined
      ) ?? parseBoolean((browserOpenResult as Record<string, unknown>).opened);
    if (browserOpened !== true) {
      lastOpenError =
        parseString(
          browserReturnValue && typeof browserReturnValue === 'object'
            ? (browserReturnValue as Record<string, unknown>).error
            : undefined
        ) || 'Browser window.open did not report success.';
    }
  } catch (error) {
    lastOpenError = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  }

  const browserWindowResult = await waitForDistinctWindow(
    Date.now() + Math.max(4_000, Math.min(input.waitMs ?? 8_000, 15_000))
  );
  if (browserWindowResult) {
    return browserWindowResult;
  }

  throw new Error(
    lastOpenError
      ? `Meridian did not expose a distinct new window id after the background browser new-window attempt: ${lastOpenError}`
      : 'Meridian did not expose a distinct new window id after the background browser new-window attempt.'
  );
};

const extractBrowserFrameRef = (value: unknown): BrowserFrameRef => {
  const fromText = (text: string): BrowserFrameRef => {
    const normalized = String(text || '');
    const sessionAssetMatch =
      normalized.match(/(\/session-assets\/[^\s"`]+(?:png|jpg|jpeg))/i) ||
      normalized.match(/(~\/\.aglit-ai\/[^\s"`]+(?:png|jpg|jpeg))/i);
    const localPathMatch =
      normalized.match(
        /Local (?:browser frame|screenshot) path:\s*`?([^`\n]+(?:png|jpg|jpeg))`?/i
      ) ||
      normalized.match(/"localPath":"([^"]+\.(?:png|jpg|jpeg))"/i) ||
      normalized.match(/"sessionAssetUri":"([^"]+\.(?:png|jpg|jpeg))"/i);
    return {
      sessionAssetUri: parseString(sessionAssetMatch?.[1]),
      localPath: parseString(localPathMatch?.[1]),
    };
  };

  if (!value || typeof value !== 'object') return {};
  const record = value as {
    latestFramePath?: unknown;
    latestFrameHostPath?: unknown;
    localScreenshotPath?: unknown;
    content?: unknown;
    stdout?: unknown;
  };

  const directSessionAsset = parseString(record.latestFramePath);
  const directLocalPath =
    parseString(record.latestFrameHostPath) || parseString(record.localScreenshotPath);
  if (directSessionAsset || directLocalPath) {
    return {
      sessionAssetUri: directSessionAsset,
      localPath: directLocalPath,
    };
  }

  const content = Array.isArray(record.content) ? record.content : [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const typedItem = item as {
      type?: unknown;
      text?: unknown;
      uri?: unknown;
      _meta?: { localPath?: unknown; sessionAssetUri?: unknown };
    };
    const textRef = fromText(parseString(typedItem.text) || '');
    if (textRef.localPath || textRef.sessionAssetUri) {
      return textRef;
    }
    if (parseString(typedItem.type) !== 'resource_link') continue;
    const localPath = parseString(typedItem._meta?.localPath);
    const sessionAssetUri =
      parseString(typedItem._meta?.sessionAssetUri) || parseString(typedItem.uri);
    if (localPath || sessionAssetUri) {
      return {
        localPath,
        sessionAssetUri,
      };
    }
  }

  const stdoutRef = fromText(parseString(record.stdout) || '');
  if (stdoutRef.localPath || stdoutRef.sessionAssetUri) {
    return stdoutRef;
  }

  return {};
};

const hasBrowserFrameRef = (frame: BrowserFrameRef): boolean =>
  Boolean(frame.sessionAssetUri || frame.localPath);

const extractBrowserReturnValue = (value: unknown): unknown => {
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.returnValue !== undefined) {
    return record.returnValue;
  }
  const structuredResponse =
    record.structuredResponse && typeof record.structuredResponse === 'object'
      ? (record.structuredResponse as Record<string, unknown>)
      : null;
  if (structuredResponse?.result !== undefined) {
    return structuredResponse.result;
  }
  if (record.result !== undefined) {
    return record.result;
  }
  return value;
};

const runBrowserTool = async (
  args: Record<string, unknown>,
  reason: string,
  sessionIdOverride?: string,
  userInitiated = false
): Promise<Record<string, unknown>> => {
  const browserArgs = { ...args };
  if (sessionIdOverride) {
    browserArgs.sessionId = sessionIdOverride;
    if (parseString(args.action) !== 'attach_debugger' && !parseString(args.runtime)) {
      browserArgs.runtime = 'electron-automation';
    }
  }
  const response = await runTool({
    toolName: 'p1_codex_browser',
    args: userInitiated ? { ...browserArgs, __userInitiated: true } : browserArgs,
    reason,
  });
  return (unwrapToolResult(response) || {}) as Record<string, unknown>;
};

const resolveBrowserScreenshotSize = (frame: BrowserFrameRef): ScreenshotSize | undefined => {
  return resolveScreenshotSize(frame.localPath);
};

const extractBrowserTabs = (value: unknown): Array<Record<string, unknown>> => {
  if (!value || typeof value !== 'object') {
    return [];
  }
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.tabs)) {
    return record.tabs.filter((tab): tab is Record<string, unknown> =>
      Boolean(tab && typeof tab === 'object')
    );
  }
  if (Array.isArray(record.windows)) {
    return record.windows.flatMap(windowEntry => {
      if (!windowEntry || typeof windowEntry !== 'object') {
        return [];
      }
      const tabs = (windowEntry as Record<string, unknown>).tabs;
      return Array.isArray(tabs)
        ? tabs.filter((tab): tab is Record<string, unknown> =>
            Boolean(tab && typeof tab === 'object')
          )
        : [];
    });
  }
  return [];
};

const extractListedBrowserSessions = (value: unknown): ListedBrowserSession[] => {
  if (!value || typeof value !== 'object') {
    return [];
  }
  const record = value as Record<string, unknown>;
  const candidates = [
    record.browsers,
    record.result && typeof record.result === 'object'
      ? (record.result as Record<string, unknown>).browsers
      : undefined,
  ];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) {
      continue;
    }
    return candidate
      .filter((entry): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === 'object')
      )
      .map(entry => ({
        sessionId: parseString(entry.sessionId),
        windowId: parseString(entry.windowId),
        title: parseString(entry.title),
        currentUrl: parseString(entry.currentUrl) || parseString(entry.url),
        runtime: parseString(entry.runtime),
      }));
  }
  return [];
};

const isElectronAutomationRuntime = (value: string | undefined): boolean =>
  String(value || '')
    .trim()
    .toLowerCase() === 'electron-automation';

const tabLooksLikeMeridianCopilot = (tab: Record<string, unknown> | null): boolean => {
  if (!tab) {
    return false;
  }
  const normalizedTitle = String(tab.title || '').toLowerCase();
  const normalizedUrl = String(tab.url || tab.currentUrl || '').toLowerCase();
  return (
    normalizedTitle.includes('meridian') ||
    normalizedUrl.includes('meridian.ai') ||
    normalizedUrl.includes('copilot.meridian.ai')
  );
};

const resolveMeridianDebuggerTab = (
  tabs: Array<Record<string, unknown>>
): {
  tab: Record<string, unknown> | null;
  tabId?: number;
  looksMeridian: boolean;
} => {
  const tabsWithTargets = tabs
    .map(tab => ({ tab, tabId: resolveDebuggerTabTarget(tab) }))
    .filter(
      (entry): entry is { tab: Record<string, unknown>; tabId: number } => entry.tabId !== undefined
    );

  const meridianMatch =
    tabsWithTargets.find(entry => tabLooksLikeMeridianCopilot(entry.tab)) || null;
  if (meridianMatch) {
    return {
      tab: meridianMatch.tab,
      tabId: meridianMatch.tabId,
      looksMeridian: true,
    };
  }

  const activeMatch =
    tabsWithTargets.find(entry => parseBoolean(entry.tab.isActive) === true) || tabsWithTargets[0];
  if (activeMatch) {
    return {
      tab: activeMatch.tab,
      tabId: activeMatch.tabId,
      looksMeridian: tabLooksLikeMeridianCopilot(activeMatch.tab),
    };
  }

  return {
    tab: null,
    tabId: undefined,
    looksMeridian: false,
  };
};

const resolveExistingMeridianBrowserTabId = async (
  sessionId: string,
  windowId: string
): Promise<number | undefined> => {
  try {
    const tabsResult = await runBrowserTool(
      {
        action: 'list_tabs',
        windowId,
        includeAllWindows: false,
      },
      'Resolve the active Meridian debugger tab for the attached browser session',
      sessionId
    );
    const tabs = extractBrowserTabs(tabsResult);
    return resolveMeridianDebuggerTab(tabs).tabId;
  } catch {
    return undefined;
  }
};

const attachMeridianBrowserSession = async (
  windowId: string
): Promise<MeridianBrowserSessionMatch | undefined> => {
  try {
    const attachResult = await runBrowserTool(
      {
        action: 'attach_debugger',
        runtime: 'electron-automation',
        windowId,
      },
      'Attach a debugger-backed browser session to the Meridian Electron window',
      undefined,
      true
    );
    const sessionId = extractBrowserSessionId(attachResult);
    if (!sessionId) {
      return undefined;
    }
    const tabId = await resolveExistingMeridianBrowserTabId(sessionId, windowId);
    return {
      sessionId,
      windowId,
      runtime: 'electron-automation',
      tabId,
    };
  } catch {
    return undefined;
  }
};

const findExistingMeridianBrowserSession = async (
  windowId: string
): Promise<MeridianBrowserSessionMatch | undefined> => {
  try {
    const listResult = await runBrowserTool(
      { action: 'list' },
      'List existing browser automation sessions for Meridian reuse'
    );
    const sessions = extractListedBrowserSessions(listResult);
    const exactMatch = sessions.find(
      session =>
        session.windowId === windowId &&
        session.sessionId &&
        isElectronAutomationRuntime(session.runtime)
    );
    if (exactMatch) {
      console.error(
        `[custom_meridian_app] Reusing Meridian electron automation session ${exactMatch.sessionId} for window ${windowId}`
      );
      const tabId = exactMatch.sessionId
        ? await resolveExistingMeridianBrowserTabId(exactMatch.sessionId, windowId)
        : undefined;
      return {
        ...exactMatch,
        tabId,
      };
    }
    const ignoredMeridianBrowserSessions = sessions.filter(session => {
      const normalizedTitle = String(session.title || '').toLowerCase();
      const normalizedUrl = String(session.currentUrl || '').toLowerCase();
      return (
        session.sessionId &&
        !isElectronAutomationRuntime(session.runtime) &&
        (normalizedTitle.includes('meridian') ||
          normalizedUrl.includes('meridian.ai') ||
          normalizedUrl.includes('copilot.meridian.ai'))
      );
    });
    if (ignoredMeridianBrowserSessions.length > 0) {
      console.warn(
        `[custom_meridian_app] Ignoring ${ignoredMeridianBrowserSessions.length} non-electron Meridian browser session(s) while resolving window ${windowId}`
      );
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const resolveMeridianBrowserSession = async (
  input: MeridianAppInput
): Promise<MeridianBrowserSession> => {
  const openResult = input.windowId ? { windowId: input.windowId } : await openApp(input);
  const requestedWindowId =
    (await resolveLiveMeridianWindowId(
      parseString(input.windowId) || parseString(openResult.windowId)
    )) ||
    parseString(input.windowId) ||
    parseString(openResult.windowId);
  if (!requestedWindowId) {
    throw new Error('Could not resolve a live Meridian OS window id.');
  }
  console.warn(
    `[custom_meridian_app] resolveMeridianBrowserSession direct-electron path: input=${parseString(input.windowId) || 'none'} open=${parseString(openResult.windowId) || 'none'} resolved=${requestedWindowId}`
  );
  // Prefer attaching directly to the known Meridian window first. Listing existing browser
  // sessions is a slower path and has been a source of live-task hangs on SSH when the browser
  // lane is already contended.
  const attachedSession =
    (await attachMeridianBrowserSession(requestedWindowId).catch(() => undefined)) ||
    (await findExistingMeridianBrowserSession(requestedWindowId).catch(() => undefined));
  return {
    windowId: requestedWindowId,
    browserSessionId: attachedSession?.sessionId,
    tabId: attachedSession?.tabId,
    browserTargetWindowId: requestedWindowId,
  };
};

const captureMeridianBrowserView = async (
  session: MeridianBrowserSession,
  reason: string
): Promise<{ frame: BrowserFrameRef; screenshotSize?: ScreenshotSize }> => {
  const viewResult = await runBrowserTool(
    {
      action: 'view',
      windowId: session.browserTargetWindowId || session.windowId,
      ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
    },
    reason,
    session.browserSessionId
  );

  const frame = extractBrowserFrameRef(viewResult);
  return {
    frame,
    screenshotSize: resolveBrowserScreenshotSize(frame),
  };
};

const captureMeridianBrowserProof = async (
  session: MeridianBrowserSession,
  reason: string
): Promise<{ frame: BrowserFrameRef; screenshotSize?: ScreenshotSize; source: string }> => {
  const attempts: Array<{
    source: string;
    args: Record<string, unknown>;
    reason: string;
  }> = [
    {
      source: 'browser_tabs',
      args: {
        action: 'list_tabs',
        windowId: session.browserTargetWindowId || session.windowId,
        includeAllWindows: false,
      },
      reason: 'Reuse the latest Meridian browser frame from the attached debugger tab session',
    },
    {
      source: 'browser_view',
      args: {
        action: 'view',
        windowId: session.browserTargetWindowId || session.windowId,
        ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
      },
      reason,
    },
    {
      source: 'browser_windows',
      args: {
        action: 'list_windows',
        windowId: session.browserTargetWindowId || session.windowId,
      },
      reason: 'Reuse the latest Meridian browser frame from the attached debugger window session',
    },
  ];

  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      const browserResult = await runBrowserTool(
        attempt.args,
        attempt.reason,
        session.browserSessionId
      );
      const frame = extractBrowserFrameRef(browserResult);
      if (hasBrowserFrameRef(frame)) {
        return {
          frame,
          screenshotSize: resolveBrowserScreenshotSize(frame),
          source: attempt.source,
        };
      }
    } catch (error) {
      lastError = error;
    }
  }

  if (lastError) {
    throw lastError;
  }

  return {
    frame: {},
    screenshotSize: undefined,
    source: 'none',
  };
};

const captureMeridianProofWithDesktopFallback = async (
  session: MeridianBrowserSession,
  input: MeridianAppInput,
  reason: string
): Promise<{ frame: BrowserFrameRef; screenshotSize?: ScreenshotSize; source: string }> => {
  return captureMeridianProofWithDesktopFallbackHelper({
    session,
    input,
    hasBrowserSession: Boolean(session.browserSessionId),
    reason,
    captureBrowserProof: captureMeridianBrowserProof,
    captureDesktopView: fallbackInput =>
      captureMeridianDesktopView({
        ...fallbackInput,
        action: 'view',
        windowId: session.windowId,
      }),
    mapDesktopViewToFrame: desktopView => ({
      localPath: desktopView.screenshotPath,
      sessionAssetUri: desktopView.screenshotSessionAssetUri,
    }),
    hasFrameRef: hasBrowserFrameRef,
  });
};

const executeMeridianBrowserScript = async <T>(
  session: MeridianBrowserSession,
  code: string,
  reason: string,
  timeoutMs?: number,
  options?: { frameUrlIncludes?: string }
): Promise<T> => {
  const effectiveTimeoutMs = timeoutMs ?? 8_000;
  const frameUrlIncludes = parseString(options?.frameUrlIncludes);
  if (frameUrlIncludes) {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const appId = await resolveMeridianAppId(session.windowId);
        return await executeMeridianElectronFrameScript<T>(
          appId,
          code,
          frameUrlIncludes,
          effectiveTimeoutMs
        );
      } catch (error) {
        lastError = error;
        if (attempt === 0) {
          meridianAppIdCache.delete('default');
          if (session.windowId) {
            meridianAppIdCache.delete(`window:${session.windowId}`);
          }
          await sleep(250);
        }
      }
    }
    const errorMessage =
      lastError instanceof Error ? lastError.message : String(lastError ?? 'Unknown error');
    throw new Error(
      `Meridian direct frame execution failed for ${frameUrlIncludes}. ${errorMessage}`
    );
  }

  const baseArgs: Record<string, unknown> = {
    action: 'execute_javascript',
    windowId: session.browserTargetWindowId || session.windowId,
    ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
    code,
    timeout: effectiveTimeoutMs,
    ...(parseString(options?.frameUrlIncludes)
      ? { frameUrlIncludes: parseString(options?.frameUrlIncludes) }
      : {}),
  };
  const jsResult = await withTimeout(
    runBrowserTool(baseArgs, reason, session.browserSessionId),
    effectiveTimeoutMs + 2_000,
    `${reason} via attached browser runtime`
  );
  return extractBrowserReturnValue(jsResult) as T;
};

const describeMeridianProofSource = (
  proof: { frame: BrowserFrameRef; source: string },
  options: {
    browserAvailableText: string;
    desktopAvailableText: string;
    missingText: string;
  }
): string => {
  return describeMeridianProofSourceHelper(proof, options, hasBrowserFrameRef);
};

const locateMeridianComposer = async (
  session: MeridianBrowserSession
): Promise<MeridianComposerTarget> => {
  const composer = await executeMeridianBrowserScript<{
    ok?: boolean;
    error?: string;
    textareaSelector?: string;
    submitButtonSelector?: string;
    composerValue?: string;
    pageText?: string;
    title?: string;
    href?: string;
    textareaRect?: { x?: number; y?: number; width?: number; height?: number };
  }>(
    session,
    `(() => {
      const textareas = Array.from(document.querySelectorAll('textarea,[role="textbox"],input')).filter(
        element => {
          const placeholder = String(element.getAttribute('placeholder') || '').toLowerCase();
          const aria = String(element.getAttribute('aria-label') || '').toLowerCase();
          return (
            placeholder.includes('ask me anything') ||
            placeholder.includes('spreadsheet') ||
            aria.includes('ask') ||
            aria.includes('message') ||
            element.tagName === 'TEXTAREA'
          );
        }
      );
      const textarea =
        textareas.find(element => String(element.getAttribute('placeholder') || '').length > 0) ||
        textareas[0] ||
        null;
      if (!(textarea instanceof HTMLElement)) {
        return { ok: false, error: 'Could not find Meridian copilot textarea' };
      }

      textarea.focus();
      textarea.click();
      if ('selectionStart' in textarea && typeof textarea['selectionStart'] === 'number') {
        try {
          const value = String('value' in textarea ? textarea.value || '' : '');
          textarea.setSelectionRange(value.length, value.length);
        } catch {
          // Ignore selection failures for non-input textboxes.
        }
      }

      const buttons = Array.from(document.querySelectorAll('button,[role="button"]')).filter(
        element => element instanceof HTMLElement
      );
      const textareaRect = textarea.getBoundingClientRect();
      const submitButton =
        buttons.find(button => button.classList.contains('submit-button')) ||
        buttons.find(button => {
          const rect = button.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          const label = [
            button.innerText || '',
            button.getAttribute('title') || '',
            button.getAttribute('aria-label') || '',
            button.className || '',
          ]
            .join(' ')
            .toLowerCase();
          const looksSubmit =
            label.includes('submit') || label.includes('send') || label.includes('↑');
          const isRightAligned = rect.x >= textareaRect.x + textareaRect.width - 80;
          const isNearComposer =
            rect.y >= textareaRect.y - 24 && rect.y <= textareaRect.y + textareaRect.height + 48;
          return looksSubmit && isRightAligned && isNearComposer;
        }) ||
        null;

      const textareaSelector =
        textarea.tagName === 'TEXTAREA'
          ? 'textarea'
          : textarea.getAttribute('role') === 'textbox'
            ? '[role="textbox"]'
            : textarea.tagName.toLowerCase();
      const submitButtonSelector =
        submitButton instanceof HTMLElement
          ? submitButton.classList.contains('submit-button')
            ? 'button.submit-button'
            : Array.from(submitButton.classList).length > 0
              ? 'button.' + Array.from(submitButton.classList).join('.')
              : 'button'
          : '';

      return {
        ok: true,
        textareaSelector,
        submitButtonSelector,
        composerValue: 'value' in textarea ? String(textarea.value || '') : '',
        pageText: String(document.body?.innerText || '').slice(-6000),
        title: document.title || '',
        href: location.href || '',
        textareaRect: {
          x: Number(textareaRect.left || 0),
          y: Number(textareaRect.top || 0),
          width: Number(textareaRect.width || 0),
          height: Number(textareaRect.height || 0),
        },
      };
    })()`,
    'Locate the Meridian composer and submit button inside the copilot frame',
    undefined,
    { frameUrlIncludes: 'copilot.meridian.ai' }
  );

  if (!composer?.ok || !parseString(composer.textareaSelector)) {
    throw new Error(
      parseString(composer?.error) || 'Could not resolve Meridian composer elements.'
    );
  }

  const textareaRect =
    composer.textareaRect &&
    typeof composer.textareaRect === 'object' &&
    typeof composer.textareaRect.x === 'number' &&
    typeof composer.textareaRect.y === 'number' &&
    typeof composer.textareaRect.width === 'number' &&
    typeof composer.textareaRect.height === 'number'
      ? {
          x: composer.textareaRect.x,
          y: composer.textareaRect.y,
          width: composer.textareaRect.width,
          height: composer.textareaRect.height,
        }
      : null;
  const clickPoint = textareaRect
    ? {
        x: Math.round(textareaRect.x + Math.max(12, Math.min(32, textareaRect.width / 4))),
        y: Math.round(textareaRect.y + Math.max(12, Math.min(24, textareaRect.height / 2))),
      }
    : undefined;

  return {
    frameUrlIncludes: 'copilot.meridian.ai',
    textareaSelector: parseString(composer.textareaSelector) || 'textarea',
    submitButtonSelector: parseString(composer.submitButtonSelector),
    composerValue: parseString(composer.composerValue) || '',
    pageText: parseString(composer.pageText) || '',
    title: parseString(composer.title),
    href: parseString(composer.href),
    clickPoint,
  };
};

const readMeridianComposerValue = async (
  session: MeridianBrowserSession,
  composer: MeridianComposerTarget
): Promise<string> => {
  const result = await executeMeridianBrowserScript<{ value?: string }>(
    session,
    `(() => {
      const textarea = document.querySelector(${JSON.stringify(composer.textareaSelector)});
      if (!textarea) return { value: '' };
      if ('value' in textarea) {
        return { value: String(textarea.value || '') };
      }
      return { value: String(textarea.innerText || '') };
    })()`,
    'Read the Meridian composer draft value',
    undefined,
    { frameUrlIncludes: composer.frameUrlIncludes }
  );
  return parseString(result?.value) || '';
};

const waitForMeridianSubmissionIdle = async (
  session: MeridianBrowserSession,
  composer: MeridianComposerTarget,
  prompt: string,
  timeoutMs: number
): Promise<void> => {
  const normalize = (value: string): string =>
    String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '')
      .trim();
  const normalizedPrompt = normalize(prompt);
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 45_000));
  let sawBusy = false;
  let clearedPollCount = 0;

  while (Date.now() < deadline) {
    const state = await executeMeridianBrowserScript<{
      submitDisabled?: boolean;
      submitLabel?: string;
      composerValue?: string;
      hasStopControl?: boolean;
      hasGeneratingIndicator?: boolean;
      hasBusyRegion?: boolean;
      bodyText?: string;
    }>(
      session,
      `(() => {
        const submitButton = document.querySelector(${JSON.stringify(composer.submitButtonSelector)});
        const textarea = document.querySelector(${JSON.stringify(composer.textareaSelector)});
        const visibleElements = Array.from(
          document.querySelectorAll('button,[role="button"],[aria-busy="true"],[data-state]')
        ).filter(element => {
          if (!(element instanceof HTMLElement)) return false;
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        const normalizeLabel = (value) =>
          String(value || '')
            .replace(/\\s+/g, ' ')
            .trim()
            .toLowerCase();
        const submitLabel =
          submitButton instanceof HTMLElement
            ? [
                submitButton.innerText || '',
                submitButton.getAttribute('title') || '',
                submitButton.getAttribute('aria-label') || '',
                submitButton.className || '',
              ]
                .join(' ')
                .trim()
            : '';
        const submitDisabled =
          submitButton instanceof HTMLElement
            ? submitButton.hasAttribute('disabled') ||
              submitButton.getAttribute('aria-disabled') === 'true'
            : false;
        const composerValue =
          textarea && 'value' in textarea
            ? String(textarea.value || '')
            : textarea instanceof HTMLElement
              ? String(textarea.innerText || '')
              : '';
        const bodyText = normalizeLabel(document.body?.innerText || '');
        const hasStopControl = visibleElements.some(element => {
          const label = normalizeLabel(
            [
              element.innerText || '',
              element.getAttribute('title') || '',
              element.getAttribute('aria-label') || '',
            ].join(' ')
          );
          return label === 'stop' || label === 'cancel' || label.includes('stop generating');
        }) || bodyText.includes(' generating... ') || bodyText.startsWith('generating... ') || bodyText.endsWith(' generating...');
        const hasGeneratingIndicator = visibleElements.some(element => {
          const label = normalizeLabel(element.innerText || '');
          return (
            label === 'generating...' ||
            label === 'generating' ||
            label === 'working...' ||
            label === 'working' ||
            label === 'thinking...' ||
            label === 'thinking'
          );
        }) || bodyText.includes('generating...');
        const hasBusyRegion = visibleElements.some(
          element =>
            element.getAttribute('aria-busy') === 'true' ||
            normalizeLabel(element.getAttribute('data-state')).includes('loading')
        ) || bodyText.includes('generating...') || bodyText.includes(' stop ');
        return {
          submitDisabled,
          submitLabel,
          composerValue,
          hasStopControl,
          hasGeneratingIndicator,
          hasBusyRegion,
          bodyText,
        };
      })()`,
      'Wait for Meridian to finish the current workbook action',
      undefined,
      { frameUrlIncludes: composer.frameUrlIncludes }
    );

    const submitLabel = parseString(state?.submitLabel)?.toLowerCase() || '';
    const submitDisabled = state?.submitDisabled === true;
    const buttonLooksBusy =
      submitDisabled ||
      submitLabel.includes('stop') ||
      submitLabel.includes('cancel') ||
      submitLabel.includes('working') ||
      state?.hasStopControl === true ||
      state?.hasGeneratingIndicator === true ||
      state?.hasBusyRegion === true;
    const composerValue = normalize(parseString(state?.composerValue) || '');
    const composerCleared = composerValue.length === 0 || composerValue !== normalizedPrompt;

    if (buttonLooksBusy) {
      sawBusy = true;
    }
    if (composerCleared) {
      clearedPollCount += 1;
    } else {
      clearedPollCount = 0;
    }

    if (
      (sawBusy && !buttonLooksBusy && composerCleared) ||
      (!sawBusy && composerCleared) ||
      (sawBusy && composerCleared && clearedPollCount >= 2)
    ) {
      await sleep(1200);
      return;
    }

    await sleep(500);
  }
};

const waitForMeridianWindowIdle = async (
  session: MeridianBrowserSession,
  timeoutMs: number
): Promise<void> => {
  const normalize = (value: string): string =>
    String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 45_000));
  let sawBusy = false;
  let idlePollCount = 0;

  while (Date.now() < deadline) {
    const state = await executeMeridianBrowserScript<{
      bodyText?: string;
      hasStopControl?: boolean;
      hasGeneratingIndicator?: boolean;
      hasBusyRegion?: boolean;
    }>(
      session,
      `(() => {
        const normalizeLabel = value =>
          String(value || '')
            .replace(/\\s+/g, ' ')
            .trim()
            .toLowerCase();
        const visibleElements = Array.from(document.querySelectorAll('*')).filter(element => {
          if (!(element instanceof HTMLElement)) return false;
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        const bodyText = normalizeLabel(document.body?.innerText || '');
        const hasStopControl = visibleElements.some(element => {
          const label = normalizeLabel(
            [
              element.innerText || '',
              element.getAttribute('title') || '',
              element.getAttribute('aria-label') || '',
            ].join(' ')
          );
          return label === 'stop' || label === 'cancel' || label.includes('stop generating');
        });
        const hasGeneratingIndicator =
          bodyText.includes('generating...') ||
          visibleElements.some(element => {
            const label = normalizeLabel(element.innerText || '');
            return (
              label === 'generating...' ||
              label === 'generating' ||
              label === 'working...' ||
              label === 'working' ||
              label === 'thinking...' ||
              label === 'thinking'
            );
          });
        const hasBusyRegion = visibleElements.some(
          element =>
            element.getAttribute('aria-busy') === 'true' ||
            normalizeLabel(element.getAttribute('data-state')).includes('loading')
        );
        return {
          bodyText,
          hasStopControl,
          hasGeneratingIndicator,
          hasBusyRegion,
        };
      })()`,
      'Wait for Meridian window activity to settle',
      undefined,
      { frameUrlIncludes: 'copilot.meridian.ai' }
    );

    const bodyText = normalize(parseString(state?.bodyText) || '');
    const busy =
      state?.hasStopControl === true ||
      state?.hasGeneratingIndicator === true ||
      state?.hasBusyRegion === true ||
      bodyText.includes('generating...');

    if (busy) {
      sawBusy = true;
      idlePollCount = 0;
    } else if (!sawBusy) {
      idlePollCount += 1;
      if (idlePollCount >= 2) {
        return;
      }
    } else {
      idlePollCount += 1;
      if (idlePollCount >= 2) {
        return;
      }
    }

    await sleep(1200);
  }
};

const applyMeridianPendingChangesIfPresent = async (
  session: MeridianBrowserSession,
  composer: MeridianComposerTarget,
  timeoutMs: number
): Promise<{ applied: boolean; label?: string }> => {
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 45_000));

  while (Date.now() < deadline) {
    const buttonState = await executeMeridianBrowserScript<{
      hasButton?: boolean;
      clicked?: boolean;
      label?: string;
      disabled?: boolean;
    }>(
      session,
      `(() => {
        const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const buttons = Array.from(document.querySelectorAll('button,[role="button"]')).filter(
          element => element instanceof HTMLElement
        );
        const acceptButton =
          buttons.find(button => {
            const label = normalize(
              [button.innerText || '', button.getAttribute('title') || '', button.getAttribute('aria-label') || ''].join(' ')
            );
            return label === 'accept all' || label === 'apply all' || label === 'apply changes';
          }) || null;
        if (!(acceptButton instanceof HTMLElement)) {
          return { hasButton: false, clicked: false, label: '' };
        }
        const label = [acceptButton.innerText || '', acceptButton.getAttribute('title') || '', acceptButton.getAttribute('aria-label') || '']
          .join(' ')
          .replace(/\\s+/g, ' ')
          .trim();
        const disabled =
          acceptButton.hasAttribute('disabled') ||
          acceptButton.getAttribute('aria-disabled') === 'true';
        if (disabled) {
          return { hasButton: true, clicked: false, label, disabled: true };
        }
        acceptButton.click();
        return { hasButton: true, clicked: true, label, disabled: false };
      })()`,
      'Apply Meridian workbook changes if an Accept all action is present',
      undefined,
      { frameUrlIncludes: composer.frameUrlIncludes }
    );

    if (buttonState?.clicked) {
      await sleep(300);
      await waitForMeridianSubmissionIdle(session, composer, '', Math.min(timeoutMs, 20_000));
      await sleep(1200);
      return {
        applied: true,
        label: parseString(buttonState.label) || 'Accept all',
      };
    }

    if (buttonState?.hasButton === false) {
      return { applied: false };
    }

    await sleep(800);
  }

  return { applied: false };
};

const submitMeridianComposer = async (
  session: MeridianBrowserSession,
  composer: MeridianComposerTarget
): Promise<void> => {
  const result = await executeMeridianBrowserScript<{ ok?: boolean; error?: string }>(
    session,
    `(() => {
      const textarea = document.querySelector(${JSON.stringify(composer.textareaSelector)});
      if (!(textarea instanceof HTMLElement)) {
        return { ok: false, error: 'Could not find Meridian composer textarea' };
      }
      const submitSelector = ${JSON.stringify(composer.submitButtonSelector || '')};
      const submitButton = submitSelector ? document.querySelector(submitSelector) : null;
      if (
        submitButton instanceof HTMLElement &&
        !submitButton.hasAttribute('disabled') &&
        submitButton.getAttribute('aria-disabled') !== 'true'
      ) {
        submitButton.click();
        return { ok: true, method: 'button' };
      }

      textarea.focus();
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        })
      );
      textarea.dispatchEvent(
        new KeyboardEvent('keypress', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        })
      );
      textarea.dispatchEvent(
        new KeyboardEvent('keyup', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        })
      );

      const form = textarea.closest('form');
      if (form instanceof HTMLFormElement) {
        if (typeof form.requestSubmit === 'function') {
          form.requestSubmit();
        } else {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
      }

      return { ok: true, method: submitButton instanceof HTMLElement ? 'button-disabled-fallback-enter' : 'enter' };
    })()`,
    'Submit the Meridian composer inside the copilot frame',
    undefined,
    { frameUrlIncludes: composer.frameUrlIncludes }
  );

  if (result?.ok !== true) {
    throw new Error(parseString(result?.error) || 'Failed to submit Meridian composer input.');
  }
};

const setMeridianComposerValue = async (
  session: MeridianBrowserSession,
  composer: MeridianComposerTarget,
  message: string
): Promise<string> => {
  const result = await executeMeridianBrowserScript<{ value?: string; error?: string }>(
    session,
    `(() => {
      const textarea = document.querySelector(${JSON.stringify(composer.textareaSelector)});
      if (!(textarea instanceof HTMLElement)) {
        return { error: 'Could not find Meridian composer textarea' };
      }
      textarea.focus();
      textarea.click();
      const nativeSetter = (() => {
        if ('value' in textarea) {
          const descriptor =
            Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement?.prototype || {}, 'value') ||
            Object.getOwnPropertyDescriptor(window.HTMLInputElement?.prototype || {}, 'value');
          return typeof descriptor?.set === 'function' ? descriptor.set : null;
        }
        return null;
      })();
      if (nativeSetter) {
        nativeSetter.call(textarea, ${JSON.stringify(message)});
      } else if ('value' in textarea) {
        textarea.value = ${JSON.stringify(message)};
      } else {
        textarea.textContent = ${JSON.stringify(message)};
      }
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      textarea.dispatchEvent(new Event('change', { bubbles: true }));
      if ('selectionStart' in textarea && typeof textarea['selectionStart'] === 'number') {
        try {
          const value = String('value' in textarea ? textarea.value || '' : textarea.innerText || '');
          textarea.setSelectionRange(value.length, value.length);
        } catch {
          // Ignore selection failures for non-input textboxes.
        }
      }
      return {
        value: 'value' in textarea ? String(textarea.value || '') : String(textarea.innerText || ''),
      };
    })()`,
    'Set the Meridian composer value directly inside the copilot frame',
    undefined,
    { frameUrlIncludes: composer.frameUrlIncludes }
  );
  if (parseString(result?.error)) {
    throw new Error(parseString(result?.error));
  }
  return parseString(result?.value) || '';
};

const waitForMeridianReply = async (
  session: MeridianBrowserSession,
  prompt: string,
  baselineChatHistory: ChatMessage[],
  timeoutMs: number
): Promise<MeridianReplySnapshot> => {
  const normalize = (value: string): string =>
    String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '')
      .trim();
  const ignored = [
    /^give me a second\.?$/i,
    /^thinking\.?$/i,
    /^working on it\.?$/i,
    /^planning next moves\.?$/i,
    /^thought for \d+(?:\.\d+)?(?:ms|s)\.?$/i,
  ];
  const expectedExactReply = normalize(extractExpectedExactReply(prompt) || '');
  const isPlaceholderReply = (value: string): boolean => {
    const normalizedValue = normalize(value);
    if (!normalizedValue) {
      return true;
    }
    if (ignored.some(pattern => pattern.test(normalizedValue))) {
      return true;
    }
    const lines = normalizeReplyLines(normalizedValue);
    if (lines.length === 0) {
      return true;
    }
    if (lines.length === 1) {
      const onlyLine = lines[0];
      if (/^(plan|draft|thinking|analysis|working|result|results|answer)\s*:\s*$/i.test(onlyLine)) {
        return true;
      }
      if (/^planning next moves\.?$/i.test(onlyLine)) {
        return true;
      }
      if (/^thought for \d+(?:\.\d+)?(?:ms|s)\.?$/i.test(onlyLine)) {
        return true;
      }
      if (/^[A-Z][A-Z0-9 _-]{0,16}:\s*$/.test(onlyLine)) {
        return true;
      }
    }
    return false;
  };
  const baselineAssistantMessages = baselineChatHistory
    .filter(entry => entry.role === 'assistant')
    .map(entry => entry.content);
  const baselineCounts = new Map<string, number>();
  for (const entry of baselineAssistantMessages.map(normalize).filter(Boolean)) {
    baselineCounts.set(entry, (baselineCounts.get(entry) || 0) + 1);
  }
  const normalizedPrompt = normalize(prompt);
  const baselinePromptCount = baselineChatHistory.filter(
    entry => entry.role === 'user' && normalize(entry.content) === normalizedPrompt
  ).length;
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 60_000));
  let stableReplyCandidate = '';
  let stableReplyPollCount = 0;

  let latestMessages: string[] = baselineAssistantMessages.slice();
  while (Date.now() < deadline) {
    const latestChatHistory = await readMeridianChatHistory(session);
    latestMessages = latestChatHistory
      .filter(entry => entry.role === 'assistant')
      .map(entry => entry.content);
    const filteredMessages = latestMessages
      .map(normalize)
      .filter(Boolean)
      .filter(text => text !== normalizedPrompt)
      .filter(text => !ignored.some(pattern => pattern.test(text)));
    const currentCounts = new Map<string, number>();
    for (const entry of filteredMessages) {
      currentCounts.set(entry, (currentCounts.get(entry) || 0) + 1);
    }
    const extraCounts = new Map<string, number>();
    for (const [entry, count] of currentCounts.entries()) {
      const baselineCount = baselineCounts.get(entry) || 0;
      if (count > baselineCount) {
        extraCounts.set(entry, count - baselineCount);
      }
    }

    if (expectedExactReply) {
      const matchedExactReply = filteredMessages.find(
        entry => normalize(entry) === expectedExactReply
      );
      if (matchedExactReply) {
        return {
          reply: matchedExactReply,
          pageText: latestMessages.join('\n\n'),
        };
      }
    }

    const promptEntryIndexes: number[] = [];
    latestChatHistory.forEach((entry, index) => {
      if (entry.role === 'user' && normalize(entry.content) === normalizedPrompt) {
        promptEntryIndexes.push(index);
      }
    });
    const activePromptIndex =
      promptEntryIndexes.length > baselinePromptCount
        ? promptEntryIndexes[baselinePromptCount]
        : undefined;

    let reply = '';
    if (activePromptIndex !== undefined) {
      const assistantRepliesAfterPrompt = latestChatHistory
        .slice(activePromptIndex + 1)
        .filter(entry => entry.role === 'assistant')
        .map(entry => normalize(entry.content))
        .filter(Boolean)
        .filter(text => !ignored.some(pattern => pattern.test(text)));
      for (let index = assistantRepliesAfterPrompt.length - 1; index >= 0; index -= 1) {
        const entry = assistantRepliesAfterPrompt[index];
        if (!isPlaceholderReply(entry)) {
          reply = entry;
          break;
        }
      }
    }

    if (!reply) {
      for (let index = filteredMessages.length - 1; index >= 0; index -= 1) {
        const entry = filteredMessages[index];
        const remaining = extraCounts.get(entry) || 0;
        if (remaining > 0 && !isPlaceholderReply(entry)) {
          reply = entry;
          break;
        }
      }
    }

    if (reply) {
      if (reply === stableReplyCandidate) {
        stableReplyPollCount += 1;
      } else {
        stableReplyCandidate = reply;
        stableReplyPollCount = 1;
      }

      if (stableReplyPollCount >= 2) {
        return {
          reply,
          pageText: latestMessages.join('\n\n'),
        };
      }
    } else {
      stableReplyCandidate = '';
      stableReplyPollCount = 0;
    }

    await sleep(1200);
  }

  return {
    reply: '',
    pageText: latestMessages.join('\n\n'),
  };
};

const waitForMeridianReplySafely = async (
  session: MeridianBrowserSession,
  prompt: string,
  baselineChatHistory: ChatMessage[],
  timeoutMs: number
): Promise<MeridianReplySnapshot> => {
  try {
    return await waitForMeridianReply(session, prompt, baselineChatHistory, timeoutMs);
  } catch {
    return {
      reply: '',
      pageText: '',
    };
  }
};

const revealMeridianTargetCell = async (
  session: MeridianBrowserSession,
  targetCell: string
): Promise<boolean> => {
  try {
    const result = await executeMeridianBrowserScript<{
      ok?: boolean;
      matched?: string;
      error?: string;
    }>(
      session,
      `(() => {
        const targetCell = ${JSON.stringify(targetCell)};
        const isElementVisible = element => {
          if (!(element instanceof HTMLElement)) return false;
          const style = window.getComputedStyle(element);
          if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };
        const candidates = Array.from(document.querySelectorAll('input,[role="textbox"],textarea'))
          .filter(isElementVisible)
          .map(element => {
            const rect = element.getBoundingClientRect();
            const value = 'value' in element ? String(element.value || '') : '';
            const meta = [
              value,
              element.getAttribute('placeholder') || '',
              element.getAttribute('aria-label') || '',
              element.getAttribute('name') || '',
              element.id || '',
              element.className || '',
            ]
              .join(' ')
              .toLowerCase();
            return { element, rect, value, meta };
          })
          .filter(entry => entry.rect.y < 220 && entry.rect.x < 320 && entry.rect.width <= 180);
        const target =
          candidates.find(entry => /^[A-Z]{1,4}\\d{1,7}$/.test(String(entry.value || '').trim())) ||
          candidates.find(entry => entry.meta.includes('name box')) ||
          candidates.find(entry => entry.meta.includes('cell')) ||
          candidates[0];
        if (!target || !(target.element instanceof HTMLElement)) {
          return { ok: false, error: 'Could not find Meridian name box / cell reference input.' };
        }
        target.element.focus();
        target.element.click();
        if ('value' in target.element) {
          target.element.value = targetCell;
          target.element.dispatchEvent(new Event('input', { bubbles: true }));
          target.element.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const keydown = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
        });
        const keyup = new KeyboardEvent('keyup', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
        });
        target.element.dispatchEvent(keydown);
        target.element.dispatchEvent(keyup);
        return { ok: true, matched: String(target.value || '') };
      })()`,
      `Reveal Meridian target cell ${targetCell} before final proof capture`,
      8_000
    );
    return parseBoolean(result?.ok) === true;
  } catch {
    return false;
  }
};

const extractExpectedExactReply = (prompt: string): string | undefined => {
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) return undefined;
  const match = normalizedPrompt.match(
    /reply with exactly:\s*[\"“]?(.+?)[\"”]?(?:\s+and nothing else\.?)?$/i
  );
  return match?.[1]?.trim() || undefined;
};

const normalizeReplyLines = (value: string): string[] => {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean)
    .filter(
      line =>
        !/^give me a second\.?$/i.test(line) &&
        !/^thinking\.?$/i.test(line) &&
        !/^working on it\.?$/i.test(line)
    );
};

const looksLikeWorkbookMutationPrompt = (prompt: string): boolean => {
  const normalizedPrompt = prompt.trim().toLowerCase();
  if (!normalizedPrompt) return false;
  return /(sheet|workbook|cell|row|column|grid|checker|board|insert|create|switch|format|data|price|diagonal)/.test(
    normalizedPrompt
  );
};

const extractRequestedVisibleCell = (prompt: string): string | undefined => {
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) return undefined;
  if (!/(visible on screen|keep .* visible|show .* on screen|scroll to)/i.test(normalizedPrompt)) {
    return undefined;
  }
  const match = normalizedPrompt.match(/\bcell\s+([A-Z]{1,4}\d{1,7})\b/i);
  return match?.[1]?.toUpperCase();
};

/**
 * View the Meridian AI app and capture a screenshot
 */
const viewApp = async (input: MeridianAppInput): Promise<ViewResult> => {
  let browserView: {
    windowId?: string;
    screenshotPath?: string;
    screenshotSessionAssetUri?: string;
    inspectionSummary?: string;
  } | null = null;
  let browserViewError: string | undefined;

  try {
    const session = await withTimeout(
      resolveMeridianBrowserSession(input),
      12_000,
      'Resolve Meridian browser session'
    );
    const canUseBrowserProof =
      Boolean(session.browserSessionId) || hasBrowserFrameRef(session.initialFrame || {});
    const captured = hasBrowserFrameRef(session.initialFrame || {})
      ? {
          frame: session.initialFrame || {},
          screenshotSize: resolveBrowserScreenshotSize(session.initialFrame || {}),
          source: 'browser_tabs',
        }
      : canUseBrowserProof
        ? await withTimeout(
            captureMeridianBrowserProof(
              session,
              'Capture the current Meridian window via attached debugger view'
            ),
            12_000,
            'Capture Meridian browser proof'
          )
        : {
            frame: {} as BrowserFrameRef,
            screenshotSize: undefined,
            source: 'none',
          };
    if (hasBrowserFrameRef(captured.frame)) {
      browserView = {
        windowId: session.windowId,
        screenshotPath: captured.frame.localPath,
        screenshotSessionAssetUri: captured.frame.sessionAssetUri,
        inspectionSummary: [
          session.windowId
            ? `Captured Meridian window ${session.windowId} via attached debugger ${captured.source.replace('browser_', '')} proof.`
            : `Captured Meridian via attached debugger ${captured.source.replace('browser_', '')} proof.`,
          hasBrowserFrameRef(captured.frame)
            ? 'Included a Meridian screenshot.'
            : 'No Meridian screenshot was available.',
        ]
          .filter((value): value is string => Boolean(value))
          .join(' '),
      };
    }
  } catch (error) {
    browserViewError = error instanceof Error ? error.message : String(error);
  }

  if (browserView) {
    return browserView;
  }

  const desktopView = await captureMeridianDesktopView(input);
  const title = parseString(desktopView.title);
  const inspectionSummary = [
    desktopView.windowId
      ? `Captured Meridian window ${desktopView.windowId} via desktop screenshot view.`
      : 'Captured Meridian via desktop screenshot view.',
    desktopView.screenshotSessionAssetUri || desktopView.screenshotPath
      ? 'Included a Meridian screenshot.'
      : 'No Meridian screenshot was available.',
    title ? `Title: ${title}.` : null,
    browserViewError ? `Debugger attach fallback reason: ${browserViewError}.` : null,
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ');

  return {
    windowId: desktopView.windowId,
    screenshotPath: desktopView.screenshotPath,
    screenshotSessionAssetUri: desktopView.screenshotSessionAssetUri,
    inspectionSummary,
  };
};

/**
 * Extract chat messages from the app UI using accessibility/OCR
 */
const extractChatHistory = async (input: MeridianAppInput): Promise<ChatMessage[]> => {
  const appId = await resolveMeridianAppId(input.windowId);
  // Use p1_codex_computer with OCR to read the chat content
  const ocrResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'view',
      appId,
      include_ocr: true,
      live_stream: false,
      ...(input.windowId ? { windowId: input.windowId } : {}),
    },
    reason: 'Extract chat text via OCR',
  });

  const ocrResult = unwrapToolResult(ocrResponse) || {};
  const firstWindow =
    Array.isArray(ocrResult.windows) && ocrResult.windows.length > 0 ? ocrResult.windows[0] : null;

  const ocrText =
    readToolResultString(readToolResultPath(firstWindow, 'vision', 'ocr', 'text')) ||
    readToolResultString(readToolResultPath(firstWindow, 'ocr', 'text')) ||
    '';

  // Parse chat messages from OCR text
  // This is a heuristic approach - adjust patterns based on actual Meridian UI
  const messages: ChatMessage[] = [];

  // Look for message patterns - typically alternating user/assistant blocks
  // Common patterns: "You:", "Assistant:", timestamps, message bubbles
  const lines = ocrText.split('\n').filter((l: string) => l.trim());

  let currentRole: 'user' | 'assistant' = 'user';
  let currentContent: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Detect role changes based on common patterns
    if (/^(you|user|me):/i.test(trimmed)) {
      if (currentContent.length > 0) {
        messages.push({ role: currentRole, content: currentContent.join('\n').trim() });
        currentContent = [];
      }
      currentRole = 'user';
      currentContent.push(trimmed.replace(/^(you|user|me):\s*/i, ''));
    } else if (/^(assistant|ai|meridian|bot):/i.test(trimmed)) {
      if (currentContent.length > 0) {
        messages.push({ role: currentRole, content: currentContent.join('\n').trim() });
        currentContent = [];
      }
      currentRole = 'assistant';
      currentContent.push(trimmed.replace(/^(assistant|ai|meridian|bot):\s*/i, ''));
    } else if (trimmed) {
      currentContent.push(trimmed);
    }
  }

  // Add last message
  if (currentContent.length > 0) {
    messages.push({ role: currentRole, content: currentContent.join('\n').trim() });
  }

  return messages;
};

/**
 * Send a message in the Meridian AI chat and optionally wait for reply
 */
const sendMessage = async (
  input: MeridianAppInput
): Promise<{
  sent: boolean;
  message?: string;
  aiReply?: string;
  error?: string;
  windowId?: string;
  browserSessionId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
  evidence?: ToolEvidence;
}> => {
  if (!input.message) {
    return { sent: false, error: 'message is required for send_message action' };
  }

  try {
    const workbookMutationPrompt = looksLikeWorkbookMutationPrompt(input.message);
    const session = await resolveMeridianBrowserSession(input);
    const beforeView = await captureMeridianProofWithDesktopFallback(
      session,
      input,
      'Capture Meridian before sending a chat message'
    );
    const baselineChatHistory = workbookMutationPrompt
      ? ([] as ChatMessage[])
      : await withTimeout(
          readMeridianChatHistory(session).catch(() => []),
          10_000,
          'Read Meridian baseline chat history'
        ).catch(() => [] as ChatMessage[]);
    const composer = await locateMeridianComposer(session);
    const browserTargetArgs = getBrowserTargetArgs(session);

    let composerValue = await readMeridianComposerValue(session, composer);
    if (
      normalizeComposerText(composerValue).length > 0 &&
      !composerMatchesMessage(composerValue, input.message)
    ) {
      composerValue = await setMeridianComposerValue(session, composer, '');
      await sleep(100);
    }

    composerValue = await setMeridianComposerValue(session, composer, input.message);
    await sleep(150);

    if (!composerMatchesMessage(composerValue, input.message)) {
      composerValue = await setMeridianComposerValue(session, composer, input.message);
    }

    if (!composerMatchesMessage(composerValue, input.message)) {
      composerValue = await readMeridianComposerValue(session, composer);
    }

    if (!composerMatchesMessage(composerValue, input.message)) {
      return await sendMessageViaDesktopFallbackSafely(
        {
          ...input,
          windowId: session.windowId,
        },
        `Meridian composer did not exactly match the intended message. Current draft: ${JSON.stringify(
          normalizeComposerText(composerValue)
        )}.`
      );
    }

    await submitMeridianComposer(session, composer);
    const timeoutMs = input.replyTimeoutMs || 30_000;
    await waitForMeridianSubmissionIdle(session, composer, input.message, timeoutMs);

    const evidence: ToolEvidence = {
      beforeSessionAssetUri: beforeView.frame.sessionAssetUri,
      beforeLocalPath: beforeView.frame.localPath,
    };

    if (input.waitForReply !== false) {
      const domReplySnapshot = workbookMutationPrompt
        ? {
            reply: '',
            pageText: '',
          }
        : await waitForMeridianReplySafely(session, input.message, baselineChatHistory, timeoutMs);
      const appliedChanges = await applyMeridianPendingChangesIfPresent(
        session,
        composer,
        timeoutMs
      );
      if (appliedChanges.applied) {
        await sleep(1500);
      }
      if (workbookMutationPrompt) {
        await sleep(Math.min(10_000, Math.max(3_000, Math.floor(timeoutMs / 6))));
        const lateAppliedChanges = await applyMeridianPendingChangesIfPresent(
          session,
          composer,
          Math.min(timeoutMs, 20_000)
        );
        if (lateAppliedChanges.applied) {
          await sleep(1500);
        }
        await waitForMeridianWindowIdle(session, Math.min(timeoutMs, 30_000));
        await waitForMeridianVisualIdle(
          {
            ...input,
            windowId: session.windowId,
          },
          Math.min(timeoutMs, 30_000)
        );
        const requestedVisibleCell = extractRequestedVisibleCell(input.message);
        if (requestedVisibleCell) {
          const revealed = await revealMeridianTargetCell(session, requestedVisibleCell);
          if (revealed) {
            await sleep(1500);
          }
        }
      }
      await sleep(1000);
      const finalView = await captureMeridianProofWithDesktopFallback(
        session,
        input,
        'Capture Meridian after the workbook action settled'
      );
      evidence.afterSessionAssetUri = finalView.frame.sessionAssetUri;
      evidence.afterLocalPath = finalView.frame.localPath;
      const inspectionSummary = [
        session.windowId
          ? `Captured Meridian window ${session.windowId} after the workbook action settled.`
          : 'Captured Meridian after the workbook action settled.',
        describeMeridianProofSource(finalView, {
          browserAvailableText: 'Included the final post-reply browser screenshot.',
          desktopAvailableText:
            'Included a desktop screenshot fallback after the workbook action settled.',
          missingText: 'No final Meridian screenshot was available.',
        }),
      ]
        .filter((value): value is string => Boolean(value))
        .join(' ');
      const reply = parseString(domReplySnapshot.reply) || '';
      const finalInspectionSummary = [
        inspectionSummary,
        appliedChanges.applied
          ? `${appliedChanges.label || 'Accept all'} was applied before the final proof capture.`
          : null,
      ]
        .filter(Boolean)
        .join(' ');
      if (reply) {
        return {
          sent: true,
          message: input.message,
          aiReply: reply,
          windowId: session.windowId,
          browserSessionId: session.browserSessionId,
          screenshotPath: finalView.frame.localPath,
          screenshotSessionAssetUri: finalView.frame.sessionAssetUri,
          inspectionSummary: finalInspectionSummary,
          evidence,
        };
      }
      return {
        sent: true,
        message: input.message,
        windowId: session.windowId,
        browserSessionId: session.browserSessionId,
        screenshotPath: finalView.frame.localPath,
        screenshotSessionAssetUri: finalView.frame.sessionAssetUri,
        inspectionSummary: [
          finalInspectionSummary,
          'No stable Meridian reply text was extracted before timeout; use the returned screenshot as the primary proof surface.',
        ]
          .filter(Boolean)
          .join(' '),
        evidence,
      };
    }

    if (input.waitMs) {
      await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
    } else {
      await sleep(DEFAULT_WAIT_MS);
    }

    const finalView = await captureMeridianProofWithDesktopFallback(
      session,
      input,
      'Capture Meridian after sending a chat message'
    );
    evidence.afterSessionAssetUri = finalView.frame.sessionAssetUri;
    evidence.afterLocalPath = finalView.frame.localPath;
    const inspectionSummary = [
      session.windowId
        ? `Captured Meridian window ${session.windowId} after sending a message.`
        : 'Captured Meridian after sending a message.',
      describeMeridianProofSource(finalView, {
        browserAvailableText: 'Included the post-send browser screenshot.',
        desktopAvailableText: 'Included a desktop screenshot fallback after sending the message.',
        missingText: 'No post-send Meridian screenshot was available.',
      }),
    ]
      .filter((value): value is string => Boolean(value))
      .join(' ');

    return {
      sent: true,
      message: input.message,
      windowId: session.windowId,
      browserSessionId: session.browserSessionId,
      screenshotPath: finalView.frame.localPath,
      screenshotSessionAssetUri: finalView.frame.sessionAssetUri,
      inspectionSummary,
      evidence,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error ?? 'Unknown error');
    return await sendMessageViaDesktopFallbackSafely(
      input,
      `Meridian debugger-backed send failed. ${errorMessage}`
    );
  }
};

/**
 * Ask Meridian with the simple contract: optional windowId, screenshot evidence, and AI reply.
 */
const askMeridian = async (
  input: MeridianAppInput
): Promise<{
  sent: boolean;
  message?: string;
  aiReply?: string;
  error?: string;
  windowId?: string;
  browserSessionId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
  evidence?: ToolEvidence;
}> => {
  if (!input.message) {
    return { sent: false, error: 'message is required for ask_meridian action' };
  }

  const captureFailureProof = async (
    failureReason: string
  ): Promise<{
    sent: boolean;
    message?: string;
    aiReply?: string;
    error?: string;
    windowId?: string;
    browserSessionId?: string;
    screenshotPath?: string;
    screenshotSessionAssetUri?: string;
    inspectionSummary?: string;
    evidence?: ToolEvidence;
  }> => {
    const viewResult = await viewApp({
      ...input,
      action: 'view',
    }).catch(() => null);
    return {
      sent: false,
      message: input.message,
      error: failureReason,
      windowId: viewResult?.windowId || input.windowId,
      screenshotPath: viewResult?.screenshotPath,
      screenshotSessionAssetUri: viewResult?.screenshotSessionAssetUri,
      inspectionSummary: [
        viewResult?.inspectionSummary,
        'Debugger-backed Meridian send failed; returned same-window proof without desktop-input fallback.',
      ]
        .filter((value): value is string => Boolean(value))
        .join(' '),
    };
  };

  try {
    const sendResult = await sendMessage({
      ...input,
      waitForReply: true,
    });
    if (sendResult.sent) {
      return sendResult;
    }
    return await captureFailureProof(
      sendResult.error || 'Meridian debugger-backed send did not complete successfully.'
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return await captureFailureProof(
      `Meridian ask_meridian failed before the debugger-backed flow completed. ${errorMessage}`
    );
  }
};

/**
 * Export the current sheet/data as CSV
 * Uses keyboard shortcuts or menu navigation to trigger export
 */
const exportCsv = async (
  input: MeridianAppInput
): Promise<{ csvData?: string; csvPath?: string; error?: string }> => {
  // Ensure app is open and focused
  await openApp(input);
  const appId = await resolveMeridianAppId(input.windowId);
  await sleep(DEFAULT_WAIT_MS);

  // Try keyboard shortcut for export (Cmd+Shift+E is common)
  // Or navigate via menu: File > Export > CSV
  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'key',
      event: 'press',
      key: 'e',
      modifiers: {
        command: true,
        shift: true,
      },
      appId,
      ...(input.windowId ? { windowId: input.windowId } : {}),
    },
    reason: 'Trigger export via keyboard shortcut',
  });
  await sleep(1000);

  // Check if an export dialog appeared by looking for save dialog elements
  const viewResponse = await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'view',
      appId,
      include_ocr: true,
    },
    reason: 'Check for export dialog',
  });

  const viewResult = unwrapToolResult(viewResponse) || {};
  const firstWindow =
    Array.isArray(viewResult.windows) && viewResult.windows.length > 0
      ? viewResult.windows[0]
      : null;

  // Look for CSV option or file save dialog
  const elements = firstWindow?.vision?.elements || [];
  const csvOption = elements.find((el: any) => {
    const label = (el.l || el.t || '').toLowerCase();
    return label.includes('csv') || label.includes('export') || label.includes('save');
  });

  if (csvOption) {
    // Click the CSV option if found
    const bounds = csvOption.b;
    if (bounds) {
      await runTool({
        toolName: 'p1_codex_computer',
        args: {
          action: 'click',
          x: bounds[0] + bounds[2] / 2,
          y: bounds[1] + bounds[3] / 2,
          appId,
        },
        reason: 'Click CSV export option',
      });
      await sleep(500);
    }
  }

  // If formulas should be included, look for that option
  if (input.includeFormulas) {
    const formulaOption = elements.find((el: any) => {
      const label = (el.l || el.t || '').toLowerCase();
      return label.includes('formula') || label.includes('include formula');
    });

    if (formulaOption?.b) {
      await runTool({
        toolName: 'p1_codex_computer',
        args: {
          action: 'click',
          x: formulaOption.b[0] + formulaOption.b[2] / 2,
          y: formulaOption.b[1] + formulaOption.b[3] / 2,
          appId,
        },
        reason: 'Enable include formulas option',
      });
      await sleep(300);
    }
  }

  // Press Enter to confirm export
  await runTool({
    toolName: 'p1_codex_computer',
    args: {
      action: 'type',
      text: '',
      appId,
      submit_command: true,
    },
    reason: 'Confirm export',
  });
  await sleep(1000);

  // Try to read the exported file from clipboard or recent downloads
  // For now, indicate the export was triggered
  return {
    csvPath: path.join(DEFAULT_DOWNLOADS_DIR, 'meridian_export.csv'),
    error: 'Export triggered - check Downloads folder for the CSV file',
  };
};

/**
 * Get full chat history
 */
const getChatHistory = async (
  input: MeridianAppInput
): Promise<{ history: ChatMessage[]; error?: string }> => {
  const history = await extractChatHistory(input);
  return { history };
};

/**
 * Click at explicit coordinates
 */
const clickElement = async (
  input: MeridianAppInput
): Promise<{ clicked?: { x: number; y: number }; error?: string }> => {
  if (input.x === undefined || input.y === undefined) {
    return {
      error:
        'x and y are required for Meridian click. If Meridian automation is unreliable, use browser tools as the fallback for window-targeted interactions.',
    };
  }

  try {
    const session = await resolveMeridianBrowserSession(input);
    await runBrowserTool(
      {
        action: 'click',
        windowId: session.windowId,
        x: input.x,
        y: input.y,
      },
      `Click Meridian at (${input.x}, ${input.y}) via CDP`,
      session.browserSessionId
    );
  } catch (error) {
    const appId = await resolveMeridianAppId(input.windowId);
    await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'click',
        x: input.x,
        y: input.y,
        appId,
        ...(input.windowId ? { windowId: input.windowId } : {}),
      },
      reason: `Click at (${input.x}, ${input.y})`,
    });
  }

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  }

  return { clicked: { x: input.x, y: input.y } };
};

/**
 * Type text into the app
 */
const typeText = async (input: MeridianAppInput): Promise<{ typed?: string; error?: string }> => {
  if (!input.text) {
    return { error: 'text is required for type action' };
  }

  try {
    const session = await resolveMeridianBrowserSession(input);
    await runBrowserTool(
      {
        action: 'type_text',
        ...getBrowserTargetArgs(session),
        text: input.text,
        clear_before_type: false,
        ...(input.submit ? { submit_command: true } : {}),
      },
      `Type Meridian text via CDP: ${input.text.slice(0, 30)}${input.text.length > 30 ? '...' : ''}`,
      session.browserSessionId
    );
  } catch {
    const appId = await resolveMeridianAppId(input.windowId);
    await runTool({
      toolName: 'p1_codex_computer',
      args: {
        action: 'type',
        text: input.text,
        appId,
        ...(input.windowId ? { windowId: input.windowId } : {}),
        ...(input.submit ? { submit_command: true } : {}),
      },
      reason: `Type text: ${input.text.slice(0, 30)}${input.text.length > 30 ? '...' : ''}`,
    });
  }

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  }

  return { typed: input.text };
};

const outputJson = (payload: MeridianAppOutput) => {
  console.log(JSON.stringify(payload, null, 2));
};

/**
 * Main entry point
 */
async function main(): Promise<void> {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let output: MeridianAppOutput = {
    success: false,
    action: input.action,
    appId: MERIDIAN_PRIMARY_APP_ID,
  };

  try {
    switch (input.action) {
      case 'open': {
        const actionOutput = await runOpenAction({ input, openApp });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'new_window': {
        const newWindowTimeoutMs = Math.max(8_000, Math.min((input.waitMs ?? 8_000) * 2, 20_000));
        const actionOutput = await withTimeout(
          runNewWindowAction({ input, openNewWindow }),
          newWindowTimeoutMs,
          'Meridian new_window'
        );
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'view': {
        const actionOutput = await runViewAction({ input, viewApp });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'send_message': {
        const actionOutput = await runSendMessageAction({ input, sendMessage });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'ask_meridian': {
        const actionOutput = await runAskMeridianAction({ input, askMeridian });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'get_chat_history': {
        const actionOutput = await runGetChatHistoryAction({ input, getChatHistory });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'export_csv': {
        const actionOutput = await runExportCsvAction({ input, exportCsv });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'click': {
        const actionOutput = await runClickAction({ input, clickElement });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      case 'type': {
        const actionOutput = await runTypeAction({ input, typeText });
        output = { ...output, ...(actionOutput as MeridianAppOutput) };
        break;
      }

      default:
        output.error = `Unknown action: ${input.action}`;
    }
  } catch (error) {
    output.success = false;
    output.error = error instanceof Error ? error.message : String(error);
  }

  output.appId = await resolveMeridianAppId(output.windowId).catch(() => output.appId);

  outputJson(output);
  process.exit(output.success ? 0 : 1);
}

main().catch(error => {
  console.log(
    JSON.stringify(
      {
        success: false,
        action: 'unknown',
        appId: MERIDIAN_PRIMARY_APP_ID,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2
    )
  );
  process.exit(1);
});
