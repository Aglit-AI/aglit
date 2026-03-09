#!/usr/bin/env -S npx ts-node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SunoToolInput, SunoToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import {
  runTool,
  sleep,
  unwrapToolResult,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
} from './shared/runtime';

type SunoAction =
  | SunoToolInput['action']
  | 'search_songs'
  | 'google_login_assist'
  | 'list_google_accounts';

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

const BASE_URL = 'https://suno.com';
const DEFAULT_WAIT_MS = 1200;
const NAVIGATION_TIMEOUT_MS = 8000;
// Keep tool calls bounded but generous: web UIs and extension bridges can be slow.
const NAVIGATION_TOOL_TIMEOUT_MS = 60000;
const trackedTabIdsByWindowId = new Map<string, number>();

type BrowserTabSummary = {
  url?: string;
  title?: string;
  active?: boolean;
  tabId?: number;
  index?: number;
};

// select_file can be implemented via browser-extension native messaging, which may have small message limits.
// Keep uploaded audio small by re-encoding when necessary.
const MAX_SAFE_AUDIO_UPLOAD_BYTES = 600 * 1024;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const rememberTrackedTabId = (windowId: string, tabId?: number): number | undefined => {
  if (typeof tabId === 'number' && Number.isFinite(tabId)) {
    trackedTabIdsByWindowId.set(windowId, tabId);
    return tabId;
  }
  return trackedTabIdsByWindowId.get(windowId);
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

const extractToolTextPayload = (value: unknown): string | null => {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const record = value as any;
    if (typeof record.text === 'string' && record.text.trim()) return record.text;
    if (typeof record.content === 'string' && record.content.trim()) return record.content;
    const content = record.content;
    if (Array.isArray(content)) {
      const textParts = content
        .map(entry => (entry && typeof entry === 'object' ? (entry as any).text : null))
        .filter((text): text is string => typeof text === 'string' && text.trim().length > 0);
      if (textParts.length > 0) return textParts.join('\n');
    }
    if (typeof record.stdout === 'string' && record.stdout.trim()) return record.stdout;
    if (typeof record.stderr === 'string' && record.stderr.trim()) return record.stderr;
  }
  return null;
};

const isTimeoutError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return normalized.includes('timed out') || normalized.includes('timeout');
};

type NormalizedInput = SunoToolInput & {
  action: SunoAction;
  waitMs: number;
  returnView: boolean;
  downloadFileName?: string;
  audioPath?: string;
  maxWaitMs?: number;
  maxResults?: number;
  query?: string;
  continueUrl?: string;
  forceRelogin: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'generate_song') as SunoAction;
  const allowed: SunoAction[] = [
    'open',
    'generate_song',
    'generate_from_audio',
    'extend_song',
    'remix_song',
    'edit_song',
    'list_songs',
    'search_songs',
    'play_song',
    'download_audio',
    'google_login_assist',
    'list_google_accounts',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    audioPath: parseString((raw as any).audioPath),
    prompt: parseString(raw.prompt),
    lyrics: parseString(raw.lyrics),
    style: parseString(raw.style),
    title: parseString(raw.title),
    query: parseString((raw as any).query),
    instrumental: parseBoolean(raw.instrumental),
    songUrl: parseString(raw.songUrl),
    songId: parseString(raw.songId),
    continueUrl: parseString((raw as any).continueUrl),
    forceRelogin: parseBoolean((raw as any).forceRelogin) ?? false,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as SunoToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    downloadFileName: parseString(raw.downloadFileName),
    maxWaitMs: (() => {
      const v = parseNumber((raw as any).maxWaitMs);
      if (v === undefined) return undefined;
      return Math.max(1000, Math.min(240000, Math.floor(v)));
    })(),
    maxResults: (() => {
      const v = parseNumber((raw as any).maxResults);
      if (v === undefined) return undefined;
      return Math.max(1, Math.min(25, Math.floor(v)));
    })(),
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string,
  allowTimeout: boolean
): Promise<NavigationResult> => {
  const trackedTarget =
    input.windowId && trackedTabIdsByWindowId.has(input.windowId)
      ? buildBrowserTargetArgs(input.windowId)
      : input.windowId
        ? { windowId: input.windowId }
        : {};
  let navResponse: unknown;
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
        ...trackedTarget,
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason,
      timeoutMs: 90000,
    });
  } catch (error) {
    if (allowTimeout && isTimeoutError(error)) {
      return {
        windowId: input.windowId || 'pending',
        url,
      };
    }
    throw error;
  }

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }
  const tabs = await listBrowserTabs(windowId);
  const trackedTab = selectTrackedTab(tabs, parseString(navResult.url) || url, {
    preferNewestMatch: !Object.keys(trackedTarget).length,
  });
  const tabId = rememberTrackedTabId(windowId, trackedTab?.tabId);

  let resolvedUrl = navResult.url || url;
  let resolvedTitle = navResult.title;
  const pageInfo = await getPageInfo(windowId, 'Check Suno navigation');
  if (pageInfo.url) {
    resolvedUrl = pageInfo.url;
  }
  if (pageInfo.title) {
    resolvedTitle = pageInfo.title;
  }

  if (!resolvedUrl.startsWith(BASE_URL)) {
    const retryResponse = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        url,
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
        background: true,
        active: false,
        ...buildBrowserTargetArgs(windowId),
        ...(input.browserType ? { browserType: input.browserType } : {}),
        ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
      },
      reason: 'Retry Suno navigation',
    });
    const retryResult = unwrapToolResult(retryResponse) || {};
    resolvedUrl = retryResult.url || resolvedUrl;
    resolvedTitle = retryResult.title || resolvedTitle;
    const retryInfo = await getPageInfo(windowId, 'Confirm Suno navigation');
    if (retryInfo.url) {
      resolvedUrl = retryInfo.url;
    }
    if (retryInfo.title) {
      resolvedTitle = retryInfo.title;
    }
  }

  return {
    windowId,
    ...(typeof tabId === 'number' ? { tabId } : {}),
    appId: navResult.appId,
    url: resolvedUrl,
    title: resolvedTitle,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      ...buildBrowserTargetArgs(windowId),
      // Keep per-script timeouts bounded; callers can always retry.
      timeout: 20000,
      code,
    },
    reason,
    // Hard cap the tool call as well (covers transport / extension stalls).
    timeoutMs: 60000,
  });
  const result = unwrapToolResult(response);
  // Prefer returnValue when present (extension mode), fall back to structured result.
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
  return (result as any)?.result ?? result;
};

const hasCommand = (command: string): boolean => {
  try {
    const probe = process.platform === 'win32' ? `where ${command}` : `command -v ${command}`;
    const res = spawnSync(
      process.platform === 'win32' ? 'cmd' : 'sh',
      [process.platform === 'win32' ? '/c' : '-lc', probe],
      { stdio: 'ignore' }
    );
    return res.status === 0;
  } catch {
    return false;
  }
};

const maybeCompressAudioForUpload = (
  inputPath: string
): { path: string; changed: boolean; note?: string } => {
  try {
    const resolved = path.resolve(inputPath);
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { path: resolved, changed: false };
    if (stat.size <= MAX_SAFE_AUDIO_UPLOAD_BYTES) return { path: resolved, changed: false };

    if (!hasCommand('ffmpeg')) {
      return {
        path: resolved,
        changed: false,
        note:
          `audioPath is ${Math.round(stat.size / 1024)}KB (> ${Math.round(MAX_SAFE_AUDIO_UPLOAD_BYTES / 1024)}KB), ` +
          'but ffmpeg is not available to compress it. Upload may fail.',
      };
    }

    const outPath = path.join(os.tmpdir(), `aglit-suno-upload-${Date.now()}.mp3`);
    const args = ['-y', '-i', resolved, '-vn', '-ac', '1', '-ar', '44100', '-b:a', '96k', outPath];
    const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
    if (res.status !== 0) {
      return {
        path: resolved,
        changed: false,
        note:
          `ffmpeg failed to compress audio for upload (exit ${res.status}). ` +
          `stderr: ${(res.stderr || '').slice(0, 200)}`,
      };
    }
    const outStat = fs.statSync(outPath);
    if (outStat.isFile() && outStat.size > 0) {
      return {
        path: outPath,
        changed: true,
        note:
          `Compressed upload audio from ${Math.round(stat.size / 1024)}KB -> ${Math.round(outStat.size / 1024)}KB ` +
          '(mp3 @ 96kbps).',
      };
    }
  } catch {
    // best-effort
  }
  return { path: inputPath, changed: false };
};

const runBrowserScriptFull = async (
  windowId: string,
  params: { code: string; downloadFileName?: string; timeoutMs?: number },
  reason: string
) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      ...buildBrowserTargetArgs(windowId),
      code: params.code,
      auto_download_data_url: true,
      ...(params.downloadFileName ? { download_file_name: params.downloadFileName } : {}),
    },
    reason,
    timeoutMs: params.timeoutMs ?? 120000,
  });
  return unwrapToolResult(response) || {};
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
      reason: 'List browser tabs for Suno login assist',
      timeoutMs: 60000,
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
    reason: 'Suno login assist: switch back to provider tab',
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
      },
      reason,
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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

  const result = await runBrowserScript(windowId, script, 'Suno login assist: read login surface');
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
): Promise<boolean> => {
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
    return false;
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
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    });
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
  const candidates = Array.from(document.querySelectorAll('a,button,input,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
  const pick = candidates.find((el) => {
    const combined = combinedFor(el);
    if (kind === 'login') {
      return combined.includes('log in') || combined.includes('login') || combined.includes('sign in');
    }
    if (kind === 'signout') {
      return combined.includes('sign out') || combined.includes('log out') || combined.includes('logout');
    }
    return (
      combined.includes(provider) &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
  });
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

  const result = await runBrowserScript(windowId, script, 'Suno login assist: DOM click fallback');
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
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(async () => {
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
    return (
      combined === 'log in' ||
      combined === 'login' ||
      combined === 'sign in' ||
      combined.includes(' log in') ||
      combined.includes(' login') ||
      combined.includes(' sign in')
    );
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
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = await readLoginSurfaceState(windowId).catch(() => ({
      loginButtonVisible: true,
      providerButtonVisible: false,
      googleButtonVisible: false,
      chooserVisible: false,
    }));
    const result = await runBrowserScript(windowId, script, 'Suno login assist: click sign in');
    if (result && typeof result === 'object') {
      const label = parseString((result as any).label) || null;
      const nativeClicked = await performViewportClick(
        windowId,
        result as Record<string, unknown>,
        'Suno login assist: native click sign in'
      );
      if (nativeClicked) {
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

      await runTool({
        toolName: 'p1_browser',
        args: {
          action: 'navigate',
          ...buildBrowserTargetArgs(windowId),
          url: `${BASE_URL}/sign-in?redirect_url=${encodeURIComponent(`${BASE_URL}/create`)}`,
          timeout_ms: NAVIGATION_TIMEOUT_MS,
          openInBackground: true,
          background: true,
          active: false,
        },
        reason: 'Suno login assist: direct sign-in route fallback',
        timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
      }).catch(() => null);
      await sleep(1200);
      const afterNavigate = await readLoginSurfaceState(windowId).catch(() => before);
      if (loginSurfaceProgressed(before, afterNavigate)) {
        return { clicked: true, label: domClicked.label || label || 'Sign In' };
      }

      if ((result as any).found === true) {
        return { clicked: nativeClicked || domClicked.clicked, label: domClicked.label || label };
      }
    }
    await sleep(700);
  }
  return { clicked: false };
};

const clickContinueWithProvider = async (
  windowId: string,
  provider: 'google' | 'apple' | 'facebook'
): Promise<{ clicked: boolean; label?: string | null }> => {
  const script = `(() => {
  const provider = ${JSON.stringify('__PROVIDER__')}.toLowerCase();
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
    return (
      combined.includes(provider) &&
      (combined.includes('continue') || combined.includes('sign in') || combined.includes('login') || combined.includes('log in'))
    );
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
})()`.replace('__PROVIDER__', provider);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const before = await readLoginSurfaceState(windowId).catch(() => ({
      loginButtonVisible: false,
      providerButtonVisible: true,
      googleButtonVisible: provider === 'google',
      chooserVisible: false,
    }));
    const result = await runBrowserScript(
      windowId,
      script,
      `Suno login assist: click continue with ${provider}`
    );
    if (result && typeof result === 'object') {
      const label = parseString((result as any).label) || null;
      const nativeClicked = await performViewportClick(
        windowId,
        result as Record<string, unknown>,
        `Suno login assist: native click continue with ${provider}`
      );
      if (nativeClicked) {
        await sleep(1200);
        const afterNative = await readLoginSurfaceState(windowId).catch(() => before);
        if (
          loginSurfaceProgressed(before, afterNative, {
            requireGoogleChooser: provider === 'google',
          })
        ) {
          return { clicked: true, label };
        }
      }

      const domClicked = await dispatchDomClick(windowId, 'provider', provider);
      if (domClicked.clicked) {
        await sleep(1200);
        const afterDom = await readLoginSurfaceState(windowId).catch(() => before);
        if (
          loginSurfaceProgressed(before, afterDom, {
            requireGoogleChooser: provider === 'google',
          })
        ) {
          return { clicked: true, label: domClicked.label || label };
        }
      }

      if ((result as any).found === true) {
        return { clicked: nativeClicked || domClicked.clicked, label: domClicked.label || label };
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
  const result = await runBrowserScript(windowId, script, 'Suno login assist: click sign out');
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
          reason: 'Suno login assist: native click sign out',
          timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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
const checkSunoLoginState = async (
  windowId: string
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
  const result = await runBrowserScript(windowId, script, 'Suno login assist: check login state');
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
    'Suno login assist: list Google accounts'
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
          reason: 'Suno login assist: select Google account',
          timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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

  const accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: true }).catch(
    () => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    })
  );
  let pageInfo = await getPageInfo(windowId, 'Suno login assist page info');
  if (accountPick.selected) {
    selectedProvider = 'google';
    await sleep(900);
    pageInfo = await getPageInfo(windowId, 'Suno login assist page info after selection');
    if (
      /google\./i.test(pageInfo.url || '') &&
      !matchesContinueUrlHost(pageInfo.url, continueUrl) &&
      (await switchBackToContinueTab(windowId, continueUrl))
    ) {
      pageInfo = await getPageInfo(windowId, 'Suno login assist page info after tab return');
    }
    if (
      /google\./i.test(pageInfo.url || '') &&
      !matchesContinueUrlHost(pageInfo.url, continueUrl)
    ) {
      await navigateBackToContinueUrl(
        windowId,
        continueUrl,
        'Suno login assist: return to provider after Google account selection'
      );
      pageInfo = await getPageInfo(windowId, 'Suno login assist page info after provider return');
    }
  }

  const loginState: { loggedOut: boolean; reason?: string } = await checkSunoLoginState(
    windowId
  ).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));
  const needsUserAction =
    loginState.loggedOut ||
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
    loggedOut: String(loginState.loggedOut),
    loginReason: loginState.reason || '',
    chooserVisible: String(accountPick.chooserVisible),
    googleAccountCount: String(accountPick.accountCount),
    googleAccounts: JSON.stringify(accountPick.accounts),
    selectedGoogleAccount: accountPick.selectedEmail || '',
    selectedGoogleAccountClicked: String(accountPick.selected),
    needsUserAction: String(needsUserAction),
  };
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
      timeout_ms: NAVIGATION_TIMEOUT_MS,
      openInBackground: true,
    },
    reason: 'Suno login assist: open Google Account Chooser for account listing',
    timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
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
  let pageInfo = await getPageInfo(windowId, 'Suno account listing page info');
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
        timeout_ms: NAVIGATION_TIMEOUT_MS,
        openInBackground: true,
      },
      reason: 'Suno account listing: recover Google AccountChooser from bad request',
      timeoutMs: NAVIGATION_TOOL_TIMEOUT_MS,
    }).catch(() => null);
    await sleep(700);
    accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: false }).catch(() => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    }));
    pageInfo = await getPageInfo(windowId, 'Suno account listing page info after recovery');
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

const buildSongUrl = (input: NormalizedInput): string | null => {
  if (input.songUrl) return input.songUrl;
  if (input.songId) {
    return `${BASE_URL}/song/${input.songId}`;
  }
  return null;
};

const parseSongIdFromUrl = (url: string | undefined): string | undefined => {
  if (!url) return undefined;
  const match = url.match(/\/(?:song|tracks)\/([a-zA-Z0-9_-]+)/);
  return match?.[1];
};

const normalizeButtonLabel = (value: string | undefined): string =>
  (value || '').trim().replace(/\s+/g, ' ').toLowerCase();

const isWorkspaceManagementButtonLabel = (value: string | undefined): boolean => {
  const label = normalizeButtonLabel(value);
  if (!label) return false;
  return (
    label.includes('workspace') ||
    label.includes('project') ||
    label.includes('library') ||
    label.includes('folder')
  );
};

const normalizeComparisonText = (value: string | undefined): string =>
  (value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const getComparisonTokens = (value: string | undefined): string[] =>
  normalizeComparisonText(value)
    .split(' ')
    .filter(token => token.length >= 3);

const titlesRoughlyMatch = (expected: string | undefined, actual: string | undefined): boolean => {
  const expectedTokens = getComparisonTokens(expected);
  if (expectedTokens.length === 0) return true;
  const actualNormalized = normalizeComparisonText(actual);
  if (!actualNormalized) return false;
  const matchedTokenCount = expectedTokens.filter(token => actualNormalized.includes(token)).length;
  return matchedTokenCount >= Math.min(2, expectedTokens.length);
};

const getMissingSongFormFields = (
  input: NormalizedInput,
  submitResult: Record<string, unknown> | undefined
): string[] => {
  if (!submitResult) return [];
  const missing: string[] = [];
  if (input.prompt && submitResult.promptSet !== true) missing.push('prompt');
  if (input.lyrics && submitResult.lyricsSet !== true) missing.push('lyrics');
  const styleHandled =
    submitResult.styleSet === true || submitResult.styleInjectedIntoPrompt === true;
  const titleHandled =
    submitResult.titleSet === true || submitResult.titleInjectedIntoPrompt === true;
  if (input.style && !styleHandled) missing.push('style');
  if (input.title && !titleHandled) missing.push('title');
  return missing;
};

const validateSongSubmitAttempt = (
  input: NormalizedInput,
  action: 'generate_song' | 'generate_from_audio',
  submitAttempt: { lastResult?: unknown; waitedMs: number }
) => {
  const submitResult =
    submitAttempt.lastResult && typeof submitAttempt.lastResult === 'object'
      ? (submitAttempt.lastResult as Record<string, unknown>)
      : undefined;
  const submitLabel = parseString(submitResult?.submitButtonText);
  if (isWorkspaceManagementButtonLabel(submitLabel)) {
    throw new Error(
      `Suno ${action} clicked a workspace-management button instead of the real create button ` +
        `(${JSON.stringify(submitLabel)}). Last form state: ${JSON.stringify(submitResult || {})}`
    );
  }

  const missingFields = getMissingSongFormFields(input, submitResult);
  if (missingFields.length > 0) {
    throw new Error(
      `Suno ${action} did not populate required fields before submit (${missingFields.join(', ')}). ` +
        `Waited ${submitAttempt.waitedMs}ms. Last form state: ${JSON.stringify(submitResult || {})}`
    );
  }
};

const verifyGeneratedSongResult = async (
  windowId: string,
  input: NormalizedInput,
  resultSongUrl: string,
  expectTitleMatch: boolean
): Promise<{ songTitle?: string; albumArtUrl?: string }> => {
  const resultNav = await navigateTo(
    resultSongUrl,
    { ...input, windowId },
    'Open generated Suno song result',
    false
  );
  const metadata: { songTitle?: string; albumArtUrl?: string } = await getCurrentSongMetadata(
    resultNav.windowId
  ).catch(() => ({}));
  if (
    expectTitleMatch &&
    input.title &&
    metadata.songTitle &&
    !titlesRoughlyMatch(input.title, metadata.songTitle)
  ) {
    throw new Error(
      `Suno surfaced a song result that does not match the requested title. ` +
        `Expected something close to ${JSON.stringify(input.title)} but got ${JSON.stringify(metadata.songTitle)} at ${resultSongUrl}. ` +
        `Treat this as a stale workspace song, not a successful new generation.`
    );
  }
  return metadata;
};

const collectVisibleSongIds = async (windowId: string): Promise<Set<string>> => {
  const script = `(() => {
  const abs = (href) => {
    if (!href) return '';
    try { return new URL(href, location.href).toString(); } catch { return href; }
  };
  const findWorkspaceRoot = () => {
    const elements = Array.from(document.querySelectorAll('h1,h2,h3,h4,button,span,div,p'));
    for (const el of elements) {
      const text = String(el.textContent || '').trim().toLowerCase();
      if (!text.includes('my workspace')) continue;
      const section =
        el.closest('section, main, article, [role="main"], [data-testid], [class*="workspace" i]') ||
        el.parentElement ||
        null;
      if (section) return section;
    }
    return null;
  };
  const ids = new Set();
  const push = (href) => {
    const resolved = abs(href);
    const match = resolved.match(/\\/(?:song|tracks)\\/([a-zA-Z0-9_-]+)/);
    if (match && match[1]) ids.add(match[1]);
  };
  const collectFromRoot = (root) => {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const anchors = Array.from(root.querySelectorAll('a[href*="/song/"], a[href*="/tracks/"]'));
    for (const anchor of anchors) {
      const rawHref = anchor.getAttribute('href') || '';
      push(rawHref || (anchor.href || ''));
    }
  };
  push(location.href || '');
  collectFromRoot(findWorkspaceRoot());
  collectFromRoot(document);
  return { ids: Array.from(ids) };
})()`;

  try {
    const result = await runBrowserScript(windowId, script, 'Collect visible Suno song IDs');
    const values: unknown[] = Array.isArray((result as any)?.ids) ? (result as any).ids : [];
    const ids = values
      .map((value: unknown) => parseString(value))
      .filter((value): value is string => Boolean(value));
    return new Set(ids);
  } catch {
    return new Set<string>();
  }
};

const clickSongAction = async (windowId: string, action: SunoAction) => {
  const patterns =
    action === 'extend_song'
      ? ['extend']
      : action === 'remix_song'
        ? ['remix']
        : ['edit', 'remix', 'extend'];

  const script = `(() => {
  const patterns = ${JSON.stringify(patterns)};
  const candidates = Array.from(document.querySelectorAll('button, a, [role="button"], [role="link"]'));

  const normalize = (s) => (s || '').trim().toLowerCase();
  const matches = (s) => {
    const t = normalize(s);
    return patterns.some(p => t.includes(p));
  };

  for (const el of candidates) {
    const text = normalize(el.textContent);
    const aria = normalize(el.getAttribute && el.getAttribute('aria-label'));
    if (!matches(text) && !matches(aria)) continue;
    const disabled = (el instanceof HTMLButtonElement && el.disabled) || el.getAttribute?.('aria-disabled') === 'true';
    if (disabled) continue;
    el.click();
    return { clicked: true, patterns, text: text.slice(0, 80) || null, aria: aria.slice(0, 80) || null };
  }

  return { clicked: false, patterns };
})()`;

  return runBrowserScript(windowId, script, 'Click Suno song action button');
};

const fillAndSubmitSongForm = async (windowId: string, input: NormalizedInput) => {
  const script = `(async () => {
  const result = {
    advancedModeEnabled: false,
    lyricsModeOpened: false,
    promptSet: false,
    lyricsSet: false,
    styleSet: false,
    titleSet: false,
    styleInjectedIntoPrompt: false,
    titleInjectedIntoPrompt: false,
    instrumentalToggled: false,
    submitted: false,
    submitCandidateCount: 0,
    submitButtonText: null,
    submitButtonDisabled: null,
    submitButtonAriaDisabled: null,
    submitCandidateLabels: [],
    rejectedSubmitCandidateLabels: [],
    promptFieldLabel: null,
    lyricsFieldLabel: null,
    styleFieldLabel: null,
    titleFieldLabel: null
  };

  const collectRoots = (startNode = document) => {
    const roots = [startNode];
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

  const lower = (value) => String(value || '').trim().toLowerCase();
  const compact = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
  const unique = (items) => Array.from(new Set(items.filter(Boolean)));

  const getElementText = (el) => compact(
    [
      el?.textContent,
      el?.getAttribute?.('aria-label'),
      el?.getAttribute?.('title'),
      el?.getAttribute?.('placeholder'),
      el?.getAttribute?.('name'),
      el?.getAttribute?.('id'),
      el?.getAttribute?.('data-testid'),
    ].filter(Boolean).join(' ')
  );

  const getNearbyText = (el) => {
    if (!el) return '';
    const pieces = [];
    const push = (value) => {
      const text = compact(value);
      if (text) pieces.push(text);
    };
    const pushNodeText = (node) => {
      if (!node) return;
      push(node.textContent || '');
      push(node.getAttribute?.('aria-label'));
      push(node.getAttribute?.('title'));
      push(node.getAttribute?.('data-testid'));
    };
    pushNodeText(el);
    if (el.id) {
      const label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      pushNodeText(label);
    }
    const parent = el.parentElement;
    pushNodeText(parent);
    const container =
      el.closest('label, fieldset, section, article, form, [role="group"], [data-testid], [class]') ||
      parent;
    pushNodeText(container);
    if (container && container !== el) {
      try {
        for (const node of Array.from(container.querySelectorAll('label, legend, h1, h2, h3, h4, span, p')).slice(0, 8)) {
          pushNodeText(node);
        }
      } catch {}
    }
    return unique(pieces).join(' | ');
  };

  const getFieldLabel = (el) => compact([getElementText(el), getNearbyText(el)].filter(Boolean).join(' | '));

  const isVisible = (el) => {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
    if (Number(style.opacity || '1') === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const all = (selector) => {
    const nodes = [];
    for (const root of collectRoots()) {
      try {
        nodes.push(...Array.from(root.querySelectorAll ? root.querySelectorAll(selector) : []));
      } catch {}
    }
    return nodes;
  };

  const allWithin = (rootNode, selector) => {
    const nodes = [];
    for (const root of collectRoots(rootNode || document)) {
      try {
        nodes.push(...Array.from(root.querySelectorAll ? root.querySelectorAll(selector) : []));
      } catch {}
    }
    return nodes;
  };

  const findCreateFormRoot = () => {
    const promptField = all('textarea, [contenteditable="true"], [role="textbox"]').find(el => {
      if (!isVisible(el)) return false;
      const label = lower(getFieldLabel(el));
      return !label.includes('search') && !label.includes('workspace');
    });
    if (promptField) {
      return (
        promptField.closest('section, article, form, main, [role="main"], [data-testid], [class]') ||
        promptField.parentElement ||
        document.body
      );
    }

    const heading = all('h1, h2, h3, h4, span, div, p').find(el => {
      if (!isVisible(el)) return false;
      const text = lower(compact(el.textContent || ''));
      return text.includes('song description');
    });
    if (heading) {
      return (
        heading.closest('section, article, form, main, [role="main"], [data-testid], [class]') ||
        heading.parentElement ||
        document.body
      );
    }

    const controls = all('button, [role="button"], a');
    const preferred = [];
    for (const control of controls) {
      if (!isVisible(control)) continue;
      const label = lower(getFieldLabel(control));
      if (!label) continue;
      if (label.includes('workspace') || label.includes('search') || label.includes('sidebar')) continue;
      const container =
        control.closest('section, article, form, main, [role="main"], [data-testid], [class]') ||
        control.parentElement ||
        document.body;
      if (label === 'create' || label.includes('create song') || label.includes('song description')) {
        preferred.push(container);
      }
    }
    return preferred[0] || document.body;
  };

  const formRoot = findCreateFormRoot();

  const clickMatchingControl = (keywords, excludes = []) => {
    const controls = [
      ...allWithin(formRoot, 'button, [role="button"], [role="tab"], a, label'),
      ...all('button, [role="button"], [role="tab"], a, label'),
    ];
    for (const control of controls) {
      if (!isVisible(control)) continue;
      const label = lower(getFieldLabel(control));
      if (!label) continue;
      if (!keywords.some(keyword => label.includes(keyword))) continue;
      if (excludes.some(keyword => label.includes(keyword))) continue;
      const selected =
        control.getAttribute?.('aria-selected') === 'true' ||
        control.getAttribute?.('aria-pressed') === 'true' ||
        control.getAttribute?.('data-state') === 'active';
      if (!selected) {
        try { control.click(); } catch {}
      }
      return { clicked: true, label };
    }
    return { clicked: false, label: null };
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  const normalizeValue = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const valueLooksApplied = (el, value) => {
    const expected = normalizeValue(value);
    if (!expected) return false;
    const observed = normalizeValue(
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? el.value
        : el?.isContentEditable
          ? el.textContent
          : ''
    );
    if (!observed) return false;
    if (observed === expected) return true;
    if (observed.includes(expected)) return true;
    if (expected.length > 24 && observed.includes(expected.slice(0, 24))) return true;
    return false;
  };

  const setValue = (el, value) => {
    if (!el || typeof value !== 'string' || !value.trim()) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.focus();
      const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
      if (setter) {
        setter.call(el, value);
      } else {
        el.value = value;
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      return valueLooksApplied(el, value);
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true }));
      return valueLooksApplied(el, value);
    }
    return false;
  };

  if (${JSON.stringify(Boolean(input.style || input.title || input.lyrics))}) {
    const advancedMode = clickMatchingControl(
      ['advanced'],
      ['workspace', 'project', 'folder', 'library', 'search']
    );
    result.advancedModeEnabled = advancedMode.clicked || false;
    if (advancedMode.clicked) {
      await sleep(350);
    }
  }
  if (${JSON.stringify(Boolean(input.lyrics))}) {
    const lyricsMode = clickMatchingControl(
      ['lyrics', '+ lyrics', 'lyric'],
      ['workspace', 'project', 'folder', 'library', 'search']
    );
    result.lyricsModeOpened = lyricsMode.clicked || false;
    if (lyricsMode.clicked) {
      await sleep(350);
    }
  }

  const localFieldCandidates = allWithin(
    formRoot,
    'textarea, input[type="text"], input:not([type]), [contenteditable="true"], [role="textbox"]'
  ).filter(el => {
    if (!isVisible(el)) return false;
    const label = lower(getFieldLabel(el));
    if (!label) return true;
    if (label.includes('search')) return false;
    if (label.includes('workspace')) return false;
    if (label.includes('filter')) return false;
    return true;
  });
  const globalFieldCandidates = all(
    'textarea, input[type="text"], input:not([type]), [contenteditable="true"], [role="textbox"]'
  ).filter(el => {
    if (!isVisible(el)) return false;
    const label = lower(getFieldLabel(el));
    if (!label) return true;
    if (label.includes('search')) return false;
    if (label.includes('workspace')) return false;
    if (label.includes('filter')) return false;
    return true;
  });
  const fieldCandidates =
    localFieldCandidates.length > 0
      ? localFieldCandidates
      : globalFieldCandidates;
  const used = new Set();
  const claim = (el) => {
    if (!el) return null;
    if (used.has(el)) return null;
    used.add(el);
    return el;
  };
  const scoreField = (el, keywords, excludes = []) => {
    const label = lower(getFieldLabel(el));
    if (!label) return -1;
    if (excludes.some(keyword => label.includes(keyword))) return -1;
    if (label.includes('search') || label.includes('workspace')) return -1;
    let score = 0;
    for (const keyword of keywords) {
      if (label.includes(keyword)) score += keyword.length >= 6 ? 4 : 3;
    }
    const tag = lower(el.tagName);
    if (tag === 'textarea') score += 1;
    if (el.isContentEditable) score += 1;
    return score;
  };
  const pickField = (keywords, excludes = []) => {
    let best = null;
    let bestScore = -1;
    for (const el of fieldCandidates) {
      if (used.has(el)) continue;
      const score = scoreField(el, keywords, excludes);
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return bestScore > 0 ? claim(best) : null;
  };

  const buildPromptText = () => {
    const parts = [];
    if (${JSON.stringify(input.prompt || '')}) parts.push(${JSON.stringify(input.prompt || '')});
    if (${JSON.stringify(input.style || '')}) {
      parts.push('Style: ' + ${JSON.stringify(input.style || '')});
      result.styleInjectedIntoPrompt = true;
    }
    if (${JSON.stringify(input.title || '')}) {
      parts.push('Working title: ' + ${JSON.stringify(input.title || '')});
      result.titleInjectedIntoPrompt = true;
    }
    return parts.join('\\n');
  };

  const textareaCandidates = fieldCandidates.filter(
    el => el.tagName === 'TEXTAREA' || el.isContentEditable
  );
  const isLyricsLabel = (label) =>
    label.includes('write some lyrics') ||
    label.includes('+ lyrics') ||
    label.includes(' lyrics') ||
    label.startsWith('lyrics') ||
    label.includes('lyric');
  const isPromptLabel = (label) =>
    !isLyricsLabel(label) &&
    (label.includes('song description') ||
      label.includes('describe your song') ||
      label.includes('describe') ||
      label.includes('description') ||
      label.includes('idea') ||
      label.includes('inspiration'));

  const lyricsTarget =
    textareaCandidates.find(el => {
      const label = lower(getFieldLabel(el));
      return isLyricsLabel(label);
    }) ||
    (${JSON.stringify(Boolean(input.lyrics))} ? pickField(['lyrics', 'lyric', 'instrumental'], ['style', 'genre', 'mood', 'tags', 'title', 'description', 'describe']) : null) ||
    textareaCandidates[0] ||
    null;

  const promptTarget = ${JSON.stringify(Boolean(input.prompt))}
    ? (
        textareaCandidates.find(el => {
          if (el === lyricsTarget) return false;
          const label = lower(getFieldLabel(el));
          return isPromptLabel(label);
        }) ||
        pickField(['song description', 'description', 'describe', 'idea', 'inspiration'], ['lyrics', 'lyric', 'style', 'genre', 'mood', 'tags', 'title'])
      )
    : null;
  result.promptFieldLabel = promptTarget ? getFieldLabel(promptTarget) : null;

  const styleTarget =
    textareaCandidates.find(el => {
      if (el === lyricsTarget || el === promptTarget) return false;
      const label = lower(getFieldLabel(el));
      return !label.includes('search') && !label.includes('workspace');
    }) ||
    (${JSON.stringify(Boolean(input.style))} ? pickField(['style', 'genre', 'mood', 'tags'], ['lyrics', 'lyric', 'title', 'prompt', 'description', 'describe']) : null);
  result.styleFieldLabel = styleTarget ? getFieldLabel(styleTarget) : null;

  const titleTarget = ${JSON.stringify(Boolean(input.title))}
    ? (
        fieldCandidates.find(el => {
          const label = lower(getFieldLabel(el));
          return label.includes('song title') || label.includes('title');
        }) ||
        pickField(['title', 'name'], ['style', 'lyrics', 'prompt', 'describe'])
      )
    : null;
  result.titleFieldLabel = titleTarget ? getFieldLabel(titleTarget) : null;
  result.titleSet = setValue(titleTarget, ${JSON.stringify(input.title || '')});
  result.titleObservedValue = titleTarget
    ? (titleTarget instanceof HTMLInputElement || titleTarget instanceof HTMLTextAreaElement
        ? titleTarget.value
        : titleTarget.textContent || '')
    : null;
  if (!titleTarget && ${JSON.stringify(Boolean(input.title))}) {
    result.titleInjectedIntoPrompt = true;
  }

  const styleValue = ${JSON.stringify(input.style || '')};

  if (${JSON.stringify(Boolean(input.lyrics))}) {
    result.lyricsFieldLabel = lyricsTarget ? getFieldLabel(lyricsTarget) : null;
    result.lyricsSet = setValue(lyricsTarget, ${JSON.stringify(input.lyrics || '')});
    result.lyricsObservedValue = lyricsTarget
      ? (lyricsTarget instanceof HTMLInputElement || lyricsTarget instanceof HTMLTextAreaElement
          ? lyricsTarget.value
          : lyricsTarget.textContent || '')
      : null;
    result.promptSet = ${JSON.stringify(Boolean(input.prompt))}
      ? (promptTarget ? setValue(promptTarget, ${JSON.stringify(input.prompt || '')}) : false)
      : true;
    result.promptObservedValue = promptTarget
      ? (promptTarget instanceof HTMLInputElement || promptTarget instanceof HTMLTextAreaElement
          ? promptTarget.value
          : promptTarget.textContent || '')
      : null;
  } else {
    const promptOnlyTarget = promptTarget || lyricsTarget;
    result.promptFieldLabel = promptOnlyTarget ? getFieldLabel(promptOnlyTarget) : null;
    result.promptSet = setValue(promptOnlyTarget, buildPromptText());
    result.promptObservedValue = promptOnlyTarget
      ? (promptOnlyTarget instanceof HTMLInputElement || promptOnlyTarget instanceof HTMLTextAreaElement
          ? promptOnlyTarget.value
          : promptOnlyTarget.textContent || '')
      : null;
    result.lyricsFieldLabel = null;
    result.lyricsSet = false;
    result.lyricsObservedValue = null;
  }

  if (${JSON.stringify(Boolean(input.style))}) {
    result.styleSet = setValue(styleTarget, styleValue || ${JSON.stringify(input.style || '')});
  }
  result.styleObservedValue = styleTarget
    ? (styleTarget instanceof HTMLInputElement || styleTarget instanceof HTMLTextAreaElement
        ? styleTarget.value
        : styleTarget.textContent || '')
    : null;
  if (!styleTarget && ${JSON.stringify(Boolean(input.style || input.prompt))}) {
    result.styleInjectedIntoPrompt = true;
  }

  if (${input.instrumental ? 'true' : 'false'}) {
    const toggle = all('button, [role="button"]').find(btn =>
      lower(getFieldLabel(btn)) === 'instrumental'
    );
    if (toggle) {
      toggle.click();
      result.instrumentalToggled = true;
    }
  }

  const getLabel = (btn) => (
    ((btn.textContent || '') + ' ' + (btn.getAttribute('aria-label') || ''))
      .trim()
      .replace(/\\s+/g, ' ')
      .slice(0, 120)
  );
  const normalizeLabel = (value) => String(value || '').trim().replace(/\\s+/g, ' ').toLowerCase();
  const submitButtons = [
    ...allWithin(formRoot, 'button, [role="button"]'),
    ...all('button, [role="button"]'),
  ].filter((btn, index, items) => items.indexOf(btn) === index);
  const submitCandidates = submitButtons.map(btn => {
    const label = getLabel(btn);
    const normalized = normalizeLabel(label);
    const matchesSubmitIntent = normalized.includes('create') || normalized.includes('generate');
    const isWrongTarget =
      normalized.includes('workspace') ||
      normalized.includes('project') ||
      normalized.includes('library') ||
      normalized.includes('folder') ||
      normalized.includes('random') ||
      (normalized.includes('description') && !normalized.includes('song description')) ||
      normalized.includes('workspace search');
    return { btn, label, normalized, matchesSubmitIntent, isWrongTarget };
  });
  const viableCandidates = submitCandidates.filter(candidate => candidate.matchesSubmitIntent && !candidate.isWrongTarget);
  result.submitCandidateCount = viableCandidates.length;
  result.submitCandidateLabels = viableCandidates.map(candidate => candidate.label).filter(Boolean).slice(0, 6);
  result.rejectedSubmitCandidateLabels = submitCandidates
    .filter(candidate => candidate.matchesSubmitIntent && candidate.isWrongTarget)
    .map(candidate => candidate.label)
    .filter(Boolean)
    .slice(0, 6);

  const prioritizedCandidates = viableCandidates.sort((a, b) => {
    const score = candidate => {
      if (candidate.normalized.includes('create song')) return 5;
      if (candidate.normalized === 'create') return 4;
      if (candidate.normalized.includes('create')) return 3;
      if (candidate.normalized.includes('generate')) return 2;
      return 1;
    };
    return score(b) - score(a);
  });
  const submitButton = prioritizedCandidates.find(candidate => {
    const btn = candidate.btn;
    const disabledByAttr = btn.hasAttribute('disabled');
    const disabledByAria = (btn.getAttribute('aria-disabled') || '').toLowerCase() === 'true';
    return !disabledByAttr && !disabledByAria;
  })?.btn || null;
  const chosen = submitButton || prioritizedCandidates[0]?.btn || null;
  if (chosen) {
    const label = getLabel(chosen);
    result.submitButtonText = label || null;
    result.submitButtonDisabled = chosen.hasAttribute('disabled');
    result.submitButtonAriaDisabled = chosen.getAttribute('aria-disabled');
  }

  if (submitButton) {
    submitButton.click();
    result.submitted = true;
  }

  return result;
})()`;

  return runBrowserScript(windowId, script, 'Fill Suno song form');
};

const waitForSubmitReadyAndClick = async (
  windowId: string,
  input: NormalizedInput,
  maxWaitMs: number
): Promise<{ submitted: boolean; attempts: number; waitedMs: number; lastResult: any }> => {
  const started = Date.now();
  let attempts = 0;
  let lastResult: any = null;

  while (Date.now() - started < maxWaitMs) {
    attempts += 1;
    lastResult = await fillAndSubmitSongForm(windowId, input);
    if (lastResult && typeof lastResult === 'object' && (lastResult as any).submitted === true) {
      return {
        submitted: true,
        attempts,
        waitedMs: Date.now() - started,
        lastResult,
      };
    }
    const hasCandidate =
      typeof (lastResult as any)?.submitCandidateCount === 'number' &&
      (lastResult as any).submitCandidateCount > 0;
    const disabled = (lastResult as any)?.submitButtonDisabled === true;
    await sleep(hasCandidate && disabled ? 1200 : 800);
  }

  return {
    submitted: false,
    attempts,
    waitedMs: Date.now() - started,
    lastResult,
  };
};

const buildSubmitBlockedError = (
  action: 'generate_song' | 'generate_from_audio',
  submitAttempt: { waitedMs: number; lastResult: any }
): string => {
  const lastResult =
    submitAttempt.lastResult && typeof submitAttempt.lastResult === 'object'
      ? (submitAttempt.lastResult as Record<string, unknown>)
      : {};
  const submitButtonText = parseString(lastResult.submitButtonText) || '';
  const normalizedLabel = submitButtonText.toLowerCase();

  if (
    normalizedLabel.includes('out of songs') ||
    normalizedLabel.includes('out of credits') ||
    normalizedLabel.includes('no credits') ||
    normalizedLabel.includes('buy credits')
  ) {
    return (
      `Suno blocked ${action} because the account appears to be out of songs/credits. ` +
      `Visible submit control: "${submitButtonText || 'unknown'}". ` +
      `Last form state: ${JSON.stringify(lastResult)}`
    );
  }

  if (
    normalizedLabel.includes('upgrade') ||
    normalizedLabel.includes('subscribe') ||
    normalizedLabel.includes('plan')
  ) {
    return (
      `Suno blocked ${action} behind an upgrade/paywall state. ` +
      `Visible submit control: "${submitButtonText || 'unknown'}". ` +
      `Last form state: ${JSON.stringify(lastResult)}`
    );
  }

  return (
    `Suno submit button was not clickable for ${action} after ${submitAttempt.waitedMs}ms. ` +
    `Last form state: ${JSON.stringify(lastResult)}`
  );
};

const ensureAudioInputVisible = async (
  windowId: string
): Promise<{ hasFileInput: boolean; selector?: string | null; clicked?: string | null }> => {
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

  const findFileInput = () => {
    const roots = collectRoots();
    let first = null;
    for (const root of roots) {
      let inputs = [];
      try {
        inputs = Array.from(root.querySelectorAll ? root.querySelectorAll('input[type="file"]') : []);
      } catch {
        inputs = [];
      }
      for (const input of inputs) {
        if (!first) first = input;
        const accept = String(input.getAttribute?.('accept') || '').toLowerCase();
        if (accept.includes('audio') || accept.includes('video')) {
          return input;
        }
      }
    }
    return first;
  };

  const before = findFileInput();

  const matches = (el) => {
    const txt = (
      (el.textContent || '') +
      ' ' +
      (el.getAttribute?.('aria-label') || '') +
      ' ' +
      (el.getAttribute?.('title') || '') +
      ' ' +
      (el.getAttribute?.('data-testid') || '')
    ).toLowerCase();
    return (
      txt.includes('audio') ||
      txt.includes('upload') ||
      txt.includes('input') ||
      txt.includes('add') ||
      txt.includes('file') ||
      txt.includes('local')
    );
  };

  const candidates = [];
  for (const root of collectRoots()) {
    try {
      for (const el of Array.from(root.querySelectorAll ? root.querySelectorAll('button, [role="button"], label, [data-testid], [aria-label]') : [])) {
        candidates.push(el);
      }
    } catch {}
  }
  let clicked = null;
  for (const el of candidates) {
    if (!matches(el)) continue;
    try { el.click(); clicked = (el.getAttribute?.('aria-label') || el.getAttribute?.('title') || (el.textContent || '')).trim().slice(0, 80) || 'clicked'; break; } catch {}
  }

  const after = findFileInput();
  let selector = null;
  if (after && after instanceof HTMLInputElement) {
    const root = after.getRootNode ? after.getRootNode() : document;
    if (root === document) {
      after.setAttribute('data-aglit-suno-upload', '1');
      selector = 'input[data-aglit-suno-upload="1"]';
    }
  }

  return {
    hadFileInput: !!before,
    clicked,
    hasFileInput: !!after,
    selector,
    inShadowRoot: !!(after && after.getRootNode && after.getRootNode() !== document)
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Ensure Suno audio file input visible');
  if (!result || typeof result !== 'object') return { hasFileInput: false };
  const record = result as any;
  return {
    hasFileInput: Boolean(record.hasFileInput),
    selector: typeof record.selector === 'string' ? record.selector : null,
    clicked: typeof record.clicked === 'string' ? record.clicked : null,
  };
};

const retrySunoNavigationForFileUpload = async (windowId: string): Promise<void> => {
  const info = await getPageInfo(windowId, 'Resolve Suno URL before upload retry');
  const url = info.url && info.url.startsWith(BASE_URL) ? info.url : `${BASE_URL}/create`;
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      ...buildBrowserTargetArgs(windowId),
      url,
      timeout_ms: NAVIGATION_TIMEOUT_MS,
      openInBackground: true,
      background: true,
      active: false,
    },
    reason: 'Retry Suno navigation for file upload without forcing focus',
    timeoutMs: 90000,
  });
  await sleep(500);
};

const guessUploadMimeType = (filePath: string): string => {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.m4a') return 'audio/mp4';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.mov') return 'video/quicktime';
  return 'application/octet-stream';
};

const injectFileToInputViaJavaScript = async (
  windowId: string,
  selector: string | undefined,
  audioPath: string
): Promise<{ selected: boolean; error?: string }> => {
  try {
    const fileBuffer = fs.readFileSync(audioPath);
    const maxFallbackBytes = 220 * 1024;
    if (fileBuffer.length > maxFallbackBytes) {
      return {
        selected: false,
        error: `JS fallback skipped for ${Math.round(fileBuffer.length / 1024)}KB file (limit ${Math.round(maxFallbackBytes / 1024)}KB).`,
      };
    }

    const fileBase64 = fileBuffer.toString('base64');
    const fileName = path.basename(audioPath);
    const mimeType = guessUploadMimeType(audioPath);
    const script = `(() => {
  try {
    const selector = ${JSON.stringify(selector)};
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
    const findFallbackInput = () => {
      const roots = collectRoots();
      let first = null;
      for (const root of roots) {
        let inputs = [];
        try {
          inputs = Array.from(root.querySelectorAll ? root.querySelectorAll('input[type="file"]') : []);
        } catch {
          inputs = [];
        }
        for (const input of inputs) {
          if (!first) first = input;
          const accept = String(input.getAttribute?.('accept') || '').toLowerCase();
          if (accept.includes('audio') || accept.includes('video')) {
            return input;
          }
        }
      }
      return first;
    };
    let input = selector ? document.querySelector(selector) : null;
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') {
      input = findFallbackInput();
    }
    if (!input) {
      return { success: false, error: 'input_not_found' };
    }
    if (!(input instanceof HTMLInputElement) || input.type !== 'file') {
      return { success: false, error: 'target_not_file_input' };
    }
    const base64 = ${JSON.stringify(fileBase64)};
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const file = new File([bytes], ${JSON.stringify(fileName)}, { type: ${JSON.stringify(mimeType)} });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      success: true,
      fileCount: input.files ? input.files.length : 0,
      fileName: input.files && input.files[0] ? input.files[0].name : null,
      viaSelector: selector || null
    };
  } catch (error) {
    return { success: false, error: String((error && error.message) || error || 'unknown') };
  }
})()`;

    const result = await runBrowserScript(
      windowId,
      script,
      'Inject Suno upload file via JS fallback'
    );
    if (result && typeof result === 'object' && (result as any).success === true) {
      return { selected: true };
    }
    return {
      selected: false,
      error:
        (result && typeof result === 'object' ? parseString((result as any).error) : undefined) ||
        'js_injection_failed',
    };
  } catch (error) {
    return { selected: false, error: error instanceof Error ? error.message : String(error) };
  }
};

const selectAudioInputFile = async (
  windowId: string,
  audioPath: string
): Promise<{ selected: boolean; selector?: string; lastError?: string }> => {
  const ensured = await ensureAudioInputVisible(windowId);
  const selectors = [
    ...(ensured.selector ? [ensured.selector] : []),
    'input[type="file"][accept*="audio" i]',
    'input[type="file"][accept*="video" i]',
    'input[type="file"][name*="audio" i]',
    'input[type="file"][data-testid*="upload" i]',
    'input[type="file"]',
  ].filter(Boolean);

  let lastError = '';
  const attemptSelectOnSelector = async (selector: string) => {
    const response = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'select_file',
        ...buildBrowserTargetArgs(windowId),
        selector,
        filePath: audioPath,
      },
      reason: `Select Suno audio input file (${selector})`,
      timeoutMs: 60000,
    });
    const rawResult = (response as any)?.data?.result ?? (response as any)?.result ?? null;
    const result = unwrapToolResult(response) || {};
    const rawIsError =
      rawResult?.isError === true ||
      rawResult?.is_error === true ||
      (typeof rawResult?.error === 'string' && rawResult.error.trim().length > 0);
    const mergedIsError =
      rawIsError || (result as any)?.isError === true || (result as any)?.is_error === true;
    const errorText =
      parseString((result as any)?.error) ||
      extractToolTextPayload(rawResult) ||
      extractToolTextPayload(result) ||
      '';
    if (mergedIsError || /^\s*❌/u.test(errorText)) {
      return { selected: false, errorText: errorText || 'select_file failed', verify: null };
    }

    const verify = await runBrowserScript(
      windowId,
      `(() => {
  const scoped = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
    .filter(el => el instanceof HTMLInputElement && (el as HTMLInputElement).type === 'file');
  const all = Array.from(document.querySelectorAll('input[type="file"]'));
  const countFiles = (els) =>
    els.reduce((max, el) => {
      try {
        const files = (el as HTMLInputElement).files;
        return Math.max(max, files ? files.length : 0);
      } catch {
        return max;
      }
    }, 0);
  const scopedFiles = countFiles(scoped);
  const allFiles = countFiles(all);
  let firstName = '';
  const pool = scoped.length > 0 ? scoped : all;
  for (const el of pool) {
    try {
      const files = (el as HTMLInputElement).files;
      if (files && files.length > 0) {
        firstName = files[0]?.name || '';
        break;
      }
    } catch {}
  }
  return {
    selected: scopedFiles > 0 || allFiles > 0,
    scopedInputs: scoped.length,
    allInputs: all.length,
    scopedFiles,
    allFiles,
    fileName: firstName || null
  };
})()`,
      'Verify Suno upload input now has selected file'
    );

    if (verify && typeof verify === 'object' && (verify as any).selected === true) {
      return { selected: true, errorText: '', verify };
    }
    return {
      selected: false,
      errorText:
        `select_file did not attach a file for selector "${selector}"` +
        ` (verification=${JSON.stringify(verify)})`,
      verify,
    };
  };

  let navigationRetryUsed = false;
  for (const selector of selectors) {
    try {
      let attempt = await attemptSelectOnSelector(selector);
      if (!attempt.selected && /not allowed/i.test(attempt.errorText) && !navigationRetryUsed) {
        navigationRetryUsed = true;
        await retrySunoNavigationForFileUpload(windowId);
        attempt = await attemptSelectOnSelector(selector);
      }
      if (attempt.selected) {
        return { selected: true, selector };
      }
      const jsFallback = await injectFileToInputViaJavaScript(windowId, selector, audioPath);
      if (jsFallback.selected) {
        return { selected: true, selector };
      }
      lastError = attempt.errorText || `select_file failed for selector "${selector}"`;
      if (jsFallback.error) {
        lastError = `${lastError}; js_fallback=${jsFallback.error}`;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/not allowed/i.test(message) && !navigationRetryUsed) {
        try {
          navigationRetryUsed = true;
          await retrySunoNavigationForFileUpload(windowId);
          const retry = await attemptSelectOnSelector(selector);
          if (retry.selected) {
            return { selected: true, selector };
          }
          const jsFallback = await injectFileToInputViaJavaScript(windowId, selector, audioPath);
          if (jsFallback.selected) {
            return { selected: true, selector };
          }
          lastError = retry.errorText || message;
          if (jsFallback.error) {
            lastError = `${lastError}; js_fallback=${jsFallback.error}`;
          }
          continue;
        } catch (retryError) {
          lastError = retryError instanceof Error ? retryError.message : String(retryError);
          continue;
        }
      }
      lastError = message;
    }
  }

  // Last resort: try JS injection without a selector (deep-search including shadow roots).
  const deepJsFallback = await injectFileToInputViaJavaScript(windowId, undefined, audioPath);
  if (deepJsFallback.selected) {
    return { selected: true, selector: '<deep-js-fallback>' };
  }
  if (deepJsFallback.error) {
    lastError = lastError
      ? `${lastError}; deep_js_fallback=${deepJsFallback.error}`
      : `deep_js_fallback=${deepJsFallback.error}`;
  }

  return { selected: false, lastError };
};

const waitForSongResult = async (
  windowId: string,
  maxWaitMs: number,
  existingSongIds?: Set<string>
): Promise<{ songUrl?: string; songId?: string; url?: string; title?: string }> => {
  const started = Date.now();
  const pollMs = 2000;
  const knownSongIds = existingSongIds ?? new Set<string>();

  const probeScript = `(() => {
  const abs = (href) => {
    if (!href) return '';
    try { return new URL(href, location.href).toString(); } catch { return href; }
  };
  const dedupe = (items) => Array.from(new Set(items.filter(Boolean)));
  const findWorkspaceRoot = () => {
    const elements = Array.from(document.querySelectorAll('h1,h2,h3,h4,button,span,div,p'));
    for (const el of elements) {
      const text = String(el.textContent || '').trim().toLowerCase();
      if (!text.includes('my workspace')) continue;
      const section =
        el.closest('section, main, article, [role="main"], [data-testid], [class*="workspace" i]') ||
        el.parentElement ||
        null;
      if (section) return section;
    }
    return null;
  };
  const isScrollable = (el) => {
    if (!el || typeof el.scrollHeight !== 'number' || typeof el.clientHeight !== 'number') return false;
    return el.scrollHeight > el.clientHeight + 40;
  };
  const getScrollTargets = (root) => {
    const targets = [];
    const seen = new Set();
    const push = (el) => {
      if (!el || seen.has(el) || !isScrollable(el)) return;
      seen.add(el);
      targets.push(el);
    };
    let current = root;
    while (current) {
      push(current);
      current = current.parentElement || null;
    }
    if (root && typeof root.querySelectorAll === 'function') {
      for (const el of Array.from(root.querySelectorAll('*'))) {
        push(el);
        if (targets.length >= 6) break;
      }
    }
    push(document.scrollingElement || document.documentElement || document.body || null);
    return targets;
  };
  const songs = [];
  const seen = new Set();
  const pushSong = (href) => {
    const resolved = abs(href);
    if (!resolved) return;
    const match = resolved.match(/\\/(?:song|tracks)\\/([a-zA-Z0-9_-]+)/);
    if (!match || !match[1]) return;
    const songId = match[1];
    if (seen.has(songId)) return;
    seen.add(songId);
    songs.push({ songUrl: resolved, songId });
  };
  const collectFromRoot = (root) => {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const anchors = Array.from(root.querySelectorAll('a[href*="/song/"], a[href*="/tracks/"]'));
    for (const anchor of anchors) {
      const href = anchor.getAttribute('href') || anchor.href || '';
      pushSong(href);
    }
  };
  const workspaceRoot = findWorkspaceRoot();
  const roots = dedupe([workspaceRoot, workspaceRoot?.parentElement, document.body, document]);

  pushSong(location.href || '');
  for (const root of roots) collectFromRoot(root);

  let scrolled = false;
  for (const scrollTarget of getScrollTargets(workspaceRoot)) {
    if (scrollTarget && typeof scrollTarget.scrollTop === 'number') {
      const before = scrollTarget.scrollTop;
      const delta = Math.max(240, Math.floor((scrollTarget.clientHeight || window.innerHeight || 800) * 0.75));
      const maxTop = Math.max(0, (scrollTarget.scrollHeight || 0) - (scrollTarget.clientHeight || 0));
      const nextTop = Math.min(maxTop, before + delta);
      if (nextTop > before + 8) {
        scrollTarget.scrollTop = nextTop;
        scrolled = scrollTarget.scrollTop > before || scrolled;
      }
    }
  }

  return {
    songs,
    url: location.href || '',
    title: document.title || '',
    scrolled,
    workspaceFound: !!workspaceRoot,
    songCount: songs.length
  };
})()`;

  while (Date.now() - started < maxWaitMs) {
    try {
      const result = await runBrowserScript(windowId, probeScript, 'Wait for Suno song result');
      if (result && typeof result === 'object') {
        const record = result as Record<string, unknown>;
        const url = parseString(record.url);
        const title = parseString(record.title);
        const songs = Array.isArray(record.songs) ? record.songs : [];
        const normalizedSongs = songs
          .map(value => {
            if (!value || typeof value !== 'object') return null;
            const songRecord = value as Record<string, unknown>;
            const songUrl = parseString(songRecord.songUrl);
            const songId = parseString(songRecord.songId);
            if (!songUrl || !songId) return null;
            return { songUrl, songId };
          })
          .filter((value): value is { songUrl: string; songId: string } => Boolean(value));

        const newSong = normalizedSongs.find(song => !knownSongIds.has(song.songId));
        if (newSong) {
          return { songUrl: newSong.songUrl, songId: newSong.songId, url, title };
        }

        if (knownSongIds.size === 0 && normalizedSongs.length > 0) {
          const firstSong = normalizedSongs[0];
          return { songUrl: firstSong.songUrl, songId: firstSong.songId, url, title };
        }
      }
    } catch {
      // ignore
    }
    await sleep(pollMs);
  }

  return {};
};

const listSongs = async (windowId: string) => {
  const script = `(() => {
  const findWorkspaceRoot = () => {
    const elements = Array.from(document.querySelectorAll('h1,h2,h3,h4,button,span,div,p'));
    for (const el of elements) {
      const text = String(el.textContent || '').trim().toLowerCase();
      if (!text.includes('my workspace')) continue;
      const section =
        el.closest('section, main, article, [role="main"], [data-testid], [class*="workspace" i]') ||
        el.parentElement ||
        null;
      if (section) return section;
    }
    return null;
  };
  const collectEntries = (root) =>
    root && typeof root.querySelectorAll === 'function'
      ? Array.from(root.querySelectorAll('a[href*="/song/"], a[href*="/tracks/"]'))
      : [];
  const workspaceRoot = findWorkspaceRoot();
  const entries = [...collectEntries(workspaceRoot), ...collectEntries(document)];
  const songs = [];
  const seen = new Set();

  for (const entry of entries) {
    const href = entry.getAttribute('href') || '';
    if (!href) continue;
    const url = href.startsWith('http') ? href : location.origin + href;
    if (seen.has(url)) continue;
    seen.add(url);

    let title = (entry.textContent || '').trim();
    if (!title) {
      const card = entry.closest('article, [data-testid], [class*="card" i]');
      const heading = card?.querySelector('h1, h2, h3, [class*="title" i]');
      title = (heading?.textContent || '').trim();
    }

    const card = entry.closest('article, [data-testid], [class*="card" i]') || entry.parentElement;
    const imageEl = card?.querySelector('img');
    const imageUrl =
      imageEl && typeof imageEl.getAttribute === 'function'
        ? (imageEl.getAttribute('src') || imageEl.getAttribute('data-src') || '').trim()
        : '';

    songs.push({ title: title || 'Untitled', url, imageUrl: imageUrl || undefined });
  }

  return { count: songs.length, songs: songs.slice(0, 25) };
})()`;

  return runBrowserScript(windowId, script, 'List Suno songs');
};

const searchSongs = async (windowId: string, query?: string, maxResults = 10) => {
  const listed = (await listSongs(windowId)) as
    | { count?: number; songs?: Array<{ title?: string; url?: string }> }
    | undefined;
  const songs = Array.isArray(listed?.songs) ? listed.songs : [];
  const normalizedQuery = (query || '').trim().toLowerCase();
  const filtered =
    normalizedQuery.length > 0
      ? songs.filter(song => {
          const title = typeof song?.title === 'string' ? song.title.toLowerCase() : '';
          const url = typeof song?.url === 'string' ? song.url.toLowerCase() : '';
          return title.includes(normalizedQuery) || url.includes(normalizedQuery);
        })
      : songs;
  const limited = filtered.slice(0, Math.max(1, Math.min(25, maxResults)));
  return {
    query: query || '',
    count: limited.length,
    totalCandidates: filtered.length,
    songs: limited,
  };
};

const getCurrentSongMetadata = async (
  windowId: string
): Promise<{ songTitle?: string; albumArtUrl?: string }> => {
  const script = `(() => {
  const read = (value) => typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

  const metaTitle =
    read(document.querySelector('meta[property="og:title"]')?.getAttribute('content')) ||
    read(document.querySelector('meta[name="twitter:title"]')?.getAttribute('content'));
  const headingTitle = read(
    document.querySelector('main h1, main h2, article h1, article h2, [data-testid*="title" i]')?.textContent
  );
  const pageTitle = read(document.title).replace(/\s*\|\s*Suno.*$/i, '');
  const songTitle = metaTitle || headingTitle || pageTitle;

  const metaImage =
    read(document.querySelector('meta[property="og:image"]')?.getAttribute('content')) ||
    read(document.querySelector('meta[name="twitter:image"]')?.getAttribute('content'));
  const coverImage =
    read(document.querySelector('main img, article img')?.getAttribute('src')) ||
    read(document.querySelector('img[alt*="cover" i], img[alt*="album" i]')?.getAttribute('src'));

  return {
    songTitle: songTitle || undefined,
    albumArtUrl: metaImage || coverImage || undefined,
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Read Suno song metadata');
  return result && typeof result === 'object'
    ? {
        songTitle: parseString((result as any).songTitle),
        albumArtUrl: parseString((result as any).albumArtUrl),
      }
    : {};
};

const playSong = async (windowId: string) => {
  const script = `(() => {
  const playButton = Array.from(document.querySelectorAll('button')).find(btn => {
    const label = (btn.getAttribute('aria-label') || '').toLowerCase();
    const text = (btn.textContent || '').toLowerCase();
    return !btn.disabled && (label.includes('play') || text.includes('play'));
  });
  if (playButton) {
    playButton.click();
    return { played: true };
  }
  return { played: false };
})()`;

  return runBrowserScript(windowId, script, 'Play Suno song');
};

const downloadAudio = async (
  windowId: string,
  downloadFileName?: string
): Promise<{
  downloadedFilePath?: string;
  audioSrc?: string;
  message?: string;
  songTitle?: string;
  albumArtUrl?: string;
}> => {
  const extractTextFromToolResponse = (value: unknown): string | null => {
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
      const record = value as any;
      if (typeof record.text === 'string' && record.text.trim()) return record.text;
      if (typeof record.content === 'string' && record.content.trim()) return record.content;
      const content = record.content;
      if (Array.isArray(content)) {
        const textParts = content
          .map(entry => (entry && typeof entry === 'object' ? (entry as any).text : null))
          .filter((text): text is string => typeof text === 'string' && text.trim().length > 0);
        if (textParts.length > 0) return textParts.join('\n');
      }
      // Some tool responses include stdout/stderr objects.
      if (typeof record.stdout === 'string' && record.stdout.trim()) return record.stdout;
      if (typeof record.stderr === 'string' && record.stderr.trim()) return record.stderr;
    }
    return null;
  };

  const extractDownloadStreamId = (value: unknown): string | null => {
    const text = extractTextFromToolResponse(value);
    if (!text) return null;
    const match = text.match(/Stream ID:\s*([^\s]+)/i);
    const id = match && match[1] ? match[1].trim() : '';
    if (!id) return null;
    // Ignore browser live-stream IDs; we need the download stream ID.
    if (id.startsWith('browser-tab:')) return null;
    return id;
  };

  const probeScript = `async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  const findAudioSrc = () => {
    const audio = document.querySelector('audio');
    const src =
      (audio && (audio.currentSrc || audio.src)) ||
      (document.querySelector('audio source') && document.querySelector('audio source').src) ||
      '';
    return src || '';
  };

  const clickPlay = () => {
    const els = Array.from(document.querySelectorAll('button,[role="button"]'));
    const pick = els.find(el => {
      const s = ((el.getAttribute?.('aria-label')||'') + ' ' + (el.textContent||'')).toLowerCase();
      return s.includes('play') && !s.includes('playlist');
    });
    if (pick) { try { pick.click(); return true; } catch {} }
    return false;
  };

  const clicked = clickPlay();
  for (let i = 0; i < 30; i++) {
    const src = findAudioSrc();
    if (src) return { src, clicked, tries: i + 1 };
    await sleep(500);
  }
  return { src: '', clicked, tries: 30 };
}`;

  const probe = await runBrowserScript(windowId, `(${probeScript})()`, 'Find Suno audio src');
  const src = probe && typeof probe === 'object' ? parseString((probe as any).src) : undefined;
  if (!src) {
    return { message: 'Could not find an <audio> src on the page. Try opening the song page.' };
  }

  const songMetadata: { songTitle?: string; albumArtUrl?: string } = await getCurrentSongMetadata(
    windowId
  ).catch((): { songTitle?: string; albumArtUrl?: string } => ({}));

  const inferName = () => {
    const fromArg = parseString(downloadFileName);
    if (fromArg) return fromArg;
    const fromTitle = parseString(songMetadata.songTitle)
      ?.replace(/[<>:"/\\|?*\x00-\x1F]+/g, ' ')
      .trim();
    if (fromTitle) {
      const clean = src.split('?', 1)[0] || src;
      const m = clean.match(/\.([a-z0-9]+)$/i);
      const ext = m?.[1]?.toLowerCase() || 'm4a';
      return `${fromTitle}.${ext}`;
    }
    const clean = src.split('?', 1)[0] || src;
    const m = clean.match(/\.([a-z0-9]+)$/i);
    const ext = m?.[1]?.toLowerCase() || 'm4a';
    return `suno-audio.${ext}`;
  };

  // Prefer browser-native download (avoids giant data URLs for longer songs).
  const start = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'download_file',
      ...buildBrowserTargetArgs(windowId),
      url: src,
      file_name: inferName(),
    },
    reason: 'Download Suno audio',
    timeoutMs: 60000,
  });
  const startMeta = unwrapToolResult(start) || {};
  // p1_browser download_file sometimes only includes the download stream ID in the user-visible text,
  // while `_meta.streamId` is the browser live stream ID (browser-tab:...).
  const streamId =
    (typeof (startMeta as any).downloadStreamId === 'string' &&
    (startMeta as any).downloadStreamId.trim().length
      ? (startMeta as any).downloadStreamId.trim()
      : typeof (startMeta as any).streamId === 'string' && (startMeta as any).streamId.trim().length
        ? (startMeta as any).streamId.trim()
        : null) ??
    extractDownloadStreamId(startMeta) ??
    extractDownloadStreamId(start) ??
    null;

  if (streamId && !streamId.startsWith('browser-tab:')) {
    const deadline = Date.now() + 4 * 60 * 1000;
    while (Date.now() < deadline) {
      const progress = await runTool({
        toolName: 'p1_browser',
        args: { action: 'check_download_progress', streamId },
        reason: 'Wait for Suno audio download',
        timeoutMs: 60000,
      });
      const meta = unwrapToolResult(progress) || {};
      const toolError = (meta as any)?.isError === true;
      if (toolError) {
        const errorText =
          parseString((meta as any).error) ||
          parseString((meta as any).message) ||
          extractTextFromToolResponse(meta) ||
          'unknown_error';
        return { message: `Download failed: ${errorText}`, audioSrc: src };
      }
      const status = typeof (meta as any).status === 'string' ? (meta as any).status : null;
      if (status === 'completed') {
        const filePath = parseString((meta as any).filePath);
        if (filePath) {
          return {
            downloadedFilePath: filePath,
            audioSrc: src,
            ...(songMetadata.songTitle ? { songTitle: songMetadata.songTitle } : {}),
            ...(songMetadata.albumArtUrl ? { albumArtUrl: songMetadata.albumArtUrl } : {}),
          };
        }
        return {
          message: 'Download completed but filePath missing.',
          audioSrc: src,
          ...(songMetadata.songTitle ? { songTitle: songMetadata.songTitle } : {}),
          ...(songMetadata.albumArtUrl ? { albumArtUrl: songMetadata.albumArtUrl } : {}),
        };
      }
      if (status === 'failed' || status === 'error') {
        const errorText =
          parseString((meta as any).error) ||
          parseString((meta as any).message) ||
          `download_failed_${status}`;
        return {
          message: `Download failed: ${errorText}`,
          audioSrc: src,
          ...(songMetadata.songTitle ? { songTitle: songMetadata.songTitle } : {}),
          ...(songMetadata.albumArtUrl ? { albumArtUrl: songMetadata.albumArtUrl } : {}),
        };
      }
      await sleep(1200);
    }
    return {
      message: 'Timed out waiting for download to complete.',
      audioSrc: src,
      ...(songMetadata.songTitle ? { songTitle: songMetadata.songTitle } : {}),
      ...(songMetadata.albumArtUrl ? { albumArtUrl: songMetadata.albumArtUrl } : {}),
    };
  }

  // Fallback: data URL download when download_file doesn't support the URL.
  const fetchScript = `async () => {
  const src = ${JSON.stringify(src)};

  const blobToDataUrl = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('file_reader_failed'));
      reader.readAsDataURL(blob);
    });

  const tryFetch = async (credentials) => {
    const resp = await fetch(src, { credentials, cache: 'no-store' });
    if (!resp.ok) throw new Error('fetch_failed_' + resp.status);
    const blob = await resp.blob();
    if (!blob || !blob.size) throw new Error('fetch_empty_blob');
    return await blobToDataUrl(blob);
  };

  try {
    return await tryFetch('omit');
  } catch {
    return await tryFetch('include');
  }
}`;

  const result = await runBrowserScriptFull(
    windowId,
    { code: `(${fetchScript})()`, downloadFileName: inferName(), timeoutMs: 180000 },
    'Download Suno audio (data URL)'
  );
  const download = (result as any)?.structuredResponse?.download as any;
  const filePath =
    parseString(download?.filePath) ||
    parseString((result as any)?.download?.filePath) ||
    parseString((result as any)?.filePath);

  return {
    downloadedFilePath: filePath,
    audioSrc: src,
    message: filePath ? undefined : 'Download did not return filePath.',
    ...(songMetadata.songTitle ? { songTitle: songMetadata.songTitle } : {}),
    ...(songMetadata.albumArtUrl ? { albumArtUrl: songMetadata.albumArtUrl } : {}),
  };
};

const run = async () => {
  resetWebToolRuntimeState();
  trackedTabIdsByWindowId.clear();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;
  if (input.action === 'generate_song' || input.action === 'generate_from_audio') {
    if (input.action === 'generate_song' && !input.prompt && !input.lyrics) {
      throw new Error('prompt or lyrics is required for generate_song action.');
    }
    if (input.action === 'generate_from_audio' && !input.audioPath) {
      throw new Error('audioPath is required for generate_from_audio action.');
    }
    targetUrl = `${BASE_URL}/create`;
  } else if (
    input.action === 'extend_song' ||
    input.action === 'remix_song' ||
    input.action === 'edit_song'
  ) {
    const songUrl = buildSongUrl(input);
    if (!songUrl) {
      throw new Error('songUrl or songId is required for extend/remix/edit actions.');
    }
    targetUrl = songUrl;
  } else if (input.action === 'list_songs') {
    targetUrl = `${BASE_URL}/library`;
  } else if (input.action === 'search_songs') {
    targetUrl = `${BASE_URL}/library`;
  } else if (input.action === 'play_song') {
    const songUrl = buildSongUrl(input);
    if (!songUrl) {
      throw new Error('songUrl or songId is required for play_song action.');
    }
    targetUrl = songUrl;
  } else if (input.action === 'download_audio') {
    const songUrl = buildSongUrl(input);
    if (songUrl) {
      targetUrl = songUrl;
    } else if (input.query) {
      targetUrl = `${BASE_URL}/library`;
    } else {
      throw new Error(
        'songUrl or songId is required for download_audio action (or provide query to search songs first).'
      );
    }
  } else if (input.action === 'list_google_accounts') {
    targetUrl = BASE_URL;
  } else if (input.action === 'google_login_assist') {
    targetUrl = BASE_URL;
  }

  const nav = await navigateTo(targetUrl, input, 'Open Suno', false);

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: SunoToolOutput['data'] | undefined;

  if (input.action === 'open') {
    const loginState = await checkSunoLoginState(nav.windowId).catch(() => ({
      loggedOut: false,
      reason: 'login_state_unavailable',
    }));
    data = {
      loggedOut: loginState.loggedOut,
      loginReason: loginState.reason || null,
      ready: !loginState.loggedOut,
      needsLogin: loginState.loggedOut,
    } as any;
  }

  if (input.action === 'generate_song' || input.action === 'generate_from_audio') {
    const loginState = await checkSunoLoginState(nav.windowId).catch(() => ({
      loggedOut: false,
      reason: undefined,
    }));
    if (loginState.loggedOut) {
      throw new Error(`not_logged_in_or_blocked:${loginState.reason || 'suno_login_required'}`);
    }
  }

  let resultSongUrl: string | undefined;
  let resultSongId: string | undefined;
  let downloadedFilePath: string | undefined;
  let downloadedSongTitle: string | undefined;
  let downloadedAlbumArtUrl: string | undefined;

  if (input.action === 'generate_song') {
    const baselineSongIds = await collectVisibleSongIds(nav.windowId);
    const submitAttempt = await waitForSubmitReadyAndClick(nav.windowId, input, 15000);
    if (!submitAttempt.submitted) {
      throw new Error(buildSubmitBlockedError('generate_song', submitAttempt));
    }
    validateSongSubmitAttempt(input, 'generate_song', submitAttempt);
    await sleep(1200);

    const waitMs = input.maxWaitMs ?? 180000;
    const song = await waitForSongResult(nav.windowId, waitMs, baselineSongIds);
    resultSongUrl = song.songUrl || undefined;
    resultSongId = song.songId || parseSongIdFromUrl(resultSongUrl);
    if (!resultSongUrl || !resultSongId) {
      throw new Error(
        'Suno did not surface a newly generated song link after create. ' +
          `The create request may still be processing or the new song card may not have rendered yet. Check the returned Suno tab/windowId (${nav.windowId}) and the My Workspace area before retrying a separate flow.`
      );
    }
    const expectTitleMatch =
      submitAttempt.lastResult &&
      typeof submitAttempt.lastResult === 'object' &&
      (submitAttempt.lastResult as Record<string, unknown>).titleSet === true;
    const resultMetadata = await verifyGeneratedSongResult(
      nav.windowId,
      input,
      resultSongUrl,
      expectTitleMatch
    );

    data = {
      submitResult: JSON.stringify(submitAttempt.lastResult || {}),
      submitAttempts: String(submitAttempt.attempts),
      submitWaitedMs: String(submitAttempt.waitedMs),
      baselineSongCount: String(baselineSongIds.size),
      waitedMs: String(waitMs),
      resultUrl: resultSongUrl || '',
      resultSongTitle: resultMetadata.songTitle || '',
    } as any;
  } else if (input.action === 'generate_from_audio') {
    const originalAudioPath = input.audioPath || '';
    const prepared = maybeCompressAudioForUpload(originalAudioPath);
    const audioPath = prepared.path;
    const baselineSongIds = await collectVisibleSongIds(nav.windowId);

    const selected = await selectAudioInputFile(nav.windowId, audioPath);
    if (!selected.selected) {
      throw new Error(
        `Failed to select audio input file on Suno create page.\n` +
          `Tried generic selectors (input[type=file]).\n` +
          `Error: ${selected.lastError || 'unknown'}\n` +
          `Hint: If you're uploading a large file, re-encode/compress it to mp3 first; Suno may also reject .mov files.`
      );
    }

    await sleep(800);
    const submitAttempt = await waitForSubmitReadyAndClick(nav.windowId, input, 20000);
    if (!submitAttempt.submitted) {
      throw new Error(buildSubmitBlockedError('generate_from_audio', submitAttempt));
    }
    validateSongSubmitAttempt(input, 'generate_from_audio', submitAttempt);
    await sleep(1200);

    const waitMs = input.maxWaitMs ?? 180000;
    const song = await waitForSongResult(nav.windowId, waitMs, baselineSongIds);
    resultSongUrl = song.songUrl || undefined;
    resultSongId = song.songId || parseSongIdFromUrl(resultSongUrl);
    if (!resultSongUrl || !resultSongId) {
      throw new Error(
        'Suno did not surface a newly generated song link after upload. ' +
          `The upload may still be processing or failed. Check the returned Suno tab/windowId (${nav.windowId}) and My Workspace before retrying. Retry with a cropped music-only clip that excludes spoken commands if needed.`
      );
    }
    const expectTitleMatch =
      submitAttempt.lastResult &&
      typeof submitAttempt.lastResult === 'object' &&
      (submitAttempt.lastResult as Record<string, unknown>).titleSet === true;
    const resultMetadata = await verifyGeneratedSongResult(
      nav.windowId,
      input,
      resultSongUrl,
      expectTitleMatch
    );

    data = {
      selectedInput: JSON.stringify(selected),
      submitResult: JSON.stringify(submitAttempt.lastResult || {}),
      submitAttempts: String(submitAttempt.attempts),
      submitWaitedMs: String(submitAttempt.waitedMs),
      baselineSongCount: String(baselineSongIds.size),
      uploadPrep: prepared.note
        ? prepared.note
        : prepared.changed
          ? 'audio_compressed'
          : 'audio_original',
      uploadAudioPath: audioPath,
      waitedMs: String(waitMs),
      resultUrl: resultSongUrl || '',
      resultSongTitle: resultMetadata.songTitle || '',
    } as any;
  } else if (
    input.action === 'extend_song' ||
    input.action === 'remix_song' ||
    input.action === 'edit_song'
  ) {
    if (!input.prompt && !input.lyrics) {
      throw new Error('prompt or lyrics is required for extend/remix/edit actions.');
    }
    const clickResult = await clickSongAction(nav.windowId, input.action);
    await sleep(800);
    const submitResult = await fillAndSubmitSongForm(nav.windowId, input);
    await sleep(1200);
    const pageInfo = await getPageInfo(nav.windowId, 'Read Suno result page');
    resultSongUrl = pageInfo.url;
    resultSongId = parseSongIdFromUrl(resultSongUrl);

    // Keep data as a simple key/value object (tool schema is loose, but action-tool-types are stricter).
    data = {
      clickResult: JSON.stringify(clickResult),
      submitResult: JSON.stringify(submitResult),
      resultUrl: resultSongUrl || '',
    };
  } else if (input.action === 'list_songs') {
    data = await listSongs(nav.windowId);
  } else if (input.action === 'search_songs') {
    data = await searchSongs(nav.windowId, input.query, input.maxResults ?? 10);
  } else if (input.action === 'play_song') {
    data = await playSong(nav.windowId);
  } else if (input.action === 'download_audio') {
    const explicitSongUrl = buildSongUrl(input);
    let downloadWindowId = nav.windowId;
    let selectedSongUrl = explicitSongUrl;
    let searchSelection:
      | {
          query: string;
          count: number;
          totalCandidates: number;
          songs: Array<{ title?: string; url?: string }>;
        }
      | undefined;

    if (!selectedSongUrl && input.query) {
      searchSelection = await searchSongs(nav.windowId, input.query, input.maxResults ?? 10);
      const firstMatch = searchSelection.songs.find(
        song => typeof song?.url === 'string' && song.url.trim().length > 0
      );
      if (!firstMatch?.url) {
        throw new Error(`No Suno songs matched query "${input.query}".`);
      }
      selectedSongUrl = firstMatch.url.trim();
    }

    if (selectedSongUrl) {
      const songNav = await navigateTo(
        selectedSongUrl,
        { ...input, windowId: nav.windowId },
        'Open Suno song page for download',
        false
      );
      downloadWindowId = songNav.windowId;
    }

    const downloaded = await downloadAudio(downloadWindowId, input.downloadFileName);
    data = {
      ...(downloaded.audioSrc ? { audioSrc: downloaded.audioSrc } : {}),
      ...(downloaded.message ? { message: downloaded.message } : {}),
      ...(downloaded.songTitle ? { songTitle: downloaded.songTitle } : {}),
      ...(downloaded.albumArtUrl ? { albumArtUrl: downloaded.albumArtUrl } : {}),
      ...(selectedSongUrl ? { selectedSongUrl } : {}),
      ...(searchSelection ? { searchSelection: JSON.stringify(searchSelection) } : {}),
    } as any;
    downloadedFilePath = downloaded.downloadedFilePath;
    downloadedSongTitle = downloaded.songTitle;
    downloadedAlbumArtUrl = downloaded.albumArtUrl;
  } else if (input.action === 'list_google_accounts') {
    data = await runListGoogleAccounts(nav.windowId, input.continueUrl || `${BASE_URL}`);
  } else if (input.action === 'google_login_assist') {
    data = await runGoogleLoginAssist(
      nav.windowId,
      input.continueUrl || `${BASE_URL}`,
      input.forceRelogin
    );
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Suno view') : undefined;

  const output: SunoToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    songUrl: input.songUrl,
    songId: input.songId,
    resultSongUrl,
    resultSongId,
    url: nav.url,
    title: nav.title,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    ...(input.action === 'download_audio' && downloadedFilePath ? { downloadedFilePath } : {}),
    ...(input.action === 'download_audio' && downloadedSongTitle
      ? { songTitle: downloadedSongTitle }
      : {}),
    ...(input.action === 'download_audio' && downloadedAlbumArtUrl
      ? { albumArtUrl: downloadedAlbumArtUrl }
      : {}),
    view,
    data,
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_suno] Failed:', error);
  const errorMessage = error instanceof Error ? error.message : String(error);
  const errorStack = error instanceof Error ? error.stack : undefined;
  const rawInput = (() => {
    try {
      return resolveToolInput();
    } catch {
      return {};
    }
  })();
  const actionGuess = parseString((rawInput as any).action) || 'generate_song';
  const output: SunoToolOutput = {
    success: false,
    action: actionGuess as any,
    error: errorMessage,
    data: {
      errorDetails: JSON.stringify({
        message: errorMessage,
        stack: errorStack,
        hint: errorMessage.includes('IPC config not found')
          ? 'The desktop app may not be running. Ensure Aglit AI is running before using this tool.'
          : errorMessage.includes('windowId missing')
            ? 'Browser navigation failed. The browser may not have opened correctly.'
            : errorMessage.includes('prompt or lyrics')
              ? 'You must provide either a prompt or lyrics to generate a song.'
              : 'An unexpected error occurred. Check the error message for details.',
      }),
    },
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
