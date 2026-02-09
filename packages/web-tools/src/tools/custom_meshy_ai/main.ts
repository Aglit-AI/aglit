#!/usr/bin/env -S npx ts-node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { MeshyWebToolInput, MeshyWebToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult } from './shared/runtime';

type MeshyAction = MeshyWebToolInput['action'];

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

// Prefer the modern SPA entrypoint. Meshy will redirect as needed when logged out.
const BASE_URLS = [
  'https://www.meshy.ai/workspace',
  'https://www.meshy.ai/discover',
  'https://app.meshy.ai',
  'https://meshy.ai',
];
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 15000;
const TOOL_TIMEOUT_MS = 90000;

const DEFAULT_MAX_WAIT_MS = 10 * 60 * 1000;
const DEFAULT_POLL_MS = 2000;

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
  return message.toLowerCase().includes('timed out');
};

type NormalizedInput = MeshyWebToolInput & {
  action: MeshyAction;
  waitMs: number;
  returnView: boolean;
  waitForResult: boolean;
  maxWaitMs: number;
  pollIntervalMs: number;
  format: NonNullable<MeshyWebToolInput['format']>;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as MeshyAction;
  const allowed: MeshyAction[] = [
    'open',
    'login',
    'open_asset',
    'create_3d_from_text',
    'create_3d_from_image',
    'texture_with_images',
    'list_assets',
    'download_asset',
    'rig_humanoid',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitForResultDefault =
    action === 'create_3d_from_text' ||
    action === 'create_3d_from_image' ||
    action === 'texture_with_images';
  const waitMs = parseNumber(raw.waitMs);
  const maxWaitMs = parseNumber((raw as any).maxWaitMs);
  const pollIntervalMs = parseNumber((raw as any).pollIntervalMs);
  const fmtRaw = (parseString((raw as any).format) || 'any').toLowerCase();
  const fmt =
    fmtRaw === 'glb' || fmtRaw === 'fbx' || fmtRaw === 'obj' || fmtRaw === 'usdz' ? fmtRaw : 'any';

  return {
    ...(raw as any),
    action,
    prompt: parseString((raw as any).prompt),
    imageFilePath: parseString((raw as any).imageFilePath),
    imageUrl: parseString((raw as any).imageUrl),
    textureImageFilePaths: Array.isArray((raw as any).textureImageFilePaths)
      ? ((raw as any).textureImageFilePaths as unknown[]).map(parseString).filter(Boolean)
      : undefined,
    textureImageUrls: Array.isArray((raw as any).textureImageUrls)
      ? ((raw as any).textureImageUrls as unknown[]).map(parseString).filter(Boolean)
      : undefined,
    assetUrl: parseString((raw as any).assetUrl),
    downloadTextures: parseBoolean((raw as any).downloadTextures),
    waitForResult: parseBoolean((raw as any).waitForResult) ?? waitForResultDefault,
    maxWaitMs:
      maxWaitMs && maxWaitMs >= 1000
        ? Math.min(Math.max(1000, Math.floor(maxWaitMs)), 30 * 60 * 1000)
        : DEFAULT_MAX_WAIT_MS,
    pollIntervalMs:
      pollIntervalMs && pollIntervalMs >= 250
        ? Math.min(Math.max(250, Math.floor(pollIntervalMs)), 10000)
        : DEFAULT_POLL_MS,
    downloadResult: parseBoolean((raw as any).downloadResult),
    windowId: parseString((raw as any).windowId),
    browserType: parseString((raw as any).browserType) as any,
    displayNumber: parseNumber((raw as any).displayNumber),
    // Allow explicit 0ms waits.
    waitMs: waitMs !== undefined && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean((raw as any).returnView) ?? false,
    format: fmt as any,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      windowId,
      timeout: 20000,
      code,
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
    return new URL(maybeUrl).origin;
  } catch {
    return 'https://www.meshy.ai';
  }
};

const normalizeToMeshyTaskUrl = (origin: string, url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const raw = String(url);
  // Already a task page.
  if (/\/task\/[0-9a-f-]{36}/i.test(raw) || /\/tasks\/[0-9a-f-]{36}$/i.test(raw)) {
    return raw;
  }
  // Preview resources often include /tasks/<uuid>/... on api/cdn hosts.
  const m = raw.match(/\/tasks\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//i);
  if (m?.[1]) {
    return new URL(`/task/${m[1]}`, origin).toString();
  }
  return raw;
};

const workspaceUrl = (origin: string, fragment?: string): string => {
  const u = new URL('/workspace', origin);
  if (fragment) u.hash = fragment;
  return u.toString();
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

const openAssetByTaskIdViaLibrary = async (
  input: NormalizedInput,
  windowId: string,
  taskId: string
): Promise<{ opened: boolean; clicked?: any; url?: string }> => {
  await ensureLibraryPage(input, windowId);
  await setLibrarySearchQuery(windowId, taskId);
  await sleep(650);
  const clicked = await clickAssetByTaskId(windowId, taskId).catch(() => null);
  await sleep(1200);
  const url = await getCurrentUrl(windowId);
  return { opened: Boolean((clicked as any)?.clicked), clicked, url };
};

const pickBaseUrl = async (input: NormalizedInput): Promise<NavigationResult> => {
  // Try app.meshy.ai first, then meshy.ai. Pick whichever yields a usable page.
  let last: NavigationResult | null = null;
  for (const base of BASE_URLS) {
    try {
      const nav = await navigateTo(base, input, 'Open Meshy', true);
      last = nav;
      const info = await getPageInfo(nav.windowId, 'Confirm Meshy base URL');
      if (info.url && /meshy\.ai/i.test(info.url) && (await pageLooksNonEmpty(nav.windowId))) {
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
  const bodyText = lower(document.body?.innerText || '');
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

const clickContinueWithGoogle = async (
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
    // Typical variants: "Continue with Google", "Sign in with Google".
    return (
      combined.includes('google') &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
  };

  // Prefer exact "Continue with Google" if present.
  const preferred = candidates.find(el => lower(text(el)).includes('continue with google'));
  const el = preferred || candidates.find(match);
  if (!el) return { clicked: false };
  const label = (text(el) || el.getAttribute?.('aria-label') || '').trim();
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { el.click(); return { clicked: true, label }; } catch { return { clicked: false, label }; }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Meshy login: click Continue with Google'
  );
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
    const auth = await ensureLoggedInOrExplain(windowId).catch(() => ({ ok: true }));
    if (auth.ok) {
      return { ok: true, waitedMs: Date.now() - start };
    }
    await sleep(Math.max(250, pollMs));
  }
  const auth = await ensureLoggedInOrExplain(windowId).catch(() => ({ ok: true }));
  return { ok: auth.ok, reason: auth.reason, waitedMs: Date.now() - start };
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
  const streamId = typeof (meta as any).streamId === 'string' ? (meta as any).streamId : null;
  const immediatePath = typeof (meta as any).filePath === 'string' ? (meta as any).filePath : null;
  if (!streamId && immediatePath) {
    return immediatePath;
  }
  if (!streamId) {
    throw new Error('Download did not return streamId/filePath.');
  }

  const deadline = Date.now() + 4 * 60 * 1000;
  while (Date.now() < deadline) {
    const progress = await runTool({
      toolName: 'p1_browser',
      args: { action: 'check_download_progress', streamId },
      reason: 'Wait for Meshy download',
      timeoutMs: 60000,
    });
    const pmeta = unwrapToolResult(progress) || {};
    const status = typeof (pmeta as any).status === 'string' ? (pmeta as any).status : null;
    if (status === 'completed') {
      const filePath = typeof (pmeta as any).filePath === 'string' ? (pmeta as any).filePath : null;
      if (filePath && filePath.trim()) return filePath.trim();
      throw new Error('Meshy download completed but filePath missing.');
    }
    if (status === 'failed' || status === 'error') {
      const errorText =
        typeof (pmeta as any).error === 'string'
          ? (pmeta as any).error
          : typeof (pmeta as any).message === 'string'
            ? (pmeta as any).message
            : 'unknown_error';
      throw new Error(`Meshy download failed (${errorText}).`);
    }
    await sleep(1200);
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
  return unwrapToolResult(response) || {};
};

const fillPromptAndSubmit = async (windowId: string, prompt: string | undefined) => {
  const script = `(() => {
  const prompt = ${JSON.stringify(prompt || '')};
  const lower = (s) => (s || '').toLowerCase();

  const setValue = (el, value) => {
    if (!el || !value || !value.trim()) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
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

  const inputs = Array.from(document.querySelectorAll('textarea, input[type=\"text\"], [contenteditable=\"true\"]'));
  const target = inputs.find(el => {
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const ph = lower(el.getAttribute?.('placeholder') || '');
    const c = aria + ' ' + ph;
    return c.includes('prompt') || c.includes('describe') || c.includes('text') || c.includes('style');
  }) || inputs[0];

  const promptSet = setValue(target, prompt);

  const candidates = Array.from(document.querySelectorAll('button, [role=\"button\"], a[role=\"button\"]'));
  const submit = candidates.find(el => {
    const t = lower((el.textContent || '').trim());
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const c = t + ' ' + aria;
    if (el instanceof HTMLButtonElement && el.disabled) return false;
    return c.includes('generate') || c.includes('create') || c.includes('start') || c.includes('run') || c.includes('texture') || c.includes('retexture');
  });

  let clicked = false;
  let label = null;
  if (submit) {
    try { submit.click(); clicked = true; label = ((submit.getAttribute?.('aria-label') || submit.textContent || '')).trim().slice(0, 80) || null; } catch {}
  }

  return { promptSet, clicked, label };
})()`;
  return await runBrowserScript(windowId, script, 'Fill Meshy prompt and submit');
};

const extractAssetsFromLibrary = async (windowId: string) => {
  // Keep this snippet short: the macOS browser provider executes JS via AppleScript and can return
  // "missing value" if the script payload is too large.
  const script = `(() => {
  const origin = location.origin;
  const out = [];
  const seen = new Set();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
    } catch { return false; }
  };

  const addTask = (taskId, preview, title) => {
    if (!taskId || seen.has(taskId)) return;
    seen.add(taskId);
    out.push({
      kind: 'asset',
      taskId,
      url: origin + '/task/' + taskId,
      title: (title || '').trim().slice(0, 160) || null,
      previewImageUrl: preview || null,
    });
  };

  const imgs = Array.from(document.querySelectorAll('img')).slice(0, 4000);
  for (const img of imgs) {
    if (!(img instanceof HTMLImageElement) || !isVisible(img)) continue;
    const src = String(img.currentSrc || img.src || '');
    if (!src) continue;
    const m = src.match(/\\/tasks\\/([0-9a-f-]{36})\\//i);
    if (!m) continue;
    addTask(m[1], src, img.getAttribute('alt') || '');
  }

  // Also capture any direct /task/:id links visible on the page.
  const anchors = Array.from(document.querySelectorAll('a[href]')).slice(0, 1500);
  for (const a of anchors) {
    if (!(a instanceof HTMLAnchorElement) || !isVisible(a)) continue;
    const href = String(a.href || '');
    const m = href.match(/\\/(?:task|tasks)\\/([0-9a-f-]{36})/i);
    if (!m) continue;
    addTask(m[1], null, a.getAttribute('aria-label') || a.textContent || '');
  }

  return { count: out.length, assets: out.slice(0, 200) };
})()`;
  return await runBrowserScript(windowId, script, 'List Meshy assets (scrape)');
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
    if (l.includes('download') || l.endsWith('.glb') || l.endsWith('.fbx') || l.endsWith('.obj') || l.endsWith('.usdz') || l.includes('.glb?') || l.includes('.fbx?') || l.includes('.obj?') || l.includes('.usdz?')) {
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
      if (l.includes('download') || l.includes('.glb') || l.includes('.fbx') || l.includes('.obj') || l.includes('.usdz')) {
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
    if (combined.includes('glb') || combined.includes('fbx') || combined.includes('obj') || combined.includes('usdz')) s += 2;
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
    return { clicked: (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(0, 120) || null, score: bestScore };
  }
  return { clicked: null, score: 0 };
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
  const text = (el) => (el && el.textContent ? el.textContent : '').trim();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [role="menuitem"], [role="link"], [data-testid]'));
  const score = (el) => {
    const t = lower(text(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const testid = lower(el.getAttribute?.('data-testid') || '');
    const combined = [t, aria, title, testid].join(' ');
    let s = 0;
    if (combined.includes('retexture')) s += 10;
    if (combined.includes('texture')) s += 9;
    if (combined.includes('texturize')) s += 9;
    if (combined.includes('material')) s += 4;
    if (combined.includes('paint')) s += 2;
    if (combined.includes('style')) s += 1;
    if (combined.includes('upload')) s += 1;
    if (combined.includes('download') || combined.includes('export') || combined.includes('rig')) s -= 2;
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }

  if (!best || bestScore < 6) return { clicked: null, score: bestScore, attempted: false };
  try { best.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { best.click(); } catch {}
  return { clicked: (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(0, 160) || null, score: bestScore, attempted: true };
})()`;
  return await runBrowserScript(windowId, script, 'Open Meshy texture UI');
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
      if (l.includes('download') || l.includes('.glb') || l.includes('.fbx') || l.includes('.obj') || l.includes('.usdz')) {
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
      tabId: typeof t?.tabId === 'string' ? t.tabId : undefined,
      url: typeof t?.url === 'string' ? t.url : undefined,
      title: typeof t?.title === 'string' ? t.title : undefined,
      active: Boolean(t?.active),
    }))
    .filter(t => t.url);
};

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

  // If we can’t tell which is active (provider-dependent), close nothing.
  const active = candidates.find(t => t.active);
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
    return { clicked: null, score: bestScore, attempted: false };
  }
  try { best.click(); } catch {}
  return { clicked: (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(0, 160) || null, score: bestScore, attempted: true };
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

  if (!best || bestScore < 2) return { clicked: null, score: bestScore, attempted: false };
  try { best.click(); } catch {}
  return { clicked: (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(0, 160) || null, score: bestScore, attempted: true };
})()`;
  return await runBrowserScript(windowId, script, 'Confirm Meshy rig action');
};

const pickLinkByFormat = (links: Array<{ url: string; text?: string | null }>, format: string) => {
  const fmt = (format || 'any').toLowerCase();
  const wantExt = fmt === 'any' ? null : `.${fmt}`;
  if (wantExt) {
    const byExt = links.find(l => l.url.toLowerCase().includes(wantExt));
    if (byExt) return byExt;
  }
  // Fallback: prefer common formats.
  for (const ext of ['.glb', '.fbx', '.obj', '.usdz']) {
    const found = links.find(l => l.url.toLowerCase().includes(ext));
    if (found) return found;
  }
  return links[0] || null;
};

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
      await runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId, url: u, timeout_ms: NAVIGATION_TIMEOUT_MS },
        reason: 'Open Meshy assets/library',
        timeoutMs: TOOL_TIMEOUT_MS,
      });
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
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
      await runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId, url: u, timeout_ms: NAVIGATION_TIMEOUT_MS },
        reason: 'Open Meshy Image to 3D',
        timeoutMs: TOOL_TIMEOUT_MS,
      });
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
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
  const inputs = Array.from(
    document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"]')
  );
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
      await runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId, url: u, timeout_ms: NAVIGATION_TIMEOUT_MS },
        reason: 'Open Meshy Text to 3D',
        timeoutMs: TOOL_TIMEOUT_MS,
      });
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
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
  const script = `(() => {
  const taskId = ${JSON.stringify(taskId)};
  const lower = (s) => (s || '').toLowerCase();
  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    } catch { return false; }
  };

  const anchors = Array.from(document.querySelectorAll('a[href]')).filter(a => a instanceof HTMLAnchorElement);
  const direct = anchors.find(a => isVisible(a) && String(a.href || '').includes(taskId));
  if (direct) {
    // Avoid target=_blank causing tab explosion.
    try { direct.target = '_self'; } catch {}
    try { direct.rel = 'noopener'; } catch {}
    try { direct.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try { direct.click(); } catch {}
    return { clicked: true, method: 'anchor', href: direct.href };
  }

  // Many grids use images whose src contains /tasks/<id>/... and a parent clickable div/button.
  const imgs = Array.from(document.querySelectorAll('img'))
    .filter(img => isVisible(img) && String((img as HTMLImageElement).src || '').includes('/tasks/' + taskId + '/'));
  const img = imgs[0];
  if (img) {
    const clickable = img.closest('a,button,[role=\"button\"],[role=\"link\"],div') as HTMLElement | null;
    if (clickable) {
      // If the parent is an <a>, force same-tab open.
      try {
        if (clickable instanceof HTMLAnchorElement) {
          clickable.target = '_self';
          clickable.rel = 'noopener';
        }
      } catch {}
      try { clickable.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
      try { clickable.click(); } catch {}
      return { clicked: true, method: 'img_parent', src: (img as HTMLImageElement).src };
    }
  }

  // Fallback: click the first visible card/button that contains the taskId in any attribute.
  const nodes = Array.from(document.querySelectorAll('a,button,[role=\"button\"],[role=\"link\"],div')).slice(0, 4000);
  const pick = nodes.find(el => {
    if (!isVisible(el as any)) return false;
    const html = (el as HTMLElement).outerHTML || '';
    return html.includes(taskId);
  }) as HTMLElement | undefined;
  if (pick) {
    try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try { pick.click(); } catch {}
    return { clicked: true, method: 'attr_fallback' };
  }

  return { clicked: false };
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
      await runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId, url: u, timeout_ms: NAVIGATION_TIMEOUT_MS },
        reason: 'Open Meshy AI Texturing',
        timeoutMs: TOOL_TIMEOUT_MS,
      });
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));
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
  await ensureLibraryPage(input, windowId);
  const scraped = await extractAssetsFromLibrary(windowId).catch(() => null);
  const assets = Array.isArray((scraped as any)?.assets) ? ((scraped as any).assets as any[]) : [];
  return assets
    .filter(a => a && typeof a === 'object' && (a as any).kind === 'asset')
    .map(a => (typeof (a as any).url === 'string' ? String((a as any).url) : ''))
    .filter(u => u.includes('/task/') || u.includes('/tasks/'));
};

const waitForNewLibraryAssetUrl = async (
  input: NormalizedInput,
  windowId: string,
  baseline: string[],
  timeoutMs: number,
  pollMs: number
): Promise<string | undefined> => {
  const baselineSet = new Set((baseline || []).filter(Boolean));
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  while (Date.now() < deadline) {
    const current = await getLibraryAssetUrls(input, windowId).catch(() => []);
    const found = current.find(u => !baselineSet.has(u));
    if (found) return found;
    await sleep(Math.max(500, pollMs));
  }
  const current = await getLibraryAssetUrls(input, windowId).catch(() => []);
  return current.find(u => !baselineSet.has(u));
};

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

const safeNavigate = async (windowId: string, url: string, reason: string) => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      windowId,
      url,
      timeout_ms: NAVIGATION_TIMEOUT_MS,
    },
    reason,
    timeoutMs: TOOL_TIMEOUT_MS,
  });
};

const installDownloadNetworkRecorder = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const looksLikeDownload = (u) => {
    const l = lower(u);
    return (
      l.includes('download') ||
      l.includes('export') ||
      l.includes('signed') ||
      l.includes('presign') ||
      l.includes('s3') ||
      l.includes('.glb') ||
      l.includes('.fbx') ||
      l.includes('.obj') ||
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
            const urlRe = /(https?:\\/\\/[^\\s\"']+\\.(?:glb|fbx|obj|usdz|zip)(?:\\?[^\\s\"']*)?)/gi;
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
          pushUrl(url, 'window_open');
          state.windowOpens.push({ url: new URL(url, location.href).href, ts: Date.now() });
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
  if (!best || bestScore < 7) return { clicked: null, score: bestScore };
  try { best.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { best.click(); } catch {}
  return { clicked: (text(best) || best.getAttribute?.('aria-label') || best.getAttribute?.('title') || '').slice(0, 160) || null, score: bestScore };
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

const run = async () => {
  const raw = resolveToolInput();
  const input = normalizeInput(raw);

  const nav = await pickBaseUrl(input);
  if (input.waitMs) await sleep(input.waitMs);

  if (input.action !== 'open' && input.action !== 'login') {
    const auth = await ensureLoggedInOrExplain(nav.windowId);
    if (!auth.ok) {
      throw new Error(
        'Meshy login required. Please log in to meshy.ai in the opened browser window, then rerun this tool.'
      );
    }
  }

  let data: MeshyWebToolOutput['data'] | undefined;
  let finalUrl = nav.url;
  let finalTitle = nav.title;

  if (input.action === 'open') {
    // Navigate to a stable page within the same origin as the selected base URL.
    const origin = getOrigin(nav.url);
    const opened = await navigateTo(workspaceUrl(origin), input, 'Open Meshy workspace', true);
    finalUrl = opened.url || finalUrl;
    finalTitle = opened.title || finalTitle;
    // Debug helpers for "blank page" reports.
    const bodyStats = await runBrowserScript(
      opened.windowId,
      '({ bodyLen: (document.body?.innerText || \"\").trim().length })',
      'Measure Meshy page body text'
    ).catch(() => null);
    const auth = await ensureLoggedInOrExplain(opened.windowId).catch(() => ({ ok: true }));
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
  } else if (input.action === 'login') {
    // Best-effort login initiation. We can click through to Google OAuth, but user may still need
    // to complete the flow (account selection, 2FA) in the browser.
    const origin = getOrigin(nav.url);
    const opened = await navigateTo(
      workspaceUrl(origin),
      input,
      'Open Meshy workspace for login',
      true
    );
    finalUrl = opened.url || finalUrl;
    finalTitle = opened.title || finalTitle;
    (nav as any).windowId = opened.windowId;
    (nav as any).appId = opened.appId ?? nav.appId;

    const before = await ensureLoggedInOrExplain(opened.windowId).catch(() => ({ ok: true }));
    // If already logged in, do not click anything (and avoid tab enumeration).
    if ((before as any)?.ok) {
      const info = await getPageInfo(opened.windowId, 'Meshy login page info');
      finalUrl = info.url || finalUrl;
      finalTitle = info.title || finalTitle;
      data = {
        loginOk: true,
        alreadyLoggedIn: true,
        needsUserAction: false,
      };
      // NOTE: Don't do any tab cleanup here; user may have intentionally opened Meshy tabs.
    } else {
      const tabsBefore = await listBrowserTabs(opened.windowId, 15000).catch(() => []);

      const clickedLogin = await clickLoginUi(opened.windowId).catch(() => undefined);
      await sleep(700);
      const clickedGoogle = await clickContinueWithGoogle(opened.windowId).catch(() => undefined);
      await sleep(900);

      const tabsAfter = await listBrowserTabs(opened.windowId, 15000).catch(() => []);
      const after = await ensureLoggedInOrExplain(opened.windowId).catch(() => ({ ok: true }));

      let waited: any = null;
      if (input.waitForResult) {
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
      const oauthUrl = newTabUrls.find(u => /accounts\.google\.com|oauth|auth/i.test(u));

      const info = await getPageInfo(opened.windowId, 'Meshy login page info');
      finalUrl = info.url || finalUrl;
      finalTitle = info.title || finalTitle;
      data = {
        loginOk: Boolean((after as any)?.ok),
        loginReason: typeof (after as any)?.reason === 'string' ? (after as any).reason : undefined,
        beforeLoginOk: Boolean((before as any)?.ok),
        clickedLogin,
        clickedGoogle,
        tabsBefore,
        tabsAfter,
        oauthUrl,
        waited,
        needsUserAction: Boolean(oauthUrl) || Boolean(!(after as any)?.ok),
      };
    }
  } else if (input.action === 'open_asset') {
    if (!input.assetUrl) {
      throw new Error('assetUrl is required for open_asset.');
    }
    const taskId = extractTaskIdFromAnything(input.assetUrl);

    // Prefer library-card open for task IDs (direct /task/:id deep links can 404 in some sessions).
    let opened: any = null;
    if (taskId && !/^https?:\/\//i.test(input.assetUrl)) {
      opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId);
    } else {
      await safeNavigate(nav.windowId, input.assetUrl, 'Open Meshy asset (navigate)');
      await sleep(Math.min(Math.max(200, input.waitMs), 2000));

      const bad =
        (await pageLooksNotFound(nav.windowId).catch(() => false)) ||
        !(await pageLooksNonEmpty(nav.windowId).catch(() => true));
      if (bad && taskId) {
        opened = await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId);
      } else {
        opened = { opened: true, url: await getCurrentUrl(nav.windowId) };
      }
    }

    const info = await getPageInfo(nav.windowId, 'Meshy asset page info');
    finalUrl = info.url || opened?.url || finalUrl;
    finalTitle = info.title || finalTitle;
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

    const baselineLibraryUrls = await getLibraryAssetUrls(input, nav.windowId).catch(() => []);
    await ensureTextTo3dPage(input, nav.windowId);
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);
    const submit = await fillPromptAndSubmit(nav.windowId, input.prompt);
    let createdUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (createdUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        60000,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) createdUrl = newLink;
    }
    if (
      input.waitForResult &&
      (!createdUrl || createdUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(createdUrl))
    ) {
      const fromLibrary = await waitForNewLibraryAssetUrl(
        input,
        nav.windowId,
        baselineLibraryUrls,
        3 * 60 * 1000,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary) createdUrl = fromLibrary;
    }
    createdUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), createdUrl) || createdUrl;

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

    // Download/export links can be slow to appear and are not required to return createdUrl.
    // Only block on link discovery when the caller actually requested a download.
    let links: any = null;
    if (input.downloadResult) {
      if (input.waitForResult) {
        links = await waitForLinks(nav.windowId, input.maxWaitMs, input.pollIntervalMs);
      } else {
        links = await extractDownloadLinks(nav.windowId);
      }
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    let downloaded: any = null;
    if (input.downloadResult && links && Array.isArray(links.links) && links.links.length > 0) {
      const pick = pickLinkByFormat(links.links, input.format);
      if (pick?.url) {
        const extGuess =
          (pick.url.toLowerCase().match(/\\.(glb|fbx|obj|usdz)(\\?|#|$)/i)?.[1] as
            | string
            | undefined) || (input.format !== 'any' ? input.format : 'glb');
        const fileName = `meshy-model-${Date.now()}.${extGuess}`;
        const filePath = await downloadUrlToSessionFile(nav.windowId, pick.url, fileName);
        downloaded = { url: pick.url, filePath, fileName };
      }
    }

    const info = await getPageInfo(nav.windowId, 'Meshy text-to-3d page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = { submit, links, downloaded, createdUrl };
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

    const baselineLibraryUrls = await getLibraryAssetUrls(input, nav.windowId).catch(() => []);
    // Navigate to the Image-to-3D UI first (discover/community pages won't have upload controls).
    await ensureImageTo3dPage(input, nav.windowId);
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);

    // If the user passed a URL, download it into the session folder so we can upload it.
    const localImagePath = input.imageFilePath
      ? path.resolve(input.imageFilePath)
      : await resolveToLocalPath(nav.windowId, input.imageUrl!, 'source');
    if (!fs.existsSync(localImagePath)) {
      throw new Error(`imageFilePath does not exist: ${localImagePath}`);
    }

    // Find a file input and upload.
    const fileInput = await tagAndFindFileInputs(nav.windowId, 'source');
    if (!fileInput.selector) {
      throw new Error(
        'Could not find an <input type="file"> on the Meshy page to upload the source image.'
      );
    }
    const selectResult = await uploadFileToInput(
      nav.windowId,
      fileInput.selector,
      localImagePath,
      'Upload source image to Meshy'
    );
    await sleep(600);

    const submit = await fillPromptAndSubmit(nav.windowId, input.prompt);
    let createdUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (createdUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        60000,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) createdUrl = newLink;
    }
    if (
      input.waitForResult &&
      (!createdUrl || createdUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(createdUrl))
    ) {
      const fromLibrary = await waitForNewLibraryAssetUrl(
        input,
        nav.windowId,
        baselineLibraryUrls,
        3 * 60 * 1000,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary) createdUrl = fromLibrary;
    }
    createdUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), createdUrl) || createdUrl;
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
    if (input.downloadResult) {
      if (input.waitForResult) {
        links = await waitForLinks(nav.windowId, input.maxWaitMs, input.pollIntervalMs);
      } else {
        links = await extractDownloadLinks(nav.windowId);
      }
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    let downloaded: any = null;
    if (input.downloadResult && links && Array.isArray(links.links) && links.links.length > 0) {
      const pick = pickLinkByFormat(links.links, input.format);
      if (pick?.url) {
        const extGuess =
          (pick.url.toLowerCase().match(/\.(glb|fbx|obj|usdz)(\\?|#|$)/i)?.[1] as
            | string
            | undefined) || (input.format !== 'any' ? input.format : 'glb');
        const fileName = `meshy-model-${Date.now()}.${extGuess}`;
        const filePath = await downloadUrlToSessionFile(nav.windowId, pick.url, fileName);
        downloaded = { url: pick.url, filePath, fileName };
      }
    }

    const info = await getPageInfo(nav.windowId, 'Meshy create page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = {
      upload: fileInput,
      selectResult,
      submit,
      links,
      downloaded,
      localImagePath,
      createdUrl,
    };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'texture_with_images') {
    // Capture a baseline library snapshot so we can identify the newly-created textured task.
    const baselineLibraryUrls = await getLibraryAssetUrls(input, nav.windowId).catch(() => []);

    const sourceTaskId = extractTaskIdFromAnything(input.assetUrl);
    if (input.assetUrl) {
      if (sourceTaskId && !/^https?:\/\//i.test(input.assetUrl)) {
        await openAssetByTaskIdViaLibrary(input, nav.windowId, sourceTaskId);
      } else {
        await safeNavigate(nav.windowId, input.assetUrl, 'Open Meshy asset (for texturing)');
        await sleep(Math.min(Math.max(200, input.waitMs), 2000));
        const bad = await pageLooksNotFound(nav.windowId).catch(() => false);
        if (bad && sourceTaskId) {
          await openAssetByTaskIdViaLibrary(input, nav.windowId, sourceTaskId);
        }
      }
    }

    // Meshy "AI Texturing" is often a separate workspace tool (e.g. #genMode-upload).
    // If we don't see any upload UI on the asset page, switch to the texturing tool and try to
    // select the asset by taskId.
    const preProbe = await tagAndFindFileInputs(nav.windowId, 'texture').catch(() => ({
      selector: null,
    }));
    if (!(preProbe as any)?.selector) {
      await ensureTexturingPage(input, nav.windowId);
      if (sourceTaskId) {
        await clickAssetByTaskId(nav.windowId, sourceTaskId).catch(() => null);
        await sleep(900);
      }
    }

    // Some Meshy texture workflows create a new task page after submit.
    const baselineUrl = await getCurrentUrl(nav.windowId);
    const baselineLinks = await getAssetLikeLinks(nav.windowId).catch(() => []);

    const urls = Array.isArray(input.textureImageUrls) ? input.textureImageUrls : [];
    const paths = Array.isArray(input.textureImageFilePaths) ? input.textureImageFilePaths : [];
    if (urls.length === 0 && paths.length === 0 && !input.prompt) {
      throw new Error(
        'texture_with_images requires textureImageFilePaths/textureImageUrls or prompt.'
      );
    }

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
      let inputEl = await tagAndFindFileInputs(nav.windowId, 'texture');
      if (!inputEl.selector) {
        await clickTextureUi(nav.windowId).catch(() => null);
        await sleep(750);
        inputEl = await tagAndFindFileInputs(nav.windowId, 'texture');
      }
      if (!inputEl.selector) {
        // Meshy frequently changes its texturing UI. Some flows may be prompt-only and not expose a file input.
        // Proceed with prompt-only texturing instead of hard-failing so the user still gets a textured result.
        uploadResult = {
          inputEl,
          uploaded: null,
          error: 'texture_file_input_not_found',
        };
      } else {
        const selectResult = await uploadFileToInput(
          nav.windowId,
          inputEl.selector,
          localPaths[0]!,
          'Upload texture/style image to Meshy'
        );
        uploadResult = { inputEl, selectResult, uploaded: localPaths[0] };
        await sleep(600);
      }
    }

    const submit = await fillPromptAndSubmit(nav.windowId, input.prompt);
    await sleep(500);

    let createdUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (createdUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        60000,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) createdUrl = newLink;
    }
    // Texturing often does NOT navigate to a task page; the result appears in "My Assets".
    // Always do a short library-delta lookup to return a task URL, even when waitForResult=false.
    if (!createdUrl || createdUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(createdUrl)) {
      const timeoutMs = input.waitForResult ? 3 * 60 * 1000 : Math.min(60_000, input.maxWaitMs);
      const fromLibrary = await waitForNewLibraryAssetUrl(
        input,
        nav.windowId,
        baselineLibraryUrls,
        timeoutMs,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary) createdUrl = fromLibrary;
    }
    createdUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), createdUrl) || createdUrl;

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
    if (input.downloadResult) {
      if (input.waitForResult) {
        links = await waitForLinks(nav.windowId, input.maxWaitMs, input.pollIntervalMs);
      } else {
        links = await extractDownloadLinks(nav.windowId);
      }
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    let downloaded: any = null;
    if (input.downloadResult && links && Array.isArray(links.links) && links.links.length > 0) {
      const pick = pickLinkByFormat(links.links, input.format);
      if (pick?.url) {
        const extGuess =
          (pick.url.toLowerCase().match(/\.(glb|fbx|obj|usdz)(\\?|#|$)/i)?.[1] as
            | string
            | undefined) || (input.format !== 'any' ? input.format : 'glb');
        const fileName = `meshy-model-${Date.now()}.${extGuess}`;
        const filePath = await downloadUrlToSessionFile(nav.windowId, pick.url, fileName);
        downloaded = { url: pick.url, filePath, fileName };
      }
    }

    const info = await getPageInfo(nav.windowId, 'Meshy texture page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = { uploadResult, submit, links, downloaded, localPaths, createdUrl };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'download_asset') {
    const taskId = extractTaskIdFromAnything(input.assetUrl);
    if (input.assetUrl) {
      if (taskId && !/^https?:\/\//i.test(input.assetUrl)) {
        await openAssetByTaskIdViaLibrary(input, nav.windowId, taskId);
      } else {
        await safeNavigate(nav.windowId, input.assetUrl, 'Open Meshy asset for download');
        await sleep(Math.min(Math.max(200, input.waitMs), 2000));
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

    let links = await extractDownloadLinks(nav.windowId);
    if (!Array.isArray((links as any)?.links) || (links as any).links.length === 0) {
      await revealDownloadUi(nav.windowId).catch(() => null);
      await sleep(450);
      await clickExportFormat(nav.windowId, input.format).catch(() => null);
      await sleep(650);
      await clickPrimaryDownload(nav.windowId).catch(() => null);
      await sleep(900);
      links = await extractDownloadLinks(nav.windowId);
    }
    const list = Array.isArray(links?.links)
      ? (links.links as Array<{ url: string; text?: string | null }>)
      : [];

    let picked = list.length > 0 ? pickLinkByFormat(list, input.format) : null;
    let pickedUrl = picked?.url || null;
    if (!pickedUrl) {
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
      const fromTabs =
        tabCandidates.length > 0 ? pickLinkByFormat(tabCandidates, input.format) : null;
      if (fromTabs?.url) {
        pickedUrl = fromTabs.url;
        picked = { url: pickedUrl, text: 'tab_or_nav' };
        links = { ...(links as any), tabsAfter, tabsBefore };
      }
    }
    if (!pickedUrl) {
      const recorded = await readDownloadNetworkRecorder(nav.windowId).catch(() => null);
      const recordedUrls = Array.isArray((recorded as any)?.urls)
        ? ((recorded as any).urls as any[]).map(e => ({
            url: String(e.url || ''),
            text: (e.kind || null) as any,
          }))
        : [];
      const fromRecorder =
        recordedUrls.length > 0 ? pickLinkByFormat(recordedUrls, input.format) : null;
      if (fromRecorder?.url) {
        pickedUrl = fromRecorder.url;
        picked = { url: pickedUrl, text: 'recorder' };
        links = { ...(links as any), recorder: recorded };
      } else {
        const recent = await getRecentDownloadCandidates(nav.windowId).catch(() => null);
        const recentList = Array.isArray((recent as any)?.urls)
          ? ((recent as any).urls as string[]).map(u => ({ url: u, text: null }))
          : [];
        const fromPerf = recentList.length > 0 ? pickLinkByFormat(recentList, input.format) : null;
        if (fromPerf?.url) {
          pickedUrl = fromPerf.url;
          picked = { url: pickedUrl, text: 'performance' };
          links = { ...(links as any), performance: recent, recorder: recorded };
        } else {
          links = { ...(links as any), recorder: recorded, performance: recent };
        }
      }
    }

    if (!pickedUrl) {
      throw new Error('Could not find any download links on the Meshy page.');
    }

    const extGuess =
      (pickedUrl.toLowerCase().match(/\\.(glb|fbx|obj|usdz)(\\?|#|$)/i)?.[1] as
        | string
        | undefined) || (input.format !== 'any' ? input.format : 'glb');
    const fileName = `meshy-asset-${Date.now()}.${extGuess}`;
    const filePath = await downloadUrlToSessionFile(nav.windowId, pickedUrl, fileName);
    data = { links, picked, downloaded: { filePath, fileName, url: pickedUrl } };

    const info = await getPageInfo(nav.windowId, 'Meshy download page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = { ...(data || {}), taskId };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  } else if (input.action === 'rig_humanoid') {
    // Capture a baseline library snapshot so we can identify the newly-created rigging task.
    const baselineLibraryUrls = await getLibraryAssetUrls(input, nav.windowId).catch(() => []);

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

    // Try a few passes: open rig UI, then confirm/start.
    const clicks: any[] = [];
    for (let i = 0; i < 3; i += 1) {
      const rig = await clickRigUi(nav.windowId).catch(() => null);
      if (rig) clicks.push({ step: 'open_rig_ui', ...rig });
      await sleep(650);
      const confirm = await clickRigConfirm(nav.windowId).catch(() => null);
      if (confirm) clicks.push({ step: 'confirm', ...confirm });
      await sleep(950);
    }

    let riggedUrl = await waitForUrlChange(nav.windowId, baselineUrl, 10000);
    if (riggedUrl === baselineUrl) {
      const newLink = await waitForNewAssetLink(
        nav.windowId,
        baselineLinks,
        60000,
        Math.max(500, input.pollIntervalMs)
      );
      if (newLink) riggedUrl = newLink;
    }
    if (
      input.waitForResult &&
      (!riggedUrl || riggedUrl === baselineUrl || !/\/task\/|\/tasks\//i.test(riggedUrl))
    ) {
      const fromLibrary = await waitForNewLibraryAssetUrl(
        input,
        nav.windowId,
        baselineLibraryUrls,
        3 * 60 * 1000,
        input.pollIntervalMs
      ).catch(() => undefined);
      if (fromLibrary) riggedUrl = fromLibrary;
    }
    riggedUrl = normalizeToMeshyTaskUrl(getOrigin(nav.url), riggedUrl) || riggedUrl;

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

    // Export/download links are optional; only block when caller wants to download.
    let links: any = null;
    if (input.downloadResult) {
      if (input.waitForResult) {
        links = await waitForLinks(nav.windowId, input.maxWaitMs, input.pollIntervalMs);
      } else {
        links = await extractDownloadLinks(nav.windowId);
      }
    } else {
      links = await extractDownloadLinks(nav.windowId).catch(() => null);
    }

    const info = await getPageInfo(nav.windowId, 'Meshy rig page info');
    finalUrl = info.url || finalUrl;
    finalTitle = info.title || finalTitle;
    data = { clicks, links, riggedUrl };
    await closeExtraMeshyTabs(nav.windowId, finalUrl).catch(() => null);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Meshy view') : undefined;

  const output: MeshyWebToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    assetUrl: input.assetUrl,
    url: finalUrl,
    title: finalTitle,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data,
  };

  console.log(JSON.stringify(output, null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_meshy_ai] Failed:', error);
  const output: MeshyWebToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(output, null, 2));
  // IMPORTANT: Always exit 0 so p1_custom returns stdout (the JSON error payload) to callers.
  // Non-zero exit codes often get collapsed into a generic "Command failed: node main.js ..." error.
  process.exit(0);
});
