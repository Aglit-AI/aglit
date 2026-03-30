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
import { spawnSync } from 'node:child_process';
import { imageSize } from 'image-size';
import { resolveToolInput } from './shared/args.js';
import { runTool, sleep, unwrapToolResult } from './shared/runtime.js';
import { runViewAction } from './actions/view.js';
import { runOpenAction } from './actions/open.js';
import { runAskMeridianAction } from './actions/ask-meridian.js';
import { runSendMessageAction } from './actions/send-message.js';
import { runClickAction } from './actions/click.js';
import { runTypeAction } from './actions/type.js';
import { runExportCsvAction } from './actions/export-csv.js';
import { runGetChatHistoryAction } from './actions/get-chat-history.js';
import { runNewWindowAction } from './actions/new-window.js';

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

type MeridianComposerTarget = {
  frameUrlIncludes: string;
  textareaSelector: string;
  submitButtonSelector: string;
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
    toolName: 'p1_desktop',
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
      toolName: 'p1_desktop',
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

const resolveScreenshotSize = (value: unknown): ScreenshotSize | undefined => {
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  try {
    const dimensions = imageSize(value);
    if (
      typeof dimensions.width === 'number' &&
      Number.isFinite(dimensions.width) &&
      dimensions.width > 0 &&
      typeof dimensions.height === 'number' &&
      Number.isFinite(dimensions.height) &&
      dimensions.height > 0
    ) {
      return { width: dimensions.width, height: dimensions.height };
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
    toolName: 'p1_desktop',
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
      toolName: 'p1_desktop',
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

const resolveMeridianWindowIdFromDesktopView = async (
  options: {
    windowId?: string;
  } = {}
): Promise<string | undefined> => {
  const preferredWindowId = parseString(options.windowId);
  const { rankedWindows, listResult } = await listRankedMeridianWindows(preferredWindowId);
  if (preferredWindowId) {
    const explicitlyRequestedWindow = rankedWindows.find(
      entry => parseString(entry.window?.windowId) === preferredWindowId
    )?.window;
    return (
      parseString(explicitlyRequestedWindow?.windowId) ||
      parseString(rankedWindows[0]?.window?.windowId) ||
      parseString(listResult.windowId) ||
      preferredWindowId
    );
  }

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
    toolName: 'p1_desktop',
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
      toolName: 'p1_desktop',
      args: {
        action: 'select_menu',
        appId,
        menuPath,
        ...(previousWindowId ? { windowId: previousWindowId } : {}),
      },
      reason,
      // Meridian exposes a stable File > New Window app-menu action. Treat window creation as
      // an explicitly approved mutating action so the desktop layer preserves the user gesture.
      userInitiated: true,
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
      toolName: 'p1_desktop',
      args: {
        action: 'key',
        event: 'press',
        key: 'n',
        modifiers: {
          command: true,
        },
        appId,
        ...(previousWindowId ? { windowId: previousWindowId } : {}),
      },
      reason: 'Open a new Meridian window via the app shortcut',
      // New-window creation is an explicitly approved mutating action. Preserve user-gesture
      // semantics for the keyed shortcut so Meridian receives the Cmd+N event reliably.
      userInitiated: true,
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
    toolName: 'p1_browser',
    args: browserArgs,
    reason,
    userInitiated,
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

  let lastError: string | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const liveWindowId =
        (await resolveLiveMeridianWindowId(requestedWindowId)) || requestedWindowId;
      const attachResult = await runBrowserTool(
        {
          action: 'attach_debugger',
          windowId: liveWindowId,
          openInBackground: true,
          background: true,
          active: false,
          allowElectronRelaunchRecovery: true,
        },
        'Attach CDP debugger to the Meridian desktop window'
      );

      const attachedWindowId =
        parseString(attachResult.windowId) ||
        (await resolveLiveMeridianWindowId(parseString(attachResult.windowId) || liveWindowId)) ||
        liveWindowId;
      const browserSessionId = parseString(attachResult.sessionId);
      if (!browserSessionId) {
        throw new Error('Debugger attach did not return a browser session id.');
      }
      if (attachedWindowId && attachedWindowId !== liveWindowId) {
        throw new Error(
          `Attached to Meridian window ${attachedWindowId} instead of requested window ${liveWindowId}.`
        );
      }

      let tabId: number | undefined;
      let initialFrame: BrowserFrameRef | undefined;
      try {
        const listTabsResult = await runBrowserTool(
          {
            action: 'list_tabs',
            windowId: attachedWindowId,
          },
          'Resolve the active Meridian debugger tab',
          browserSessionId
        );
        const tabs = extractBrowserTabs(listTabsResult);
        const activeTab =
          tabs.find(tab => tab.isActive === true) ||
          tabs.find(tab => parseTabId(tab.tabId) !== undefined) ||
          null;
        tabId = parseTabId(activeTab?.tabId);
        const frame = extractBrowserFrameRef(listTabsResult);
        if (hasBrowserFrameRef(frame)) {
          initialFrame = frame;
        }
      } catch {
        tabId = undefined;
      }

      return {
        windowId: attachedWindowId,
        browserSessionId,
        tabId,
        // Keep browser actions anchored to the resolved OS window id and pass tabId separately.
        // Using the numeric tab id as the browser windowId causes debugger-backed view capture
        // to miss the real Meridian window and fall back to brittle desktop capture.
        browserTargetWindowId: attachedWindowId,
        initialFrame,
      };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await sleep(1_000 * (attempt + 1));
    }
  }

  throw new Error(lastError || 'Failed to attach CDP debugger to Meridian.');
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
      source: 'browser_view',
      args: {
        action: 'view',
        windowId: session.browserTargetWindowId || session.windowId,
        ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
      },
      reason,
    },
    {
      source: 'browser_tabs',
      args: {
        action: 'list_tabs',
        windowId: session.browserTargetWindowId || session.windowId,
        ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
        includeAllWindows: false,
      },
      reason: 'Reuse the latest Meridian browser frame from the attached debugger tab session',
    },
    {
      source: 'browser_windows',
      args: {
        action: 'list_windows',
        windowId: session.browserTargetWindowId || session.windowId,
        ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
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

const executeMeridianBrowserScript = async <T>(
  session: MeridianBrowserSession,
  code: string,
  reason: string,
  timeoutMs?: number,
  options?: { frameUrlIncludes?: string }
): Promise<T> => {
  const jsResult = await runBrowserTool(
    {
      action: 'execute_javascript',
      windowId: session.browserTargetWindowId || session.windowId,
      ...(typeof session.tabId === 'number' ? { tabId: session.tabId } : {}),
      code,
      ...(timeoutMs ? { timeout: timeoutMs } : {}),
      ...(options?.frameUrlIncludes ? { frameUrlIncludes: options.frameUrlIncludes } : {}),
    },
    reason,
    session.browserSessionId
  );
  return extractBrowserReturnValue(jsResult) as T;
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

      if (!(submitButton instanceof HTMLElement)) {
        return { ok: false, error: 'Could not find Meridian submit button' };
      }

      const textareaSelector =
        textarea.tagName === 'TEXTAREA'
          ? 'textarea'
          : textarea.getAttribute('role') === 'textbox'
            ? '[role="textbox"]'
            : textarea.tagName.toLowerCase();
      const submitButtonSelector = submitButton.classList.contains('submit-button')
        ? 'button.submit-button'
        : Array.from(submitButton.classList).length > 0
          ? 'button.' + Array.from(submitButton.classList).join('.')
          : 'button';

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

  if (
    !composer?.ok ||
    !parseString(composer.textareaSelector) ||
    !parseString(composer.submitButtonSelector)
  ) {
    throw new Error(
      parseString(composer?.error) || 'Could not resolve Meridian composer elements.'
    );
  }

  const iframeRect = await executeMeridianBrowserScript<{
    rect?: { x?: number; y?: number; width?: number; height?: number };
  }>(
    session,
    `(() => {
      const frames = Array.from(document.querySelectorAll('iframe'));
      const frame = frames.find(candidate => {
        const src = String(candidate.getAttribute('src') || '').toLowerCase();
        const title = String(candidate.getAttribute('title') || '').toLowerCase();
        return src.includes('copilot.meridian.ai') || title.includes('copilot');
      });
      if (!(frame instanceof HTMLIFrameElement)) {
        return { rect: undefined };
      }
      const rect = frame.getBoundingClientRect();
      return {
        rect: {
          x: Number(rect.left || 0),
          y: Number(rect.top || 0),
          width: Number(rect.width || 0),
          height: Number(rect.height || 0),
        },
      };
    })()`,
    'Locate the Meridian copilot iframe inside the app window'
  );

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
  const topFrameRect =
    iframeRect?.rect &&
    typeof iframeRect.rect === 'object' &&
    typeof iframeRect.rect.x === 'number' &&
    typeof iframeRect.rect.y === 'number'
      ? {
          x: iframeRect.rect.x,
          y: iframeRect.rect.y,
          width: typeof iframeRect.rect.width === 'number' ? iframeRect.rect.width : Number.NaN,
          height: typeof iframeRect.rect.height === 'number' ? iframeRect.rect.height : Number.NaN,
        }
      : null;
  const clickPoint =
    textareaRect && topFrameRect
      ? {
          x: Math.round(
            topFrameRect.x + textareaRect.x + Math.max(12, Math.min(32, textareaRect.width / 4))
          ),
          y: Math.round(
            topFrameRect.y + textareaRect.y + Math.max(12, Math.min(24, textareaRect.height / 2))
          ),
        }
      : undefined;

  return {
    frameUrlIncludes: 'copilot.meridian.ai',
    textareaSelector: parseString(composer.textareaSelector) || 'textarea',
    submitButtonSelector: parseString(composer.submitButtonSelector) || 'button.submit-button',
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
    }>(
      session,
      `(() => {
        const submitButton = document.querySelector(${JSON.stringify(composer.submitButtonSelector)});
        const textarea = document.querySelector(${JSON.stringify(composer.textareaSelector)});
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
        return { submitDisabled, submitLabel, composerValue };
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
      submitLabel.includes('working');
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
      const submitButton = document.querySelector(${JSON.stringify(composer.submitButtonSelector)});
      if (!(submitButton instanceof HTMLElement)) {
        return { ok: false, error: 'Could not find Meridian submit button' };
      }
      if (
        submitButton.hasAttribute('disabled') ||
        submitButton.getAttribute('aria-disabled') === 'true'
      ) {
        return { ok: false, error: 'Meridian submit button is disabled' };
      }
      submitButton.click();
      return { ok: true };
    })()`,
    'Click the Meridian submit button inside the copilot frame',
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
  const ignored = [/^give me a second\.?$/i, /^thinking\.?$/i, /^working on it\.?$/i];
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
    const captured = hasBrowserFrameRef(session.initialFrame || {})
      ? {
          frame: session.initialFrame || {},
          screenshotSize: resolveBrowserScreenshotSize(session.initialFrame || {}),
          source: 'browser_tabs',
        }
      : await withTimeout(
          captureMeridianBrowserProof(
            session,
            'Capture the current Meridian window via attached debugger view'
          ),
          12_000,
          'Capture Meridian browser proof'
        );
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
  // Use p1_desktop with OCR to read the chat content
  const ocrResponse = await runTool({
    toolName: 'p1_desktop',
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

  const ocrText = firstWindow?.vision?.ocr?.text || firstWindow?.ocr?.text || '';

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

  const session = await resolveMeridianBrowserSession(input);
  const beforeView = await captureMeridianBrowserProof(
    session,
    'Capture Meridian before sending a chat message'
  );
  const baselineChatHistory = await readMeridianChatHistory(session);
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

  if (composer.clickPoint) {
    await runBrowserTool(
      {
        action: 'click',
        ...browserTargetArgs,
        x: composer.clickPoint.x,
        y: composer.clickPoint.y,
      },
      'Focus the Meridian composer via CDP click',
      session.browserSessionId
    );
    await sleep(150);
  }

  composerValue = await setMeridianComposerValue(session, composer, input.message);
  await sleep(150);

  if (!composerMatchesMessage(composerValue, input.message) && composer.clickPoint) {
    await runBrowserTool(
      {
        action: 'click',
        ...browserTargetArgs,
        x: composer.clickPoint.x,
        y: composer.clickPoint.y,
      },
      'Retry focusing the Meridian composer via CDP click',
      session.browserSessionId
    );
    await sleep(150);
    composerValue = await setMeridianComposerValue(session, composer, input.message);
  }

  if (!composerMatchesMessage(composerValue, input.message)) {
    composerValue = await readMeridianComposerValue(session, composer);
  }

  if (!composerMatchesMessage(composerValue, input.message)) {
    return {
      sent: false,
      message: input.message,
      error: `Meridian composer did not exactly match the intended message. Current draft: ${JSON.stringify(
        normalizeComposerText(composerValue)
      )}`,
      windowId: session.windowId,
      browserSessionId: session.browserSessionId,
    };
  }

  await submitMeridianComposer(session, composer);
  const timeoutMs = input.replyTimeoutMs || 30_000;
  await waitForMeridianSubmissionIdle(session, composer, input.message, timeoutMs);

  const evidence: ToolEvidence = {
    beforeSessionAssetUri: beforeView.frame.sessionAssetUri,
    beforeLocalPath: beforeView.frame.localPath,
  };

  // Wait for AI reply if requested
  if (input.waitForReply !== false) {
    const domReplySnapshot = await waitForMeridianReplySafely(
      session,
      input.message,
      baselineChatHistory,
      timeoutMs
    );
    const appliedChanges = await applyMeridianPendingChangesIfPresent(session, composer, timeoutMs);
    if (appliedChanges.applied) {
      await sleep(1500);
    }
    await sleep(1000);
    const finalView = await captureMeridianBrowserProof(
      session,
      'Capture Meridian after the workbook action settled'
    );
    evidence.afterSessionAssetUri = finalView.frame.sessionAssetUri;
    evidence.afterLocalPath = finalView.frame.localPath;
    const inspectionSummary = [
      session.windowId
        ? `Captured Meridian window ${session.windowId} after the workbook action settled.`
        : 'Captured Meridian after the workbook action settled.',
      hasBrowserFrameRef(finalView.frame)
        ? 'Included the final post-reply browser screenshot.'
        : 'No final browser screenshot was available.',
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

  const finalView = await captureMeridianBrowserProof(
    session,
    'Capture Meridian after sending a chat message'
  );
  evidence.afterSessionAssetUri = finalView.frame.sessionAssetUri;
  evidence.afterLocalPath = finalView.frame.localPath;
  const inspectionSummary = [
    session.windowId
      ? `Captured Meridian window ${session.windowId} after sending a message.`
      : 'Captured Meridian after sending a message.',
    hasBrowserFrameRef(finalView.frame)
      ? 'Included the post-send browser screenshot.'
      : 'No post-send browser screenshot was available.',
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

  return sendMessage({
    ...input,
    waitForReply: true,
  });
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
    toolName: 'p1_desktop',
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
    toolName: 'p1_desktop',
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
        toolName: 'p1_desktop',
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
        toolName: 'p1_desktop',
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
    toolName: 'p1_desktop',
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
      toolName: 'p1_desktop',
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
      toolName: 'p1_desktop',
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
