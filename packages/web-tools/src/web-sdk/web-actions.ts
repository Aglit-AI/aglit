import * as fs from 'fs';
import * as path from 'path';
import { resolveChatgptDownloadCandidates } from '../tools/custom_web_chatgpt/download-url';
import { assistantTextLooksInProgress } from '../tools/custom_web_chatgpt/status-heuristics';

export type WebSdkActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type WebSdkActionResult = {
  response: string;
  attachments: string[];
  error?: string;
  needsUserAction?: boolean;
  reason?: string;
  ready?: boolean;
  browserFallbackHint?: string;
  nextStepHint?: string;
  windowId?: string;
  tabId?: string;
  appId?: string;
};

type RuntimeFns = {
  runTool: (request: {
    toolName: string;
    args: Record<string, unknown>;
    reason: string;
    timeoutMs?: number;
    hiddenFromConversation?: boolean;
  }) => Promise<unknown>;
  unwrapToolResult: (response: unknown) => any;
  sleep: (ms: number) => Promise<void>;
};

type Target = {
  tabId?: string | number;
  windowId?: string;
  appId?: string;
};

type GrokImagineType = 'image' | 'video';
type ExpectedMediaKind = 'any' | 'image' | 'video' | 'audio';

export type WebSdkToolConfig = {
  appId: string;
  providerName?: string;
  baseUrl: string;
  newChatUrl?: string;
  settingsUrl?: string;
  signInUrl?: string;
  googleAccountChooserUrl?: string;
  composerSelectors: string[];
  responseSelectors: string[];
  uploadSelector?: string;
  fileInputKeys?: string[];
  uploadCandidateSelectors?: string[];
  uploadActivatorSelectors?: string[];
  submitControlSelectors?: string[];
  submitViaEnter?: boolean;
  requireSubmitControlClick?: boolean;
  sendActions: string[];
  uploadOnlyActions: string[];
  mediaActions: string[];
};

type AuthCxProfile = {
  label: string;
  loginUrl?: string;
  adminHint: string;
};

type PromptSubmitOptions = {
  submitControlSelectors?: string[];
  submitViaEnter?: boolean;
  requireSubmitControlClick?: boolean;
};

const DEFAULT_AUTH_ADMIN_HINT =
  'Your workspace may require an admin to approve this OAuth app or requested scopes before automation can continue.';

const AUTH_CX_PROFILES: Record<string, AuthCxProfile> = {
  google: {
    label: 'Google',
    loginUrl: 'https://accounts.google.com/',
    adminHint: DEFAULT_AUTH_ADMIN_HINT,
  },
  microsoft: {
    label: 'Microsoft',
    loginUrl: 'https://login.microsoftonline.com/',
    adminHint:
      'Your Microsoft Entra/365 admin may need to grant tenant consent for this app and scopes.',
  },
  slack: {
    label: 'Slack',
    loginUrl: 'https://slack.com/signin',
    adminHint:
      'A Slack workspace admin may need to approve the app installation or requested OAuth scopes.',
  },
  notion: {
    label: 'Notion',
    loginUrl: 'https://www.notion.so/login',
    adminHint:
      'A Notion workspace admin may need to approve the integration and requested permissions.',
  },
  jira: {
    label: 'Jira',
    loginUrl: 'https://id.atlassian.com/login',
    adminHint:
      'An Atlassian org/site admin may need to approve app access or OAuth scopes for Jira.',
  },
  confluence: {
    label: 'Confluence',
    loginUrl: 'https://id.atlassian.com/login',
    adminHint:
      'An Atlassian org/site admin may need to approve app access or OAuth scopes for Confluence.',
  },
  asana: {
    label: 'Asana',
    loginUrl: 'https://app.asana.com/-/login',
    adminHint:
      'An Asana workspace admin may need to allow this app and authorize requested scopes.',
  },
  hubspot: {
    label: 'HubSpot',
    loginUrl: 'https://app.hubspot.com/login',
    adminHint:
      'A HubSpot super admin may need to approve this app and grant the required account scopes.',
  },
  quickbooks: {
    label: 'QuickBooks',
    loginUrl: 'https://accounts.intuit.com/',
    adminHint:
      'An Intuit company admin may need to authorize this app and accounting scopes for the company.',
  },
  dropbox: {
    label: 'Dropbox',
    loginUrl: 'https://www.dropbox.com/login',
    adminHint: 'A Dropbox team admin may need to approve this app and requested permissions.',
  },
  box: {
    label: 'Box',
    loginUrl: 'https://account.box.com/login',
    adminHint: 'A Box enterprise admin may need to approve this app in the admin console.',
  },
  github: {
    label: 'GitHub',
    loginUrl: 'https://github.com/login',
    adminHint: 'A GitHub org admin may need to approve OAuth app access for this organization.',
  },
};

const normalizeProviderKey = (value: string | undefined): string =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

const resolveAuthCxProfile = (config: WebSdkToolConfig): AuthCxProfile => {
  const candidates = [
    normalizeProviderKey(config.providerName),
    normalizeProviderKey(config.appId),
  ].filter(Boolean);

  for (const candidate of candidates) {
    for (const [key, profile] of Object.entries(AUTH_CX_PROFILES)) {
      if (candidate === key || candidate.includes(key)) {
        return profile;
      }
    }
  }

  return {
    label: config.providerName || config.appId || 'provider',
    loginUrl: config.signInUrl || config.baseUrl,
    adminHint: DEFAULT_AUTH_ADMIN_HINT,
  };
};

const buildBrowserFallbackHint = (target: Target): string => {
  const tabHint =
    target.tabId !== undefined ? `tabId="${String(target.tabId)}"` : 'the provider tab';
  return `LLM fallback: use p1_browser on ${tabHint} to continue login/recovery in-place instead of restarting the tool flow.`;
};

const buildAuthRequiredResult = (
  config: WebSdkToolConfig,
  target: Target,
  loginResponse: string,
  adminBlocked: boolean
): WebSdkActionResult => {
  const profile = resolveAuthCxProfile(config);
  const browserFallbackHint = buildBrowserFallbackHint(target);
  const adminLine = adminBlocked ? profile.adminHint : `Sign in to ${profile.label} to continue.`;
  const reason = adminBlocked ? 'admin_action_required' : 'oauth_required';
  return {
    response: `${loginResponse} ${adminLine}`,
    attachments: [],
    error: adminBlocked ? 'admin_approval_required' : 'not_logged_in',
    needsUserAction: true,
    reason,
    ready: false,
    browserFallbackHint,
    nextStepHint: `${adminLine} ${browserFallbackHint}`,
    ...targetToOutput(target, config.appId),
  };
};

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const stripToolExecutionIdMarkers = (value: string): string =>
  value
    .replace(/\s*\[Tool Execution ID:\s*[0-9a-f-]{36}\]\s*/gi, ' ')
    .replace(/\bTool execution ID:\s*[0-9a-f-]{36}\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

const isExecuteJavascriptNotAllowedError = (message: string): boolean =>
  /action\s+"?execute_javascript"?\s+is not allowed/i.test(message);

const isMissingTabError = (message: string): boolean =>
  /no tab with id|tab not found|invalid tab|debugger is not attached to the tab/i.test(message);
const isTransientBrowserTransportError = (message: string): boolean =>
  /native messaging timeout|local sdk ipc timeout|timed out|connection closed|browser closed/i.test(
    message
  );
const EDITABLE_FOCUS_ERROR_PATTERN =
  /No active element is editable|Failed to focus editable element for selector|No editable element found|No matching element found/i;
const isEditableFocusError = (message: string): boolean =>
  EDITABLE_FOCUS_ERROR_PATTERN.test(message);
const isTabBusyBrowserError = (message: string): boolean =>
  /target tab is busy|busy with another debugger operation|another debugger operation|debugger operation in progress/i.test(
    message
  );

const formatWebSdkTargetForLog = (target: Target): string => {
  const tabId = target.tabId !== undefined ? String(target.tabId) : 'unknown';
  const windowId = target.windowId || 'unknown';
  const appId = target.appId || 'unknown';
  return `tabId=${tabId} windowId=${windowId} appId=${appId}`;
};

const logWebSdkContention = (params: {
  phase: string;
  reasonPrefix: string;
  target: Target;
  message: string;
  context?: string;
}): void => {
  const message = params.message.trim();
  if (!message) return;
  if (!isTabBusyBrowserError(message) && !isTransientBrowserTransportError(message)) return;
  const suffix = params.context ? ` ${params.context}` : '';
  console.warn(
    `[WebSdkContention] phase=${params.phase} reason="${params.reasonPrefix}" ${formatWebSdkTargetForLog(
      params.target
    )} error="${message}"${suffix}`
  );
};

const DEFAULT_TYPE_TIMEOUT_MS = 40_000;
const MAX_TYPE_CHUNK_CHARS = 320;
const MAX_PROMPT_SUBMIT_MS = 75_000;

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return toNonEmptyString(value);
};

const parseFileAssetPaths = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value
      .map(entry => toNonEmptyString(entry))
      .filter((entry): entry is string => Boolean(entry));
  }
  const single = toNonEmptyString(value);
  return single ? [single] : [];
};

const parsePromptFromInput = (input: Record<string, unknown>): string =>
  toNonEmptyString(input.prompt) ||
  toNonEmptyString(input.message) ||
  toNonEmptyString(input.query) ||
  '';

const parseOptionalBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (!normalized) {
      return undefined;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
      return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
      return false;
    }
  }
  return undefined;
};

const parseTimeoutMs = (
  value: unknown,
  bounds: { min: number; max: number }
): number | undefined => {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isFinite(parsed)) {
    return undefined;
  }
  const normalized = Math.floor(parsed);
  if (normalized < bounds.min || normalized > bounds.max) {
    return undefined;
  }
  return normalized;
};

const normalizeGrokImagineTypeHint = (value: unknown): GrokImagineType | undefined => {
  const text = toNonEmptyString(value)?.toLowerCase();
  if (!text) {
    return undefined;
  }
  if (text === 'video' || text.includes('video') || text.includes('animate')) {
    return 'video';
  }
  if (
    text === 'image' ||
    text.includes('image') ||
    text.includes('photo') ||
    text.includes('still')
  ) {
    return 'image';
  }
  return undefined;
};

const parseFileAssetPathsFromInput = (
  input: Record<string, unknown>,
  configuredKeys?: string[]
): string[] => {
  const aliases =
    Array.isArray(configuredKeys) && configuredKeys.length > 0
      ? configuredKeys
      : ['fileAssetPaths'];
  const deduped = new Set<string>();
  for (const key of aliases) {
    const normalizedKey = toNonEmptyString(key);
    if (!normalizedKey) continue;
    for (const entry of parseFileAssetPaths(input[normalizedKey])) {
      deduped.add(entry);
    }
  }
  return [...deduped];
};

const toTargetArgs = (target: Target): Record<string, unknown> => {
  if (target.tabId !== undefined) {
    return { tabId: target.tabId };
  }
  if (target.windowId) {
    return { windowId: target.windowId };
  }
  return {};
};

const extractUrlFromPayload = (payload: unknown): string | undefined => {
  if (!payload || typeof payload !== 'object') return undefined;

  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      for (const item of current) queue.push(item);
      continue;
    }
    const record = current as Record<string, unknown>;
    for (const key of ['url', 'currentUrl', 'pageUrl', 'href']) {
      const found = toNonEmptyString(record[key]);
      if (found) return found;
    }
    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }
  return undefined;
};

const isRestrictedBrowserUrl = (url?: string): boolean => {
  const normalized = toNonEmptyString(url)?.toLowerCase() || '';
  if (!normalized) return true;
  return /^(chrome|chrome-extension|chrome-search|edge|about|devtools|file):/.test(normalized);
};

const waitForNavigatedHttpUrl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  timeoutMs = 10_000
): Promise<string | undefined> => {
  const readUrlScript = `(() => ({ url: String(location.href || '') }))()`;
  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  let attempts = 0;
  while (Date.now() < deadline) {
    attempts += 1;
    const jsResult = await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: readUrlScript,
        timeout: 1400,
      },
      `${reasonPrefix}: inspect current url`,
      8_000
    ).catch(error => {
      const message = error instanceof Error ? error.message : String(error || '');
      logWebSdkContention({
        phase: 'waitForNavigatedHttpUrl:execute_javascript',
        reasonPrefix,
        target,
        message,
        context: `attempt=${attempts}`,
      });
      return {};
    });
    const jsPayload = jsResult?.returnValue ?? jsResult?.result ?? jsResult;
    let currentUrl = extractUrlFromPayload(jsPayload);
    if (!currentUrl && attempts % 4 === 0) {
      const viewed = await browserCall(
        runtime,
        'view',
        { ...toTargetArgs(target) },
        `${reasonPrefix}: inspect current url fallback`,
        12_000
      ).catch(error => {
        const message = error instanceof Error ? error.message : String(error || '');
        logWebSdkContention({
          phase: 'waitForNavigatedHttpUrl:view',
          reasonPrefix,
          target,
          message,
          context: `attempt=${attempts}`,
        });
        return {};
      });
      currentUrl = extractUrlFromPayload(viewed);
    }
    if (currentUrl && /^https?:\/\//i.test(currentUrl)) {
      return currentUrl;
    }
    await runtime.sleep(350);
  }
  return undefined;
};

const browserCall = async (
  runtime: RuntimeFns,
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30000
): Promise<any> => {
  const response = await runtime.runTool({
    toolName: 'p1_browser',
    args: {
      action,
      ...args,
    },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return runtime.unwrapToolResult(response) || {};
};

const extractTargetFromPayload = (payload: unknown): Partial<Target> => {
  if (!payload || typeof payload !== 'object') return {};

  const queue: unknown[] = [payload];
  const visited = new Set<unknown>();
  let scanned = 0;
  const maxScanned = 96;

  while (queue.length > 0 && scanned < maxScanned) {
    const current = queue.shift();
    if (!current || typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);
    scanned += 1;

    if (Array.isArray(current)) {
      for (const entry of current) queue.push(entry);
      continue;
    }

    const record = current as Record<string, unknown>;
    const tabId = toTabId(record.targetTabId) ?? toTabId(record.tabId) ?? toTabId(record.tab);
    const windowId =
      toWindowId(record.targetWindowId) ?? toWindowId(record.windowId) ?? toWindowId(record.window);
    const appId =
      toNonEmptyString(record.appId) ??
      toNonEmptyString(record.browserType) ??
      toNonEmptyString(record.applicationId);

    if (tabId !== undefined || windowId !== undefined || appId !== undefined) {
      return {
        ...(tabId !== undefined ? { tabId } : {}),
        ...(windowId !== undefined ? { windowId } : {}),
        ...(appId ? { appId } : {}),
      };
    }

    for (const key of [
      'targetWindowId',
      'targetTabId',
      'windowId',
      'tabId',
      'window',
      'windows',
      'result',
      '_meta',
      'data',
      'response',
    ]) {
      if (record[key] !== undefined) queue.push(record[key]);
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }

  return {};
};

const extractTarget = (value: any, fallback?: Target): Target => {
  const extracted = extractTargetFromPayload(value);
  return {
    tabId: extracted.tabId ?? fallback?.tabId,
    windowId: extracted.windowId ?? fallback?.windowId,
    appId: extracted.appId ?? fallback?.appId,
  };
};

const targetToOutput = (
  target: Target,
  appId: string
): Pick<WebSdkActionResult, 'windowId' | 'tabId' | 'appId'> => ({
  windowId: target.windowId || '',
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  appId: target.appId || appId,
});

const ensureTab = async (
  runtime: RuntimeFns,
  target: Target,
  url: string,
  reasonPrefix: string
): Promise<Target> => {
  if (target.tabId !== undefined) {
    try {
      const nav = await browserCall(
        runtime,
        'navigate',
        {
          ...toTargetArgs(target),
          url,
          openInBackground: true,
          background: true,
          active: false,
        },
        `${reasonPrefix}: navigate existing tab`
      );
      return extractTarget(nav, target);
    } catch {
      // fall through to open_tab recovery
    }
  }

  const opened = await browserCall(
    runtime,
    'navigate',
    {
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: open new browser tab`
  );
  const resolved = extractTarget(opened, target);
  if (resolved.tabId === undefined) {
    throw new Error(`Failed to resolve tabId for ${url}`);
  }
  return resolved;
};

const ensureTargetTabAvailable = async (
  runtime: RuntimeFns,
  target: Target,
  url: string,
  reasonPrefix: string
): Promise<Target> => {
  if (target.tabId === undefined) {
    return ensureTab(runtime, target, url, reasonPrefix);
  }

  try {
    await browserCall(
      runtime,
      'view',
      { ...toTargetArgs(target) },
      `${reasonPrefix}: validate tab`,
      15_000
    );
    return target;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '');
    logWebSdkContention({
      phase: 'ensureTargetTabAvailable:view',
      reasonPrefix,
      target,
      message,
      context: `url="${url}"`,
    });
    if (!isMissingTabError(message)) {
      return target;
    }
    return ensureTab(
      runtime,
      { ...target, tabId: undefined, windowId: undefined },
      url,
      reasonPrefix
    );
  }
};

const focusComposer = async (
  runtime: RuntimeFns,
  target: Target,
  selectors: string[],
  reasonPrefix: string
): Promise<{ focused: boolean; selector?: string; matchIndex?: number }> => {
  const script = `(() => {
    const selectors = ${JSON.stringify(selectors)};
    const visible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    };
    const editable = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        if (el instanceof HTMLTextAreaElement) {
          if (el.disabled || el.readOnly) return false;
          return true;
        }
        if (el instanceof HTMLInputElement) {
          if (el.disabled || el.readOnly) return false;
          const type = String(el.type || 'text').toLowerCase();
          return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'hidden'].includes(type);
        }
        if (el.getAttribute('aria-disabled') === 'true') return false;
        if (el.isContentEditable) return true;
        const role = String(el.getAttribute('role') || '').toLowerCase();
        return role === 'textbox';
      } catch {
        return false;
      }
    };
    const findNearSendControl = () => {
      const sendSelectors = [
        'button[data-testid="send-button"]',
        'button[aria-label*="Send" i]',
        'button[aria-label*="Generate" i]',
        'button[aria-label*="Create" i]',
        'button[type="submit"]'
      ];
      for (const selector of sendSelectors) {
        const button = document.querySelector(selector);
        if (!(button instanceof HTMLElement) || !visible(button)) continue;
        const container =
          button.closest('form') ||
          button.closest('[role="form"]') ||
          button.closest('main') ||
          button.parentElement ||
          document.body;
        if (!(container instanceof Element)) continue;
        const candidates = Array.from(
          container.querySelectorAll(
            '#prompt-textarea, textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]'
          )
        ).filter(el => editable(el) && visible(el));
        if (candidates.length > 0) {
          const inForm = candidates.find(el => el.closest('form'));
          return (inForm || candidates[0]) || null;
        }
      }
      return null;
    };
    for (const selector of selectors) {
      const matches = Array.from(document.querySelectorAll(selector)).filter(
        el => editable(el) && visible(el)
      );
      if (matches.length === 0) continue;
      const inForm = matches.find(el => el.closest('form'));
      const el = inForm || matches[0];
      const matchIndex = Math.max(0, matches.indexOf(el));
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      try { if (typeof el.focus === 'function') el.focus(); } catch {}
      const rect = el.getBoundingClientRect();
      return {
        found: true,
        selector,
        matchIndex,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + Math.min(Math.max(rect.height / 2, 6), 22)),
        w: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        h: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0)
      };
    }
    const fallback = findNearSendControl();
    if (fallback) {
      try { fallback.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      try { if (typeof fallback.focus === 'function') fallback.focus(); } catch {}
      const rect = fallback.getBoundingClientRect();
      return {
        found: true,
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + Math.min(Math.max(rect.height / 2, 6), 22)),
        w: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        h: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0)
      };
    }
    return { found: false };
  })()`;
  const located = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 6000,
    },
    `${reasonPrefix}: locate composer`
  );
  const result =
    located?.returnValue ?? located?.result ?? located?.structuredResponse?.result ?? located;
  if (!result || result.found !== true) {
    return { focused: false };
  }

  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: result.x,
      y: result.y,
      screenshotWidth: result.w,
      screenshotHeight: result.h,
      clickType: 'left',
    },
    `${reasonPrefix}: focus composer`
  ).catch(error => {
    const message = error instanceof Error ? error.message : String(error || '');
    logWebSdkContention({
      phase: 'focusComposer:click',
      reasonPrefix,
      target,
      message,
    });
    return null;
  });
  return {
    focused: true,
    selector: toNonEmptyString(result.selector),
    matchIndex:
      typeof result.matchIndex === 'number' && Number.isInteger(result.matchIndex)
        ? Math.max(0, result.matchIndex)
        : undefined,
  };
};

const normalizeSelectorList = (selectors?: string[]): string[] =>
  Array.from(
    new Set(
      (selectors || [])
        .map(selector => toNonEmptyString(selector))
        .filter((selector): selector is string => Boolean(selector))
    )
  );

const clickSubmitControl = async (
  runtime: RuntimeFns,
  target: Target,
  selectors: string[],
  composerSelectors: string[],
  reasonPrefix: string
): Promise<boolean> => {
  for (const selector of selectors) {
    try {
      await browserCall(
        runtime,
        'click',
        {
          ...toTargetArgs(target),
          selector,
          matchIndex: 0,
          visibleOnly: true,
        },
        `${reasonPrefix}: click submit control (${selector})`,
        20_000
      );
      await runtime.sleep(350);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '');
      if (!isEditableFocusError(message) && !isTransientBrowserTransportError(message)) {
        continue;
      }
    }
  }

  const locateFallback = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const composerSelectors = ${JSON.stringify(composerSelectors)};
        const positiveTerms = ['create', 'generate', 'send', 'submit', 'make song', 'make'];
        const negativeTerms = ['stop', 'stopping', 'generating', 'loading', 'cancel', 'delete', 'remove', 'upload', 'attach'];
        const viewportW = Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0);
        const viewportH = Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0);
        const isVisible = (el) => {
          try {
            if (!(el instanceof HTMLElement)) return false;
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return (
              rect.width > 0 &&
              rect.height > 0 &&
              rect.bottom > 0 &&
              rect.right > 0 &&
              rect.top < viewportH &&
              rect.left < viewportW &&
              style.visibility !== 'hidden' &&
              style.display !== 'none' &&
              style.opacity !== '0'
            );
          } catch {
            return false;
          }
        };
        const isDisabled = (el) => {
          const ariaDisabled = String(el.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true';
          if (ariaDisabled) return true;
          if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
            return Boolean(el.disabled);
          }
          return false;
        };
        const composer = composerSelectors
          .map(selector => {
            try {
              return document.querySelector(selector);
            } catch {
              return null;
            }
          })
          .find(node => node instanceof HTMLElement && isVisible(node));
        const composerRect = composer instanceof HTMLElement ? composer.getBoundingClientRect() : null;

        const candidates = Array.from(
          document.querySelectorAll(
            'form button, button, [role="button"], input[type="submit"], input[type="button"]'
          )
        )
          .filter(node => node instanceof HTMLElement)
          .filter(node => isVisible(node) && !isDisabled(node))
          .map(node => {
            const text = String(node.textContent || '').toLowerCase();
            const aria = String(node.getAttribute?.('aria-label') || '').toLowerCase();
            const title = String(node.getAttribute?.('title') || '').toLowerCase();
            const testid = String(node.getAttribute?.('data-testid') || '').toLowerCase();
            const combined = [text, aria, title, testid].join(' ').replace(/\\s+/g, ' ').trim();
            if (!combined) return null;
            if (!positiveTerms.some(term => combined.includes(term))) return null;
            if (negativeTerms.some(term => combined.includes(term))) return null;
            const rect = node.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            let nearComposer = true;
            if (composerRect) {
              nearComposer =
                centerX >= composerRect.left - 260 &&
                centerX <= composerRect.right + 260 &&
                Math.abs(centerY - (composerRect.top + composerRect.height / 2)) <= 340;
            }
            const inDialog = Boolean(node.closest('[role="dialog"], [id*="modal" i], [class*="modal" i]'));
            return { node, combined, centerX, centerY, nearComposer, inDialog, rect };
          })
          .filter((entry) => Boolean(entry));

        if (!candidates.length) {
          return { found: false };
        }

        candidates.sort((a, b) => {
          if (a.nearComposer !== b.nearComposer) return a.nearComposer ? -1 : 1;
          if (a.inDialog !== b.inDialog) return a.inDialog ? 1 : -1;
          return b.centerY - a.centerY;
        });
        const pick = candidates[0];
        return {
          found: true,
          x: Math.round(pick.centerX),
          y: Math.round(pick.centerY),
          w: viewportW,
          h: viewportH,
          label: pick.combined,
        };
      })()`,
      timeout: 7_000,
    },
    `${reasonPrefix}: locate submit control fallback`,
    15_000
  ).catch(() => ({}));
  const fallback = locateFallback?.returnValue ?? locateFallback?.result ?? locateFallback;
  if (fallback?.found === true && Number.isFinite(fallback?.x) && Number.isFinite(fallback?.y)) {
    const clickedFallback = await browserCall(
      runtime,
      'click',
      {
        ...toTargetArgs(target),
        x: Math.round(Number(fallback.x)),
        y: Math.round(Number(fallback.y)),
        screenshotWidth:
          Number.isFinite(fallback?.w) && Number(fallback.w) > 0
            ? Math.round(Number(fallback.w))
            : 0,
        screenshotHeight:
          Number.isFinite(fallback?.h) && Number(fallback.h) > 0
            ? Math.round(Number(fallback.h))
            : 0,
        clickType: 'left',
      },
      `${reasonPrefix}: click submit control fallback`,
      20_000
    )
      .then(() => true)
      .catch(() => false);
    if (!clickedFallback) {
      return false;
    }
    await runtime.sleep(350);
    return true;
  }
  return false;
};

const sendPrompt = async (
  runtime: RuntimeFns,
  target: Target,
  prompt: string,
  selectors: string[],
  reasonPrefix: string,
  submitOptions?: PromptSubmitOptions
): Promise<void> => {
  const normalizedSubmitSelectors = normalizeSelectorList(submitOptions?.submitControlSelectors);
  const submitViaEnter = submitOptions?.submitViaEnter !== false;
  const requireSubmitControlClick = submitOptions?.requireSubmitControlClick === true;
  const shouldClickSubmitControl = normalizedSubmitSelectors.length > 0;

  const splitPromptForTyping = (value: string): string[] => {
    if (value.length <= MAX_TYPE_CHUNK_CHARS) return [value];
    const chunks: string[] = [];
    let offset = 0;
    while (offset < value.length) {
      const remaining = value.length - offset;
      const limit = Math.min(MAX_TYPE_CHUNK_CHARS, remaining);
      let take = limit;
      if (remaining > MAX_TYPE_CHUNK_CHARS) {
        const window = value.slice(offset, offset + limit);
        const breakAt = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
        if (breakAt >= Math.floor(MAX_TYPE_CHUNK_CHARS * 0.6)) {
          take = breakAt + 1;
        }
      }
      const next = value.slice(offset, offset + Math.max(1, take));
      chunks.push(next);
      offset += next.length;
    }
    return chunks;
  };

  const typePromptChunks = async (options: {
    label: string;
    selector?: string;
    matchIndex?: number;
  }): Promise<void> => {
    const deadline = Date.now() + MAX_PROMPT_SUBMIT_MS;
    const chunks = splitPromptForTyping(prompt);
    for (let index = 0; index < chunks.length; index += 1) {
      if (Date.now() > deadline) {
        throw new Error('Prompt submission timed out before typing completed');
      }
      await browserCall(
        runtime,
        'type_text',
        {
          ...toTargetArgs(target),
          text: chunks[index],
          clear_before_type: false,
          submit_command: submitViaEnter && index === chunks.length - 1,
          ...(options.selector ? { selector: options.selector } : {}),
          ...(options.matchIndex !== undefined ? { matchIndex: options.matchIndex } : {}),
          ...(options.selector ? { visibleOnly: true } : {}),
        },
        `${options.label} [${index + 1}/${chunks.length}]`,
        DEFAULT_TYPE_TIMEOUT_MS
      );
    }
  };

  const normalizeForMatch = (value: string): string =>
    String(value || '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .trim();

  const getUserTurnSummary = async (): Promise<{ count: number; lastText: string }> => {
    const script = `(() => {
      const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
      const explicitUserTurns = Array.from(
        document.querySelectorAll(
          '[data-message-author-role="user"], [data-testid*="user-message" i], [data-testid*="user_turn" i]'
        )
      );
      if (explicitUserTurns.length > 0) {
        const last = explicitUserTurns[explicitUserTurns.length - 1];
        return {
          count: explicitUserTurns.length,
          lastText: normalize(last?.textContent || ''),
        };
      }
      const articles = Array.from(document.querySelectorAll('article, [role="article"]'))
        .map(node => normalize(node.textContent || ''))
        .filter(Boolean);
      return {
        count: articles.length,
        lastText: articles.length > 0 ? articles[articles.length - 1] : '',
      };
    })()`;
    const summary = await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: script,
        timeout: 3500,
      },
      `${reasonPrefix}: read user-turn summary`,
      10000
    ).catch(() => ({}));
    const payload = summary?.returnValue ?? summary?.result ?? summary;
    const count =
      typeof payload?.count === 'number' && Number.isFinite(payload.count)
        ? Math.max(0, Math.trunc(payload.count))
        : 0;
    const lastText = toNonEmptyString(payload?.lastText) || '';
    return { count, lastText };
  };

  const baselineUserTurn = await getUserTurnSummary();
  const promptNeedle = normalizeForMatch(prompt).slice(0, 96);
  const wasPromptAlreadySubmitted = async (): Promise<boolean> => {
    if (!promptNeedle) return false;
    const next = await getUserTurnSummary();
    if (next.count <= baselineUserTurn.count) return false;
    const normalizedLast = normalizeForMatch(next.lastText);
    return normalizedLast.includes(promptNeedle);
  };

  const normalizedSelectors = normalizeSelectorList(selectors);
  await dismissTransientOverlays(
    runtime,
    target,
    `${reasonPrefix}: pre-submit overlay dismissal`
  ).catch(() => null);

  const submitPromptControl = async (label: string): Promise<void> => {
    if (!shouldClickSubmitControl) return;
    const clicked = await clickSubmitControl(
      runtime,
      target,
      normalizedSubmitSelectors,
      normalizedSelectors,
      `${label}: submit`
    );
    if (!clicked && requireSubmitControlClick) {
      throw new Error(
        `Prompt submission failed: no submit control matched (${normalizedSubmitSelectors.join(', ')})`
      );
    }
  };

  const typeOnce = async (label: string, selector?: string, matchIndex = 0): Promise<void> => {
    if (selector) {
      await browserCall(
        runtime,
        'click',
        {
          ...toTargetArgs(target),
          selector,
          matchIndex,
          visibleOnly: true,
        },
        `${label}: focus selector`,
        15_000
      ).catch(() => null);
    }
    await typePromptChunks({ label, selector, matchIndex });
    await submitPromptControl(label);
  };
  const typeWithActiveElement = async (label: string): Promise<void> => {
    await typePromptChunks({ label });
    await submitPromptControl(label);
  };
  const typeWithKnownSelectors = async (label: string): Promise<boolean> => {
    for (const selector of normalizedSelectors) {
      try {
        await typeOnce(`${label} (selector ${selector})`, selector, 0);
        return true;
      } catch (error) {
        if (await wasPromptAlreadySubmitted()) {
          return true;
        }
        const message = error instanceof Error ? error.message : String(error || '');
        if (!isEditableFocusError(message)) {
          throw error;
        }
      }
    }
    return false;
  };

  const initialFocus: Awaited<ReturnType<typeof focusComposer>> = await focusComposer(
    runtime,
    target,
    normalizedSelectors,
    `${reasonPrefix}: focus before typing`
  ).catch(() => ({ focused: false }));
  const preferredSelector = initialFocus.selector;
  const preferredMatchIndex = initialFocus.matchIndex ?? 0;

  const isSafeRetryError = (message: string): boolean =>
    isEditableFocusError(message) || isTransientBrowserTransportError(message);

  try {
    if (preferredSelector) {
      await typeOnce(
        `${reasonPrefix}: type+submit (selector ${preferredSelector})`,
        preferredSelector,
        preferredMatchIndex
      );
      return;
    }
    if (await typeWithKnownSelectors(`${reasonPrefix}: type+submit`)) {
      return;
    }
    await typeWithActiveElement(`${reasonPrefix}: type+submit`);
    return;
  } catch (error) {
    if (await wasPromptAlreadySubmitted()) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error || '');
    if (!isSafeRetryError(message)) {
      throw error;
    }
  }

  if (await wasPromptAlreadySubmitted()) {
    return;
  }

  await recoverComposerAfterFocusTrap(
    runtime,
    target,
    normalizedSelectors,
    `${reasonPrefix}: recover before retry`,
    650
  ).catch(() => false);

  const retryFocus: Awaited<ReturnType<typeof focusComposer>> = await focusComposer(
    runtime,
    target,
    normalizedSelectors,
    `${reasonPrefix}: refocus after type failure`
  ).catch(() => ({ focused: false }));

  try {
    if (retryFocus.selector) {
      await typeOnce(
        `${reasonPrefix}: type+submit retry (selector ${retryFocus.selector})`,
        retryFocus.selector,
        retryFocus.matchIndex ?? 0
      );
      return;
    }
    if (await typeWithKnownSelectors(`${reasonPrefix}: type+submit retry`)) {
      return;
    }
    await typeWithActiveElement(`${reasonPrefix}: type+submit retry`);
  } catch (retryError) {
    if (await wasPromptAlreadySubmitted()) {
      return;
    }
    const message = retryError instanceof Error ? retryError.message : String(retryError || '');
    if (!isSafeRetryError(message)) {
      throw retryError;
    }
    if (await typeWithKnownSelectors(`${reasonPrefix}: type+submit final fallback`)) {
      return;
    }
    await typeWithActiveElement(`${reasonPrefix}: type+submit final fallback`);
  }
};

const sendPromptWithoutBrowserJs = async (
  runtime: RuntimeFns,
  target: Target,
  prompt: string,
  selectors: string[],
  reasonPrefix: string,
  submitOptions?: PromptSubmitOptions
): Promise<void> => {
  const normalizedSubmitSelectors = normalizeSelectorList(submitOptions?.submitControlSelectors);
  const submitViaEnter = submitOptions?.submitViaEnter !== false;
  const requireSubmitControlClick = submitOptions?.requireSubmitControlClick === true;
  const shouldClickSubmitControl = normalizedSubmitSelectors.length > 0;

  const splitPromptForTyping = (value: string): string[] => {
    if (value.length <= MAX_TYPE_CHUNK_CHARS) return [value];
    const chunks: string[] = [];
    let offset = 0;
    while (offset < value.length) {
      const remaining = value.length - offset;
      const limit = Math.min(MAX_TYPE_CHUNK_CHARS, remaining);
      let take = limit;
      if (remaining > MAX_TYPE_CHUNK_CHARS) {
        const window = value.slice(offset, offset + limit);
        const breakAt = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
        if (breakAt >= Math.floor(MAX_TYPE_CHUNK_CHARS * 0.6)) {
          take = breakAt + 1;
        }
      }
      const next = value.slice(offset, offset + Math.max(1, take));
      chunks.push(next);
      offset += next.length;
    }
    return chunks;
  };

  const typePromptChunks = async (options: {
    label: string;
    selector?: string;
    matchIndex?: number;
  }): Promise<void> => {
    const deadline = Date.now() + MAX_PROMPT_SUBMIT_MS;
    const chunks = splitPromptForTyping(prompt);
    for (let index = 0; index < chunks.length; index += 1) {
      if (Date.now() > deadline) {
        throw new Error('Prompt submission timed out before typing completed');
      }
      await browserCall(
        runtime,
        'type_text',
        {
          ...toTargetArgs(target),
          text: chunks[index],
          clear_before_type: false,
          submit_command: submitViaEnter && index === chunks.length - 1,
          ...(options.selector ? { selector: options.selector } : {}),
          ...(options.matchIndex !== undefined ? { matchIndex: options.matchIndex } : {}),
          ...(options.selector ? { visibleOnly: true } : {}),
        },
        `${options.label} [${index + 1}/${chunks.length}]`,
        DEFAULT_TYPE_TIMEOUT_MS
      );
    }
  };

  const normalizedSelectors = normalizeSelectorList(selectors);

  const submitPromptControl = async (label: string): Promise<void> => {
    if (!shouldClickSubmitControl) return;
    const clicked = await clickSubmitControl(
      runtime,
      target,
      normalizedSubmitSelectors,
      normalizedSelectors,
      `${label}: submit`
    );
    if (!clicked && requireSubmitControlClick) {
      throw new Error(
        `Prompt submission failed: no submit control matched (${normalizedSubmitSelectors.join(', ')})`
      );
    }
  };

  const typeOnce = async (label: string, selector?: string, matchIndex = 0): Promise<void> => {
    await typePromptChunks({ label, selector, matchIndex });
    await submitPromptControl(label);
  };

  const safeSelectorFailure = (message: string): boolean =>
    isEditableFocusError(message) || isTransientBrowserTransportError(message);

  for (const selector of normalizedSelectors) {
    try {
      await browserCall(
        runtime,
        'click',
        {
          ...toTargetArgs(target),
          selector,
          matchIndex: 0,
          visibleOnly: true,
        },
        `${reasonPrefix}: focus composer (selector ${selector})`,
        20_000
      ).catch(() => null);
      await typeOnce(`${reasonPrefix}: type+submit (selector ${selector})`, selector, 0);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '');
      if (!safeSelectorFailure(message)) {
        throw error;
      }
    }
  }

  await typeOnce(`${reasonPrefix}: type+submit`);
};

const toUploadVerifyResult = (value: any): { fileCount: number; hasExpectedName: boolean } => {
  const fileCount =
    typeof value?.fileCount === 'number'
      ? Math.max(0, Math.trunc(value.fileCount))
      : typeof value?.verify?.fileCount === 'number'
        ? Math.max(0, Math.trunc(value.verify.fileCount))
        : 0;
  const hasExpectedName =
    value?.matchesExpected === true ||
    value?.verify?.matchesExpected === true ||
    value?.hasExpectedName === true;
  return { fileCount, hasExpectedName };
};

const selectFileResultLooksSuccessful = (
  value: any,
  expectedFileName?: string,
  requestedFilePath?: string
): boolean => {
  if (!value || typeof value !== 'object') return false;
  if (value.isError === true) return false;
  if (toNonEmptyString(value.error)) return false;

  const verify = toUploadVerifyResult(value);
  if (verify.hasExpectedName || verify.fileCount > 0) return true;

  const expectedName =
    toNonEmptyString(expectedFileName) ||
    toNonEmptyString(requestedFilePath && path.basename(requestedFilePath)) ||
    '';
  const resultFileName = toNonEmptyString(value.fileName) || '';
  if (expectedName && resultFileName && resultFileName === expectedName) return true;

  const resultFilePath = toNonEmptyString(value.filePath);
  if (expectedName && resultFilePath && path.basename(resultFilePath) === expectedName) return true;

  const action = toNonEmptyString(value.action);
  if (action === 'set_file') return true;

  const textContent = Array.isArray(value.content)
    ? value.content
        .map((entry: any) => toNonEmptyString(entry?.text) || '')
        .join(' ')
        .trim()
    : toNonEmptyString(value.text || value.response || '');
  if (textContent && /file set successfully|uploaded file|file uploaded/i.test(textContent)) {
    return true;
  }

  return false;
};

const isRecoverableUploadError = (message: string): boolean =>
  /timeout|timed out|no matching element|no file input|not found|detached|connection closed|busy with another debugger operation|another debugger operation/i.test(
    message
  );

type UploadFilesOptions = {
  composerSelectors?: string[];
  uploadCandidateSelectors?: string[];
  uploadActivatorSelectors?: string[];
};

const inferUploadMediaKindFromFilePath = (filePath: string): ExpectedMediaKind => {
  const lower = filePath.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|bmp|svg|heic|heif)(\?|#|$)/i.test(lower)) {
    return 'image';
  }
  if (/\.(mp3|wav|m4a|aac|flac|ogg)(\?|#|$)/i.test(lower)) {
    return 'audio';
  }
  if (/\.(mp4|mov|webm|m4v|avi)(\?|#|$)/i.test(lower)) {
    return 'video';
  }
  return 'any';
};

const discoverUploadSelectorsFromDom = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  mediaKind: ExpectedMediaKind,
  composerSelectors: string[]
): Promise<string[]> => {
  const script = `(() => {
    const mediaKind = ${JSON.stringify(mediaKind)};
    const composerSelectors = ${JSON.stringify(composerSelectors)};
    const cssEscape = (value) => {
      try {
        if (window.CSS && typeof window.CSS.escape === 'function') {
          return window.CSS.escape(String(value));
        }
      } catch {}
      return String(value).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&');
    };
    const isVisible = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        if (el.hidden) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.right > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none' &&
          style.opacity !== '0'
        );
      } catch {
        return false;
      }
    };
    const supportsMediaKind = (accept) => {
      const normalized = String(accept || '').toLowerCase();
      if (!normalized) return true;
      if (mediaKind === 'image') return normalized.includes('image');
      if (mediaKind === 'audio') return normalized.includes('audio') || normalized.includes('video');
      if (mediaKind === 'video') return normalized.includes('video');
      return true;
    };
    const composer = composerSelectors
      .map(selector => {
        try {
          return document.querySelector(selector);
        } catch {
          return null;
        }
      })
      .find(el => el && isVisible(el));
    const composerRect =
      composer instanceof HTMLElement ? composer.getBoundingClientRect() : null;
    const isNearComposer = (el) => {
      if (!composerRect || !(el instanceof HTMLElement)) return true;
      const rect = el.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const inX = centerX >= composerRect.left - 260 && centerX <= composerRect.right + 260;
      const inY = Math.abs(centerY - (composerRect.top + composerRect.height / 2)) <= 420;
      return inX && inY;
    };
    const selectorFromElement = (el) => {
      if (!(el instanceof Element)) return null;
      if (el.id) return '#' + cssEscape(el.id);
      const testId = el.getAttribute('data-testid');
      if (testId) return 'input[type="file"][data-testid="' + cssEscape(testId) + '"]';
      const name = el.getAttribute('name');
      if (name) return 'input[type="file"][name="' + cssEscape(name) + '"]';
      const parts = [];
      let current = el;
      let depth = 0;
      while (current && current instanceof Element && depth < 8) {
        let part = current.tagName.toLowerCase();
        if (current.id) {
          part += '#' + cssEscape(current.id);
          parts.unshift(part);
          break;
        }
        const parent = current.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter(
            sibling => sibling.tagName === current.tagName
          );
          if (siblings.length > 1) {
            const index = siblings.indexOf(current) + 1;
            part += ':nth-of-type(' + index + ')';
          }
        }
        parts.unshift(part);
        current = parent;
        depth += 1;
      }
      return parts.length > 0 ? parts.join(' > ') : null;
    };
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const ranked = inputs
      .map(input => {
        const accept = String(input.getAttribute('accept') || '').toLowerCase();
        const disabled = input.hasAttribute('disabled');
        const score =
          (isVisible(input) ? 4 : 0) +
          (!disabled ? 2 : -2) +
          (supportsMediaKind(accept) ? 3 : -8) +
          (isNearComposer(input) ? 2 : 0) +
          (accept ? 1 : 0);
        return {
          selector: selectorFromElement(input),
          score,
          supportsMedia: supportsMediaKind(accept),
        };
      })
      .filter(entry => entry.selector && entry.supportsMedia)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(entry => String(entry.selector));
    return { selectors: ranked };
  })()`;

  const discovered = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 9000,
    },
    `${reasonPrefix}: discover upload selectors`,
    20_000
  ).catch(() => ({}));

  const payload = discovered?.returnValue ?? discovered?.result ?? discovered;
  if (!Array.isArray(payload?.selectors)) return [];
  return payload.selectors
    .map((entry: unknown) => toNonEmptyString(entry))
    .filter((entry: string | undefined): entry is string => Boolean(entry));
};

const uploadFiles = async (
  runtime: RuntimeFns,
  target: Target,
  files: string[],
  selector: string,
  reasonPrefix: string,
  options?: UploadFilesOptions
): Promise<string[]> => {
  const attached: string[] = [];
  for (const filePath of files) {
    const mediaKind = inferUploadMediaKindFromFilePath(filePath);
    const expectedFileName = path.basename(filePath);
    const discoveredSelectors = await discoverUploadSelectorsFromDom(
      runtime,
      target,
      reasonPrefix,
      mediaKind,
      options?.composerSelectors || []
    );
    const uploadActivatorSelectors = Array.from(
      new Set(
        (options?.uploadActivatorSelectors || [])
          .map(entry => toNonEmptyString(entry))
          .filter((entry): entry is string => Boolean(entry))
      )
    );
    const candidateSelectors = Array.from(
      new Set([
        selector,
        ...(options?.uploadCandidateSelectors || [])
          .map(entry => toNonEmptyString(entry))
          .filter((entry): entry is string => Boolean(entry)),
        ...discoveredSelectors,
      ])
    );
    let uploaded = false;
    try {
      const maxAttempts = Math.max(3, candidateSelectors.length);
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const attemptSelector =
          candidateSelectors[Math.min(attempt, candidateSelectors.length - 1)];
        try {
          if (attempt > 0 || attemptSelector !== selector) {
            for (const activatorSelector of uploadActivatorSelectors) {
              const clicked = await browserCall(
                runtime,
                'click',
                {
                  ...toTargetArgs(target),
                  selector: activatorSelector,
                  matchIndex: 0,
                  visibleOnly: true,
                },
                `${reasonPrefix}: reveal upload control (${activatorSelector})`,
                15_000
              )
                .then(() => true)
                .catch(() => false);
              if (clicked) {
                await runtime.sleep(250);
                break;
              }
            }
          }
          const selectResult = await browserCall(
            runtime,
            'select_file',
            {
              ...toTargetArgs(target),
              ...(target.windowId ? { windowId: target.windowId } : {}),
              ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
              filePath,
              selector: attemptSelector,
            },
            `${reasonPrefix}: upload file (attempt ${attempt + 1})`,
            60_000
          );
          const payload = selectResult?.returnValue ?? selectResult?.result ?? selectResult;
          if (selectFileResultLooksSuccessful(payload, expectedFileName, filePath)) {
            uploaded = true;
            break;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error || '');
          if (!isRecoverableUploadError(message)) {
            break;
          }
          await runtime.sleep(450);
        }
      }
      if (uploaded) {
        attached.push(filePath);
      }
      await runtime.sleep(300);
    } catch {
      // continue best-effort
    }
  }
  return attached;
};

const waitForComposerReadyAfterUpload = async (
  runtime: RuntimeFns,
  target: Target,
  composerSelectors: string[],
  reasonPrefix: string,
  timeoutMs = 25_000
): Promise<boolean> => {
  const script = `(() => {
    const selectors = ${JSON.stringify(composerSelectors)};
    const isVisible = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none'
        );
      } catch {
        return false;
      }
    };
    const isEditable = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        if (el instanceof HTMLTextAreaElement) {
          if (el.disabled || el.readOnly) return false;
          return true;
        }
        if (el instanceof HTMLInputElement) {
          if (el.disabled || el.readOnly) return false;
          const type = String(el.type || 'text').toLowerCase();
          return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'hidden'].includes(type);
        }
        if (el.getAttribute('aria-disabled') === 'true') return false;
        if (el.isContentEditable) return true;
        const role = String(el.getAttribute('role') || '').toLowerCase();
        return role === 'textbox';
      } catch {
        return false;
      }
    };

    const hasComposer = selectors.some(selector =>
      Array.from(document.querySelectorAll(selector)).some(el => isVisible(el) && isEditable(el))
    );

    const hasPendingUpload = Boolean(
      document.querySelector(
        '[aria-busy="true"], [role="progressbar"], [data-testid*="upload" i], [data-testid*="uploading" i], [aria-label*="uploading" i], [aria-label*="preparing" i]'
      )
    );

    return { hasComposer, hasPendingUpload };
  })()`;

  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  while (Date.now() < deadline) {
    const checked = await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: script,
        timeout: 5000,
      },
      `${reasonPrefix}: wait for composer after upload`,
      15_000
    ).catch(() => ({}));
    const payload = checked?.returnValue ?? checked?.result ?? checked;
    if (payload?.hasComposer === true && payload?.hasPendingUpload !== true) {
      return true;
    }
    await runtime.sleep(450);
  }
  return false;
};

const ensureComposerFocused = async (
  runtime: RuntimeFns,
  target: Target,
  composerSelectors: string[],
  reasonPrefix: string,
  timeoutMs = 12_000
): Promise<boolean> => {
  const script = `(() => {
    const selectors = ${JSON.stringify(composerSelectors)};
    const isVisible = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none'
        );
      } catch {
        return false;
      }
    };
    const isEditable = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        if (el instanceof HTMLTextAreaElement) {
          if (el.disabled || el.readOnly) return false;
          return true;
        }
        if (el instanceof HTMLInputElement) {
          if (el.disabled || el.readOnly) return false;
          const type = String(el.type || 'text').toLowerCase();
          return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'hidden'].includes(type);
        }
        if (el.getAttribute('aria-disabled') === 'true') return false;
        if (el.isContentEditable) return true;
        const role = String(el.getAttribute('role') || '').toLowerCase();
        return role === 'textbox';
      } catch {
        return false;
      }
    };

    const active = document.activeElement;
    if (active && isEditable(active)) {
      return { focused: true };
    }

    for (const selector of selectors) {
      const matches = Array.from(document.querySelectorAll(selector)).filter(
        el => isVisible(el) && isEditable(el)
      );
      if (matches.length === 0) continue;
      const target = (matches.find(el => el.closest('form')) || matches[0]);
      try { target.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      try { if (typeof target.focus === 'function') target.focus(); } catch {}
      try { if (target instanceof HTMLElement) target.click(); } catch {}
      const nextActive = document.activeElement;
      if (
        nextActive &&
        (nextActive === target || (target instanceof HTMLElement && target.contains(nextActive))) &&
        isEditable(nextActive)
      ) {
        return { focused: true };
      }
    }

    return { focused: false };
  })()`;

  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  while (Date.now() < deadline) {
    const focused = await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: script,
        timeout: 5_000,
      },
      `${reasonPrefix}: ensure composer focused`,
      15_000
    ).catch(error => {
      const message = error instanceof Error ? error.message : String(error || '');
      if (isExecuteJavascriptNotAllowedError(message)) {
        return { __jsNotAllowed: true };
      }
      return {};
    });
    const payload = focused?.returnValue ?? focused?.result ?? focused;
    if (payload?.__jsNotAllowed === true) {
      return false;
    }
    if (payload?.focused === true) {
      return true;
    }
    await runtime.sleep(350);
  }
  return false;
};

const dismissTransientOverlays = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<void> => {
  const script = `(() => {
    const dispatchEscape = () => {
      try {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true }));
      } catch {}
    };
    const isVisible = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.visibility !== 'hidden' &&
          style.display !== 'none'
        );
      } catch {
        return false;
      }
    };
    const active = document.activeElement;
    const activeId = active && typeof active === 'object' && active.id ? String(active.id || '') : '';
    const looksLikeRadix = /^radix-/i.test(activeId);
    if (looksLikeRadix && active instanceof HTMLElement) {
      try { active.blur(); } catch {}
      dispatchEscape();
    }
    const closeControls = Array.from(
      document.querySelectorAll('[id^="radix-"] button, [id^="radix-"] [role="button"], [role="dialog"] button, [role="menu"] button')
    ).filter(isVisible);
    const close = closeControls.find(el => {
      const text = String(el.textContent || '').toLowerCase();
      const aria = String(el.getAttribute?.('aria-label') || '').toLowerCase();
      return /\\b(close|cancel|done|dismiss)\\b/.test(text) || /\\b(close|cancel|done|dismiss)\\b/.test(aria);
    });
    if (close instanceof HTMLElement) {
      try { close.click(); } catch {}
    }
    dispatchEscape();
    return { dismissed: true };
  })()`;

  await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 5000,
    },
    `${reasonPrefix}: dismiss transient overlays`,
    15_000
  ).catch(() => null);
};

const recoverComposerAfterFocusTrap = async (
  runtime: RuntimeFns,
  target: Target,
  composerSelectors: string[],
  reasonPrefix: string,
  settleDelayMs = 1_200
): Promise<boolean> => {
  await dismissTransientOverlays(runtime, target, reasonPrefix).catch(() => null);
  if (settleDelayMs > 0) {
    await runtime.sleep(settleDelayMs);
  }
  await dismissTransientOverlays(runtime, target, `${reasonPrefix}: second pass`).catch(() => null);
  return ensureComposerFocused(runtime, target, composerSelectors, reasonPrefix, 18_000).catch(
    () => false
  );
};

const extractResponseAndUrls = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string
): Promise<{ response: string; urls: string[] }> => {
  const script = `(() => {
    const responseSelectors = ${JSON.stringify(responseSelectors)};
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    let response = '';
    for (const selector of responseSelectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const last = nodes[nodes.length - 1];
      if (!last) continue;
      const text = clean(last.textContent || '');
      if (text) {
        response = text;
        break;
      }
    }
    if (!response) {
      response = clean(document.body?.innerText || '').slice(0, 2000);
    }

    const urls = new Set();
    const hasMediaPathHint = (value) =>
      /\\.(png|jpe?g|webp|gif|bmp|svg|mp4|mov|webm|m4v|m4a|mp3|wav|ogg)(\\?|#|$)/i.test(value) ||
      /[?&](format|mime|content[-_]?type)=/i.test(value);
    const hasTrustedMediaHostHint = (value) =>
      /(googleusercontent|openai|oaidalleapiprodscus\\.blob\\.core\\.windows\\.net|suno\\.ai|x\\.com|twimg\\.com)/i.test(value);
    const isLikelyMediaUrl = (value) => hasMediaPathHint(value) || hasTrustedMediaHostHint(value);
    const addUrl = (raw, opts = {}) => {
      const value = String(raw || '').trim();
      if (!value) return;
      if (/^data:/i.test(value)) return;
      if (/^blob:/i.test(value)) return;
      if (!/^https?:/i.test(value)) return;
      if (!opts.force && !isLikelyMediaUrl(value)) return;
      urls.add(value);
    };

    for (const el of Array.from(document.querySelectorAll('img,video,audio,source,picture source'))) {
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'img') {
        const width = Number((el.naturalWidth || el.width || 0));
        const height = Number((el.naturalHeight || el.height || 0));
        if (width > 0 && height > 0 && width < 96 && height < 96) {
          continue;
        }
      }
      addUrl(el.getAttribute?.('src'), { force: true });
      addUrl(el.getAttribute?.('data-src'), { force: true });
      addUrl(el.getAttribute?.('href'), { force: true });
    }

    for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
      const href = String(anchor.getAttribute('href') || '').trim();
      if (!href || !/^https?:/i.test(href)) continue;
      const text = clean(anchor.textContent || '').toLowerCase();
      const aria = clean(anchor.getAttribute('aria-label') || '').toLowerCase();
      const title = clean(anchor.getAttribute('title') || '').toLowerCase();
      const hasDownloadIntent =
        anchor.hasAttribute('download') ||
        /\\b(download|save|export|open image|open video|view image|view video)\\b/.test(
          text + ' ' + aria + ' ' + title
        );
      const wrapsMedia = Boolean(anchor.querySelector('img,video,audio,picture,source'));
      if (hasDownloadIntent || wrapsMedia || isLikelyMediaUrl(href)) {
        addUrl(href, { force: true });
      }
    }

    return { response, urls: Array.from(urls) };
  })()`;
  const extracted = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 6000,
    },
    `${reasonPrefix}: extract response`
  ).catch(() => ({}));
  const payload =
    extracted?.returnValue ??
    extracted?.result ??
    extracted?.structuredResponse?.result ??
    extracted;
  const response = toNonEmptyString(payload?.response) || '';
  const urls = Array.isArray(payload?.urls)
    ? payload.urls
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
  return { response, urls };
};

const extractSunoResponseAndUrls = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string
): Promise<{ response: string; urls: string[] }> => {
  const script = `(() => {
    const responseSelectors = ${JSON.stringify(responseSelectors)};
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    let response = '';
    for (const selector of responseSelectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const last = nodes[nodes.length - 1];
      if (!last) continue;
      const text = clean(last.textContent || '');
      if (text) {
        response = text;
        break;
      }
    }
    if (!response) {
      response = clean(document.body?.innerText || '').slice(0, 2000);
    }

    const urls = new Set();
    const hasAudioLikeHint = (value) =>
      /\\.(mp3|wav|ogg|m4a|aac|flac)(\\?|#|$)/i.test(value) ||
      /(?:^|\\.)suno\\.ai$/i.test((() => {
        try { return new URL(value).hostname || ''; } catch { return ''; }
      })()) ||
      /\\b(audio|stream|song|track|listen|play)\\b/i.test(value);
    const addUrl = (raw, opts = {}) => {
      const value = String(raw || '').trim();
      if (!value) return;
      if (/^data:/i.test(value) || /^blob:/i.test(value)) return;
      if (!/^https?:/i.test(value)) return;
      if (!opts.force && !hasAudioLikeHint(value)) return;
      urls.add(value);
    };

    const addUrlsFromText = (raw, maxMatches = 400) => {
      const text = String(raw || '');
      if (!text) return;
      const matches = text.match(/https?:\\/\\/[^\\s"'<>]+/g) || [];
      for (let i = 0; i < matches.length && i < maxMatches; i += 1) {
        const candidate = String(matches[i] || '').replace(/[),.;]+$/, '');
        addUrl(candidate, { force: true });
      }
    };

    for (const el of Array.from(document.querySelectorAll('audio,source,a[href],[data-audio-url],[data-media-url],[data-url],[data-src]'))) {
      addUrl(el.getAttribute?.('src'), { force: true });
      addUrl(el.getAttribute?.('href'), { force: true });
      addUrl(el.getAttribute?.('data-src'), { force: true });
      addUrl(el.getAttribute?.('data-url'), { force: true });
      addUrl(el.getAttribute?.('data-audio-url'), { force: true });
      addUrl(el.getAttribute?.('data-media-url'), { force: true });
    }

    for (const scriptEl of Array.from(document.querySelectorAll('script'))) {
      const text = String(scriptEl.textContent || '');
      if (!text) continue;
      if (!/suno\\.ai|audio|mp3|m4a|track|song|stream/i.test(text)) continue;
      if (text.length > 1_500_000) continue;
      addUrlsFromText(text, 600);
    }

    const queue = [window.__NEXT_DATA__, window.__NUXT__, window.__APOLLO_STATE__];
    const seen = new Set();
    let scanned = 0;
    while (queue.length > 0 && scanned < 700) {
      const current = queue.shift();
      if (current === null || current === undefined) continue;
      scanned += 1;
      if (typeof current === 'string') {
        if (/https?:\\/\\//i.test(current)) {
          addUrlsFromText(current, 200);
        }
        continue;
      }
      if (typeof current !== 'object') continue;
      if (seen.has(current)) continue;
      seen.add(current);
      if (Array.isArray(current)) {
        for (const entry of current.slice(0, 40)) {
          queue.push(entry);
        }
        continue;
      }
      const record = current;
      for (const [key, value] of Object.entries(record)) {
        if (
          /url|audio|media|stream|song|track|src|download/i.test(key) &&
          typeof value === 'string'
        ) {
          addUrl(value, { force: true });
        }
        if (value !== undefined && value !== null) {
          queue.push(value);
        }
      }
    }

    return { response, urls: Array.from(urls) };
  })()`;

  const extracted = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 9000,
    },
    `${reasonPrefix}: extract suno response`
  ).catch(() => ({}));
  const payload =
    extracted?.returnValue ??
    extracted?.result ??
    extracted?.structuredResponse?.result ??
    extracted;
  const response = toNonEmptyString(payload?.response) || '';
  const urls = Array.isArray(payload?.urls)
    ? payload.urls
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
  return { response, urls };
};

const hasMediaPathHint = (value: string): boolean =>
  /\.(png|jpe?g|webp|gif|bmp|svg|mp4|mov|webm|m4v|m4a|mp3|wav|ogg)(\?|#|$)/i.test(value) ||
  /[?&](format|mime|content[-_]?type)=/i.test(value);

const hasTrustedMediaHostHint = (value: string): boolean =>
  /(googleusercontent|openai|oaidalleapiprodscus\.blob\.core\.windows\.net|suno\.ai|x\.com|twimg\.com)/i.test(
    value
  );

const isLikelyMediaUrl = (value: string): boolean =>
  hasMediaPathHint(value) || hasTrustedMediaHostHint(value);

const collectLikelyMediaUrls = (value: unknown): string[] => {
  const urls = new Set<string>();
  const queue: unknown[] = [value];
  const visited = new Set<unknown>();
  let scanned = 0;
  const maxScanned = 160;

  while (queue.length > 0 && scanned < maxScanned) {
    const current = queue.shift();
    if (!current) continue;
    scanned += 1;

    if (typeof current === 'string') {
      const trimmed = current.trim();
      if (/^https?:\/\//i.test(trimmed) && isLikelyMediaUrl(trimmed)) {
        urls.add(trimmed);
      }
      continue;
    }

    if (typeof current !== 'object') continue;
    if (visited.has(current)) continue;
    visited.add(current);

    if (Array.isArray(current)) {
      for (const entry of current) queue.push(entry);
      continue;
    }

    const record = current as Record<string, unknown>;
    for (const key of ['href', 'src', 'url', 'downloadUrl', 'mediaUrl']) {
      const candidate = toNonEmptyString(record[key]);
      if (candidate && /^https?:\/\//i.test(candidate) && isLikelyMediaUrl(candidate)) {
        urls.add(candidate);
      }
    }
    for (const entry of Object.values(record)) {
      if (entry !== undefined) queue.push(entry);
    }
  }

  return [...urls];
};

const extractResponseAndUrlsWithoutBrowserJs = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string
): Promise<{ response: string; urls: string[] }> => {
  const textCandidates: string[] = [];
  const mediaUrls = new Set<string>();
  const selectors = Array.from(
    new Set(
      [
        ...responseSelectors,
        'a[href]',
        'img[src]',
        'video[src]',
        'video source[src]',
        'audio[src]',
        'audio source[src]',
      ]
        .map(selector => toNonEmptyString(selector))
        .filter((selector): selector is string => Boolean(selector))
    )
  );

  for (const selector of selectors) {
    const queried = await browserCall(
      runtime,
      'query_dom',
      {
        ...toTargetArgs(target),
        selector,
      },
      `${reasonPrefix}: query dom (${selector})`,
      18_000
    ).catch(() => ({}));
    const payload = queried?.returnValue ?? queried?.result ?? queried;
    for (const url of collectLikelyMediaUrls(payload)) {
      mediaUrls.add(url);
    }

    const matches = Array.isArray(payload?.matches) ? payload.matches : [];
    for (const match of matches) {
      const text =
        toNonEmptyString(match?.text) ||
        toNonEmptyString(match?.innerText) ||
        toNonEmptyString(match?.html) ||
        toNonEmptyString(match?.outerHtml) ||
        undefined;
      if (text) {
        textCandidates.push(text.replace(/\s+/g, ' ').trim());
      }
      if (match?.attributes && typeof match.attributes === 'object') {
        for (const key of ['href', 'src']) {
          const attrValue = toNonEmptyString((match.attributes as Record<string, unknown>)[key]);
          if (attrValue && /^https?:\/\//i.test(attrValue) && isLikelyMediaUrl(attrValue)) {
            mediaUrls.add(attrValue);
          }
        }
      }
    }
  }

  const response = textCandidates.find(entry => entry.length > 0) || '';
  return { response, urls: [...mediaUrls] };
};

const waitForReadyMediaWithoutBrowserJs = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string,
  timeoutMs = 120_000
): Promise<{ response: string; urls: string[] }> => {
  const deadline = Date.now() + Math.max(2_000, timeoutMs);
  let latest: { response: string; urls: string[] } = { response: '', urls: [] };
  while (Date.now() < deadline) {
    latest = await extractResponseAndUrlsWithoutBrowserJs(
      runtime,
      target,
      responseSelectors,
      reasonPrefix
    ).catch(() => latest);
    if (latest.urls.length > 0) {
      return latest;
    }
    await runtime.sleep(2_000);
  }
  return latest;
};

const inferExtensionFromUrl = (url: string): string => {
  try {
    const pathname = new URL(url).pathname;
    const candidate = pathname.split('.').pop()?.toLowerCase();
    if (!candidate || candidate.length > 6) return 'bin';
    return candidate.replace(/[^a-z0-9]/g, '') || 'bin';
  } catch {
    return 'bin';
  }
};

const VIDEO_EXT_PATTERN = /\.(mp4|mov|webm|m4v)(?:$|[?#])/i;
const IMAGE_EXT_PATTERN = /\.(png|jpe?g|webp|gif|bmp|svg)(?:$|[?#])/i;
const AUDIO_EXT_PATTERN = /\.(mp3|wav|ogg|m4a|aac|flac)(?:$|[?#])/i;
const MIN_DOWNLOADED_AUDIO_BYTES = 12 * 1024;
const MIN_DOWNLOADED_IMAGE_BYTES = 4 * 1024;
const MIN_DOWNLOADED_VIDEO_BYTES = 80 * 1024;
const MIN_DOWNLOADED_GENERIC_BYTES = 1024;

const readFileHeader = (filePath: string, bytes = 16): Buffer | null => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return null;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0) {
      return null;
    }
    const fd = fs.openSync(filePath, 'r');
    try {
      const size = Math.min(bytes, Math.max(1, stat.size));
      const buffer = Buffer.alloc(size);
      fs.readSync(fd, buffer, 0, size, 0);
      return buffer;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
};

const hasVideoFileSignature = (filePath: string): boolean => {
  const header = readFileHeader(filePath, 16);
  if (!header || header.length < 4) {
    return false;
  }
  // Matroska/WebM EBML header.
  const ebmlMagic = header.length >= 4 && header.readUInt32BE(0) === 0x1a45dfa3;
  if (ebmlMagic) {
    return true;
  }
  // MP4/MOV family typically has "ftyp" at bytes 4..7.
  if (header.length >= 8) {
    const boxType = header.subarray(4, 8).toString('ascii').toLowerCase();
    if (boxType === 'ftyp') {
      return true;
    }
  }
  return false;
};

const hasImageFileSignature = (filePath: string): boolean => {
  const header = readFileHeader(filePath, 12);
  if (!header || header.length < 4) {
    return false;
  }
  const startsWith = (bytes: number[]) => bytes.every((value, index) => header[index] === value);

  // PNG / JPEG / GIF
  if (startsWith([0x89, 0x50, 0x4e, 0x47])) return true;
  if (startsWith([0xff, 0xd8, 0xff])) return true;
  if (startsWith([0x47, 0x49, 0x46, 0x38])) return true;
  // WebP (RIFF....WEBP)
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true;
  }
  return false;
};

const hasAudioFileSignature = (filePath: string): boolean => {
  const header = readFileHeader(filePath, 12);
  if (!header || header.length < 3) {
    return false;
  }
  // MP3 ID3 or frame sync, WAV RIFF, OGG, M4A/MP4 family ftyp.
  if (header.subarray(0, 3).toString('ascii') === 'ID3') return true;
  if (header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0) return true;
  if (header.length >= 4 && header.subarray(0, 4).toString('ascii') === 'OggS') return true;
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return true;
  }
  if (header.length >= 8 && header.subarray(4, 8).toString('ascii').toLowerCase() === 'ftyp') {
    return true;
  }
  return false;
};

const matchesExpectedMediaKind = (filePath: string, expected: ExpectedMediaKind): boolean => {
  if (expected === 'any') {
    return true;
  }
  if (!filePath) {
    return false;
  }
  if (expected === 'video') {
    return VIDEO_EXT_PATTERN.test(filePath) || hasVideoFileSignature(filePath);
  }
  if (expected === 'image') {
    return IMAGE_EXT_PATTERN.test(filePath) || hasImageFileSignature(filePath);
  }
  if (expected === 'audio') {
    return AUDIO_EXT_PATTERN.test(filePath) || hasAudioFileSignature(filePath);
  }
  return false;
};

const getDownloadedFileSize = (filePath: string): number | null => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return null;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return null;
    }
    return stat.size;
  } catch {
    return null;
  }
};

const resolveDetectedMediaKind = (filePath: string): ExpectedMediaKind | 'unknown' => {
  if (matchesExpectedMediaKind(filePath, 'audio')) {
    return 'audio';
  }
  if (matchesExpectedMediaKind(filePath, 'video')) {
    return 'video';
  }
  if (matchesExpectedMediaKind(filePath, 'image')) {
    return 'image';
  }
  return 'unknown';
};

const hasMinimumDownloadedMediaSize = (filePath: string, expected: ExpectedMediaKind): boolean => {
  const size = getDownloadedFileSize(filePath);
  if (size === null) {
    return false;
  }

  const effectiveKind =
    expected === 'any'
      ? resolveDetectedMediaKind(filePath)
      : (expected as ExpectedMediaKind | 'unknown');
  if (effectiveKind === 'audio') {
    return size >= MIN_DOWNLOADED_AUDIO_BYTES;
  }
  if (effectiveKind === 'video') {
    return size >= MIN_DOWNLOADED_VIDEO_BYTES;
  }
  if (effectiveKind === 'image') {
    return size >= MIN_DOWNLOADED_IMAGE_BYTES;
  }
  return size >= MIN_DOWNLOADED_GENERIC_BYTES;
};

const looksLikeHtmlDownload = (filePath: string): boolean => {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const size = Math.min(512, Math.max(1, stat.size));
      const buf = Buffer.alloc(size);
      fs.readSync(fd, buf, 0, size, 0);
      const prefix = buf.toString('utf8').toLowerCase();
      return (
        prefix.includes('<!doctype html') ||
        prefix.includes('<html') ||
        prefix.includes('<head') ||
        prefix.includes('<body')
      );
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
};

const resolveStreamId = (value: any): string | undefined =>
  toNonEmptyString(value?.downloadStreamId) ||
  toNonEmptyString(value?.streamId) ||
  toNonEmptyString(value?._meta?.downloadStreamId) ||
  toNonEmptyString(value?._meta?.streamId);

const resolveFilePath = (value: any): string | undefined =>
  toNonEmptyString(value?.filePath) || toNonEmptyString(value?._meta?.filePath);

const downloadUrls = async (
  runtime: RuntimeFns,
  target: Target,
  urls: string[],
  reasonPrefix: string,
  maxDownloads = 3,
  options?: {
    expectedMediaKind?: ExpectedMediaKind;
    downloadStartTimeoutMs?: number;
    downloadProgressTimeoutMs?: number;
  }
): Promise<string[]> => {
  const downloadStartTimeoutMs =
    options?.downloadStartTimeoutMs && options.downloadStartTimeoutMs > 0
      ? options.downloadStartTimeoutMs
      : 60_000;
  const downloadProgressTimeoutMs =
    options?.downloadProgressTimeoutMs && options.downloadProgressTimeoutMs > 0
      ? options.downloadProgressTimeoutMs
      : 45_000;
  const expectedMediaKind = options?.expectedMediaKind || 'any';
  const attachments: string[] = [];
  const unique = Array.from(new Set(urls)).slice(0, maxDownloads);
  for (let index = 0; index < unique.length; index += 1) {
    const url = unique[index];
    try {
      const ext = inferExtensionFromUrl(url);
      const started = await browserCall(
        runtime,
        'download_file',
        {
          ...toTargetArgs(target),
          url,
          file_name: `asset-${Date.now()}-${index + 1}.${ext}`,
        },
        `${reasonPrefix}: download media`,
        downloadStartTimeoutMs
      );
      const directPath = resolveFilePath(started);
      if (directPath) {
        if (
          !looksLikeHtmlDownload(directPath) &&
          matchesExpectedMediaKind(directPath, expectedMediaKind) &&
          hasMinimumDownloadedMediaSize(directPath, expectedMediaKind)
        ) {
          attachments.push(directPath);
        }
        continue;
      }
      const streamId = resolveStreamId(started);
      if (!streamId) continue;

      const deadline = Date.now() + downloadProgressTimeoutMs;
      while (Date.now() < deadline) {
        await runtime.sleep(1200);
        const progress = await browserCall(
          runtime,
          'check_download_progress',
          { streamId },
          `${reasonPrefix}: check download progress`,
          20_000
        );
        const status =
          toNonEmptyString(progress?.status) || toNonEmptyString(progress?._meta?.status);
        const filePath = resolveFilePath(progress);
        if (status === 'completed' && filePath) {
          if (
            !looksLikeHtmlDownload(filePath) &&
            matchesExpectedMediaKind(filePath, expectedMediaKind) &&
            hasMinimumDownloadedMediaSize(filePath, expectedMediaKind)
          ) {
            attachments.push(filePath);
          }
          break;
        }
        if (status === 'failed' || status === 'cancelled') {
          break;
        }
      }
    } catch {
      // continue best-effort
    }
  }
  return attachments;
};

const MEDIA_PROMPT_PATTERN =
  /\b(imagine|image|photo|picture|edit|render|generate|illustration|transparent|video|clip|animate|animation|audio|music|song|voice|soundtrack)\b/i;

const looksLikeMediaPrompt = (prompt: string): boolean => MEDIA_PROMPT_PATTERN.test(prompt);

const extractReadyMedia = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string,
  timeoutMs = 120_000
): Promise<{ response: string; urls: string[] }> => {
  const pendingPattern =
    /\b(generating|creating|rendering|processing|preparing|working|loading|starting|thinking)\b/i;
  let last: { response: string; urls: string[] } = { response: '', urls: [] };
  let previousSignature = '';
  let stableMatches = 0;
  const deadline = Date.now() + Math.max(1_000, timeoutMs);

  while (Date.now() < deadline) {
    const extracted = await extractResponseAndUrls(
      runtime,
      target,
      responseSelectors,
      reasonPrefix
    );
    last = extracted;
    const normalizedUrls = Array.from(new Set(extracted.urls));
    const signature = normalizedUrls.slice().sort().join('|');
    const hasUrls = normalizedUrls.length > 0;
    const hasPendingText = pendingPattern.test(extracted.response);

    if (hasUrls && !hasPendingText) {
      if (signature === previousSignature) {
        stableMatches += 1;
      } else {
        stableMatches = 0;
        previousSignature = signature;
      }
      if (stableMatches >= 1) {
        return {
          response: extracted.response,
          urls: normalizedUrls,
        };
      }
    } else {
      stableMatches = 0;
      previousSignature = signature;
    }

    await runtime.sleep(1_500);
  }

  return {
    response: last.response,
    urls: Array.from(new Set(last.urls)),
  };
};

const waitForFilteredReadyMedia = async (
  runtime: RuntimeFns,
  extractState: () => Promise<{ response: string; urls: string[] }>,
  filterUrls: (urls: string[]) => string[],
  timeoutMs = 120_000,
  options?: { minStableMs?: number; pollMs?: number }
): Promise<{ response: string; urls: string[] }> => {
  const deadline = Date.now() + Math.max(2_000, timeoutMs);
  const minStableMs = Math.max(1_000, options?.minStableMs ?? 4_000);
  const pollMs = Math.max(800, options?.pollMs ?? 1_700);
  let lastResponse = '';
  let lastUrls: string[] = [];
  let signature = '';
  let changedAt = 0;

  while (Date.now() < deadline) {
    const extracted = await extractState().catch(() => ({
      response: lastResponse,
      urls: lastUrls,
    }));
    const filtered = filterUrls(extracted.urls);
    if (extracted.response) {
      lastResponse = extracted.response;
    }
    if (filtered.length > 0) {
      const nextSignature = filtered.join('|');
      const now = Date.now();
      if (nextSignature !== signature) {
        signature = nextSignature;
        changedAt = now;
      }
      lastUrls = filtered;
      if (changedAt > 0 && now - changedAt >= minStableMs) {
        return {
          response: extracted.response || lastResponse,
          urls: filtered,
        };
      }
    } else {
      signature = '';
      changedAt = 0;
    }
    await runtime.sleep(pollMs);
  }

  return {
    response: lastResponse,
    urls: lastUrls,
  };
};

type ChatgptImageCandidate = {
  src?: string;
  href?: string;
  width?: number;
  height?: number;
};

type ChatgptMediaState = {
  response: string;
  urls: string[];
  candidate?: ChatgptImageCandidate;
  generationActive: boolean;
  assistantPending: boolean;
  completionVisible: boolean;
  downloadButtonVisible: boolean;
};

const CHATGPT_FORCE_DOWNLOAD_FALLBACK_MS = 120_000;

const extractChatgptMediaState = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<ChatgptMediaState> => {
  const script = `(() => {
    const main = document.querySelector('main') || document.body;
    const assistantTurns = Array.from(
      main.querySelectorAll('[data-message-author-role="assistant"], [data-testid*="assistant" i], [data-author-role="assistant"]')
    );
    const assistantTurnEntries = assistantTurns.map((turn, turnIndex) => ({ turn, turnIndex }));
    const activeTurnEntry = assistantTurnEntries.length
      ? assistantTurnEntries[assistantTurnEntries.length - 1]
      : null;
    const activeTurn = activeTurnEntry ? activeTurnEntry.turn : main;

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

    const extractImages = (scope, turnIndex) =>
      Array.from(scope.querySelectorAll('img'))
        .map((img, idx) => {
          const src = pickBestSrc(img);
          const w = img.naturalWidth || img.width || 0;
          const h = img.naturalHeight || img.height || 0;
          return {
            src,
            width: w,
            height: h,
            area: (w || 0) * (h || 0),
            turnIndex,
            idx,
            complete: !!img.complete,
            naturalWidth: img.naturalWidth || 0,
            naturalHeight: img.naturalHeight || 0,
            href:
              img.closest('a') instanceof HTMLAnchorElement
                ? img.closest('a').href || ''
                : '',
          };
        })
        .filter(entry => {
          if (!entry.src) return false;
          if (!entry.complete || !entry.naturalWidth || !entry.naturalHeight) return false;
          if (entry.src.startsWith('data:') || entry.src.startsWith('blob:')) return false;
          if (entry.width && entry.height && entry.width < 256 && entry.height < 256) return false;
          if (/favicon|logo|avatar|spinner|loading/i.test(entry.src)) return false;
          return true;
        });

    const imagesByTurn = assistantTurnEntries.map(entry => ({
      turnIndex: entry.turnIndex,
      images: extractImages(entry.turn, entry.turnIndex),
    }));
    const activeTurnImages = extractImages(
      activeTurn,
      activeTurnEntry ? activeTurnEntry.turnIndex : assistantTurnEntries.length
    );
    const latestTurnWithImages = [...imagesByTurn].reverse().find(entry => entry.images.length > 0);
    // ChatGPT Images mode may not expose assistant turn wrappers; preserve active-turn/main fallback.
    const primaryImages = latestTurnWithImages ? latestTurnWithImages.images : activeTurnImages;
    const allAssistantImages = imagesByTurn.flatMap(entry => entry.images);
    const allImages = allAssistantImages.length > 0 ? allAssistantImages : activeTurnImages;
    const candidatePool = primaryImages.length ? primaryImages : allImages;
    candidatePool.sort((a, b) => (b.turnIndex - a.turnIndex) || (b.idx - a.idx) || (b.area - a.area));
    const best = candidatePool[0];

    const dedupe = (values) => {
      const seen = new Set();
      const out = [];
      for (const value of values) {
        const text = String(value || '').trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        out.push(text);
      }
      return out;
    };

    const downloadResourceUrls = dedupe(
      (performance.getEntriesByType('resource') || [])
        .map(entry => String(entry?.name || '').trim())
        .filter(value => /^https?:/i.test(value))
        .filter(value => /\/backend-api\/files\/download\//i.test(value))
    );

    const urls = dedupe([
      ...downloadResourceUrls,
      ...allImages.map(entry => entry.src),
      ...allImages.map(entry => entry.href),
    ]).filter(value => /^https?:/i.test(value));

    const turnText = String(activeTurn?.textContent || '').replace(/\\s+/g, ' ').trim();
    const lowerText = turnText.toLowerCase();
    const hasPendingText =
      /\\b(creating|analyzing|processing|rendering|generating|working)\\b/i.test(lowerText) &&
      !/\\b(image\\s+(created|generated|ready)|done|complete)\\b/i.test(lowerText);
    const stopGeneratingVisible = Array.from(
      document.querySelectorAll('button, [role="button"]')
    ).some(el => {
      const text = String(
        el.getAttribute?.('aria-label') || el.getAttribute?.('title') || el.textContent || ''
      ).toLowerCase();
      if (!/\\bstop(\\s+generating)?\\b/.test(text)) return false;
      const disabled = String(el.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true';
      return !disabled;
    });
    const hasBusyNode = Boolean(
      activeTurn?.querySelector('[aria-busy="true"], [role="progressbar"], [data-testid*="streaming" i], [data-testid*="typing" i]')
    );
    const completionVisible =
      /\\bimage\\s+(created|generated|ready)\\b/i.test(lowerText) ||
      /\\bshare\\b/i.test(lowerText);
    const downloadButtonVisible = Array.from(
      document.querySelectorAll('button, [role="button"], a')
    ).some(el => {
      const text = String(
        el.getAttribute?.('aria-label') || el.getAttribute?.('title') || el.textContent || ''
      ).toLowerCase();
      if (!/download this image|download image|save image/i.test(text)) return false;
      const disabled =
        String(el.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true' ||
        String(el.getAttribute?.('disabled') || '').toLowerCase() === 'true';
      return !disabled;
    });

    return {
      response: turnText || String(document.body?.innerText || '').slice(0, 4000),
      urls,
      candidate: best
        ? {
            src: best.src || undefined,
            href: best.href || undefined,
            width: best.width || undefined,
            height: best.height || undefined,
          }
        : undefined,
      generationActive: stopGeneratingVisible || hasBusyNode,
      assistantPending: hasPendingText || hasBusyNode,
      completionVisible,
      downloadButtonVisible,
    };
  })()`;

  const extracted = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 7000,
    },
    `${reasonPrefix}: extract chatgpt media`
  ).catch(() => ({}));
  const payload = extracted?.returnValue ?? extracted?.result ?? extracted;
  const response = toNonEmptyString(payload?.response) || '';
  const urls = Array.isArray(payload?.urls)
    ? payload.urls
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
  const candidateRaw = payload?.candidate;
  const candidate: ChatgptImageCandidate | undefined =
    candidateRaw && typeof candidateRaw === 'object'
      ? {
          src: toNonEmptyString((candidateRaw as Record<string, unknown>).src),
          href: toNonEmptyString((candidateRaw as Record<string, unknown>).href),
          width:
            typeof (candidateRaw as Record<string, unknown>).width === 'number'
              ? ((candidateRaw as Record<string, unknown>).width as number)
              : undefined,
          height:
            typeof (candidateRaw as Record<string, unknown>).height === 'number'
              ? ((candidateRaw as Record<string, unknown>).height as number)
              : undefined,
        }
      : undefined;
  return {
    response,
    urls,
    candidate,
    generationActive: payload?.generationActive === true,
    assistantPending: payload?.assistantPending === true,
    completionVisible: payload?.completionVisible === true,
    downloadButtonVisible: payload?.downloadButtonVisible === true,
  };
};

const waitForChatgptReadyMedia = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  baselineUrls: Set<string>,
  timeoutMs = 120_000
): Promise<{ response: string; urls: string[] }> => {
  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  const inProgressWindowDeadline = Date.now() + 30_000;
  const forceAcceptDeadline = Date.now() + Math.min(timeoutMs, CHATGPT_FORCE_DOWNLOAD_FALLBACK_MS);
  const settleMs = 8_000;
  const idleMs = 3_000;
  let generationSeenInProgress = false;
  let candidateSignature = '';
  let candidateChangedAt = 0;
  let urlsSignature = '';
  let urlsChangedAt = 0;
  let generationBecameIdleAt = 0;
  let assistantBecameIdleAt = 0;
  let lastGenerationActive = true;
  let lastAssistantPending = true;
  let lastResponse = '';
  let lastUrls: string[] = [];

  while (Date.now() < deadline) {
    const state = await extractChatgptMediaState(runtime, target, reasonPrefix);
    const freshUrls = state.urls.filter(url => !baselineUrls.has(url));
    const filteredCandidate =
      state.candidate?.src && !baselineUrls.has(state.candidate.src) ? state.candidate : undefined;
    const resolved = resolveChatgptDownloadCandidates({
      candidate: filteredCandidate,
      imageUrls: freshUrls,
    });
    const hasExplicitFinishedIndicator = state.completionVisible || state.downloadButtonVisible;

    const inferredPending =
      state.generationActive ||
      state.assistantPending ||
      (assistantTextLooksInProgress(state.response) && resolved.length === 0);
    const now = Date.now();
    if (inferredPending) {
      generationSeenInProgress = true;
    }

    if (state.generationActive) {
      generationBecameIdleAt = 0;
    } else if (!generationBecameIdleAt || lastGenerationActive) {
      generationBecameIdleAt = now;
    }
    lastGenerationActive = state.generationActive;

    if (inferredPending) {
      assistantBecameIdleAt = 0;
    } else if (!assistantBecameIdleAt || lastAssistantPending) {
      assistantBecameIdleAt = now;
    }
    lastAssistantPending = inferredPending;

    const generationIdle =
      !state.generationActive &&
      generationBecameIdleAt > 0 &&
      now - generationBecameIdleAt >= idleMs;
    const assistantIdle =
      !inferredPending && assistantBecameIdleAt > 0 && now - assistantBecameIdleAt >= idleMs;
    const ready = generationIdle && assistantIdle;

    const nextCandidateSignature = filteredCandidate?.src
      ? `${filteredCandidate.src}|${filteredCandidate.href || ''}|${String(filteredCandidate.width || '')}|${String(filteredCandidate.height || '')}`
      : '';
    if (nextCandidateSignature !== candidateSignature) {
      candidateSignature = nextCandidateSignature;
      candidateChangedAt = now;
    }

    const nextUrlsSignature = resolved.length ? [...resolved].sort().join('|') : '';
    if (nextUrlsSignature !== urlsSignature) {
      urlsSignature = nextUrlsSignature;
      urlsChangedAt = now;
    }

    lastResponse = state.response || lastResponse;
    lastUrls = resolved.length ? resolved : lastUrls;

    const candidateStable =
      Boolean(candidateSignature) && candidateChangedAt > 0 && now - candidateChangedAt >= settleMs;
    const urlsStable =
      Boolean(urlsSignature) && urlsChangedAt > 0 && now - urlsChangedAt >= settleMs;
    const canAccept =
      hasExplicitFinishedIndicator ||
      ((generationSeenInProgress || now > inProgressWindowDeadline) && now >= forceAcceptDeadline);
    if (canAccept && ready && (candidateStable || urlsStable) && resolved.length > 0) {
      return {
        response: state.response,
        urls: resolved,
      };
    }

    await runtime.sleep(1_700);
  }

  return {
    response: lastResponse,
    urls: lastUrls,
  };
};

const waitForGeminiReadyMedia = async (
  runtime: RuntimeFns,
  target: Target,
  responseSelectors: string[],
  reasonPrefix: string,
  baselineUrls: Set<string>,
  timeoutMs = 120_000
): Promise<{ response: string; urls: string[] }> => {
  const deadline = Date.now() + Math.max(2_000, timeoutMs);
  const settleMs = 8_000;
  const idleMs = 3_000;
  let lastResponse = '';
  let lastUrls: string[] = [];
  let urlsSignature = '';
  let urlsChangedAt = 0;
  let pendingBecameIdleAt = 0;
  let lastPending = true;

  while (Date.now() < deadline) {
    const extracted = await extractResponseAndUrls(
      runtime,
      target,
      responseSelectors,
      reasonPrefix
    ).catch(() => ({ response: lastResponse, urls: lastUrls }));
    const now = Date.now();
    const response = extracted.response || '';
    const freshUrls = extracted.urls.filter(url => !baselineUrls.has(url));
    const filteredUrls = filterDownloadCandidateUrls({
      urls: freshUrls,
      appId: 'gemini',
      expectedMediaKind: 'any',
    });

    const pendingByText =
      /\b(generating|creating|rendering|processing|working|thinking|drafting|preparing)\b/i.test(
        response
      ) && !/\b(done|complete|completed|finished|ready)\b/i.test(response);
    const pending = assistantTextLooksInProgress(response) || pendingByText;

    if (pending) {
      pendingBecameIdleAt = 0;
    } else if (!pendingBecameIdleAt || lastPending) {
      pendingBecameIdleAt = now;
    }
    lastPending = pending;

    const nextSignature = filteredUrls.length ? [...filteredUrls].sort().join('|') : '';
    if (nextSignature && nextSignature !== urlsSignature) {
      urlsSignature = nextSignature;
      urlsChangedAt = now;
    }

    if (response) {
      lastResponse = response;
    }
    if (filteredUrls.length > 0) {
      lastUrls = filteredUrls;
    }

    const pendingIdle = !pending && pendingBecameIdleAt > 0 && now - pendingBecameIdleAt >= idleMs;
    const urlsStable =
      Boolean(nextSignature) && urlsChangedAt > 0 && now - urlsChangedAt >= settleMs;
    if (pendingIdle && urlsStable && filteredUrls.length > 0) {
      return {
        response,
        urls: filteredUrls,
      };
    }

    await runtime.sleep(1_800);
  }

  return {
    response: lastResponse,
    urls: lastUrls,
  };
};

const ensureChatgptImagesMode = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<void> => {
  const script = `(() => {
    try {
      if (location.pathname.includes('/images')) return { already: true, clicked: false };
    } catch {}
    const scope =
      document.querySelector('nav') ||
      document.querySelector('aside') ||
      document.querySelector('[data-testid*="sidebar" i]') ||
      document.body;
    const candidates = Array.from(scope.querySelectorAll('a, button, [role="button"], [role="link"]'));
    const pick = candidates.find(el => {
      const text = String(el.textContent || '').toLowerCase();
      const label = String(el.getAttribute?.('aria-label') || '').toLowerCase();
      return /\\bimages\\b/.test(text) || /\\bimages\\b/.test(label);
    });
    if (!pick) return { already: false, clicked: false, reason: 'not_found' };
    try { pick.click(); } catch {}
    return { already: false, clicked: true };
  })()`;
  await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 6000,
    },
    `${reasonPrefix}: ensure chatgpt images mode`,
    20_000
  ).catch(() => null);
  await runtime.sleep(600);
};

const inferGrokImagineType = (prompt: string): GrokImagineType =>
  /\b(video|animate|animation|clip|cinematic|motion)\b/i.test(prompt) ? 'video' : 'image';

const grokStatusTextLooksInProgress = (statusText: string): boolean => {
  const lower = String(statusText || '').toLowerCase();
  if (!lower) return false;
  if (/\bgenerating\s*\d{1,3}%\b/i.test(lower)) return true;
  return /\b(generating|rendering|creating|processing|working|preparing)\b/i.test(lower);
};

const resolveGrokImagineType = (
  input: Record<string, unknown>,
  prompt: string,
  fallbackHint?: GrokImagineType
): GrokImagineType =>
  fallbackHint ||
  normalizeGrokImagineTypeHint(input.imagineType) ||
  normalizeGrokImagineTypeHint(input.mediaType) ||
  normalizeGrokImagineTypeHint(input.outputType) ||
  inferGrokImagineType(prompt);

const resolveGenerationTimeoutMs = (
  input: Record<string, unknown>,
  imagineType: GrokImagineType
): number => {
  const explicit = parseTimeoutMs(input.generationTimeoutMs, { min: 5_000, max: 900_000 });
  if (explicit) {
    return explicit;
  }
  return imagineType === 'video' ? 120_000 : 60_000;
};

const resolveDownloadResultTimeoutMs = (
  input: Record<string, unknown>,
  generationTimeoutMs: number,
  imagineType: GrokImagineType
): number => {
  const explicit = parseTimeoutMs(input.downloadResultTimeoutMs, { min: 5_000, max: 900_000 });
  if (explicit) {
    return explicit;
  }
  const defaultCap = imagineType === 'video' ? 120_000 : 90_000;
  return Math.max(5_000, Math.min(generationTimeoutMs, defaultCap));
};

const resolveDownloadResultEnabled = (input: Record<string, unknown>): boolean =>
  parseOptionalBoolean(input.downloadResult) !== false;

const resolveChatgptReadyWaitTimeoutMs = (
  input: Record<string, unknown>,
  fallbackMs: number
): number => {
  const explicit = parseTimeoutMs(input.generationTimeoutMs, { min: 5_000, max: 900_000 });
  if (explicit) {
    return explicit;
  }
  return Math.max(120_000, Math.min(Math.max(fallbackMs, 300_000), 900_000));
};

const normalizeGrokImaginePrompt = (prompt: string): string => {
  const trimmed = String(prompt || '').trim();
  if (!trimmed) return '';
  if (/^\/imagine\b/i.test(trimmed)) return trimmed;
  return `/imagine ${trimmed}`;
};

const resolveGrokImagineUrl = (config: WebSdkToolConfig): string => {
  try {
    return new URL('/imagine', config.baseUrl).toString();
  } catch {
    return 'https://grok.com/imagine';
  }
};

const TRACKING_HOST_PATTERN =
  /(^|\.)((bat\.bing\.com)|(google-analytics\.com)|(googletagmanager\.com)|(doubleclick\.net))$/i;
const SUNO_PLACEHOLDER_AUDIO_PATTERN = /\/sil-100\.mp3(?:[?#]|$)/i;
const SUNO_PLACEHOLDER_MEDIA_PATTERN = /\/(defaultorange\.webp|saura11\.jpg)(?:[?#]|$)/i;
const SUNO_UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const canonicalizeSunoAudioUrl = (url: string): string => {
  const value = String(url || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    const normalizedPath = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${normalizedPath}`;
  } catch {
    return value;
  }
};

const extractSunoArtifactKeys = (value: string): string[] => {
  const raw = toNonEmptyString(value);
  if (!raw) return [];
  const keys = new Set<string>();
  const canonical = canonicalizeSunoAudioUrl(raw);
  if (canonical) {
    keys.add(`url:${canonical}`);
  }
  const uuidMatches = raw.match(SUNO_UUID_PATTERN);
  for (const match of uuidMatches || []) {
    keys.add(`id:${match.toLowerCase()}`);
  }
  try {
    const parsed = new URL(raw);
    const normalizedPath = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
    const imageMatch = normalizedPath.match(/\/image_([^/.]+)\.[^/]+$/i);
    if (imageMatch?.[1]) {
      keys.add(`id:${imageMatch[1].toLowerCase()}`);
    }
    const songMatch = normalizedPath.match(/\/song\/([^/?#]+)/i);
    if (songMatch?.[1]) {
      keys.add(`id:${songMatch[1].toLowerCase()}`);
    }
    const trackMatch = normalizedPath.match(/\/tracks?\/([^/?#]+)/i);
    if (trackMatch?.[1]) {
      keys.add(`id:${trackMatch[1].toLowerCase()}`);
    }
    const fileName = path.basename(normalizedPath);
    const fileStem = fileName.replace(/\.[^.]+$/, '').toLowerCase();
    if (
      fileStem &&
      !/^(sil-100|silence|preview|sample|defaultorange|saura11|stream|listen|play)$/i.test(fileStem)
    ) {
      keys.add(`id:${fileStem}`);
    }
  } catch {
    return Array.from(keys);
  }
  return Array.from(keys);
};

const deriveSunoSongAudioUrls = (urls: string[]): string[] => {
  const songIds = new Set<string>();
  for (const entry of urls) {
    const value = toNonEmptyString(entry);
    if (!value) continue;
    const matches = value.match(SUNO_UUID_PATTERN) || [];
    for (const match of matches) {
      songIds.add(match.toLowerCase());
    }
  }
  return Array.from(songIds).flatMap(id => [
    `https://cdn1.suno.ai/${id}.mp3`,
    `https://cdn1.suno.ai/${id}.m4a`,
  ]);
};

const augmentSunoMediaUrls = (urls: string[]): string[] =>
  Array.from(new Set([...urls, ...deriveSunoSongAudioUrls(urls)]));

const addSunoBaselineUrls = (baseline: Set<string>, urls: string[]): void => {
  for (const entry of urls) {
    const value = toNonEmptyString(entry);
    if (!value) continue;
    baseline.add(value);
    for (const key of extractSunoArtifactKeys(value)) {
      baseline.add(key);
    }
  }
};

const filterFreshSunoUrls = (urls: string[], baseline: Set<string>): string[] => {
  if (!baseline || baseline.size === 0) return urls;
  return urls.filter(url => {
    if (baseline.has(url)) return false;
    const canonical = canonicalizeSunoAudioUrl(url);
    if (canonical && baseline.has(canonical)) return false;
    const keys = extractSunoArtifactKeys(url);
    if (keys.length === 0) {
      return true;
    }
    return !keys.some(key => baseline.has(key));
  });
};

const isTrackingOrAnalyticsUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return TRACKING_HOST_PATTERN.test(parsed.hostname);
  } catch {
    return false;
  }
};

const readTinyPreviewQuerySize = (url: string): number | null => {
  try {
    const parsed = new URL(url);
    for (const key of ['width', 'w', 'size', 'height', 'h']) {
      const raw = parsed.searchParams.get(key);
      if (!raw) continue;
      const value = Number(raw);
      if (Number.isFinite(value) && value > 0) {
        return value;
      }
    }
    return null;
  } catch {
    return null;
  }
};

const hasIntermediateMediaMarker = (url: string): boolean => {
  const lower = String(url || '').toLowerCase();
  if (!lower) return true;
  if (/_thumbnail\b|[/?#]thumbnail\b|(?:^|[/?#_-])thumb(?:nail)?(?:[/?#_-]|$)/i.test(lower)) {
    return true;
  }
  if (/(?:^|[/?#_-])preview(?:[/?#_-]|$)|\/preview-image(?:[/?#]|$)/i.test(lower)) {
    return true;
  }
  if (/\b(frame|poster)\b/i.test(lower) && /\.(png|jpe?g|webp)(?:[?#]|$)/i.test(lower)) {
    return true;
  }
  const tinySize = readTinyPreviewQuerySize(url);
  if (tinySize !== null && tinySize <= 256) {
    return true;
  }
  return false;
};

const isSunoReadyAudioUrl = (url: string): boolean => {
  if (!/^https?:\/\//i.test(url)) return false;
  if (SUNO_PLACEHOLDER_AUDIO_PATTERN.test(url)) return false;
  if (SUNO_PLACEHOLDER_MEDIA_PATTERN.test(url)) return false;
  if (isTrackingOrAnalyticsUrl(url)) return false;
  try {
    const parsed = new URL(url);
    const fileName = path.basename(parsed.pathname || '').toLowerCase();
    if (/^(sil-100|silence|preview|sample)(?:[._-]|$)/i.test(fileName)) {
      return false;
    }
    const isSunoHost = /(?:^|\.)suno\.ai$/i.test(parsed.hostname);
    const fileHint = toNonEmptyString(parsed.searchParams.get('filename')) || '';
    const hasAudioExtension =
      AUDIO_EXT_PATTERN.test(parsed.pathname) || AUDIO_EXT_PATTERN.test(fileHint);
    const hasDownloadHint =
      /\/download\b/i.test(parsed.pathname) ||
      parsed.searchParams.has('download') ||
      parsed.searchParams.has('filename') ||
      parsed.searchParams.has('file');
    const hasStreamOnlyHint = /\/(stream|listen|play)\b/i.test(parsed.pathname) && !hasDownloadHint;
    if (hasStreamOnlyHint && !hasAudioExtension) {
      return false;
    }
    if (isSunoHost) {
      if (hasAudioExtension) return true;
      if (hasDownloadHint && /\/(audio|track|tracks|song|songs)\b/i.test(parsed.pathname)) {
        return true;
      }
      return false;
    }
    return hasAudioExtension;
  } catch {
    return AUDIO_EXT_PATTERN.test(url);
  }
};

const pickBestSunoAudioUrls = (urls: string[]): string[] => {
  const unique = Array.from(
    new Set(
      urls.map(entry => toNonEmptyString(entry)).filter((entry): entry is string => Boolean(entry))
    )
  );
  const inputOrder = new Map(unique.map((url, index) => [url, index]));
  return unique.filter(isSunoReadyAudioUrl).sort((a, b) => {
    const score = (value: string): number => {
      let total = 0;
      if (/https?:\/\/(?:cdn\d*\.)?suno\.ai\//i.test(value)) total += 10;
      if (/\/download\b|[?&]download=/i.test(value)) total += 14;
      if (/[?&](filename|file)=/i.test(value)) total += 8;
      if (/\/(audio|track|tracks|song|songs)\b/i.test(value)) total += 6;
      if (/\/(stream|listen|play)\b/i.test(value)) total -= 9;
      if (/\.mp3(?:[?#]|$)/i.test(value)) total += 18;
      if (/\.wav(?:[?#]|$)|\.flac(?:[?#]|$)|\.ogg(?:[?#]|$)|\.aac(?:[?#]|$)/i.test(value)) {
        total += 12;
      }
      if (/\.m4a(?:[?#]|$)/i.test(value)) total += 4;
      if (/cdn2\.suno\.ai/i.test(value)) total += 4;
      if (/[?&](token|sig|signature|expires)=/i.test(value)) total -= 2;
      if (/\?.+/.test(value)) total -= 1;
      return total;
    };
    const scoreDelta = score(b) - score(a);
    if (scoreDelta !== 0) return scoreDelta;
    // Prefer URLs discovered later in the extraction pass.
    return (inputOrder.get(b) || 0) - (inputOrder.get(a) || 0);
  });
};

const filterDownloadCandidateUrls = (options: {
  urls: string[];
  appId: string;
  expectedMediaKind: ExpectedMediaKind;
  grokImagineType?: GrokImagineType;
}): string[] => {
  const unique = Array.from(
    new Set(
      options.urls
        .map(entry => toNonEmptyString(entry))
        .filter((entry): entry is string => Boolean(entry))
        .filter(entry => /^https?:\/\//i.test(entry))
        .filter(entry => !isTrackingOrAnalyticsUrl(entry))
    )
  );
  if (unique.length === 0) {
    return [];
  }

  if (options.appId === 'suno') {
    return pickBestSunoAudioUrls(unique);
  }

  if (options.appId === 'grok') {
    const imagineType = options.grokImagineType || 'image';
    const filtered = unique
      .filter(url => !hasIntermediateMediaMarker(url))
      .filter(url => {
        if (imagineType === 'video') {
          return /\/share-videos\//i.test(url) || VIDEO_EXT_PATTERN.test(url);
        }
        return /\/share-images\//i.test(url) || IMAGE_EXT_PATTERN.test(url);
      });
    const inputOrder = new Map(filtered.map((url, index) => [url, index]));
    return filtered.sort((a, b) => {
      const score = (value: string): number => {
        let total = 0;
        if (imagineType === 'video') {
          if (/\/share-videos\//i.test(value)) total += 30;
          if (/\.mp4(?:[?#]|$)/i.test(value)) total += 18;
          if (/\.mov(?:[?#]|$)/i.test(value)) total += 12;
          if (/\.webm(?:[?#]|$)/i.test(value)) total += 10;
        } else {
          if (/\/share-images\//i.test(value)) total += 30;
          if (/\.png(?:[?#]|$)/i.test(value)) total += 16;
          if (/\.jpe?g(?:[?#]|$)/i.test(value)) total += 14;
          if (/\.webp(?:[?#]|$)/i.test(value)) total += 12;
        }
        if (!/\?/.test(value)) total += 2;
        return total;
      };
      const scoreDelta = score(b) - score(a);
      if (scoreDelta !== 0) return scoreDelta;
      // Tie-break toward newer URLs discovered later in the same extraction pass.
      return (inputOrder.get(b) || 0) - (inputOrder.get(a) || 0);
    });
  }

  const defaultFiltered = unique.filter(url =>
    options.appId === 'chatgpt' ? true : !hasIntermediateMediaMarker(url)
  );
  if (options.expectedMediaKind === 'audio') {
    return defaultFiltered.filter(url => AUDIO_EXT_PATTERN.test(url));
  }
  if (options.expectedMediaKind === 'video') {
    return defaultFiltered.filter(url => VIDEO_EXT_PATTERN.test(url));
  }
  if (options.expectedMediaKind === 'image') {
    return defaultFiltered.filter(url => IMAGE_EXT_PATTERN.test(url));
  }
  return defaultFiltered;
};

const pickBestGrokMediaUrls = (urls: string[], imagineType: GrokImagineType): string[] => {
  const filtered = filterDownloadCandidateUrls({
    urls,
    appId: 'grok',
    expectedMediaKind: imagineType === 'video' ? 'video' : 'image',
    grokImagineType: imagineType,
  });
  const videoUrls = filtered.filter(
    url =>
      /\/share-videos\//i.test(url) ||
      /\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(url) ||
      /\/generated\/.+\/video(\?|#|$|\/)/i.test(url)
  );
  const imageUrls = filtered.filter(
    url =>
      /\.(png|jpe?g|webp|gif|bmp|svg)(\?|#|$)/i.test(url) ||
      /\/generated\/.+\/image(\?|#|$|\/)/i.test(url) ||
      /\/share-images\//i.test(url)
  );

  if (imagineType === 'video') {
    if (videoUrls.length > 0) return [videoUrls[0]];
    return [];
  }
  if (imageUrls.length > 0) return [imageUrls[0]];
  if (videoUrls.length > 0) return [videoUrls[0]];
  return [];
};

const ensureGrokImagineTypeSelected = async (
  runtime: RuntimeFns,
  target: Target,
  imagineType: GrokImagineType,
  reasonPrefix: string
): Promise<void> => {
  const script = `(() => {
    const targetLabel = ${JSON.stringify(imagineType)};
    const hasTargetWord = (text) =>
      targetLabel === 'video' ? /\\bvideo\\b/.test(text) : /\\bimage\\b/.test(text);
    const viewportW = Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0);
    const viewportH = Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0);
    const isVisible = (el) => {
      try {
        if (!(el instanceof HTMLElement)) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const inViewport =
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < viewportH &&
          rect.left < viewportW;
        return (
          inViewport &&
          style.visibility !== 'hidden' &&
          style.display !== 'none'
        );
      } catch {
        return false;
      }
    };
    const composer = document.querySelector(
      'form textarea, textarea, form div[contenteditable="true"][role="textbox"], div[contenteditable="true"][role="textbox"], div[contenteditable="true"]'
    );
    const composerRect =
      composer instanceof HTMLElement && isVisible(composer) ? composer.getBoundingClientRect() : null;
    const composerCenterY = composerRect ? composerRect.top + composerRect.height / 2 : null;
    const controls = Array.from(
      document.querySelectorAll(
        'button,[role="button"],[role="tab"],[aria-pressed],[aria-selected],[data-state],[data-testid]'
      )
    )
      .filter(isVisible)
      .map(el => {
        const text = String(el.textContent || '').toLowerCase();
        const aria = String(el.getAttribute?.('aria-label') || '').toLowerCase();
        const title = String(el.getAttribute?.('title') || '').toLowerCase();
        const testid = String(el.getAttribute?.('data-testid') || '').toLowerCase();
        const combined = [text, aria, title, testid].join(' ').replace(/\\s+/g, ' ').trim();
        const wordCount = combined ? combined.split(' ').filter(Boolean).length : 0;
        const rect = el.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const nearComposerY =
          composerCenterY !== null ? Math.abs(centerY - composerCenterY) <= 280 : centerY >= viewportH * 0.5;
        const nearComposerX =
          composerRect !== null
            ? centerX >= composerRect.left - 180 && centerX <= composerRect.right + 180
            : centerX >= viewportW * 0.25;
        const inPrimaryPanel = !el.closest(
          'aside, nav, [role="navigation"], [aria-label*="history" i], [data-testid*="history" i]'
        );
        const nearComposer = nearComposerY && nearComposerX && inPrimaryPanel;
        const active =
          String(el.getAttribute?.('aria-pressed') || '').toLowerCase() === 'true' ||
          String(el.getAttribute?.('aria-selected') || '').toLowerCase() === 'true' ||
          String(el.getAttribute?.('data-state') || '').toLowerCase() === 'active' ||
          /\\b(active|selected|current)\\b/.test(String(el.className || '').toLowerCase());
        return { el, combined, active, wordCount, nearComposer };
      })
      .filter(entry => {
        if (!hasTargetWord(entry.combined)) return false;
        if (!entry.nearComposer) return false;
        if (entry.combined.length > 36) return false;
        if (entry.wordCount > 5) return false;
        if (/\\b(share|download|copy|voice|history|settings|help)\\b/.test(entry.combined)) {
          return false;
        }
        if (/\\b(prompt|image-viewer|edited the image)\\b/.test(entry.combined)) return false;
        return true;
      });

    if (controls.length === 0) {
      return { found: false };
    }
    const alreadyActive = controls.find(entry => entry.active);
    if (alreadyActive) {
      return { found: true, active: true, label: alreadyActive.combined };
    }
    const candidate = controls[0];
    const rect = candidate.el.getBoundingClientRect();
    return {
      found: true,
      active: false,
      label: candidate.combined,
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      w: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
      h: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0)
    };
  })()`;

  const located = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: script,
      timeout: 5000,
    },
    `${reasonPrefix}: locate grok ${imagineType} mode`,
    18_000
  ).catch(() => ({}));
  const payload = located?.returnValue ?? located?.result ?? located;
  if (!payload?.found || payload?.active === true) return;
  if (typeof payload?.x !== 'number' || typeof payload?.y !== 'number') return;

  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: payload.x,
      y: payload.y,
      ...(typeof payload?.w === 'number' ? { screenshotWidth: payload.w } : {}),
      ...(typeof payload?.h === 'number' ? { screenshotHeight: payload.h } : {}),
      clickType: 'left',
    },
    `${reasonPrefix}: select grok ${imagineType} mode`,
    20_000
  ).catch(() => null);
  await runtime.sleep(400);
};

const extractGrokMediaUrls = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<string[]> => {
  const result = await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const urls = [
          ...Array.from(document.querySelectorAll('img')).map(el => el.currentSrc || el.src || ''),
          ...Array.from(document.querySelectorAll('video')).map(el => el.currentSrc || el.src || ''),
          ...Array.from(document.querySelectorAll('a[href]')).map(el => el.href || '')
        ].filter(Boolean);
        return { urls: Array.from(new Set(urls)) };
      })()`,
      timeout: 7000,
    },
    `${reasonPrefix}: extract grok media urls`,
    20_000
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return Array.isArray(payload?.urls)
    ? payload.urls
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
};

const waitForGrokImagineResult = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string,
  imagineType: GrokImagineType,
  baselineUrls: Set<string>,
  timeoutMs = 120_000
): Promise<{ response: string; urls: string[] }> => {
  const isDesiredUrlForImagine = (
    rawUrl: string,
    tag: string | undefined,
    type: GrokImagineType
  ): boolean => {
    const lowerUrl = rawUrl.toLowerCase();
    if (!rawUrl || lowerUrl.includes('_thumbnail')) return false;
    if (hasIntermediateMediaMarker(rawUrl)) return false;
    if (type === 'video') {
      if (lowerUrl.includes('/share-videos/')) return true;
      if (tag === 'video') return true;
      return lowerUrl.includes('.mp4') || lowerUrl.includes('.mov') || lowerUrl.includes('.webm');
    }
    if (lowerUrl.includes('/share-videos/')) return false;
    if (tag === 'img') return true;
    return (
      lowerUrl.includes('.png') ||
      lowerUrl.includes('.jpg') ||
      lowerUrl.includes('.jpeg') ||
      lowerUrl.includes('.webp')
    );
  };

  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  const inProgressWindowDeadline = Date.now() + 30_000;
  let generationSeenInProgress = false;
  let generationCompletedAt = 0;
  let lastDesiredUrl = '';
  let lastStatusText = '';
  let desiredSignature = '';
  let desiredChangedAt = 0;
  const desiredStableMs = imagineType === 'video' ? 5_500 : 4_000;
  const postCompleteSettleMs = imagineType === 'video' ? 9_000 : 4_500;

  const script = `(() => {
    const preferVideo = ${imagineType === 'video' ? 'true' : 'false'};
    const scoreEl = (el) => {
      try {
        const r = el.getBoundingClientRect();
        return Math.max(0, r.width) * Math.max(0, r.height);
      } catch {
        return 0;
      }
    };
    const videos = Array.from(document.querySelectorAll('video'))
      .map(v => ({ url: v.currentSrc || v.src || '', score: scoreEl(v), tag: 'video' }))
      .filter(x => x.url && !x.url.startsWith('blob:') && !x.url.startsWith('data:'));
    const images = Array.from(document.querySelectorAll('img'))
      .map(img => ({ url: img.currentSrc || img.src || '', score: scoreEl(img), tag: 'img' }))
      .filter(x => x.url && !x.url.startsWith('data:'))
      .filter(x => x.score >= 100 * 100);
    const links = Array.from(document.querySelectorAll('a[href]'))
      .map(a => ({ url: a.href || '', text: (a.textContent || '').trim().toLowerCase(), score: scoreEl(a), tag: 'a' }))
      .filter(x => x.url && (
        x.url.includes('.mp4') ||
        x.url.includes('.mov') ||
        x.url.includes('.webm') ||
        x.url.includes('/share-videos/') ||
        x.url.includes('/share-images/') ||
        x.text.includes('download')
      ));
    const candidates = [];
    if (preferVideo) candidates.push(...videos, ...links, ...images);
    else candidates.push(...images, ...videos, ...links);
    const unique = [];
    const seen = new Set();
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const candidate = candidates[index];
      const normalized = String(candidate.url || '').trim();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      unique.push({ url: normalized, tag: candidate.tag || '' });
      if (unique.length >= 12) break;
    }
    const best = unique[0] || null;

    const isVisible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.hidden) return false;
      const style = window.getComputedStyle(el);
      if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
      return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    };
    const loadingNodes = Array.from(
      document.querySelectorAll('[aria-busy="true"], [role="progressbar"], [data-testid*="loading" i], [class*="loading" i], [class*="spinner" i]')
    ).filter(isVisible);
    const stopButtons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(el => {
      if (!(el instanceof HTMLElement) || !isVisible(el)) return false;
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent ||
        ''
      ).trim();
      if (!label) return false;
      if (!/\\bstop(\\s+generating)?\\b/i.test(label)) return false;
      return el.getAttribute('aria-disabled') !== 'true';
    });
    const cancelButtons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(el => {
      if (!(el instanceof HTMLElement) || !isVisible(el)) return false;
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent ||
        ''
      ).trim();
      if (!label) return false;
      if (!/\\bcancel(\\s+(video|image|generation|render))?\\b/i.test(label)) return false;
      return el.getAttribute('aria-disabled') !== 'true';
    });
    const statusRoot = document.querySelector('main') || document.querySelector('[aria-live]') || document.body;
    const statusText = ((statusRoot?.textContent || '').trim() || '').slice(0, 2000);
    const lower = statusText.toLowerCase();
    const generationActiveText = /\\b(generating|rendering|creating|processing|working|preparing)\\b/i.test(
      lower
    );
    const generationProgressText = /\\bgenerating\\s*\\d{1,3}%\\b/i.test(lower);

    return {
      found: Boolean(best && best.url),
      url: best?.url || '',
      tag: best?.tag || '',
      statusText,
      inProgress:
        loadingNodes.length > 0 ||
        stopButtons.length > 0 ||
        cancelButtons.length > 0 ||
        generationActiveText ||
        generationProgressText,
      candidates: unique,
    };
  })()`;

  await browserCall(
    runtime,
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        if (window.__aglitWebSdkImagineObs) return { injected: true };
        const seen = new Set();
        const add = (raw) => {
          const value = String(raw || '').trim();
          if (!value) return;
          if (value.startsWith('data:') || value.startsWith('blob:')) return;
          if (!/^https?:/i.test(value)) return;
          seen.add(value);
        };
        const scanNode = (node) => {
          if (!(node instanceof Element)) return;
          if (node instanceof HTMLImageElement) add(node.currentSrc || node.src || '');
          if (node instanceof HTMLVideoElement) add(node.currentSrc || node.src || '');
          for (const img of Array.from(node.querySelectorAll('img'))) {
            add(img.currentSrc || img.src || '');
          }
          for (const video of Array.from(node.querySelectorAll('video'))) {
            add(video.currentSrc || video.src || '');
          }
        };
        window.__aglitWebSdkImagineUrls = seen;
        window.__aglitWebSdkImagineObs = new MutationObserver(mutations => {
          for (const mutation of mutations) {
            for (const node of Array.from(mutation.addedNodes || [])) {
              scanNode(node);
            }
            if (mutation.type === 'attributes' && mutation.target instanceof HTMLImageElement) {
              add(mutation.target.currentSrc || mutation.target.src || '');
            }
            if (mutation.type === 'attributes' && mutation.target instanceof HTMLVideoElement) {
              add(mutation.target.currentSrc || mutation.target.src || '');
            }
          }
        });
        window.__aglitWebSdkImagineObs.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['src'],
        });
        scanNode(document.body);
        return { injected: true };
      })()`,
      timeout: 8000,
    },
    `${reasonPrefix}: inject grok media observer`,
    20_000
  ).catch(() => null);

  try {
    let iteration = 0;
    const readObserverUrls = async (): Promise<string[]> => {
      const observerState = await browserCall(
        runtime,
        'execute_javascript',
        {
          ...toTargetArgs(target),
          code: `(() => ({ urls: Array.from(window.__aglitWebSdkImagineUrls || []) }))()`,
          timeout: 4000,
        },
        `${reasonPrefix}: read grok media observer`,
        12_000
      ).catch(error => {
        const message = error instanceof Error ? error.message : String(error || '');
        logWebSdkContention({
          phase: 'waitForGrokImagineResult:readObserverUrls',
          reasonPrefix,
          target,
          message,
          context: `imagineType=${imagineType}`,
        });
        if (isTabBusyBrowserError(message) || isTransientBrowserTransportError(message)) {
          return {};
        }
        return {};
      });
      const observerPayload = observerState?.returnValue ?? observerState?.result ?? observerState;
      return Array.isArray(observerPayload?.urls)
        ? observerPayload.urls
            .map((entry: unknown) => toNonEmptyString(entry))
            .filter((entry: string | undefined): entry is string => Boolean(entry))
        : [];
    };

    while (Date.now() < deadline) {
      iteration += 1;
      const statusResult = await browserCall(
        runtime,
        'execute_javascript',
        {
          ...toTargetArgs(target),
          code: script,
          timeout: 8_000,
        },
        `${reasonPrefix}: check grok imagine status`,
        20_000
      ).catch(error => {
        const message = error instanceof Error ? error.message : String(error || '');
        logWebSdkContention({
          phase: 'waitForGrokImagineResult:checkStatus',
          reasonPrefix,
          target,
          message,
          context: `imagineType=${imagineType} iteration=${iteration}`,
        });
        if (isTabBusyBrowserError(message) || isTransientBrowserTransportError(message)) {
          return {};
        }
        return {};
      });
      const payload = statusResult?.returnValue ?? statusResult?.result ?? statusResult;
      const candidates = Array.isArray(payload?.candidates)
        ? payload.candidates
            .map((entry: unknown) => {
              if (!entry || typeof entry !== 'object') return null;
              const record = entry as Record<string, unknown>;
              const url = toNonEmptyString(record.url);
              const tag = toNonEmptyString(record.tag);
              return url ? { url, tag } : null;
            })
            .filter(
              (
                entry: { url: string; tag?: string } | null
              ): entry is { url: string; tag?: string } => entry !== null
            )
        : [];
      const inProgress = payload?.inProgress === true;
      const statusText = toNonEmptyString(payload?.statusText) || '';
      if (statusText) lastStatusText = statusText;
      if (inProgress) {
        generationSeenInProgress = true;
        generationCompletedAt = 0;
      } else if (generationSeenInProgress && generationCompletedAt === 0) {
        generationCompletedAt = Date.now();
      }

      const canAccept = generationSeenInProgress || Date.now() > inProgressWindowDeadline;

      if (canAccept && !inProgress) {
        const observerUrls = await readObserverUrls();
        const desired = Array.from(
          new Set(
            [
              ...observerUrls.map(url => ({ url, tag: undefined as string | undefined })),
              ...candidates,
            ]
              .filter(entry => !baselineUrls.has(entry.url))
              .filter(entry => isDesiredUrlForImagine(entry.url, entry.tag, imagineType))
              .map(entry => entry.url)
          )
        );
        const bestDesired = pickBestGrokMediaUrls(desired, imagineType)[0];
        if (bestDesired) {
          const now = Date.now();
          if (bestDesired !== desiredSignature) {
            desiredSignature = bestDesired;
            desiredChangedAt = now;
          }
          const settledAfterCompletion =
            !generationSeenInProgress ||
            generationCompletedAt === 0 ||
            now - generationCompletedAt >= postCompleteSettleMs;
          if (
            settledAfterCompletion &&
            desiredChangedAt > 0 &&
            now - desiredChangedAt >= desiredStableMs
          ) {
            lastDesiredUrl = bestDesired;
            return { response: lastStatusText, urls: [bestDesired] };
          }
        }
      }

      if (iteration % 4 === 0) {
        const observerUrls = await readObserverUrls();
        for (const freshUrl of observerUrls) {
          if (baselineUrls.has(freshUrl)) continue;
          if (!isDesiredUrlForImagine(freshUrl, undefined, imagineType)) continue;
          lastDesiredUrl = freshUrl;
          break;
        }
      }

      await runtime.sleep(1_200);
    }
  } finally {
    await browserCall(
      runtime,
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: `(() => {
          try {
            if (window.__aglitWebSdkImagineObs) {
              window.__aglitWebSdkImagineObs.disconnect();
            }
          } catch {}
          try { delete window.__aglitWebSdkImagineObs; } catch {}
          try { delete window.__aglitWebSdkImagineUrls; } catch {}
          return { cleaned: true };
        })()`,
        timeout: 4000,
      },
      `${reasonPrefix}: cleanup grok media observer`,
      12_000
    ).catch(error => {
      const message = error instanceof Error ? error.message : String(error || '');
      logWebSdkContention({
        phase: 'waitForGrokImagineResult:cleanupObserver',
        reasonPrefix,
        target,
        message,
        context: `imagineType=${imagineType}`,
      });
      return null;
    });
  }

  return {
    response: lastStatusText,
    urls: lastDesiredUrl ? [lastDesiredUrl] : [],
  };
};

const runCheckLogin = async (
  runtime: RuntimeFns,
  target: Target,
  composerSelectors: string[],
  reasonPrefix: string,
  recoverUrl?: string
): Promise<{ response: string; loggedIn: boolean; adminBlocked: boolean }> => {
  const script = `(() => {
    const composerSelectors = ${JSON.stringify(composerSelectors)};
    const hasVisibleComposer = composerSelectors.some((selector) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    });
    const text = String(document.body?.innerText || '').toLowerCase();
    const hasLoginCue = /log in|login|sign in|continue with google/.test(text);
    const adminBlocked = /contact your admin|ask your admin|admin consent|administrator approval|app is blocked|not authorized by your organization|approval required by your organization|workspace admin/i.test(text);
    const loginByUrl = /(signin|login|auth|accounts\\.google\\.com)/i.test(location.href);
    const loggedIn = !adminBlocked && (hasVisibleComposer || (!loginByUrl && !hasLoginCue));
    return { loggedIn, hasVisibleComposer, hasLoginCue, loginByUrl, adminBlocked, url: location.href, title: document.title };
  })()`;
  const isRetryableBrowserError = (message: string): boolean =>
    /native extension connection closed|native messaging timeout|executeScript.*timed out|restricted url|cannot execute script on a restricted url|local sdk ipc timeout|local sdk ipc connection closed|action\s+"?execute_javascript"?\s+is not allowed/i.test(
      message
    );

  const attemptProbe = async (): Promise<any> =>
    await browserCall(
      runtime,
      'execute_javascript',
      { ...toTargetArgs(target), code: script, timeout: 1200 },
      `${reasonPrefix}: check login`,
      6_000
    );

  let result: any = {};
  try {
    result = await attemptProbe();
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error || '');
    const message = stripToolExecutionIdMarkers(rawMessage);
    const restrictedUrlError = /restricted url|cannot execute script on a restricted url/i.test(
      rawMessage
    );
    const executeJsNotAllowed = isExecuteJavascriptNotAllowedError(rawMessage);

    if (restrictedUrlError && recoverUrl) {
      await browserCall(
        runtime,
        'navigate',
        {
          ...toTargetArgs(target),
          url: recoverUrl,
          openInBackground: true,
          background: true,
          active: false,
        },
        `${reasonPrefix}: recover from restricted url`,
        30_000
      ).catch(() => null);
      await waitForNavigatedHttpUrl(runtime, target, reasonPrefix, 10_000).catch(() => undefined);
      await runtime.sleep(500);
      try {
        result = await attemptProbe();
      } catch (retryError) {
        const retryRaw =
          retryError instanceof Error ? retryError.message : String(retryError || '');
        const retryMessage = stripToolExecutionIdMarkers(retryRaw);
        if (isRetryableBrowserError(retryRaw)) {
          return {
            response: `Login state unavailable (${retryMessage || 'transient browser error'}).`,
            loggedIn: false,
            adminBlocked: false,
          };
        }
        return {
          response: `Login required (${retryMessage || 'unknown error'})`,
          loggedIn: false,
          adminBlocked: false,
        };
      }
    } else if (executeJsNotAllowed || isRetryableBrowserError(rawMessage)) {
      return {
        response: `Login state unavailable (${message || 'transient browser error'}).`,
        loggedIn: false,
        adminBlocked: false,
      };
    } else {
      return {
        response: `Login required (${message || 'unknown error'})`,
        loggedIn: false,
        adminBlocked: false,
      };
    }
  }
  const payload = result?.returnValue ?? result?.result ?? result;
  const loggedIn = payload?.loggedIn === true;
  const adminBlocked = payload?.adminBlocked === true;
  const url = toNonEmptyString(payload?.url) || '';
  return {
    response: loggedIn
      ? `Looks logged in (${url})`
      : adminBlocked
        ? `Login blocked by admin policy (${url})`
        : `Login required (${url})`,
    loggedIn,
    adminBlocked,
  };
};

const waitForCondition = async <T>(
  runtime: RuntimeFns,
  timeoutMs: number,
  intervalMs: number,
  check: () => Promise<T | null | undefined>
): Promise<T | null> => {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    const value = await check();
    if (value) {
      return value;
    }
    await runtime.sleep(intervalMs);
  }
  return null;
};

const runListGoogleAccounts = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<string> => {
  const script = `(() => {
    const emails = new Set();
    const candidates = Array.from(document.querySelectorAll('[data-identifier], [data-email], [aria-label], div, span'));
    for (const el of candidates) {
      const text = String(el.getAttribute?.('data-identifier') || el.getAttribute?.('data-email') || el.getAttribute?.('aria-label') || el.textContent || '');
      const match = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/ig);
      if (match) {
        for (const email of match) emails.add(email);
      }
    }
    return { emails: Array.from(emails) };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 5000 },
    `${reasonPrefix}: list Google accounts`
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  const emails = Array.isArray(payload?.emails)
    ? payload.emails
        .map((entry: unknown) => toNonEmptyString(entry))
        .filter((entry: string | undefined): entry is string => Boolean(entry))
    : [];
  if (emails.length === 0) return 'No Google accounts detected on page.';
  return `Google accounts: ${emails.join(', ')}`;
};

type LocatedControl = {
  found: boolean;
  x?: number;
  y?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  label?: string | null;
  email?: string | null;
};

const locateLoginControl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<LocatedControl> => {
  const script = `(() => {
    const lower = (s) => String(s || '').toLowerCase();
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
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

    const score = (combined, tag) => {
      let value = 0;
      if (combined === 'log in' || combined === 'login' || combined === 'sign in') value += 80;
      if (combined.includes(' log in') || combined.includes(' login') || combined.includes(' sign in')) value += 24;
      if (combined.includes('continue')) value += 10;
      if (tag === 'button') value += 8;
      return value;
    };

    const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
      .filter((el) => isVisible(el) && isLikelyClickable(el))
      .map((el) => {
        const text = normalize(el.textContent || '');
        const aria = normalize(el.getAttribute?.('aria-label') || '');
        const title = normalize(el.getAttribute?.('title') || '');
        const valueText = normalize(el.getAttribute?.('value') || '');
        const combined = lower([text, aria, title, valueText].join(' '));
        const matches =
          combined === 'log in' ||
          combined === 'login' ||
          combined === 'sign in' ||
          combined.includes(' log in') ||
          combined.includes(' login') ||
          combined.includes(' sign in');
        if (!matches) return null;
        const rect = el.getBoundingClientRect();
        return {
          el,
          label: text || aria || title || null,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
          viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
          score: score(combined, lower(el.tagName || '')),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const pick = candidates[0];
    if (!pick) return { found: false };
    return {
      found: true,
      x: pick.x,
      y: pick.y,
      viewportWidth: pick.viewportWidth,
      viewportHeight: pick.viewportHeight,
      label: pick.label,
    };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 2500 },
    `${reasonPrefix}: locate login button`,
    1800
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return payload && typeof payload === 'object' ? (payload as LocatedControl) : { found: false };
};

const locateContinueWithGoogleControl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<LocatedControl> => {
  const script = `(() => {
    const lower = (s) => String(s || '').toLowerCase();
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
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
    const score = (combined, tag) => {
      let value = 0;
      if (combined.includes('continue with google')) value += 90;
      if (combined.includes('google')) value += 36;
      if (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in')) value += 24;
      if (tag === 'button') value += 8;
      return value;
    };

    const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
      .filter((el) => isVisible(el) && isLikelyClickable(el))
      .map((el) => {
        const text = normalize(el.textContent || '');
        const aria = normalize(el.getAttribute?.('aria-label') || '');
        const title = normalize(el.getAttribute?.('title') || '');
        const valueText = normalize(el.getAttribute?.('value') || '');
        const combined = lower([text, aria, title, valueText].join(' '));
        const matches =
          combined.includes('google') &&
          (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'));
        if (!matches) return null;
        const rect = el.getBoundingClientRect();
        return {
          label: text || aria || title || null,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
          viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
          score: score(combined, lower(el.tagName || '')),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);

    const pick = candidates[0];
    if (!pick) return { found: false };
    return {
      found: true,
      x: pick.x,
      y: pick.y,
      viewportWidth: pick.viewportWidth,
      viewportHeight: pick.viewportHeight,
      label: pick.label,
    };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 2500 },
    `${reasonPrefix}: locate continue with Google`,
    1800
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return payload && typeof payload === 'object' ? (payload as LocatedControl) : { found: false };
};

const locateFirstGoogleAccountControl = async (
  runtime: RuntimeFns,
  target: Target,
  reasonPrefix: string
): Promise<LocatedControl> => {
  const script = `(() => {
    const emailRegex = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}/i;
    const normalize = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      } catch {
        return true;
      }
    };
    const candidates = Array.from(document.querySelectorAll('[data-identifier],[data-email],[aria-label],[role="link"],a,button,div,li,span'))
      .filter(isVisible);
    for (const el of candidates) {
      const text = normalize(
        el.getAttribute?.('data-identifier') ||
          el.getAttribute?.('data-email') ||
          el.getAttribute?.('aria-label') ||
          el.textContent ||
          ''
      );
      const match = text.match(emailRegex);
      if (!match) continue;
      const rect = el.getBoundingClientRect();
      return {
        found: true,
        email: match[0],
        label: text || match[0],
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
        viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
        viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
      };
    }
    return { found: false };
  })()`;
  const result = await browserCall(
    runtime,
    'execute_javascript',
    { ...toTargetArgs(target), code: script, timeout: 2500 },
    `${reasonPrefix}: locate first Google account`,
    1800
  ).catch(() => ({}));
  const payload = result?.returnValue ?? result?.result ?? result;
  return payload && typeof payload === 'object' ? (payload as LocatedControl) : { found: false };
};

const clickLocatedControl = async (
  runtime: RuntimeFns,
  target: Target,
  located: LocatedControl,
  reasonPrefix: string
): Promise<boolean> => {
  if (!located.found || typeof located.x !== 'number' || typeof located.y !== 'number') {
    return false;
  }
  await browserCall(
    runtime,
    'click',
    {
      ...toTargetArgs(target),
      x: located.x,
      y: located.y,
      ...(typeof located.viewportWidth === 'number'
        ? { screenshotWidth: located.viewportWidth }
        : {}),
      ...(typeof located.viewportHeight === 'number'
        ? { screenshotHeight: located.viewportHeight }
        : {}),
      clickType: 'left',
    },
    reasonPrefix,
    5000
  ).catch(() => null);
  return true;
};

const loginWithGoogleFirstEmail = async (
  runtime: RuntimeFns,
  target: Target,
  config: WebSdkToolConfig,
  reasonPrefix: string
): Promise<{ response: string; error?: string }> => {
  const opened = await ensureTab(runtime, target, config.baseUrl, reasonPrefix);
  target.tabId = opened.tabId;
  target.windowId = opened.windowId;
  target.appId = opened.appId;
  await waitForNavigatedHttpUrl(runtime, target, reasonPrefix, 10_000).catch(() => undefined);
  const initialLogin = await runCheckLogin(
    runtime,
    target,
    config.composerSelectors,
    reasonPrefix,
    config.baseUrl
  );
  if (initialLogin.loggedIn) {
    return { response: initialLogin.response };
  }

  let chosenEmail = '';
  const loginControl = await locateLoginControl(runtime, target, reasonPrefix);
  if (loginControl.found) {
    await clickLocatedControl(runtime, target, loginControl, `${reasonPrefix}: click login button`);
  }
  const firstStage = await waitForCondition(
    runtime,
    10000,
    300,
    async (): Promise<
      | { kind: 'logged_in' }
      | { kind: 'google_button'; control: LocatedControl }
      | { kind: 'google_account'; control: LocatedControl }
      | null
    > => {
      const login = await runCheckLogin(
        runtime,
        target,
        config.composerSelectors,
        reasonPrefix,
        config.baseUrl
      );
      if (login.loggedIn) return { kind: 'logged_in' };

      const account = await locateFirstGoogleAccountControl(runtime, target, reasonPrefix);
      if (account.found) return { kind: 'google_account', control: account };

      const google = await locateContinueWithGoogleControl(runtime, target, reasonPrefix);
      if (google.found) return { kind: 'google_button', control: google };
      return null;
    }
  );

  if (firstStage?.kind === 'logged_in') {
    return { response: 'Looks logged in.' };
  }

  if (firstStage?.kind === 'google_button') {
    await clickLocatedControl(
      runtime,
      target,
      firstStage.control,
      `${reasonPrefix}: click continue with Google`
    );
  }

  const accountStage =
    firstStage?.kind === 'google_account'
      ? firstStage
      : await waitForCondition(
          runtime,
          10000,
          300,
          async (): Promise<
            { kind: 'logged_in' } | { kind: 'google_account'; control: LocatedControl } | null
          > => {
            const login = await runCheckLogin(
              runtime,
              target,
              config.composerSelectors,
              reasonPrefix,
              config.baseUrl
            );
            if (login.loggedIn) return { kind: 'logged_in' };
            const account = await locateFirstGoogleAccountControl(runtime, target, reasonPrefix);
            if (account.found) return { kind: 'google_account', control: account };
            return null;
          }
        );

  if (accountStage?.kind === 'logged_in') {
    return { response: 'Looks logged in.' };
  }

  if (accountStage?.kind === 'google_account') {
    chosenEmail = toNonEmptyString(accountStage.control.email) || '';
    await clickLocatedControl(
      runtime,
      target,
      accountStage.control,
      `${reasonPrefix}: click first Google account`
    );
  }

  const loginResult = await waitForCondition(runtime, 12000, 400, async () => {
    const state = await runCheckLogin(
      runtime,
      target,
      config.composerSelectors,
      reasonPrefix,
      config.baseUrl
    );
    return state.loggedIn ? state : null;
  });
  if (!loginResult) {
    const latest = await runCheckLogin(
      runtime,
      target,
      config.composerSelectors,
      reasonPrefix,
      config.baseUrl
    );
    return {
      response:
        latest.response ||
        'Login required. Click the provider login button, then Continue with Google, then select the first account.',
      error: 'not_logged_in',
    };
  }
  return { response: `Logged in with Google account: ${chosenEmail || 'first account'}` };
};

const normalizeActionAlias = (
  action: string
): { normalizedAction: string; forcedImagineType?: GrokImagineType } => {
  if (action === 'generate_video') {
    return { normalizedAction: 'imagine', forcedImagineType: 'video' };
  }
  if (action === 'generate_image') {
    return { normalizedAction: 'imagine', forcedImagineType: 'image' };
  }
  if (action === 'ask' || action === 'submit_prompt') {
    return { normalizedAction: 'send_message' };
  }
  return { normalizedAction: action };
};

const shouldRouteGrokSendMessageToImagine = (
  input: Record<string, unknown>,
  prompt: string,
  fileAssetPaths: string[]
): boolean => {
  if (fileAssetPaths.length > 0) return true;
  if (/^\/imagine\b/i.test(prompt)) return true;
  if (normalizeGrokImagineTypeHint(input.imagineType)) return true;
  if (normalizeGrokImagineTypeHint(input.mediaType)) return true;
  if (normalizeGrokImagineTypeHint(input.outputType)) return true;
  return looksLikeMediaPrompt(prompt);
};

export const runWebSdkAction = async (
  context: WebSdkActionContext,
  runtime: RuntimeFns,
  config: WebSdkToolConfig
): Promise<WebSdkActionResult> => {
  const prompt = parsePromptFromInput(context.input);
  const fileAssetPaths = parseFileAssetPathsFromInput(context.input, config.fileInputKeys);
  const actionAlias = normalizeActionAlias(context.action);
  let action = actionAlias.normalizedAction;
  if (
    config.appId === 'grok' &&
    action === 'send_message' &&
    shouldRouteGrokSendMessageToImagine(context.input, prompt, fileAssetPaths)
  ) {
    action = 'imagine';
  }
  const grokImagineType =
    config.appId === 'grok'
      ? resolveGrokImagineType(context.input, prompt, actionAlias.forcedImagineType)
      : 'image';
  const generationTimeoutMs =
    config.appId === 'suno'
      ? (parseTimeoutMs(context.input.generationTimeoutMs, { min: 5_000, max: 900_000 }) ?? 240_000)
      : resolveGenerationTimeoutMs(context.input, grokImagineType);
  const downloadResultTimeoutMs =
    config.appId === 'suno'
      ? (parseTimeoutMs(context.input.downloadResultTimeoutMs, { min: 5_000, max: 900_000 }) ??
        Math.max(120_000, Math.min(generationTimeoutMs, 300_000)))
      : resolveDownloadResultTimeoutMs(context.input, generationTimeoutMs, grokImagineType);
  const chatgptReadyWaitTimeoutMs =
    config.appId === 'chatgpt'
      ? resolveChatgptReadyWaitTimeoutMs(context.input, generationTimeoutMs)
      : generationTimeoutMs;
  const downloadResultEnabled = resolveDownloadResultEnabled(context.input);
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  // Contract: tabId is the only reusable browser target.
  // If tabId is omitted, always open a fresh tab and never reuse/inherit a window target.
  if (target.tabId === undefined) {
    target.windowId = undefined;
  }
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const grokImagineUrl = config.appId === 'grok' ? resolveGrokImagineUrl(config) : undefined;
  const initialPageUrl =
    config.appId === 'grok' && action === 'imagine' && grokImagineUrl
      ? grokImagineUrl
      : config.baseUrl;

  const openUrl = async (url: string): Promise<void> => {
    target = await ensureTab(runtime, target, url, reasonPrefix);
  };

  if (action === 'open') {
    await openUrl(config.baseUrl);
    return {
      response: `Opened ${config.baseUrl}`,
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'new_chat') {
    await openUrl(config.newChatUrl || config.baseUrl);
    return {
      response: 'Opened new chat',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'open_settings') {
    await openUrl(config.settingsUrl || config.baseUrl);
    return {
      response: 'Opened settings',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'login_with_google') {
    const login = await loginWithGoogleFirstEmail(runtime, target, config, reasonPrefix);
    return {
      response: login.response,
      attachments: [],
      ...(login.error ? { error: login.error } : {}),
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'google_login_assist') {
    const login = await loginWithGoogleFirstEmail(runtime, target, config, reasonPrefix);
    return {
      response: login.response,
      attachments: [],
      ...(login.error ? { error: login.error } : {}),
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'sign_in_assist') {
    await openUrl(config.signInUrl || config.baseUrl);
    const profile = resolveAuthCxProfile(config);
    const browserFallbackHint = buildBrowserFallbackHint(target);
    return {
      response: `Opened ${profile.label} sign-in page.`,
      attachments: [],
      needsUserAction: true,
      reason: 'oauth_required',
      ready: false,
      browserFallbackHint,
      nextStepHint: `Complete sign-in, then continue from the same tab. ${browserFallbackHint}`,
      ...targetToOutput(target, config.appId),
    };
  }
  if (action === 'list_google_accounts') {
    await openUrl(config.googleAccountChooserUrl || config.baseUrl);
    const response = await runListGoogleAccounts(runtime, target, reasonPrefix);
    return { response, attachments: [], ...targetToOutput(target, config.appId) };
  }

  if (target.tabId === undefined) {
    await openUrl(initialPageUrl);
  } else {
    if (config.appId === 'grok' && action === 'imagine') {
      target = await ensureTab(runtime, target, initialPageUrl, reasonPrefix);
    } else {
      target = await ensureTargetTabAvailable(runtime, target, initialPageUrl, reasonPrefix);
    }
  }

  if (action === 'check_login') {
    const login = await runCheckLogin(
      runtime,
      target,
      config.composerSelectors,
      reasonPrefix,
      initialPageUrl
    );
    const browserFallbackHint = buildBrowserFallbackHint(target);
    return {
      response: login.response,
      attachments: [],
      ...(login.loggedIn
        ? {}
        : {
            error: login.adminBlocked ? 'admin_approval_required' : 'not_logged_in',
            needsUserAction: true,
            reason: login.adminBlocked ? 'admin_action_required' : 'oauth_required',
            ready: false,
            browserFallbackHint,
            nextStepHint: login.adminBlocked
              ? `${resolveAuthCxProfile(config).adminHint} ${browserFallbackHint}`
              : `Complete sign-in in the same tab, then retry. ${browserFallbackHint}`,
          }),
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'search_conversations' || action === 'search_songs' || action === 'list_songs') {
    const searchText = prompt || '';
    const script = `(() => {
      const needle = ${JSON.stringify(searchText.toLowerCase())};
      const links = Array.from(document.querySelectorAll('a[href], button, [role=\"button\"]'))
        .map(el => ({
          text: String(el.textContent || '').replace(/\\s+/g, ' ').trim(),
          href: String(el.getAttribute?.('href') || ''),
        }))
        .filter(entry => entry.text.length > 0);
      const matches = needle
        ? links.filter(entry => entry.text.toLowerCase().includes(needle))
        : links.slice(0, 10);
      return { total: matches.length, preview: matches.slice(0, 10) };
    })()`;
    const found = await browserCall(
      runtime,
      'execute_javascript',
      { ...toTargetArgs(target), code: script, timeout: 6000 },
      `${reasonPrefix}: search`
    ).catch(() => ({}));
    const payload = found?.returnValue ?? found?.result ?? found;
    const total = Number(payload?.total || 0);
    return {
      response: `Found ${Number.isFinite(total) ? total : 0} matches`,
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }

  if (config.uploadOnlyActions.includes(action)) {
    const attached = await uploadFiles(
      runtime,
      target,
      fileAssetPaths,
      config.uploadSelector || 'input[type="file"]',
      reasonPrefix,
      {
        composerSelectors: config.composerSelectors,
        uploadCandidateSelectors: config.uploadCandidateSelectors,
        uploadActivatorSelectors: config.uploadActivatorSelectors,
      }
    );
    return {
      response:
        attached.length > 0
          ? `Uploaded ${attached.length} file(s).`
          : 'No file uploaded (missing fileAssetPaths or upload control unavailable).',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }

  if (config.sendActions.includes(action) || action === 'send_message') {
    if (config.appId === 'chatgpt' && action === 'send_message' && fileAssetPaths.length > 0) {
      // ChatGPT image-edit flows are significantly more reliable when starting from a fresh
      // composer surface in the same tab before upload + prompt submit.
      await openUrl(config.baseUrl);
      await runtime.sleep(600);
    }

    const login = await runCheckLogin(
      runtime,
      target,
      config.composerSelectors,
      reasonPrefix,
      grokImagineUrl || config.baseUrl
    );
    const browserJsAllowed = !isExecuteJavascriptNotAllowedError(login.response || '');
    const likelyLoggedOut =
      !login.loggedIn && (login.adminBlocked || /login required/i.test(login.response));
    if (likelyLoggedOut && !prompt && fileAssetPaths.length === 0) {
      await openUrl(resolveAuthCxProfile(config).loginUrl || config.signInUrl || config.baseUrl);
      return buildAuthRequiredResult(config, target, login.response, login.adminBlocked);
    }

    const shouldDownload =
      config.mediaActions.includes(action) ||
      (action === 'send_message' && (fileAssetPaths.length > 0 || looksLikeMediaPrompt(prompt)));
    const chatgptDownloadMode = shouldDownload && config.appId === 'chatgpt';
    const grokMediaIntent =
      action === 'imagine' ||
      fileAssetPaths.length > 0 ||
      /^\/imagine\b/i.test(prompt) ||
      Boolean(normalizeGrokImagineTypeHint(context.input.imagineType)) ||
      /\b(imagine|video|image|photo|picture|render|generate|animate|animation|clip)\b/i.test(
        prompt
      );
    const grokDownloadMode = shouldDownload && config.appId === 'grok' && grokMediaIntent;
    const chatgptBaselineUrls = new Set<string>();
    const grokBaselineUrls = new Set<string>();
    const geminiBaselineUrls = new Set<string>();
    const sunoBaselineUrls = new Set<string>();
    if (chatgptDownloadMode && browserJsAllowed) {
      await ensureChatgptImagesMode(runtime, target, reasonPrefix).catch(() => null);
      const baselineState = await extractChatgptMediaState(runtime, target, reasonPrefix).catch(
        () => ({
          response: '',
          urls: [],
          candidate: undefined,
          generationActive: false,
          assistantPending: false,
        })
      );
      for (const url of baselineState.urls) {
        chatgptBaselineUrls.add(url);
      }
      if (baselineState.candidate?.src) {
        chatgptBaselineUrls.add(baselineState.candidate.src);
      }
      if (baselineState.candidate?.href) {
        chatgptBaselineUrls.add(baselineState.candidate.href);
      }
    }
    if (grokDownloadMode && browserJsAllowed) {
      const baselineUrls = await extractGrokMediaUrls(runtime, target, reasonPrefix).catch(
        () => []
      );
      for (const url of baselineUrls) {
        grokBaselineUrls.add(url);
      }
    }
    if (shouldDownload && config.appId === 'gemini' && browserJsAllowed) {
      const baseline = await extractResponseAndUrls(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix
      ).catch(() => ({ response: '', urls: [] }));
      for (const url of baseline.urls) {
        geminiBaselineUrls.add(url);
      }
    }
    if (shouldDownload && config.appId === 'suno') {
      const baseline = browserJsAllowed
        ? await extractSunoResponseAndUrls(
            runtime,
            target,
            config.responseSelectors,
            reasonPrefix
          ).catch(() => ({ response: '', urls: [] as string[] }))
        : await extractResponseAndUrlsWithoutBrowserJs(
            runtime,
            target,
            config.responseSelectors,
            reasonPrefix
          ).catch(() => ({ response: '', urls: [] as string[] }));
      addSunoBaselineUrls(sunoBaselineUrls, baseline.urls);
    }

    let uploadedFiles: string[] = [];
    if (fileAssetPaths.length > 0) {
      uploadedFiles = await uploadFiles(
        runtime,
        target,
        fileAssetPaths,
        config.uploadSelector || 'input[type="file"]',
        reasonPrefix,
        {
          composerSelectors: config.composerSelectors,
          uploadCandidateSelectors: config.uploadCandidateSelectors,
          uploadActivatorSelectors: config.uploadActivatorSelectors,
        }
      );
      if (uploadedFiles.length === 0) {
        return {
          response: 'Attachment upload failed. The provider did not confirm any selected file.',
          attachments: [],
          error: 'attachment_upload_failed',
          ...targetToOutput(target, config.appId),
        };
      }
      if (browserJsAllowed) {
        await waitForComposerReadyAfterUpload(
          runtime,
          target,
          config.composerSelectors,
          reasonPrefix
        ).catch(() => false);
      }
    }
    if (prompt) {
      try {
        const submitPromptWithRecovery = async (): Promise<void> => {
          if (!browserJsAllowed) {
            await sendPromptWithoutBrowserJs(
              runtime,
              target,
              prompt,
              config.composerSelectors,
              reasonPrefix,
              {
                submitControlSelectors: config.submitControlSelectors,
                submitViaEnter: config.submitViaEnter,
                requireSubmitControlClick: config.requireSubmitControlClick,
              }
            );
            return;
          }
          try {
            await sendPrompt(runtime, target, prompt, config.composerSelectors, reasonPrefix, {
              submitControlSelectors: config.submitControlSelectors,
              submitViaEnter: config.submitViaEnter,
              requireSubmitControlClick: config.requireSubmitControlClick,
            });
          } catch (sendError) {
            const message =
              sendError instanceof Error ? sendError.message : String(sendError || '');
            if (!isEditableFocusError(message)) {
              throw sendError;
            }
            await recoverComposerAfterFocusTrap(
              runtime,
              target,
              config.composerSelectors,
              `${reasonPrefix}: recover focus trap`,
              fileAssetPaths.length > 0 ? 1_600 : 900
            ).catch(() => false);
            await sendPrompt(runtime, target, prompt, config.composerSelectors, reasonPrefix, {
              submitControlSelectors: config.submitControlSelectors,
              submitViaEnter: config.submitViaEnter,
              requireSubmitControlClick: config.requireSubmitControlClick,
            });
          }
        };

        if (browserJsAllowed) {
          if (config.appId === 'chatgpt') {
            await recoverComposerAfterFocusTrap(
              runtime,
              target,
              config.composerSelectors,
              `${reasonPrefix}: pre-send focus recovery`,
              fileAssetPaths.length > 0 ? 1_300 : 700
            ).catch(() => false);
          } else if (config.appId === 'suno') {
            await recoverComposerAfterFocusTrap(
              runtime,
              target,
              config.composerSelectors,
              `${reasonPrefix}: pre-send overlay recovery`,
              550
            ).catch(() => false);
          } else {
            await ensureComposerFocused(
              runtime,
              target,
              config.composerSelectors,
              reasonPrefix
            ).catch(() => false);
          }
        }
        await submitPromptWithRecovery();
      } catch (error) {
        if (likelyLoggedOut) {
          await openUrl(
            resolveAuthCxProfile(config).loginUrl || config.signInUrl || config.baseUrl
          );
          return buildAuthRequiredResult(config, target, login.response, login.adminBlocked);
        }
        throw error;
      }
    }

    let extracted: { response: string; urls: string[] };
    if (!browserJsAllowed) {
      extracted = shouldDownload
        ? await waitForReadyMediaWithoutBrowserJs(
            runtime,
            target,
            config.responseSelectors,
            reasonPrefix,
            120_000
          )
        : await extractResponseAndUrlsWithoutBrowserJs(
            runtime,
            target,
            config.responseSelectors,
            reasonPrefix
          );
    } else if (chatgptDownloadMode) {
      extracted = await waitForChatgptReadyMedia(
        runtime,
        target,
        reasonPrefix,
        chatgptBaselineUrls,
        chatgptReadyWaitTimeoutMs
      );
    } else if (grokDownloadMode) {
      extracted = await waitForGrokImagineResult(
        runtime,
        target,
        reasonPrefix,
        grokImagineType,
        grokBaselineUrls,
        generationTimeoutMs
      );
    } else if (shouldDownload && config.appId === 'gemini') {
      extracted = await waitForGeminiReadyMedia(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix,
        geminiBaselineUrls,
        120_000
      );
    } else if (shouldDownload && config.appId === 'suno') {
      extracted = await extractSunoResponseAndUrls(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix
      );
    } else if (shouldDownload) {
      extracted = await extractReadyMedia(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix,
        120_000
      );
    } else {
      await runtime.sleep(2_200);
      extracted = await extractResponseAndUrls(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix
      );
    }
    const expectedMediaKind: ExpectedMediaKind =
      config.appId === 'grok'
        ? grokImagineType === 'video'
          ? 'video'
          : 'image'
        : config.appId === 'suno'
          ? 'audio'
          : 'any';
    if (shouldDownload && config.appId === 'suno') {
      let initialSunoState: { response: string; urls: string[] } | null = extracted;
      extracted = await waitForFilteredReadyMedia(
        runtime,
        async () => {
          if (initialSunoState) {
            const seeded = initialSunoState;
            initialSunoState = null;
            return seeded;
          }
          return browserJsAllowed
            ? extractSunoResponseAndUrls(runtime, target, config.responseSelectors, reasonPrefix)
            : extractResponseAndUrlsWithoutBrowserJs(
                runtime,
                target,
                config.responseSelectors,
                reasonPrefix
              );
        },
        urls =>
          filterDownloadCandidateUrls({
            urls: filterFreshSunoUrls(augmentSunoMediaUrls(urls), sunoBaselineUrls),
            appId: 'suno',
            expectedMediaKind: 'audio',
          }),
        Math.max(downloadResultTimeoutMs, 45_000),
        { minStableMs: 4_000, pollMs: 2_000 }
      );
    }
    const candidateSourceUrls =
      shouldDownload && config.appId === 'suno'
        ? filterFreshSunoUrls(augmentSunoMediaUrls(extracted.urls), sunoBaselineUrls)
        : extracted.urls;
    let downloadCandidateUrls = shouldDownload
      ? filterDownloadCandidateUrls({
          urls: candidateSourceUrls,
          appId: config.appId,
          expectedMediaKind,
          grokImagineType,
        })
      : [];
    if (
      shouldDownload &&
      config.appId === 'suno' &&
      downloadCandidateUrls.length === 0 &&
      browserJsAllowed
    ) {
      const fallbackExtract = await extractSunoResponseAndUrls(
        runtime,
        target,
        config.responseSelectors,
        reasonPrefix
      ).catch(() => ({ response: '', urls: [] as string[] }));
      const mergedUrls = Array.from(new Set([...extracted.urls, ...fallbackExtract.urls]));
      extracted = {
        response: extracted.response || fallbackExtract.response,
        urls: augmentSunoMediaUrls(mergedUrls),
      };
      downloadCandidateUrls = filterDownloadCandidateUrls({
        urls: filterFreshSunoUrls(extracted.urls, sunoBaselineUrls),
        appId: config.appId,
        expectedMediaKind,
        grokImagineType,
      });
    }
    let attachments =
      shouldDownload && downloadResultEnabled
        ? await downloadUrls(
            runtime,
            target,
            downloadCandidateUrls,
            reasonPrefix,
            config.appId === 'chatgpt' ||
              config.appId === 'gemini' ||
              config.appId === 'grok' ||
              config.appId === 'suno'
              ? 1
              : 3,
            {
              expectedMediaKind,
              downloadProgressTimeoutMs: downloadResultTimeoutMs,
            }
          )
        : [];
    if (browserJsAllowed && grokDownloadMode && attachments.length === 0) {
      const fallbackUrls = pickBestGrokMediaUrls(
        await extractGrokMediaUrls(runtime, target, reasonPrefix).catch(() => []),
        grokImagineType
      );
      if (fallbackUrls.length > 0) {
        attachments = await downloadUrls(runtime, target, fallbackUrls, reasonPrefix, 1, {
          expectedMediaKind: grokImagineType === 'video' ? 'video' : 'image',
          downloadProgressTimeoutMs: downloadResultTimeoutMs,
        });
      }
    }
    if (grokDownloadMode && grokImagineType === 'video' && attachments.length === 0) {
      console.warn(
        `[WebSdkContention] phase=runWebSdkAction:videoNotReady reason="${reasonPrefix}" ${formatWebSdkTargetForLog(
          target
        )} imagineType=${grokImagineType} extractedUrls=${extracted.urls.length} fallbackChecked=true`
      );
      return {
        response:
          (uploadedFiles.length > 0 ? `Uploaded ${uploadedFiles.length} file(s). ` : '') +
          'Video generation did not produce a downloadable video yet.',
        attachments: [],
        error: 'video_not_ready',
        ...targetToOutput(target, config.appId),
      };
    }
    if (config.appId === 'suno' && shouldDownload && attachments.length === 0) {
      console.warn(
        `[WebSdkSuno] ${reasonPrefix} audio_not_ready extractedUrls=${extracted.urls.length} candidateUrls=${downloadCandidateUrls.length}`
      );
      return {
        response:
          (uploadedFiles.length > 0 ? `Uploaded ${uploadedFiles.length} file(s). ` : '') +
          'Audio generation did not produce a valid downloadable audio file yet.',
        attachments: [],
        error: 'audio_not_ready',
        ...targetToOutput(target, config.appId),
      };
    }
    return {
      response:
        (uploadedFiles.length > 0 ? `Uploaded ${uploadedFiles.length} file(s). ` : '') +
        (extracted.response || (prompt ? 'Prompt submitted.' : 'Submitted.')),
      attachments,
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'imagine') {
    const imagineType = config.appId === 'grok' ? grokImagineType : 'image';
    const login = await runCheckLogin(
      runtime,
      target,
      config.composerSelectors,
      reasonPrefix,
      config.baseUrl
    );
    const browserJsAllowed = !isExecuteJavascriptNotAllowedError(login.response || '');
    const likelyLoggedOut =
      !login.loggedIn && (login.adminBlocked || /login required/i.test(login.response));
    if (likelyLoggedOut && !prompt) {
      await openUrl(resolveAuthCxProfile(config).loginUrl || config.signInUrl || config.baseUrl);
      return buildAuthRequiredResult(config, target, login.response, login.adminBlocked);
    }
    const grokBaselineUrls = new Set<string>();
    if (config.appId === 'grok' && browserJsAllowed) {
      const baselineUrls = await extractGrokMediaUrls(runtime, target, reasonPrefix).catch(
        () => []
      );
      for (const url of baselineUrls) {
        grokBaselineUrls.add(url);
      }
    }
    let uploadedFiles: string[] = [];
    if (fileAssetPaths.length > 0) {
      uploadedFiles = await uploadFiles(
        runtime,
        target,
        fileAssetPaths,
        config.uploadSelector || 'input[type="file"]',
        reasonPrefix,
        {
          composerSelectors: config.composerSelectors,
          uploadCandidateSelectors: config.uploadCandidateSelectors,
          uploadActivatorSelectors: config.uploadActivatorSelectors,
        }
      );
      if (uploadedFiles.length === 0) {
        return {
          response: 'Attachment upload failed. The provider did not confirm any selected file.',
          attachments: [],
          error: 'attachment_upload_failed',
          ...targetToOutput(target, config.appId),
        };
      }
      if (browserJsAllowed) {
        await waitForComposerReadyAfterUpload(
          runtime,
          target,
          config.composerSelectors,
          reasonPrefix
        ).catch(() => false);
      }
    }
    const promptForImagine = config.appId === 'grok' ? normalizeGrokImaginePrompt(prompt) : prompt;
    if (promptForImagine) {
      try {
        const submitImaginePromptWithRecovery = async (): Promise<void> => {
          if (!browserJsAllowed) {
            await sendPromptWithoutBrowserJs(
              runtime,
              target,
              promptForImagine,
              config.composerSelectors,
              reasonPrefix,
              {
                submitControlSelectors: config.submitControlSelectors,
                submitViaEnter: config.submitViaEnter,
                requireSubmitControlClick: config.requireSubmitControlClick,
              }
            );
            return;
          }
          try {
            await sendPrompt(
              runtime,
              target,
              promptForImagine,
              config.composerSelectors,
              reasonPrefix,
              {
                submitControlSelectors: config.submitControlSelectors,
                submitViaEnter: config.submitViaEnter,
                requireSubmitControlClick: config.requireSubmitControlClick,
              }
            );
          } catch (sendError) {
            const message =
              sendError instanceof Error ? sendError.message : String(sendError || '');
            if (!isEditableFocusError(message)) {
              throw sendError;
            }
            await recoverComposerAfterFocusTrap(
              runtime,
              target,
              config.composerSelectors,
              `${reasonPrefix}: recover focus trap`,
              fileAssetPaths.length > 0 ? 1_600 : 900
            ).catch(() => false);
            await sendPrompt(
              runtime,
              target,
              promptForImagine,
              config.composerSelectors,
              reasonPrefix,
              {
                submitControlSelectors: config.submitControlSelectors,
                submitViaEnter: config.submitViaEnter,
                requireSubmitControlClick: config.requireSubmitControlClick,
              }
            );
          }
        };

        if (browserJsAllowed) {
          if (config.appId === 'chatgpt') {
            await recoverComposerAfterFocusTrap(
              runtime,
              target,
              config.composerSelectors,
              `${reasonPrefix}: pre-send focus recovery`,
              fileAssetPaths.length > 0 ? 1_300 : 700
            ).catch(() => false);
          } else if (config.appId === 'grok') {
            await ensureGrokImagineTypeSelected(runtime, target, imagineType, reasonPrefix).catch(
              () => null
            );
            await ensureComposerFocused(
              runtime,
              target,
              config.composerSelectors,
              reasonPrefix
            ).catch(() => false);
          } else {
            await ensureComposerFocused(
              runtime,
              target,
              config.composerSelectors,
              reasonPrefix
            ).catch(() => false);
          }
        }
        await submitImaginePromptWithRecovery();
      } catch (error) {
        if (likelyLoggedOut) {
          await openUrl(
            resolveAuthCxProfile(config).loginUrl || config.signInUrl || config.baseUrl
          );
          return buildAuthRequiredResult(config, target, login.response, login.adminBlocked);
        }
        throw error;
      }
    }
    await runtime.sleep(1500);
    const extracted = browserJsAllowed
      ? config.appId === 'grok'
        ? await waitForGrokImagineResult(
            runtime,
            target,
            reasonPrefix,
            imagineType,
            grokBaselineUrls,
            generationTimeoutMs
          )
        : await extractReadyMedia(runtime, target, config.responseSelectors, reasonPrefix, 120_000)
      : await waitForReadyMediaWithoutBrowserJs(
          runtime,
          target,
          config.responseSelectors,
          reasonPrefix,
          120_000
        );
    const expectedMediaKind: ExpectedMediaKind =
      config.appId === 'grok' ? (imagineType === 'video' ? 'video' : 'image') : 'any';
    const downloadCandidateUrls = filterDownloadCandidateUrls({
      urls: extracted.urls,
      appId: config.appId,
      expectedMediaKind,
      grokImagineType: config.appId === 'grok' ? imagineType : undefined,
    });
    let attachments = downloadResultEnabled
      ? await downloadUrls(
          runtime,
          target,
          downloadCandidateUrls,
          reasonPrefix,
          config.appId === 'grok' ? 1 : 3,
          {
            expectedMediaKind,
            downloadProgressTimeoutMs: downloadResultTimeoutMs,
          }
        )
      : [];
    if (browserJsAllowed && config.appId === 'grok' && attachments.length === 0) {
      const fallbackUrls = pickBestGrokMediaUrls(
        await extractGrokMediaUrls(runtime, target, reasonPrefix).catch(() => []),
        imagineType
      );
      if (fallbackUrls.length > 0) {
        attachments = await downloadUrls(runtime, target, fallbackUrls, reasonPrefix, 1, {
          expectedMediaKind: imagineType === 'video' ? 'video' : 'image',
          downloadProgressTimeoutMs: downloadResultTimeoutMs,
        });
      }
    }
    if (config.appId === 'grok' && imagineType === 'video' && attachments.length === 0) {
      console.warn(
        `[WebSdkContention] phase=runWebSdkAction:imagineVideoNotReady reason="${reasonPrefix}" ${formatWebSdkTargetForLog(
          target
        )} imagineType=${imagineType} extractedUrls=${extracted.urls.length} fallbackChecked=true`
      );
      return {
        response:
          (uploadedFiles.length > 0 ? `Uploaded ${uploadedFiles.length} file(s). ` : '') +
          'Video generation did not produce a downloadable video yet.',
        attachments: [],
        error: 'video_not_ready',
        ...targetToOutput(target, config.appId),
      };
    }
    return {
      response:
        (uploadedFiles.length > 0 ? `Uploaded ${uploadedFiles.length} file(s). ` : '') +
        (extracted.response || 'Imagine prompt submitted.'),
      attachments,
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'check_result' || action === 'check_status' || action === 'download_audio') {
    const extracted = await extractResponseAndUrls(
      runtime,
      target,
      config.responseSelectors,
      reasonPrefix
    );
    const expectedMediaKind: ExpectedMediaKind = config.appId === 'suno' ? 'audio' : 'any';
    const downloadCandidateUrls = filterDownloadCandidateUrls({
      urls: extracted.urls,
      appId: config.appId,
      expectedMediaKind,
    });
    const attachments = await downloadUrls(
      runtime,
      target,
      downloadCandidateUrls,
      reasonPrefix,
      config.appId === 'chatgpt' ||
        config.appId === 'gemini' ||
        config.appId === 'grok' ||
        config.appId === 'suno'
        ? 1
        : 3,
      {
        expectedMediaKind,
      }
    );
    if (config.appId === 'suno' && attachments.length === 0) {
      return {
        response: extracted.response || 'Audio is not ready yet.',
        attachments: [],
        error: 'audio_not_ready',
        ready: false,
        ...targetToOutput(target, config.appId),
      };
    }
    return {
      response: extracted.response || 'Checked current result.',
      attachments,
      ...targetToOutput(target, config.appId),
    };
  }

  if (action === 'play_song') {
    if (prompt) {
      await browserCall(
        runtime,
        'navigate',
        { ...toTargetArgs(target), url: prompt },
        `${reasonPrefix}: open song URL`
      ).catch(() => null);
    }
    return {
      response: 'Opened song playback target.',
      attachments: [],
      ...targetToOutput(target, config.appId),
    };
  }

  return {
    response: `Action "${action}" completed with no-op handler.`,
    attachments: [],
    ...targetToOutput(target, config.appId),
  };
};

export const __webActionsTestUtils = {
  inferGrokImagineType,
  resolveGrokImagineType,
  grokStatusTextLooksInProgress,
  shouldRouteGrokSendMessageToImagine,
  pickBestGrokMediaUrls,
  pickBestSunoAudioUrls,
  canonicalizeSunoAudioUrl,
  addSunoBaselineUrls,
  deriveSunoSongAudioUrls,
  filterFreshSunoUrls,
  filterDownloadCandidateUrls,
  resolveGenerationTimeoutMs,
  resolveDownloadResultTimeoutMs,
  resolveChatgptReadyWaitTimeoutMs,
};
