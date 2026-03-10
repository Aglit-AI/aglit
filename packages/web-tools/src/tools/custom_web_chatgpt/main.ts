#!/usr/bin/env -S npx ts-node
import type { ChatgptToolInput, ChatgptToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import {
  runTool,
  sleep,
  unwrapToolResult,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
} from './shared/runtime';
import { resolveDownloadStreamId } from './download-stream';
import { resolveChatgptDownloadCandidates } from './download-url';
import { assistantTextLooksInProgress, shouldAbortForInProgressState } from './status-heuristics';
import { browserFileSelectResultLooksSuccessful } from './upload-submit-heuristics';
import { runCheckLoginAction } from './actions/check-login';
import { runCheckResultAction } from './actions/check-result';
import { runUploadImageAction } from './actions/upload-image';
import { runSubmitPromptAction } from './actions/submit-prompt';
import { promisify } from 'util';
import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import * as path from 'path';
import * as os from 'os';

const execFileAsync = promisify(execFile);

type ChatgptAction =
  | ChatgptToolInput['action']
  | 'google_login_assist'
  | 'list_google_accounts'
  | 'check_login'
  | 'check_result'
  | 'attach_file'
  | 'type_message'
  | 'send'
  | 'upload_image'
  | 'submit_prompt'
  | 'upload_image_only'
  | 'submit_prompt_only'
  | 'generate_image'
  | 'edit_image';
type LegacyChatgptActionAlias =
  | 'upload_image'
  | 'submit_prompt'
  | 'upload_image_only'
  | 'submit_prompt_only';
type CanonicalChatgptAction = Exclude<ChatgptAction, LegacyChatgptActionAlias>;

type NavigationResult = {
  windowId: string;
  tabId?: number;
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

type ViewSummary = {
  indexPath?: string;
  indexUri?: string;
  windowId?: string;
};

const BASE_URL = 'https://chatgpt.com';
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_RESULT_WAIT_MS = 60000;
const MAX_RESULT_WAIT_MS = 300000;
const INTERNAL_TOOL_CALL_HIDDEN = true;
let lastRequestedAction: ChatgptAction | 'open' = 'open';
const trackedTabIdsByWindowId = new Map<string, number>();

type BrowserTabSummary = {
  url?: string;
  title?: string;
  active?: boolean;
  tabId?: number;
  index?: number;
};

const CHATGPT_LOGIN_HINT =
  'Hint: make sure you are logged in to chatgpt.com in the opened browser window.';

const canonicalizeChatgptAction = (action: ChatgptAction): CanonicalChatgptAction => {
  if (action === 'upload_image' || action === 'upload_image_only') return 'attach_file';
  if (action === 'submit_prompt' || action === 'submit_prompt_only') return 'type_message';
  return action as CanonicalChatgptAction;
};

const withChatgptFailureHints = (message: unknown, action?: ChatgptAction | 'open'): string => {
  const base = String(message ?? 'unknown_error').trim() || 'unknown_error';
  let result = base;
  const loginLowered = result.toLowerCase();
  if (
    !(
      loginLowered.includes('login') ||
      loginLowered.includes('log in') ||
      loginLowered.includes('logged in') ||
      loginLowered.includes('sign in')
    )
  ) {
    result = `${result} ${CHATGPT_LOGIN_HINT}`;
  }
  return result;
};

const rememberTrackedTabId = (windowId: string, tabId?: number): number | undefined => {
  if (typeof tabId === 'number' && Number.isFinite(tabId)) {
    trackedTabIdsByWindowId.set(windowId, tabId);
    return tabId;
  }
  return trackedTabIdsByWindowId.get(windowId);
};

const forgetTrackedTabId = (windowId: string): void => {
  trackedTabIdsByWindowId.delete(windowId);
};

const buildBrowserTargetArgs = (windowId: string): { windowId: string; tabId?: number } => {
  const tabId = trackedTabIdsByWindowId.get(windowId);
  return typeof tabId === 'number' ? { windowId, tabId } : { windowId };
};

const normalizeUrlForTabMatch = (value?: string): string => {
  if (!value) return '';
  try {
    const parsed = new URL(value);
    parsed.hash = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
};

const extractToolFailureText = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const directError = parseString(record.error);
  if (directError) {
    return directError;
  }
  const content = record.content;
  if (!Array.isArray(content)) {
    return undefined;
  }
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') continue;
    const text = parseString((entry as Record<string, unknown>).text);
    if (text) {
      return text;
    }
  }
  return undefined;
};

const getUrlPathname = (value?: string): string => {
  if (!value) return '';
  try {
    return new URL(value).pathname.toLowerCase().replace(/\/+$/, '');
  } catch {
    return '';
  }
};

const selectTrackedTab = (
  tabs: BrowserTabSummary[],
  preferredUrl?: string,
  options?: { preferNewestMatch?: boolean }
): BrowserTabSummary | undefined => {
  if (tabs.length === 0) {
    return undefined;
  }

  const preferredHost = getUrlHost(preferredUrl);
  const preferredNormalizedUrl = normalizeUrlForTabMatch(preferredUrl);
  const preferredPathname = getUrlPathname(preferredUrl);
  if (preferredHost) {
    const sortNewestFirst = (items: BrowserTabSummary[]) =>
      [...items].sort(
        (a, b) => (b.index ?? -1) - (a.index ?? -1) || (b.tabId ?? -1) - (a.tabId ?? -1)
      );
    const exactMatches = tabs.filter(
      tab => normalizeUrlForTabMatch(tab.url) === preferredNormalizedUrl
    );
    const pathnameMatches = tabs.filter(
      tab => !!preferredPathname && getUrlPathname(tab.url) === preferredPathname
    );
    const hostMatches = tabs.filter(tab => matchesContinueUrlHost(tab.url, preferredUrl || ''));

    if (options?.preferNewestMatch) {
      const newestExact = sortNewestFirst(exactMatches)[0];
      if (newestExact) {
        return newestExact;
      }
      const newestPath = sortNewestFirst(pathnameMatches)[0];
      if (newestPath) {
        return newestPath;
      }
      const newestHost = sortNewestFirst(hostMatches)[0];
      if (newestHost) {
        return newestHost;
      }
    }

    const exactActive = tabs.find(
      tab => tab.active && normalizeUrlForTabMatch(tab.url) === preferredNormalizedUrl
    );
    if (exactActive) {
      return exactActive;
    }

    const exactTab = exactMatches[0];
    if (exactTab) {
      return exactTab;
    }

    const pathActive = tabs.find(
      tab => !!preferredPathname && tab.active && getUrlPathname(tab.url) === preferredPathname
    );
    if (pathActive) {
      return pathActive;
    }

    const pathTab = pathnameMatches[0];
    if (pathTab) {
      return pathTab;
    }

    const matchingActive = tabs.find(
      tab => tab.active && matchesContinueUrlHost(tab.url, preferredUrl || '')
    );
    if (matchingActive) {
      return matchingActive;
    }

    const matchingTab = hostMatches[0];
    if (matchingTab) {
      return matchingTab;
    }
  }

  return tabs.find(tab => tab.active) || tabs[tabs.length - 1];
};

const waitForFileReady = async (
  filePath: string,
  timeoutMs = 30000,
  options?: { minMtimeMs?: number; minBytes?: number }
): Promise<boolean> => {
  // Some download paths return a filePath before the file has finished writing.
  // Require the file to exist, be non-trivially sized, and have a stable size for long enough
  // to avoid false-positives during slow/chunked writes.
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const minBytes =
    typeof options?.minBytes === 'number' && Number.isFinite(options.minBytes)
      ? Math.max(1, Math.floor(options.minBytes))
      : 1024;
  const minMtimeMs =
    typeof options?.minMtimeMs === 'number' && Number.isFinite(options.minMtimeMs)
      ? options.minMtimeMs
      : 0;
  let lastSize = -1;
  let lastMtime = -1;
  let stableCount = 0;
  let firstNonTrivialAt = 0;
  while (Date.now() < deadline) {
    try {
      // Chrome may write to a sidecar and only rename at completion.
      if (
        await fs.stat(`${filePath}.crdownload`).then(
          () => true,
          () => false
        )
      ) {
        await sleep(400);
        continue;
      }
      const stat = await fs.stat(filePath);
      const size = stat.isFile() ? stat.size : -1;
      const mtime = stat.isFile() ? stat.mtimeMs : -1;
      if (size >= minBytes && stat.mtimeMs >= minMtimeMs) {
        if (!firstNonTrivialAt) firstNonTrivialAt = Date.now();
        if (size === lastSize && mtime === lastMtime) {
          stableCount += 1;
        } else {
          stableCount = 0;
          lastSize = size;
          lastMtime = mtime;
        }
        // Require stability across multiple polls and for a minimum wall time.
        // (A short pause during a long write can otherwise look "stable".)
        if (
          stableCount >= 8 &&
          Date.now() - firstNonTrivialAt >= 7000 &&
          Date.now() - mtime >= 2000
        )
          return true;
      }
    } catch {
      // ignore
    }
    await sleep(400);
  }
  try {
    if (
      await fs.stat(`${filePath}.crdownload`).then(
        () => true,
        () => false
      )
    ) {
      return false;
    }
    const stat = await fs.stat(filePath);
    return (
      stat.isFile() &&
      stat.size >= minBytes &&
      stat.mtimeMs >= minMtimeMs &&
      Date.now() - stat.mtimeMs >= 1500
    );
  } catch {
    return false;
  }
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const sanitizeFilePathString = (value: string): string =>
  String(value || '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060\ufeff]/g, '')
    .trim();

const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value);

const extensionFromContentType = (contentType: string | undefined): string | undefined => {
  if (!contentType) return undefined;
  const normalized = contentType.toLowerCase();
  if (normalized.includes('image/png')) return '.png';
  if (normalized.includes('image/jpeg') || normalized.includes('image/jpg')) return '.jpg';
  if (normalized.includes('image/webp')) return '.webp';
  if (normalized.includes('image/gif')) return '.gif';
  if (normalized.includes('image/avif')) return '.avif';
  if (normalized.includes('image/bmp')) return '.bmp';
  if (normalized.includes('image/tiff')) return '.tiff';
  return undefined;
};

const extensionFromUrlPath = (urlValue: string): string | undefined => {
  try {
    const pathname = new URL(urlValue).pathname || '';
    const ext = path.extname(pathname).toLowerCase();
    if (/^\.[a-z0-9]{2,5}$/i.test(ext)) return ext;
  } catch {
    // ignore
  }
  return undefined;
};

const materializeUploadFilePath = async (inputPath: string): Promise<string> => {
  const trimmed = sanitizeFilePathString(inputPath);
  if (!trimmed || !isHttpUrl(trimmed)) return trimmed;

  const fetchFn = (globalThis as any).fetch as
    | ((input: string, init?: Record<string, unknown>) => Promise<any>)
    | undefined;
  if (typeof fetchFn !== 'function') {
    throw new Error('Cannot fetch remote image URL for ChatGPT upload: fetch is unavailable.');
  }

  const response = await fetchFn(trimmed, { redirect: 'follow' });
  if (!response || response.ok !== true) {
    const status = response && typeof response.status === 'number' ? response.status : 'unknown';
    throw new Error(`Failed to fetch remote image URL for ChatGPT upload (status=${status}).`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 64) {
    throw new Error('Fetched remote image is too small to upload.');
  }

  const contentType =
    typeof response.headers?.get === 'function'
      ? (response.headers.get('content-type') as string | null)
      : null;
  const ext =
    extensionFromUrlPath(trimmed) || extensionFromContentType(contentType || undefined) || '.jpg';
  const tempPath = path.join(
    os.tmpdir(),
    `chatgpt-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`
  );
  await fs.writeFile(tempPath, buffer);
  return tempPath;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};
type NormalizedInput = Omit<ChatgptToolInput, 'action'> & {
  action: CanonicalChatgptAction;
  waitMs: number;
  resultWaitMs: number;
  returnView: boolean;
  openFirst: boolean;
  continueUrl?: string;
  forceRelogin: boolean;
  tabId?: number;
};

const parseTabId = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    if (/^browser-tab:(\d+)$/i.test(trimmed)) {
      return Number(trimmed.replace(/^browser-tab:/i, ''));
    }
    if (/^\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
  }
  return undefined;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const parsedAction = (parseString(raw.action) || 'open') as ChatgptAction;
  const allowed: ChatgptAction[] = [
    'open',
    'ask',
    'send',
    'type_message',
    'attach_file',
    'check_login',
    'check_result',
    // Legacy aliases retained for backward compatibility and normalized below.
    'upload_image',
    'submit_prompt',
    'upload_image_only',
    'submit_prompt_only',
    'generate_image',
    'edit_image',
    'search_conversations',
    'new_chat',
    'open_settings',
    'google_login_assist',
    'list_google_accounts',
  ];
  if (!allowed.includes(parsedAction)) {
    throw new Error(`Unsupported action "${parsedAction}".`);
  }
  const action = canonicalizeChatgptAction(parsedAction);

  const waitMs = parseNumber(raw.waitMs);
  const resultWaitMs = parseNumber(raw.resultWaitMs);
  const referenceImagePaths = Array.isArray((raw as any).referenceImagePaths)
    ? ((raw as any).referenceImagePaths as unknown[])
        .map(value => parseString(value))
        .filter((value): value is string => Boolean(value))
    : [];
  const imageFilePath =
    parseString((raw as any).imagePath) || parseString(raw.imageFilePath) || referenceImagePaths[0];

  return {
    action,
    prompt: parseString(raw.prompt),
    imageFilePath,
    referenceImagePaths,
    query: parseString(raw.query),
    continueUrl: parseString((raw as any).continueUrl),
    forceRelogin: parseBoolean((raw as any).forceRelogin) ?? false,
    windowId: parseString(raw.windowId),
    tabId: parseTabId((raw as any).tabId),
    browserType: parseString(raw.browserType) as ChatgptToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    resultWaitMs:
      resultWaitMs && resultWaitMs >= 0
        ? Math.min(resultWaitMs, MAX_RESULT_WAIT_MS)
        : DEFAULT_RESULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const explicitBrowserTargetProvided = Boolean(input.windowId || input.tabId !== undefined);
  const trackedTarget =
    input.windowId && trackedTabIdsByWindowId.has(input.windowId)
      ? buildBrowserTargetArgs(input.windowId)
      : input.windowId || input.tabId !== undefined
        ? {
            ...(input.windowId ? { windowId: input.windowId } : {}),
            ...(input.tabId !== undefined ? { tabId: input.tabId } : {}),
          }
        : {};
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      openInBackground: true,
      background: true,
      active: false,
      ...trackedTarget,
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
    // Ensure we never hang indefinitely on a navigation.
    timeoutMs: 90000,
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  if (navResult && typeof navResult === 'object') {
    const navRecord = navResult as Record<string, unknown>;
    if (navRecord.isError === true || navRecord.success === false) {
      const failureMessage = extractToolFailureText(navRecord) || 'ChatGPT navigation failed.';
      throw new Error(failureMessage);
    }
  }

  const windowId =
    parseString((navResult as any)?.windowId) ||
    input.windowId ||
    (input.tabId !== undefined ? String(input.tabId) : undefined);
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }
  const tabs = await listBrowserTabs(windowId);
  const explicitTab =
    input.tabId !== undefined ? tabs.find(tab => tab.tabId === input.tabId) : undefined;
  const trackedTab =
    explicitTab ||
    selectTrackedTab(tabs, parseString(navResult.url) || url, {
      preferNewestMatch: !explicitBrowserTargetProvided,
    });
  const tabId = rememberTrackedTabId(windowId, trackedTab?.tabId ?? input.tabId);
  if (typeof tabId !== 'number') {
    throw new Error('ChatGPT navigation did not resolve a target tab.');
  }
  const resolvedTab = trackedTab ?? tabs.find(tab => tab.tabId === tabId);
  if (resolvedTab && !matchesContinueUrlHost(resolvedTab.url, url)) {
    throw new Error(
      `ChatGPT navigation landed on an unexpected tab (${resolvedTab.url || 'unknown URL'}).`
    );
  }

  return {
    windowId,
    tabId,
    appId: parseString((navResult as any)?.appId),
    url: parseString((navResult as any)?.url) || resolvedTab?.url || url,
    title: parseString((navResult as any)?.title) || resolvedTab?.title,
    capturePath: parseString((navResult as any)?.capturePath),
    screenshotPath: parseString((navResult as any)?.screenshotPath),
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  let response;
  try {
    response = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'execute_javascript',
        ...buildBrowserTargetArgs(windowId),
        // Keep per-script timeouts bounded; callers can always retry.
        timeout: 20000,
        code,
      },
      reason,
      // Hard cap the tool call as well (covers transport / extension / playwright stalls).
      timeoutMs: 60000,
      hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '');
    if (
      /No available browser automation backend/i.test(message) &&
      trackedTabIdsByWindowId.has(windowId)
    ) {
      forgetTrackedTabId(windowId);
      response = await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'execute_javascript',
          windowId,
          timeout: 20000,
          code,
        },
        reason,
        timeoutMs: 60000,
        hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
      });
    } else {
      throw error;
    }
  }
  const result = unwrapToolResult(response);
  // p1_browser returns JS output in `returnValue` (and sometimes mirrors it in `structuredResponse.result`).
  // The tool result object itself does not include a top-level `result`, so always prefer `returnValue`.
  if (result && typeof result === 'object') {
    const anyResult = result as any;
    if (anyResult.returnValue !== undefined) {
      return anyResult.returnValue;
    }
    const structured = anyResult.structuredResponse;
    if (structured && typeof structured === 'object' && (structured as any).result !== undefined) {
      return (structured as any).result;
    }
  }
  return result;
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: window?.windowId || viewResult.windowId,
  };
};

const captureScreenshot = async (
  appId: string | undefined,
  reason: string
): Promise<string | undefined> => {
  if (!appId) return undefined;
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'screenshot', appId, format: 'png' },
    reason,
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  });
  const result = unwrapToolResult(response) || {};
  return typeof result.screenshotPath === 'string' && result.screenshotPath.trim().length
    ? result.screenshotPath
    : undefined;
};

type ComposerState = {
  hasInput: boolean;
  inputText: string;
  inputLength: number;
  sendButtonFound: boolean;
  sendButtonDisabled: boolean;
  sendButtonAriaDisabled: boolean;
  pendingUpload: boolean;
  attachmentCount: number;
  duplicateUploadWarning: boolean;
  userTurnCount: number;
  lastUserText: string;
};

const getComposerState = async (windowId: string): Promise<ComposerState> => {
  const script = `(() => {
  const findSendButton = () => {
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Generate" i]',
      'button[aria-label*="Create" i]',
      'button[type="submit"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLButtonElement) return el;
    }
    return null;
  };

  const findInput = (button) => {
    const container =
      (button && (button.closest('form') || button.closest('[role="form"]') || button.closest('main') || button.parentElement)) ||
      document.body;
    return (
      (container && (container.querySelector('#prompt-textarea') || container.querySelector('textarea') || container.querySelector('div[contenteditable="true"][role="textbox"], [contenteditable="true"]'))) ||
      document.getElementById('prompt-textarea') ||
      document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]')
    );
  };

  const button = findSendButton();
  const input = findInput(button);
  const inputText =
    input instanceof HTMLTextAreaElement
      ? input.value || ''
      : ((input && input.textContent) || '');
  const inputLength = (inputText || '').trim().length;

  const pendingUploadSelectors = [
    '[aria-busy="true"]',
    '[role="progressbar"]',
    '[data-testid*="upload-progress" i]',
    '[data-testid*="uploading" i]',
    '[aria-label*="uploading" i]',
    '[aria-label*="preparing" i]'
  ];
  let pendingUpload = false;
  for (const sel of pendingUploadSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      pendingUpload = true;
      break;
    }
  }

  const attachmentCount = document.querySelectorAll(
    'button[aria-label*="Remove file" i], button[aria-label*="Remove image" i], [data-testid*="composer-attachment" i], [data-testid*="file-chip" i]'
  ).length;

  const warningNodes = Array.from(
    document.querySelectorAll(
      '[role="alert"], [aria-live="assertive"], [data-testid*="toast" i], [data-testid*="error" i]'
    )
  );
  const duplicateUploadWarning = warningNodes.some(node =>
    /already uploaded this image|already uploaded|try uploading something new/i.test((node.textContent || '').trim())
  );

  const userTurns = Array.from(document.querySelectorAll('[data-message-author-role="user"]'));
  const lastUserText = (userTurns.length ? userTurns[userTurns.length - 1]?.textContent : '') || '';

  return {
    hasInput: !!input,
    inputText,
    inputLength,
    sendButtonFound: !!button,
    sendButtonDisabled: !!button?.disabled,
    sendButtonAriaDisabled: button?.getAttribute('aria-disabled') === 'true',
    pendingUpload,
    attachmentCount,
    duplicateUploadWarning,
    userTurnCount: userTurns.length,
    lastUserText: (lastUserText || '').trim().slice(0, 4000),
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Read ChatGPT composer state');
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  return {
    hasInput: !!record.hasInput,
    inputText: typeof record.inputText === 'string' ? record.inputText : '',
    inputLength: typeof record.inputLength === 'number' ? record.inputLength : 0,
    sendButtonFound: !!record.sendButtonFound,
    sendButtonDisabled: !!record.sendButtonDisabled,
    sendButtonAriaDisabled: !!record.sendButtonAriaDisabled,
    pendingUpload: !!record.pendingUpload,
    attachmentCount: typeof record.attachmentCount === 'number' ? record.attachmentCount : 0,
    duplicateUploadWarning: !!record.duplicateUploadWarning,
    userTurnCount: typeof record.userTurnCount === 'number' ? record.userTurnCount : 0,
    lastUserText: typeof record.lastUserText === 'string' ? record.lastUserText : '',
  };
};

const setComposerPrompt = async (windowId: string, prompt: string) => {
  const script = `(() => {
  const findSendButton = () => {
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Generate" i]',
      'button[aria-label*="Create" i]',
      'button[type="submit"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLButtonElement) return el;
    }
    return null;
  };

  const button = findSendButton();
  const container =
    (button && (button.closest('form') || button.closest('[role="form"]') || button.closest('main') || button.parentElement)) ||
    document.body;
  const input =
    (container && (container.querySelector('#prompt-textarea') || container.querySelector('textarea') || container.querySelector('div[contenteditable="true"][role="textbox"], [contenteditable="true"]'))) ||
    document.getElementById('prompt-textarea') ||
    document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (!input) {
    return { ok: false, error: 'input_not_found' };
  }

  input.focus();
  if (input instanceof HTMLTextAreaElement) {
    const proto = Object.getPrototypeOf(input);
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') {
      desc.set.call(input, ${JSON.stringify(prompt)});
    } else {
      input.value = ${JSON.stringify(prompt)};
    }
  } else {
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(input);
      selection?.removeAllRanges();
      selection?.addRange(range);
      if (document.execCommand) {
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, ${JSON.stringify(prompt)});
      } else {
        input.textContent = ${JSON.stringify(prompt)};
      }
    } catch {
      input.textContent = ${JSON.stringify(prompt)};
    }
  }

  input.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, data: ${JSON.stringify(prompt)} }));
  input.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(prompt)} }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true }));

  const observed =
    input instanceof HTMLTextAreaElement
      ? (input.value || '')
      : ((input.textContent || ''));
  return { ok: true, observedText: (observed || '').trim().slice(0, 1200) };
})()`;

  return runBrowserScript(windowId, script, 'Set ChatGPT composer prompt');
};

const clickComposerSend = async (windowId: string) => {
  const script = `(() => {
  const findSendButton = () => {
    const selectors = [
      'button[data-testid="send-button"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Generate" i]',
      'button[aria-label*="Create" i]',
      'button[type="submit"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLButtonElement) return el;
    }
    return null;
  };

  const button = findSendButton();
  const input =
    document.getElementById('prompt-textarea') ||
    document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  const form =
    (button && button.closest('form')) ||
    (input instanceof Element ? input.closest('form') : null);
  if (button && !button.disabled) {
    button.click();
    return { sent: true, method: 'button' };
  }
  if (button && button.getAttribute('aria-disabled') !== 'true') {
    button.click();
    return { sent: true, method: 'button-aria' };
  }
  if (form && typeof form.requestSubmit === 'function') {
    form.requestSubmit();
    return { sent: true, method: 'requestSubmit' };
  }
  if (input) {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, keyCode: 13, which: 13 }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, ctrlKey: true, keyCode: 13, which: 13 }));
    return { sent: true, method: 'enter' };
  }
  return { sent: false, error: 'send_unavailable' };
})()`;
  return runBrowserScript(windowId, script, 'Submit ChatGPT prompt');
};

const normalizeForMatch = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim();

const didPromptSubmit = (
  prompt: string,
  baseline: ComposerState,
  current: ComposerState
): boolean => {
  const expected = normalizeForMatch(prompt);
  const currentLast = normalizeForMatch(current.lastUserText || '');
  const baselineLast = normalizeForMatch(baseline.lastUserText || '');
  if (current.userTurnCount > baseline.userTurnCount) {
    if (!expected) return true;
    if (currentLast.includes(expected.slice(0, Math.min(80, expected.length)))) return true;
    if (currentLast && currentLast !== baselineLast) return true;
  }
  if (baseline.inputLength > 0 && current.inputLength === 0) {
    return true;
  }
  if (current.inputLength === 0 && prompt.trim().length > 0) {
    return true;
  }
  return false;
};

const detectAssistantResponseActive = async (windowId: string): Promise<boolean> => {
  const script = `(() => {
  const selectors = [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Cancel" i]',
    'button[data-testid*="stop" i]',
    '[data-testid*="typing" i]',
    '[data-testid*="stream" i]',
    '[aria-live="polite"] [data-testid*="cursor" i]',
    '[role="progressbar"]'
  ];
  for (const sel of selectors) {
    const node = document.querySelector(sel);
    if (!node) continue;
    if (!(node instanceof HTMLElement)) return true;
    const style = window.getComputedStyle(node);
    if (style.display !== 'none' && style.visibility !== 'hidden') {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
  }
  return false;
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Detect active ChatGPT assistant response'
  );
  return result === true;
};

const sendPrompt = async (windowId: string, prompt: string) => {
  const attemptLimit = 3;
  let lastState: ComposerState | null = null;
  const promptNeedle = normalizeForMatch(prompt).slice(0, 48);
  const verifyPromptSubmission = async (
    baseline: ComposerState,
    baselineResponseActive: boolean,
    timeoutMs: number
  ): Promise<ComposerState | null> => {
    const verifyDeadline = Date.now() + timeoutMs;
    while (Date.now() < verifyDeadline) {
      const state = await getComposerState(windowId);
      lastState = state;
      if (didPromptSubmit(prompt, baseline, state)) {
        return state;
      }
      const responseActive = await detectAssistantResponseActive(windowId).catch(() => false);
      if (!baselineResponseActive && responseActive) {
        return state;
      }
      await sleep(650);
    }
    return null;
  };

  const submitPromptWithBrowserEnter = async () => {
    try {
      await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'type_text',
          ...buildBrowserTargetArgs(windowId),
          text: '',
          submit_command: true,
        },
        reason: 'Submit ChatGPT prompt with browser keyboard fallback',
        timeoutMs: 30000,
        hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
      });
      return { sent: true, method: 'browser-submit-command' as const };
    } catch (error) {
      return {
        sent: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  for (let attempt = 1; attempt <= attemptLimit; attempt += 1) {
    const baseline = await getComposerState(windowId);
    const baselineResponseActive = await detectAssistantResponseActive(windowId).catch(() => false);
    lastState = baseline;
    if (!baseline.hasInput) {
      await sleep(600);
      continue;
    }

    await setComposerPrompt(windowId, prompt);
    await sleep(200);

    const readyDeadline = Date.now() + 9_000;
    let readyState = await getComposerState(windowId);
    while (Date.now() < readyDeadline) {
      lastState = readyState;
      const hasPrompt = normalizeForMatch(readyState.inputText).includes(promptNeedle);
      if (
        hasPrompt &&
        !readyState.pendingUpload &&
        readyState.inputLength > 0 &&
        ((!readyState.sendButtonFound && readyState.attachmentCount >= baseline.attachmentCount) ||
          (readyState.sendButtonFound &&
            (!readyState.sendButtonDisabled || !readyState.sendButtonAriaDisabled)))
      ) {
        break;
      }
      await sleep(700);
      readyState = await getComposerState(windowId);
    }

    if (
      !readyState.pendingUpload &&
      normalizeForMatch(readyState.inputText).includes(promptNeedle) &&
      readyState.inputLength > 0
    ) {
      // Best-effort forward progress even when ChatGPT keeps the send control visually disabled.
      lastState = readyState;
    }

    const sendResult = await clickComposerSend(windowId);
    if (!(sendResult && typeof sendResult === 'object' && (sendResult as any).sent)) {
      await sleep(700);
      continue;
    }

    const verifiedState = await verifyPromptSubmission(baseline, baselineResponseActive, 14_000);
    if (verifiedState) {
      return {
        sent: true,
        method: (sendResult as any).method || 'unknown',
        attempts: attempt,
        verified: true,
        baselineUserTurnCount: baseline.userTurnCount,
        finalUserTurnCount: verifiedState.userTurnCount,
      };
    }

    const fallbackState = await getComposerState(windowId).catch(() => lastState);
    if (
      fallbackState &&
      fallbackState.hasInput &&
      !fallbackState.pendingUpload &&
      fallbackState.inputLength > 0 &&
      normalizeForMatch(fallbackState.inputText).includes(promptNeedle)
    ) {
      const browserFallback = await submitPromptWithBrowserEnter();
      if (browserFallback.sent) {
        const browserVerifiedState = await verifyPromptSubmission(
          baseline,
          baselineResponseActive,
          14_000
        );
        if (browserVerifiedState) {
          return {
            sent: true,
            method: `${(sendResult as any).method || 'unknown'}+${browserFallback.method}`,
            attempts: attempt,
            verified: true,
            baselineUserTurnCount: baseline.userTurnCount,
            finalUserTurnCount: browserVerifiedState.userTurnCount,
          };
        }
      }
    }
  }

  return {
    sent: false,
    error: 'Prompt submission not confirmed in ChatGPT composer',
    verified: false,
    lastState,
  };
};

const ensureFileInputVisible = async (windowId: string) => {
  const script = `(() => {
  const collectRoots = () => {
    const roots = [document];
    const seen = new Set();
    for (let i = 0; i < roots.length; i += 1) {
      const root = roots[i];
      let elements = [];
      try {
        elements = Array.from(root.querySelectorAll ? root.querySelectorAll('*') : []);
      } catch {
        elements = [];
      }
      for (const el of elements) {
        const sr = el && typeof el === 'object' ? el.shadowRoot : null;
        if (sr && !seen.has(sr)) {
          seen.add(sr);
          roots.push(sr);
        }
      }
    }
    return roots;
  };

  const collectFileInputs = () => {
    const inputs = [];
    for (const root of collectRoots()) {
      try {
        for (const input of Array.from(root.querySelectorAll ? root.querySelectorAll('input[type="file"]') : [])) {
          if (input instanceof HTMLInputElement) inputs.push(input);
        }
      } catch {}
    }
    return inputs;
  };

  const isVisible = (el) => {
    if (!(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const rootContains = (root, el) => {
    try {
      return !!root && !!el && typeof root.contains === 'function' && root.contains(el);
    } catch {
      return false;
    }
  };

  const pickBestInput = (clickedButton, beforeInputs) => {
    const inputs = collectFileInputs();
    if (!inputs.length) return null;

    const freshInputs = inputs.filter(input => !beforeInputs.has(input));
    const clickedRoot =
      clickedButton &&
      (clickedButton.closest('form') ||
        clickedButton.closest('[role="form"]') ||
        clickedButton.closest('[data-testid*="composer" i]') ||
        clickedButton.closest('main'));
    const preferredPool = freshInputs.length ? freshInputs : inputs;
    const scored = preferredPool.map((input, index) => {
      let score = 0;
      if (!input.disabled) score += 8;
      if (isVisible(input)) score += 16;
      if (input.multiple) score += 2;
      if (rootContains(clickedRoot, input)) score += 12;
      if (/image/i.test(input.accept || '')) score += 6;
      const rect = typeof input.getBoundingClientRect === 'function' ? input.getBoundingClientRect() : null;
      if (rect && rect.top >= 0 && rect.top < window.innerHeight) score += 3;
      return { input, score, index };
    });
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return scored[0]?.input || null;
  };

  const beforeInputs = new Set(collectFileInputs());

  // ChatGPT has a few different UIs for attaching files/images. Try the most likely buttons.
  const buttonSelectors = [
    // Generic attach/upload
    'button[aria-label*="attach" i]',
    'button[aria-label*="upload" i]',
    'button[data-testid*="attach" i]',
    'button[title*="attach" i]',
    // Images mode tends to show a small image icon button in the prompt bar.
    'button[aria-label*="image" i]',
    'button[aria-label*="add image" i]',
    'button[aria-label*="add images" i]',
    'button[aria-label*="add an image" i]',
    // Fallback: any button near the prompt bar with an SVG icon.
    '#prompt-textarea ~ button',
    '[data-testid*="composer" i] button',
  ];

  let clickedSelector = null;
  let clickedButton = null;
  for (const sel of buttonSelectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLButtonElement) {
      el.click();
      clickedSelector = sel;
      clickedButton = el;
      break;
    }
  }

  const after = pickBestInput(clickedButton, beforeInputs);
  if (after && after instanceof HTMLInputElement) {
    const attrValue = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);
    for (const input of collectFileInputs()) {
      try {
        input.removeAttribute('data-aglit-chatgpt-upload');
      } catch {}
    }
    after.setAttribute('data-aglit-chatgpt-upload', attrValue);
  }
  return {
    hadFileInput: beforeInputs.size > 0,
    clickedSelector,
    hasFileInput: !!after,
    selector: after ? 'input[data-aglit-chatgpt-upload]' : null,
  };
})()`;
  return runBrowserScript(windowId, script, 'Ensure ChatGPT file input visible');
};

type AttachmentClearResult = {
  removed: number;
  remaining: number;
};

const clearComposerAttachments = async (windowId: string): Promise<AttachmentClearResult> => {
  const script = `(() => {
  const removeSelector = [
    'button[aria-label*="Remove file" i]',
    'button[aria-label*="Remove image" i]',
    'button[aria-label*="Remove attachment" i]',
    '[data-testid*="composer-attachment" i] button[aria-label*="remove" i]',
    '[data-testid*="file-chip" i] button[aria-label*="remove" i]'
  ].join(', ');

  const removeButtons = Array.from(document.querySelectorAll(removeSelector)).filter(
    el => el instanceof HTMLButtonElement
  );
  let removed = 0;
  for (const button of removeButtons.slice(0, 12)) {
    try {
      button.click();
      removed += 1;
    } catch {
      // ignore
    }
  }
  const remaining = document.querySelectorAll(removeSelector).length;
  return { removed, remaining };
})()`;

  let totalRemoved = 0;
  let remaining = 0;
  for (let pass = 0; pass < 4; pass += 1) {
    const result = await runBrowserScript(windowId, script, 'Clear ChatGPT composer attachments');
    const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
    const removed = typeof record.removed === 'number' ? record.removed : 0;
    remaining = typeof record.remaining === 'number' ? record.remaining : 0;
    totalRemoved += removed;
    if (removed === 0 || remaining === 0) break;
    await sleep(220);
  }
  return { removed: totalRemoved, remaining };
};

type UploadQueueResult = {
  ok: boolean;
  baselineAttachmentCount: number;
  finalAttachmentCount: number;
  sawPendingUpload: boolean;
  duplicateUploadWarning: boolean;
  acceptedViaFileSelection?: boolean;
};

const waitForUploadQueue = async (
  windowId: string,
  baselineAttachmentCount: number,
  timeoutMs = 25000
): Promise<UploadQueueResult> => {
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  let finalAttachmentCount = baselineAttachmentCount;
  let sawPendingUpload = false;
  let duplicateUploadWarning = false;

  while (Date.now() < deadline) {
    const state = await getComposerState(windowId);
    finalAttachmentCount = state.attachmentCount;
    sawPendingUpload = sawPendingUpload || state.pendingUpload;
    duplicateUploadWarning = duplicateUploadWarning || state.duplicateUploadWarning;
    if (state.attachmentCount > baselineAttachmentCount && !state.pendingUpload) {
      return {
        ok: true,
        baselineAttachmentCount,
        finalAttachmentCount: state.attachmentCount,
        sawPendingUpload,
        duplicateUploadWarning,
      };
    }
    await sleep(500);
  }

  return {
    ok: false,
    baselineAttachmentCount,
    finalAttachmentCount,
    sawPendingUpload,
    duplicateUploadWarning,
  };
};

const MAX_SAFE_UPLOAD_BYTES = 350 * 1024;

const maybeDownscaleImageForUpload = async (inputPath: string): Promise<string> => {
  // Avoid blowing up p1_browser select_file: it base64-embeds file contents into a JS payload.
  // Chrome extension native messaging has a ~1MB message limit; base64 expands size by ~4/3,
  // and AppleScript fallbacks can hit OS argument-size limits (E2BIG).
  try {
    const stat = await fs.stat(inputPath);
    if (!stat.isFile()) return inputPath;
    if (stat.size <= MAX_SAFE_UPLOAD_BYTES) return inputPath;

    if (process.platform !== 'darwin') {
      return inputPath;
    }

    const base = path.basename(inputPath).replace(/\.[^.]+$/, '');
    const outPath = path.join(os.tmpdir(), `${base}-upload-1024-${Date.now()}.jpg`);

    // Downscale + recompress with sips (ships with macOS). Keep it simple and deterministic.
    // -Z sets the maximum pixel dimension.
    // formatOptions is JPEG quality 0-100.
    await execFileAsync('/usr/bin/sips', [
      '-Z',
      '1024',
      '-s',
      'format',
      'jpeg',
      '-s',
      'formatOptions',
      '80',
      inputPath,
      '--out',
      outPath,
    ]);

    const outStat = await fs.stat(outPath);
    if (outStat.isFile() && outStat.size > 0) {
      return outPath;
    }
  } catch {
    // Best-effort: fall back to the original file.
  }

  return inputPath;
};

const uploadFile = async (windowId: string, filePath: string, selector?: string | null) => {
  const uploadSourcePath = await materializeUploadFilePath(filePath);
  const resolvedPath = await maybeDownscaleImageForUpload(uploadSourcePath);
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      ...buildBrowserTargetArgs(windowId),
      selector:
        typeof selector === 'string' && selector.trim().length ? selector : 'input[type="file"]',
      filePath: resolvedPath,
    },
    reason: 'Upload image file to ChatGPT',
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  });
  const result = unwrapToolResult(response) || {};
  const expectedFileName = path.basename(resolvedPath);
  const verify = await runBrowserScript(
    windowId,
    `(() => {
      const selector = ${JSON.stringify(
        typeof selector === 'string' && selector.trim().length ? selector : 'input[type="file"]'
      )};
      const input = document.querySelector(selector);
      if (!(input instanceof HTMLInputElement)) {
        return { found: false, fileCount: 0, fileName: null, matchesExpected: false };
      }
      const firstFile = input.files && input.files.length ? input.files[0] : null;
      return {
        found: true,
        fileCount: input.files ? input.files.length : 0,
        fileName: firstFile ? firstFile.name || null : null,
        matchesExpected: !!(firstFile && firstFile.name === ${JSON.stringify(expectedFileName)}),
      };
    })()`,
    'Verify ChatGPT file input selection'
  ).catch(() => null);
  return { ...(result as Record<string, unknown>), verify };
};

const uploadSelectionLooksValid = (
  uploadResult: Record<string, unknown> | null | undefined,
  expectedFileName?: string | null
): boolean => {
  return browserFileSelectResultLooksSuccessful(uploadResult, expectedFileName);
};

type MediaExtraction = {
  imageUrls: string[];
  assistantText?: string;
};

type ImageCandidate = {
  src: string;
  href?: string;
  width?: number;
  height?: number;
};

const extractMedia = async (windowId: string): Promise<MediaExtraction> => {
  const script = `(() => {
  const main = document.querySelector('main') || document.body;
  const imageUrls = [];
  const seen = new Set();
  const pickBestSrc = (img) => {
    const candidates = [];
    const srcset = String(img.getAttribute('srcset') || img.srcset || '').trim();
    if (srcset) {
      const entries = srcset
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => {
          const pieces = part.split(/\\s+/).filter(Boolean);
          const url = pieces[0] || '';
          const descriptor = pieces[1] || '';
          let score = 0;
          if (/^\\d+w$/i.test(descriptor)) score = Number(descriptor.replace(/w$/i, ''));
          else if (/^\\d+(\\.\\d+)?x$/i.test(descriptor)) {
            score = Math.round(Number(descriptor.replace(/x$/i, '')) * 1000);
          }
          return { url, score: Number.isFinite(score) ? score : 0 };
        })
        .filter(entry => !!entry.url);
      candidates.push(...entries);
    }
    const current = img.currentSrc || img.src || '';
    if (current) candidates.push({ url: current, score: 1 });
    if (!candidates.length) return '';
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.url || '';
  };
  const assistantTurns = Array.from(
    main.querySelectorAll('[data-message-author-role="assistant"], [data-testid*="assistant" i]')
  );

  const imgs = (
    assistantTurns.length
      ? assistantTurns.flatMap(turn => Array.from(turn.querySelectorAll('img')))
      : Array.from(main.querySelectorAll('img'))
  );
  for (const img of imgs) {
    const src = pickBestSrc(img);
    if (!src) continue;
    // Skip placeholder / partially-loaded images.
    if (!img.complete) continue;
    if (!img.naturalWidth || !img.naturalHeight) continue;
    if (src.startsWith('data:')) continue;
    // Filter obvious UI icons.
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w && h && w < 96 && h < 96) continue;
    if (/favicon|logo|avatar|spinner|loading/i.test(src)) continue;
    if (seen.has(src)) continue;
    seen.add(src);
    imageUrls.push(src);
  }

  let assistantText = null;
  if (assistantTurns.length) {
    const last = assistantTurns[assistantTurns.length - 1];
    const text = (last.textContent || '').trim();
    assistantText = text ? text.slice(0, 4000) : null;
  }

  return { imageUrls, assistantText };
})()`;

  const result = await runBrowserScript(windowId, script, 'Extract ChatGPT media');
  if (!result || typeof result !== 'object') return { imageUrls: [] };
  const record = result as Record<string, unknown>;
  const urls = Array.isArray(record.imageUrls)
    ? record.imageUrls.filter(v => typeof v === 'string' && v.trim().length).map(v => v.trim())
    : [];
  const assistantText = typeof record.assistantText === 'string' ? record.assistantText : undefined;
  return { imageUrls: urls, assistantText };
};

const ensureImagesMode = async (windowId: string) => {
  const script = `(() => {
  try {
    if (location.pathname.includes('/images')) return { already: true, clicked: false, path: location.pathname };
  } catch {}

  const scope =
    document.querySelector('nav') ||
    document.querySelector('aside') ||
    document.querySelector('[data-testid*="sidebar" i]') ||
    document.body;

  const candidates = Array.from(scope.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const pick = candidates.find(el => {
    const label = (el.getAttribute('aria-label') || '').trim();
    const text = (el.textContent || '').trim();
    return /\\bimages\\b/i.test(label) || /\\bimages\\b/i.test(text);
  });

  if (!pick) return { already: false, clicked: false, reason: 'not_found' };
  const href = pick instanceof HTMLAnchorElement ? pick.href : pick.getAttribute('href');
  pick.click();
  return { already: false, clicked: true, href: href || null };
})()`;

  return runBrowserScript(windowId, script, 'Ensure ChatGPT Images mode');
};

const extractLatestAssistantImageCandidate = async (
  windowId: string
): Promise<{
  candidate?: ImageCandidate;
  assistantText?: string;
  generationActive?: boolean;
  assistantPending?: boolean;
}> => {
  const script = `(() => {
  const main = document.querySelector('main') || document.body;
  const pickBestSrc = (img) => {
    const candidates = [];
    const srcset = String(img.getAttribute('srcset') || img.srcset || '').trim();
    if (srcset) {
      const entries = srcset
        .split(',')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => {
          const pieces = part.split(/\\s+/).filter(Boolean);
          const url = pieces[0] || '';
          const descriptor = pieces[1] || '';
          let score = 0;
          if (/^\\d+w$/i.test(descriptor)) score = Number(descriptor.replace(/w$/i, ''));
          else if (/^\\d+(\\.\\d+)?x$/i.test(descriptor)) {
            score = Math.round(Number(descriptor.replace(/x$/i, '')) * 1000);
          }
          return { url, score: Number.isFinite(score) ? score : 0 };
        })
        .filter(entry => !!entry.url);
      candidates.push(...entries);
    }
    const current = img.currentSrc || img.src || '';
    if (current) candidates.push({ url: current, score: 1 });
    if (!candidates.length) return '';
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.url || '';
  };
  const isVisible = (el) => {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hidden) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  };
  const turns = Array.from(
    main.querySelectorAll(
      '[data-message-author-role=\"assistant\"], [data-testid*=\"assistant\" i], [data-author-role=\"assistant\"]'
    )
  ).filter(el => {
    if (!(el instanceof HTMLElement)) return false;
    const text = (el.textContent || '').trim();
    return text.length > 0 || el.querySelector('img');
  });
  const detectGenerationActive = () => {
    const stopButtons = Array.from(
      document.querySelectorAll('button, [role="button"]')
    ).filter(el => {
      if (!(el instanceof HTMLElement)) return false;
      if (!isVisible(el)) return false;
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent ||
        ''
      ).trim();
      if (!label) return false;
      if (!/\\bstop(\\s+generating)?\\b/i.test(label)) return false;
      const disabledAttr = el.getAttribute('aria-disabled');
      return disabledAttr !== 'true';
    });
    if (stopButtons.length) return true;
    const streaming = document.querySelector(
      '[data-testid*="streaming" i], [data-testid*="typing" i], [aria-label*="generating" i], [aria-label*="thinking" i]'
    );
    if (streaming) return true;
    const textSource =
      (turns.length ? turns[turns.length - 1]?.textContent : main.textContent) || '';
    const lowerText = String(textSource).toLowerCase();
    const looksInProgress =
      /\b(creating|analyzing|processing|rendering|generating)\s+images?\b/i.test(lowerText) ||
      /\bimage\s+(is\s+)?(being\s+)?(created|generated)\b/i.test(lowerText);
    const looksComplete = /\bimage\s+(created|generated|ready)\b/i.test(lowerText);
    return looksInProgress && !looksComplete;
  };
  const detectAssistantPending = (turn) => {
    if (!turn) return true;
    const turnText = (turn.textContent || '').toLowerCase();
    const hasInProgressText =
      /\b(creating|analyzing|processing|rendering|generating)\s+images?\b/i.test(turnText) ||
      /\bimage\s+(is\s+)?(being\s+)?(created|generated)\b/i.test(turnText) ||
      /\bworking on\b/i.test(turnText);
    const hasCompletedText = /\bimage\s+(created|generated|ready)\b/i.test(turnText);
    const pendingNodes = turn.querySelector(
      '[role="progressbar"], [aria-busy="true"], [data-testid*="streaming" i], [data-testid*="typing" i], [data-state="running" i]'
    );
    if (hasCompletedText && !pendingNodes) return false;
    if (hasInProgressText && !hasCompletedText) return true;
    if (pendingNodes) return true;
    const statusLike = Array.from(
      turn.querySelectorAll('[class*="loading" i], [class*="spinner" i], [data-testid*="tool" i]')
    ).some(el => {
      if (!(el instanceof HTMLElement)) return false;
      if (!isVisible(el)) return false;
      const text = (el.textContent || '').trim();
      if (!text) return false;
      return /\\b(analyzing|analysis|processing|generating|thinking|running|working|preparing)\\b/i.test(text);
    });
    return statusLike;
  };
  const generationActive = detectGenerationActive();
  const pickTurn = turns.length ? turns[turns.length - 1] : null;
  const assistantPending = pickTurn ? detectAssistantPending(pickTurn) : generationActive;

  const text = ((pickTurn || main).textContent || '').trim();
  const assistantText = text ? text.slice(0, 4000) : null;

  const scope = pickTurn || main;
  const imgs = Array.from(scope.querySelectorAll('img'));
  if (!imgs.length) {
    return {
      ok: false,
      reason: pickTurn ? 'no_img_in_last_turn' : 'no_img_in_scope',
      assistantText,
      generationActive,
      assistantPending
    };
  }

  const scored = imgs
    .map((img, idx) => {
      const src = pickBestSrc(img);
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      const area = (w || 0) * (h || 0);
      return { img, src, w, h, area, idx };
    })
    .filter(entry => {
      if (!entry.src) return false;
      // Skip placeholder / partially-loaded images.
      if (!entry.img.complete) return false;
      if (!entry.img.naturalWidth || !entry.img.naturalHeight) return false;
      if (entry.src.startsWith('data:')) return false;
      if (entry.w && entry.h && entry.w < 96 && entry.h < 96) return false;
      if (/favicon|logo|avatar|spinner|loading/i.test(entry.src)) return false;
      return true;
    })
    // Prefer the most recent image in the assistant turn; break ties by resolution.
    .sort((a, b) => (b.idx - a.idx) || (b.area - a.area));

  const best = scored[0];
  if (!best) return { ok: false, reason: 'no_candidate', assistantText, generationActive, assistantPending };

  const a = best.img.closest('a');
  const href = a && a instanceof HTMLAnchorElement ? a.href : null;

  return {
    ok: true,
    generationActive,
    assistantPending,
    assistantText,
    candidate: {
      src: best.src,
      href: href || null,
      width: best.w || null,
      height: best.h || null
    }
  };
})()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'Extract latest assistant image candidate'
  );
  if (!result || typeof result !== 'object') return {};
  const record = result as Record<string, unknown>;
  const candidateRaw = record.candidate as Record<string, unknown> | undefined;
  const candidate =
    candidateRaw && typeof candidateRaw.src === 'string' && candidateRaw.src.trim().length
      ? {
          src: candidateRaw.src.trim(),
          href:
            typeof candidateRaw.href === 'string'
              ? candidateRaw.href.trim() || undefined
              : undefined,
          width: typeof candidateRaw.width === 'number' ? candidateRaw.width : undefined,
          height: typeof candidateRaw.height === 'number' ? candidateRaw.height : undefined,
        }
      : undefined;
  const assistantText = typeof record.assistantText === 'string' ? record.assistantText : undefined;
  const generationActive =
    typeof record.generationActive === 'boolean' ? record.generationActive : undefined;
  const assistantPending =
    typeof record.assistantPending === 'boolean' ? record.assistantPending : undefined;
  return { candidate, assistantText, generationActive, assistantPending };
};

const downloadFileToSession = async (params: {
  windowId: string;
  url: string;
  fileName: string;
  timeoutMs: number;
}): Promise<string> => {
  const start = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'download_file',
      ...buildBrowserTargetArgs(params.windowId),
      url: params.url,
      file_name: params.fileName,
    },
    reason: 'Download ChatGPT image',
    // Some providers/extensions can acknowledge downloads slowly under load.
    // Use a larger bounded timeout to avoid false timeouts at 30s.
    timeoutMs: Math.min(60_000, Math.max(10_000, params.timeoutMs)),
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  });
  const startMeta = unwrapToolResult(start) || {};
  const streamId = resolveDownloadStreamId(startMeta as Record<string, unknown>);
  if (!streamId) {
    throw new Error('ChatGPT image download did not return a streamId.');
  }

  const deadline = Date.now() + Math.max(1000, params.timeoutMs);
  let lastBytes = -1;
  let lastChangeAt = Date.now();
  while (Date.now() < deadline) {
    let meta: any = {};
    try {
      const progress = await runTool({
        toolName: 'p1_browser',
        args: { action: 'check_download_progress', streamId },
        reason: 'Wait for ChatGPT image download',
        timeoutMs: 30_000,
        hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
      });
      meta = unwrapToolResult(progress) || {};
    } catch {
      meta = {};
    }
    const status = typeof (meta as any).status === 'string' ? (meta as any).status : null;
    const bytes =
      typeof (meta as any).bytesDownloaded === 'number'
        ? (meta as any).bytesDownloaded
        : typeof (meta as any).totalBytesDownloaded === 'number'
          ? (meta as any).totalBytesDownloaded
          : typeof (meta as any).receivedBytes === 'number'
            ? (meta as any).receivedBytes
            : null;
    if (typeof bytes === 'number' && bytes > lastBytes) {
      lastBytes = bytes;
      lastChangeAt = Date.now();
    }
    if (status === 'completed') {
      const filePath = typeof (meta as any).filePath === 'string' ? (meta as any).filePath : null;
      if (filePath && filePath.trim().length > 0) {
        return sanitizeFilePathString(filePath);
      }
      throw new Error('ChatGPT image download completed but filePath missing.');
    }
    if (status === 'error') {
      const errorText =
        typeof (meta as any).error === 'string'
          ? (meta as any).error
          : typeof (meta as any).message === 'string'
            ? (meta as any).message
            : 'unknown_error';
      throw new Error(`ChatGPT image download failed (${errorText}).`);
    }
    if (Date.now() - lastChangeAt > 20_000) {
      throw new Error(`ChatGPT image download stalled (status=${status || 'unknown'})`);
    }
    await sleep(1200);
  }

  throw new Error(`ChatGPT image download timed out after ${params.timeoutMs}ms.`);
};

type WaitForGeneratedImageOptions = {
  settleMs?: number;
  idleMs?: number;
  requireGenerationIdle?: boolean;
  requireAssistantComplete?: boolean;
};

const waitForGeneratedImage = async (
  windowId: string,
  maxWaitMs: number,
  baselineUrls?: string[],
  options?: WaitForGeneratedImageOptions
): Promise<{
  media: MediaExtraction;
  candidate?: ImageCandidate;
  assistantText?: string;
  assistantPending?: boolean;
  generationActive?: boolean;
}> => {
  const deadline = Date.now() + Math.max(0, maxWaitMs);
  const settleMs = Math.min(Math.max(options?.settleMs ?? 8000, 2000), 45000);
  const idleMs = Math.min(Math.max(options?.idleMs ?? 3000, 0), 30000);
  const requireGenerationIdle = options?.requireGenerationIdle !== false;
  const requireAssistantComplete = options?.requireAssistantComplete !== false;
  const startedAt = Date.now();
  let lastLogAt = startedAt;
  let lastMedia: MediaExtraction = { imageUrls: [] };
  let lastAssistantText: string | undefined;
  let lastCandidate: ImageCandidate | undefined;
  let lastCandidateSignature: string | null = null;
  let candidateLastChangedAt = 0;
  let lastUrlsSignature: string | null = null;
  let urlsLastChangedAt = 0;
  let generationBecameIdleAt = 0;
  let lastGenerationActive = false;
  let assistantBecameIdleAt = 0;
  let lastAssistantPending = true;
  let currentGenerationActive = false;
  let currentAssistantPending = true;
  const baseline = new Set((baselineUrls || []).filter(Boolean));

  while (Date.now() < deadline) {
    const [media, candidateResult] = await Promise.all([
      extractMedia(windowId).catch(() => ({ imageUrls: [] }) as MediaExtraction),
      extractLatestAssistantImageCandidate(windowId).catch(() => ({}) as any),
    ]);
    // Filter out any pre-existing images (stale content from an older chat).
    const freshUrls = media.imageUrls.filter(u => !baseline.has(u));
    lastMedia = { imageUrls: freshUrls };
    lastAssistantText = candidateResult.assistantText || media.assistantText || lastAssistantText;
    const now = Date.now();
    const generationActive = !!candidateResult.generationActive;
    const assistantTextPending = assistantTextLooksInProgress(
      candidateResult.assistantText || media.assistantText
    );
    const assistantPending =
      (candidateResult.assistantPending === undefined
        ? generationActive
        : !!candidateResult.assistantPending) || assistantTextPending;
    currentGenerationActive = generationActive;
    currentAssistantPending = assistantPending;
    if (generationActive) {
      generationBecameIdleAt = 0;
    } else if (!generationBecameIdleAt || lastGenerationActive) {
      generationBecameIdleAt = now;
    }
    lastGenerationActive = generationActive;
    if (assistantPending) {
      assistantBecameIdleAt = 0;
    } else if (!assistantBecameIdleAt || lastAssistantPending) {
      assistantBecameIdleAt = now;
    }
    lastAssistantPending = assistantPending;

    const nextCandidate = candidateResult.candidate;
    if (nextCandidate?.src && !baseline.has(nextCandidate.src)) {
      lastCandidate = nextCandidate;
      const signature = [
        nextCandidate.src,
        nextCandidate.href || '',
        String(nextCandidate.width || ''),
        String(nextCandidate.height || ''),
      ].join('|');
      if (signature !== lastCandidateSignature) {
        lastCandidateSignature = signature;
        candidateLastChangedAt = now;
      }
    }

    const generationIsIdle =
      !requireGenerationIdle ||
      (!generationActive && generationBecameIdleAt > 0 && now - generationBecameIdleAt >= idleMs);
    const assistantIsComplete =
      !requireAssistantComplete ||
      (!assistantPending && assistantBecameIdleAt > 0 && now - assistantBecameIdleAt >= idleMs);
    const readyForDownload = generationIsIdle && assistantIsComplete;
    const candidateIsStable =
      !!lastCandidateSignature &&
      candidateLastChangedAt > 0 &&
      now - candidateLastChangedAt >= settleMs;

    const urlsSignature = freshUrls.length ? [...freshUrls].sort().join('|') : '';
    if (urlsSignature && urlsSignature !== lastUrlsSignature) {
      lastUrlsSignature = urlsSignature;
      urlsLastChangedAt = now;
    }
    const urlsAreStable =
      !!urlsSignature && urlsLastChangedAt > 0 && now - urlsLastChangedAt >= settleMs;

    // Prefer a candidate from the assistant turn.
    if (lastCandidate?.src && candidateIsStable && readyForDownload) {
      return {
        media: lastMedia,
        candidate: lastCandidate,
        assistantText: lastAssistantText,
        assistantPending,
        generationActive,
      };
    }

    // Fall back to URL stability. Avoid returning immediately on the first sighting of a URL,
    // because the Images page can briefly surface thumbnails / placeholders.
    if (urlsAreStable && readyForDownload) {
      return {
        media: lastMedia,
        candidate: lastCandidate,
        assistantText: lastAssistantText,
        assistantPending,
        generationActive,
      };
    }

    // If generation and assistant are both idle but no new candidate or fresh URL has appeared,
    // the baseline already contains the final image URL. Return early so the outer flow can
    // fall back to the pre-confirmation candidate instead of timing out.
    if (
      readyForDownload &&
      !lastCandidateSignature &&
      !urlsSignature &&
      now - startedAt >= settleMs + idleMs
    ) {
      return {
        media: lastMedia,
        candidate: undefined,
        assistantText: lastAssistantText,
        assistantPending: currentAssistantPending,
        generationActive: currentGenerationActive,
      };
    }

    // Helpful for debugging CI/dev hangs without being too spammy.
    if (now - lastLogAt > 12000) {
      lastLogAt = now;
      console.error(
        `[custom_web_chatgpt] waiting_for_image elapsedMs=${now - startedAt} baseline=${baseline.size} candidateStable=${candidateIsStable} generationActive=${generationActive} assistantPending=${assistantPending}`
      );
    }
    await sleep(2000);
  }

  return {
    media: lastMedia,
    candidate: lastCandidate,
    assistantText: lastAssistantText,
    assistantPending: currentAssistantPending,
    generationActive: currentGenerationActive,
  };
};

const searchConversations = async (windowId: string, query: string, openFirst: boolean) => {
  const script = `(() => {
  const normalized = ${JSON.stringify(query.toLowerCase())};
  const scope = document.querySelector('nav, aside, [aria-label*="chat history" i], [data-testid*="sidebar" i]') || document.body;
  const elements = Array.from(scope.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const matches = [];
  const seen = new Set();
  let firstMatchEl = null;

  for (const el of elements) {
    const text = (el.textContent || '').trim();
    if (!text) continue;
    const lower = text.toLowerCase();
    if (!lower.includes(normalized)) continue;
    const href = el instanceof HTMLAnchorElement ? el.href : el.getAttribute('href');
    const key = text + '::' + (href || '');
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({ title: text, href: href || null });
    if (!firstMatchEl) {
      firstMatchEl = el;
    }
  }

  let opened = false;
  if (openFirst && firstMatchEl) {
    firstMatchEl.click();
    opened = true;
  }

  return { query: ${JSON.stringify(query)}, count: matches.length, matches, opened };
})()`;

  return runBrowserScript(windowId, script, 'Search ChatGPT conversations');
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[aria-label*=\"New chat\" i]',
    'button[aria-label*=\"New chat\" i]',
    'button[data-testid*=\"new-chat\" i]'
  ];
  for (const selector of candidates) {
    const el = document.querySelector(selector);
    if (el) {
      el.click();
      return { clicked: true, selector };
    }
  }
  // Fallback: search by visible text.
  const scope = document.querySelector('nav, aside, [data-testid*=\"sidebar\" i]') || document.body;
  const elements = Array.from(scope.querySelectorAll('a, button, [role=\"button\"], [role=\"link\"]'));
  const pick = elements.find(el => /\\bnew\\s+chat\\b/i.test((el.textContent || '').trim()));
  if (pick) {
    pick.click();
    return { clicked: true, selector: 'text:new chat' };
  }
  return { clicked: false };
})()`;

  return runBrowserScript(windowId, script, 'Open ChatGPT new chat');
};

const getPageInfo = async (
  windowId: string,
  reason: string
): Promise<{ url?: string; title?: string }> => {
  try {
    const result = await runBrowserScript(
      windowId,
      '({ url: location.href, title: document.title })',
      reason
    );
    if (result && typeof result === 'object') {
      const record = result as Record<string, unknown>;
      return {
        url: parseString(record.url),
        title: parseString(record.title),
      };
    }
  } catch {
    // Ignore page info failures.
  }
  return {};
};

const listBrowserTabs = async (windowId: string): Promise<BrowserTabSummary[]> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'list_tabs', windowId },
      reason: 'List browser tabs for ChatGPT login assist',
      timeoutMs: 60000,
      hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any)?.tabs) ? (result as any).tabs : [];
    return tabs
      .filter((tab: any) => tab && typeof tab === 'object')
      .map((tab: any) => ({
        url: parseString(tab.url),
        title: parseString(tab.title),
        active: tab.active === true || tab.isActive === true,
        tabId: typeof tab.tabId === 'number' ? tab.tabId : undefined,
        index: typeof tab.index === 'number' ? tab.index : undefined,
      }));
  } catch {
    return [];
  }
};

const getUrlHost = (value?: string): string => {
  if (!value) return '';
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const matchesContinueUrlHost = (value: string | undefined, continueUrl: string): boolean => {
  const currentHost = getUrlHost(value);
  const targetHost = getUrlHost(continueUrl);
  if (!currentHost || !targetHost) return false;
  return (
    currentHost === targetHost ||
    currentHost.endsWith(`.${targetHost}`) ||
    targetHost.endsWith(`.${currentHost}`)
  );
};

const switchBackToContinueTab = async (windowId: string, continueUrl: string): Promise<boolean> => {
  const tabs = await listBrowserTabs(windowId);
  const targetTab = tabs.find(tab => !tab.active && matchesContinueUrlHost(tab.url, continueUrl));
  if (!targetTab) {
    return false;
  }

  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'switch_tab',
      windowId,
      ...(typeof targetTab.tabId === 'number'
        ? { tabId: targetTab.tabId }
        : { tabIndex: targetTab.index ?? 0 }),
    },
    reason: 'ChatGPT login assist: switch back to provider tab',
    timeoutMs: 60000,
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  }).catch(() => null);
  rememberTrackedTabId(windowId, targetTab.tabId);
  await sleep(900);
  return true;
};

const navigateBackToContinueUrl = async (
  windowId: string,
  continueUrl: string,
  reason: string
): Promise<boolean> => {
  if (!continueUrl) {
    return false;
  }

  try {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        ...buildBrowserTargetArgs(windowId),
        url: continueUrl,
        openInBackground: true,
      },
      reason,
      timeoutMs: 60000,
      hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
    });
    await sleep(1200);
    return true;
  } catch {
    return false;
  }
};

type LoginSurfaceState = {
  url?: string;
  title?: string;
  loginButtonVisible: boolean;
  providerButtonVisible: boolean;
  googleButtonVisible: boolean;
  chooserVisible: boolean;
};

const readLoginSurfaceState = async (windowId: string): Promise<LoginSurfaceState> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => String(el?.textContent || '').replace(/\\s+/g, ' ').trim();
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch {
      return true;
    }
  };
  const all = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el));
  const combinedTexts = all.map((el) => {
    const value =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? String(el.value || '')
        : String(el.getAttribute?.('value') || '');
    return lower([
      text(el),
      el.getAttribute?.('aria-label') || '',
      el.getAttribute?.('title') || '',
      value,
      el.getAttribute?.('href') || ''
    ].join(' '));
  });
  const loginButtonVisible = combinedTexts.some((value) =>
    value.includes('log in') || value.includes('login') || value.includes('sign in')
  );
  const googleButtonVisible = combinedTexts.some((value) =>
    value.includes('google') &&
    (value.includes('continue') || value.includes('sign in') || value.includes('login') || value.includes('log in'))
  );
  const providerButtonVisible = combinedTexts.some((value) =>
    (value.includes('google') || value.includes('apple') || value.includes('facebook')) &&
    (value.includes('continue') || value.includes('sign in') || value.includes('login') || value.includes('log in'))
  );
  return {
    url: location.href,
    title: document.title,
    loginButtonVisible,
    providerButtonVisible,
    googleButtonVisible,
    chooserVisible: String(location.hostname || '').toLowerCase().includes('accounts.google.com'),
  };
})()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'ChatGPT login assist: read login surface'
  );
  if (result && typeof result === 'object') {
    return {
      url: parseString((result as any).url),
      title: parseString((result as any).title),
      loginButtonVisible: (result as any).loginButtonVisible === true,
      providerButtonVisible: (result as any).providerButtonVisible === true,
      googleButtonVisible: (result as any).googleButtonVisible === true,
      chooserVisible: (result as any).chooserVisible === true,
    };
  }
  return {
    loginButtonVisible: false,
    providerButtonVisible: false,
    googleButtonVisible: false,
    chooserVisible: false,
  };
};

const loginSurfaceProgressed = (
  before: LoginSurfaceState,
  after: LoginSurfaceState,
  options?: { requireGoogleChooser?: boolean }
): boolean => {
  if (options?.requireGoogleChooser) {
    return (
      after.chooserVisible ||
      /accounts\.google\.com/i.test(after.url || '') ||
      ((after.url || '') !== (before.url || '') && /google|auth|oauth/i.test(after.url || ''))
    );
  }

  return (
    after.chooserVisible ||
    (!before.providerButtonVisible && after.providerButtonVisible) ||
    (!before.googleButtonVisible && after.googleButtonVisible) ||
    (after.url || '') !== (before.url || '') ||
    (after.title || '') !== (before.title || '')
  );
};

const performViewportClick = async (
  windowId: string,
  target: Record<string, unknown>,
  reason: string
): Promise<{ clicked: boolean; detached: boolean }> => {
  const centerX = parseNumber(target.centerX);
  const centerY = parseNumber(target.centerY);
  const viewportWidth = parseNumber(target.viewportWidth);
  const viewportHeight = parseNumber(target.viewportHeight);
  if (
    centerX === undefined ||
    centerY === undefined ||
    viewportWidth === undefined ||
    viewportHeight === undefined
  ) {
    return { clicked: false, detached: false };
  }

  try {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'click',
        ...buildBrowserTargetArgs(windowId),
        x: centerX,
        y: centerY,
        screenshotWidth: viewportWidth,
        screenshotHeight: viewportHeight,
        clickType: 'left',
      },
      reason,
      timeoutMs: 60000,
      hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
    });
    return { clicked: true, detached: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '');
    if (/Detached while handling command/i.test(message)) {
      forgetTrackedTabId(windowId);
    }
    return {
      clicked: false,
      detached: /Detached while handling command/i.test(message),
    };
  }
};

const isGoogleAuthLikeTab = (tab: BrowserTabSummary): boolean => {
  const url = String(tab.url || '');
  const title = String(tab.title || '');
  return /accounts\.google\.com/i.test(url) || /account chooser|sign in/i.test(title);
};

const switchToGoogleAuthTabIfPresent = async (
  windowId: string,
  tabsBefore: BrowserTabSummary[]
): Promise<boolean> => {
  const tabsAfter = await listBrowserTabs(windowId);
  const beforeIds = new Set(
    tabsBefore
      .map(tab => (typeof tab.tabId === 'number' ? tab.tabId : null))
      .filter((value): value is number => value !== null)
  );

  const newGoogleTab = tabsAfter.find(
    tab => typeof tab.tabId === 'number' && !beforeIds.has(tab.tabId) && isGoogleAuthLikeTab(tab)
  );

  if (!newGoogleTab) {
    return false;
  }

  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'switch_tab',
      windowId,
      ...(typeof newGoogleTab.tabId === 'number'
        ? { tabId: newGoogleTab.tabId }
        : { tabIndex: newGoogleTab.index ?? 0 }),
    },
    reason: 'ChatGPT login assist: switch to Google auth tab',
    timeoutMs: 60000,
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  }).catch(() => null);
  rememberTrackedTabId(windowId, newGoogleTab.tabId);
  await sleep(900);
  return true;
};

const openGoogleAccountChooser = async (
  windowId: string,
  continueUrl: string
): Promise<boolean> => {
  if (!continueUrl) {
    return false;
  }

  try {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        ...buildBrowserTargetArgs(windowId),
        url: `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`,
        openInBackground: true,
        background: true,
        active: false,
      },
      reason: 'ChatGPT login assist: open Google account chooser',
      timeoutMs: 60000,
      hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
    });
    await sleep(1200);
    return true;
  } catch {
    return false;
  }
};

const dispatchDomClick = async (
  windowId: string,
  matcherKind: 'login' | 'provider' | 'signout',
  provider?: 'google' | 'apple' | 'facebook'
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const kind = ${JSON.stringify('__MATCHER_KIND__')};
  const provider = ${JSON.stringify('__PROVIDER__')}.toLowerCase();
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => String(el?.textContent || '').replace(/\\s+/g, ' ').trim();
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch {
      return true;
    }
  };
  const isLikelyClickable = (el) => {
    const role = lower(el.getAttribute?.('role') || '');
    const tag = lower(el.tagName || '');
    const cursor = lower(window.getComputedStyle(el).cursor || '');
    return (
      tag === 'a' ||
      tag === 'button' ||
      tag === 'input' ||
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      typeof el.onclick === 'function' ||
      Number(el.tabIndex) >= 0
    );
  };
  const combinedFor = (el) => {
    const value =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? String(el.value || '')
        : String(el.getAttribute?.('value') || '');
    return lower([
      text(el),
      el.getAttribute?.('aria-label') || '',
      el.getAttribute?.('title') || '',
      value,
      el.getAttribute?.('href') || ''
    ].join(' '));
  };
  const scoreCandidate = (el, combined) => {
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const centerX = rect ? rect.left + rect.width / 2 : 0;
    const centerY = rect ? rect.top + rect.height / 2 : 0;
    let score = 0;
    if (el.tagName === 'BUTTON') score += 10;
    if (el.tagName === 'A') score += 6;
    if (kind === 'login') {
      if (combined === 'log in' || combined === 'sign in' || combined === 'login') score += 80;
      if (combined.includes(' log in') || combined.includes(' sign in') || combined.includes(' login')) score += 25;
      if (rect && centerY < Math.max(180, window.innerHeight * 0.35)) score += 24;
      if (rect && centerX > window.innerWidth * 0.55) score += 24;
    } else if (kind === 'provider') {
      if (combined.includes(provider)) score += 40;
      if (combined.includes('continue with')) score += 32;
      if (combined.includes('continue')) score += 12;
      if (combined.includes('sign in') || combined.includes('log in') || combined.includes('login')) score += 12;
      if (rect && Math.abs(centerX - window.innerWidth / 2) < window.innerWidth * 0.28) score += 18;
      if (rect && centerY < window.innerHeight * 0.8) score += 10;
    } else if (kind === 'signout') {
      if (combined.includes('sign out') || combined.includes('log out') || combined.includes('logout')) score += 60;
    }
    if (rect) {
      const area = Math.max(0, rect.width) * Math.max(0, rect.height);
      if (area > 800) score += 8;
    }
    return score;
  };
  const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
  const scored = candidates
    .map((el) => {
      const combined = combinedFor(el);
      let matches = false;
      if (kind === 'login') {
        matches = combined.includes('log in') || combined.includes('login') || combined.includes('sign in');
      } else if (kind === 'signout') {
        matches = combined.includes('sign out') || combined.includes('log out') || combined.includes('logout');
      } else {
        matches =
          combined.includes(provider) &&
          (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'));
      }
      return { el, matches, score: matches ? scoreCandidate(el, combined) : -1 };
    })
    .filter(entry => entry.matches)
    .sort((a, b) => b.score - a.score);
  const pick = scored[0]?.el || null;
  if (!pick) return { clicked: false };
  const label = (text(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  const events = ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  for (const eventName of events) {
    try {
      pick.dispatchEvent(new MouseEvent(eventName, { bubbles: true, cancelable: true, view: window }));
    } catch {}
  }
  try {
    if (pick instanceof HTMLElement) {
      pick.click();
    }
  } catch {}
  return { clicked: true, label: label || null };
})()`
    .replace('__MATCHER_KIND__', matcherKind)
    .replace('__PROVIDER__', provider || '');

  const result = await runBrowserScript(
    windowId,
    script,
    'ChatGPT login assist: DOM click fallback'
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const clickLoginButton = async (
  windowId: string
): Promise<{ clicked: boolean; label: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const txt = (el) => normalize(el?.innerText || el?.textContent || '');
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch {
      return true;
    }
  };
  const isLikelyClickable = (el) => {
    const role = lower(el.getAttribute?.('role') || '');
    const tag = lower(el.tagName || '');
    const cursor = lower(window.getComputedStyle(el).cursor || '');
    return (
      tag === 'a' ||
      tag === 'button' ||
      tag === 'input' ||
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      typeof el.onclick === 'function' ||
      Number(el.tabIndex) >= 0
    );
  };
  const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
  const scoreCandidate = (el, combined) => {
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    let score = 0;
    if (el.tagName === 'BUTTON') score += 10;
    if (combined === 'log in' || combined === 'sign in' || combined === 'login') score += 80;
    if (combined.includes(' log in') || combined.includes(' sign in') || combined.includes(' login')) score += 25;
    if (centerY < Math.max(180, window.innerHeight * 0.35)) score += 24;
    if (centerX > window.innerWidth * 0.55) score += 24;
    if (rect.width * rect.height > 800) score += 8;
    return score;
  };
  const scored = candidates.map((el) => {
    const t = lower(txt(el));
    const aria = lower(normalize(el.getAttribute?.('aria-label') || ''));
    const title = lower(normalize(el.getAttribute?.('title') || ''));
    const value = lower(normalize(el.getAttribute?.('value') || ''));
    const combined = [t, aria, title, value].join(' ');
    const matches = (
      combined === 'log in' ||
      combined === 'login' ||
      combined === 'sign in' ||
      combined.includes(' log in') ||
      combined.includes(' login') ||
      combined.includes(' sign in')
    );
    return { el, matches, score: matches ? scoreCandidate(el, combined) : -1 };
  }).filter(entry => entry.matches).sort((a, b) => b.score - a.score);
  const pick = scored[0]?.el || null;
  if (!pick) return { found: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  const rect = pick.getBoundingClientRect();
  return {
    found: true,
    label: label || null,
    centerX: Math.round(rect.left + rect.width / 2),
    centerY: Math.round(rect.top + rect.height / 2),
    viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
    viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
  };
})()`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = await readLoginSurfaceState(windowId).catch(() => ({
      loginButtonVisible: true,
      providerButtonVisible: false,
      googleButtonVisible: false,
      chooserVisible: false,
    }));
    const result = await runBrowserScript(windowId, script, 'ChatGPT login assist: click sign in');
    if (result && typeof result === 'object') {
      const label = parseString((result as any).label) || null;
      const nativeClick = await performViewportClick(
        windowId,
        result as Record<string, unknown>,
        'ChatGPT login assist: native click sign in'
      );
      if (nativeClick.clicked || nativeClick.detached) {
        await sleep(900);
        const afterNative = await readLoginSurfaceState(windowId).catch(() => before);
        if (loginSurfaceProgressed(before, afterNative)) {
          return { clicked: true, label };
        }
      }

      const domClicked = await dispatchDomClick(windowId, 'login');
      if (domClicked.clicked) {
        await sleep(900);
        const afterDom = await readLoginSurfaceState(windowId).catch(() => before);
        if (loginSurfaceProgressed(before, afterDom)) {
          return { clicked: true, label: domClicked.label || label };
        }
      }
    }
    await sleep(700);
  }
  return { clicked: false, label: null };
};

const clickContinueWithProvider = async (
  windowId: string,
  provider: 'google' | 'apple' | 'facebook'
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const provider = ${JSON.stringify('__PROVIDER__')}.toLowerCase();
  const lower = (s) => (s || '').toLowerCase();
  const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const txt = (el) => normalize(el?.innerText || el?.textContent || '');
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch {
      return true;
    }
  };
  const isLikelyClickable = (el) => {
    const role = lower(el.getAttribute?.('role') || '');
    const tag = lower(el.tagName || '');
    const cursor = lower(window.getComputedStyle(el).cursor || '');
    return (
      tag === 'a' ||
      tag === 'button' ||
      tag === 'input' ||
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      typeof el.onclick === 'function' ||
      Number(el.tabIndex) >= 0
    );
  };
  const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
  const scoreCandidate = (el, combined) => {
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    let score = 0;
    if (el.tagName === 'BUTTON') score += 10;
    if (combined.includes(provider)) score += 40;
    if (combined.includes('continue with')) score += 32;
    if (combined.includes('continue')) score += 12;
    if (combined.includes('sign in') || combined.includes('log in') || combined.includes('login')) score += 12;
    if (Math.abs(centerX - window.innerWidth / 2) < window.innerWidth * 0.28) score += 18;
    if (centerY < window.innerHeight * 0.8) score += 10;
    if (rect.width * rect.height > 800) score += 8;
    return score;
  };
  const scored = candidates.map((el) => {
    const t = lower(txt(el));
    const aria = lower(normalize(el.getAttribute?.('aria-label') || ''));
    const title = lower(normalize(el.getAttribute?.('title') || ''));
    const value = lower(normalize(el.getAttribute?.('value') || ''));
    const combined = [t, aria, title, value].join(' ');
    const matches = (
      combined.includes(provider) &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
    return { el, matches, score: matches ? scoreCandidate(el, combined) : -1 };
  }).filter(entry => entry.matches).sort((a, b) => b.score - a.score);
  const pick = scored[0]?.el || null;
  if (!pick) return { found: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  const rect = pick.getBoundingClientRect();
  return {
    found: true,
    label: label || null,
    centerX: Math.round(rect.left + rect.width / 2),
    centerY: Math.round(rect.top + rect.height / 2),
    viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
    viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
  };
})()`.replace('__PROVIDER__', provider);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const tabsBeforeAttempt = await listBrowserTabs(windowId);
    const before = await readLoginSurfaceState(windowId).catch(() => ({
      loginButtonVisible: false,
      providerButtonVisible: true,
      googleButtonVisible: provider === 'google',
      chooserVisible: false,
    }));
    const result = await runBrowserScript(
      windowId,
      script,
      `ChatGPT login assist: click continue with ${provider}`
    );
    if (result && typeof result === 'object') {
      const label = parseString((result as any).label) || null;
      const domClicked = await dispatchDomClick(windowId, 'provider', provider);
      if (domClicked.clicked) {
        await sleep(1200);
        const recoveredGoogleAuthTab =
          provider === 'google'
            ? await switchToGoogleAuthTabIfPresent(windowId, tabsBeforeAttempt).catch(() => false)
            : false;
        const afterDom = await readLoginSurfaceState(windowId).catch(() => before);
        if (
          loginSurfaceProgressed(before, afterDom, {
            requireGoogleChooser: provider === 'google',
          }) ||
          recoveredGoogleAuthTab
        ) {
          return { clicked: true, label: domClicked.label || label };
        }
      }

      const nativeClick = await performViewportClick(
        windowId,
        result as Record<string, unknown>,
        `ChatGPT login assist: native click continue with ${provider}`
      );
      if (nativeClick.clicked || nativeClick.detached) {
        await sleep(1200);
        const recoveredGoogleAuthTab =
          provider === 'google'
            ? await switchToGoogleAuthTabIfPresent(windowId, tabsBeforeAttempt).catch(() => false)
            : false;
        const afterNative = await readLoginSurfaceState(windowId).catch(() => before);
        if (
          loginSurfaceProgressed(before, afterNative, {
            requireGoogleChooser: provider === 'google',
          }) ||
          recoveredGoogleAuthTab
        ) {
          return { clicked: true, label };
        }
      }
    }
    await sleep(800);
  }
  return { clicked: false };
};

const clickContinueWithGoogle = async (windowId: string) =>
  clickContinueWithProvider(windowId, 'google');

const clickSignOutButton = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch {
      return true;
    }
  };
  const isLikelyClickable = (el) => {
    const role = lower(el.getAttribute?.('role') || '');
    const tag = lower(el.tagName || '');
    const cursor = lower(window.getComputedStyle(el).cursor || '');
    return (
      tag === 'a' ||
      tag === 'button' ||
      tag === 'input' ||
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      typeof el.onclick === 'function' ||
      Number(el.tabIndex) >= 0
    );
  };
  const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const value = lower(el.getAttribute?.('value') || '');
    const combined = [t, aria, title, value].join(' ');
    return combined.includes('sign out') || combined.includes('log out') || combined.includes('logout');
  });
  if (!pick) return { found: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  const rect = pick.getBoundingClientRect();
  return {
    found: true,
    label: label || null,
    centerX: Math.round(rect.left + rect.width / 2),
    centerY: Math.round(rect.top + rect.height / 2),
    viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
    viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
  };
})()`;
  const result = await runBrowserScript(windowId, script, 'ChatGPT login assist: click sign out');
  if (result && typeof result === 'object') {
    const centerX = parseNumber((result as any).centerX);
    const centerY = parseNumber((result as any).centerY);
    const viewportWidth = parseNumber((result as any).viewportWidth);
    const viewportHeight = parseNumber((result as any).viewportHeight);
    let clicked = false;
    if (
      centerX !== undefined &&
      centerY !== undefined &&
      viewportWidth !== undefined &&
      viewportHeight !== undefined
    ) {
      try {
        await runTool({
          toolName: 'p1_browser',
          args: {
            action: 'click',
            ...buildBrowserTargetArgs(windowId),
            x: centerX,
            y: centerY,
            screenshotWidth: viewportWidth,
            screenshotHeight: viewportHeight,
            clickType: 'left',
          },
          reason: 'ChatGPT login assist: native click sign out',
          timeoutMs: 60000,
          hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
        });
        clicked = true;
      } catch {
        clicked = false;
      }
    }
    return {
      clicked,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};
const checkChatgptLoginState = async (
  windowId: string
): Promise<{ loggedOut: boolean; reason?: string }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const body = lower(document.body?.innerText || '');
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const hasLoginButton = candidates.some((el) => {
    const t = lower(normalize(el.innerText || el.textContent || ''));
    const aria = lower(normalize(el.getAttribute?.('aria-label') || ''));
    const combined = [t, aria].join(' ');
    return combined.includes('sign in') || combined.includes('log in') || combined.includes('login');
  });
  if (hasLoginButton) return { loggedOut: true, reason: 'login_button_visible' };
  if (body.includes('sign in') && body.includes('google')) return { loggedOut: true, reason: 'signin_prompt' };
  return { loggedOut: false };
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'ChatGPT login assist: check login state'
  );
  if (result && typeof result === 'object') {
    return {
      loggedOut: (result as any).loggedOut === true,
      reason: parseString((result as any).reason),
    };
  }
  return { loggedOut: false };
};

const selectGoogleAccountIfVisible = async (
  windowId: string,
  options?: { autoSelect?: boolean }
): Promise<{
  chooserVisible: boolean;
  accountCount: number;
  accounts: string[];
  selected: boolean;
  selectedEmail?: string;
}> => {
  const script = `(() => {
  const host = String(location.hostname || '').toLowerCase();
  const chooserVisible = host.includes('accounts.google.com');

  const normalize = (v) => String(v || '').trim().toLowerCase();
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch {
      return true;
    }
  };

  const emailByEl = (el) => {
    const candidates = [
      el.getAttribute?.('data-identifier'),
      el.getAttribute?.('data-email'),
      el.getAttribute?.('aria-label'),
      el.textContent,
    ];
    for (const raw of candidates) {
      const text = String(raw || '').trim();
      const match = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i);
      if (match && match[0]) return match[0];
    }
    return '';
  };

  const clickable = Array.from(
    document.querySelectorAll(
      '[data-identifier], [data-email], div[role="link"], a[role="link"], li[role="link"], div[role="button"], button'
    )
  )
    .filter(el => isVisible(el))
    .map(el => ({ el, email: emailByEl(el) }))
    .filter(entry => entry.email.length > 0);

  const accounts = Array.from(new Set(clickable.map(entry => entry.email)));
  let selected = false;
  let selectedEmail = '';
  let centerX = null;
  let centerY = null;
  let viewportWidth = null;
  let viewportHeight = null;

  const shouldSelect = ${options?.autoSelect === true ? 'true' : 'false'};
  if (shouldSelect && chooserVisible && clickable.length > 0) {
    try {
      clickable[0].el.scrollIntoView({ block: 'center', inline: 'center' });
    } catch {}
    const rect = clickable[0].el.getBoundingClientRect();
    centerX = Math.round(rect.left + rect.width / 2);
    centerY = Math.round(rect.top + rect.height / 2);
    viewportWidth = Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0);
    viewportHeight = Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0);
    selectedEmail = clickable[0].email;
  }

  return {
    chooserVisible,
    accountCount: accounts.length,
    accounts,
    selected,
    selectedEmail,
    centerX,
    centerY,
    viewportWidth,
    viewportHeight,
  };
})()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'ChatGPT login assist: list Google accounts'
  );
  if (result && typeof result === 'object') {
    const centerX = parseNumber((result as any).centerX);
    const centerY = parseNumber((result as any).centerY);
    const viewportWidth = parseNumber((result as any).viewportWidth);
    const viewportHeight = parseNumber((result as any).viewportHeight);
    let selected = false;
    if (
      options?.autoSelect === true &&
      centerX !== undefined &&
      centerY !== undefined &&
      viewportWidth !== undefined &&
      viewportHeight !== undefined
    ) {
      try {
        await runTool({
          toolName: 'p1_browser',
          args: {
            action: 'click',
            ...buildBrowserTargetArgs(windowId),
            x: centerX,
            y: centerY,
            screenshotWidth: viewportWidth,
            screenshotHeight: viewportHeight,
            clickType: 'left',
          },
          reason: 'ChatGPT login assist: select Google account',
          timeoutMs: 60000,
          hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
        });
        selected = true;
      } catch {
        selected = false;
      }
    }
    return {
      chooserVisible: (result as any).chooserVisible === true,
      accountCount: parseNumber((result as any).accountCount) || 0,
      accounts: Array.isArray((result as any).accounts)
        ? (result as any).accounts.map((value: unknown) => String(value))
        : [],
      selected,
      selectedEmail: parseString((result as any).selectedEmail) || undefined,
    };
  }
  return {
    chooserVisible: false,
    accountCount: 0,
    accounts: [],
    selected: false,
    selectedEmail: undefined,
  };
};

const runGoogleLoginAssist = async (
  windowId: string,
  continueUrl: string,
  forceRelogin = false
): Promise<Record<string, string>> => {
  const tabsBefore = await listBrowserTabs(windowId);
  let surfaceState = await readLoginSurfaceState(windowId).catch(() => ({
    loginButtonVisible: true,
    providerButtonVisible: false,
    googleButtonVisible: false,
    chooserVisible: false,
  }));
  let clickedLogin = { clicked: false, label: null as string | null };
  if (!surfaceState.providerButtonVisible && !surfaceState.chooserVisible) {
    clickedLogin = await clickLoginButton(windowId);
    await sleep(900);
    surfaceState = await readLoginSurfaceState(windowId).catch(() => surfaceState);
  }

  const signOutResult = forceRelogin
    ? await clickSignOutButton(windowId).catch(() => ({ clicked: false, label: null }))
    : { clicked: false, label: null as string | null };
  if (signOutResult.clicked) {
    await sleep(900);
  }

  const providerOrder: Array<'google' | 'apple' | 'facebook'> = ['google', 'apple', 'facebook'];
  const providerClicks: Record<string, { clicked: boolean; label?: string | null }> = {};
  let selectedProvider = '';
  for (const provider of providerOrder) {
    if (
      provider === 'google' &&
      !surfaceState.googleButtonVisible &&
      !surfaceState.providerButtonVisible
    ) {
      surfaceState = await readLoginSurfaceState(windowId).catch(() => surfaceState);
    }
    const result = await clickContinueWithProvider(windowId, provider).catch(() => ({
      clicked: false,
      label: null,
    }));
    providerClicks[provider] = result;
    if (result.clicked) {
      selectedProvider = provider;
      await sleep(900);
      break;
    }
    await sleep(500);
  }

  const tabsAfter = await listBrowserTabs(windowId);
  const beforeSet = new Set(tabsBefore.map(tab => tab.url).filter(Boolean) as string[]);
  const newTabUrls = tabsAfter
    .map(tab => tab.url)
    .filter((url): url is string => Boolean(url))
    .filter(url => !beforeSet.has(url));
  const oauthUrl =
    newTabUrls.find(url =>
      /accounts\.google\.com|appleid\.apple\.com|facebook\.com|oauth|auth/i.test(url)
    ) || '';

  let accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: true }).catch(
    () => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    })
  );
  if (selectedProvider === 'google' && !accountPick.selected && !accountPick.chooserVisible) {
    const openedChooser = await openGoogleAccountChooser(windowId, continueUrl).catch(() => false);
    if (openedChooser) {
      accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: true }).catch(
        () => ({
          chooserVisible: false,
          accountCount: 0,
          accounts: [],
          selected: false,
          selectedEmail: undefined as string | undefined,
        })
      );
    }
  }
  let pageInfo = await getPageInfo(windowId, 'ChatGPT login assist page info');
  if (accountPick.selected) {
    selectedProvider = 'google';
    await sleep(900);
    pageInfo = await getPageInfo(windowId, 'ChatGPT login assist page info after selection');
    if (
      /google\./i.test(pageInfo.url || '') &&
      !matchesContinueUrlHost(pageInfo.url, continueUrl) &&
      (await switchBackToContinueTab(windowId, continueUrl))
    ) {
      pageInfo = await getPageInfo(windowId, 'ChatGPT login assist page info after tab return');
    }
    if (
      /google\./i.test(pageInfo.url || '') &&
      !matchesContinueUrlHost(pageInfo.url, continueUrl)
    ) {
      await navigateBackToContinueUrl(
        windowId,
        continueUrl,
        'ChatGPT login assist: return to provider after Google account selection'
      );
      pageInfo = await getPageInfo(
        windowId,
        'ChatGPT login assist page info after provider return'
      );
    }
  }

  const loginState = await checkChatgptLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));
  const settled = await waitForLoginAssistSettlement(windowId, continueUrl, pageInfo, loginState);
  pageInfo = settled.pageInfo;
  const finalLoginState = settled.loginState;
  const needsUserAction =
    finalLoginState.loggedOut ||
    (Boolean(oauthUrl) && !accountPick.selected) ||
    (accountPick.chooserVisible && accountPick.accountCount === 0) ||
    /error 400|bad request/i.test(pageInfo.title || '') ||
    (/google\./i.test(pageInfo.url || '') && !matchesContinueUrlHost(pageInfo.url, continueUrl));

  return {
    clickedLogin: String(clickedLogin.clicked),
    clickedLoginLabel: clickedLogin.label || '',
    clickedGoogle: String(providerClicks.google?.clicked === true),
    clickedGoogleLabel: providerClicks.google?.label || '',
    clickedApple: String(providerClicks.apple?.clicked === true),
    clickedAppleLabel: providerClicks.apple?.label || '',
    clickedFacebook: String(providerClicks.facebook?.clicked === true),
    clickedFacebookLabel: providerClicks.facebook?.label || '',
    selectedProvider,
    forcedRelogin: String(forceRelogin),
    clickedSignOut: String(signOutResult.clicked),
    clickedSignOutLabel: signOutResult.label || '',
    oauthUrl,
    currentUrl: pageInfo.url || '',
    currentTitle: pageInfo.title || '',
    loggedOut: String(finalLoginState.loggedOut),
    loginReason: finalLoginState.reason || '',
    chooserVisible: String(accountPick.chooserVisible),
    googleAccountCount: String(accountPick.accountCount),
    googleAccounts: JSON.stringify(accountPick.accounts),
    selectedGoogleAccount: accountPick.selectedEmail || '',
    selectedGoogleAccountClicked: String(accountPick.selected),
    needsUserAction: String(needsUserAction),
  };
};

const waitForLoginAssistSettlement = async (
  windowId: string,
  continueUrl: string,
  initialPageInfo: { url?: string; title?: string },
  initialLoginState: { loggedOut: boolean; reason?: string }
): Promise<{
  pageInfo: { url?: string; title?: string };
  loginState: { loggedOut: boolean; reason?: string };
}> => {
  let pageInfo = initialPageInfo;
  let loginState = initialLoginState;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const onGoogleIntermediary =
      /google\./i.test(pageInfo.url || '') && !matchesContinueUrlHost(pageInfo.url, continueUrl);
    if (!loginState.loggedOut && !onGoogleIntermediary) {
      break;
    }

    await sleep(1500);

    if (onGoogleIntermediary) {
      const switched = await switchBackToContinueTab(windowId, continueUrl).catch(() => false);
      if (!switched) {
        await navigateBackToContinueUrl(
          windowId,
          continueUrl,
          'ChatGPT login assist: recover from Google intermediary'
        ).catch(() => false);
      }
    }

    pageInfo = await getPageInfo(windowId, 'ChatGPT login assist settle check');
    loginState = await checkChatgptLoginState(windowId).catch(() => ({
      loggedOut: true,
      reason: 'login_state_unavailable',
    }));
  }

  return { pageInfo, loginState };
};

const runListGoogleAccounts = async (
  windowId: string,
  continueUrl: string
): Promise<Record<string, string>> => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      ...buildBrowserTargetArgs(windowId),
      url: `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`,
      openInBackground: true,
    },
    reason: 'ChatGPT login assist: open Google Account Chooser for account listing',
    timeoutMs: 60000,
    hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
  }).catch(() => null);
  await sleep(700);

  let accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: false }).catch(
    () => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    })
  );
  let pageInfo = await getPageInfo(windowId, 'ChatGPT account listing page info');
  const chooserBadRequest =
    /error 400|bad request/i.test(pageInfo.title || '') ||
    (/accounts\.google\.com/i.test(pageInfo.url || '') &&
      /error/i.test(pageInfo.title || '') &&
      accountPick.accountCount === 0);
  if (chooserBadRequest) {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        ...buildBrowserTargetArgs(windowId),
        url: 'https://accounts.google.com/AccountChooser',
        openInBackground: true,
      },
      reason: 'ChatGPT account listing: recover Google AccountChooser from bad request',
      timeoutMs: 60000,
      hiddenFromConversation: INTERNAL_TOOL_CALL_HIDDEN,
    }).catch(() => null);
    await sleep(700);
    accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: false }).catch(() => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    }));
    pageInfo = await getPageInfo(windowId, 'ChatGPT account listing page info after recovery');
  }

  return {
    chooserVisible: String(accountPick.chooserVisible),
    googleAccountCount: String(accountPick.accountCount),
    googleAccounts: JSON.stringify(accountPick.accounts),
    currentUrl: pageInfo.url || '',
    currentTitle: pageInfo.title || '',
    needsUserAction: String(accountPick.accountCount === 0),
  };
};

const runSendAction = async (windowId: string, input: NormalizedInput) => {
  if (!input.prompt) {
    throw new Error('prompt is required for send action.');
  }

  const result: Record<string, unknown> = {
    action: 'send',
  };

  await ensureImagesMode(windowId);
  await sleep(600);

  if (input.imageFilePath) {
    const attachResult = await runUploadImageAction(windowId, input.imageFilePath, {
      ensureImagesMode,
      sleep,
      ensureFileInputVisible,
      clearComposerAttachments,
      getComposerState,
      uploadFile,
      uploadSelectionLooksValid,
      waitForUploadQueue,
    });
    result.attachFileResult = attachResult;
    await sleep(300);
  }

  const typeMessageResult = await runSubmitPromptAction(windowId, input.prompt, sendPrompt);
  result.typeMessageResult = typeMessageResult;
  result.responseStarted = await detectAssistantResponseActive(windowId).catch(() => false);
  return result;
};

const run = async () => {
  resetWebToolRuntimeState();
  trackedTabIdsByWindowId.clear();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastRequestedAction = input.action;
  const usesReferenceImage = Boolean(input.imageFilePath);
  const resumeExistingEdit = input.action === 'edit_image' && !usesReferenceImage;

  const targetUrl =
    input.action === 'open_settings'
      ? `${BASE_URL}/settings`
      : input.action === 'generate_image' ||
          input.action === 'edit_image' ||
          input.action === 'send' ||
          input.action === 'type_message' ||
          input.action === 'attach_file' ||
          input.action === 'check_result'
        ? `${BASE_URL}/images`
        : BASE_URL;
  const nav = await navigateTo(targetUrl, input, 'Open ChatGPT');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: Record<string, unknown> | undefined;
  let imageUrls: string[] | undefined;
  let assistantText: string | undefined;
  let resultScreenshotPath: string | undefined;
  let downloadedImagePath: string | undefined;
  let downloadedImageSource: string | undefined;

  if (input.action === 'open' || input.action === 'check_login') {
    data = await runCheckLoginAction(nav.windowId, checkChatgptLoginState);
  } else if (input.action === 'new_chat') {
    data = await openNewChat(nav.windowId);
  } else if (input.action === 'ask') {
    if (!input.prompt) {
      throw new Error('prompt is required for ask action.');
    }
    data = await sendPrompt(nav.windowId, input.prompt);
    if (!data || typeof data !== 'object' || (data as any).sent !== true) {
      throw new Error(
        `Failed to submit prompt in ChatGPT ask flow: ${JSON.stringify(data || {}).slice(0, 500)}`
      );
    }
  } else if (input.action === 'check_result') {
    const result = await runCheckResultAction(nav.windowId, {
      extractMedia: async windowId =>
        (await extractMedia(windowId)) as { imageUrls: string[]; assistantText?: string },
      extractLatestAssistantImageCandidate: async windowId =>
        (await extractLatestAssistantImageCandidate(windowId)) as {
          assistantText?: string;
          assistantPending?: boolean;
          generationActive?: boolean;
          candidate?: { src?: string; href?: string; width?: number; height?: number };
        },
      shouldAbortForInProgressState,
      assistantTextLooksInProgress,
    });
    imageUrls = result.imageUrls;
    assistantText = result.assistantText;
    data = result.data as any;
  } else if (input.action === 'attach_file') {
    data = (await runUploadImageAction(nav.windowId, input.imageFilePath, {
      ensureImagesMode,
      sleep,
      ensureFileInputVisible,
      clearComposerAttachments,
      getComposerState,
      uploadFile,
      uploadSelectionLooksValid,
      waitForUploadQueue,
    })) as any;
  } else if (input.action === 'type_message') {
    data = (await runSubmitPromptAction(nav.windowId, input.prompt, sendPrompt)) as any;
  } else if (input.action === 'send') {
    data = await runSendAction(nav.windowId, input);
  } else if (input.action === 'generate_image' || input.action === 'edit_image') {
    if (!input.prompt && !resumeExistingEdit) {
      throw new Error('prompt is required for generate_image/edit_image actions.');
    }

    let phase = 'init';

    // Guard against hangs inside browser automation calls (we've seen rare cases where the
    // underlying browser step never returns despite per-call timeouts).
    const hardTimeoutMs = Math.min(Math.max(30_000, input.resultWaitMs + 60_000), 420_000);
    const hardDeadline = Date.now() + hardTimeoutMs;
    const hardTimer = setTimeout(() => {
      const msg = `Hard timeout after ${hardTimeoutMs}ms during ${input.action} (phase=${phase})`;
      console.error(`[custom_web_chatgpt] ${msg}`);
      const output: ChatgptToolOutput = {
        success: false,
        action: input.action,
        error: withChatgptFailureHints(msg, input.action),
      };
      console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
      process.exit(1);
    }, hardTimeoutMs);

    // ChatGPT image generation is significantly more reliable in Images mode than in a random
    // chat thread (and the UI/DOM differs). Ensure we are in Images mode before proceeding.
    phase = 'ensure_images_mode';
    await ensureImagesMode(nav.windowId);
    await sleep(750);

    if (usesReferenceImage) {
      phase = 'attach_file';
      const referenceImagePath = input.imageFilePath;
      if (!referenceImagePath) {
        throw new Error('Reference image path missing for edit_image upload flow.');
      }
      const attachFileResult = await runUploadImageAction(nav.windowId, referenceImagePath, {
        ensureImagesMode,
        sleep,
        ensureFileInputVisible,
        clearComposerAttachments,
        getComposerState,
        uploadFile,
        uploadSelectionLooksValid,
        waitForUploadQueue,
      });
      data = {
        ...(data || {}),
        attachFileResult,
      };
      await sleep(400);
    }

    const overallDeadline = Date.now() + Math.max(0, input.resultWaitMs);

    // Capture baseline BEFORE sending prompt so we don't accidentally include fast results.
    phase = 'baseline_extract_media';
    const baselineMedia = await extractMedia(nav.windowId);

    if (resumeExistingEdit) {
      data = { ...(data || {}), resumeExistingEdit: true };
    } else {
      phase = 'type_message';
      const typeMessageResult = await runSubmitPromptAction(nav.windowId, input.prompt, sendPrompt);
      data = { ...(data || {}), typeMessageResult };
    }

    const remainingForGeneration = Math.max(0, overallDeadline - Date.now());
    phase = 'wait_for_generated_image';
    let waitedBaseline = resumeExistingEdit ? [] : baselineMedia.imageUrls;
    // For edit flows, ChatGPT often emits an initial assistant turn like "Analyzing image" that
    // includes the original image (the upload) before producing the edited result. Treat that
    // first candidate as baseline so we wait for the *new* image.
    if (!resumeExistingEdit && usesReferenceImage && remainingForGeneration > 10_000) {
      phase = 'wait_for_edit_baseline';
      const warm = await waitForGeneratedImage(
        nav.windowId,
        Math.min(45_000, remainingForGeneration),
        waitedBaseline,
        {
          settleMs: 3000,
          idleMs: 0,
          requireGenerationIdle: false,
          requireAssistantComplete: false,
        }
      );
      const extraBaseline: string[] = [];
      if (warm.candidate?.src) extraBaseline.push(warm.candidate.src);
      if (Array.isArray(warm.media?.imageUrls) && warm.media.imageUrls.length) {
        extraBaseline.push(...warm.media.imageUrls);
      }
      waitedBaseline = Array.from(new Set([...waitedBaseline, ...extraBaseline].filter(Boolean)));
    }

    phase = 'wait_for_generated_image';
    const waited = await waitForGeneratedImage(
      nav.windowId,
      remainingForGeneration,
      waitedBaseline,
      usesReferenceImage
        ? { settleMs: 9000, idleMs: 2000, requireGenerationIdle: true }
        : { settleMs: 8000, idleMs: 3000, requireGenerationIdle: true }
    );
    imageUrls = waited.media.imageUrls;
    assistantText = waited.assistantText || waited.media.assistantText;
    let candidate =
      waited.candidate ||
      (imageUrls?.length ? { src: imageUrls[imageUrls.length - 1] } : undefined);
    let generationActive = Boolean(waited.generationActive);
    let assistantPending = Boolean(waited.assistantPending);

    console.error(
      `[custom_web_chatgpt] candidate src=${candidate?.src ? candidate.src.slice(0, 120) : 'none'} href=${(candidate as any)?.href ? String((candidate as any).href).slice(0, 120) : 'none'} images=${imageUrls?.length ?? 0}`
    );

    // Guard against grabbing the "analyzing/creating image" intermediate frame.
    if (
      candidate?.src &&
      shouldAbortForInProgressState({
        assistantText,
        assistantPending,
        generationActive,
      })
    ) {
      const remainingForFinalization = Math.max(0, hardDeadline - Date.now() - 2000);
      if (remainingForFinalization > 8000) {
        const confirmBaseline = Array.from(
          new Set([...(waitedBaseline || []), ...(imageUrls || []), candidate.src].filter(Boolean))
        );
        phase = 'wait_for_finalized_image';
        const confirmed = await waitForGeneratedImage(
          nav.windowId,
          Math.min(90_000, remainingForFinalization),
          confirmBaseline,
          { settleMs: 10_000, idleMs: 4000, requireGenerationIdle: true }
        );
        // Always update generation/assistant state from the confirmation wait, even if no new
        // candidate appeared — the outer flow uses the original candidate in that case.
        generationActive = Boolean(confirmed.generationActive);
        assistantPending = Boolean(confirmed.assistantPending);
        if (confirmed.candidate?.src) {
          candidate = confirmed.candidate;
          imageUrls = confirmed.media.imageUrls;
          assistantText = confirmed.assistantText || confirmed.media.assistantText;
        }
      }
    }

    if (
      shouldAbortForInProgressState({
        assistantText,
        assistantPending,
        generationActive,
      })
    ) {
      throw new Error(
        'ChatGPT image is still generating (assistant reported in-progress state); aborting download to avoid intermediate output.'
      );
    }

    if (candidate?.src) {
      const fileNameHint = usesReferenceImage ? 'chatgpt-edit.png' : 'chatgpt-generate.png';
      // Don't tie download time to `resultWaitMs` (image generation can consume most of it).
      // Instead, allocate a bounded chunk of the remaining hard timeout for downloading.
      const remainingHardMs = Math.max(1000, hardDeadline - Date.now() - 2000);
      const downloadBudgetMs = Math.min(90_000, remainingHardMs);
      let downloadCandidates = resolveChatgptDownloadCandidates({ candidate, imageUrls });

      // Re-check once shortly after generation to reduce the chance we grab an intermediate render.
      await sleep(2000);
      try {
        const recheck = await extractLatestAssistantImageCandidate(nav.windowId);
        if (recheck?.candidate?.src && recheck.candidate.src !== candidate.src) {
          candidate.src = recheck.candidate.src;
          if (recheck.candidate.href) {
            (candidate as any).href = recheck.candidate.href;
          }
          downloadCandidates = resolveChatgptDownloadCandidates({ candidate, imageUrls });
        }
      } catch {
        // ignore
      }

      phase = 'download_file';
      if (downloadCandidates.length > 0) {
        const downloadErrors: string[] = [];
        const attemptedUrls = new Set<string>();
        const tryDownloadCandidates = async (candidates: string[]) => {
          for (const urlToDownload of candidates) {
            if (!urlToDownload || attemptedUrls.has(urlToDownload)) {
              continue;
            }
            attemptedUrls.add(urlToDownload);
            const downloadStartedAt = Date.now();
            try {
              const downloadedPath = await downloadFileToSession({
                windowId: nav.windowId,
                url: urlToDownload,
                fileName: fileNameHint,
                timeoutMs: downloadBudgetMs,
              });
              const extension = path.extname(downloadedPath).toLowerCase();
              if (extension === '.json') {
                throw new Error(`downloaded metadata file instead of image: ${downloadedPath}`);
              }
              const ready = await waitForFileReady(downloadedPath, 90000, {
                minMtimeMs: downloadStartedAt,
              });
              if (!ready) {
                throw new Error(`image download did not finish writing: ${downloadedPath}`);
              }
              downloadedImagePath = downloadedPath;
              downloadedImageSource = 'download_file';
              return;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              downloadErrors.push(`${urlToDownload.slice(0, 160)} -> ${message}`);
            }
          }
        };

        await tryDownloadCandidates(downloadCandidates);

        if (!downloadedImagePath) {
          await sleep(5000);
          try {
            const refreshedMedia = await extractMedia(nav.windowId);
            const refreshedCandidate =
              (await extractLatestAssistantImageCandidate(nav.windowId))?.candidate || candidate;
            const refreshedCandidates = resolveChatgptDownloadCandidates({
              candidate: refreshedCandidate,
              imageUrls: refreshedMedia.imageUrls,
            });
            if (refreshedCandidates.length > 0) {
              imageUrls = refreshedMedia.imageUrls;
              await tryDownloadCandidates(refreshedCandidates);
            }
          } catch {
            // Ignore refresh failures and fall through to the accumulated download error.
          }
        }

        if (!downloadedImagePath) {
          throw new Error(
            `ChatGPT image download failed for all candidate URLs. ${downloadErrors.slice(-4).join(' | ')}`
          );
        }
      }

      if (downloadedImagePath) {
        phase = 'view_downloaded_file';
        await runTool({
          toolName: 'p1_file',
          args: {
            action: 'view',
            file_path: downloadedImagePath,
          },
          reason: 'View downloaded ChatGPT image file',
          timeoutMs: 60_000,
        });
      }
    }

    if (!downloadedImagePath) {
      throw new Error(
        `ChatGPT image action completed without a downloadedImagePath. Check the returned ChatGPT tab/windowId (${nav.windowId}) for a still-rendering image before retrying a separate flow.`
      );
    }

    phase = 'capture_screenshot';
    resultScreenshotPath = await captureScreenshot(
      nav.appId,
      usesReferenceImage
        ? 'Capture ChatGPT screenshot after image edit'
        : 'Capture ChatGPT screenshot after image generation'
    );

    clearTimeout(hardTimer);
  } else if (input.action === 'search_conversations') {
    if (!input.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, input.query, input.openFirst);
  } else if (input.action === 'google_login_assist') {
    data = await runGoogleLoginAssist(
      nav.windowId,
      input.continueUrl || BASE_URL,
      input.forceRelogin
    );
  } else if (input.action === 'list_google_accounts') {
    data = await runListGoogleAccounts(nav.windowId, input.continueUrl || BASE_URL);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture ChatGPT view') : undefined;

  const output: ChatgptToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    query: input.query,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    tabId: nav.tabId !== undefined ? String(nav.tabId) : undefined,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    resultScreenshotPath,
    imageUrls,
    downloadedImagePath,
    downloadedImageSource,
    assistantText,
    view,
    data: data as any,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_chatgpt] Failed:', error);
  const output: ChatgptToolOutput = {
    success: false,
    action: lastRequestedAction,
    error: withChatgptFailureHints(
      error instanceof Error ? error.message : String(error),
      lastRequestedAction
    ),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
