#!/usr/bin/env -S npx ts-node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { MeshyWebToolInput, MeshyWebToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import {
  resolveAgentId,
  resolveSessionId,
  runTool,
  sleep,
  unwrapToolResult,
  finalizeWebToolOutput,
} from './shared/runtime';
import { runOpenAction } from './actions/open';
import { runLoginAction } from './actions/login';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';
import { runOpenAssetAction } from './actions/open-asset';
import { runCreate3dFromTextAction } from './actions/create-3d-from-text';
import { runListAssetsAction } from './actions/list-assets';
import { runCreate3dFromImageAction } from './actions/create-3d-from-image';
import { runTextureWithImagesAction } from './actions/texture-with-images';
import { runDownloadAssetAction } from './actions/download-asset';
import { runDownloadAllAssetsAction } from './actions/download-all-assets';
import { runRigHumanoidAction } from './actions/rig-humanoid';

type MeshyAction = MeshyWebToolInput['action'] | 'google_login_assist';

type NavigationResult = {
  windowId: string;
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

type MeshyToolOutput = Omit<MeshyWebToolOutput, 'data'> & {
  taskId?: string;
  taskUrl?: string;
  sourceTaskId?: string;
  taskResolution?: string;
  data?: Record<string, unknown>;
};

// Prefer the modern SPA entrypoint. Meshy will redirect as needed when logged out.
const BASE_URLS = [
  'https://app.meshy.ai/assets',
  'https://app.meshy.ai',
  'https://meshy.ai',
  'https://www.meshy.ai/workspace',
  'https://www.meshy.ai/discover',
];
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 15000;
const TOOL_TIMEOUT_MS = 90000;

const DEFAULT_MAX_WAIT_MS = 3 * 60 * 1000;
const DEFAULT_POLL_MS = 1000;
const MAX_TOOL_WAIT_MS = 12 * 60 * 1000;
const DOWNLOAD_PROGRESS_TIMEOUT_MS = 3 * 60 * 1000;
const NEW_ASSET_DISCOVERY_TIMEOUT_MS = 25 * 1000;
const ACCOUNT_COMPLETION_CLARIFICATION_HINT =
  'Meshy onboarding/survey is still blocking generation after automatic completion attempts. Ask the user to finish Meshy account setup in the open browser tab, then continue. Use p1_system action="request_clarification" to ask for that confirmation.';

const buildAccountCompletionError = (detail?: string): Error => {
  const suffix = detail ? ` ${detail}` : '';
  return new Error(
    `Meshy account setup is still blocking generation.${suffix} ${ACCOUNT_COMPLETION_CLARIFICATION_HINT}`.trim()
  );
};

type MeshySessionState = {
  version: 1;
  updatedAt: string;
  windowId?: string;
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return normalized.includes('timed out') || normalized.includes('timeout');
};

const MESHY_LOGIN_HINT =
  'Hint: make sure you are logged in to meshy.ai in the opened browser window.';
const THREE_JS_3D_FALLBACK_HINT =
  'Fallback hint: if 3D web tools keep failing, create the model directly in Three.js (legacy fallback).';

const withMeshyFailureHints = (message: unknown): string => {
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
    result = `${result} ${MESHY_LOGIN_HINT}`;
  }
  const fallbackLowered = result.toLowerCase();
  if (!(fallbackLowered.includes('three.js') || fallbackLowered.includes('3js'))) {
    result = `${result} ${THREE_JS_3D_FALLBACK_HINT}`;
  }
  return result;
};

const getDefaultUserDataPath = (): string => {
  if (process.env.AGLIT_USER_DATA_PATH && process.env.AGLIT_USER_DATA_PATH.trim()) {
    return process.env.AGLIT_USER_DATA_PATH.trim();
  }
  const platform = process.platform;
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  }
  return path.join(os.homedir(), '.config', 'aglit-ai-dev');
};

const getSessionStatePath = (agentId: string, sessionId: string): string => {
  const userData = getDefaultUserDataPath();
  return path.join(
    userData,
    'agents',
    agentId,
    'sessions',
    sessionId,
    'tool-state',
    'custom_web_meshy_ai.json'
  );
};

const readSessionState = (agentId: string, sessionId: string): MeshySessionState | null => {
  try {
    const p = getSessionStatePath(agentId, sessionId);
    if (!fs.existsSync(p)) return null;
    const raw = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if ((parsed as any).version !== 1) return null;
    return parsed as MeshySessionState;
  } catch {
    return null;
  }
};

const writeSessionState = (agentId: string, sessionId: string, state: MeshySessionState) => {
  try {
    const p = getSessionStatePath(agentId, sessionId);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(state, null, 2) + '\n', 'utf8');
  } catch {
    // ignore
  }
};

const getSessionDebugArtifactsDir = (agentId: string, sessionId: string): string => {
  const userData = getDefaultUserDataPath();
  return path.join(
    userData,
    'agents',
    agentId,
    'sessions',
    sessionId,
    'artifacts',
    'custom_web_meshy_ai'
  );
};

const writeSessionDebugArtifact = (
  agentId: string,
  sessionId: string,
  label: string,
  payload: unknown
): string | null => {
  try {
    const dir = getSessionDebugArtifactsDir(agentId, sessionId);
    fs.mkdirSync(dir, { recursive: true });
    const safeLabel = String(label || 'debug')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = path.join(dir, `${stamp}_${safeLabel || 'debug'}.json`);
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    return filePath;
  } catch {
    return null;
  }
};

const getBrowserCapturePaths = (
  agentId: string,
  sessionId: string,
  windowId: string | undefined
) => {
  if (!windowId) return null;
  const root = path.join(
    getDefaultUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId,
    'browsers',
    windowId
  );
  return {
    browserCaptureDir: root,
    pageHtmlPath: path.join(root, 'index.html'),
    consoleLogsPath: path.join(root, 'console-logs.json'),
    networkRequestsDir: path.join(root, 'network-requests'),
  };
};
type NormalizedInput = MeshyWebToolInput & {
  action: MeshyAction;
  taskId?: string;
  waitMs: number;
  returnView: boolean;
  maxWaitMs: number;
  pollIntervalMs: number;
  format: NonNullable<MeshyWebToolInput['format']>;
  mode: 'await' | 'start';
  openInAvatar: boolean;
  limit?: number;
  scrollPages?: number;
  openCount?: number;
  timeoutMs?: number;
  reuseWindowId: boolean;
  forceRelogin: boolean;
};
const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as MeshyAction;
  const allowed: MeshyAction[] = [
    'open',
    'login',
    'google_login_assist',
    'open_asset',
    'create_3d_from_text',
    'create_3d_from_image',
    'texture_with_images',
    'list_assets',
    'download_asset',
    'download_all_assets',
    'rig_humanoid',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const maxWaitMs = parseNumber((raw as any).maxWaitMs);
  const pollIntervalMs = parseNumber((raw as any).pollIntervalMs);
  // Default to GLB so users get a textured/colored model when available.
  // (STL is geometry-only and will always appear untextured.)
  const fmtRaw = (parseString((raw as any).format) || 'glb').toLowerCase();
  const fmt =
    fmtRaw === 'glb' ||
    fmtRaw === 'fbx' ||
    fmtRaw === 'obj' ||
    fmtRaw === 'stl' ||
    fmtRaw === 'usdz'
      ? fmtRaw
      : 'any';
  const shouldWaitForCompletion = parseBoolean((raw as any).shouldWaitForCompletion);
  const modeRaw = (parseString((raw as any).mode) || '').toLowerCase();
  const mode =
    modeRaw === 'start'
      ? 'start'
      : modeRaw === 'await'
        ? 'await'
        : shouldWaitForCompletion === false
          ? 'start'
          : 'await';
  const timeoutOverride = parseNumber((raw as any).timeoutMs);
  const limit = parseNumber((raw as any).limit);
  const scrollPages = parseNumber((raw as any).scrollPages);
  const openCount = parseNumber((raw as any).openCount);
  const reuseWindowId = parseBoolean((raw as any).reuseWindowId) ?? false;

  return {
    ...(raw as any),
    action,
    prompt: parseString((raw as any).prompt),
    // Compatibility alias: some callers still send `imagePath`.
    imageFilePath: parseString((raw as any).imageFilePath) || parseString((raw as any).imagePath),
    imageUrl: parseString((raw as any).imageUrl),
    textureImageFilePaths: Array.isArray((raw as any).textureImageFilePaths)
      ? ((raw as any).textureImageFilePaths as unknown[]).map(parseString).filter(Boolean)
      : undefined,
    textureImageUrls: Array.isArray((raw as any).textureImageUrls)
      ? ((raw as any).textureImageUrls as unknown[]).map(parseString).filter(Boolean)
      : undefined,
    assetUrl: parseString((raw as any).assetUrl),
    taskId: parseString((raw as any).taskId),
    downloadTextures: parseBoolean((raw as any).downloadTextures),
    maxWaitMs:
      maxWaitMs && maxWaitMs >= 1000
        ? Math.min(Math.max(1000, Math.floor(maxWaitMs)), MAX_TOOL_WAIT_MS)
        : DEFAULT_MAX_WAIT_MS,
    pollIntervalMs:
      pollIntervalMs && pollIntervalMs >= 250
        ? Math.min(Math.max(250, Math.floor(pollIntervalMs)), 10000)
        : DEFAULT_POLL_MS,
    windowId: parseString((raw as any).windowId),
    browserType: parseString((raw as any).browserType) as any,
    displayNumber: parseNumber((raw as any).displayNumber),
    // Allow explicit 0ms waits.
    waitMs: waitMs !== undefined && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean((raw as any).returnView) ?? false,
    format: fmt as any,
    mode,
    openInAvatar: parseBoolean((raw as any).openInAvatar) ?? false,
    limit:
      limit !== undefined && limit >= 1 ? Math.min(Math.max(1, Math.floor(limit)), 500) : undefined,
    scrollPages:
      scrollPages !== undefined && scrollPages >= 0
        ? Math.min(Math.max(0, Math.floor(scrollPages)), 50)
        : undefined,
    openCount:
      openCount !== undefined && openCount >= 0
        ? Math.min(Math.max(0, Math.floor(openCount)), 20)
        : undefined,
    timeoutMs:
      timeoutOverride && timeoutOverride >= 60000
        ? Math.min(Math.max(60000, Math.floor(timeoutOverride)), MAX_TOOL_WAIT_MS)
        : undefined,
    reuseWindowId,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      code,
      auto_download_data_url: true,
    },
    reason,
    timeoutMs: TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response);
  if (result && typeof result === 'object') {
    const anyResult = result as any;
    if (anyResult.returnValue !== undefined) return anyResult.returnValue;
    const structured = anyResult.structuredResponse;
    if (structured && typeof structured === 'object' && (structured as any).result !== undefined) {
      return (structured as any).result;
    }
  }
  return (result as any)?.result ?? result;
};

const installNoNewTabGuard = async (windowId: string) => {
  // Keep this as a no-op so Meshy can open dedicated tabs/windows when needed.
  return { installed: false, disabled: true, windowId };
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
    // ignore
  }
  return {};
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean
): Promise<NavigationResult> => {
  let navResponse: unknown;
  try {
    navResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
        ...(input.windowId ? { windowId: input.windowId } : {}),
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason,
      timeoutMs: TOOL_TIMEOUT_MS,
    });
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      return { windowId: input.windowId || 'pending', url };
    }
    throw error;
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) throw new Error('Browser windowId missing after navigation.');
  // Keep tool-local browser context aligned with what the browser layer actually used.
  // This avoids stream desync when the provider resolves to a different tab/window.
  (input as any).windowId = String(windowId);

  let resolvedUrl = navResult.url || url;
  let resolvedTitle = navResult.title;
  const pageInfo = await getPageInfo(windowId, 'Check Meshy navigation');
  if (pageInfo.url) resolvedUrl = pageInfo.url;
  if (pageInfo.title) resolvedTitle = pageInfo.title;

  return {
    windowId,
    appId: navResult.appId,
    url: resolvedUrl,
    title: resolvedTitle,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
    timeoutMs: TOOL_TIMEOUT_MS,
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
    timeoutMs: TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response) || {};
  return typeof (result as any).screenshotPath === 'string' && (result as any).screenshotPath.trim()
    ? String((result as any).screenshotPath).trim()
    : undefined;
};

const getOrigin = (maybeUrl: string | undefined): string => {
  try {
    if (!maybeUrl) return 'https://www.meshy.ai';
    const u = new URL(maybeUrl);
    // Keep the active Meshy host (www/app) so we stay within the authenticated session context.
    if (/meshy\.ai$/i.test(u.hostname)) return u.origin;
    return u.origin;
  } catch {
    return 'https://www.meshy.ai';
  }
};

const normalizeToMeshyTaskUrl = (origin: string, url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const raw = String(url);
  // Already a task page. Preserve host to avoid crossing auth contexts between app/www.
  const directTask = raw.match(
    /\/(?:task|tasks)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  if (directTask?.[1]) {
    try {
      const u = new URL(raw);
      u.pathname = `/task/${directTask[1]}`;
      return u.toString();
    } catch {
      return `${getOrigin(origin)}/task/${directTask[1]}`;
    }
  }
  // Preview resources often include /tasks/<uuid>/... on api/cdn hosts.
  const m = raw.match(/\/tasks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i);
  if (m?.[1]) {
    try {
      const u = new URL(`/task/${m[1]}`, origin || 'https://app.meshy.ai');
      return u.toString();
    } catch {
      return `${getOrigin(origin)}/task/${m[1]}`;
    }
  }
  return raw;
};

const workspaceUrl = (origin: string, fragment?: string): string => {
  const u = new URL('/workspace', origin);
  if (fragment) u.hash = fragment;
  return u.toString();
};

const assetsUrl = (origin: string): string => {
  // Meshy’s SPA has multiple entrypoints; /assets tends to be the most reliable “non-blank” page
  // (and is where the user can confirm login status quickly).
  return new URL('/assets', origin).toString();
};

const workspaceQueryUrl = (origin: string, query: string): string => {
  const u = new URL('/workspace', origin);
  u.search = query.startsWith('?') ? query : `?${query}`;
  return u.toString();
};

const pageLooksNonEmpty = async (windowId: string): Promise<boolean> => {
  const script = `(() => {
  const text = (document.body && document.body.innerText) ? document.body.innerText.trim() : '';
  // Treat a very small body as "empty" (blank, failed script load, etc).
  return { len: text.length, title: document.title || '' };
})()`;
  const result = await runBrowserScript(windowId, script, 'Check Meshy page non-empty');
  const len = typeof (result as any)?.len === 'number' ? (result as any).len : 0;
  return len >= 40;
};

const pageLooksNotFound = async (windowId: string): Promise<boolean> => {
  const script = `(() => {
  const t = String(document.body?.innerText || '').toLowerCase();
  const title = String(document.title || '').toLowerCase();
  // Meshy 404 screen usually contains "Oops, page not found" + a "404" glyph.
  if (t.includes('page not found') || t.includes('oops')) return true;
  if (title.includes('404') && t.length < 2000) return true;
  // If the UI is totally blank, treat as "bad page" too.
  if (t.trim().length < 20 && (title.includes('404') || title.includes('not found'))) return true;
  return false;
})()`;
  const result = await runBrowserScript(windowId, script, 'Detect Meshy 404/empty page');
  return Boolean(result);
};

const looksLikeUuid = (value: string | undefined): boolean => {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
};

const extractTaskIdFromAnything = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const raw = value.trim();
  if (!raw) return undefined;
  if (looksLikeUuid(raw)) return raw;
  const m1 = raw.match(
    /\/(?:task|tasks)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
  );
  if (m1?.[1]) return m1[1];
  const m2 = raw.match(
    /\/tasks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i
  );
  if (m2?.[1]) return m2[1];
  try {
    const u = new URL(raw);
    const q =
      u.searchParams.get('taskId') ||
      u.searchParams.get('task_id') ||
      u.searchParams.get('id') ||
      u.searchParams.get('task');
    if (q && looksLikeUuid(q)) return q;
  } catch {
    // ignore
  }
  return undefined;
};

const setLibrarySearchQuery = async (windowId: string, query: string) => {
  const script = `(() => {
  const q = ${JSON.stringify(query)};
  const lower = (s) => (s || '').toLowerCase();
  const inputs = Array.from(document.querySelectorAll('input[type="text"], input:not([type]), input[type="search"]'))
    .filter(el => el instanceof HTMLInputElement);
  const pick = inputs.find(el => {
    const ph = lower(el.getAttribute('placeholder') || '');
    const aria = lower(el.getAttribute('aria-label') || '');
    const name = lower(el.getAttribute('name') || '');
    const combined = [ph, aria, name].join(' ');
    return combined.includes('search');
  }) || inputs[0];

  if (!pick) return { ok: false };
  try {
    pick.focus();
    pick.value = q;
    pick.dispatchEvent(new Event('input', { bubbles: true }));
    pick.dispatchEvent(new Event('change', { bubbles: true }));
  } catch {}
  return { ok: true };
})()`;
  await runBrowserScript(windowId, script, 'Set Meshy library search query').catch(() => null);
};

const normalizeAssetSelectionResult = (
  clickedRaw: unknown
): { clicked: boolean; [k: string]: any } => {
  if (clickedRaw && typeof clickedRaw === 'object') {
    return clickedRaw as any;
  }
  if (typeof clickedRaw === 'string') {
    try {
      const parsed = JSON.parse(clickedRaw);
      if (parsed && typeof parsed === 'object') {
        return parsed as any;
      }
    } catch {
      return { clicked: false, raw: clickedRaw };
    }
  }
  return { clicked: false };
};

const openAssetByTaskIdViaLibrary = async (
  input: NormalizedInput,
  windowId: string,
  taskId: string
): Promise<{ opened: boolean; clicked?: any; url?: string }> => {
  await ensureLibraryPage(input, windowId);
  await setLibrarySearchQuery(windowId, taskId);
  await sleep(650);
  const clickedRaw = await clickAssetByTaskId(windowId, taskId).catch(() => null);
  const clicked: any = normalizeAssetSelectionResult(clickedRaw);
  await sleep(1200);
  const url = await getCurrentUrl(windowId);
  const opened = Boolean((clicked as any)?.clicked);
  return { opened, clicked, url };
};

const pickBaseUrl = async (input: NormalizedInput): Promise<NavigationResult> => {
  // Try app.meshy.ai first, then meshy.ai. Pick whichever yields a usable page.
  let last: NavigationResult | null = null;
  for (const base of BASE_URLS) {
    try {
      const nav = await navigateTo(base, input, 'Open Meshy', true);
      last = nav;
      const info = await getPageInfo(nav.windowId, 'Confirm Meshy base URL');
      const notFound = await pageLooksNotFound(nav.windowId).catch(() => false);
      if (
        info.url &&
        /meshy\.ai/i.test(info.url) &&
        (await pageLooksNonEmpty(nav.windowId)) &&
        !notFound
      ) {
        return { ...nav, url: info.url, title: info.title ?? nav.title };
      }
    } catch {
      // try next
    }
  }
  if (last) return last;
  return await navigateTo(BASE_URLS[0]!, input, 'Open Meshy', false);
};

const ensureLoggedInOrExplain = async (
  windowId: string
): Promise<{ ok: boolean; reason?: string }> => {
  const script = `(() => {
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const lower = (s) => (s || '').toLowerCase();
  const normalize = (s) =>
    lower(String(s || ''))
      .replace(/[\\u2018\\u2019]/g, "'")
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const rawBody = String(document.body?.innerText || '');
  const bodyText = lower(rawBody);
  const bodyTextNormalized = normalize(rawBody);
  const title = lower(document.title || '');

  // Treat obvious 404/blank states as not-ready so callers can recover by navigating to a stable page.
  const looksNotFound =
    bodyText.includes('page not found') ||
    bodyText.includes('oops') ||
    title.includes('404') ||
    (bodyText.trim().length < 20 && (title.includes('not found') || title.includes('404')));
  if (looksNotFound) {
    return { ok: false, reason: 'bad_page' };
  }
  if (rawBody.trim().length < 40) {
    return { ok: false, reason: 'empty_page' };
  }
  const completionHints = [
    'account completion',
    'complete your account',
    'complete account setup',
    'finish account setup',
    'complete your profile',
    'finish setting up your profile',
    'complete registration',
    'finish onboarding',
    'verify your email',
    'quick survey',
    'quick questions',
    'tell us about yourself',
    'how do you want to use meshy',
    'how will you use meshy',
    'what will you use meshy for',
    'we ll customize features and plans for you',
    "we'll customize features and plans for you",
    'well customize features and plans for you',
    'complete this survey',
  ];
  const normalizedHints = completionHints.map(normalize);
  const needsCompletion =
    completionHints.some(h => bodyText.includes(h)) ||
    normalizedHints.some(h => h && bodyTextNormalized.includes(h));
  if (needsCompletion) {
    return { ok: false, reason: 'account_completion' };
  }

  const looksLoggedOut =
    bodyText.includes('sign in') ||
    bodyText.includes('log in') ||
    bodyText.includes('login') ||
    bodyText.includes('continue with') ||
    bodyText.includes('sign up') ||
    bodyText.includes('create account');

  // Heuristic: if there is an explicit login button/link visible, assume logged out.
  const clickable = Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const loginEl = clickable.find(el => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    return (
      t === 'log in' || t === 'login' || t === 'sign in' ||
      aria.includes('log in') || aria.includes('login') || aria.includes('sign in')
    );
  });

  if (looksLoggedOut || loginEl) {
    return { ok: false, reason: 'not_logged_in' };
  }

  return { ok: true };
})()`;
  const result = await runBrowserScript(windowId, script, 'Check Meshy login state');
  if (result && typeof result === 'object' && (result as any).ok === false) {
    return {
      ok: false,
      reason: typeof (result as any).reason === 'string' ? (result as any).reason : 'not_logged_in',
    };
  }
  return { ok: true };
};

const authReadyFallback = (): { ok: boolean; reason?: string } => ({ ok: true });

const clickLoginUi = async (
  windowId: string
): Promise<
  | {
      clicked: boolean;
      label?: string;
    }
  | undefined
> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();

  const candidates = Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const match = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].filter(Boolean).join(' ');
    // Only explicit sign-in actions. Avoid clicking random navigation links (e.g. use-case tiles).
    return (
      combined === 'log in' ||
      combined === 'login' ||
      combined === 'sign in' ||
      combined === 'sign-in' ||
      combined.includes(' log in') ||
      combined.includes(' login') ||
      combined.includes(' sign in') ||
      combined.includes(' sign-in')
    );
  };

  const el = candidates.find(match);
  if (!el) return { clicked: false };
  const label = (text(el) || el.getAttribute?.('aria-label') || '').trim();
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { el.click(); return { clicked: true, label }; } catch { return { clicked: false, label }; }
})()`;
  const result = await runBrowserScript(windowId, script, 'Meshy login: click login/sign-in UI');
  if (result && typeof result === 'object') return result as any;
  return undefined;
};

const clickContinueWithProvider = async (
  windowId: string,
  provider: 'google' | 'apple' | 'facebook'
): Promise<
  | {
      clicked: boolean;
      label?: string;
    }
  | undefined
> => {
  const script = `(() => {
  const provider = ${JSON.stringify('__PROVIDER__')}.toLowerCase();
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();

  const candidates = Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const match = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].filter(Boolean).join(' ');
    return (
      combined.includes(provider) &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
  };

  const preferred = candidates.find(el => lower(text(el)).includes('continue with ' + provider));
  const el = preferred || candidates.find(match);
  if (!el) return { clicked: false };
  const label = (text(el) || el.getAttribute?.('aria-label') || '').trim();
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { el.click(); return { clicked: true, label }; } catch { return { clicked: false, label }; }
})()`.replace('__PROVIDER__', provider);
  const result = await runBrowserScript(
    windowId,
    script,
    `Meshy login: click continue with ${provider}`
  );
  if (result && typeof result === 'object') return result as any;
  return undefined;
};

const clickContinueWithGoogle = async (windowId: string) =>
  clickContinueWithProvider(windowId, 'google');

const clickSignOutButton = async (
  windowId: string
): Promise<
  | {
      clicked: boolean;
      label?: string;
    }
  | undefined
> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();

  const candidates = Array.from(document.querySelectorAll('a, button, [role="button"], [role="link"]'));
  const el = candidates.find((candidate) => {
    const t = lower(text(candidate));
    const aria = lower(candidate.getAttribute?.('aria-label') || '');
    const title = lower(candidate.getAttribute?.('title') || '');
    const combined = [t, aria, title].filter(Boolean).join(' ');
    return combined.includes('sign out') || combined.includes('log out') || combined.includes('logout');
  });

  if (!el) return { clicked: false };
  const label = (text(el) || el.getAttribute?.('aria-label') || '').trim();
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { el.click(); return { clicked: true, label }; } catch { return { clicked: false, label }; }
})()`;
  const result = await runBrowserScript(windowId, script, 'Meshy login: click sign out');
  if (result && typeof result === 'object') return result as any;
  return undefined;
};
const waitForLoggedIn = async (
  windowId: string,
  maxWaitMs: number,
  pollMs: number
): Promise<{ ok: boolean; reason?: string; waitedMs: number }> => {
  const start = Date.now();
  const deadline = start + Math.max(1000, maxWaitMs);
  while (Date.now() < deadline) {
    const auth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
    if (auth.ok) {
      return { ok: true, waitedMs: Date.now() - start };
    }
    if (auth.reason === 'account_completion') {
      return { ok: false, reason: auth.reason, waitedMs: Date.now() - start };
    }
    await sleep(Math.max(250, pollMs));
  }
  const auth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
  return { ok: auth.ok, reason: auth.reason, waitedMs: Date.now() - start };
};

const attemptMeshyAccountCompletionRecovery = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const normalize = (s) =>
    lower(String(s || ''))
      .replace(/[\\u2018\\u2019]/g, "'")
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const txt = (el) => String(el?.textContent || '').trim();
  const rawBody = String(document.body?.innerText || '');
  const body = lower(rawBody);
  const bodyNormalized = normalize(rawBody);
  const completionHints = [
    'account completion',
    'complete your account',
    'complete account setup',
    'finish account setup',
    'complete your profile',
    'finish onboarding',
    'quick survey',
    'quick questions',
    'tell us about yourself',
    'how do you want to use meshy',
    'how will you use meshy',
    'what will you use meshy for',
    "we'll customize features and plans for you",
    'we ll customize features and plans for you',
    'well customize features and plans for you',
    'complete this survey',
  ];
  const normalizedHints = completionHints.map(normalize);
  const detectedInBody =
    completionHints.some(h => body.includes(h)) ||
    normalizedHints.some(h => h && bodyNormalized.includes(h));

  const isVisible = (el) => {
    try {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      return rect.width > 0 && rect.height > 0;
    } catch {
      return false;
    }
  };
  const isDisabled = (el) =>
    Boolean(el?.hasAttribute?.('disabled')) ||
    String(el?.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true';
  const clickEl = (el) => {
    if (!el || !isVisible(el) || isDisabled(el)) return false;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); } catch {}
    try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
    try { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch {}
    try { el.click?.(); } catch {}
    return true;
  };
  const inRoot = (root, sel) => Array.from((root || document).querySelectorAll(sel));

  const rootHints = [
    'how do you want to use meshy',
    'how will you use meshy',
    "we'll customize features and plans for you",
    'quick survey',
    'quick questions',
    'tell us about yourself',
  ].map(normalize);

  const candidateTextEls = Array.from(document.querySelectorAll('h1,h2,h3,h4,p,span,legend,label,div')).slice(0, 3500);
  let root = null;
  for (const el of candidateTextEls) {
    if (!isVisible(el)) continue;
    const n = normalize(txt(el));
    if (!n) continue;
    if (!rootHints.some(h => h && n.includes(h))) continue;
    const container =
      el.closest('[role="dialog"], dialog, [aria-modal="true"], form, section, main, article, div') ||
      null;
    if (container && isVisible(container)) {
      root = container;
      break;
    }
  }
  if (!root) {
    const modal = document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"]');
    if (modal && isVisible(modal)) root = modal;
  }
  if (!root) root = document.body;

  const rootTextNormalized = normalize(txt(root));
  const detectedInRoot = normalizedHints.some(h => h && rootTextNormalized.includes(h));
  if (!detectedInBody && !detectedInRoot) {
    return { detected: false, changed: false, rootTag: root?.tagName || null };
  }

  let changed = false;
  const selectedGroups = [];
  let selectedCards = 0;
  let filledCount = 0;
  let progressionClick = null;

  const radios = inRoot(root, 'input[type="radio"]');
  const groups = new Map();
  for (const radio of radios.slice(0, 500)) {
    if (!isVisible(radio)) continue;
    const name =
      String(radio.getAttribute('name') || '').trim() ||
      String(radio.getAttribute('id') || '').trim() ||
      String(radio.getAttribute('aria-label') || '').trim() ||
      'radio_group';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(radio);
  }
  for (const [name, group] of groups.entries()) {
    const hasChecked = group.some(r => Boolean(r.checked));
    if (hasChecked) continue;
    const first = group.find(r => isVisible(r) && !isDisabled(r));
    if (!first) continue;
    const labelFor = String(first.getAttribute?.('id') || '').trim();
    const label = labelFor
      ? root.querySelector?.('label[for="' + labelFor.replace(/"/g, '') + '"]')
      : null;
    if (clickEl(label || first)) {
      changed = true;
      selectedGroups.push(name);
    }
  }

  const ariaRadios = inRoot(root, '[role="radio"]');
  const ariaGroups = new Map();
  for (const ar of ariaRadios.slice(0, 500)) {
    if (!isVisible(ar)) continue;
    const g =
      ar.closest('[role="radiogroup"]')?.getAttribute?.('aria-label') ||
      ar.closest('[role="radiogroup"]')?.id ||
      'aria_radio_group';
    if (!ariaGroups.has(g)) ariaGroups.set(g, []);
    ariaGroups.get(g).push(ar);
  }
  for (const [g, options] of ariaGroups.entries()) {
    const hasSelected = options.some(
      o => String(o.getAttribute?.('aria-checked') || '').toLowerCase() === 'true'
    );
    if (hasSelected) continue;
    const candidate = options.find(o => !isDisabled(o));
    if (!candidate) continue;
    if (clickEl(candidate)) {
      changed = true;
      selectedGroups.push(String(g));
    }
  }

  const cardHints = [
    'personal',
    'individual',
    'hobby',
    'hobbyist',
    'creator',
    'freelance',
    'professional',
    'studio',
    'team',
    'business',
    'game',
    'animation',
    'design',
    'education',
  ];
  const roleButtons = inRoot(
    root,
    '[role="button"], button, [aria-pressed], [role="option"], [role="tab"], div[tabindex], label'
  ).filter(isVisible);
  const hasPressedChoice = roleButtons.slice(0, 1500).some(el => {
    const ariaPressed = String(el.getAttribute?.('aria-pressed') || '').toLowerCase();
    const ariaSelected = String(el.getAttribute?.('aria-selected') || '').toLowerCase();
    const cls = lower(String(el.getAttribute?.('class') || ''));
    return (
      ariaPressed === 'true' ||
      ariaSelected === 'true' ||
      cls.includes('selected') ||
      cls.includes('active')
    );
  });
  if (!hasPressedChoice) {
    const card = roleButtons.find(el => {
      const combined = lower(
        [txt(el), el.getAttribute?.('aria-label') || '', el.getAttribute?.('title') || ''].join(' ')
      );
      if (isDisabled(el)) return false;
      if (
        combined.includes('continue') ||
        combined.includes('next') ||
        combined.includes('skip') ||
        combined.includes('submit') ||
        combined.includes('finish') ||
        combined.includes('done') ||
        combined.includes('back')
      ) {
        return false;
      }
      return cardHints.some(h => combined.includes(h));
    });
    if (card && clickEl(card)) {
      selectedCards += 1;
      changed = true;
    }
  }

  const requiredTextSelectors = [
    'input[required]:not([type="hidden"]):not([type="radio"]):not([type="checkbox"])',
    'textarea[required]',
    'input[type="text"]',
  ];
  for (const selector of requiredTextSelectors) {
    const fields = inRoot(root, selector);
    for (const field of fields.slice(0, 300)) {
      if (!isVisible(field)) continue;
      const value = String(field.value || '').trim();
      if (value.length > 0) continue;
      try {
        field.value = 'Personal projects';
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
        changed = true;
        filledCount += 1;
      } catch {}
    }
  }

  const selects = inRoot(root, 'select').filter(isVisible);
  for (const sel of selects.slice(0, 80)) {
    try {
      if (String(sel.value || '').trim()) continue;
      const options = Array.from(sel.options || []);
      const firstUsable = options.find(o => !o.disabled && String(o.value || '').trim());
      if (!firstUsable) continue;
      sel.value = firstUsable.value;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      changed = true;
      filledCount += 1;
    } catch {}
  }

  const requiredChecks = inRoot(
    root,
    'input[type="checkbox"][required], input[type="checkbox"][aria-required="true"]'
  ).filter(isVisible);
  for (const chk of requiredChecks.slice(0, 80)) {
    try {
      if (chk.checked) continue;
      if (clickEl(chk)) {
        changed = true;
        filledCount += 1;
      }
    } catch {}
  }

  const buttonCandidates = inRoot(root, 'button, [role="button"], a[role="button"], a[href]').filter(
    isVisible
  );
  const preferredLabels = [
    'continue',
    'next',
    'submit',
    'finish',
    'done',
    'complete',
    'start using meshy',
    'get started',
    'start creating',
    'start',
    'skip for now',
    'skip',
  ];
  for (const label of preferredLabels) {
    const match = buttonCandidates.slice(0, 500).find(el => {
      const combined = lower(
        [txt(el), el.getAttribute?.('aria-label') || '', el.getAttribute?.('title') || ''].join(' ')
      );
      return !isDisabled(el) && combined.includes(label);
    });
    if (!match) continue;
    if (clickEl(match)) {
      changed = true;
      progressionClick = txt(match) || label;
      break;
    }
  }

  return {
    detected: true,
    changed,
    selectedGroups,
    selectedCards,
    filledCount,
    progressionClick,
    rootTag: root?.tagName || null,
  };
})()`;

  const attempts: any[] = [];
  const maxPasses = 6;
  for (let pass = 1; pass <= maxPasses; pass += 1) {
    const attempt = await runBrowserScript(
      windowId,
      script,
      `Meshy onboarding: auto-complete survey (pass ${pass})`
    ).catch(() => null);
    attempts.push({ pass, attempt });
    await sleep(900);
    const auth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
    if (auth.ok) {
      return {
        resolved: true,
        detail: `onboarding survey auto-completed after ${pass} pass(es)`,
        attempts,
      };
    }
    if (auth.reason !== 'account_completion') {
      return {
        resolved: false,
        detail: `state changed to ${auth.reason || 'unknown'} after pass ${pass}`,
        attempts,
      };
    }
  }

  // Fallback: aggressively click likely survey choices + progression buttons when
  // the structured selectors above miss a newer Meshy onboarding variant.
  const aggressiveScript = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const normalize = (s) =>
    lower(String(s || ''))
      .replace(/[\\u2018\\u2019]/g, "'")
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  const txt = (el) => String(el?.textContent || '').trim();
  const isVisible = (el) => {
    try {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      return rect.width > 1 && rect.height > 1;
    } catch {
      return false;
    }
  };
  const isDisabled = (el) =>
    Boolean(el?.hasAttribute?.('disabled')) ||
    String(el?.getAttribute?.('aria-disabled') || '').toLowerCase() === 'true';
  const clickEl = (el) => {
    if (!el || !isVisible(el) || isDisabled(el)) return false;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); } catch {}
    try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
    try { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch {}
    try { el.click?.(); } catch {}
    return true;
  };

  const overlayHints = [
    'how do you want to use meshy',
    'how will you use meshy',
    "we'll customize features and plans for you",
    'quick survey',
    'quick questions',
    'tell us about yourself',
  ].map(normalize);

  const nodes = Array.from(document.querySelectorAll('*')).slice(0, 9000);
  let root = null;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const n = normalize(txt(el));
    if (!n) continue;
    if (!overlayHints.some(h => h && n.includes(h))) continue;
    const c = el.closest('[role="dialog"], dialog, [aria-modal="true"], form, section, main, article, div');
    if (c && isVisible(c)) {
      root = c;
      break;
    }
  }
  if (!root) root = document.querySelector('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"]');
  if (!root) root = document.body;

  const actionWords = ['continue', 'next', 'submit', 'finish', 'done', 'complete', 'skip', 'start'];
  const badWords = ['cancel', 'close', 'back'];
  const options = Array.from(
    root.querySelectorAll('button,[role="button"],[role="radio"],[role="option"],[role="tab"],label,input[type="radio"],div,li,article')
  )
    .filter(el => isVisible(el) && !isDisabled(el))
    .map(el => {
      const combined = normalize(
        [txt(el), el.getAttribute?.('aria-label') || '', el.getAttribute?.('title') || '', el.className || ''].join(' ')
      );
      const style = (() => {
        try { return window.getComputedStyle(el); } catch { return null; }
      })();
      const cursorPointer = String(style?.cursor || '').toLowerCase() === 'pointer';
      const rect = (() => {
        try { return el.getBoundingClientRect(); } catch { return { width: 0, height: 0 }; }
      })();
      const hasActionWord = actionWords.some(w => combined.includes(w));
      const hasBadWord = badWords.some(w => combined.includes(w));
      const likelyChoice =
        !hasActionWord &&
        !hasBadWord &&
        (cursorPointer ||
          combined.includes('personal') ||
          combined.includes('individual') ||
          combined.includes('hobby') ||
          combined.includes('creator') ||
          combined.includes('professional') ||
          combined.includes('team') ||
          combined.includes('business') ||
          combined.includes('game') ||
          combined.includes('design') ||
          combined.includes('education') ||
          combined.includes('option') ||
          combined.includes('card') ||
          combined.includes('role'));
      const score = (likelyChoice ? 8 : 0) + (cursorPointer ? 2 : 0) + (rect.width > 40 && rect.height > 24 ? 1 : 0);
      return { el, combined, score, hasActionWord };
    });

  options.sort((a, b) => b.score - a.score);
  let clickedChoices = 0;
  for (const entry of options.slice(0, 30)) {
    if (entry.hasActionWord) continue;
    if (entry.score < 8) continue;
    if (clickEl(entry.el)) {
      clickedChoices += 1;
      if (clickedChoices >= 2) break;
    }
  }

  const progressButtons = options
    .filter(e => e.hasActionWord)
    .sort((a, b) => {
      const pref = (s) => {
        if (s.includes('continue')) return 0;
        if (s.includes('next')) return 1;
        if (s.includes('submit')) return 2;
        if (s.includes('finish')) return 3;
        if (s.includes('complete')) return 4;
        if (s.includes('start')) return 5;
        if (s.includes('skip')) return 6;
        return 50;
      };
      return pref(a.combined) - pref(b.combined);
    });

  let progressed = null;
  if (progressButtons.length > 0) {
    const target = progressButtons[0];
    if (target && clickEl(target.el)) {
      progressed = txt(target.el) || target.combined || 'progress';
    }
  }

  return { rootTag: root?.tagName || null, clickedChoices, progressed };
})()`;

  for (let pass = 1; pass <= 4; pass += 1) {
    const attempt = await runBrowserScript(
      windowId,
      aggressiveScript,
      `Meshy onboarding: aggressive fallback (pass ${pass})`
    ).catch(() => null);
    attempts.push({ pass: `aggressive-${pass}`, attempt });
    await sleep(900);
    const auth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
    if (auth.ok) {
      return {
        resolved: true,
        detail: `onboarding survey auto-completed via aggressive fallback after ${pass} pass(es)`,
        attempts,
      };
    }
    if (auth.reason !== 'account_completion') {
      return {
        resolved: false,
        detail: `state changed to ${auth.reason || 'unknown'} during aggressive fallback`,
        attempts,
      };
    }
  }

  return {
    resolved: false,
    detail: 'onboarding still blocked after automatic multi-pass completion',
    attempts,
  };
};
const resolveMeshyAccountCompletionIfNeeded = async (
  windowId: string,
  authState: { ok: boolean; reason?: string }
): Promise<{ auth: { ok: boolean; reason?: string }; recovery: any | null }> => {
  if (authState.ok || authState.reason !== 'account_completion') {
    return { auth: authState, recovery: null };
  }

  const recovery = await attemptMeshyAccountCompletionRecovery(windowId).catch(() => null);
  const postRecoveryAuth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
  if (postRecoveryAuth.ok) {
    return { auth: postRecoveryAuth, recovery };
  }

  if (postRecoveryAuth.reason === 'account_completion') {
    throw buildAccountCompletionError(
      typeof recovery?.detail === 'string' ? recovery.detail : undefined
    );
  }

  return { auth: postRecoveryAuth, recovery };
};

const ensureMeshyReadyForGeneration = async (windowId: string) => {
  const auth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
  const resolved = await resolveMeshyAccountCompletionIfNeeded(windowId, auth);
  if (resolved.auth.ok) return;
  if (resolved.auth.reason === 'account_completion') {
    throw buildAccountCompletionError(
      typeof resolved.recovery?.detail === 'string' ? resolved.recovery.detail : undefined
    );
  }
};

type MeshySubmitOptions = {
  fallbackName?: string;
  submitIntent?: 'create' | 'texture';
};

const fillPromptAndSubmitWithRecovery = async (
  windowId: string,
  prompt: string | undefined,
  options?: MeshySubmitOptions
): Promise<{ submit: any; recovery: any | null }> => {
  let submit = await fillPromptAndSubmit(windowId, prompt, options);
  if (submit && typeof submit === 'object' && (submit as any).clicked) {
    return { submit, recovery: null };
  }

  const auth = await ensureLoggedInOrExplain(windowId).catch(authReadyFallback);
  const resolved = await resolveMeshyAccountCompletionIfNeeded(windowId, auth);
  if (!resolved.recovery) {
    return { submit, recovery: null };
  }

  await sleep(600);
  submit = await fillPromptAndSubmit(windowId, prompt, options);
  return { submit, recovery: resolved.recovery };
};

const downloadUrlToSessionFile = async (
  windowId: string,
  url: string,
  fileName: string
): Promise<string> => {
  const started = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'download_file',
      windowId,
      url,
      file_name: fileName,
    },
    reason: 'Download file for Meshy automation',
    timeoutMs: TOOL_TIMEOUT_MS,
  });
  const meta = unwrapToolResult(started) || {};
  const immediatePath = typeof (meta as any).filePath === 'string' ? (meta as any).filePath : null;
  if (immediatePath && immediatePath.trim()) return immediatePath.trim();

  // BaseBrowserTool may set `_meta.streamId` to the browser live-stream identity (tab/window id).
  // The download-tracking ID should be read from `downloadStreamId`.
  const downloadStreamId =
    typeof (meta as any).downloadStreamId === 'string' ? (meta as any).downloadStreamId.trim() : '';
  const fallbackStreamId =
    typeof (meta as any).streamId === 'string' ? (meta as any).streamId.trim() : '';
  const streamId =
    downloadStreamId ||
    (!/^\d+$/.test(fallbackStreamId) && !/^(window|display):\d+(?::|$)/i.test(fallbackStreamId)
      ? fallbackStreamId
      : null);

  if (!streamId || typeof streamId !== 'string') {
    throw new Error('Download did not return downloadStreamId/filePath.');
  }

  // Meshy exports can be slow (queue + large files). The custom tool timeout for Meshy is
  // elevated by the backend, so we can safely wait longer here.
  const deadline = Date.now() + DOWNLOAD_PROGRESS_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const progress = await runTool({
      toolName: 'p1_browser',
      args: { action: 'check_download_progress', streamId },
      reason: 'Wait for Meshy download',
      timeoutMs: 30000,
    });
    const pmeta = unwrapToolResult(progress) || {};
    const status = typeof (pmeta as any).status === 'string' ? (pmeta as any).status : null;
    if (status === 'completed') {
      const filePath = typeof (pmeta as any).filePath === 'string' ? (pmeta as any).filePath : null;
      if (filePath && filePath.trim()) return filePath.trim();
      throw new Error('Meshy download completed but filePath missing.');
    }
    if (status === 'failed' || status === 'error') {
      const contentText =
        Array.isArray((pmeta as any).content) && (pmeta as any).content.length > 0
          ? String((pmeta as any).content?.[0]?.text || '').trim()
          : '';
      const errorText =
        typeof (pmeta as any).error === 'string'
          ? (pmeta as any).error
          : typeof (pmeta as any).message === 'string'
            ? (pmeta as any).message
            : contentText || 'unknown_error';
      throw new Error(`Meshy download failed (${errorText}).`);
    }
    await sleep(900);
  }
  throw new Error('Timed out waiting for Meshy download.');
};

const tagAndFindFileInputs = async (
  windowId: string,
  hint: 'source' | 'texture'
): Promise<{ selector: string | null; found: boolean; clicked?: string | null }> => {
  const script = `(() => {
  const hint = ${JSON.stringify(hint)};
  const lower = (s) => (s || '').toLowerCase();
  const labelFor = (input) => {
    if (!(input instanceof HTMLInputElement)) return '';
    const id = input.id ? '#' + input.id : '';
    const byId = id ? document.querySelector('label[for=\"' + input.id.replace(/\"/g, '') + '\"]') : null;
    const parentLabel = input.closest('label');
    return lower((byId?.textContent || parentLabel?.textContent || '').trim());
  };

  const fileInputs = Array.from(document.querySelectorAll('input[type=\"file\"]'))
    .filter(el => el instanceof HTMLInputElement);

  const score = (input) => {
    const label = labelFor(input);
    const accept = lower(input.getAttribute('accept') || '');
    const name = lower(input.getAttribute('name') || '');
    const aria = lower(input.getAttribute('aria-label') || '');
    const combined = [label, accept, name, aria].join(' ');
    let s = 0;
    if (combined.includes('image')) s += 2;
    if (combined.includes('texture') || combined.includes('style') || combined.includes('reference')) s += 3;
    if (combined.includes('upload')) s += 1;
    if (hint === 'source' && (combined.includes('input') || combined.includes('source') || combined.includes('reference'))) s += 2;
    if (hint === 'texture' && (combined.includes('texture') || combined.includes('style') || combined.includes('reference'))) s += 4;
    return s;
  };

  let best = null;
  let bestScore = -1;
  for (const input of fileInputs) {
    const s = score(input);
    if (s > bestScore) { best = input; bestScore = s; }
  }

  if (best) {
    best.setAttribute('data-aglit-meshy-upload', hint);
    return { found: true, selector: 'input[data-aglit-meshy-upload=\"' + hint + '\"]' };
  }

  // Try to click something that might reveal a file input.
  const clickables = Array.from(document.querySelectorAll('button, [role=\"button\"], label, a'));
  const matches = (el) => {
    const t = lower((el.textContent || '').trim());
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const c = [t, aria, title].join(' ');
    if (hint === 'source') return c.includes('upload') || c.includes('image') || c.includes('reference');
    return c.includes('upload') || c.includes('texture') || c.includes('style') || c.includes('reference');
  };
  const pick = clickables.find(matches);
  let clicked = null;
  if (pick) {
    try { pick.click(); clicked = (pick.getAttribute?.('aria-label') || pick.getAttribute?.('title') || pick.textContent || '').trim().slice(0, 80); } catch {}
  }

  // Re-scan.
  const after = Array.from(document.querySelectorAll('input[type=\"file\"]')).find(el => el instanceof HTMLInputElement);
  if (after && after instanceof HTMLInputElement) {
    after.setAttribute('data-aglit-meshy-upload', hint);
    return { found: true, selector: 'input[data-aglit-meshy-upload=\"' + hint + '\"]', clicked };
  }
  return { found: false, selector: null, clicked };
})()`;

  const result = await runBrowserScript(windowId, script, 'Locate Meshy upload input');
  if (!result || typeof result !== 'object') return { selector: null, found: false };
  return {
    selector: typeof (result as any).selector === 'string' ? (result as any).selector : null,
    found: Boolean((result as any).found),
    clicked: typeof (result as any).clicked === 'string' ? (result as any).clicked : null,
  };
};

const uploadFileToInput = async (
  windowId: string,
  selector: string,
  filePath: string,
  reason: string
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      windowId,
      selector,
      filePath,
    },
    reason,
    timeoutMs: TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response) || {};
  const rawResult = (response as any)?.data?.result ?? (response as any)?.result ?? null;
  const rawMetaAgentToolError =
    rawResult?._meta?.agentToolError === true || (response as any)?._meta?.agentToolError === true;
  const rawIsError =
    rawResult?.isError === true ||
    rawResult?.is_error === true ||
    (typeof rawResult?.error === 'string' && rawResult.error.trim().length > 0);
  const rawText =
    typeof rawResult?.content?.[0]?.text === 'string' ? String(rawResult.content[0].text) : '';
  const rawTextLooksError =
    rawText.trim().length > 0 &&
    (/^❌\s*Error:/i.test(rawText) ||
      /^Error:/i.test(rawText) ||
      /failed via chrome extension/i.test(rawText));
  const rawTextError =
    typeof rawResult?.content?.[0]?.text === 'string' &&
    String(rawResult.content[0].text).trim().length > 0
      ? String(rawResult.content[0].text)
          .replace(/^❌\s*Error:\s*/i, '')
          .trim()
      : undefined;
  const rawFailed = rawIsError || rawMetaAgentToolError || rawTextLooksError;
  const mergedError =
    (rawFailed && rawTextError) ||
    (rawFailed && typeof rawResult?.error === 'string' ? rawResult.error : undefined) ||
    (typeof (result as any)?.error === 'string' ? String((result as any).error) : undefined);

  return {
    ...(result as any),
    isError: rawFailed || (result as any)?.isError === true,
    is_error: rawFailed || (result as any)?.is_error === true,
    rawIsError: rawFailed,
    rawError: mergedError,
    error: mergedError,
  };
};

const summarizeBrowserFileSelectResult = (result: unknown) => {
  if (!result || typeof result !== 'object') return null;
  const r = result as any;
  const isError = Boolean(r.isError || r.is_error || r.rawIsError);
  return {
    ok: !isError,
    action: typeof r.action === 'string' ? r.action : undefined,
    selector: typeof r.selector === 'string' ? r.selector : undefined,
    filePath: typeof r.filePath === 'string' ? r.filePath : undefined,
    fileName: typeof r.fileName === 'string' ? r.fileName : undefined,
    fileSize: typeof r.fileSize === 'number' ? r.fileSize : undefined,
    fileType: typeof r.fileType === 'string' ? r.fileType : undefined,
    backend: typeof r.backend === 'string' ? r.backend : undefined,
    executionId: typeof r.executionId === 'string' ? r.executionId : undefined,
    error: isError
      ? typeof r.error === 'string'
        ? r.error
        : typeof r.rawError === 'string'
          ? r.rawError
          : typeof r.message === 'string'
            ? r.message
            : 'unknown_error'
      : undefined,
  };
};

type UploadSurfaceSnapshot = {
  targetFound: boolean;
  targetFileCount: number;
  targetFileNames: string[];
  anyFileCount: number;
  anyFileNames: string[];
  matchedFileInTarget: boolean;
  matchedFileInAnyInput: boolean;
  textHasName: boolean;
  textHasStem: boolean;
  previewCount: number;
  attachmentLikeCount: number;
  progressVisible: boolean;
};

const collectUploadSurfaceSnapshot = async (
  windowId: string,
  selector: string,
  filePath: string
): Promise<UploadSurfaceSnapshot | null> => {
  const fileName = path.basename(filePath);
  const fileStem = fileName.replace(/\.[^.]+$/, '');
  const script = `(() => {
  const selector = ${JSON.stringify(selector)};
  const fileName = ${JSON.stringify(fileName)};
  const fileStem = ${JSON.stringify(fileStem)};
  const lower = (v) => String(v || '').toLowerCase();
  const norm = (v) => lower(v).replace(/\\s+/g, ' ').trim();
  const eqName = (a, b) => norm(a) === norm(b);
  const containsName = (arr, candidate) => arr.some(v => eqName(v, candidate));
  const containsStem = (text, stem) => !!stem && norm(text).includes(norm(stem));

  const allInputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(
    el => el instanceof HTMLInputElement
  );
  const target =
    selector && document.querySelector(selector) instanceof HTMLInputElement
      ? (document.querySelector(selector) as HTMLInputElement)
      : null;

  const namesFrom = (input) => {
    try {
      return Array.from(input.files || [])
        .map(f => String(f?.name || '').trim())
        .filter(Boolean)
        .slice(0, 20);
    } catch {
      return [];
    }
  };

  const targetFileNames = target ? namesFrom(target) : [];
  const anyFileNames = allInputs
    .flatMap(input => namesFrom(input))
    .filter(Boolean)
    .slice(0, 200);

  const bodyText = norm(document.body?.innerText || document.body?.textContent || '');
  const textHasName = !!fileName && bodyText.includes(norm(fileName));
  const textHasStem = containsStem(bodyText, fileStem);

  const scope = (target?.closest('form, section, article, main, div') || document.body) as ParentNode;
  const previewCount = Array.from(scope.querySelectorAll('img'))
    .filter(img => {
      if (!(img instanceof HTMLImageElement)) return false;
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      return w >= 64 && h >= 64;
    })
    .length;

  const attachmentLikeCount = document.querySelectorAll(
    '[data-testid*="upload" i], [data-testid*="file" i], [data-testid*="attachment" i], [aria-label*="remove" i], [aria-label*="uploaded" i], [class*="upload" i], [class*="attachment" i]'
  ).length;

  const progressVisible = Boolean(
    document.querySelector(
      '[role="progressbar"], [aria-busy="true"], [data-testid*="upload-progress" i], [aria-label*="uploading" i], [aria-label*="processing" i]'
    )
  );

  const matchedFileInTarget = containsName(targetFileNames, fileName);
  const matchedFileInAnyInput =
    containsName(anyFileNames, fileName) ||
    (fileStem
      ? anyFileNames.some(name => {
          const stem = String(name || '').replace(/\\.[^.]+$/, '');
          return eqName(stem, fileStem);
        })
      : false);

  return {
    targetFound: Boolean(target),
    targetFileCount: targetFileNames.length,
    targetFileNames,
    anyFileCount: anyFileNames.length,
    anyFileNames,
    matchedFileInTarget,
    matchedFileInAnyInput,
    textHasName,
    textHasStem,
    previewCount,
    attachmentLikeCount,
    progressVisible
  };
})()`;
  const result = await runBrowserScript(windowId, script, 'Inspect Meshy upload surface');
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  const hasExpectedShape =
    'targetFound' in r ||
    'targetFileCount' in r ||
    'targetFileNames' in r ||
    'anyFileCount' in r ||
    'anyFileNames' in r ||
    'matchedFileInTarget' in r ||
    'matchedFileInAnyInput' in r ||
    'textHasName' in r ||
    'textHasStem' in r ||
    'previewCount' in r ||
    'attachmentLikeCount' in r ||
    'progressVisible' in r;
  if (!hasExpectedShape) return null;
  return {
    targetFound: Boolean(r.targetFound),
    targetFileCount: typeof r.targetFileCount === 'number' ? r.targetFileCount : 0,
    targetFileNames: Array.isArray(r.targetFileNames)
      ? r.targetFileNames.map(v => String(v || '')).filter(Boolean)
      : [],
    anyFileCount: typeof r.anyFileCount === 'number' ? r.anyFileCount : 0,
    anyFileNames: Array.isArray(r.anyFileNames)
      ? r.anyFileNames.map(v => String(v || '')).filter(Boolean)
      : [],
    matchedFileInTarget: Boolean(r.matchedFileInTarget),
    matchedFileInAnyInput: Boolean(r.matchedFileInAnyInput),
    textHasName: Boolean(r.textHasName),
    textHasStem: Boolean(r.textHasStem),
    previewCount: typeof r.previewCount === 'number' ? r.previewCount : 0,
    attachmentLikeCount: typeof r.attachmentLikeCount === 'number' ? r.attachmentLikeCount : 0,
    progressVisible: Boolean(r.progressVisible),
  };
};

const uploadSurfaceLooksQueued = (
  before: UploadSurfaceSnapshot,
  after: UploadSurfaceSnapshot
): boolean => {
  if (after.matchedFileInTarget || after.matchedFileInAnyInput) return true;
  if (!before.textHasName && after.textHasName) return true;
  if (!before.textHasStem && after.textHasStem) return true;
  if (after.anyFileCount > before.anyFileCount) return true;
  if (after.targetFileCount > before.targetFileCount) return true;
  if (after.attachmentLikeCount > before.attachmentLikeCount) return true;
  if (after.previewCount > before.previewCount && (after.progressVisible || after.textHasStem))
    return true;
  return false;
};

const waitForUploadSurfaceQueueEvidence = async (
  windowId: string,
  selector: string,
  filePath: string,
  before: UploadSurfaceSnapshot,
  timeoutMs: number
): Promise<{ ok: boolean; before: UploadSurfaceSnapshot; after: UploadSurfaceSnapshot }> => {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let latest = before;
  while (Date.now() < deadline) {
    const snapshot = await collectUploadSurfaceSnapshot(windowId, selector, filePath).catch(
      () => null
    );
    if (snapshot) {
      latest = snapshot;
    }
    if (uploadSurfaceLooksQueued(before, latest)) {
      return { ok: true, before, after: latest };
    }
    await sleep(500);
  }
  return { ok: uploadSurfaceLooksQueued(before, latest), before, after: latest };
};

const CREDITS_ERROR_RE =
  /(insufficient\s+credits?|not\s+enough\s+credits?|out\s+of\s+credits?|no\s+credits?|need\s+more\s+credits?|ran\s+out\s+of\s+credits?)/i;

export const __internal_CREDITS_ERROR_RE_SOURCE = CREDITS_ERROR_RE.source;

export const __internal_extractCreditsErrorFromText = (
  text: string,
  options?: { ctaPresent?: boolean }
): string | null => {
  const lines = String(text || '')
    .split(/\n+/)
    .map(s => String(s || '').trim())
    .filter(Boolean);
  const badRe = new RegExp(CREDITS_ERROR_RE.source, 'i');

  for (const l of lines.slice(0, 400)) {
    if (badRe.test(l)) return l.slice(0, 220);
  }

  // Optional fallback: if the page shows an "add/buy/upgrade credits" CTA and also shows
  // an explicit 0 credit balance, treat it as out-of-credits.
  if (options?.ctaPresent) {
    const creditLines = lines.filter(l => /credit/i.test(l)).slice(0, 200);
    const zeroBalanceLine = creditLines.find(
      l => /\bcredits?\b[^\n\r]*\b0\b/i.test(l) || /\b0\b[^\n\r]*\bcredits?\b/i.test(l)
    );
    if (zeroBalanceLine) return zeroBalanceLine.slice(0, 220);
  }

  return null;
};

const detectMeshyCreditsError = async (windowId: string): Promise<string | null> => {
  // Keep this snippet short: the macOS browser provider executes JS via AppleScript and large
  // payloads can fail (E2BIG). Only return a small, user-facing message when detected.
  const script = `(() => {
  const text = String(document.body?.innerText || document.body?.textContent || '');
  const lines = text.split(/\\n+/).map(s => String(s || '').trim()).filter(Boolean).slice(0, 400);
  const badRe = new RegExp(${JSON.stringify(CREDITS_ERROR_RE.source)}, 'i');

  for (const l of lines) {
    if (badRe.test(l)) return l.slice(0, 220);
  }

  // Some UIs show a modal/button rather than inline text. If we see an "add/buy/upgrade credits"
  // CTA and also see an explicit 0 credit balance, treat it as out-of-credits.
  const ctaText = Array.from(document.querySelectorAll('button,[role=\"button\"],a'))
    .map(el => String((el.getAttribute?.('aria-label') || '') + ' ' + (el.textContent || '')).trim())
    .find(t => /(buy|add|purchase)\\s+credits|upgrade/i.test(t));

  const creditLines = lines.filter(l => /credit/i.test(l)).slice(0, 200);
  const zeroBalanceLine = creditLines.find(l => /\\bcredits?\\b[^\\n\\r]*\\b0\\b/i.test(l) || /\\b0\\b[^\\n\\r]*\\bcredits?\\b/i.test(l));
  if (ctaText && zeroBalanceLine) return zeroBalanceLine.slice(0, 220);

  return null;
})()`;
  const result = await runBrowserScript(windowId, script, 'Detect Meshy credit errors');
  if (typeof result === 'string' && result.trim()) return result.trim();
  return null;
};

const fillPromptAndSubmit = async (
  windowId: string,
  prompt: string | undefined,
  options?: MeshySubmitOptions
) => {
  const script = `(() => {
  const prompt = ${JSON.stringify(prompt || '')};
  const fallbackName = ${JSON.stringify(options?.fallbackName || '')};
  const submitIntent = ${JSON.stringify(options?.submitIntent || 'create')};
  const lower = (s) => String(s || '').toLowerCase();
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const pageText = lower(clean(document.body?.innerText || document.body?.textContent || ''));
  const inTextureContext =
    (location && typeof location.href === 'string' && /genmode-upload|texture/i.test(location.href)) ||
    pageText.includes('ai texturing') ||
    pageText.includes('texturize') ||
    (pageText.includes('texture') && pageText.includes('remesh'));
  const deriveNameFromPrompt = (value) => {
    const cleaned = clean(value).replace(/[.,:;!?]+/g, ' ').trim();
    if (!cleaned) return 'Meshy Asset';
    const words = cleaned.split(/\\s+/).filter(Boolean).slice(0, 5);
    const title = words
      .join(' ')
      .replace(/\\b(a|an|the|please|make|create|generate|with|and|for|of|to)\\b/gi, ' ')
      .replace(/\\s+/g, ' ')
      .trim();
    return title ? title.slice(0, 60) : 'Meshy Asset';
  };
  const defaultName = clean(fallbackName) || deriveNameFromPrompt(prompt);

  const isVisible = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
      return false;
    }
    const rect = el.getBoundingClientRect?.();
    if (rect && rect.width <= 0 && rect.height <= 0) return false;
    return true;
  };

  const getLabelText = (el) => {
    if (!el || !(el instanceof Element)) return '';
    const labels = [];
    try {
      const id = el.getAttribute?.('id') || '';
      if (id) {
        const linked = Array.from(document.querySelectorAll('label[for]')).filter(
          label => String(label.getAttribute('for') || '') === id
        );
        for (const l of linked.slice(0, 8)) labels.push(String(l.textContent || '').trim());
      }
      const wrapped = el.closest('label');
      if (wrapped) labels.push(String(wrapped.textContent || '').trim());
      const parent = el.parentElement;
      if (parent) {
        const near = parent.querySelector('label');
        if (near) labels.push(String(near.textContent || '').trim());
      }
    } catch {}
    return labels.filter(Boolean).join(' ');
  };

  const combinedText = (el) => {
    if (!el || !(el instanceof Element)) return '';
    return lower([
      el.getAttribute?.('aria-label') || '',
      el.getAttribute?.('placeholder') || '',
      el.getAttribute?.('name') || '',
      el.getAttribute?.('id') || '',
      el.getAttribute?.('title') || '',
      el.getAttribute?.('data-testid') || '',
      el.getAttribute?.('class') || '',
      getLabelText(el),
      (el.textContent || '').trim(),
    ].join(' '));
  };

  const setValue = (el, value) => {
    if (!el || !value || !value.trim()) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return false;
  };

  const allInputs = Array.from(
    document.querySelectorAll('textarea, input[type="text"], input[type="checkbox"], [role="checkbox"], input:not([type]), [contenteditable="true"]')
  ).filter(el => isVisible(el));

  // Auto-enable texturing if a likely checkbox is found.
  for (const el of allInputs) {
    const c = combinedText(el);
    const isTextureOpt = c.includes('texturize') || c.includes('texture');
    if (isTextureOpt) {
      if (el instanceof HTMLInputElement && el.type === 'checkbox' && !el.checked) {
        try { el.click(); } catch {}
      } else if (el.getAttribute?.('role') === 'checkbox' && el.getAttribute('aria-checked') !== 'true') {
        try { el.click(); } catch {}
      }
    }
  }

  const promptCandidate = allInputs
    .map(el => {
      const c = combinedText(el);
      let score = 0;
      if (el instanceof HTMLTextAreaElement) score += 3;
      if (el instanceof HTMLElement && el.isContentEditable) score += 2;
      if (el instanceof HTMLInputElement && el.type === 'checkbox') score -= 10;
      if (el.getAttribute?.('role') === 'checkbox') score -= 10;
      if (c.includes('prompt') || c.includes('describe') || c.includes('description') || c.includes('style')) score += 6;
      if (c.includes('text') || c.includes('details') || c.includes('instruction')) score += 2;
      if (c.includes('name') || c.includes('title') || c.includes('project') || c.includes('asset')) score -= 5;
      return { el, score };
    })
    .sort((a, b) => b.score - a.score)[0];

  const promptField = promptCandidate && promptCandidate.score > -2 ? promptCandidate.el : null;
  const promptSet = promptField ? setValue(promptField, prompt) : false;

  const nameField = allInputs.find(el => {
    if (!((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || (el instanceof HTMLElement && el.isContentEditable))) {
      return false;
    }
    const c = combinedText(el);
    if (/(file|search|email|phone|password|url|prompt|describe|description|instruction|style)/i.test(c)) {
      return false;
    }
    return /(\\bname\\b|title|asset\\s*name|project\\s*name|model\\s*name|object\\s*name|untitled)/i.test(c);
  }) || null;

  const nameSet = nameField ? setValue(nameField, defaultName) : false;

  const hasRemeshNeighbor = (el) => {
    if (!el || !(el instanceof Element)) return false;
    try {
      const parent = el.parentElement;
      const parentText = lower(clean(parent?.textContent || '').slice(0, 260));
      if (parentText.includes('remesh')) return true;
      const grand = parent?.parentElement;
      const grandText = lower(clean(grand?.textContent || '').slice(0, 360));
      return grandText.includes('remesh');
    } catch {
      return false;
    }
  };

  const looksLikeSubmitContext = (el) => {
    if (!el || !(el instanceof Element)) return false;
    const scope =
      el.closest('form') ||
      el.closest('[data-testid*="panel" i], [class*="panel" i], [class*="drawer" i], section, article, main');
    if (!scope) return false;
    try {
      return Boolean(
        scope.querySelector('textarea, [contenteditable="true"], input[type="text"], input[type="file"], [data-testid*="upload" i]')
      );
    } catch {
      return false;
    }
  };

  const isLikelySidebarNav = (el) => {
    if (!el || !(el instanceof Element)) return false;
    try {
      const r = el.getBoundingClientRect();
      if (r.left > 320 || r.width > 260) return false;
      const nav = el.closest(
        'nav, aside, [role="navigation"], [class*="sidebar" i], [class*="sider" i]'
      );
      const navText = lower(clean(nav?.textContent || ''));
      if (
        navText.includes('remesh') ||
        navText.includes('animate') ||
        navText.includes('model') ||
        navText.includes('texture')
      ) {
        return true;
      }
      const own = lower(clean(el.textContent || ''));
      return own === 'texture' || own === 'remesh' || own === 'animate' || own === 'model';
    } catch {
      return false;
    }
  };

  const candidates = Array.from(document.querySelectorAll('button, [role=\"button\"], a[role=\"button\"]'));
  const submit = candidates
    .map(el => {
      const t = lower((el.textContent || '').trim());
      const aria = lower(el.getAttribute?.('aria-label') || '');
      const title = lower(el.getAttribute?.('title') || '');
      const c = [t, aria, title].join(' ');
      if (el instanceof HTMLButtonElement && el.disabled) return { el, score: -1 };
      let score = 0;
      const hasTextureWord = c.includes('texture') || c.includes('texturize') || c.includes('retexture');
      const hasGenericGenerateWord =
        c.includes('generate') || c.includes('create') || c.includes('start') || c.includes('run');
      if (submitIntent === 'texture') {
        // Strictly favor texturize actions. Avoid generic "Generate/Create" paths which often
        // start a brand-new model generation instead of texturing the selected asset.
        if (hasTextureWord) score += 16;
        if (hasTextureWord && !isLikelySidebarNav(el)) score += 8;
        if (c.includes('submit')) score += 6;
        if (c === 'texture' || c.endsWith(' texture') || c.startsWith('texture ')) score += 6;
        if (!looksLikeSubmitContext(el)) score -= 8;
        if (isLikelySidebarNav(el)) score -= 14;
        if (hasGenericGenerateWord && !hasTextureWord) {
          // Texture flows must click an explicit texture/texturize submit control.
          // Avoid generic Generate/Create so we don't trigger a new model job.
          score -= 30;
        }
      } else {
        if (hasGenericGenerateWord) score += 6;
        if (hasTextureWord || c.includes('submit')) score += 5;
        if (c === 'texture' || c.endsWith(' texture') || c.startsWith('texture ')) score += 3;
      }
      if (c.includes('remesh')) score -= 7;
      if (hasRemeshNeighbor(el)) score -= submitIntent === 'texture' ? 2 : 8; // In texture mode, this may still be a valid action.
      if (looksLikeSubmitContext(el)) score += 6;
      if (c.includes('download') || c.includes('export') || c.includes('share')) score -= 4;
      if (c.includes('continue') || c.includes('next')) score += 1;
      if (!isVisible(el)) score -= 4;
      return { el, score };
    })
    .sort((a, b) => b.score - a.score)
    .find(entry => entry.score > (submitIntent === 'texture' ? 7 : 0))?.el;

  const dispatchEnter = (el) => {
    if (!el || !(el instanceof Element)) return false;
    try {
      if (el instanceof HTMLElement && typeof el.focus === 'function') el.focus();
      const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', opts));
      el.dispatchEvent(new KeyboardEvent('keypress', opts));
      el.dispatchEvent(new KeyboardEvent('keyup', opts));
      return true;
    } catch {
      return false;
    }
  };

  let clicked = false;
  let label = null;
  let submitMethod = null;
  let enterDispatched = false;
  if (submit) {
    try {
      submit.click();
      clicked = true;
      submitMethod = 'button_click';
      label = ((submit.getAttribute?.('aria-label') || submit.textContent || '')).trim().slice(0, 80) || null;
    } catch {}
  }

  if (!clicked) {
    if (submitIntent === 'texture') {
      // Do not use generic form/Enter fallbacks for texture flows; those can trigger model generation.
      const text = String(document.body?.innerText || document.body?.textContent || '');
      const lines = text.split(/\\n+/).map(s => String(s || '').trim()).filter(Boolean).slice(0, 400);
      const badRe = new RegExp(${JSON.stringify(CREDITS_ERROR_RE.source)}, 'i');
      const creditError = lines.find(l => badRe.test(l)) || null;
      return {
        promptSet,
        nameSet,
        clicked: false,
        submitMethod: null,
        enterDispatched: false,
        label: null,
        creditError: creditError ? creditError.slice(0, 220) : null
      };
    }

    const submitRoot = (promptField || nameField || document.activeElement);
    const form = submitRoot && submitRoot instanceof Element ? submitRoot.closest('form') : null;
    if (form && typeof form.requestSubmit === 'function') {
      try {
        form.requestSubmit();
        clicked = true;
        submitMethod = 'form_request_submit';
        label = 'form.requestSubmit';
      } catch {}
    }
    if (!clicked && form && typeof form.submit === 'function') {
      try {
        form.submit();
        clicked = true;
        submitMethod = 'form_submit';
        label = 'form.submit';
      } catch {}
    }
    if (!clicked) {
      const enterTarget = promptField || nameField || document.activeElement || document.body;
      enterDispatched = dispatchEnter(enterTarget);
      if (enterDispatched) {
        clicked = true;
        submitMethod = 'enter_key';
        label = 'Enter key';
      }
    }
  }

  const text = String(document.body?.innerText || document.body?.textContent || '');
  const lines = text.split(/\\n+/).map(s => String(s || '').trim()).filter(Boolean).slice(0, 400);
  const badRe = new RegExp(${JSON.stringify(CREDITS_ERROR_RE.source)}, 'i');
  const creditError = lines.find(l => badRe.test(l)) || null;

  return {
    promptSet,
    nameSet,
    clicked,
    submitMethod,
    enterDispatched,
    label,
    creditError: creditError ? creditError.slice(0, 220) : null
  };
})()`;
  return await runBrowserScript(windowId, script, 'Fill Meshy prompt and submit');
};

type LibraryAssetSnapshot = {
  kind: 'asset';
  taskId: string;
  url: string;
  title?: string | null;
  previewImageUrl?: string | null;
  status?: string | null;
  isQueued?: boolean;
};

const extractAssetsFromLibrary = async (windowId: string) => {
  // Keep this snippet reasonably small: the macOS browser provider executes JS via AppleScript and
  // can return "missing value" if the payload grows too large.
  const script = `(() => {
  const origin = location.origin.includes('app.meshy.ai') ? location.origin : 'https://app.meshy.ai';
  const out = new Map();
  const QUEUED = new Set(['queued', 'pending', 'in_progress', 'processing', 'running']);
  const TASK_RE = /(?:\\/tasks\\/|\\/(?:task|tasks)\\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/ig;
  const BOILERPLATE_RE =
    /more assets, faster workflows|search my generation|no assets selected|upgrade|workspace|community|my assets|upload/i;

  const normalizeStatus = (raw) => {
    const s = String(raw || '').toLowerCase();
    if (!s) return null;
    if (/(^|\\b)(queued?|pending)(\\b|$)/.test(s)) return 'queued';
    if (/(in[_ -]?progress|processing|running|generating|rendering)/.test(s)) return 'in_progress';
    if (/(completed?|succeeded?|success|ready|done)/.test(s)) return 'completed';
    if (/(failed?|error|cancelled?|canceled)/.test(s)) return 'failed';
    return null;
  };

  const statusFromText = (text) => {
    if (!text) return null;
    const cleaned = String(text).replace(/\\s+/g, ' ').trim();
    if (!cleaned) return null;
    // Avoid status extraction from page-level blobs. We only trust compact card/button regions.
    if (cleaned.length > 420) return null;
    return normalizeStatus(cleaned);
  };

  const cleanTitle = (raw) => {
    const text = String(raw || '').replace(/\\s+/g, ' ').trim();
    if (!text) return null;
    if (text.length < 2) return null;
    if (BOILERPLATE_RE.test(text)) return null;
    return text.slice(0, 160);
  };

  const cardContainsTaskId = (card, taskId) => {
    if (!card || !taskId) return false;
    try {
      const id = String(taskId).toLowerCase();
      const html = String(card.innerHTML || '').slice(0, 30000).toLowerCase();
      if (html.includes(id)) return true;
      const taskLink = card.querySelector('a[href*=\"/task/' + id + '\"]');
      if (taskLink) return true;
      const taskImage = card.querySelector('img[src*=\"/tasks/' + id + '/\"]');
      return Boolean(taskImage);
    } catch {
      return false;
    }
  };

  const findAssetContainer = (el, taskId) => {
    let node = el instanceof Element ? el : null;
    let depth = 0;
    while (node && depth < 10) {
      const looksLikeCard = node.matches?.(
        'article, li, [role=\"listitem\"], [class*=\"card\"], [class*=\"item\"], [data-task-id]'
      );
      if (looksLikeCard && cardContainsTaskId(node, taskId)) return node;
      node = node.parentElement;
      depth += 1;
    }
    return null;
  };

  const mergeTask = (taskId, patch) => {
    if (!taskId) return;
    const id = String(taskId).toLowerCase();
    if (!id) return;
    const existing = out.get(id) || {
      kind: 'asset',
      taskId: id,
      url: origin + '/task/' + id,
      title: null,
      previewImageUrl: null,
      status: null,
    };
    const next = {
      ...existing,
      ...(patch || {}),
      taskId: id,
      url: origin + '/task/' + id,
    };
    // Prefer richer values.
    if (!next.title && existing.title) next.title = existing.title;
    if (!next.previewImageUrl && existing.previewImageUrl) next.previewImageUrl = existing.previewImageUrl;
    next.status = normalizeStatus(next.status || existing.status);
    out.set(id, next);
  };

  // 1) Regex-scan HTML/scripts for task IDs (captures queued tasks that may not have rendered cards yet).
  try {
    const html = String(document.documentElement?.innerHTML || '');
    const slice = html.length > 1_500_000 ? html.slice(0, 1_500_000) : html;
    let m = null;
    let guard = 0;
    while ((m = TASK_RE.exec(slice)) && guard < 2500) {
      const id = m[1];
      const idx = m.index || 0;
      const snippet = slice.slice(Math.max(0, idx - 220), Math.min(slice.length, idx + 520));
      // Only register task IDs here. Status/title are gathered from visible card/link regions.
      mergeTask(id, {});
      guard += 1;
    }
  } catch {
    // ignore
  }

  // 2) Visible/near-visible preview images.
  const imgs = Array.from(document.querySelectorAll('img')).slice(0, 3500);
  for (const img of imgs) {
    if (!(img instanceof HTMLImageElement)) continue;
    const src = String(img.currentSrc || img.src || '');
    if (!src) continue;
    const m = src.match(/\\/tasks\\/([0-9a-f-]{36})\\//i);
    if (!m) continue;
    const card = findAssetContainer(img, m[1]);
    const title =
      cleanTitle(img.getAttribute('alt')) ||
      cleanTitle(
        card
          ? String(card.textContent || '')
              .split(/\\n+/)
              .map(s => s.trim())
              .find(Boolean) || ''
          : ''
      ) ||
      null;
    const status = statusFromText(card?.textContent || '');
    mergeTask(m[1], { previewImageUrl: src, title, status });
  }

  // 3) Task links/cards.
  const anchors = Array.from(document.querySelectorAll('a[href], [data-href], [data-url]')).slice(0, 2200);
  for (const el of anchors) {
    const href =
      (el instanceof HTMLAnchorElement ? el.href : '') ||
      String(el.getAttribute?.('href') || el.getAttribute?.('data-href') || el.getAttribute?.('data-url') || '');
    if (!href) continue;
    const m = href.match(/\\/(?:task|tasks)\\/([0-9a-f-]{36})/i);
    if (!m) continue;
    const card = findAssetContainer(el, m[1]);
    const title =
      cleanTitle(el.getAttribute?.('aria-label')) ||
      cleanTitle(el.textContent || '') ||
      cleanTitle(
        card
          ? String(card.textContent || '')
              .split(/\\n+/)
              .map(s => s.trim())
              .find(Boolean) || ''
          : ''
      ) ||
      null;
    const status = statusFromText((el.textContent || '') + ' ' + (card?.textContent || ''));
    mergeTask(m[1], { title, status });
  }

  const assets = Array.from(out.values())
    .map(a => {
      const status = normalizeStatus(a.status);
      const isQueued = status ? QUEUED.has(status) : false;
      return { ...a, status: status || null, isQueued };
    })
    .sort((a, b) => Number(Boolean(b.isQueued)) - Number(Boolean(a.isQueued)));
  const queuedCount = assets.filter(a => a.isQueued).length;
  return { count: assets.length, queuedCount, assets: assets.slice(0, 300) };
})()`;
  return await runBrowserScript(windowId, script, 'List Meshy assets (scrape)');
};

const getLibraryAssetSnapshots = async (
  input: NormalizedInput,
  windowId: string
): Promise<LibraryAssetSnapshot[]> => {
  await ensureLibraryPage(input, windowId);
  const scraped = await extractAssetsFromLibrary(windowId).catch(() => null);
  return normalizeLibraryAssetSnapshots(scraped);
};

const normalizeLibraryAssetSnapshots = (scraped: unknown): LibraryAssetSnapshot[] => {
  const assets = Array.isArray((scraped as any)?.assets) ? ((scraped as any).assets as any[]) : [];
  return assets
    .filter(a => a && typeof a === 'object' && (a as any).kind === 'asset')
    .map(a => {
      const taskId =
        typeof (a as any).taskId === 'string' ? String((a as any).taskId).toLowerCase() : '';
      const status =
        typeof (a as any).status === 'string' && (a as any).status.trim().length > 0
          ? String((a as any).status)
          : null;
      const isQueued =
        Boolean((a as any).isQueued) || status === 'queued' || status === 'in_progress';
      return {
        kind: 'asset' as const,
        taskId,
        url: taskId ? `https://app.meshy.ai/task/${taskId}` : String((a as any).url || ''),
        title:
          typeof (a as any).title === 'string' && (a as any).title.trim().length > 0
            ? String((a as any).title)
            : null,
        previewImageUrl:
          typeof (a as any).previewImageUrl === 'string' &&
          (a as any).previewImageUrl.trim().length > 0
            ? String((a as any).previewImageUrl)
            : null,
        status,
        isQueued,
      };
    })
    .filter(a => Boolean(a.taskId && a.url));
};

const getCurrentPageLibraryAssetSnapshots = async (
  windowId: string
): Promise<LibraryAssetSnapshot[]> => {
  const scraped = await extractAssetsFromLibrary(windowId).catch(() => null);
  return normalizeLibraryAssetSnapshots(scraped);
};

const collectAssetsWithScrolling = async (
  input: NormalizedInput,
  windowId: string,
  minCount: number,
  maxScrollPages: number
): Promise<{ count: number; assets: any[]; scrollPages: number }> => {
  await ensureLibraryPage(input, windowId);
  let last: any = null;
  let pages = 0;
  for (let i = 0; i <= maxScrollPages; i += 1) {
    last = await extractAssetsFromLibrary(windowId).catch(() => null);
    const assets = Array.isArray((last as any)?.assets) ? ((last as any).assets as any[]) : [];
    if (assets.length >= minCount) {
      pages = i;
      break;
    }
    pages = i;
    await runBrowserScript(
      windowId,
      'window.scrollTo(0, document.body.scrollHeight); true;',
      'Scroll Meshy assets (download_all_assets)'
    ).catch(() => null);
    await sleep(650);
  }
  const assets = Array.isArray((last as any)?.assets) ? ((last as any).assets as any[]) : [];
  return { count: assets.length, assets, scrollPages: pages };
};

const extractDownloadLinks = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const links = [];
  const anchors = Array.from(document.querySelectorAll('a[href]'))
    .slice(0, 2500)
    .filter(a => a instanceof HTMLAnchorElement);
  for (const a of anchors) {
    const href = a.href || '';
    if (!href) continue;
    const l = href.toLowerCase();
    if (l.includes('download') || l.endsWith('.glb') || l.endsWith('.fbx') || l.endsWith('.obj') || l.endsWith('.stl') || l.endsWith('.usdz') || l.includes('.glb?') || l.includes('.fbx?') || l.includes('.obj?') || l.includes('.stl?') || l.includes('.usdz?')) {
      const text = ((a.textContent || '') + ' ' + (a.getAttribute('aria-label') || '')).trim().slice(0, 120);
      links.push({ url: href, text: text || null });
    }
  }
  // Try buttons that have data-href / onclick-like attributes.
  const buttons = Array.from(document.querySelectorAll('button, [role=\"button\"]'));
  for (const b of buttons) {
    const attrs = ['data-href', 'data-url', 'href'].map(k => b.getAttribute?.(k)).filter(Boolean);
    for (const href of attrs) {
      const l = String(href).toLowerCase();
      if (l.includes('download') || l.includes('.glb') || l.includes('.fbx') || l.includes('.obj') || l.includes('.stl') || l.includes('.usdz')) {
        links.push({ url: String(href), text: ((b.textContent || '') + ' ' + (b.getAttribute?.('aria-label') || '')).trim().slice(0, 120) || null });
      }
    }
  }

  const seen = new Set();
  const out = [];
  for (const entry of links) {
    const u = entry.url;
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(entry);
  }
  return { count: out.length, links: out.slice(0, 100) };
})()`;
  return await runBrowserScript(windowId, script, 'Extract Meshy download links');
};

const revealDownloadUi = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();

  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="link"]'));
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    let s = 0;
    if (combined.includes('download')) s += 6;
    if (combined.includes('export')) s += 5;
    if (combined.includes('glb') || combined.includes('fbx') || combined.includes('obj') || combined.includes('stl') || combined.includes('usdz')) s += 2;
    if (combined.includes('...') || combined.includes('more') || combined.includes('menu')) s += 1;
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

  if (best) {
    try { best.click(); } catch {}
    return {
      clicked:
        (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
          0,
          120
        ) || null,
    };
  }
  return { clicked: null };
})()`;
  return await runBrowserScript(windowId, script, 'Reveal Meshy download/export UI');
};

const clickExportFormat = async (windowId: string, format: string) => {
  const fmt = (format || 'any').toLowerCase();
  if (fmt === 'any') return { clicked: null };
  const script = `(() => {
  const fmt = ${JSON.stringify(fmt)};
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="menuitem"]'));
  const match = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    return combined.includes(fmt);
  };

  const pick = nodes.find(el => isVisible(el) && match(el));
  if (pick) {
    try { pick.click(); } catch {}
    return { clicked: (text(pick) || pick.getAttribute?.('aria-label') || pick.getAttribute?.('title') || '').slice(0, 120) || null };
  }
  return { clicked: null };
})()`;
  const result = await runBrowserScript(windowId, script, `Click Meshy export format (${fmt})`);
  return result && typeof result === 'object' ? (result as any) : { clicked: null };
};

const clickTextureUi = async (windowId: string) => {
  // Best-effort: attempt to open Meshy's texture/retexture UI panel so file inputs become visible.
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="link"], [data-testid]'));
  const hasRemeshNeighbor = (el) => {
    if (!el || !(el instanceof Element)) return false;
    try {
      const parent = el.parentElement;
      const parentText = lower(clean(parent?.textContent || '').slice(0, 260));
      if (parentText.includes('remesh')) return true;
      const grand = parent?.parentElement;
      const grandText = lower(clean(grand?.textContent || '').slice(0, 360));
      return grandText.includes('remesh');
    } catch {
      return false;
    }
  };

  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const testid = lower(el.getAttribute?.('data-testid') || '');
    const combined = [t, aria, title, testid].join(' ');
    let s = 0;
    if (combined.includes('texturize model')) s += 14;
    if (combined.includes('texturize this model')) s += 14;
    if (combined.includes('ai texturing')) s += 13;
    if (combined.includes('go to texturing')) s += 12;
    if (combined.includes('retexture')) s += 10;
    if (combined.includes('texture')) s += 9;
    if (combined.includes('texturize')) s += 9;
    if (combined === 'texture') s += 8;
    if (hasRemeshNeighbor(el) && (combined.includes('texture') || combined.includes('texturize'))) s += 16; // Prefer "Texture" button near "Remesh" for mode switch.
    if (combined.includes('material')) s += 4;
    if (combined.includes('paint')) s += 2;
    if (combined.includes('style')) s += 1;
    if (combined.includes('upload')) s += 1;
    if (combined.includes('download') || combined.includes('export') || combined.includes('rig')) s -= 4;
    if (combined.includes('delete') || combined.includes('remove')) s -= 6;
    if (combined.includes('sign in') || combined.includes('login')) s -= 6;
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

  if (!best || bestScore < 6) return { clicked: null, attempted: false };
  try { best.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { best.click(); } catch {}
  return {
    clicked:
      (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
        0,
        160
      ) || null,
    attempted: true,
  };
})()`;
  return await runBrowserScript(windowId, script, 'Open Meshy texture UI');
};

const clickTextureSidebarBelowRemesh = async (windowId: string) => {
  // Explicit side-rail step: click "Texture" directly below "Remesh".
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const inLeftSidebar = (el) => {
    try {
      const r = el.getBoundingClientRect();
      return r.left >= 0 && r.left < 320;
    } catch {
      return false;
    }
  };

  const isClickable = (el) => {
    if (!(el instanceof Element)) return false;
    const tag = String(el.tagName || '').toLowerCase();
    if (tag === 'button' || tag === 'a') return true;
    const role = lower(el.getAttribute?.('role') || '');
    if (role === 'button' || role === 'tab' || role === 'menuitem' || role === 'link') return true;
    const testid = lower(el.getAttribute?.('data-testid') || '');
    if (testid.includes('button') || testid.includes('tab')) return true;
    try { if (typeof el.onclick === 'function') return true; } catch {}
    try {
      const style = window.getComputedStyle(el);
      if (lower(style.cursor || '') === 'pointer') return true;
    } catch {}
    const tabindex = Number(el.getAttribute?.('tabindex'));
    if (Number.isFinite(tabindex) && tabindex >= 0) return true;
    return false;
  };

  const toClickableAncestor = (el) => {
    let node = el;
    for (let i = 0; i < 8 && node; i += 1) {
      if (isClickable(node) && isVisible(node)) return node;
      node = node.parentElement;
    }
    return null;
  };

  const labelNodes = Array.from(
    document.querySelectorAll('span, div, p, button, a, [role="button"], [role="tab"], [data-testid]')
  ).filter(el => isVisible(el));

  const exactLabelCandidates = (label) =>
    labelNodes
      .map(el => ({ el, t: clean(text(el)) }))
      .filter(entry => {
        const t = lower(entry.t);
        if (!t) return false;
        if (!(t === label || t.startsWith(label + ' ') || t.endsWith(' ' + label))) return false;
        return t.length <= 64;
      })
      .map(entry => {
        const clickable = toClickableAncestor(entry.el);
        if (!clickable) return null;
        return { labelEl: entry.el, clickable, text: entry.t };
      })
      .filter(Boolean);

  const remeshCandidates = exactLabelCandidates('remesh')
    .filter(entry => inLeftSidebar(entry.clickable))
    .map(entry => {
      const r = entry.clickable.getBoundingClientRect();
      let score = 0;
      if (lower(entry.text) === 'remesh') score += 8;
      if (r.left < 220) score += 4;
      if (r.width < 220) score += 2;
      return { ...entry, r, score };
    })
    .sort((a, b) => b.score - a.score);

  const remesh = remeshCandidates[0];
  if (!remesh) return { clicked: null, attempted: false, reason: 'no_remesh_sidebar_target' };

  const textureCandidates = exactLabelCandidates('texture')
    .filter(entry => inLeftSidebar(entry.clickable))
    .map(entry => {
      const r = entry.clickable.getBoundingClientRect();
      let score = 0;
      if (lower(entry.text) === 'texture') score += 12;
      if (lower(entry.text).includes('texture')) score += 8;
      if (r.top > remesh.r.top + 2) score += 12;
      if (r.top < remesh.r.top - 8) score -= 10;
      const verticalDelta = Math.abs(r.top - (remesh.r.top + remesh.r.height));
      score += Math.max(0, 10 - Math.min(10, Math.round(verticalDelta / 12)));
      const leftDelta = Math.abs(r.left - remesh.r.left);
      score += Math.max(0, 6 - Math.min(6, Math.round(leftDelta / 18)));
      return { ...entry, r, score };
    })
    .sort((a, b) => b.score - a.score);

  const texture = textureCandidates[0];
  if (!texture || texture.score < 10) {
    return {
      clicked: null,
      attempted: false,
      reason: 'no_texture_below_remesh',
      remesh: clean(text(remesh.clickable)) || remesh.text || null,
    };
  }

  try { texture.clickable.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { texture.clickable.click(); } catch {}
  return {
    clicked: clean(text(texture.clickable)) || texture.text || null,
    attempted: true,
    remesh: clean(text(remesh.clickable)) || remesh.text || null,
  };
})()`;
  return await runBrowserScript(windowId, script, 'Click Meshy Texture sidebar below Remesh');
};

const clickTextureModeNav = async (windowId: string) => {
  // Recorded successful flow: click left-side "Texture" mode first.
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="tab"], [role="link"], [data-testid]'));
  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const testid = lower(el.getAttribute?.('data-testid') || '');
    const combined = [t, aria, title, testid].join(' ');
    const hasTextureWord =
      combined.includes('texture') ||
      combined.includes('texturize') ||
      combined.includes('ai texturing');
    let s = 0;
    if (!hasTextureWord) return -8;
    if (combined.includes('texture')) s += 8;
    if (combined.includes('texturize')) s += 8;
    if (combined.includes('ai texturing')) s += 10;
    if (combined.includes('mode')) s += 2;
    if (combined.includes('download') || combined.includes('export') || combined.includes('rig')) s -= 6;
    try {
      const r = el.getBoundingClientRect();
      if (r.left < 180) s += 10;
      if (r.width < 220) s += 2;
    } catch {}
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

  if (!best || bestScore < 10) return { clicked: null, attempted: false };
  try { best.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { best.click(); } catch {}
  return {
    clicked:
      (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
        0,
        160
      ) || null,
    attempted: true,
  };
})()`;
  return await runBrowserScript(windowId, script, 'Open Meshy texture mode (left nav)');
};

const clickTextureAssetAction = async (windowId: string, taskId?: string) => {
  // Recorded successful flow: click the per-asset "Texture" button (near Remesh) after entering texture mode.
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const wantedTaskId = ${JSON.stringify(taskId || '')};
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const hasRemeshNeighbor = (el) => {
    if (!el || !(el instanceof Element)) return false;
    try {
      const parent = el.parentElement;
      const parentText = lower(clean(parent?.textContent || '').slice(0, 260));
      if (parentText.includes('remesh')) return true;
      const grand = parent?.parentElement;
      const grandText = lower(clean(grand?.textContent || '').slice(0, 420));
      return grandText.includes('remesh');
    } catch {
      return false;
    }
  };

  const sameCardLooksLikeTask = (el, id) => {
    if (!id || !el || !(el instanceof Element)) return false;
    try {
      const card = el.closest('article, li, [role="listitem"], [data-testid], div');
      if (!card) return false;
      const html = String(card.innerHTML || '').slice(0, 20000);
      if (html.includes(id)) return true;
      const imgs = Array.from(card.querySelectorAll('img')).slice(0, 10);
      return imgs.some(img => String(img.currentSrc || img.src || '').includes('/tasks/' + id + '/'));
    } catch {
      return false;
    }
  };

  const nodes = Array.from(document.querySelectorAll('button, [role="button"], a[role="button"], [data-testid]'));
  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const testid = lower(el.getAttribute?.('data-testid') || '');
    const combined = [t, aria, title, testid].join(' ');
    let s = 0;
    if (combined.includes('texture')) s += 10;
    if (combined.includes('texturize')) s += 10;
    if (combined === 'texture') s += 10;
    if (hasRemeshNeighbor(el)) s += 14;
    if (sameCardLooksLikeTask(el, wantedTaskId)) s += 24;
    if (combined.includes('download') || combined.includes('export') || combined.includes('rig')) s -= 8;
    if (combined.includes('delete') || combined.includes('remove')) s -= 10;
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

  if (!best || bestScore < 12) return { clicked: null, attempted: false };
  try { best.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { best.click(); } catch {}
  return {
    clicked:
      (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
        0,
        160
      ) || null,
    attempted: true,
  };
})()`;
  return await runBrowserScript(windowId, script, 'Start Meshy texturing for selected asset');
};

const getRecentDownloadCandidates = async (windowId: string) => {
  const script = `(() => {
  const out = [];
  try {
    const entries = performance.getEntriesByType('resource');
    const tail = entries.slice(Math.max(0, entries.length - 250));
    for (const e of tail) {
      const name = (e && e.name) ? String(e.name) : '';
      if (!name) continue;
      const l = name.toLowerCase();
      if (l.includes('downloadable-status')) continue;
      if (l.includes('download') || l.includes('.glb') || l.includes('.fbx') || l.includes('.obj') || l.includes('.stl') || l.includes('.usdz')) {
        out.push(name);
      }
    }
  } catch {}
  const seen = new Set();
  const uniq = [];
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const u = out[i];
    if (seen.has(u)) continue;
    seen.add(u);
    uniq.push(u);
  }
  uniq.reverse();
  return { count: uniq.length, urls: uniq.slice(-60) };
})()`;
  return await runBrowserScript(windowId, script, 'Find recent Meshy download URLs');
};

const fetchDownloadableStatusExportUrls = async (
  windowId: string,
  taskId: string
): Promise<{ ok: boolean; urls: string[]; sample?: any }> => {
  const script = `(() => {
  const taskId = ${JSON.stringify(taskId)};
  const statusUrl = 'https://api.meshy.ai/web/v2/tasks/' + encodeURIComponent(taskId) + '/downloadable-status?type=Task';
  const urlRe = /(https?:\\/\\/[^\\s\"']+\\.(?:glb|fbx|obj|stl|usdz|zip)(?:\\?[^\\s\"']*)?)/gi;
  const clean = (u) => {
    try { return String(u || '').trim(); } catch { return ''; }
  };

  return (async () => {
    try {
      const res = await fetch(statusUrl, { credentials: 'include' });
      const text = await res.text();
      const urls = [];
      let m = null;
      let count = 0;
      while ((m = urlRe.exec(text)) && count < 40) {
        urls.push(clean(m[1]));
        count += 1;
      }
      const uniq = Array.from(new Set(urls.filter(Boolean)));
      return { ok: true, urls: uniq.slice(0, 40), status: res.status, statusUrl };
    } catch (e) {
      return { ok: false, urls: [], error: String(e && e.message ? e.message : e), statusUrl };
    }
  })();
})()`;
  const result = await runBrowserScript(windowId, script, 'Fetch Meshy downloadable-status JSON');
  if (!result || typeof result !== 'object') return { ok: false, urls: [] };
  const urls = Array.isArray((result as any).urls)
    ? ((result as any).urls as any[]).map((u: any) => String(u || '')).filter(Boolean)
    : [];
  return { ok: Boolean((result as any).ok), urls, sample: result };
};

const listBrowserTabs = async (windowId: string, timeoutMs: number = 15000) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'list_tabs', windowId },
    reason: 'List browser tabs (Meshy)',
    timeoutMs,
  });
  const result = unwrapToolResult(response) || {};
  const tabs = Array.isArray((result as any).tabs) ? ((result as any).tabs as any[]) : [];
  return tabs
    .map(t => ({
      tabId: typeof t?.tabId === 'string' || typeof t?.tabId === 'number' ? t.tabId : undefined,
      url: typeof t?.url === 'string' ? t.url : undefined,
      title: typeof t?.title === 'string' ? t.title : undefined,
      active: Boolean(t?.active),
    }))
    .filter(t => t.url);
};

const resolveDedicatedMeshyWindowId = ({
  dedicatedWindowId,
  createdTabId,
  tabs,
}: {
  dedicatedWindowId: string;
  createdTabId?: string;
  tabs: Array<{ tabId?: string | number; url?: string; active?: boolean }>;
}): string | null => {
  if (!dedicatedWindowId) return null;
  if (!Array.isArray(tabs) || tabs.length === 0) return dedicatedWindowId;

  if (createdTabId) {
    const created = tabs.find(t => String(t?.tabId ?? '') === createdTabId);
    if (created) {
      const createdUrl = typeof created.url === 'string' ? created.url : '';
      // Prefer the explicit new tab from open_tab. This avoids taking over the user's active tab
      // when providers return the parent active tab as windowId plus a separate tabId.
      if (
        !created.active ||
        !createdUrl ||
        createdUrl === 'about:blank' ||
        /meshy\.ai/i.test(createdUrl)
      ) {
        return createdTabId;
      }
    }
  }

  const openedTab = tabs.find(t => String(t?.tabId ?? '') === dedicatedWindowId);
  if (!openedTab || !openedTab.active) return dedicatedWindowId;

  const openedUrl = typeof openedTab.url === 'string' ? openedTab.url : '';
  if (/meshy\.ai/i.test(openedUrl)) return dedicatedWindowId;

  const recoveryTab = tabs.find(
    t =>
      !!t?.tabId &&
      String(t.tabId) !== dedicatedWindowId &&
      !t.active &&
      typeof t.url === 'string' &&
      /meshy\.ai/i.test(t.url)
  );
  return recoveryTab ? String(recoveryTab.tabId) : null;
};

export const __internal_resolveDedicatedMeshyWindowId = resolveDedicatedMeshyWindowId;

const closeBrowserTab = async (windowId: string, tabId: string | number) => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'close_tab',
      windowId,
      tabId: typeof tabId === 'number' ? tabId : Number(tabId),
    },
    reason: 'Close extra browser tab (Meshy)',
    timeoutMs: 15000,
  }).catch(() => null);
};

const closeExtraMeshyTabs = async (windowId: string, keepUrl?: string) => {
  // Best-effort cleanup: Meshy UI card clicks may open /task pages in new tabs.
  // Keep the active tab + the optional keepUrl (if present), close others on meshy.ai domains.
  const tabs = await listBrowserTabs(windowId, 15000).catch(() => []);
  const keep = (keepUrl || '').trim();
  const candidates = tabs.filter(
    t => typeof t?.url === 'string' && /meshy\.ai/i.test(String(t.url))
  );

  // If we can’t tell which is active (provider-dependent), try to match by current URL.
  let active = candidates.find(t => t.active);
  if (!active) {
    const currentUrl = await runBrowserScript(
      windowId,
      'String(location.href || \"\")',
      'Get current Meshy tab URL (tab cleanup)'
    ).catch(() => null);
    if (typeof currentUrl === 'string' && currentUrl) {
      active = candidates.find(t => String(t.url) === currentUrl);
    }
  }
  // Some providers don't reliably mark active tabs. If we still can't determine an active tab,
  // keep the first Meshy tab to prevent tab explosions across repeated runs.
  if (!active) {
    active = candidates[0];
  }
  if (!active) return { closed: 0 };

  let closed = 0;
  for (const t of candidates) {
    if (!t?.tabId) continue;
    if (t.tabId === active.tabId) continue;
    if (keep && String(t.url) === keep) continue;
    await closeBrowserTab(windowId, t.tabId);
    closed += 1;
  }
  return { closed };
};

const summarizeUrls = (urls: Array<string | undefined | null>, limit: number) => {
  const uniq: string[] = [];
  const seen = new Set<string>();
  for (const u of urls) {
    const s = typeof u === 'string' ? u.trim() : '';
    if (!s || seen.has(s)) continue;
    seen.add(s);
    uniq.push(s);
    if (uniq.length >= limit) break;
  }
  return uniq;
};

const summarizeTabsForOutput = (
  tabs: Array<{ url?: string; title?: string; active?: boolean }>
) => {
  const activeUrl = tabs.find(t => t.active && typeof t.url === 'string')?.url;
  const urls = summarizeUrls(
    tabs.map(t => t.url),
    8
  );
  return {
    count: tabs.length,
    activeUrl: typeof activeUrl === 'string' ? activeUrl : null,
    urls,
  };
};

const clickRigUi = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="link"]'));
  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    let s = 0;
    if (combined.includes('rig')) s += 8;
    if (combined.includes('auto rig') || combined.includes('autor ig') || combined.includes('auto-rig')) s += 8;
    if (combined.includes('humanoid') || combined.includes('biped') || combined.includes('skeleton')) s += 4;
    if (combined.includes('animate') || combined.includes('animation')) s += 2;
    if (combined.includes('pose') || combined.includes('t-pose') || combined.includes('t pose')) s += 2;
    if (combined.includes('export')) s += 1; // sometimes rig is under export menu
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

  if (!best || bestScore < 6) {
    return { clicked: null, attempted: false };
  }
  try { best.click(); } catch {}
  return {
    clicked:
      (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
        0,
        160
      ) || null,
    attempted: true,
  };
})()`;
  return await runBrowserScript(windowId, script, 'Click Meshy rig UI');
};

const clickRigConfirm = async (windowId: string) => {
  // After opening rig UI, try to click a confirm/start button and/or select humanoid.
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const nodes = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], a'));
  const wants = [
    'humanoid', 'biped', 'skeleton',
    'start', 'confirm', 'apply', 'generate', 'create', 'run', 'rig'
  ];

  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    let s = 0;
    for (const w of wants) if (combined.includes(w)) s += 2;
    if (combined.includes('cancel') || combined.includes('close')) s -= 3;
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

    if (!best || bestScore < 2) return { clicked: null, attempted: false };
    try { best.click(); } catch {}
    return {
      clicked:
        (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
          0,
          160
        ) || null,
      attempted: true,
    };
  })()`;
  return await runBrowserScript(windowId, script, 'Confirm Meshy rig action');
};

const isTexturedModelUrl = (url: string): boolean => {
  const l = String(url || '').toLowerCase();
  if (!l) return false;
  if (l.includes('/output/textured')) return true;
  return /(?:^|[._/-])textured(?:[._/-]|$)/i.test(l);
};

export const __internal_isTexturedModelUrl = isTexturedModelUrl;

const pickLinkByFormat = (
  links: Array<{ url: string; text?: string | null }>,
  format: string,
  options?: { preferTextured?: boolean; requireTextured?: boolean }
) => {
  const fmt = (format || 'any').toLowerCase();
  const shouldFilterForTextured =
    fmt !== 'stl' && (options?.preferTextured === true || options?.requireTextured === true);
  const requiresTextured = shouldFilterForTextured && options?.requireTextured === true;
  const isBadUrl = (u: string) => {
    const l = (u || '').toLowerCase();
    if (/\.(json|js|css|map|txt)(\\?|#|$)/i.test(u)) return true;
    // Meshy uses "downloadable-status" JSON endpoints; don't mistake them for binary downloads.
    if (l.includes('downloadable-status')) return true;
    if (l.includes('/graphql') || l.includes('/trpc/')) return true;
    if (l.includes('metrics') || l.includes('analytics')) return true;
    return false;
  };

  const matchesExt = (u: string, ext: string) => new RegExp(`\\.${ext}(\\\\?|#|$)`, 'i').test(u);
  const matchesFormatQuery = (u: string, ext: string) =>
    new RegExp(
      `(?:[?&](?:format|ext|type|fileType|file_format|fileFormat|model_format|modelFormat)=${ext})(?:[&#]|$)`,
      'i'
    ).test(u);
  const isKnownModelUrl = (u: string) => /\.(glb|fbx|obj|stl|usdz|zip)(\\?|#|$)/i.test(u);
  const isLikelyBinaryDownload = (u: string) => {
    const l = (u || '').toLowerCase();
    if (l.includes('downloadable-status')) return false;
    if (isKnownModelUrl(u)) return true;
    // Some Meshy exports are served from API endpoints without an extension, but include a format query.
    if (
      l.includes('download') &&
      (matchesFormatQuery(u, 'glb') ||
        matchesFormatQuery(u, 'fbx') ||
        matchesFormatQuery(u, 'obj') ||
        matchesFormatQuery(u, 'stl') ||
        matchesFormatQuery(u, 'usdz'))
    ) {
      return true;
    }
    return false;
  };

  const cleaned = (links || [])
    .map(l => ({ url: String(l.url || ''), text: l.text ?? null }))
    .filter(l => l.url)
    .filter(l => !isBadUrl(l.url));

  const scoreUrl = (u: string) => {
    const l = (u || '').toLowerCase();
    let s = 0;
    if (isTexturedModelUrl(u)) s += 80;
    // Prefer canonical "model" outputs if present.
    if (l.includes('/output/model.')) s += 40;
    // De-prioritize animation exports by default.
    if (l.includes('animation_') || l.includes('/animation')) s -= 35;
    if (l.includes('walking') || l.includes('run') || l.includes('idle')) s -= 10;
    // "armature"/"withskin" can be useful for rigged models, but are often not the user's intent for a plain download.
    if (l.includes('armature')) s -= 15;
    if (l.includes('withskin')) s -= 5;
    // Penalize gigantic signed URLs to reduce output size issues when multiple are available.
    // (We still download with the full URL; this is only used for ordering.)
    if (u.length > 600) s -= 3;
    return s;
  };

  const filterByTexturePreference = (
    candidates: Array<{ url: string; text?: string | null }>
  ): Array<{ url: string; text?: string | null }> => {
    if (!shouldFilterForTextured) return candidates;
    const textured = candidates.filter(c => isTexturedModelUrl(c.url));
    if (textured.length > 0) return textured;
    return requiresTextured ? [] : candidates;
  };

  if (fmt !== 'any') {
    const byExt = filterByTexturePreference(cleaned.filter(l => matchesExt(l.url, fmt))).sort(
      (a, b) => scoreUrl(b.url) - scoreUrl(a.url)
    );
    if (byExt[0]) return byExt[0];
    const byQuery = filterByTexturePreference(
      cleaned.filter(l => matchesFormatQuery(l.url, fmt))
    ).sort((a, b) => scoreUrl(b.url) - scoreUrl(a.url));
    if (byQuery[0]) return byQuery[0];
    // Do not guess; a random JSON "download" endpoint is often a status API.
    return null;
  }

  // fmt=any: prefer a real model export first.
  const models = filterByTexturePreference(cleaned.filter(l => isLikelyBinaryDownload(l.url))).sort(
    (a, b) => scoreUrl(b.url) - scoreUrl(a.url)
  );
  if (models[0]) return models[0];
  return null;
};

export const __internal_pickLinkByFormat = pickLinkByFormat;

const ensureLibraryPage = async (input: NormalizedInput, windowId: string) => {
  const origin = getOrigin(await getCurrentUrl(windowId));
  const candidates = [
    workspaceQueryUrl(origin, 'layoutMode=myAssets'),
    workspaceUrl(origin),
    'https://app.meshy.ai/library',
    'https://app.meshy.ai/assets',
    'https://app.meshy.ai/workspace',
  ];
  for (const u of candidates) {
    try {
      await navigateInBackground(windowId, u, 'Open Meshy assets/library');
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
      await installNoNewTabGuard(windowId).catch(() => null);
      const info = await getPageInfo(windowId, 'Confirm Meshy assets page');
      const url = (info.url || '').toLowerCase();
      // Avoid accepting "discover/community" as the "assets/library" destination.
      const looksRight =
        url.includes('/workspace') || url.includes('/library') || url.includes('/assets');
      if (looksRight) {
        return;
      }
    } catch {
      // try next
    }
  }
};

const ensureImageTo3dPage = async (input: NormalizedInput, windowId: string) => {
  const origin = getOrigin(await getCurrentUrl(windowId));
  const candidates = [
    workspaceUrl(origin, 'genMode-img3d'),
    'https://app.meshy.ai/image-to-3d',
    'https://app.meshy.ai/image-to-3d/create',
    'https://app.meshy.ai/workspace/image-to-3d',
    'https://app.meshy.ai/tools/image-to-3d',
  ];
  for (const u of candidates) {
    try {
      await navigateInBackground(windowId, u, 'Open Meshy Image to 3D');
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
      await installNoNewTabGuard(windowId).catch(() => null);
      const probe = await tagAndFindFileInputs(windowId, 'source');
      if (probe.selector) return;
    } catch {
      // try next
    }
  }
};

const probeForPromptField = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 12 && r.height > 12 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch {
      return false;
    }
  };
  const inputs = Array.from(
    document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"]')
  ).filter(el => isVisible(el));
  const target = inputs.find(el => {
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const ph = lower(el.getAttribute?.('placeholder') || '');
    const c = aria + ' ' + ph;
    return c.includes('prompt') || c.includes('describe') || c.includes('text') || c.includes('style');
  }) || inputs[0] || null;
  return { found: !!target };
})()`;
  const result = await runBrowserScript(windowId, script, 'Probe for Meshy prompt input');
  return { found: Boolean((result as any)?.found) };
};

const ensureTextTo3dPage = async (input: NormalizedInput, windowId: string) => {
  const origin = getOrigin(await getCurrentUrl(windowId));
  const candidates = [
    workspaceUrl(origin, 'genMode-text3d'),
    'https://app.meshy.ai/text-to-3d',
    'https://app.meshy.ai/text-to-3d/create',
    'https://app.meshy.ai/workspace/text-to-3d',
    'https://app.meshy.ai/tools/text-to-3d',
  ];
  for (const u of candidates) {
    try {
      await navigateInBackground(windowId, u, 'Open Meshy Text to 3D');
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
      await installNoNewTabGuard(windowId).catch(() => null);
      // Heuristic: if we can find any prompt-like field, assume we're on the right page.
      const probe = await probeForPromptField(windowId);
      if (probe.found) {
        return;
      }
    } catch {
      // try next
    }
  }
};

const extractTaskIdFromUrl = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const m = url.match(/\/task\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return m?.[1];
};

const clickAssetByTaskId = async (windowId: string, taskId: string) => {
  // Keep scripts short; some providers return "missing value" if the JS payload/result is too large.
  const script = `(() => {
  const id = ${JSON.stringify(taskId)};
  const isVis = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
    } catch { return false; }
  };

  // Prefer direct anchors if present.
  try {
    const a = Array.from(document.querySelectorAll('a[href]')).find(x => isVis(x) && String(x.href||'').includes(id));
    if (a) {
      try { a.target = '_self'; a.rel = 'noopener'; } catch {}
      try { a.scrollIntoView({ block: 'center' }); } catch {}
      try { a.click(); } catch {}
      return JSON.stringify({ clicked: true, method: 'anchor' });
    }
  } catch {}

  // Otherwise find the preview image URL, then click a nearby clickable ancestor.
  const imgs = Array.from(document.querySelectorAll('img')).slice(0, 2500);
  const img = imgs.find(x => isVis(x) && String(x.currentSrc || x.src || '').includes('/tasks/' + id + '/'));
  if (!img) return JSON.stringify({ clicked: false, method: 'no_img' });

  let el = img;
  for (let i = 0; i < 7; i += 1) {
    const p = el && el.parentElement ? el.parentElement : null;
    if (!p) break;
    const tag = String(p.tagName || '').toUpperCase();
    const role = String(p.getAttribute && p.getAttribute('role') || '').toLowerCase();
    let clickable = tag === 'A' || tag === 'BUTTON' || role === 'button' || role === 'link';
    try { if (!clickable && typeof p.onclick === 'function') clickable = true; } catch {}
    try { if (!clickable && getComputedStyle(p).cursor === 'pointer') clickable = true; } catch {}
    if (clickable) { el = p; break; }
    el = p;
  }

  try {
    if (el && el.tagName && String(el.tagName).toUpperCase() === 'A') {
      el.target = '_self';
      el.rel = 'noopener';
    }
  } catch {}
  try { el.scrollIntoView({ block: 'center' }); } catch {}
  try { el.click(); } catch {}
  return JSON.stringify({ clicked: true, method: 'img_ancestor' });
})()`;
  return await runBrowserScript(windowId, script, 'Select Meshy asset by taskId');
};

const ensureTexturingPage = async (input: NormalizedInput, windowId: string) => {
  const origin = getOrigin(await getCurrentUrl(windowId));
  const candidates = [
    workspaceUrl(origin, 'genMode-upload'), // "AI Texturing" in current UI
    'https://app.meshy.ai/workspace#genMode-upload',
    'https://app.meshy.ai/ai-texturing',
    'https://app.meshy.ai/tools/ai-texturing',
  ];
  for (const u of candidates) {
    try {
      await navigateInBackground(windowId, u, 'Open Meshy AI Texturing');
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
      await installNoNewTabGuard(windowId).catch(() => null);
      // Heuristic: prompt-like field OR any file input indicates we reached a tool page.
      const promptProbe = await probeForPromptField(windowId).catch(() => ({ found: false }));
      const fileProbe = await tagAndFindFileInputs(windowId, 'texture').catch(() => ({
        selector: null,
      }));
      if (promptProbe.found || (fileProbe as any)?.selector) {
        return;
      }
    } catch {
      // try next
    }
  }
};

const getLibraryAssetUrls = async (input: NormalizedInput, windowId: string): Promise<string[]> => {
  const assets = await getLibraryAssetSnapshots(input, windowId).catch(() => []);
  return assets.map(a => a.url).filter(Boolean);
};

const waitForNewLibraryAssetSnapshot = async (
  input: NormalizedInput,
  windowId: string,
  baseline: LibraryAssetSnapshot[],
  timeoutMs: number,
  pollMs: number
): Promise<LibraryAssetSnapshot | undefined> => {
  const baselineIds = new Set((baseline || []).map(a => a.taskId).filter(Boolean));
  const baselineById = new Map(
    (baseline || [])
      .filter(a => Boolean(a?.taskId))
      .map(a => [String(a.taskId).toLowerCase(), a] as const)
  );
  const isActiveStatus = (status: string | null | undefined) =>
    status === 'queued' || status === 'in_progress';
  const pickTransitionedAsset = (current: LibraryAssetSnapshot[]) =>
    current.find(asset => {
      const prev = baselineById.get(String(asset.taskId || '').toLowerCase());
      if (!prev) return false;
      const prevActive = Boolean(prev.isQueued) || isActiveStatus(prev.status);
      const nowActive = Boolean(asset.isQueued) || isActiveStatus(asset.status);
      // Meshy sometimes reuses an existing task/card and flips it back into a running state.
      return nowActive && (!prevActive || prev.status !== asset.status);
    });
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  // Navigate to the library once, then poll in-place to avoid repeatedly hijacking/refreshing tabs.
  await ensureLibraryPage(input, windowId).catch(() => null);
  while (Date.now() < deadline) {
    let current = await getCurrentPageLibraryAssetSnapshots(windowId).catch(() => []);
    if (current.length === 0) {
      await ensureLibraryPage(input, windowId).catch(() => null);
      current = await getCurrentPageLibraryAssetSnapshots(windowId).catch(() => []);
    }
    const found = current.find(a => a.taskId && !baselineIds.has(a.taskId));
    if (found) return found;
    const transitioned = pickTransitionedAsset(current);
    if (transitioned) return transitioned;
    await sleep(Math.max(500, pollMs));
  }
  let current = await getCurrentPageLibraryAssetSnapshots(windowId).catch(() => []);
  if (current.length === 0) {
    await ensureLibraryPage(input, windowId).catch(() => null);
    current = await getCurrentPageLibraryAssetSnapshots(windowId).catch(() => []);
  }
  return (
    current.find(a => a.taskId && !baselineIds.has(a.taskId)) || pickTransitionedAsset(current)
  );
};

const getTopLibraryAssetUrl = async (
  input: NormalizedInput,
  windowId: string
): Promise<string | undefined> => {
  const urls = await getLibraryAssetUrls(input, windowId).catch(() => []);
  return urls && urls.length > 0 ? urls[0] : undefined;
};

type TexturingTaskResolutionInput = {
  createdUrl: string | undefined;
  createdSnapshot?: Pick<LibraryAssetSnapshot, 'taskId' | 'url'>;
  origin: string;
  awaitMode: boolean;
};

type TexturingTaskResolutionResult = {
  createdUrl: string | undefined;
  createdTaskId: string | undefined;
  taskResolution: 'created_url' | 'library_snapshot' | 'unresolved';
};

const resolveTexturingTaskResolution = (
  input: TexturingTaskResolutionInput
): TexturingTaskResolutionResult => {
  let createdUrl = normalizeToMeshyTaskUrl(input.origin, input.createdUrl) || input.createdUrl;
  let createdTaskId = extractTaskIdFromAnything(createdUrl);
  let taskResolution: TexturingTaskResolutionResult['taskResolution'] = createdTaskId
    ? 'created_url'
    : 'unresolved';

  if (!createdTaskId && input.createdSnapshot?.taskId) {
    createdTaskId = input.createdSnapshot.taskId;
    createdUrl = input.createdSnapshot.url || `https://app.meshy.ai/task/${createdTaskId}`;
    taskResolution = 'library_snapshot';
  }

  if (input.awaitMode && !createdTaskId) {
    throw new Error(
      'Could not resolve the created Meshy task ID for texturing. Refusing to download an unrelated latest asset.'
    );
  }

  return { createdUrl, createdTaskId, taskResolution };
};

export const __internal_resolveTexturingTaskResolution = resolveTexturingTaskResolution;

const getCurrentUrl = async (windowId: string): Promise<string | undefined> => {
  const info = await getPageInfo(windowId, 'Get current URL');
  return info.url;
};

const getAssetLikeLinks = async (windowId: string): Promise<string[]> => {
  const script = `(() => {
  const urls = new Set();

  const toAbs = (u) => {
    try { return new URL(u, location.href).href; } catch { return null; }
  };

  const consider = (raw) => {
    if (!raw || typeof raw !== 'string') return;
    const abs = raw.startsWith('http') ? raw : toAbs(raw);
    if (!abs) return;
    if (!/meshy\\.ai/i.test(abs)) return;
    const h = abs.toLowerCase();
    const isAsset =
      h.includes('/task/') ||
      h.includes('/tasks/') ||
      h.includes('/3d-models/') ||
      h.includes('/models/') ||
      h.includes('task=') ||
      h.includes('taskid=') ||
      h.includes('model=') ||
      h.includes('modelid=');
    if (isAsset) urls.add(abs);
  };

  const nodes = Array.from(
    document.querySelectorAll('a[href],[href],[data-href],[data-url],[data-link],[data-to]')
  ).slice(0, 2500);

  for (const el of nodes) {
    if (el instanceof HTMLAnchorElement) {
      consider(el.href || el.getAttribute('href'));
    } else if (el && typeof el.getAttribute === 'function') {
      consider(el.getAttribute('href'));
      consider(el.getAttribute('data-href'));
      consider(el.getAttribute('data-url'));
      consider(el.getAttribute('data-link'));
      consider(el.getAttribute('data-to'));
    }
  }

  // As a fallback, regex-scan a bounded slice of HTML for task/model URLs.
  try {
    const html = String(document.documentElement?.innerHTML || '');
    const slice = html.length > 1_000_000 ? html.slice(0, 1_000_000) : html;
    const re = /https?:\\/\\/[^\"'\\s]+(?:\\/task\\/|\\/tasks\\/|\\/3d-models\\/|\\/models\\/)[^\"'\\s]*/gi;
    const matches = slice.match(re) || [];
    for (const m of matches.slice(0, 200)) consider(m);
  } catch {
    // ignore
  }

  return Array.from(urls).slice(0, 200);
})()`;
  const result = await runBrowserScript(windowId, script, 'Collect Meshy asset-like links');
  return Array.isArray(result) ? result.filter((u: any) => typeof u === 'string') : [];
};

const waitForNewAssetLink = async (
  windowId: string,
  baselineLinks: string[],
  timeoutMs: number,
  pollMs: number
): Promise<string | undefined> => {
  const baseline = new Set((baselineLinks || []).filter(Boolean));
  const deadline = Date.now() + Math.max(500, timeoutMs);
  while (Date.now() < deadline) {
    const current = await getAssetLikeLinks(windowId).catch(() => []);
    const found = current.find(u => !baseline.has(u));
    if (found) return found;
    await sleep(pollMs);
  }
  const current = await getAssetLikeLinks(windowId).catch(() => []);
  return current.find(u => !baseline.has(u));
};

const waitForUrlChange = async (
  windowId: string,
  baselineUrl: string | undefined,
  timeoutMs: number
) => {
  const deadline = Date.now() + Math.max(500, timeoutMs);
  const base = (baselineUrl || '').trim();
  while (Date.now() < deadline) {
    const current = (await getCurrentUrl(windowId)) || '';
    if (current && base && current !== base) {
      return current;
    }
    await sleep(500);
  }
  return (await getCurrentUrl(windowId)) || baselineUrl;
};

const waitForLinks = async (windowId: string, maxWaitMs: number, pollMs: number) => {
  const deadline = Date.now() + Math.max(1000, maxWaitMs);
  let last: any = null;
  while (Date.now() < deadline) {
    const found = await extractDownloadLinks(windowId).catch(() => null);
    last = found;
    const links = Array.isArray(found?.links) ? found.links : [];
    if (links.length > 0) return found;
    await sleep(pollMs);
  }
  return last ?? { count: 0, links: [] };
};

const navigateInBackground = async (windowId: string, url: string, reason: string) => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      windowId,
      url,
      timeout_ms: NAVIGATION_TIMEOUT_MS,
      openInBackground: true,
      background: true,
      active: false,
    },
    reason,
    timeoutMs: TOOL_TIMEOUT_MS,
  });
};

const safeNavigate = async (windowId: string, url: string, reason: string) => {
  const origin = getOrigin(await getCurrentUrl(windowId));
  const normalized = normalizeToMeshyTaskUrl(origin, url) || url;
  await navigateInBackground(windowId, normalized, reason);
  await installNoNewTabGuard(windowId).catch(() => null);
};

const installDownloadNetworkRecorder = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const looksLikeDownload = (u) => {
    const l = lower(u);
    if (l.includes('downloadable-status')) return false;
    return (
      l.includes('download') ||
      l.includes('export') ||
      l.includes('signed') ||
      l.includes('presign') ||
      l.includes('s3') ||
      l.includes('.glb') ||
      l.includes('.fbx') ||
      l.includes('.obj') ||
      l.includes('.stl') ||
      l.includes('.usdz') ||
      l.includes('.zip')
    );
  };

  if (window.__aglit_meshy_download_recorder) {
    return { installed: true, already: true };
  }

  const state = {
    installedAt: Date.now(),
    urls: [],
    jsonHints: [],
    windowOpens: [],
    anchorClicks: [],
  };
  window.__aglit_meshy_download_recorder = state;

  const pushUrl = (u, kind) => {
    try {
      if (!u || typeof u !== 'string') return;
      const abs = new URL(u, location.href).href;
      if (!looksLikeDownload(abs)) return;
      state.urls.push({ url: abs, kind: kind || 'unknown', ts: Date.now() });
    } catch {
      // ignore
    }
  };

  // Patch fetch
  try {
    const origFetch = window.fetch;
    window.fetch = async (...args) => {
      try {
        const u = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) ? args[0].url : '';
        pushUrl(u, 'fetch');
      } catch {}
      const res = await origFetch(...args);
      try {
        const ct = (res.headers && res.headers.get && res.headers.get('content-type')) ? String(res.headers.get('content-type')) : '';
        const isJson = ct.toLowerCase().includes('application/json');
        if (isJson) {
          const cloned = res.clone();
          const text = await cloned.text().catch(() => '');
          if (text && text.length < 400_000) {
            // Look for obvious download URL fields in JSON-ish payloads.
            const urlRe = /(https?:\\/\\/[^\\s\"']+\\.(?:glb|fbx|obj|stl|usdz|zip)(?:\\?[^\\s\"']*)?)/gi;
            let m = null;
            let count = 0;
            while ((m = urlRe.exec(text)) && count < 30) {
              pushUrl(m[1], 'fetch_json');
              count += 1;
            }
            if (text.includes('download') || text.includes('export')) {
              state.jsonHints.push({ ts: Date.now(), sample: text.slice(0, 8000) });
            }
          }
        }
      } catch {}
      return res;
    };
  } catch {}

  // Patch XHR open
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      try { pushUrl(String(url || ''), 'xhr'); } catch {}
      return origOpen.call(this, method, url, ...rest);
    };
  } catch {}

  // Patch window.open
  try {
    const origOpenWin = window.open;
    window.open = function(url, target, features) {
      try {
        if (typeof url === 'string') {
          const abs = new URL(url, location.href).href;
          pushUrl(abs, 'window_open');
          state.windowOpens.push({ url: abs, ts: Date.now() });
          // Keep automation in a single tab to avoid stealing focus with popup/new-tab opens.
          location.assign(abs);
          return window;
        }
      } catch {}
      // @ts-ignore
      return origOpenWin.call(window, url, target, features);
    };
  } catch {}

  // Patch anchor click
  try {
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() {
      try {
        const href = this.href || this.getAttribute('href') || '';
        pushUrl(String(href || ''), 'anchor_click');
        if (href) state.anchorClicks.push({ url: new URL(href, location.href).href, ts: Date.now() });
      } catch {}
      return origClick.call(this);
    };
  } catch {}

  return { installed: true, already: false };
})()`;
  return await runBrowserScript(windowId, script, 'Install Meshy download recorder');
};

const readDownloadNetworkRecorder = async (windowId: string) => {
  const script = `(() => {
  const s = window.__aglit_meshy_download_recorder;
  if (!s) return { installed: false, urls: [] };
  const urls = Array.isArray(s.urls) ? s.urls : [];
  const uniq = new Map();
  for (const entry of urls) {
    const u = entry && entry.url ? String(entry.url) : '';
    if (!u) continue;
    if (!uniq.has(u)) uniq.set(u, entry);
  }
  return {
    installed: true,
    installedAt: s.installedAt,
    count: uniq.size,
    urls: Array.from(uniq.values()).slice(-120),
    windowOpens: Array.isArray(s.windowOpens) ? s.windowOpens.slice(-40) : [],
    anchorClicks: Array.isArray(s.anchorClicks) ? s.anchorClicks.slice(-40) : [],
  };
})()`;
  return await runBrowserScript(windowId, script, 'Read Meshy download recorder');
};

const clickPrimaryDownload = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };
  const nodes = Array.from(document.querySelectorAll('button, a, [role=\"button\"], [role=\"menuitem\"], [role=\"link\"]'));
  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
    let s = 0;
    if (combined.includes('download')) s += 10;
    if (combined.includes('export')) s += 7;
    if (combined.includes('confirm') || combined.includes('ok')) s += 2;
    if (combined.includes('cancel') || combined.includes('close')) s -= 3;
    if (combined.includes('rig')) s -= 2;
    if (combined.includes('texture')) s -= 1;
    return s;
  };
  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }
  if (!best || bestScore < 7) return { clicked: null };
  try { best.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { best.click(); } catch {}
  return {
    clicked:
      (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(
        0,
        160
      ) || null,
  };
})()`;
  return await runBrowserScript(windowId, script, 'Click Meshy primary download/export');
};

const resolveToLocalPath = async (
  windowId: string,
  url: string,
  label: string
): Promise<string> => {
  const extMatch = url.toLowerCase().match(/\.(png|jpg|jpeg|webp)(\\?|#|$)/i);
  const ext = extMatch ? extMatch[1] : 'png';
  const fileName = `meshy-${label}-${Date.now()}.${ext}`;
  return await downloadUrlToSessionFile(windowId, url, fileName);
};

const ensureDedicatedBackgroundMeshyWindow = async (input: NormalizedInput): Promise<void> => {
  if (parseString(input.windowId)) return;

  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'open_tab',
      url: 'about:blank',
      active: false,
      background: true,
      openInBackground: true,
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason: 'Create dedicated background tab for Meshy automation',
    timeoutMs: TOOL_TIMEOUT_MS,
  });
  const result = unwrapToolResult(response) || {};
  const createdTabId =
    (result as any).tabId !== undefined && (result as any).tabId !== null
      ? String((result as any).tabId)
      : undefined;
  const dedicatedWindowId = parseString((result as any).windowId) ?? createdTabId;
  if (!dedicatedWindowId) {
    throw new Error(
      'Failed to create a dedicated Meshy browser window. Refusing to navigate an existing active tab.'
    );
  }
  const tabs = await listBrowserTabs(dedicatedWindowId, 15000).catch(() => []);
  const safeWindowId = resolveDedicatedMeshyWindowId({
    dedicatedWindowId,
    createdTabId,
    tabs,
  });
  if (!safeWindowId) {
    throw new Error(
      'Browser reused an active non-Meshy tab while creating a dedicated Meshy window, and no non-active Meshy tab was available for recovery.'
    );
  }
  (input as any).windowId = safeWindowId;
};

const resolveMeshySessionWindowId = ({
  savedWindowId,
  requestedWindowId,
  reuseWindowId,
}: {
  savedWindowId?: string;
  requestedWindowId?: string;
  reuseWindowId: boolean;
}): string | undefined => {
  if (!requestedWindowId && reuseWindowId && savedWindowId) return savedWindowId;
  const canReuseCallerWindowId =
    reuseWindowId && !!savedWindowId && !!requestedWindowId && requestedWindowId === savedWindowId;
  if (canReuseCallerWindowId) return savedWindowId;
  return undefined;
};

export const __internal_resolveMeshySessionWindowId = resolveMeshySessionWindowId;

const run = async () => {
  const raw = resolveToolInput();
  const input = normalizeInput(raw);
  const awaitMode = input.mode === 'await';

  const agentId = resolveAgentId();
  const sessionId = resolveSessionId('web-tools');
  const sessionState = readSessionState(agentId, sessionId);
  const savedWindowId =
    typeof sessionState?.windowId === 'string' && sessionState.windowId.trim().length > 0
      ? sessionState.windowId.trim()
      : undefined;
  const requestedWindowId =
    typeof input.windowId === 'string' && input.windowId.trim().length > 0
      ? input.windowId.trim()
      : undefined;

  // Never trust arbitrary caller window IDs for Meshy.
  // Caller-provided window IDs are reused only with explicit opt-in and exact saved match.
  (input as any).windowId = resolveMeshySessionWindowId({
    savedWindowId,
    requestedWindowId,
    reuseWindowId: input.reuseWindowId,
  });
  if (!(input as any).windowId) {
    await ensureDedicatedBackgroundMeshyWindow(input);
  }

  const buildChatDeepLink = () => {
    const scheme =
      (process.env.AGLIT_APP_SCHEME && process.env.AGLIT_APP_SCHEME.trim()) ||
      (process.env.NODE_ENV === 'production' ? 'aglit-ai' : 'aglit-ai-dev');
    const deepLink = `${scheme}://chats/${encodeURIComponent(sessionId)}?agentId=${encodeURIComponent(agentId)}&mode=chat`;
    return { agentId, sessionId, scheme, deepLink };
  };

  const spawnModelInAvatarIfRequested = async (modelUrl: string, downloadedFilePath?: string) => {
    if (!input.openInAvatar) return null;
    const preferredUrl =
      downloadedFilePath && fs.existsSync(downloadedFilePath)
        ? pathToFileURL(downloadedFilePath).toString()
        : modelUrl;
    // Avoid regex literals containing `//` here: our action-tool TS->JS transpiler does a
    // simplistic `//` comment strip and can corrupt such regexes.
    const isSupportedUrl =
      typeof preferredUrl === 'string' &&
      (preferredUrl.startsWith('http://') ||
        preferredUrl.startsWith('https://') ||
        preferredUrl.startsWith('file://'));
    if (!isSupportedUrl) return null;

    const link = buildChatDeepLink();
    const result = await runTool({
      toolName: 'p1_avatar',
      args: {
        action: 'spawn_object',
        object: { type: 'model', modelUrl: preferredUrl },
      },
      reason: 'Spawn Meshy model in avatar scene',
      timeoutMs: TOOL_TIMEOUT_MS,
    }).catch(() => null);

    const meta = unwrapToolResult(result) || {};
    const objectId =
      typeof (meta as any).objectId === 'string'
        ? (meta as any).objectId
        : typeof (meta as any).id === 'string'
          ? (meta as any).id
          : null;
    return { ...link, objectId, modelUrl: preferredUrl };
  };

  const nav = await pickBaseUrl(input);
  if (nav.windowId) {
    writeSessionState(agentId, sessionId, {
      version: 1,
      updatedAt: new Date().toISOString(),
      windowId: nav.windowId,
    });
  }
  await installNoNewTabGuard(nav.windowId).catch(() => null);
  // Keep Chrome memory stable across retries: collapse stale Meshy tabs early,
  // not only at successful action completion.
  await closeExtraMeshyTabs(nav.windowId, nav.url).catch(() => null);
  if (input.waitMs) await sleep(input.waitMs);

  if (
    input.action !== 'open' &&
    input.action !== 'login' &&
    input.action !== 'google_login_assist'
  ) {
    let auth = await ensureLoggedInOrExplain(nav.windowId);
    // Recover from blank/404 pages by navigating to a stable entrypoint and re-checking.
    if (!auth.ok && (auth.reason === 'bad_page' || auth.reason === 'empty_page')) {
      const origin = getOrigin(nav.url);
      await navigateTo(assetsUrl(origin), input, 'Recover Meshy page (assets)', true).catch(
        () => null
      );
      await sleep(750);
      auth = await ensureLoggedInOrExplain(nav.windowId);
    }
    const resolvedAuth = await resolveMeshyAccountCompletionIfNeeded(nav.windowId, auth);
    auth = resolvedAuth.auth;
    if (!auth.ok) {
      const keepUrl = (await getCurrentUrl(nav.windowId).catch(() => undefined)) || nav.url;
      await closeExtraMeshyTabs(nav.windowId, keepUrl).catch(() => null);
      if (auth.reason === 'account_completion') {
        throw buildAccountCompletionError(
          typeof resolvedAuth.recovery?.detail === 'string'
            ? resolvedAuth.recovery.detail
            : undefined
        );
      }
      throw new Error(
        'Meshy login required. Please log in to meshy.ai in the opened browser window, then rerun this tool.'
      );
    }
  }

  let data: MeshyToolOutput['data'] | undefined;
  let finalUrl = nav.url;
  let finalTitle = nav.title;

  const downloadAssetFlow = async (
    assetUrl?: string,
    overrides?: {
      maxWaitMs?: number;
      pollIntervalMs?: number;
      format?: NormalizedInput['format'];
      requireTaskId?: boolean;
      enforceTaskMatch?: boolean;
      preferTextured?: boolean;
      requireTextured?: boolean;
    }
  ) => {
    const taskId = extractTaskIdFromAnything(assetUrl);
    const requireTaskId = overrides?.requireTaskId === true;
    const enforceTaskMatch = overrides?.enforceTaskMatch === true || requireTaskId;
    const urlMatchesTaskId = (candidateUrl: string): boolean => {
      if (!taskId) return true;
      const lowered = String(candidateUrl || '').toLowerCase();
      return lowered.includes(String(taskId).toLowerCase());
    };
    if (requireTaskId && !taskId) {
      throw new Error(
        'Could not resolve a Meshy task ID for this download. Refusing to download an unrelated latest asset.'
      );
    }
    if (assetUrl) {
      if (taskId && !/^https?:\/\//i.test(assetUrl)) {
        const opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(
          () => null
        );
        if (!opened?.opened) {
          await safeNavigate(
            nav.windowId,
            `https://app.meshy.ai/task/${taskId}`,
            'Open Meshy task (download fallback)'
          );
        }
      } else {
        // Meshy "task" links frequently redirect or 404 depending on host/session state.
        // Prefer opening via the library grid if we have a taskId.
        if (taskId) {
          const opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(
            () => null
          );
          if (!opened?.opened) {
            await safeNavigate(
              nav.windowId,
              `https://app.meshy.ai/task/${taskId}`,
              'Open Meshy task (download fallback)'
            );
          }
        } else {
          await safeNavigate(nav.windowId, assetUrl, 'Open Meshy asset for download');
        }
        await sleep(Math.min(Math.max(250, input.waitMs), 2000));
        const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
        if (bad && taskId) {
          await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId);
        }
      }
      // Give the viewer a moment to load the GLB so performance/resource hints work.
      await sleep(1500);
    } else {
      // No assetUrl: assume an asset is already open in this tab.
      await sleep(500);
    }

    // Some Meshy pages hide export links behind a button/menu, or start downloads via JS.
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const tabsBefore = await listBrowserTabs(nav.windowId).catch(() => []);

    // Install a network recorder so we can catch export URLs that are only visible in fetch/XHR.
    await installDownloadNetworkRecorder(nav.windowId).catch(() => null);

    // Try to trigger export/download UI first (best-effort; may no-op if already visible).
    await revealDownloadUi(nav.windowId).catch(() => null);
    await sleep(450);
    const requestedFormat = overrides?.format ?? input.format;
    await clickExportFormat(nav.windowId, requestedFormat).catch(() => null);
    await sleep(650);
    await clickPrimaryDownload(nav.windowId).catch(() => null);
    await sleep(900);

    let usedFormat = requestedFormat;
    const pollMs = Math.max(750, input.pollIntervalMs);
    // Meshy sometimes queues exports (especially non-GLB). Allow a longer wait here, bounded by maxWaitMs.
    const maxWaitMs = overrides?.maxWaitMs ?? input.maxWaitMs;
    const pollIntervalMs = overrides?.pollIntervalMs ?? input.pollIntervalMs;
    const primaryDeadline = Date.now() + Math.min(DOWNLOAD_PROGRESS_TIMEOUT_MS, maxWaitMs);

    let links: any = null;
    let picked: any = null;
    let pickedUrl: string | null = null;

    const tryPickOnce = async (formatToUse: string) => {
      const outLinks = await extractDownloadLinks(nav.windowId).catch(() => null);
      const linkList = Array.isArray(outLinks?.links)
        ? (outLinks.links as Array<{ url: string; text?: string | null }>)
        : [];

      const tabsAfter = await listBrowserTabs(nav.windowId).catch(() => []);
      const beforeSet = new Set(tabsBefore.map(t => t.url).filter(Boolean) as string[]);
      const newTabUrls = tabsAfter
        .map(t => t.url)
        .filter(Boolean)
        .filter(u => !beforeSet.has(u));
      const currentUrl = await getCurrentUrl(nav.windowId).catch(() => undefined);
      const tabCandidates = [
        ...(newTabUrls as string[]),
        ...(currentUrl && currentUrl !== baselineUrl ? [currentUrl] : []),
      ]
        .filter(Boolean)
        .map(u => ({ url: String(u), text: 'tab_or_nav' }));

      const recorded = await readDownloadNetworkRecorder(nav.windowId).catch(() => null);
      const recordedUrls = Array.isArray((recorded as any)?.urls)
        ? ((recorded as any).urls as any[]).map(e => ({
            url: String(e.url || ''),
            text: (e.kind || null) as any,
          }))
        : [];

      const recent = await getRecentDownloadCandidates(nav.windowId).catch(() => null);
      const recentList = Array.isArray((recent as any)?.urls)
        ? ((recent as any).urls as string[]).map(u => ({ url: u, text: 'performance' }))
        : [];

      const statusFetched =
        taskId && looksLikeUuid(taskId)
          ? await fetchDownloadableStatusExportUrls(nav.windowId, taskId).catch(() => null)
          : null;
      const statusFetchedList = Array.isArray((statusFetched as any)?.urls)
        ? ((statusFetched as any).urls as string[]).map(u => ({
            url: String(u),
            text: 'downloadable_status_json',
          }))
        : [];

      const candidates = [
        ...linkList,
        ...tabCandidates,
        ...recordedUrls,
        ...recentList,
        ...statusFetchedList,
      ].filter(c => c && typeof (c as any).url === 'string' && String((c as any).url).trim());

      const scopedCandidates =
        taskId && enforceTaskMatch
          ? candidates.filter(c => urlMatchesTaskId(String((c as any).url || '')))
          : candidates;
      const pick =
        scopedCandidates.length > 0
          ? pickLinkByFormat(scopedCandidates as any, formatToUse, {
              preferTextured: overrides?.preferTextured === true,
              requireTextured: overrides?.requireTextured === true,
            })
          : null;
      const url = pick?.url ? String(pick.url) : null;

      return {
        outLinks,
        linkList,
        tabsAfter,
        recorded,
        recent,
        statusFetched,
        candidatesCount: candidates.length,
        scopedCandidatesCount: scopedCandidates.length,
        pick,
        url,
      };
    };

    // Phase 1: wait for an export URL that matches the requested format.
    while (!pickedUrl && Date.now() < primaryDeadline) {
      const snap = await tryPickOnce(requestedFormat);
      const recorderUrls = Array.isArray((snap as any)?.recorded?.urls)
        ? ((snap as any).recorded.urls as any[]).map((e: any) =>
            typeof e?.url === 'string' ? e.url : ''
          )
        : [];
      const perfUrls = Array.isArray((snap as any)?.recent?.urls)
        ? ((snap as any).recent.urls as any[] as any[]).map((u: any) => String(u || ''))
        : [];
      const statusUrls = Array.isArray((snap as any)?.statusFetched?.urls)
        ? ((snap as any).statusFetched.urls as any[] as any[]).map((u: any) => String(u || ''))
        : [];
      links = {
        ...(snap.outLinks || {}),
        tabsBefore: summarizeTabsForOutput(tabsBefore as any),
        tabsAfter: summarizeTabsForOutput((snap.tabsAfter || []) as any),
        recorder: { count: recorderUrls.length, urls: summarizeUrls(recorderUrls, 8) },
        performance: { count: perfUrls.length, urls: summarizeUrls(perfUrls, 8) },
        downloadableStatus: { count: statusUrls.length, urls: summarizeUrls(statusUrls, 8) },
        candidatesCount: snap.candidatesCount,
        scopedCandidatesCount: (snap as any).scopedCandidatesCount,
      };
      if (snap.url) {
        pickedUrl = snap.url;
        picked = snap.pick;
        usedFormat = requestedFormat;
        break;
      }
      await sleep(Math.max(750, pollIntervalMs));
    }

    // Phase 2: if the requested format never surfaced, fall back to "any" (best-effort).
    if (!pickedUrl && requestedFormat !== 'any') {
      const fallbackDeadline = Date.now() + 30000;
      while (!pickedUrl && Date.now() < fallbackDeadline) {
        const snap = await tryPickOnce('any');
        const recorderUrls = Array.isArray((snap as any)?.recorded?.urls)
          ? ((snap as any).recorded.urls as any[]).map((e: any) =>
              typeof e?.url === 'string' ? e.url : ''
            )
          : [];
        const perfUrls = Array.isArray((snap as any)?.recent?.urls)
          ? ((snap as any).recent.urls as any[] as any[]).map((u: any) => String(u || ''))
          : [];
        const statusUrls = Array.isArray((snap as any)?.statusFetched?.urls)
          ? ((snap as any).statusFetched.urls as any[] as any[]).map((u: any) => String(u || ''))
          : [];
        links = {
          ...(snap.outLinks || {}),
          tabsBefore: summarizeTabsForOutput(tabsBefore as any),
          tabsAfter: summarizeTabsForOutput((snap.tabsAfter || []) as any),
          recorder: { count: recorderUrls.length, urls: summarizeUrls(recorderUrls, 8) },
          performance: { count: perfUrls.length, urls: summarizeUrls(perfUrls, 8) },
          downloadableStatus: { count: statusUrls.length, urls: summarizeUrls(statusUrls, 8) },
          candidatesCount: snap.candidatesCount,
          scopedCandidatesCount: (snap as any).scopedCandidatesCount,
        };
        if (snap.url) {
          pickedUrl = snap.url;
          picked = snap.pick;
          usedFormat = 'any';
          break;
        }
        await sleep(Math.max(750, pollIntervalMs));
      }
    }

    if (!pickedUrl && overrides?.requireTextured === true) {
      throw new Error(
        'Could not find a textured model download link for the created Meshy task before timeout.'
      );
    }
    if (!pickedUrl) {
      throw new Error('Could not find any download links on the Meshy page.');
    }
    if (taskId && enforceTaskMatch && !urlMatchesTaskId(pickedUrl)) {
      throw new Error(
        `Resolved download URL does not match created task ${taskId}. Refusing unrelated asset download.`
      );
    }

    const stripUrlQuery = (u: string) => {
      try {
        const url = new URL(u);
        url.search = '';
        url.hash = '';
        return url.toString();
      } catch {
        return u;
      }
    };

    const extGuess =
      (pickedUrl.toLowerCase().match(/\.(glb|fbx|obj|stl|usdz)(\\?|#|$)/i)?.[1] as
        | string
        | undefined) || (usedFormat !== 'any' ? usedFormat : 'glb');
    const fileName = `meshy-asset-${Date.now()}.${extGuess}`;
    const filePath = await downloadUrlToSessionFile(nav.windowId, pickedUrl, fileName);
    const avatar = await spawnModelInAvatarIfRequested(pickedUrl, filePath).catch(() => null);

    return {
      taskId,
      links,
      // Avoid returning huge signed URLs (tool output is size-limited; we already downloaded the file).
      picked: picked?.url ? { ...picked, url: stripUrlQuery(String(picked.url)) } : picked,
      downloaded: {
        filePath,
        fileUrl: pathToFileURL(filePath).toString(),
        fileName,
        url: stripUrlQuery(pickedUrl),
      },
      avatar,
      formatRequested: requestedFormat,
      formatUsed: usedFormat,
    };
  };

  if (input.action === 'open') await runOpenAction();
  if (input.action === 'login') await runLoginAction();
  if (input.action === 'google_login_assist') await runGoogleLoginAssistAction();
  if (input.action === 'open_asset') await runOpenAssetAction();
  if (input.action === 'create_3d_from_text') await runCreate3dFromTextAction();
  if (input.action === 'list_assets') await runListAssetsAction();
  if (input.action === 'create_3d_from_image') await runCreate3dFromImageAction();
  if (input.action === 'texture_with_images') await runTextureWithImagesAction();
  if (input.action === 'download_asset') await runDownloadAssetAction();
  if (input.action === 'download_all_assets') await runDownloadAllAssetsAction();
  if (input.action === 'rig_humanoid') await runRigHumanoidAction();

  if (input.action === 'open') {
    // Navigate to a stable page within the same origin as the selected base URL.
    const origin = getOrigin(nav.url);
    const opened = await navigateTo(assetsUrl(origin), input, 'Open Meshy assets', true);
    finalUrl = opened.url || finalUrl;
    finalTitle = opened.title || finalTitle;
    // Debug helpers for "blank page" reports.
    const bodyStats = await runBrowserScript(
      opened.windowId,
      '({ bodyLen: (document.body?.innerText || \"\").trim().length })',
      'Measure Meshy page body text'
    ).catch(() => null);
    const badPage =
      (await pageLooksNotFound(opened.windowId).catch(() => false)) ||
      (typeof (bodyStats as any)?.bodyLen === 'number' && (bodyStats as any).bodyLen < 40);
    if (badPage) {
      // /assets can intermittently 404 depending on host redirects and login state. Fall back to the
      // workspace/library page which tends to be more stable.
      await ensureLibraryPage(input, opened.windowId);
      const info = await getPageInfo(opened.windowId, 'Meshy open: library fallback info');
      finalUrl = info.url || finalUrl;
      finalTitle = info.title || finalTitle;
    }
    const auth = await ensureLoggedInOrExplain(opened.windowId).catch(authReadyFallback);
    const shot = await captureScreenshot(
      opened.appId || nav.appId,
      'Capture Meshy screenshot'
    ).catch(() => undefined);
    data = {
      ...(data || {}),
      loginOk: Boolean((auth as any)?.ok),
      loginReason: typeof (auth as any)?.reason === 'string' ? (auth as any).reason : undefined,
      bodyLen:
        typeof (bodyStats as any)?.bodyLen === 'number' ? (bodyStats as any).bodyLen : undefined,
      screenshotCaptured: Boolean(shot),
    };
    if (shot) (opened as any).screenshotPath = shot;
    // Ensure output uses the most up-to-date navigation metadata.
    (nav as any).windowId = opened.windowId;
    (nav as any).appId = opened.appId ?? nav.appId;
    (nav as any).capturePath = opened.capturePath ?? nav.capturePath;
    (nav as any).screenshotPath = (opened as any).screenshotPath ?? nav.screenshotPath;
    if (opened.windowId) {
      writeSessionState(agentId, sessionId, {
        version: 1,
        updatedAt: new Date().toISOString(),
        windowId: opened.windowId,
      });
    }
    // Cleanup duplicates (Meshy can spawn many SPA tabs over repeated runs).
    data = {
      ...(data || {}),
      tabCleanup: await closeExtraMeshyTabs(opened.windowId, finalUrl).catch(() => undefined),
    };
  } else if (input.action === 'login' || input.action === 'google_login_assist') {
    // Best-effort login initiation. We can click through to Google OAuth, but user may still need
    // to complete the flow (account selection, 2FA) in the browser.
    const origin = getOrigin(nav.url);
    const opened = await navigateTo(assetsUrl(origin), input, 'Open Meshy assets for login', true);
    finalUrl = opened.url || finalUrl;
    finalTitle = opened.title || finalTitle;
    (nav as any).windowId = opened.windowId;
    (nav as any).appId = opened.appId ?? nav.appId;
    if (opened.windowId) {
      writeSessionState(agentId, sessionId, {
        version: 1,
        updatedAt: new Date().toISOString(),
        windowId: opened.windowId,
      });
    }

    // If we landed on a 404/blank, recover to the workspace/library view before attempting clicks.
    const preBad =
      (await pageLooksNotFound(opened.windowId).catch(() => false)) ||
      !(await pageLooksNonEmpty(opened.windowId).catch(() => true));
    if (preBad) {
      await ensureLibraryPage(input, opened.windowId);
      const info = await getPageInfo(opened.windowId, 'Meshy login: library fallback info');
      finalUrl = info.url || finalUrl;
      finalTitle = info.title || finalTitle;
    }
    let before = await ensureLoggedInOrExplain(opened.windowId).catch(authReadyFallback);
    const forceRelogin = input.forceRelogin === true;
    const signOutResult = forceRelogin
      ? await clickSignOutButton(opened.windowId).catch(() => ({ clicked: false, label: '' }))
      : { clicked: false, label: '' };
    const safeSignOutResult = signOutResult || { clicked: false, label: '' };
    if (safeSignOutResult.clicked) {
      await sleep(900);
      before = await ensureLoggedInOrExplain(opened.windowId).catch(authReadyFallback);
    }

    // If already logged in, do not click anything (and avoid tab enumeration).
    if ((before as any)?.ok && !forceRelogin) {
      const info = await getPageInfo(opened.windowId, 'Meshy login page info');
      finalUrl = info.url || finalUrl;
      finalTitle = info.title || finalTitle;
      data = {
        loginOk: true,
        alreadyLoggedIn: true,
        forcedRelogin: false,
        clickedSignOut: false,
        needsUserAction: false,
      };
      // NOTE: Don't do any tab cleanup here; user may have intentionally opened Meshy tabs.
    } else {
      const tabsBefore = await listBrowserTabs(opened.windowId, 15000).catch(() => []);

      const clickedLogin = await clickLoginUi(opened.windowId).catch(() => undefined);
      await sleep(700);

      const providerOrder: Array<'google' | 'apple' | 'facebook'> = ['google', 'apple', 'facebook'];
      const providerClicks: Record<string, { clicked?: boolean; label?: string }> = {};
      let selectedProvider = '';
      for (const provider of providerOrder) {
        const result = await clickContinueWithProvider(opened.windowId, provider).catch(() => ({
          clicked: false,
          label: '',
        }));
        providerClicks[provider] = result || { clicked: false, label: '' };
        if (result?.clicked) {
          selectedProvider = provider;
          await sleep(900);
          break;
        }
        await sleep(300);
      }

      const tabsAfter = await listBrowserTabs(opened.windowId, 15000).catch(() => []);
      const after = await ensureLoggedInOrExplain(opened.windowId).catch(authReadyFallback);

      let waited: any = null;
      if (awaitMode) {
        waited = await waitForLoggedIn(
          opened.windowId,
          input.maxWaitMs,
          input.pollIntervalMs
        ).catch(() => null);
      }

      // If OAuth opened a new tab, surface it.
      const beforeSet = new Set(
        (tabsBefore || [])
          .map((t: any) => (typeof t?.url === 'string' ? t.url : ''))
          .filter(Boolean)
      );
      const newTabUrls = (tabsAfter || [])
        .map((t: any) => (typeof t?.url === 'string' ? t.url : ''))
        .filter(Boolean)
        .filter((u: string) => !beforeSet.has(u));
      const oauthUrl = newTabUrls.find(u =>
        /accounts\.google\.com|appleid\.apple\.com|facebook\.com|oauth|auth/i.test(u)
      );

      const info = await getPageInfo(opened.windowId, 'Meshy login page info');
      finalUrl = info.url || finalUrl;
      finalTitle = info.title || finalTitle;
      data = {
        loginOk: Boolean((after as any)?.ok),
        loginReason: typeof (after as any)?.reason === 'string' ? (after as any).reason : undefined,
        beforeLoginOk: Boolean((before as any)?.ok),
        forcedRelogin: forceRelogin,
        clickedSignOut: Boolean(safeSignOutResult.clicked),
        clickedSignOutLabel: safeSignOutResult.label || '',
        clickedLogin,
        clickedGoogle: providerClicks.google,
        clickedApple: providerClicks.apple,
        clickedFacebook: providerClicks.facebook,
        selectedProvider,
        tabsBefore: summarizeTabsForOutput(tabsBefore as any),
        tabsAfter: summarizeTabsForOutput(tabsAfter as any),
        oauthUrl,
        waited,
        needsUserAction: Boolean(oauthUrl) || Boolean(!(after as any)?.ok),
      };
      // Cleanup extra Meshy tabs created by the OAuth flow (best-effort; keep the active tab).
      data = {
        ...(data || {}),
        tabCleanup: await closeExtraMeshyTabs(opened.windowId, finalUrl).catch(() => undefined),
      };
    }
  } else if (input.action === 'open_asset') {
    if (!input.assetUrl) {
      throw new Error('assetUrl is required for open_asset.');
    }
    const taskId = extractTaskIdFromAnything(input.assetUrl);

    // Prefer library-card open for task IDs (direct /task/:id deep links can 404 in some sessions).
    let opened: any = null;
    if (taskId) {
      // Try library first even when the user passes a full task URL, to avoid opening a 404 tab.
      opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(() => null);
      if (!opened?.opened) {
        await safeNavigate(nav.windowId, input.assetUrl, 'Open Meshy asset (navigate fallback)');
        await sleep(Math.min(Math.max(200, input.waitMs), 2000));
        opened = { opened: true, url: await getCurrentUrl(nav.windowId) };
      }
    } else {
      await safeNavigate(nav.windowId, input.assetUrl, 'Open Meshy asset (navigate)');
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
      opened = { opened: true, url: await getCurrentUrl(nav.windowId) };
    }

    const info = await getPageInfo(nav.windowId, 'Meshy asset page info');
    finalUrl = info.url || opened?.url || finalUrl;
    data = {
      opened: Boolean(opened?.opened ?? true),
      taskId,
      method: opened?.clicked ? 'library' : 'navigate',
      openedMeta: opened,
      tabCleanup: await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => undefined),
    };
  } else if (input.action === 'create_3d_from_text') {
    if (!input.prompt) {
      throw new Error('prompt is required for create_3d_from_text.');
    }

    const baselineLibraryAssets = await getLibraryAssetSnapshots(input, nav.windowId).catch(
      () => []
    );
    await ensureTextTo3dPage(input, nav.windowId);
    await ensureMeshyReadyForGeneration(nav.windowId);
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);
    const submitAttempt = await fillPromptAndSubmitWithRecovery(nav.windowId, input.prompt);
    const submit = submitAttempt.submit;
    // Meshy will block generation if the account is out of credits. Fail fast with a clear error.
    if (submit && typeof (submit as any).creditError === 'string' && (submit as any).creditError) {
      throw new Error(`Meshy appears to be out of credits: ${(submit as any).creditError}`);
    }
    if (!submit || typeof submit !== 'object' || (submit as any).clicked !== true) {
      const label =
        submit && typeof (submit as any).label === 'string' ? String((submit as any).label) : null;
      throw new Error(
        `Could not submit Meshy generation job from the current UI${label ? ` (last submit candidate: ${label})` : ''}.`
      );
    }
    await sleep(900);
    const creditsError = await detectMeshyCreditsError(nav.windowId).catch(() => null);
    if (creditsError) {
      throw new Error(`Meshy appears to be out of credits: ${creditsError}`);
    }
    let createdUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (createdUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        NEW_ASSET_DISCOVERY_TIMEOUT_MS,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) createdUrl = newLink;
    }
    let createdSnapshot: LibraryAssetSnapshot | undefined;
    if (
      awaitMode &&
      (!createdUrl || createdUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(createdUrl))
    ) {
      const fromLibrary = await waitForNewLibraryAssetSnapshot(
        input,
        nav.windowId,
        baselineLibraryAssets,
        input.maxWaitMs,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary?.url) {
        createdUrl = fromLibrary.url;
        createdSnapshot = fromLibrary;
      }
    }
    createdUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), createdUrl) || createdUrl;
    const createdTaskId = extractTaskIdFromAnything(createdUrl);
    if (awaitMode && !createdTaskId) {
      throw new Error(
        'Could not resolve the created Meshy task ID for text-to-3D. Refusing to download an unrelated latest asset.'
      );
    }

    // For reliability, jump to the created task page before trying to detect downloads/exports.
    if (createdUrl && /meshy\.ai\/(task|tasks)\//i.test(createdUrl)) {
      await safeNavigate(nav.windowId, createdUrl, 'Open Meshy created task (text->3d)');
      await sleep(700);
      const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
      const taskId = extractTaskIdFromAnything(createdUrl);
      if (bad && taskId) {
        const opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(
          () => null
        );
        if (opened?.url) createdUrl = opened.url;
      }
    }

    let links: any = null;
    let downloaded: any = null;
    let avatar: any = null;
    if (awaitMode) {
      // Only resolve when an actual export has been downloaded.
      const dl = await downloadAssetFlow(createdUrl, {
        requireTaskId: true,
        enforceTaskMatch: true,
      });
      links = dl.links;
      downloaded = dl.downloaded;
      avatar = dl.avatar;
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    const info = await getPageInfo(nav.windowId, 'Meshy text-to-3d page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      submit,
      submitRecovery: submitAttempt.recovery,
      links,
      downloaded,
      avatar,
      createdUrl,
      createdTaskId,
      createdAssetSnapshot: createdSnapshot,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'list_assets') {
    await ensureLibraryPage(input, nav.windowId);
    // SPA asset grids often lazy-load; scroll a bit to trigger more cards.
    for (let i = 0; i < 3; i += 1) {
      await runBrowserScript(
        nav.windowId,
        'window.scrollTo(0, document.body.scrollHeight); true;',
        'Scroll Meshy assets'
      ).catch(() => null);
      await sleep(650);
    }
    data = await extractAssetsFromLibrary(nav.windowId);
    const info = await getPageInfo(nav.windowId, 'Meshy assets page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'create_3d_from_image') {
    if (!input.imageFilePath && !input.imageUrl) {
      throw new Error('imageFilePath or imageUrl is required for create_3d_from_image.');
    }

    const baselineLibraryAssets = await getLibraryAssetSnapshots(input, nav.windowId).catch(
      () => []
    );
    // Navigate to the Image-to-3D UI first (discover/community pages won't have upload controls).
    await ensureImageTo3dPage(input, nav.windowId);
    await ensureMeshyReadyForGeneration(nav.windowId);
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);

    // If the user passed a URL, download it into the session folder so we can upload it.
    const localImagePath = input.imageFilePath
      ? path.resolve(input.imageFilePath)
      : await resolveToLocalPath(nav.windowId, input.imageUrl!, 'source');
    if (!fs.existsSync(localImagePath)) {
      throw new Error(`imageFilePath does not exist: ${localImagePath}`);
    }
    const fallbackAssetName =
      path
        .basename(localImagePath)
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, 90) || 'Meshy Asset';

    // Find a file input and upload.
    let fileInput = await tagAndFindFileInputs(nav.windowId, 'source');
    let uploadRecovery: any = null;
    if (!fileInput.selector) {
      const auth = await ensureLoggedInOrExplain(nav.windowId).catch(authReadyFallback);
      const resolved = await resolveMeshyAccountCompletionIfNeeded(nav.windowId, auth);
      if (resolved.recovery) {
        uploadRecovery = resolved.recovery;
        await sleep(600);
        fileInput = await tagAndFindFileInputs(nav.windowId, 'source');
      }
    }
    if (!fileInput.selector) {
      throw new Error(
        'Could not find an <input type="file"> on the Meshy page to upload the source image.'
      );
    }
    const uploadSurfaceBefore = await collectUploadSurfaceSnapshot(
      nav.windowId,
      fileInput.selector,
      localImagePath
    ).catch(() => null);
    const selectResultRaw = await uploadFileToInput(
      nav.windowId,
      fileInput.selector,
      localImagePath,
      'Upload source image to Meshy'
    );
    const selectResult = summarizeBrowserFileSelectResult(selectResultRaw);
    if (!selectResult || selectResult.ok !== true) {
      const debugArtifactPath = writeSessionDebugArtifact(
        agentId,
        sessionId,
        'image_upload_error',
        {
          action: input.action,
          reason: 'select_file_failed',
          localImagePath,
          fileSelector: fileInput.selector,
          windowId: nav.windowId,
          browser: getBrowserCapturePaths(agentId, sessionId, nav.windowId),
          selectResultRaw,
          selectResult,
          createdAt: new Date().toISOString(),
        }
      );
      throw new Error(
        `Meshy image upload failed: ${
          selectResult?.error || 'browser select_file did not report success'
        }${debugArtifactPath ? ` (debug artifact: ${debugArtifactPath})` : ''}`
      );
    }
    const uploadQueueEvidence =
      uploadSurfaceBefore &&
      (await waitForUploadSurfaceQueueEvidence(
        nav.windowId,
        fileInput.selector,
        localImagePath,
        uploadSurfaceBefore,
        9000
      ));
    if (uploadSurfaceBefore && uploadQueueEvidence && !uploadQueueEvidence.ok) {
      const debugArtifactPath = writeSessionDebugArtifact(
        agentId,
        sessionId,
        'image_upload_error',
        {
          action: input.action,
          reason: 'upload_not_queued',
          localImagePath,
          fileSelector: fileInput.selector,
          windowId: nav.windowId,
          browser: getBrowserCapturePaths(agentId, sessionId, nav.windowId),
          selectResultRaw,
          selectResult,
          uploadQueueEvidence,
          createdAt: new Date().toISOString(),
        }
      );
      throw new Error(
        `Meshy image upload did not appear in the UI queue after select_file${debugArtifactPath ? ` (debug artifact: ${debugArtifactPath})` : ''}`
      );
    }
    await sleep(600);

    const submitAttempt = await fillPromptAndSubmitWithRecovery(nav.windowId, input.prompt, {
      fallbackName: fallbackAssetName,
    });
    const submit = submitAttempt.submit;
    // Meshy will block generation if the account is out of credits. Fail fast with a clear error.
    if (submit && typeof (submit as any).creditError === 'string' && (submit as any).creditError) {
      throw new Error(`Meshy appears to be out of credits: ${(submit as any).creditError}`);
    }
    await sleep(900);
    const creditsError = await detectMeshyCreditsError(nav.windowId).catch(() => null);
    if (creditsError) {
      throw new Error(`Meshy appears to be out of credits: ${creditsError}`);
    }
    let createdUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (createdUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        NEW_ASSET_DISCOVERY_TIMEOUT_MS,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) createdUrl = newLink;
    }
    let createdSnapshot: LibraryAssetSnapshot | undefined;
    if (
      awaitMode &&
      (!createdUrl || createdUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(createdUrl))
    ) {
      const fromLibrary = await waitForNewLibraryAssetSnapshot(
        input,
        nav.windowId,
        baselineLibraryAssets,
        input.maxWaitMs,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary?.url) {
        createdUrl = fromLibrary.url;
        createdSnapshot = fromLibrary;
      }
    }
    createdUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), createdUrl) || createdUrl;
    const createdTaskId = extractTaskIdFromAnything(createdUrl);
    if (awaitMode && !createdTaskId) {
      throw new Error(
        'Could not resolve the created Meshy task ID for image-to-3D. Refusing to download an unrelated latest asset.'
      );
    }
    await sleep(500);

    if (createdUrl && /meshy\.ai\/(task|tasks)\//i.test(createdUrl)) {
      await safeNavigate(nav.windowId, createdUrl, 'Open Meshy created task (image->3d)');
      await sleep(700);
      const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
      const taskId = extractTaskIdFromAnything(createdUrl);
      if (bad && taskId) {
        const opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(
          () => null
        );
        if (opened?.url) createdUrl = opened.url;
      }
    }

    let links: any = null;
    let downloaded: any = null;
    let avatar: any = null;
    let downloadSelection: any = null;
    let downloadFormatRequested: string | null = null;
    let downloadFormatUsed: string | null = null;
    if (awaitMode) {
      let dl = await downloadAssetFlow(createdUrl, {
        requireTaskId: true,
        enforceTaskMatch: true,
        preferTextured: true,
        requireTextured: false,
        maxWaitMs: Math.max(input.maxWaitMs, 5 * 60 * 1000),
      });

      // If we got a geometry-only model but want textured, attempt to trigger texturize UI transition.
      if (dl.downloaded?.url && !isTexturedModelUrl(dl.downloaded.url)) {
        await clickTextureUi(nav.windowId).catch(() => null);
        await sleep(800);
        await fillPromptAndSubmitWithRecovery(nav.windowId, input.prompt, {
          submitIntent: 'texture',
        }).catch(() => null);
        await sleep(1200);
        // Wait again for the textured result.
        dl = await downloadAssetFlow(createdUrl, {
          requireTaskId: true,
          enforceTaskMatch: true,
          preferTextured: true,
          requireTextured: true,
          maxWaitMs: Math.max(input.maxWaitMs, 5 * 60 * 1000),
        });
      }

      links = dl.links;
      downloaded = dl.downloaded;
      avatar = dl.avatar;
      downloadSelection = dl.picked;
      downloadFormatRequested = typeof dl.formatRequested === 'string' ? dl.formatRequested : null;
      downloadFormatUsed = typeof dl.formatUsed === 'string' ? dl.formatUsed : null;
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    const info = await getPageInfo(nav.windowId, 'Meshy create page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      upload: fileInput,
      uploadRecovery,
      selectResult,
      uploadQueueEvidence: uploadQueueEvidence || null,
      submit,
      submitRecovery: submitAttempt.recovery,
      links,
      downloaded,
      avatar,
      downloadSelection,
      downloadFormatRequested,
      downloadFormatUsed,
      localImagePath,
      createdUrl,
      createdTaskId,
      createdAssetSnapshot: createdSnapshot,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'texture_with_images') {
    // Capture a baseline library snapshot so we can identify the newly-created textured task.
    const baselineLibraryAssets = await getLibraryAssetSnapshots(input, nav.windowId).catch(
      () => []
    );

    const sourceSelection: {
      requestedAssetUrl: string | null;
      requestedTaskId: string | null;
      resolvedAssetUrl: string | null;
      resolvedTaskId: string | null;
      autoSelected: boolean;
      reason: string | null;
    } = {
      requestedAssetUrl: input.assetUrl || null,
      requestedTaskId: input.taskId || extractTaskIdFromAnything(input.assetUrl) || null,
      resolvedAssetUrl: input.assetUrl || null,
      resolvedTaskId: input.taskId || null,
      autoSelected: false,
      reason: null,
    };

    if (!sourceSelection.resolvedAssetUrl) {
      const preferredSource =
        baselineLibraryAssets.find(a => a?.status === 'completed') ||
        baselineLibraryAssets.find(a => a?.status === 'in_progress' || a?.status === 'queued') ||
        baselineLibraryAssets.find(a => a?.status !== 'failed' && a?.status !== 'error') ||
        baselineLibraryAssets[0];
      if (preferredSource?.url) {
        sourceSelection.resolvedAssetUrl = preferredSource.url;
        sourceSelection.resolvedTaskId = preferredSource.taskId || null;
        sourceSelection.autoSelected = true;
        sourceSelection.reason = 'auto_selected_from_library';
      }
    }

    if (sourceSelection.resolvedTaskId && !sourceSelection.resolvedAssetUrl) {
      sourceSelection.resolvedAssetUrl = `https://app.meshy.ai/task/${sourceSelection.resolvedTaskId}`;
    }

    const sourceTaskId =
      sourceSelection.resolvedTaskId ||
      extractTaskIdFromAnything(sourceSelection.resolvedAssetUrl || undefined);
    if (sourceTaskId) {
      sourceSelection.resolvedTaskId = sourceTaskId;
      if (!sourceSelection.resolvedAssetUrl) {
        sourceSelection.resolvedAssetUrl = `https://app.meshy.ai/task/${sourceTaskId}`;
      }
    }

    if (sourceSelection.resolvedAssetUrl) {
      if (sourceTaskId && !/^https?:\/\//i.test(sourceSelection.resolvedAssetUrl)) {
        await openAssetByTaskIdViaLibrary(input, nav.windowId, sourceTaskId);
      } else {
        await safeNavigate(
          nav.windowId,
          sourceSelection.resolvedAssetUrl,
          'Open Meshy asset (for texturing)'
        );
        await sleep(Math.min(Math.max(200, input.waitMs), 2000));
        const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
        if (bad && sourceTaskId) {
          await openAssetByTaskIdViaLibrary(input, nav.windowId, sourceTaskId);
        }
      }
    } else if (awaitMode) {
      throw new Error(
        'No source Meshy task could be resolved for texturing. Provide assetUrl (task URL) or create/select an asset first.'
      );
    }

    await ensureMeshyReadyForGeneration(nav.windowId);

    const textureUi: any[] = [];
    const urls = Array.isArray(input.textureImageUrls) ? input.textureImageUrls : [];
    const paths = Array.isArray(input.textureImageFilePaths) ? input.textureImageFilePaths : [];
    const wantsUpload = urls.length > 0 || paths.length > 0;
    const wantsPrompt = Boolean(input.prompt && input.prompt.trim().length > 0);
    if (!wantsUpload && !wantsPrompt) {
      throw new Error(
        'texture_with_images requires textureImageFilePaths/textureImageUrls or prompt.'
      );
    }

    // Deterministic texture flow:
    // 1) select source model, 2) click Texture in sidebar (below Remesh), 3) submit Texture.
    await ensureLibraryPage(input, nav.windowId);
    await ensureMeshyReadyForGeneration(nav.windowId);
    if (sourceTaskId) {
      const firstSelectResultRaw = await clickAssetByTaskId(nav.windowId, sourceTaskId).catch(
        () => null
      );
      const firstSelectResult = normalizeAssetSelectionResult(firstSelectResultRaw);
      if (!firstSelectResult.clicked) {
        await openAssetByTaskIdViaLibrary(input, nav.windowId, sourceTaskId).catch(() => null);
        await ensureLibraryPage(input, nav.windowId);
        const secondSelectResultRaw = await clickAssetByTaskId(nav.windowId, sourceTaskId).catch(
          () => null
        );
        const secondSelectResult = normalizeAssetSelectionResult(secondSelectResultRaw);
        if (!secondSelectResult.clicked) {
          throw new Error(`Could not select source Meshy task ${sourceTaskId} for texturing.`);
        }
      }
      await sleep(800);
    }

    const textureSidebarInitial = await clickTextureSidebarBelowRemesh(nav.windowId).catch(
      () => null
    );
    if (textureSidebarInitial)
      textureUi.push({ step: 'sidebar_below_remesh_initial', ...textureSidebarInitial });
    await sleep(450);
    if (!textureSidebarInitial || (textureSidebarInitial as any).clicked === null) {
      throw new Error(
        'Could not click Texture in the Meshy sidebar below Remesh after selecting the source model.'
      );
    }

    let preProbe = await tagAndFindFileInputs(nav.windowId, 'texture').catch(() => ({
      selector: null,
    }));
    let promptProbe = await probeForPromptField(nav.windowId).catch(() => ({ found: false }));

    if (wantsUpload && !(preProbe as any)?.selector) {
      const textureEntryForUpload = await clickTextureUi(nav.windowId).catch(() => null);
      if (textureEntryForUpload)
        textureUi.push({ step: 'open_upload_surface', ...textureEntryForUpload });
      await sleep(700);
      preProbe = await tagAndFindFileInputs(nav.windowId, 'texture').catch(() => ({
        selector: null,
      }));
    }
    if (wantsPrompt && !promptProbe.found) {
      promptProbe = await probeForPromptField(nav.windowId).catch(() => ({ found: false }));
      if (!promptProbe.found) {
        throw new Error(
          'Could not locate Meshy texturing prompt after selecting the source model and clicking Texture in the sidebar.'
        );
      }
    }

    // Some Meshy texture workflows create a new task page after submit.
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);

    const localPaths: string[] = [];
    for (const p of paths) {
      const abs = path.resolve(p);
      if (!fs.existsSync(abs)) throw new Error(`textureImageFilePath does not exist: ${abs}`);
      localPaths.push(abs);
    }
    for (const u of urls) {
      localPaths.push(await resolveToLocalPath(nav.windowId, u, 'texture'));
    }

    // Upload first texture image (multi-file inputs are UI-dependent).
    let uploadResult: any = null;
    if (localPaths.length > 0) {
      let inputEl = (preProbe as any)?.selector
        ? (preProbe as any)
        : await tagAndFindFileInputs(nav.windowId, 'texture');
      if (!inputEl.selector) {
        await clickTextureUi(nav.windowId).catch(() => null);
        await sleep(750);
        inputEl = await tagAndFindFileInputs(nav.windowId, 'texture');
      }
      if (!inputEl.selector) {
        throw new Error(
          'Could not find a Meshy texture upload input, so texture image assets could not be uploaded.'
        );
      } else {
        const selectResults: ReturnType<typeof summarizeBrowserFileSelectResult>[] = [];
        const uploadQueueEvidence: Array<{
          ok: boolean;
          before: UploadSurfaceSnapshot;
          after: UploadSurfaceSnapshot;
        } | null> = [];
        const uploadedPaths: string[] = [];
        for (const localPath of localPaths) {
          const uploadSurfaceBefore = await collectUploadSurfaceSnapshot(
            nav.windowId,
            inputEl.selector,
            localPath
          ).catch(() => null);
          const selectResultRaw = await uploadFileToInput(
            nav.windowId,
            inputEl.selector,
            localPath,
            'Upload texture/style image to Meshy'
          );
          const selectResult = summarizeBrowserFileSelectResult(selectResultRaw);
          selectResults.push(selectResult);
          if (!selectResult || selectResult.ok !== true) {
            const debugArtifactPath = writeSessionDebugArtifact(
              agentId,
              sessionId,
              'texture_upload_error',
              {
                action: input.action,
                reason: 'select_file_failed',
                localPath,
                fileSelector: inputEl.selector,
                windowId: nav.windowId,
                browser: getBrowserCapturePaths(agentId, sessionId, nav.windowId),
                selectResultRaw,
                selectResult,
                createdAt: new Date().toISOString(),
              }
            );
            throw new Error(
              `Meshy texture upload failed for ${path.basename(localPath)}: ${
                selectResult?.error || 'browser select_file did not report success'
              }${debugArtifactPath ? ` (debug artifact: ${debugArtifactPath})` : ''}`
            );
          }
          const queueEvidence =
            uploadSurfaceBefore &&
            (await waitForUploadSurfaceQueueEvidence(
              nav.windowId,
              inputEl.selector,
              localPath,
              uploadSurfaceBefore,
              9000
            ));
          uploadQueueEvidence.push(queueEvidence || null);
          if (uploadSurfaceBefore && queueEvidence && !queueEvidence.ok) {
            const debugArtifactPath = writeSessionDebugArtifact(
              agentId,
              sessionId,
              'texture_upload_error',
              {
                action: input.action,
                reason: 'upload_not_queued',
                localPath,
                fileSelector: inputEl.selector,
                windowId: nav.windowId,
                browser: getBrowserCapturePaths(agentId, sessionId, nav.windowId),
                selectResultRaw,
                selectResult,
                queueEvidence,
                createdAt: new Date().toISOString(),
              }
            );
            throw new Error(
              `Meshy texture upload did not appear in the UI queue for ${path.basename(localPath)}${debugArtifactPath ? ` (debug artifact: ${debugArtifactPath})` : ''}`
            );
          }
          uploadedPaths.push(localPath);
          await sleep(450);
        }
        uploadResult = {
          inputEl,
          selectResult: selectResults[selectResults.length - 1] ?? null,
          selectResults,
          uploadQueueEvidence,
          uploaded: uploadedPaths,
        };
        await sleep(300);
      }
    }

    await ensureMeshyReadyForGeneration(nav.windowId);
    const submitAttempt = await fillPromptAndSubmitWithRecovery(nav.windowId, input.prompt, {
      submitIntent: 'texture',
    });
    const submit = submitAttempt.submit;
    // Meshy will block texturing if the account is out of credits. Fail fast with a clear error.
    if (submit && typeof (submit as any).creditError === 'string' && (submit as any).creditError) {
      throw new Error(`Meshy appears to be out of credits: ${(submit as any).creditError}`);
    }
    if (!submit || typeof submit !== 'object' || (submit as any).clicked !== true) {
      const label =
        submit && typeof (submit as any).label === 'string' ? String((submit as any).label) : null;
      throw new Error(
        `Could not submit Meshy texturing job from the current UI${label ? ` (last submit candidate: ${label})` : ''}.`
      );
    }
    await sleep(900);
    const creditsError = await detectMeshyCreditsError(nav.windowId).catch(() => null);
    if (creditsError) {
      throw new Error(`Meshy appears to be out of credits: ${creditsError}`);
    }
    await sleep(500);

    let createdUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (createdUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        NEW_ASSET_DISCOVERY_TIMEOUT_MS,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) createdUrl = newLink;
    }
    // Texturing often does NOT navigate to a task page; the result appears in "My Assets".
    let createdSnapshot: LibraryAssetSnapshot | undefined;
    if (!createdUrl || createdUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(createdUrl)) {
      if (awaitMode) {
        const fromLibrary = await waitForNewLibraryAssetSnapshot(
          input,
          nav.windowId,
          baselineLibraryAssets,
          input.maxWaitMs,
          input.pollIntervalMs
        ).catch(() => undefined);
        if (fromLibrary?.url) {
          createdUrl = fromLibrary.url;
          createdSnapshot = fromLibrary;
        }
      }
    }
    const texturingTaskResolution = resolveTexturingTaskResolution({
      createdUrl,
      createdSnapshot: createdSnapshot
        ? { taskId: createdSnapshot.taskId, url: createdSnapshot.url }
        : undefined,
      origin: getOrigin(nav.url),
      awaitMode,
    });
    createdUrl = texturingTaskResolution.createdUrl;
    const createdTaskId = texturingTaskResolution.createdTaskId;
    const taskResolution = texturingTaskResolution.taskResolution;

    // Navigate to the new textured task page before checking exports/downloads. Otherwise we can
    // end up waiting on the texturing tool page while the actual task is elsewhere.
    if (createdUrl && /meshy\.ai\/(task|tasks)\//i.test(createdUrl)) {
      await safeNavigate(nav.windowId, createdUrl, 'Open Meshy created task (texturing)');
      await sleep(700);
      const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
      const taskId = extractTaskIdFromAnything(createdUrl);
      if (bad && taskId) {
        const opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(
          () => null
        );
        if (opened?.url) createdUrl = opened.url;
      }
    }

    let links: any = null;
    let downloaded: any = null;
    let avatar: any = null;
    if (awaitMode) {
      const dl = await downloadAssetFlow(createdUrl, {
        requireTaskId: true,
        enforceTaskMatch: true,
      });
      links = dl.links;
      downloaded = dl.downloaded;
      avatar = dl.avatar;
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    const info = await getPageInfo(nav.windowId, 'Meshy texture page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      textureUi,
      uploadResult,
      promptProbe,
      submit,
      submitRecovery: submitAttempt.recovery,
      links,
      downloaded,
      avatar,
      localPaths,
      sourceSelection,
      sourceTaskId: sourceTaskId || null,
      createdUrl,
      createdTaskId,
      taskResolution,
      createdAssetSnapshot: createdSnapshot,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'download_asset') {
    const explicitTaskId = parseString((input as any).taskId);
    const downloadTarget =
      input.assetUrl ||
      (explicitTaskId ? `https://app.meshy.ai/task/${explicitTaskId}` : undefined);
    const dl = await downloadAssetFlow(
      downloadTarget,
      explicitTaskId ? { requireTaskId: true, enforceTaskMatch: true } : undefined
    );

    const info = await getPageInfo(nav.windowId, 'Meshy download page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      ...(dl as any),
      taskId: (dl as any)?.taskId || explicitTaskId || null,
      taskUrl:
        (dl as any)?.taskId && looksLikeUuid((dl as any).taskId)
          ? `https://app.meshy.ai/task/${String((dl as any).taskId)}`
          : explicitTaskId && looksLikeUuid(explicitTaskId)
            ? `https://app.meshy.ai/task/${explicitTaskId}`
            : null,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'download_all_assets') {
    const limit = input.limit;
    const scrollPages = input.scrollPages ?? 10;
    const openCount = input.openCount ?? 1;

    const collected = await collectAssetsWithScrolling(
      input,
      nav.windowId,
      limit ?? 1,
      scrollPages
    );
    const assetsRaw = Array.isArray(collected.assets) ? collected.assets : [];
    const byTask = new Map<string, any>();
    for (const a of assetsRaw) {
      const taskId = typeof a?.taskId === 'string' ? a.taskId : extractTaskIdFromAnything(a?.url);
      if (!taskId || byTask.has(taskId)) continue;
      byTask.set(taskId, { ...a, taskId, url: `https://app.meshy.ai/task/${taskId}` });
    }
    const allAssets = Array.from(byTask.values());
    const assets = limit ? allAssets.slice(0, limit) : allAssets;

    const results: any[] = [];
    const openedInAvatar: any[] = [];
    let openedCount = 0;

    for (const a of assets) {
      const taskId = a.taskId;
      try {
        // Batch downloads should not block for many minutes on a single asset. For already-generated
        // library items, export URLs typically surface quickly (performance entries / direct links).
        const dl = await downloadAssetFlow(a.url, {
          maxWaitMs: Math.min(input.maxWaitMs, 90_000),
          pollIntervalMs: Math.min(input.pollIntervalMs, 1500),
          format: input.format,
          requireTaskId: true,
          enforceTaskMatch: true,
        });
        results.push({
          taskId,
          assetUrl: a.url,
          downloaded: dl.downloaded,
          formatRequested: dl.formatRequested,
          formatUsed: dl.formatUsed,
        });
        if (input.openInAvatar && dl.avatar && openedCount < openCount) {
          openedInAvatar.push({ taskId, avatar: dl.avatar });
          openedCount += 1;
        }
      } catch (e) {
        results.push({
          taskId,
          assetUrl: a.url,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      // Keep the browser from accumulating stale tabs.
      await closeExtraMeshyTabs(nav.windowId).catch(() => null);
      await sleep(350);
    }

    const info = await getPageInfo(nav.windowId, 'Meshy download_all_assets page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      discoveredAssets: {
        total: allAssets.length,
        returned: assets.length,
        scrollPages: collected.scrollPages,
      },
      downloadedCount: results.filter(r => r?.downloaded?.filePath).length,
      results,
      openedInAvatar: openedInAvatar.length ? openedInAvatar : undefined,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'rig_humanoid') {
    // Capture a baseline library snapshot so we can identify the newly-created rigging task.
    const baselineLibraryAssets = awaitMode
      ? await getLibraryAssetSnapshots(input, nav.windowId).catch(() => [])
      : [];

    // Best-effort: Meshy UI changes frequently; we use broad heuristics to locate "Rig/Auto Rig" actions.
    if (input.assetUrl) {
      const taskId = extractTaskIdFromAnything(input.assetUrl);
      if (taskId && !/^https?:\/\//i.test(input.assetUrl)) {
        await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId);
      } else {
        await safeNavigate(nav.windowId, input.assetUrl, 'Open Meshy asset for rigging');
        await sleep(Math.min(Math.max(200, input.waitMs), 2000));
        const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
        if (bad && taskId) {
          await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId);
        }
      }
    }

    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);
    await ensureMeshyReadyForGeneration(nav.windowId);

    // Try a few passes: open rig UI, then confirm/start.
    const clicks: any[] = [];
    const passes = awaitMode ? 3 : 1;
    for (let i = 0; i < passes; i += 1) {
      const rig = await clickRigUi(nav.windowId).catch(() => null);
      if (rig) clicks.push({ step: 'open_rig_ui', ...rig });
      await sleep(650);
      const confirm = await clickRigConfirm(nav.windowId).catch(() => null);
      if (confirm) clicks.push({ step: 'confirm', ...confirm });
      await sleep(950);
    }

    let riggedUrl = await waitForUrlChange(nav.windowId, baselineUrl, awaitMode ? 10000 : 8000);
    if (riggedUrl === baselineUrl && awaitMode) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        NEW_ASSET_DISCOVERY_TIMEOUT_MS,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) riggedUrl = newLink;
    }
    let riggedSnapshot: LibraryAssetSnapshot | undefined;
    if (
      awaitMode &&
      (!riggedUrl || riggedUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(riggedUrl))
    ) {
      const fromLibrary = await waitForNewLibraryAssetSnapshot(
        input,
        nav.windowId,
        baselineLibraryAssets,
        input.maxWaitMs,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary?.url) {
        riggedUrl = fromLibrary.url;
        riggedSnapshot = fromLibrary;
      }
    }
    riggedUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), riggedUrl) || riggedUrl;
    const riggedTaskId = extractTaskIdFromAnything(riggedUrl);
    if (awaitMode && !riggedTaskId) {
      throw new Error(
        'Could not resolve the rigged Meshy task ID. Refusing to download an unrelated latest asset.'
      );
    }

    if (riggedUrl && /meshy\.ai\/(task|tasks)\//i.test(riggedUrl)) {
      await safeNavigate(nav.windowId, riggedUrl, 'Open Meshy created task (rigging)');
      await sleep(700);
      const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
      const taskId = extractTaskIdFromAnything(riggedUrl);
      if (bad && taskId) {
        const opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId).catch(
          () => null
        );
        if (opened?.url) riggedUrl = opened.url;
      }
    }

    let links: any = null;
    let downloaded: any = null;
    let avatar: any = null;
    if (awaitMode) {
      const dl = await downloadAssetFlow(riggedUrl, {
        requireTaskId: true,
        enforceTaskMatch: true,
      });
      links = dl.links;
      downloaded = dl.downloaded;
      avatar = dl.avatar;
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    const info = await getPageInfo(nav.windowId, 'Meshy rig page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      clicks,
      links,
      downloaded,
      avatar,
      riggedUrl,
      riggedTaskId,
      riggedAssetSnapshot: riggedSnapshot,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Meshy view') : undefined;
  const inferredTaskId =
    parseString((data as any)?.createdTaskId) ||
    parseString((data as any)?.taskId) ||
    parseString((data as any)?.riggedTaskId);
  const inferredTaskUrl =
    parseString((data as any)?.createdUrl) ||
    parseString((data as any)?.riggedUrl) ||
    (inferredTaskId && looksLikeUuid(inferredTaskId)
      ? `https://app.meshy.ai/task/${inferredTaskId}`
      : undefined);
  const inferredSourceTaskId = parseString((data as any)?.sourceTaskId);
  const inferredTaskResolution = parseString((data as any)?.taskResolution);

  const output: MeshyToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    assetUrl: input.assetUrl || parseString((data as any)?.sourceSelection?.resolvedAssetUrl),
    taskId: inferredTaskId,
    taskUrl: inferredTaskUrl,
    sourceTaskId: inferredSourceTaskId,
    taskResolution: inferredTaskResolution,
    url: finalUrl,
    title: finalTitle,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

const isDirectRun = (() => {
  try {
    const invoked = process.argv?.[1];
    if (!invoked) return false;
    return import.meta.url === pathToFileURL(path.resolve(invoked)).href;
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  run().catch(error => {
    console.error('[custom_web_meshy_ai] Failed:', error);
    const output: MeshyToolOutput = {
      success: false,
      action: 'open',
      error: withMeshyFailureHints(error instanceof Error ? error.message : String(error)),
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    // IMPORTANT: Always exit 0 so p1_custom returns stdout (the JSON error payload) to callers.
    // Non-zero exit codes often get collapsed into a generic "Command failed: node main.js ..." error.
    process.exit(0);
  });
}
