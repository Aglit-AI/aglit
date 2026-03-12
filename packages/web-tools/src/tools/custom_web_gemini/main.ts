#!/usr/bin/env -S npx ts-node
import type { GeminiToolInput, GeminiToolOutput } from './shared/action-tool-types.js';
import { resolveToolInput } from './shared/args.js';
import fs from 'node:fs';
import path from 'node:path';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime.js';
import { runCheckLoginAction } from './actions/check-login.js';
import { runCheckResultAction } from './actions/check-result.js';
import { runUploadImageAction } from './actions/upload-image.js';
import { runSubmitPromptAction } from './actions/submit-prompt.js';

type GeminiAction =
  | GeminiToolInput['action']
  | 'send_chat'
  | 'generate_image'
  | 'generate_video'
  | 'generate_audio'
  | 'attach_image'
  | 'check_status'
  | 'check_login'
  | 'check_result'
  | 'upload_image'
  | 'submit_prompt'
  | 'upload_image_only'
  | 'submit_prompt_only'
  | 'cdp_click_demo'
  | 'google_login_assist';
type LegacyGeminiActionAlias = 'upload_image_only' | 'submit_prompt_only';
type CanonicalGeminiAction = Exclude<GeminiAction, LegacyGeminiActionAlias>;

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

const BASE_URL = 'https://gemini.google.com/app';
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 8000;
const NAVIGATION_TOOL_TIMEOUT_MS = 60000;
const DEFAULT_BROWSER_SCRIPT_TIMEOUT_MS = 20000;
let lastRequestedAction: GeminiAction | 'unknown' = 'unknown';

type GeminiResponseExpectation = 'text' | 'image' | 'video' | 'audio';

type GeminiResponseStatus = {
  loading: boolean;
  response?: string;
  images?: string[];
  videos?: string[];
  audio?: string[];
  error?: string;
  ready?: boolean;
  inProgress?: boolean;
  status?: string;
  submitReady?: boolean;
  submitLabel?: string;
  stopVisible?: boolean;
  stopLabel?: string;
  stopped?: boolean;
  nextAction?: string;
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseStringOrNumber = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return parseString(value);
};

const parseTabId = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return Math.trunc(numeric);
    }
  }
  return undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return undefined;
};

const isMissingTabTargetError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error || '');
  const normalized = message.toLowerCase();
  return (
    normalized.includes('no tab with id') ||
    normalized.includes('tab not found') ||
    normalized.includes('invalid tab id') ||
    normalized.includes('target closed') ||
    normalized.includes('no tab available')
  );
};

const truncateToolText = (value: string, maxLength = 500): string =>
  value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;

const extractToolTextPayload = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const direct =
    parseString(record.error) || parseString(record.message) || parseString(record.text);
  if (direct) return direct;
  const content = record.content;
  if (Array.isArray(content)) {
    for (const entry of content) {
      if (!entry || typeof entry !== 'object') continue;
      const text = parseString((entry as Record<string, unknown>).text);
      if (text) return text;
    }
  }
  const structured = record.structuredResponse;
  if (structured && typeof structured === 'object') {
    return extractToolTextPayload(structured);
  }
  return undefined;
};

const sanitizeBrowserSelectFileResult = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const sanitized: Record<string, unknown> = {};

  if (typeof record.success === 'boolean') sanitized.success = record.success;
  if (typeof record.isError === 'boolean') sanitized.isError = record.isError;
  if (typeof record.is_error === 'boolean') sanitized.is_error = record.is_error;
  if (typeof record.status === 'number' && Number.isFinite(record.status)) {
    sanitized.status = record.status;
  }

  for (const key of ['action', 'selector', 'fileName', 'filePath', 'error'] as const) {
    const text = parseString(record[key]);
    if (text) sanitized[key] = text;
  }

  const metadata = record.metadata;
  if (metadata && typeof metadata === 'object') {
    const metadataRecord = metadata as Record<string, unknown>;
    const toolReason = parseString(metadataRecord.toolReason);
    const appId = parseString(metadataRecord.appId);
    if (toolReason) sanitized.toolReason = toolReason;
    if (appId) sanitized.appId = appId;
  }

  const message = extractToolTextPayload(record);
  if (message) {
    sanitized.message = truncateToolText(message);
  }

  if (sanitized.success === undefined) {
    const action = parseString(record.action)?.toLowerCase();
    const isError = sanitized.isError === true || sanitized.is_error === true;
    const messageText =
      typeof sanitized.message === 'string' ? sanitized.message : parseString(record.error);
    const looksLikeFailure = typeof messageText === 'string' && /^\s*❌/u.test(messageText);
    if (action === 'set_file' && !isError && !looksLikeFailure) {
      sanitized.success = true;
    }
  }

  return sanitized;
};

type NormalizedInput = Omit<GeminiToolInput, 'action'> & {
  action: CanonicalGeminiAction;
  tabId?: number;
  waitMs: number;
  returnView: boolean;
  openFirst: boolean;
  waitForResponse: boolean;
  submit?: boolean;
  submitOnly: boolean;
  responseTimeoutMs: number;
  imagePath?: string;
  continueUrl?: string;
  // CDP click demo fast-path: allow the caller (E2E) to pre-install the DOM and
  // compute points so this action can stay within the custom tool runtime limit.
  demoSkipSetup: boolean;
  demoPoints?: {
    textarea?: { x: number; y: number };
    button?: { x: number; y: number };
  };
  demoClickButton: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const parsedActionRaw = parseString(raw.action);
  if (!parsedActionRaw) {
    throw new Error(
      'Missing required "action" in Gemini input. Provide payload.action using one of the Gemini schema action values.'
    );
  }
  const parsedAction = parsedActionRaw as GeminiAction;
  const allowed: GeminiAction[] = [
    'open',
    'ask',
    'search_conversations',
    'send_chat',
    'generate_image',
    'generate_video',
    'generate_audio',
    'attach_image',
    'check_status',
    'check_login',
    'check_result',
    'upload_image',
    'submit_prompt',
    'upload_image_only',
    'submit_prompt_only',
    'new_chat',
    'open_settings',
    'cdp_click_demo',
    'google_login_assist',
  ];
  if (!allowed.includes(parsedAction)) {
    throw new Error(`Unsupported action "${parsedAction}".`);
  }
  const action: CanonicalGeminiAction =
    parsedAction === 'upload_image_only'
      ? 'upload_image'
      : parsedAction === 'submit_prompt_only'
        ? 'submit_prompt'
        : (parsedAction as CanonicalGeminiAction);

  const waitMs = parseNumber(raw.waitMs) ?? parseNumber(raw.wait_ms) ?? parseNumber(raw.waitMS);
  const waitForResponse = parseBoolean(raw.waitForResponse) ?? parseBoolean(raw.wait_for_response);
  const responseTimeoutMsExplicit =
    parseNumber(raw.responseTimeoutMs) ??
    parseNumber(raw.response_timeout_ms) ??
    parseNumber((raw as any).generationResultTimeoutMs) ??
    parseNumber((raw as any).generation_result_timeout_ms) ??
    parseNumber((raw as any).resultTimeoutMs) ??
    parseNumber((raw as any).result_timeout_ms);
  const parsePoint = (value: unknown): { x: number; y: number } | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const x = parseNumber((value as any).x);
    const y = parseNumber((value as any).y);
    if (typeof x !== 'number' || typeof y !== 'number') return undefined;
    return { x, y };
  };

  const parseDemoPoints = (value: unknown): NormalizedInput['demoPoints'] | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const textarea = parsePoint((value as any).textarea);
    const button = parsePoint((value as any).button);
    if (!textarea && !button) return undefined;
    return { ...(textarea ? { textarea } : {}), ...(button ? { button } : {}) };
  };

  const demoSkipSetup =
    parseBoolean((raw as any).demoSkipSetup) ??
    parseBoolean((raw as any).demo_skip_setup) ??
    parseBoolean((raw as any).skipSetup) ??
    parseBoolean((raw as any).skip_setup) ??
    false;
  const demoClickButton =
    parseBoolean((raw as any).demoClickButton) ??
    parseBoolean((raw as any).demo_click_button) ??
    parseBoolean((raw as any).clickButton) ??
    parseBoolean((raw as any).click_button) ??
    false;
  const demoPoints =
    parseDemoPoints((raw as any).demoPoints) ??
    parseDemoPoints((raw as any).demo_points) ??
    parseDemoPoints((raw as any).points);

  let normalizedWaitForResponse =
    waitForResponse ??
    parseBoolean((raw as any).waitForCompletion) ??
    parseBoolean((raw as any).wait_for_completion);
  if (
    (action === 'generate_image' || action === 'generate_video' || action === 'generate_audio') &&
    normalizedWaitForResponse === undefined
  ) {
    normalizedWaitForResponse = true;
  }

  const defaultResponseTimeoutMs =
    action === 'generate_video'
      ? 180000
      : action === 'generate_audio'
        ? 120000
        : action === 'generate_image' || action === 'attach_image'
          ? 90000
          : 15000;
  const normalizedResponseTimeoutMs =
    responseTimeoutMsExplicit && responseTimeoutMsExplicit >= 1000
      ? Math.min(responseTimeoutMsExplicit, 300000)
      : defaultResponseTimeoutMs;
  const submitOnly =
    parseBoolean((raw as any).submitOnly) ?? parseBoolean((raw as any).submit_only) ?? false;
  const submit =
    parseBoolean((raw as any).submit) ??
    parseBoolean((raw as any).shouldSubmit) ??
    parseBoolean((raw as any).should_submit) ??
    (submitOnly ? true : undefined);

  return {
    action,
    prompt: parseString(raw.prompt),
    query: parseString(raw.query),
    windowId: parseStringOrNumber(raw.windowId) ?? parseStringOrNumber(raw.window_id),
    tabId: parseTabId((raw as any).tabId) ?? parseTabId((raw as any).tab_id),
    browserType: (parseString(raw.browserType) ??
      parseString(raw.browser_type)) as GeminiToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber) ?? parseNumber(raw.display_number),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? parseBoolean(raw.return_view) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? parseBoolean(raw.open_first) ?? false,
    waitForResponse: normalizedWaitForResponse ?? false,
    submitOnly,
    submit,
    responseTimeoutMs: normalizedResponseTimeoutMs,
    imagePath:
      parseString(raw.imagePath) ??
      parseString(raw.image_path) ??
      parseString((raw as any).imageFilePath) ??
      parseString((raw as any).filePath) ??
      parseString((raw as any).mediaPath),
    continueUrl: parseString((raw as any).continueUrl) ?? parseString((raw as any).continue_url),
    demoSkipSetup,
    demoPoints,
    demoClickButton,
  };
};

const ensurePromptSent = (context: string, sendResult: unknown): void => {
  if (
    !sendResult ||
    typeof sendResult !== 'object' ||
    (sendResult as Record<string, unknown>).sent !== true
  ) {
    const message =
      sendResult &&
      typeof sendResult === 'object' &&
      typeof (sendResult as Record<string, unknown>).error === 'string'
        ? ((sendResult as Record<string, unknown>).error as string)
        : 'send returned sent=false';
    throw new Error(`Gemini ${context} submit did not execute: ${message}`);
  }
};

const CDP_DEMO_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>CDP Click Demo</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; padding: 24px; }
      textarea { width: min(720px, 92vw); height: 140px; font-size: 16px; padding: 12px; }
      button { margin-top: 12px; padding: 10px 14px; font-size: 16px; }
      pre { margin-top: 14px; background: #111; color: #f8f8f2; padding: 10px; border-radius: 8px; width: min(720px, 92vw); overflow: auto; }
    </style>
  </head>
  <body>
    <h1>CDP Click Demo</h1>
    <p>Used by custom_web_gemini to validate p1_browser click + type_text (submit_command=true).</p>
    <textarea id="t" placeholder="Click here, then type and press Enter"></textarea>
    <br />
    <button id="b">Click Me</button>
    <pre id="out"></pre>
    <script>
      const out = document.getElementById('out');
      const t = document.getElementById('t');
      const b = document.getElementById('b');
      const render = () => {
        out.textContent = JSON.stringify({
          enter: document.body.dataset.enter || null,
          clicked: document.body.dataset.clicked || null,
          value: t.value
        }, null, 2);
      };
      t.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          document.body.dataset.enter = '1';
          render();
        }
      });
      b.addEventListener('click', () => {
        document.body.dataset.clicked = '1';
        render();
      });
      render();
	</script>
  </body>
</html>`;

const installCdpDemoDom = async (windowId: string) => {
  // Keep this short and deterministic. We inject into about:blank to avoid data: URL length/permission issues.
  const script = `(() => {
    document.open();
    document.write(${JSON.stringify(CDP_DEMO_HTML)});
    document.close();
    return { ok: true, title: document.title };
  })()`;
  return runBrowserScript(windowId, script, 'Install CDP demo DOM', 4000);
};

const getElementCenter = async (
  windowId: string,
  selector: string,
  reason: string,
  tabId?: number
) => {
  const script = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, error: 'Element not found' };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + Math.min(20, r.height / 2));
    return { ok: true, x, y, width: r.width, height: r.height };
  })()`;
  const result = await runBrowserScript(windowId, script, reason, 4000, tabId);
  if (
    !result ||
    result.ok !== true ||
    typeof result.x !== 'number' ||
    typeof result.y !== 'number'
  ) {
    const err =
      typeof result?.error === 'string' ? result.error : 'Failed to compute element center';
    throw new Error(err);
  }
  return { x: result.x as number, y: result.y as number };
};

const browserClick = async (
  windowId: string,
  x: number,
  y: number,
  reason: string,
  tabId?: number
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'click',
      windowId,
      ...(typeof tabId === 'number' ? { tabId } : {}),
      x,
      y,
      clickType: 'left',
    },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  return unwrapToolResult(response);
};

const browserTypeText = async (
  windowId: string,
  text: string,
  options: { submit: boolean; clear: boolean },
  reason: string,
  tabId?: number
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'type_text',
      windowId,
      ...(typeof tabId === 'number' ? { tabId } : {}),
      text,
      submit_command: options.submit,
      clear_before_type: options.clear,
    },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
  });
  return unwrapToolResult(response);
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  let navResponse: unknown;
  const hasPinnedTarget = Boolean(input.windowId || typeof input.tabId === 'number');
  if (!hasPinnedTarget) {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'open_tab',
        url,
        openInBackground: true,
        background: true,
        active: false,
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason: `${reason}: open dedicated Gemini tab`,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
  } else {
    try {
      navResponse = await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'navigate',
          url,
          timeout_ms: NAVIGATION_TIMEOUT_MS,
          openInBackground: true,
          background: true,
          active: false,
          ...(input.windowId ? { windowId: input.windowId } : {}),
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
          ...(input.browserType ? { browserType: input.browserType } : {}),
          ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
        },
        reason,
        timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
      });
    } catch (error) {
      if (isMissingTabTargetError(error)) {
        navResponse = await runTool({
          toolName: 'p1_browser',
          args: {
            action: 'navigate',
            url,
            timeout_ms: NAVIGATION_TIMEOUT_MS,
            openInBackground: true,
            background: true,
            active: false,
            ...(input.windowId ? { windowId: input.windowId } : {}),
            ...(input.browserType ? { browserType: input.browserType } : {}),
            ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
          },
          reason: `${reason}: recover from stale tab target`,
          timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
        });
      } else {
        throw error;
      }
    }
  }

  let navResult = unwrapToolResult(navResponse) || {};
  if (navResult && typeof navResult === 'object') {
    const navRecord = navResult as Record<string, unknown>;
    if (navRecord.isError === true || navRecord.success === false) {
      throw new Error(
        extractToolTextPayload(navRecord) ||
          parseString(navRecord.error) ||
          'Gemini navigation failed.'
      );
    }
  }

  let tabId = parseTabId((navResult as any).tabId) ?? input.tabId;
  let windowId = parseString((navResult as any)?.windowId) || input.windowId;

  if (tabId === undefined) {
    const retryResponse = await runTool({
      toolName: 'p1_browser',
      args: hasPinnedTarget
        ? {
            action: 'navigate',
            url,
            timeout_ms: NAVIGATION_TIMEOUT_MS,
            openInBackground: true,
            background: true,
            active: false,
            ...(input.windowId ? { windowId: input.windowId } : {}),
            ...(input.browserType ? { browserType: input.browserType } : {}),
            ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
          }
        : {
            action: 'open_tab',
            url,
            openInBackground: true,
            background: true,
            active: false,
            ...(input.browserType ? { browserType: input.browserType } : {}),
            ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
          },
      reason: `${reason}: retry without pinned target`,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
    navResult = unwrapToolResult(retryResponse) || {};
    if (navResult && typeof navResult === 'object') {
      const navRecord = navResult as Record<string, unknown>;
      if (navRecord.isError === true || navRecord.success === false) {
        throw new Error(
          extractToolTextPayload(navRecord) ||
            parseString(navRecord.error) ||
            'Gemini navigation failed.'
        );
      }
    }
    windowId = parseString((navResult as any).windowId) || windowId;
    tabId = parseTabId((navResult as any).tabId) ?? tabId;
  }
  let resolvedUrl = parseString((navResult as any)?.url) || url;
  let resolvedTitle = parseString((navResult as any)?.title);

  const initialPageInfo = windowId
    ? await getPageInfo(windowId, 'Check Gemini navigation target', tabId)
    : {};
  if (initialPageInfo.url) {
    resolvedUrl = initialPageInfo.url;
  }
  if (initialPageInfo.title) {
    resolvedTitle = initialPageInfo.title;
  }

  const expectsGeminiHost = /gemini\.google\.com/i.test(url);
  if (expectsGeminiHost && !/gemini\.google\.com/i.test(resolvedUrl || '')) {
    const recoveryResponse = await runTool({
      toolName: 'p1_browser',
      args: hasPinnedTarget
        ? {
            action: 'navigate',
            url,
            timeout_ms: NAVIGATION_TIMEOUT_MS,
            openInBackground: true,
            background: true,
            active: false,
            windowId,
            ...(typeof tabId === 'number' ? { tabId } : {}),
            ...(input.browserType ? { browserType: input.browserType } : {}),
            ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
          }
        : {
            action: 'open_tab',
            url,
            openInBackground: true,
            background: true,
            active: false,
            ...(input.browserType ? { browserType: input.browserType } : {}),
            ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
          },
      reason: hasPinnedTarget
        ? `${reason}: recover non-Gemini target`
        : `${reason}: recover non-Gemini target with fresh tab`,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
    const recoveryResult = unwrapToolResult(recoveryResponse) || {};
    if (recoveryResult && typeof recoveryResult === 'object') {
      const recoveryRecord = recoveryResult as Record<string, unknown>;
      if (recoveryRecord.isError === true || recoveryRecord.success === false) {
        throw new Error(
          extractToolTextPayload(recoveryRecord) ||
            parseString(recoveryRecord.error) ||
            'Gemini navigation recovery failed.'
        );
      }
    }
    windowId = parseString((recoveryResult as any)?.windowId) || windowId;
    tabId = parseTabId((recoveryResult as any)?.tabId) ?? tabId;
    resolvedUrl = parseString((recoveryResult as any)?.url) || resolvedUrl;
    resolvedTitle = parseString((recoveryResult as any)?.title) || resolvedTitle;

    const recoveredPageInfo = windowId
      ? await getPageInfo(windowId, 'Confirm Gemini navigation target', tabId)
      : {};
    if (recoveredPageInfo.url) {
      resolvedUrl = recoveredPageInfo.url;
    }
    if (recoveredPageInfo.title) {
      resolvedTitle = recoveredPageInfo.title;
    }

    if (!/gemini\.google\.com/i.test(resolvedUrl || '')) {
      throw new Error(
        `Gemini navigation did not land on gemini.google.com (resolvedUrl=${resolvedUrl || 'unknown'}).`
      );
    }
  }
  if (typeof tabId !== 'number') {
    throw new Error('Gemini navigation did not resolve a target tab.');
  }
  if (!windowId) {
    throw new Error('Gemini navigation did not return a windowId.');
  }

  return {
    windowId,
    tabId,
    appId: parseString((navResult as any)?.appId),
    url: resolvedUrl || url,
    title: resolvedTitle,
    capturePath: parseString((navResult as any)?.capturePath),
    screenshotPath: parseString((navResult as any)?.screenshotPath),
  };
};

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = DEFAULT_BROWSER_SCRIPT_TIMEOUT_MS,
  tabId?: number
) => {
  if (typeof tabId !== 'number' || !Number.isFinite(tabId)) {
    throw new Error('Missing tabId for browser target.');
  }
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      tabId,
      code,
      timeout: timeoutMs,
    },
    reason,
    timeoutMs: Math.max(NAVIGATION_TOOL_TIMEOUT_MS, timeoutMs + 2000),
  });
  const result = unwrapToolResult(response);
  // Browser execute_javascript returns its value in different places depending on provider/capture mode.
  // Prefer the actual script return value when available.
  return (
    (result as any)?.returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any)?.result ??
    result
  );
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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

const getPageInfo = async (
  windowId: string,
  reason: string,
  tabId?: number
): Promise<{ url?: string; title?: string }> => {
  try {
    const result = await runBrowserScript(
      windowId,
      '({ url: location.href, title: document.title })',
      reason,
      5000,
      tabId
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

const clickLoginButton = async (
  windowId: string,
  tabId?: number
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return (
      combined === 'log in' ||
      combined === 'login' ||
      combined === 'sign in' ||
      combined.includes(' log in') ||
      combined.includes(' login') ||
      combined.includes(' sign in')
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null };
  } catch {
    return { clicked: false, label: label || null };
  }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Gemini login assist: click sign in',
    6000,
    tabId
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const clickContinueWithGoogle = async (
  windowId: string,
  tabId?: number
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return (
      combined.includes('google') &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null };
  } catch {
    return { clicked: false, label: label || null };
  }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Gemini login assist: click continue with Google',
    6000,
    tabId
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const checkGeminiLoginState = async (
  windowId: string,
  tabId?: number
): Promise<{ loggedOut: boolean; reason?: string }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const body = lower(document.body?.innerText || '');
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const hasLoginButton = candidates.some((el) => {
    const t = lower(el.textContent || '');
    const aria = lower(el.getAttribute?.('aria-label') || '');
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
    'Gemini login assist: check login state',
    6000,
    tabId
  );
  if (result && typeof result === 'object') {
    return {
      loggedOut: (result as any).loggedOut === true,
      reason: parseString((result as any).reason),
    };
  }
  return { loggedOut: false };
};

const runGoogleLoginAssist = async (
  windowId: string,
  continueUrl: string,
  tabId?: number
): Promise<Record<string, string>> => {
  const clickedLogin = await clickLoginButton(windowId, tabId);
  await sleep(700);
  const clickedGoogle = await clickContinueWithGoogle(windowId, tabId);
  await sleep(900);
  const oauthUrl = '';

  if (!clickedGoogle.clicked && !oauthUrl) {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        windowId,
        ...(typeof tabId === 'number' ? { tabId } : {}),
        url: `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(continueUrl)}`,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
        background: true,
        active: false,
      },
      reason: 'Gemini login assist: open Google Account Chooser',
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    }).catch(() => null);
    await sleep(700);
  }

  const pageInfo = await getPageInfo(windowId, 'Gemini login assist page info', tabId);
  const loginState = await checkGeminiLoginState(windowId, tabId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));

  return {
    clickedLogin: String(clickedLogin.clicked),
    clickedLoginLabel: clickedLogin.label || '',
    clickedGoogle: String(clickedGoogle.clicked),
    clickedGoogleLabel: clickedGoogle.label || '',
    oauthUrl,
    currentUrl: pageInfo.url || '',
    currentTitle: pageInfo.title || '',
    loggedOut: String(loginState.loggedOut),
    loginReason: loginState.reason || '',
    needsUserAction: String(Boolean(oauthUrl) || loginState.loggedOut),
  };
};

const sendPrompt = async (
  windowId: string,
  prompt: string,
  options?: { submit?: boolean },
  tabId?: number
) => {
  const shouldSubmit = options?.submit !== false;
  try {
    const selector =
      'div[contenteditable="true"][aria-label*="prompt"], div[contenteditable="true"].ql-editor, rich-textarea textarea, textarea, [contenteditable="true"]';
    const { x, y } = await getElementCenter(
      windowId,
      selector,
      'Locate Gemini input (center point)',
      tabId
    );
    await browserClick(windowId, x, y, 'Browser click Gemini input', tabId);
    await browserTypeText(
      windowId,
      prompt,
      { submit: shouldSubmit, clear: true },
      'Browser type Gemini prompt (submit_command)',
      tabId
    );
    return {
      sent: true,
      method: shouldSubmit ? 'browser_type_text_submit' : 'browser_type_text_no_submit',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { sent: false, error: `Browser submit path failed: ${message}` };
  }
};

const submitPendingPrompt = async (windowId: string, tabId?: number) => {
  try {
    const selector =
      'div[contenteditable="true"][aria-label*="prompt"], div[contenteditable="true"].ql-editor, rich-textarea textarea, textarea, [contenteditable="true"]';
    const { x, y } = await getElementCenter(
      windowId,
      selector,
      'Locate Gemini input for submit-only',
      tabId
    );
    await browserClick(windowId, x, y, 'Browser click Gemini input (submit-only)', tabId);
    await browserTypeText(
      windowId,
      '',
      { submit: true, clear: false },
      'Browser submit pending Gemini prompt',
      tabId
    );
    return { sent: true, method: 'browser_submit_only' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { sent: false, error: `Browser submit-only path failed: ${message}` };
  }
};

const waitForResponse = async (
  windowId: string,
  timeoutMs: number = 15000,
  tabId?: number,
  expectation: GeminiResponseExpectation = 'text'
): Promise<{
  response?: string;
  images?: string[];
  videos?: string[];
  audio?: string[];
  error?: string;
  ready?: boolean;
  inProgress?: boolean;
  status?: string;
  nextAction?: string;
  stopped?: boolean;
}> => {
  const startTime = Date.now();
  const pollInterval = 1000;
  let lastResult: GeminiResponseStatus | undefined;

  const hasExpectedArtifact = (result: typeof lastResult): boolean => {
    if (!result) return false;
    if (expectation === 'image') return Boolean(result.images?.length);
    if (expectation === 'video') return Boolean(result.videos?.length);
    if (expectation === 'audio') return Boolean(result.audio?.length);
    return Boolean(
      result.images?.length ||
      result.videos?.length ||
      result.audio?.length ||
      (!result.loading && result.response)
    );
  };

  while (Date.now() - startTime < timeoutMs) {
    const result = await checkResponseStatus(windowId, tabId);
    lastResult = result;

    if (result?.error && !result.loading) {
      return {
        response: result.response,
        images: result.images,
        videos: result.videos,
        audio: result.audio,
        error: result.error,
        ready: result.ready,
        inProgress: result.inProgress,
        status: result.status,
        nextAction: result.nextAction,
        stopped: result.stopped,
      };
    }

    if (hasExpectedArtifact(result)) {
      return {
        response: result.response,
        images: result.images,
        videos: result.videos,
        audio: result.audio,
        ready: true,
        inProgress: false,
        status: 'ready',
      };
    }

    if (
      expectation !== 'text' &&
      result &&
      !result.loading &&
      !hasExpectedArtifact(result) &&
      result.response
    ) {
      return {
        response: result.response,
        images: result.images,
        videos: result.videos,
        audio: result.audio,
        error: `expected_${expectation}_artifact_not_ready`,
        ready: false,
        inProgress: result.inProgress,
        status: result.status || 'artifact_not_ready',
        nextAction: 'check_result',
        stopped: result.stopped,
      };
    }

    await sleep(pollInterval);
  }

  if (lastResult?.loading) {
    return {
      response: lastResult.response,
      images: lastResult.images,
      videos: lastResult.videos,
      audio: lastResult.audio,
      ready: false,
      inProgress: true,
      status: lastResult.status || 'generating',
      nextAction: 'check_result',
      stopped: lastResult.stopped,
    };
  }

  return {
    response: lastResult?.response,
    images: lastResult?.images,
    videos: lastResult?.videos,
    audio: lastResult?.audio,
    error: lastResult?.error || 'Response timeout',
    ready: false,
    inProgress: false,
    status: lastResult?.status || 'timeout',
    nextAction: 'check_result',
    stopped: lastResult?.stopped,
  };
};

const checkResponseStatus = async (
  windowId: string,
  tabId?: number
): Promise<GeminiResponseStatus> => {
  const script = `(() => {
    const normalize = value => String(value || '').trim();
    const lower = value => normalize(value).toLowerCase();
    const sanitizeText = value => {
      const text = normalize(value);
      if (!text) return '';
      if (
        text.includes("(function(){'use strict'") ||
        text.includes('this.gbar_=this.gbar_||{};') ||
        text.includes('WIZ_global_data') ||
        text.includes('Google Inc.')
      ) {
        return '';
      }
      return text;
    };
    const toAbsolute = value => {
      const raw = normalize(value);
      if (!raw) return '';
      try {
        return new URL(raw, location.href).toString();
      } catch {
        return raw;
      }
    };
    const dedupe = values => {
      const out = [];
      const seen = new Set();
      for (const value of values) {
        const abs = toAbsolute(value);
        if (!abs || seen.has(abs)) continue;
        seen.add(abs);
        out.push(abs);
      }
      return out;
    };
    const isVisible = el => {
      if (!el || !(el instanceof Element)) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const describeButton = el => {
      const label = normalize([
        el?.textContent || '',
        el?.getAttribute?.('aria-label') || '',
        el?.getAttribute?.('title') || ''
      ].join(' '));
      return {
        label,
        lower: label.toLowerCase(),
        disabled: Boolean(el?.disabled || el?.getAttribute?.('disabled') !== null || el?.getAttribute?.('aria-disabled') === 'true'),
        visible: isVisible(el),
      };
    };
    const isMediaLike = value =>
      /^(blob:|data:|https?:)/i.test(value) ||
      /\\.(png|jpe?g|webp|gif|bmp|svg|mp4|webm|mov|m3u8|mp3|wav|m4a|aac|ogg)(\\?|#|$)/i.test(value);
    const isPlaceholder = value =>
      /spinner|loading|placeholder|avatar|icon|emoji|favicon|logo|gemini_sparkle|lamda\\/images/i.test(value);

    const responseRoots = Array.from(
      document.querySelectorAll(
        'model-response, [data-message-author-role="assistant"], [data-response], .response-content, .message-content, [data-testid*="response" i]'
      )
    );
    const scopedRoot = (() => {
      for (let i = responseRoots.length - 1; i >= 0; i -= 1) {
        const root = responseRoots[i];
        const text = sanitizeText(root?.innerText || root?.textContent || '');
        const hasMedia = Boolean(root?.querySelector?.('img, video, audio, source, a[href], canvas'));
        if (hasMedia || text) return root;
      }
      return responseRoots.length > 0 ? responseRoots[responseRoots.length - 1] : null;
    })();
    const mediaRoot = scopedRoot;

    const pageText = sanitizeText(
      (document.querySelector('main') && document.querySelector('main').innerText) || ''
    );
    const responseText = sanitizeText(scopedRoot?.innerText || scopedRoot?.textContent || '');

    const looksLikeAvatar = value =>
      /\\/ogw\\//i.test(value) ||
      /googleusercontent\\.com\\/a\\//i.test(value) ||
      /(^|[?&=])s(32|48|64|96)(-|$)/i.test(value) ||
      /avatar|profile|favicon|logo|emoji|icon/i.test(value);

    const collectFromRoot = root => {
      if (!root) return { images: [], videos: [], audio: [], links: [] };
      const imageCandidates = Array.from(root.querySelectorAll('img')).map(img => ({
        src: img.currentSrc || img.src || img.getAttribute('src') || '',
        width: Number(img.naturalWidth || img.width || 0),
        height: Number(img.naturalHeight || img.height || 0),
      }));
      const filteredImageCandidates = imageCandidates
        .filter(item => {
          const src = toAbsolute(item.src);
          if (!src || !isMediaLike(src) || isPlaceholder(src) || looksLikeAvatar(src)) return false;
          if (item.width > 0 && item.height > 0) {
            return item.width >= 128 && item.height >= 128;
          }
          return /^(blob:|data:)/i.test(src);
        })
        .map(item => item.src)
        .filter(Boolean);
      const videoCandidates = Array.from(root.querySelectorAll('video, source'))
        .map(el => el.currentSrc || el.src || el.getAttribute?.('src') || '')
        .filter(Boolean);
      const audioCandidates = Array.from(root.querySelectorAll('audio, source'))
        .map(el => el.currentSrc || el.src || el.getAttribute?.('src') || '')
        .filter(Boolean);
      const linkCandidates = Array.from(root.querySelectorAll('a[href]'))
        .map(a => a.href || a.getAttribute('href') || '')
        .filter(Boolean);
      return {
        images: filteredImageCandidates,
        videos: videoCandidates,
        audio: audioCandidates,
        links: linkCandidates,
      };
    };

    const media = collectFromRoot(mediaRoot);
    const links = dedupe([...(media.links || [])]).filter(href => !looksLikeAvatar(href));
    const linkImages = links.filter(
      href => /\\.(png|jpe?g|webp|gif|bmp|svg)(\\?|#|$)/i.test(href) && !looksLikeAvatar(href)
    );
    const linkVideos = links.filter(href => /\\.(mp4|webm|mov|m3u8)(\\?|#|$)/i.test(href));
    const linkAudio = links.filter(href => /\\.(mp3|wav|m4a|aac|ogg)(\\?|#|$)/i.test(href));

    const images = dedupe([...(media.images || []), ...linkImages])
      .filter(src => isMediaLike(src) && !isPlaceholder(src));
    const videos = dedupe([...(media.videos || []), ...linkVideos])
      .filter(src => isMediaLike(src) && !isPlaceholder(src));
    const audio = dedupe([...(media.audio || []), ...linkAudio])
      .filter(src => isMediaLike(src) && !isPlaceholder(src));

    const controls = Array.from(document.querySelectorAll('button, [role="button"]'));
    const stopNode = controls.find(el => {
      const info = describeButton(el);
      return (
        info.visible &&
        !info.disabled &&
        (info.lower.includes('stop generating') ||
          info.lower === 'stop' ||
          info.lower.includes('generating') ||
          info.lower.includes('stop response'))
      );
    });
    const submitNode = controls.find(el => {
      const info = describeButton(el);
      if (!info.visible || info.disabled) return false;
      if (
        info.lower.includes('stop') ||
        info.lower.includes('generating') ||
        info.lower.includes('loading') ||
        info.lower.includes('upgrade')
      ) {
        return false;
      }
      return (
        info.lower.includes('send') ||
        info.lower.includes('run') ||
        info.lower.includes('submit') ||
        info.lower.includes('create')
      );
    });
    const loadingTextVisible =
      /loading nano banana|generating|creating video|creating image|making music|working on it/i.test(pageText);
    const upgradeRequired =
      /requires subscription|subscription required|upgrade your subscription|upgrade for full/i.test(
        responseText || pageText
      );
    const stoppedResponse = /you stopped this response/i.test(responseText || pageText);
    const hasUserTurn = /\\byou said\\b/i.test(responseText);
    const hasAssistantTurn = /\\bgemini said\\b/i.test(responseText);
    const waitingForAssistantTurn = hasUserTurn && !hasAssistantTurn;
    const loading = Boolean(
      (stopNode || waitingForAssistantTurn || loadingTextVisible) &&
      images.length === 0 &&
      videos.length === 0 &&
      audio.length === 0 &&
      !upgradeRequired &&
      !stoppedResponse
    );
    const ready = Boolean(
      images.length > 0 ||
      videos.length > 0 ||
      audio.length > 0 ||
      (!loading && responseText && !stoppedResponse)
    );

    return {
      loading,
      ready,
      inProgress: loading,
      status: upgradeRequired
        ? 'subscription_upgrade_required'
        : stoppedResponse
          ? 'stopped'
          : loading
            ? 'generating'
            : ready
              ? 'ready'
              : 'idle',
      response: responseText ? responseText.slice(0, 4000) : undefined,
      images: images.length > 0 ? images.slice(0, 12) : undefined,
      videos: videos.length > 0 ? videos.slice(0, 12) : undefined,
      audio: audio.length > 0 ? audio.slice(0, 12) : undefined,
      submitReady: Boolean(submitNode),
      submitLabel: submitNode ? describeButton(submitNode).label : undefined,
      stopVisible: Boolean(stopNode),
      stopLabel: stopNode ? describeButton(stopNode).label : undefined,
      stopped: stoppedResponse,
      nextAction: loading ? 'check_result' : undefined,
      ...(upgradeRequired ? { error: 'subscription_upgrade_required' } : {}),
      ...(stoppedResponse ? { error: 'response_stopped' } : {}),
    };
  })()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'Check Gemini response status',
    8000,
    tabId
  );
  if (!result) {
    return { loading: true, inProgress: true, status: 'unknown', error: 'No response data' };
  }
  return result;
};

const checkAttachmentStatus = async (windowId: string, tabId?: number) => {
  const script = `(() => {
    const root =
      document.querySelector('form') ||
      document.querySelector('main') ||
      document.body;
    const chips = Array.from(
      root.querySelectorAll(
        '[data-testid*="attachment" i], [aria-label*="attachment" i], [class*="attachment" i], [class*="chip" i]'
      )
    )
      .map(el => (el.getAttribute('aria-label') || el.textContent || '').trim())
      .filter(Boolean)
      .slice(0, 12);

    const previewImages = Array.from(
      root.querySelectorAll('img[src^="blob:"], img[src^="data:image"], img[alt*="attachment" i]')
    )
      .map(img => img.currentSrc || img.src || '')
      .filter(Boolean)
      .slice(0, 12);
    const previewVideos = Array.from(root.querySelectorAll('video, video source'))
      .map(node => node.currentSrc || node.src || '')
      .filter(Boolean)
      .slice(0, 12);

    const fileInputs = Array.from(root.querySelectorAll('input[type="file"]'));
    const fileInputHasSelection = fileInputs.some(input => {
      try {
        return !!input.files && input.files.length > 0;
      } catch {
        return false;
      }
    });

    const pendingUpload = Array.from(
      root.querySelectorAll(
        '[aria-busy="true"], [role="progressbar"], [data-testid*="upload" i], [class*="upload" i], [class*="spinner" i], [class*="loading" i]'
      )
    ).some(el => {
      const text = (el.textContent || '').toLowerCase();
      if (!text) return true;
      return /\\b(upload|attach|processing|loading|preparing)\\b/i.test(text);
    });

    return {
      attachmentCount: chips.length,
      attachmentLabels: chips,
      previewImageCount: previewImages.length,
      previewImages,
      previewVideoCount: previewVideos.length,
      previewVideos,
      fileInputCount: fileInputs.length,
      fileInputHasSelection,
      pendingUpload,
    };
  })()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'Check Gemini attachment status',
    8000,
    tabId
  );
  if (!result || typeof result !== 'object') {
    return {
      attachmentCount: 0,
      attachmentLabels: [],
      previewImageCount: 0,
      previewImages: [],
      previewVideoCount: 0,
      previewVideos: [],
      fileInputCount: 0,
      fileInputHasSelection: false,
      pendingUpload: false,
    };
  }
  const record = result as Record<string, unknown>;
  return {
    attachmentCount:
      typeof record.attachmentCount === 'number' ? Math.max(0, record.attachmentCount) : 0,
    attachmentLabels: Array.isArray(record.attachmentLabels)
      ? record.attachmentLabels
          .filter(value => typeof value === 'string')
          .map(value => value.trim())
          .filter(Boolean)
      : [],
    previewImageCount:
      typeof record.previewImageCount === 'number' ? Math.max(0, record.previewImageCount) : 0,
    previewImages: Array.isArray(record.previewImages)
      ? record.previewImages
          .filter(value => typeof value === 'string')
          .map(value => value.trim())
          .filter(Boolean)
      : [],
    previewVideoCount:
      typeof record.previewVideoCount === 'number' ? Math.max(0, record.previewVideoCount) : 0,
    previewVideos: Array.isArray(record.previewVideos)
      ? record.previewVideos
          .filter(value => typeof value === 'string')
          .map(value => value.trim())
          .filter(Boolean)
      : [],
    fileInputCount:
      typeof record.fileInputCount === 'number' ? Math.max(0, record.fileInputCount) : 0,
    fileInputHasSelection: record.fileInputHasSelection === true,
    pendingUpload: record.pendingUpload === true,
  };
};

const searchConversations = async (
  windowId: string,
  query: string,
  openFirst: boolean,
  tabId?: number
) => {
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
  if (${openFirst ? 'true' : 'false'} && firstMatchEl) {
    firstMatchEl.click();
    opened = true;
  }

  return { query: ${JSON.stringify(query)}, count: matches.length, matches, opened };
})()`;

  return runBrowserScript(windowId, script, 'Search Gemini conversations', 8000, tabId);
};

const attachImage = async (windowId: string, imagePath: string, tabId?: number) => {
  if (!fs.existsSync(imagePath)) {
    return { attached: false, error: `File not found at ${imagePath}` };
  }
  const ext = path.extname(imagePath).toLowerCase();
  const isVideoFile = ['.mp4', '.mov', '.webm', '.m4v', '.avi', '.mkv'].includes(ext);
  const expectedMedia = isVideoFile ? 'video' : 'image';

  const ensureFileInputScript = `(() => {
  const expectedMedia = ${JSON.stringify(expectedMedia)};
  const clearMarkers = () => {
    document
      .querySelectorAll('input[type="file"][data-aglit-upload-target="true"]')
      .forEach(el => el.removeAttribute('data-aglit-upload-target'));
  };
  const isVisible = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    } catch {
      return true;
    }
  };
  const scoreInput = (input) => {
    const accept = String(input.getAttribute('accept') || '').toLowerCase();
    let score = 0;
    if (isVisible(input)) score += 20;
    if (!accept) score += 4;
    if (accept.includes(expectedMedia)) score += 30;
    if (expectedMedia === 'video' && accept.includes('image') && !accept.includes('video')) score -= 10;
    if (expectedMedia === 'image' && accept.includes('video') && !accept.includes('image')) score -= 10;
    return score;
  };
  const pickInput = () => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    if (!inputs.length) return null;
    inputs.sort((a, b) => scoreInput(b) - scoreInput(a));
    return inputs[0];
  };
  const clickUploadButton = () => {
    const candidates = Array.from(document.querySelectorAll('button, [role="button"], label, a'));
    const picked = candidates.find((el) => {
      const text = String(el.textContent || '').toLowerCase();
      const aria = String(el.getAttribute?.('aria-label') || '').toLowerCase();
      const title = String(el.getAttribute?.('title') || '').toLowerCase();
      const combined = [text, aria, title].join(' ');
      if (!combined.trim()) return false;
      return (
        combined.includes('upload') ||
        combined.includes('attach') ||
        combined.includes('file') ||
        combined.includes('media') ||
        combined.includes('image') ||
        combined.includes('video') ||
        combined.includes('plus') ||
        combined.includes('add')
      );
    });
    if (!picked) return false;
    try {
      picked.click();
      return true;
    } catch {
      return false;
    }
  };

  clearMarkers();
  let input = pickInput();
  let clicked = false;
  if (!input) {
    clicked = clickUploadButton();
  }
  if (!input) {
    input = pickInput();
  }
  if (input) {
    input.setAttribute('data-aglit-upload-target', 'true');
    return {
      found: true,
      clicked,
      selector: 'input[type="file"][data-aglit-upload-target="true"]',
      accept: String(input.getAttribute('accept') || ''),
    };
  }
  return { found: false, clicked, selector: null, accept: '' };
})()`;

  const pickerState = await runBrowserScript(
    windowId,
    ensureFileInputScript,
    'Prepare Gemini file input',
    8000,
    tabId
  );
  await sleep(300);
  await runBrowserScript(
    windowId,
    ensureFileInputScript,
    'Refresh Gemini file input target',
    8000,
    tabId
  ).catch(() => null);

  const preferred = typeof pickerState?.selector === 'string' ? pickerState.selector : null;
  const selectors = [
    preferred,
    expectedMedia === 'video'
      ? 'input[type="file"][accept*="video" i]'
      : 'input[type="file"][accept*="image" i]',
    'input[type="file"][accept*="image" i], input[type="file"][accept*="video" i]',
    'input[type="file"]',
  ].filter((value, index, arr): value is string => Boolean(value) && arr.indexOf(value) === index);

  let selectResult: unknown;
  let selectorUsed: string | undefined;
  let attachmentStatus: Record<string, unknown> | undefined;
  let attached = false;
  for (const selector of selectors) {
    try {
      const selectResponse = await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'select_file',
          windowId,
          ...(typeof tabId === 'number' ? { tabId } : {}),
          filePath: imagePath,
          selector,
        },
        reason: 'Attach file in Gemini',
        timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
      });
      selectResult = sanitizeBrowserSelectFileResult(unwrapToolResult(selectResponse));
      selectorUsed = selector;
      await sleep(250);
      attachmentStatus = await checkAttachmentStatus(windowId, tabId).catch(() => undefined);
      const hasSelection =
        attachmentStatus &&
        ((attachmentStatus as any).fileInputHasSelection === true ||
          ((attachmentStatus as any).attachmentCount ?? 0) > 0 ||
          ((attachmentStatus as any).previewImageCount ?? 0) > 0 ||
          ((attachmentStatus as any).previewVideoCount ?? 0) > 0 ||
          (attachmentStatus as any).pendingUpload === true);
      if (hasSelection || (selectResult as any)?.success === true) {
        attached = true;
        break;
      }
    } catch (error) {
      selectResult = {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    attached,
    method: pickerState?.clicked ? 'button' : 'direct-or-select',
    expectedMedia,
    selectorUsed,
    pickerState,
    selectResult,
    attachmentStatus,
  };
};

const openNewChat = async (windowId: string, tabId?: number) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/app\"]',
    'button[aria-label*=\"New chat\" i]',
    'button[aria-label*=\"New\" i]'
  ];
  for (const selector of candidates) {
    const el = document.querySelector(selector);
    if (el) {
      el.click();
      return { clicked: true, selector };
    }
  }
  return { clicked: false };
})()`;

  return runBrowserScript(windowId, script, 'Open Gemini new chat', 8000, tabId);
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastRequestedAction = input.action;

  // For the CDP click demo, prefer reusing an existing browser session instead of launching a new one.
  // This keeps execution under the default tool response soft-timeout (10s) during tests.
  let effectiveWindowId = input.windowId;
  if (input.action === 'cdp_click_demo' && !effectiveWindowId) {
    try {
      const listResponse = await runTool({
        toolName: 'p1_browser',
        args: { action: 'list' },
        reason: 'List browser sessions (cdp_click_demo fast path)',
        timeoutMs: 3000,
      });
      const listResult = unwrapToolResult(listResponse) || {};
      const browsers = Array.isArray((listResult as any).browsers)
        ? (listResult as any).browsers
        : [];
      const match = browsers.find((browser: any) => typeof browser?.windowId === 'string');
      if (typeof match?.windowId === 'string' && match.windowId.trim()) {
        effectiveWindowId = match.windowId.trim();
      }
    } catch {
      effectiveWindowId = input.windowId;
    }
  }

  const navInput: NormalizedInput = effectiveWindowId
    ? { ...input, windowId: effectiveWindowId }
    : input;

  if (input.action === 'check_status') {
    const targetWindowId = input.windowId;
    const targetTabId = typeof input.tabId === 'number' ? input.tabId : undefined;
    if (typeof targetTabId !== 'number') {
      throw new Error(
        'Unable to resolve Gemini tab for check_status. Provide tabId explicitly or run open first.'
      );
    }
    if (!targetWindowId) {
      throw new Error(
        'Unable to resolve Gemini window for check_status. Provide windowId explicitly or run open first.'
      );
    }

    const data = await checkResponseStatus(targetWindowId, targetTabId);

    const output: GeminiToolOutput = {
      success: true,
      action: input.action,
      windowId: targetWindowId,
      tabId: String(targetTabId),
      data,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  }

  const targetUrl =
    navInput.action === 'open_settings'
      ? `${BASE_URL}/settings`
      : navInput.action === 'cdp_click_demo'
        ? 'about:blank'
        : BASE_URL;
  const shouldNavigate =
    !navInput.windowId ||
    navInput.action === 'open' ||
    navInput.action === 'open_settings' ||
    navInput.action === 'google_login_assist';
  const nav: NavigationResult = shouldNavigate
    ? await navigateTo(targetUrl, navInput, 'Open Gemini')
    : (() => {
        if (!navInput.windowId || typeof navInput.tabId !== 'number') {
          throw new Error('tabId or windowId is required when skipping navigation.');
        }
        return {
          windowId: navInput.windowId,
          tabId: navInput.tabId,
          url: targetUrl,
        };
      })();

  if (navInput.waitMs) {
    await sleep(navInput.waitMs);
  }

  let data: GeminiToolOutput['data'] | undefined;

  if (navInput.action === 'open' || navInput.action === 'check_login') {
    data = await runCheckLoginAction(nav.windowId, windowId =>
      checkGeminiLoginState(windowId, nav.tabId)
    );
  } else if (navInput.action === 'check_result') {
    data = await runCheckResultAction(nav.windowId, {
      checkResponseStatus: windowId => checkResponseStatus(windowId, nav.tabId),
      checkAttachmentStatus: windowId => checkAttachmentStatus(windowId, nav.tabId),
    });
  } else if (navInput.action === 'upload_image') {
    data = await runUploadImageAction(nav.windowId, navInput.imagePath, {
      attachImage: (windowId, imagePath) => attachImage(windowId, imagePath, nav.tabId),
      sleep,
      checkAttachmentStatus: windowId => checkAttachmentStatus(windowId, nav.tabId),
    });
  } else if (navInput.action === 'submit_prompt') {
    data = await runSubmitPromptAction(nav.windowId, navInput.prompt, (windowId, prompt, options) =>
      sendPrompt(windowId, prompt, options, nav.tabId)
    );
  } else if (navInput.action === 'attach_image') {
    if (!navInput.imagePath) {
      throw new Error('imagePath is required for attach_image action.');
    }
    if (!navInput.prompt) {
      throw new Error('prompt is required for attach_image action.');
    }
    const attachResult = await attachImage(nav.windowId, navInput.imagePath, nav.tabId);
    const sendResult = await sendPrompt(
      nav.windowId,
      navInput.prompt,
      {
        submit: navInput.submit,
      },
      nav.tabId
    );
    ensurePromptSent('attach_image', sendResult);
    data = {
      ...attachResult,
      promptSent: Boolean(sendResult?.sent),
      sendResult,
    };

    if (navInput.waitForResponse) {
      await sleep(2000);
      const responseResult = await waitForResponse(
        nav.windowId,
        navInput.responseTimeoutMs,
        nav.tabId,
        'text'
      );
      data = { ...data, ...responseResult };
    }
  } else if (navInput.action === 'new_chat') {
    data = await openNewChat(nav.windowId, nav.tabId);
  } else if (navInput.action === 'cdp_click_demo') {
    let title: string | undefined;
    let points = navInput.demoPoints;

    if (!navInput.demoSkipSetup || !points?.textarea) {
      // Keep this fast: execute_javascript capture is expensive, so do DOM install + point lookup in one call.
      const setup = await runBrowserScript(
        nav.windowId,
        `(() => {
          document.open();
          document.write(${JSON.stringify(CDP_DEMO_HTML)});
          document.close();

          const center = (el) => {
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
          };

          const t = document.querySelector('#t');
          const b = document.querySelector('#b');
          if (!t || !b) return { ok: false, error: 'demo elements missing' };

          return { ok: true, textarea: center(t), button: center(b), title: document.title };
        })()`,
        'Setup CDP click demo and compute points',
        8000
      );

      if (!setup || setup.ok !== true) {
        const err = typeof setup?.error === 'string' ? setup.error : 'Failed to setup demo';
        throw new Error(err);
      }

      title = typeof setup?.title === 'string' ? setup.title : undefined;
      points = {
        textarea:
          typeof setup?.textarea?.x === 'number' && typeof setup?.textarea?.y === 'number'
            ? { x: setup.textarea.x, y: setup.textarea.y }
            : undefined,
        button:
          typeof setup?.button?.x === 'number' && typeof setup?.button?.y === 'number'
            ? { x: setup.button.x, y: setup.button.y }
            : undefined,
      };
    }

    const tx = points?.textarea?.x;
    const ty = points?.textarea?.y;
    if (typeof tx !== 'number' || typeof ty !== 'number') {
      throw new Error('Demo textarea point missing');
    }

    await browserClick(nav.windowId, tx, ty, 'Browser click demo textarea', nav.tabId);
    await browserTypeText(
      nav.windowId,
      'hello-from-cdp',
      { submit: true, clear: true },
      'Browser type demo text + Enter',
      nav.tabId
    );

    if (navInput.demoClickButton) {
      const bx = points?.button?.x;
      const by = points?.button?.y;
      if (typeof bx === 'number' && typeof by === 'number') {
        await browserClick(nav.windowId, bx, by, 'Browser click demo button', nav.tabId);
      }
    }

    data = {
      title,
      points,
      typed: 'hello-from-cdp',
    };
  } else if (navInput.action === 'ask' || navInput.action === 'send_chat') {
    if (!navInput.prompt) {
      if (navInput.action === 'send_chat' && (navInput.submitOnly || navInput.submit === true)) {
        const submitResult = await submitPendingPrompt(nav.windowId, nav.tabId);
        ensurePromptSent(`${navInput.action} submit-only`, submitResult);
        data = { ...submitResult };
        if (navInput.waitForResponse) {
          const responseResult = await waitForResponse(
            nav.windowId,
            navInput.responseTimeoutMs,
            nav.tabId,
            'text'
          );
          data = { ...data, ...responseResult };
        }
      } else {
        throw new Error('prompt is required for ask/send_chat action.');
      }
    } else {
      const sendResult = await sendPrompt(
        nav.windowId,
        navInput.prompt,
        {
          submit: navInput.submit,
        },
        nav.tabId
      );
      ensurePromptSent(navInput.action, sendResult);
      data = { ...sendResult };

      if (navInput.waitForResponse) {
        const responseResult = await waitForResponse(
          nav.windowId,
          navInput.responseTimeoutMs,
          nav.tabId,
          'text'
        );
        data = { ...data, ...responseResult };
      }
    }
  } else if (
    navInput.action === 'generate_image' ||
    navInput.action === 'generate_video' ||
    navInput.action === 'generate_audio'
  ) {
    if (!navInput.prompt) {
      throw new Error('prompt is required for media generation actions.');
    }
    const prefix =
      navInput.action === 'generate_video'
        ? 'Generate a short video:'
        : navInput.action === 'generate_audio'
          ? 'Generate audio:'
          : 'Generate an image:';
    const generationPrompt = navInput.prompt.toLowerCase().includes('generate')
      ? navInput.prompt
      : `${prefix} ${navInput.prompt}`;

    const freshChatResult = await openNewChat(nav.windowId, nav.tabId).catch(() => ({
      clicked: false,
    }));
    await sleep(700);

    const sendResult = await sendPrompt(
      nav.windowId,
      generationPrompt,
      {
        submit: navInput.submit,
      },
      nav.tabId
    );
    ensurePromptSent(navInput.action, sendResult);
    data = {
      ...(freshChatResult && typeof freshChatResult === 'object'
        ? { newChat: freshChatResult }
        : {}),
      ...sendResult,
    };

    if (navInput.waitForResponse) {
      const responseResult = await waitForResponse(
        nav.windowId,
        navInput.responseTimeoutMs,
        nav.tabId,
        navInput.action === 'generate_video'
          ? 'video'
          : navInput.action === 'generate_audio'
            ? 'audio'
            : 'image'
      );
      data = { ...data, ...responseResult };
    }
  } else if (navInput.action === 'search_conversations') {
    if (!navInput.query) {
      throw new Error('query is required for search_conversations action.');
    }
    data = await searchConversations(nav.windowId, navInput.query, navInput.openFirst, nav.tabId);
  } else if (navInput.action === 'google_login_assist') {
    data = await runGoogleLoginAssist(nav.windowId, navInput.continueUrl || BASE_URL, nav.tabId);
  }

  const view = navInput.returnView
    ? await captureView(nav.appId, 'Capture Gemini view')
    : undefined;

  const output: GeminiToolOutput = {
    success: true,
    action: navInput.action,
    prompt: navInput.prompt,
    query: navInput.query,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    ...(typeof nav.tabId === 'number' ? { tabId: String(nav.tabId) } : {}),
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_gemini] Failed:', error);
  const output: GeminiToolOutput = {
    success: false,
    action: lastRequestedAction,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
