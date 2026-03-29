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

const readMeridianAssistantMessages = async (
  session: MeridianBrowserSession
): Promise<string[]> => {
  const result = await executeMeridianBrowserScript<{ messages?: string[] }>(
    session,
    `(() => {
      const normalize = value =>
        String(value || '')
          .replace(/\\u00a0/g, ' ')
          .replace(/\\r/g, '')
          .trim();
      const selectors = [
        '.message-item.message-item-assistant .message-text',
        '.message-item.message-item-assistant .meridian-streamdown',
        '.message-item.message-item-assistant p',
        '.message-container.assistant-message-no-bubble .message-text',
        '.message-container.assistant-message-no-bubble .meridian-streamdown',
        '.message-container.assistant-message-no-bubble p',
      ];
      const seen = new Set();
      const messages = [];
      for (const selector of selectors) {
        for (const element of document.querySelectorAll(selector)) {
          const text = normalize(element.innerText || element.textContent || '');
          if (!text || seen.has(text)) continue;
          seen.add(text);
          messages.push(text);
        }
      }
      return { messages };
    })()`,
    'Read Meridian assistant messages from the copilot frame',
    undefined,
    { frameUrlIncludes: 'copilot.meridian.ai' }
  );

  return Array.isArray(result?.messages)
    ? (result.messages.map(message => parseString(message)).filter(Boolean) as string[])
    : [];
};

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

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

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
  const availableWindows = Array.isArray(listResult.windows) ? listResult.windows : [];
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
  const explicitlyRequestedWindow = preferredWindowId
    ? rankedWindows.find(entry => parseString(entry.window?.windowId) === preferredWindowId)?.window
    : null;
  const preferredWindow = explicitlyRequestedWindow ?? rankedWindows[0]?.window ?? null;

  return parseString(preferredWindow?.windowId) || parseString(listResult.windowId);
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

const readMeridianOcrText = async (windowId?: string): Promise<string> => {
  const liveWindowId = await resolveLiveMeridianWindowId(windowId);
  const appId = await resolveMeridianAppId(liveWindowId || windowId);
  const ocrResponse = await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'view',
      appId,
      include_ocr: true,
      live_stream: false,
      ...(liveWindowId ? { windowId: liveWindowId } : {}),
    },
    reason: 'Read Meridian screen text via OCR',
  });

  const ocrResult = unwrapToolResult(ocrResponse) || {};
  const windows = Array.isArray(ocrResult.windows) ? ocrResult.windows : [];
  const primaryWindow =
    windows
      .map((window: any) => {
        const bounds = toWindowBounds(window?.bounds);
        const area = bounds ? bounds.width * bounds.height : 0;
        return { window, area };
      })
      .sort((a: { area: number }, b: { area: number }) => b.area - a.area)[0]?.window ?? null;

  return (
    parseString(primaryWindow?.vision?.ocr?.text) ||
    parseString(primaryWindow?.ocr?.text) ||
    parseString(ocrResult?.ocr?.text) ||
    ''
  );
};

const captureMeridianDesktopView = async (
  input: MeridianAppInput
): Promise<DesktopWindowCapture> => {
  const openResult = input.windowId ? { windowId: input.windowId } : await openApp(input);
  const windowId =
    input.windowId ||
    openResult.windowId ||
    (await resolveMeridianWindowIdFromDesktopView({ windowId: input.windowId })) ||
    undefined;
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
  const firstWindow =
    Array.isArray(viewResult.windows) && viewResult.windows.length > 0
      ? viewResult.windows[0]
      : null;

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
  const appId = await resolveMeridianAppId(previousWindowId);
  const beforeWindowIds = new Set(await listMeridianWindowIds());

  await runTool({
    toolName: 'p1_desktop',
    args: {
      action: 'select_menu',
      appId,
      live_stream: false,
      menuPath: ['File', 'New Window'],
      ...(previousWindowId ? { windowId: previousWindowId } : {}),
    },
    reason: 'Open a new Meridian window via File > New Window',
  });

  const deadline = Date.now() + Math.max(2_000, Math.min(input.waitMs ?? 8_000, 15_000));
  let fallbackWindowId: string | undefined;
  while (Date.now() < deadline) {
    await sleep(600);
    const currentWindowId = await resolveMeridianWindowIdFromDesktopView();
    if (currentWindowId) {
      fallbackWindowId = currentWindowId;
    }
    if (currentWindowId && currentWindowId !== previousWindowId) {
      return {
        windowId: currentWindowId,
        previousWindowId,
      };
    }

    const listedWindowIds = await listMeridianWindowIds();
    const newlyListedWindowId = listedWindowIds.find(windowId => !beforeWindowIds.has(windowId));
    if (newlyListedWindowId && newlyListedWindowId !== previousWindowId) {
      return {
        windowId: newlyListedWindowId,
        previousWindowId,
      };
    }
  }

  if (fallbackWindowId && fallbackWindowId !== previousWindowId) {
    return {
      windowId: fallbackWindowId,
      previousWindowId,
    };
  }

  throw new Error('Meridian did not expose a distinct new window id after File > New Window.');
};

const extractBrowserFrameRef = (value: unknown): BrowserFrameRef => {
  if (!value || typeof value !== 'object') return {};
  const record = value as {
    latestFramePath?: unknown;
    latestFrameHostPath?: unknown;
    localScreenshotPath?: unknown;
    content?: unknown;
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
      uri?: unknown;
      _meta?: { localPath?: unknown; sessionAssetUri?: unknown };
    };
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
  sessionIdOverride?: string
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
  });
  return (unwrapToolResult(response) || {}) as Record<string, unknown>;
};

const resolveBrowserScreenshotSize = (frame: BrowserFrameRef): ScreenshotSize | undefined => {
  return resolveScreenshotSize(frame.localPath);
};

const resolveMeridianBrowserSession = async (
  input: MeridianAppInput
): Promise<MeridianBrowserSession> => {
  const openResult = input.windowId ? { windowId: input.windowId } : await openApp(input);
  const requestedWindowId = input.windowId || openResult.windowId;
  if (!requestedWindowId) {
    throw new Error('Could not resolve a live Meridian OS window id.');
  }

  let lastError: string | undefined;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const attachResult = await runBrowserTool(
        {
          action: 'attach_debugger',
          windowId: requestedWindowId,
          openInBackground: true,
          background: true,
          active: false,
          allowElectronRelaunchRecovery: true,
        },
        'Attach CDP debugger to the Meridian desktop window'
      );

      const attachedWindowId =
        (await resolveLiveMeridianWindowId(
          parseString(attachResult.windowId) || requestedWindowId
        )) ||
        parseString(attachResult.windowId) ||
        requestedWindowId;
      const browserSessionId = parseString(attachResult.sessionId);
      return {
        windowId: attachedWindowId,
        browserSessionId,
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
      windowId: session.windowId,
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
        windowId: session.windowId,
      },
      reason,
    },
    {
      source: 'browser_tabs',
      args: {
        action: 'list_tabs',
        windowId: session.windowId,
        includeAllWindows: false,
      },
      reason: 'Reuse the latest Meridian browser frame from the attached debugger tab session',
    },
    {
      source: 'browser_windows',
      args: {
        action: 'list_windows',
        windowId: session.windowId,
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
      windowId: session.windowId,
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
  baselineAssistantMessages: string[],
  timeoutMs: number
): Promise<MeridianReplySnapshot> => {
  const normalize = (value: string): string =>
    String(value || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\r/g, '')
      .trim();
  const ignored = [/^give me a second\.?$/i, /^thinking\.?$/i, /^working on it\.?$/i];
  const baselineCounts = new Map<string, number>();
  for (const entry of baselineAssistantMessages.map(normalize).filter(Boolean)) {
    baselineCounts.set(entry, (baselineCounts.get(entry) || 0) + 1);
  }
  const normalizedPrompt = normalize(prompt);
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 60_000));

  let latestMessages: string[] = baselineAssistantMessages.slice();
  while (Date.now() < deadline) {
    latestMessages = await readMeridianAssistantMessages(session);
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

    let reply = '';
    for (let index = filteredMessages.length - 1; index >= 0; index -= 1) {
      const entry = filteredMessages[index];
      const remaining = extraCounts.get(entry) || 0;
      if (remaining > 0) {
        reply = entry;
        break;
      }
    }

    if (reply) {
      return {
        reply,
        pageText: latestMessages.join('\n\n'),
      };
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
  baselineAssistantMessages: string[],
  timeoutMs: number
): Promise<MeridianReplySnapshot> => {
  try {
    return await waitForMeridianReply(session, prompt, baselineAssistantMessages, timeoutMs);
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

const extractReplyFromChangedText = (
  prompt: string,
  baselineText: string,
  currentText: string
): string | undefined => {
  const expectedReply = extractExpectedExactReply(prompt);
  if (expectedReply && currentText.includes(expectedReply)) {
    return expectedReply;
  }

  const baselineLines = normalizeReplyLines(baselineText);
  const currentLines = normalizeReplyLines(currentText);
  const baselineSet = new Set(baselineLines.slice(-400));
  const promptLine = prompt.trim();
  const promptIndex = currentLines.lastIndexOf(promptLine);
  const candidateLines =
    promptIndex >= 0
      ? currentLines.slice(promptIndex + 1)
      : currentLines.filter(line => !baselineSet.has(line));
  const filtered = candidateLines.filter(line => line !== promptLine);
  const reply = filtered.slice(-12).join('\n').trim();
  return reply || undefined;
};

const waitForMeridianReplyViaOcr = async (
  windowId: string | undefined,
  prompt: string,
  baselineOcrText: string,
  timeoutMs: number
): Promise<string | undefined> => {
  const deadline = Date.now() + Math.max(5_000, Math.min(timeoutMs, 60_000));
  while (Date.now() < deadline) {
    await sleep(1_500);
    let currentText = '';
    try {
      currentText = await readMeridianOcrText(windowId);
    } catch (error) {
      if (isWindowCaptureFailure(error)) {
        return undefined;
      }
      throw error;
    }
    const reply = extractReplyFromChangedText(prompt, baselineOcrText, currentText);
    if (reply) {
      return reply;
    }
  }
  return undefined;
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
    const session = await resolveMeridianBrowserSession(input);
    const captured = await captureMeridianBrowserProof(
      session,
      'Capture the current Meridian window via attached debugger view'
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
  let baselineOcrText = '';
  try {
    baselineOcrText = await readMeridianOcrText(session.windowId);
  } catch (error) {
    if (!isWindowCaptureFailure(error)) {
      throw error;
    }
  }
  const baselineAssistantMessages = await readMeridianAssistantMessages(session);
  const composer = await locateMeridianComposer(session);

  if (composer.clickPoint) {
    await runBrowserTool(
      {
        action: 'click',
        windowId: session.windowId,
        x: composer.clickPoint.x,
        y: composer.clickPoint.y,
      },
      'Focus the Meridian composer via CDP click',
      session.browserSessionId
    );
    await sleep(150);
  }

  await runBrowserTool(
    {
      action: 'type_text',
      windowId: session.windowId,
      text: input.message,
      clear_before_type: true,
      submit_command: false,
    },
    `Type a Meridian message via CDP: ${input.message.slice(0, 80)}${
      input.message.length > 80 ? '...' : ''
    }`,
    session.browserSessionId
  );

  await sleep(250);

  let composerValue = await readMeridianComposerValue(session, composer);
  if (!composerValue.includes(input.message)) {
    if (composer.clickPoint) {
      await runBrowserTool(
        {
          action: 'click',
          windowId: session.windowId,
          x: composer.clickPoint.x,
          y: composer.clickPoint.y,
        },
        'Retry focusing the Meridian composer via CDP click',
        session.browserSessionId
      );
      await sleep(150);
    }
    await runBrowserTool(
      {
        action: 'type_text',
        windowId: session.windowId,
        text: input.message,
        clear_before_type: true,
        submit_command: false,
      },
      `Retry typing a Meridian message via CDP: ${input.message.slice(0, 80)}${
        input.message.length > 80 ? '...' : ''
      }`,
      session.browserSessionId
    );
    await sleep(250);
    composerValue = await readMeridianComposerValue(session, composer);
  }

  if (!composerValue.includes(input.message)) {
    composerValue = await setMeridianComposerValue(session, composer, input.message);
  }

  if (!composerValue.includes(input.message)) {
    return {
      sent: false,
      message: input.message,
      error: 'Meridian composer did not receive the typed message',
      windowId: session.windowId,
      browserSessionId: session.browserSessionId,
    };
  }

  await submitMeridianComposer(session, composer);

  const afterSendView = await captureMeridianBrowserProof(
    session,
    'Capture Meridian after sending a chat message'
  );

  const evidence: ToolEvidence = {
    beforeSessionAssetUri: beforeView.frame.sessionAssetUri,
    beforeLocalPath: beforeView.frame.localPath,
    afterSessionAssetUri: afterSendView.frame.sessionAssetUri,
    afterLocalPath: afterSendView.frame.localPath,
  };
  const inspectionSummary = [
    session.windowId
      ? `Captured Meridian window ${session.windowId} after sending a message.`
      : 'Captured Meridian after sending a message.',
    hasBrowserFrameRef(afterSendView.frame)
      ? 'Included the post-send browser screenshot.'
      : 'No post-send browser screenshot was available.',
  ]
    .filter((value): value is string => Boolean(value))
    .join(' ');

  // Wait for AI reply if requested
  if (input.waitForReply !== false) {
    const timeoutMs = input.replyTimeoutMs || 30_000;
    const domReply = (
      await waitForMeridianReplySafely(session, input.message, baselineAssistantMessages, timeoutMs)
    ).reply;
    const reply =
      parseString(domReply) ||
      (await waitForMeridianReplyViaOcr(
        session.windowId,
        input.message,
        baselineOcrText,
        timeoutMs
      )) ||
      '';
    if (reply) {
      return {
        sent: true,
        message: input.message,
        aiReply: reply,
        windowId: session.windowId,
        browserSessionId: session.browserSessionId,
        screenshotPath: afterSendView.frame.localPath,
        screenshotSessionAssetUri: afterSendView.frame.sessionAssetUri,
        inspectionSummary,
        evidence,
      };
    }
    return {
      sent: true,
      message: input.message,
      error: 'Timed out waiting for AI reply',
      windowId: session.windowId,
      browserSessionId: session.browserSessionId,
      screenshotPath: afterSendView.frame.localPath,
      screenshotSessionAssetUri: afterSendView.frame.sessionAssetUri,
      inspectionSummary,
      evidence,
    };
  }

  if (input.waitMs) {
    await sleep(Math.min(input.waitMs, MAX_WAIT_MS));
  } else {
    await sleep(DEFAULT_WAIT_MS);
  }

  return {
    sent: true,
    message: input.message,
    windowId: session.windowId,
    browserSessionId: session.browserSessionId,
    screenshotPath: afterSendView.frame.localPath,
    screenshotSessionAssetUri: afterSendView.frame.sessionAssetUri,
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
        const actionOutput = await runNewWindowAction({ input, openNewWindow });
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
