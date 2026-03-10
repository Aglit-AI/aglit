#!/usr/bin/env -S npx ts-node
import type { GrokToolInput, GrokToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import {
  runTool,
  sleep,
  unwrapToolResult,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
} from './shared/runtime';
import {
  grokImagineSubmissionLooksStarted,
  type GrokImagineComposerSnapshot,
} from './imagine-submit-heuristics';
import { runCheckLoginAction } from './actions/check-login';
import { runCheckResultAction } from './actions/check-result';
import { runUploadImageAction } from './actions/upload-image';
import { runSubmitPromptAction } from './actions/submit-prompt';
import { runAskAction } from './actions/ask';
import { runNewChatAction } from './actions/new-chat';
import { runSearchConversationsAction } from './actions/search-conversations';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';
import { runListGoogleAccountsAction } from './actions/list-google-accounts';
import { runSignInAssistAction } from './actions/sign-in-assist';
import { runImagineAction } from './actions/imagine';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

type GrokAction =
  | GrokToolInput['action']
  | 'send_message'
  | 'generate_image'
  | 'generate_video'
  | 'google_login_assist'
  | 'list_google_accounts'
  | 'sign_in_assist'
  | 'check_login'
  | 'check_result'
  | 'upload_image'
  | 'submit_prompt'
  | 'upload_image_only'
  | 'submit_prompt_only';
type LegacyGrokActionAlias =
  | 'upload_image_only'
  | 'submit_prompt_only'
  | 'send_message'
  | 'generate_image'
  | 'generate_video';
type CanonicalGrokAction = Exclude<GrokAction, LegacyGrokActionAlias>;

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

const BASE_URL = 'https://grok.com';
const GOOGLE_ACCOUNT_CHOOSER_URL = 'https://accounts.google.com/AccountChooser';
const DEFAULT_WAIT_MS = 1200;
const INTERNAL_TOOL_CALL_HIDDEN = true;

type BrowserTabSummary = {
  url?: string;
  title?: string;
  active?: boolean;
  tabId?: number;
  index?: number;
};

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseTabId = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = Math.trunc(value);
    return normalized >= 0 ? normalized : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) {
      return undefined;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return undefined;
    }
    return parsed >= 0 ? parsed : undefined;
  }
  return undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const buildBrowserTargetArgs = (
  windowId: string,
  tabIdOverride?: number
): { windowId: string; tabId?: number } => {
  const tabId =
    typeof tabIdOverride === 'number' && Number.isFinite(tabIdOverride) ? tabIdOverride : undefined;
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

    // Always prefer the newest matching tab (highest index/tabId) to avoid grabbing
    // the user's foreground tab during background automation.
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

  return tabs.find(tab => tab.active) || tabs[tabs.length - 1];
};

type NormalizedInput = Omit<GrokToolInput, 'action'> & {
  action: CanonicalGrokAction;
  waitMs: number;
  returnView: boolean;
  openFirst: boolean;
  browserProfileId?: string;
  tabId?: number;
  imagineType?: 'image' | 'video';
  generationTimeoutMs: number;
  downloadResult: boolean;
  downloadResultTimeoutMs: number;
  autoPlayResult: boolean;
  startImageUrl?: string;
  startImageFilePath?: string;
  continueUrl?: string;
  forceRelogin: boolean;
  signInMethod: 'google' | 'password' | 'auto';
  usernameOrEmail?: string;
  password?: string;
  submitSignIn: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const parsedAction = (parseString(raw.action) || 'open') as GrokAction;
  const allowed: GrokAction[] = [
    'open',
    'ask',
    'send_message',
    'imagine',
    'generate_image',
    'generate_video',
    'check_login',
    'check_result',
    'upload_image',
    'submit_prompt',
    'upload_image_only',
    'submit_prompt_only',
    'search_conversations',
    'new_chat',
    'open_settings',
    'google_login_assist',
    'list_google_accounts',
    'sign_in_assist',
  ];
  if (!allowed.includes(parsedAction)) {
    throw new Error(`Unsupported action "${parsedAction}".`);
  }
  const action: CanonicalGrokAction =
    parsedAction === 'upload_image_only'
      ? 'upload_image'
      : parsedAction === 'submit_prompt_only'
        ? 'submit_prompt'
        : parsedAction === 'send_message'
          ? 'ask'
          : parsedAction === 'generate_image' || parsedAction === 'generate_video'
            ? 'imagine'
            : (parsedAction as CanonicalGrokAction);

  const waitMs = parseNumber(raw.waitMs);
  const imagineTypeRaw = parseString(raw.imagineType);
  const imagineTypeFromAction =
    parsedAction === 'generate_video'
      ? 'video'
      : parsedAction === 'generate_image'
        ? 'image'
        : undefined;
  const imagineType =
    imagineTypeFromAction ||
    (imagineTypeRaw === 'video' ? 'video' : imagineTypeRaw === 'image' ? 'image' : undefined);
  const generationTimeoutMsRaw = parseNumber(raw.generationTimeoutMs);
  // Prefer quick best-effort completion; callers/LLMs can issue follow-up recovery.
  const defaultGenerationTimeoutMs = imagineType === 'video' ? 120000 : 60000;
  const generationTimeoutMs =
    generationTimeoutMsRaw && generationTimeoutMsRaw >= 1000
      ? Math.min(generationTimeoutMsRaw, 300000)
      : defaultGenerationTimeoutMs;
  const downloadResult = parseBoolean((raw as any).downloadResult) ?? true;
  const downloadResultTimeoutMsRaw = parseNumber((raw as any).downloadResultTimeoutMs);
  const defaultDownloadResultTimeoutMs =
    imagineType === 'video'
      ? Math.min(generationTimeoutMs, 120000)
      : Math.min(generationTimeoutMs, 90000);
  const downloadResultTimeoutMs =
    downloadResultTimeoutMsRaw && downloadResultTimeoutMsRaw >= 1000
      ? Math.min(downloadResultTimeoutMsRaw, 300000)
      : defaultDownloadResultTimeoutMs;
  const autoPlayResult = parseBoolean((raw as any).autoPlayResult) ?? true;
  const signInMethodRaw = parseString((raw as any).signInMethod);
  const signInMethod =
    signInMethodRaw === 'google' || signInMethodRaw === 'password' ? signInMethodRaw : 'auto';
  const prompt = parseString(raw.prompt) || parseString((raw as any).message);
  const usernameOrEmail =
    parseString((raw as any).usernameOrEmail) ||
    parseString((raw as any).email) ||
    parseString((raw as any).username);
  const submitSignIn = parseBoolean((raw as any).submitSignIn) ?? true;
  return {
    action,
    prompt,
    imagineType,
    generationTimeoutMs,
    downloadResult,
    downloadResultTimeoutMs,
    autoPlayResult,
    startImageUrl: parseString((raw as any).startImageUrl),
    startImageFilePath: parseString((raw as any).startImageFilePath),
    continueUrl: parseString((raw as any).continueUrl),
    forceRelogin: parseBoolean((raw as any).forceRelogin) ?? false,
    signInMethod,
    usernameOrEmail,
    password: parseString((raw as any).password),
    submitSignIn,
    query: parseString(raw.query),
    windowId: parseString(raw.windowId),
    tabId: parseTabId((raw as any).tabId),
    browserProfileId: parseString(raw.browserProfileId),
    browserType: parseString(raw.browserType) as GrokToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    openFirst: parseBoolean(raw.openFirst) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const trackedTarget =
    input.windowId || typeof input.tabId === 'number'
      ? {
          ...(input.windowId ? { windowId: input.windowId } : {}),
          ...(typeof input.tabId === 'number' ? { tabId: input.tabId } : {}),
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
      ...(input.browserProfileId ? { browserProfileId: input.browserProfileId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId = navResult.windowId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }
  const tabs = await listBrowserTabs(windowId);
  const navResultTabId = parseTabId((navResult as any).tabId);
  const explicitTabId = parseTabId(input.tabId);
  const trackedTab = selectTrackedTab(tabs, parseString(navResult.url) || url, {
    preferNewestMatch: !Object.keys(trackedTarget).length,
  });
  const resolvedTabId =
    navResultTabId ??
    explicitTabId ??
    tabs.find(tab => tab.tabId === navResultTabId)?.tabId ??
    tabs.find(tab => tab.tabId === explicitTabId)?.tabId ??
    trackedTab?.tabId;
  const tabId = resolvedTabId;

  return {
    windowId,
    ...(typeof tabId === 'number' ? { tabId } : {}),
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const extractScriptResult = (result: unknown) => {
  if (!result || typeof result !== 'object') return result;
  const record = result as Record<string, unknown>;
  if (record.returnValue !== undefined) return record.returnValue;
  const structured = record.structuredResponse as Record<string, unknown> | undefined;
  if (structured && structured.result !== undefined) return structured.result;
  if (record.result !== undefined) return record.result;

  if (Array.isArray((record as { content?: unknown[] }).content)) {
    const textEntry = (record as { content: Array<{ type?: string; text?: string }> }).content.find(
      entry => entry.type === 'text' && typeof entry.text === 'string'
    );
    if (textEntry?.text) {
      try {
        const parsed = JSON.parse(textEntry.text);
        if (parsed && typeof parsed === 'object' && 'result' in parsed) {
          return (parsed as { result: unknown }).result;
        }
        return parsed;
      } catch {
        return textEntry.text;
      }
    }
  }

  return result;
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', ...buildBrowserTargetArgs(windowId), code },
    reason,
  });
  const result = unwrapToolResult(response);
  return extractScriptResult(result);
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
      return {
        url: parseString((result as any).url),
        title: parseString((result as any).title),
      };
    }
  } catch {
    // ignore
  }
  return {};
};

const listBrowserTabs = async (windowId: string): Promise<BrowserTabSummary[]> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'list_tabs', windowId },
      reason: 'List browser tabs for Grok login assist',
      timeoutMs: 60000,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any).tabs) ? (result as any).tabs : [];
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
    reason: 'Grok login assist: switch back to provider tab',
    timeoutMs: 60000,
  }).catch(() => null);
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
        background: true,
        active: false,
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

const clickLoginButton = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null; href?: string | null }> => {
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
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      typeof el.onclick === 'function' ||
      Number(el.tabIndex) >= 0
    );
  };
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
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
  if (!pick) return { found: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  const href = (pick.getAttribute?.('href') || '').trim();
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  const rect = pick.getBoundingClientRect();
  return {
    found: true,
    label: label || null,
    href: href || null,
    centerX: Math.round(rect.left + rect.width / 2),
    centerY: Math.round(rect.top + rect.height / 2),
    viewportWidth: Math.max(window.innerWidth || 0, document.documentElement?.clientWidth || 0),
    viewportHeight: Math.max(window.innerHeight || 0, document.documentElement?.clientHeight || 0),
  };
})()`;
  const result = await runBrowserScript(windowId, script, 'Grok login assist: click sign in');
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
          reason: 'Grok login assist: native click sign in',
          timeoutMs: 60000,
        });
        clicked = true;
      } catch {
        clicked = false;
      }
    }
    return {
      clicked,
      label: parseString((result as any).label) || null,
      href: parseString((result as any).href) || null,
    };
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
      role === 'button' ||
      role === 'link' ||
      cursor === 'pointer' ||
      typeof el.onclick === 'function' ||
      Number(el.tabIndex) >= 0
    );
  };
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"],div,span'))
    .filter((el) => isVisible(el) && isLikelyClickable(el));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const combined = [t, aria, title].join(' ');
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
  const result = await runBrowserScript(
    windowId,
    script,
    `Grok login assist: click continue with ${provider}`
  );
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
          reason: `Grok login assist: native click continue with ${provider}`,
          timeoutMs: 60000,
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

const clickContinueWithGoogle = async (windowId: string) =>
  clickContinueWithProvider(windowId, 'google');

const clickSignOutButton = async (
  windowId: string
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
  const result = await runBrowserScript(windowId, script, 'Grok login assist: click sign out');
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
          reason: 'Grok login assist: native click sign out',
          timeoutMs: 60000,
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
const checkGrokLoginState = async (
  windowId: string
): Promise<{ loggedOut: boolean; reason?: string }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const body = lower(document.body?.innerText || '');
  const host = lower(location.hostname || '');
  const title = lower(document.title || '');
  if (host.includes('accounts.google.com')) {
    if (title.includes('error 400') || title.includes('bad request')) {
      return { loggedOut: true, reason: 'google_account_chooser_bad_request' };
    }
    return { loggedOut: true, reason: 'google_intermediary' };
  }
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"],div,span'));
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
  const result = await runBrowserScript(windowId, script, 'Grok login assist: check login state');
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
    'Grok login assist: list Google accounts'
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
          reason: 'Grok login assist: select Google account',
          timeoutMs: 60000,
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
  const clickedLogin = await clickLoginButton(windowId);
  await sleep(700);
  let pageInfo = await getPageInfo(
    windowId,
    'Grok login assist page info after initial sign-in click'
  );
  let loginState = await checkGrokLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));
  const loginHref = clickedLogin.href
    ? new URL(clickedLogin.href, BASE_URL).toString()
    : `${BASE_URL}/sign-in`;
  const stillOnLoggedOutLanding =
    loginState.loggedOut &&
    matchesContinueUrlHost(pageInfo.url, BASE_URL) &&
    !/accounts\.google\.com/i.test(pageInfo.url || '');

  if ((!clickedLogin.clicked && clickedLogin.href) || stillOnLoggedOutLanding) {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        ...buildBrowserTargetArgs(windowId),
        url: loginHref,
        openInBackground: true,
        background: true,
        active: false,
      },
      reason: 'Grok login assist: open xAI sign-in page',
      timeoutMs: 60000,
    }).catch(() => null);
    await sleep(900);
    pageInfo = await getPageInfo(windowId, 'Grok login assist page info after direct sign-in nav');
    loginState = await checkGrokLoginState(windowId).catch(() => ({
      loggedOut: false,
      reason: undefined,
    }));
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
    await sleep(300);
  }

  pageInfo = await getPageInfo(windowId, 'Grok login assist page info after provider selection');
  loginState = await checkGrokLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));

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
  const stuckOnProviderSignIn =
    loginState.loggedOut &&
    matchesContinueUrlHost(pageInfo.url, BASE_URL) &&
    /sign-?in/i.test(pageInfo.url || '');

  const accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: true }).catch(
    () => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    })
  );
  pageInfo = await getPageInfo(windowId, 'Grok login assist page info');
  if (accountPick.selected) {
    selectedProvider = 'google';
    await sleep(900);
    pageInfo = await getPageInfo(windowId, 'Grok login assist page info after selection');
    if (
      /google\./i.test(pageInfo.url || '') &&
      !matchesContinueUrlHost(pageInfo.url, continueUrl) &&
      (await switchBackToContinueTab(windowId, continueUrl))
    ) {
      pageInfo = await getPageInfo(windowId, 'Grok login assist page info after tab return');
    }
    if (
      /google\./i.test(pageInfo.url || '') &&
      !matchesContinueUrlHost(pageInfo.url, continueUrl)
    ) {
      await navigateBackToContinueUrl(
        windowId,
        continueUrl,
        'Grok login assist: return to provider after Google account selection'
      );
      pageInfo = await getPageInfo(windowId, 'Grok login assist page info after provider return');
    }
  }

  loginState = await checkGrokLoginState(windowId).catch(() => ({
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

  // Best-effort settle pass only; avoid long in-tool recovery loops.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const onGoogleIntermediary =
      /google\./i.test(pageInfo.url || '') && !matchesContinueUrlHost(pageInfo.url, continueUrl);
    if (!loginState.loggedOut && !onGoogleIntermediary) {
      break;
    }

    await sleep(900);

    if (attempt === 0 && onGoogleIntermediary) {
      await switchBackToContinueTab(windowId, continueUrl).catch(() => false);
    }

    pageInfo = await getPageInfo(windowId, 'Grok login assist settle check');
    loginState = await checkGrokLoginState(windowId).catch(() => ({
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
      url: GOOGLE_ACCOUNT_CHOOSER_URL,
      openInBackground: true,
      background: true,
      active: false,
    },
    reason: 'Grok login assist: open Google Account Chooser for account listing',
    timeoutMs: 60000,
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
  let pageInfo = await getPageInfo(windowId, 'Grok account listing page info');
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
        url: GOOGLE_ACCOUNT_CHOOSER_URL,
        openInBackground: true,
        background: true,
        active: false,
      },
      reason: 'Grok account listing: recover Google AccountChooser from bad request',
      timeoutMs: 60000,
    }).catch(() => null);
    await sleep(700);
    accountPick = await selectGoogleAccountIfVisible(windowId, { autoSelect: false }).catch(() => ({
      chooserVisible: false,
      accountCount: 0,
      accounts: [],
      selected: false,
      selectedEmail: undefined as string | undefined,
    }));
    pageInfo = await getPageInfo(windowId, 'Grok account listing page info after recovery');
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

const fillPasswordLoginForm = async (params: {
  windowId: string;
  usernameOrEmail?: string;
  password?: string;
  submit: boolean;
}): Promise<Record<string, string>> => {
  const script = `(() => {
  const usernameOrEmail = ${JSON.stringify(params.usernameOrEmail || '')};
  const passwordValue = ${JSON.stringify(params.password || '')};
  const submit = ${params.submit ? 'true' : 'false'};
  const lower = (s) => (s || '').toLowerCase();
  const setInputValue = (el, value) => {
    if (!el || typeof value !== 'string') return false;
    const proto = Object.getPrototypeOf(el);
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  const allInputs = Array.from(document.querySelectorAll('input'));
  const emailInput =
    allInputs.find((el) => {
      const attrs = [el.type, el.name, el.id, el.placeholder, el.getAttribute('autocomplete')]
        .map((v) => lower(v || ''))
        .join(' ');
      return attrs.includes('email') || attrs.includes('user') || attrs.includes('login');
    }) ||
    document.querySelector('input[type="email"], input[autocomplete="username"]');
  const passwordInput =
    allInputs.find((el) => {
      const attrs = [el.type, el.name, el.id, el.placeholder, el.getAttribute('autocomplete')]
        .map((v) => lower(v || ''))
        .join(' ');
      return attrs.includes('password') || attrs.includes('pass');
    }) || document.querySelector('input[type="password"]');

  const emailFilled = !!usernameOrEmail && setInputValue(emailInput, usernameOrEmail);
  const passwordFilled = !!passwordValue && setInputValue(passwordInput, passwordValue);
  let submitted = false;
  let submitLabel = '';

  if (submit) {
    const form = (passwordInput && passwordInput.form) || (emailInput && emailInput.form) || null;
    let submitEl =
      (form &&
        form.querySelector(
          'button[type="submit"], input[type="submit"], button, [role="button"], [role="link"]'
        )) ||
      document.querySelector(
        'button[type="submit"], input[type="submit"], button, [role="button"], [role="link"]'
      );
    if (submitEl) {
      const txt = String(submitEl.textContent || submitEl.getAttribute?.('aria-label') || '').trim();
      submitLabel = txt;
      const combined = lower(
        (txt || '') +
          ' ' +
          (submitEl.getAttribute?.('aria-label') || '') +
          ' ' +
          (submitEl.getAttribute?.('title') || '')
      );
      if (
        combined.includes('sign in') ||
        combined.includes('log in') ||
        combined.includes('login') ||
        combined.includes('continue')
      ) {
        try {
          submitEl.click();
          submitted = true;
        } catch {
          submitted = false;
        }
      }
    }
    if (!submitted && form && typeof form.requestSubmit === 'function') {
      try {
        form.requestSubmit();
        submitted = true;
      } catch {
        submitted = false;
      }
    }
  }

  return {
    emailFieldFound: String(Boolean(emailInput)),
    passwordFieldFound: String(Boolean(passwordInput)),
    emailFilled: String(emailFilled),
    passwordFilled: String(passwordFilled),
    submitted: String(submitted),
    submitLabel: submitLabel || '',
  };
})()`;

  const result = await runBrowserScript(
    params.windowId,
    script,
    'Grok sign-in assist: fill username/password form'
  );
  const output = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  return {
    emailFieldFound: String(output.emailFieldFound || 'false'),
    passwordFieldFound: String(output.passwordFieldFound || 'false'),
    emailFilled: String(output.emailFilled || 'false'),
    passwordFilled: String(output.passwordFilled || 'false'),
    submitted: String(output.submitted || 'false'),
    submitLabel: parseString(output.submitLabel) || '',
  };
};

const runSignInAssist = async (
  input: NormalizedInput,
  windowId: string,
  continueUrl: string
): Promise<Record<string, string>> => {
  const tabsBefore = await listBrowserTabs(windowId);
  const clickedLogin = await clickLoginButton(windowId);
  await sleep(700);

  let clickedGoogle: { clicked: boolean; label?: string | null } = {
    clicked: false,
    label: null,
  };
  let passwordAssist: Record<string, string> | undefined;

  if (input.signInMethod === 'google' || input.signInMethod === 'auto') {
    clickedGoogle = await clickContinueWithGoogle(windowId);
    await sleep(900);
  }

  if (input.signInMethod === 'password' || input.signInMethod === 'auto') {
    passwordAssist = await fillPasswordLoginForm({
      windowId,
      usernameOrEmail: input.usernameOrEmail,
      password: input.password,
      submit: input.submitSignIn,
    }).catch(() => ({
      emailFieldFound: 'false',
      passwordFieldFound: 'false',
      emailFilled: 'false',
      passwordFilled: 'false',
      submitted: 'false',
      submitLabel: '',
    }));
  }

  const tabsAfter = await listBrowserTabs(windowId);
  const beforeSet = new Set(tabsBefore.map(tab => tab.url).filter(Boolean) as string[]);
  const newTabUrls = tabsAfter
    .map(tab => tab.url)
    .filter((url): url is string => Boolean(url))
    .filter(url => !beforeSet.has(url));
  const oauthUrl = newTabUrls.find(url => /accounts\.google\.com|oauth|auth/i.test(url)) || '';

  const accountPick =
    input.signInMethod === 'google' || input.signInMethod === 'auto'
      ? await selectGoogleAccountIfVisible(windowId, { autoSelect: true }).catch(() => ({
          chooserVisible: false,
          accountCount: 0,
          accounts: [],
          selected: false,
          selectedEmail: undefined as string | undefined,
        }))
      : { chooserVisible: false, accountCount: 0, accounts: [], selected: false };
  if (accountPick.selected) {
    await sleep(900);
  }

  const pageInfo = await getPageInfo(windowId, 'Grok sign-in assist page info');
  const loginState = await checkGrokLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));

  const needsUserAction =
    (Boolean(oauthUrl) && !accountPick.selected) ||
    loginState.loggedOut ||
    (passwordAssist?.submitted === 'false' && input.signInMethod === 'password');

  return {
    signInMethod: input.signInMethod,
    clickedLogin: String(clickedLogin.clicked),
    clickedLoginLabel: clickedLogin.label || '',
    clickedGoogle: String(clickedGoogle.clicked),
    clickedGoogleLabel: clickedGoogle.label || '',
    oauthUrl,
    currentUrl: pageInfo.url || '',
    currentTitle: pageInfo.title || '',
    loggedOut: String(loginState.loggedOut),
    loginReason: loginState.reason || '',
    usernameProvided: String(Boolean(input.usernameOrEmail)),
    passwordProvided: String(Boolean(input.password)),
    emailFieldFound: passwordAssist?.emailFieldFound || '',
    passwordFieldFound: passwordAssist?.passwordFieldFound || '',
    emailFilled: passwordAssist?.emailFilled || '',
    passwordFilled: passwordAssist?.passwordFilled || '',
    submitted: passwordAssist?.submitted || '',
    submitLabel: passwordAssist?.submitLabel || '',
    chooserVisible: String(accountPick.chooserVisible),
    googleAccountCount: String(accountPick.accountCount),
    googleAccounts: JSON.stringify(accountPick.accounts),
    selectedGoogleAccount: accountPick.selectedEmail || '',
    selectedGoogleAccountClicked: String(accountPick.selected),
    needsUserAction: String(needsUserAction),
  };
};

const captureBrowserView = async (
  windowId: string,
  reason: string
): Promise<{ screenshotPath?: string; pageHtmlPath?: string }> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'view', ...buildBrowserTargetArgs(windowId) },
    reason,
  });
  // NOTE: browser tools intentionally strip screenshotPath metadata, so extract the
  // session asset URI from the resource_link content instead.
  const toolResult = (response as any)?.data?.result ?? null;
  const content = Array.isArray(toolResult?.content) ? toolResult.content : [];
  const resource = content.find(
    (item: any) =>
      item &&
      item.type === 'resource_link' &&
      typeof item.uri === 'string' &&
      item.uri.trim().length > 0
  );
  const screenshotPath =
    resource && typeof resource.uri === 'string' && resource.uri.trim().length
      ? resource.uri.trim()
      : undefined;
  const result = unwrapToolResult(response) || {};
  return {
    pageHtmlPath:
      typeof result.pageHtmlPath === 'string' && result.pageHtmlPath.trim().length
        ? result.pageHtmlPath
        : undefined,
    screenshotPath,
  };
};

const ensureActiveConversation = async (windowId: string) => {
  const script = `(() => {
  const links = Array.from(document.querySelectorAll('a[href^="/c/"]'));
  if (!links.length) return { opened: false, reason: 'no_links' };
  const pick = links.find(link => {
    const text = (link.textContent || '').toLowerCase();
    return text && !text.includes('ended');
  }) || links[0];
  pick.click();
  return { opened: true, href: pick.getAttribute('href') };
})()`;

  return runBrowserScript(windowId, script, 'Ensure Grok conversation');
};

const findStartImageInputSelector = async (windowId: string) => {
  const script = `(() => {
  const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
  if (!inputs.length) {
    return { found: false, reason: 'no_file_input' };
  }

  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch {
      return false;
    }
  };

  // Prefer visible inputs, but allow hidden ones too since upload controls are often hidden.
  const pick = inputs.find(isVisible) || inputs[0];
  pick.setAttribute('data-aglit-start-image', '1');
  return { found: true, selector: 'input[data-aglit-start-image="1"]', total: inputs.length };
})()`;

  return runBrowserScript(windowId, script, 'Find Grok start image input');
};

const downloadFileToSession = async (params: {
  windowId: string;
  url: string;
  fileName: string;
  timeoutMs: number;
}) => {
  const start = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'download_file',
      ...buildBrowserTargetArgs(params.windowId),
      url: params.url,
      file_name: params.fileName,
    },
    reason: 'Download start image',
    timeoutMs: 60000,
  });
  const startMeta = unwrapToolResult(start) || {};
  const extractText = (val: any): string => {
    if (!val) return '';
    if (typeof val === 'string') return val;
    if (Array.isArray(val?.content)) {
      const t = val.content.find((c: any) => c && typeof c === 'object' && c.type === 'text')?.text;
      return typeof t === 'string' ? t : '';
    }
    return '';
  };

  // `download_file` must return a download stream id; DO NOT fall back to tab/window stream ids.
  let streamId =
    (typeof (startMeta as any).downloadStreamId === 'string' &&
    (startMeta as any).downloadStreamId.trim().length
      ? (startMeta as any).downloadStreamId.trim()
      : typeof (startMeta as any).streamId === 'string' &&
          (startMeta as any).streamId.trim().length &&
          !/^\d+$/.test((startMeta as any).streamId.trim()) &&
          !/^(window|display):\d+(?::|$)/i.test((startMeta as any).streamId.trim())
        ? (startMeta as any).streamId.trim()
        : '') || '';

  if (!streamId) {
    const text = extractText(startMeta);
    const m = text.match(/Stream ID:\s*([A-Za-z0-9._:-]+)/i);
    if (m) streamId = m[1];
  }
  if (!streamId) {
    throw new Error('Download did not return a streamId.');
  }

  const deadline = Date.now() + Math.max(1000, params.timeoutMs);
  while (Date.now() < deadline) {
    const progress = await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'check_download_progress',
        streamId,
      },
      reason: 'Wait for start image download',
      timeoutMs: 60000,
    });
    const meta = unwrapToolResult(progress) || {};
    const status = typeof (meta as any).status === 'string' ? (meta as any).status : null;
    if (status === 'completed') {
      const filePath = typeof (meta as any).filePath === 'string' ? (meta as any).filePath : null;
      if (filePath && filePath.trim().length > 0) {
        return filePath.trim();
      }
      const text = extractText(meta);
      throw new Error(
        `Download completed but filePath missing.${text ? ` Tool said: ${text.slice(0, 200)}` : ''}`
      );
    }
    if (status === 'error') {
      const errorText =
        typeof (meta as any).error === 'string'
          ? (meta as any).error
          : typeof (meta as any).message === 'string'
            ? (meta as any).message
            : 'unknown_error';
      throw new Error(`Start image download failed (${errorText}).`);
    }
    await sleep(1200);
  }

  throw new Error(`Download timed out after ${params.timeoutMs}ms.`);
};

const guessDownloadFileName = (params: { url: string; imagineType: 'image' | 'video' }): string => {
  const lower = params.url.toLowerCase();
  const ext =
    params.imagineType === 'video'
      ? lower.includes('.webm')
        ? 'webm'
        : lower.includes('.mov')
          ? 'mov'
          : 'mp4'
      : lower.includes('.webp')
        ? 'webp'
        : lower.includes('.jpg') || lower.includes('.jpeg')
          ? 'jpg'
          : 'png';
  return params.imagineType === 'video'
    ? `grok-generated-video.${ext}`
    : `grok-generated-image.${ext}`;
};

const downloadFileViaDirectFetch = async (params: {
  url: string;
  fileName: string;
  timeoutMs: number;
}): Promise<string> => {
  const fetchFn = (globalThis as any).fetch as
    | ((input: string, init?: Record<string, unknown>) => Promise<any>)
    | undefined;
  if (typeof fetchFn !== 'function') {
    throw new Error('fetch is unavailable');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, params.timeoutMs));
  try {
    const response = await fetchFn(params.url, {
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response || response.ok !== true) {
      const status = response && typeof response.status === 'number' ? response.status : 'unknown';
      throw new Error(`status=${status}`);
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length < 1024) {
      throw new Error('downloaded payload too small');
    }
    const safeName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const outputPath = path.join(
      os.tmpdir(),
      `grok-direct-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`
    );
    await fs.writeFile(outputPath, buffer);
    return outputPath;
  } finally {
    clearTimeout(timer);
  }
};

const downloadImageViaDataUrl = async (params: {
  windowId: string;
  imageUrl: string;
  fileName: string;
  timeoutMs: number;
}): Promise<string> => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      ...buildBrowserTargetArgs(params.windowId),
      url: params.imageUrl,
      openInBackground: true,
      background: true,
      active: false,
    },
    reason: 'Open start image URL',
    timeoutMs: 60000,
  });
  await sleep(800);

  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'execute_javascript',
      ...buildBrowserTargetArgs(params.windowId),
      download_file_name: params.fileName,
      auto_download_data_url: true,
      timeout: Math.min(Math.max(params.timeoutMs, 1000), 60000),
      code: `(() => {
  const img = document.querySelector('img');
  if (!img) return { ok: false, reason: 'no_img_element', href: location.href };
  const canvas = document.createElement('canvas');
  const w = img.naturalWidth || img.width || 0;
  const h = img.naturalHeight || img.height || 0;
  if (!w || !h) return { ok: false, reason: 'no_dimensions', w, h };
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return { ok: false, reason: 'no_canvas_context' };
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL('image/png');
})()`,
    },
    reason: 'Convert start image to data URL',
    timeoutMs: 60000,
  });

  const meta = unwrapToolResult(response) || {};
  const download = (meta as any)?.structuredResponse?.download as
    | { filePath?: string; fileName?: string; streamId?: string }
    | undefined;
  const filePath = typeof download?.filePath === 'string' ? download.filePath.trim() : '';
  if (!filePath) {
    throw new Error('Failed to auto-save start image data URL (missing download.filePath).');
  }
  return filePath;
};

const prepareStartImage = async (params: {
  windowId: string;
  startImageUrl?: string;
  startImageFilePath?: string;
}): Promise<{ filePath: string; source: 'url' | 'data_url' | 'file' } | null> => {
  const filePath =
    typeof params.startImageFilePath === 'string' && params.startImageFilePath.trim().length > 0
      ? params.startImageFilePath.trim()
      : null;
  if (filePath) {
    return { filePath, source: 'file' };
  }

  const url =
    typeof params.startImageUrl === 'string' && params.startImageUrl.trim().length > 0
      ? params.startImageUrl.trim()
      : null;
  if (!url) {
    return null;
  }

  try {
    const downloaded = await downloadFileToSession({
      windowId: params.windowId,
      url,
      fileName: 'grok-start-image',
      timeoutMs: 60000,
    });
    return { filePath: downloaded, source: 'url' };
  } catch {
    const downloaded = await downloadImageViaDataUrl({
      windowId: params.windowId,
      imageUrl: url,
      fileName: 'grok-start-image.png',
      timeoutMs: 45000,
    });
    return { filePath: downloaded, source: 'data_url' };
  }
};

const uploadStartImage = async (params: { windowId: string; filePath: string }) => {
  const verifyAttachment = async () => {
    const fileName = path.basename(params.filePath).toLowerCase();
    const script = `(() => {
  const lower = (value) => String(value || '').toLowerCase();
  const fileName = ${JSON.stringify(fileName)};
  const bodyText = lower(document.body?.innerText || '');
  const hasFileName = !!fileName && bodyText.includes(fileName);
  const fileInputs = Array.from(document.querySelectorAll('input[type=\"file\"]'));
  const selectedFiles = fileInputs.flatMap(input => {
    try {
      const files = input.files ? Array.from(input.files) : [];
      return files.map(file => lower(file?.name || ''));
    } catch {
      return [];
    }
  });
  const hasSelectedFile = selectedFiles.length > 0;
  const selectedFileNameMatch = !!fileName && selectedFiles.some(name => name.includes(fileName));
  const hasPreview = Boolean(
    document.querySelector(
      'img[src^=\"blob:\"], img[src^=\"data:\"], [data-testid*=\"attachment\" i], [data-testid*=\"upload\" i], [class*=\"attachment\" i], [aria-label*=\"attachment\" i]'
    )
  );
  const pendingUpload = Boolean(
    document.querySelector('[aria-busy=\"true\"], [role=\"progressbar\"], [aria-label*=\"uploading\" i]')
  );
  return {
    hasFileName,
    hasPreview,
    hasSelectedFile,
    selectedFileNameMatch,
    pendingUpload,
    attached: hasFileName || hasPreview || hasSelectedFile || selectedFileNameMatch,
  };
})()`;
    const result = await runBrowserScript(
      params.windowId,
      script,
      'Verify Grok start image attachment'
    ).catch(() => null);
    return result && typeof result === 'object'
      ? (result as {
          hasFileName?: boolean;
          hasPreview?: boolean;
          hasSelectedFile?: boolean;
          selectedFileNameMatch?: boolean;
          pendingUpload?: boolean;
          attached?: boolean;
        })
      : {
          attached: false,
          hasFileName: false,
          hasPreview: false,
          hasSelectedFile: false,
          selectedFileNameMatch: false,
          pendingUpload: false,
        };
  };

  const selectorInfo = await findStartImageInputSelector(params.windowId);
  const selector =
    selectorInfo &&
    typeof selectorInfo === 'object' &&
    typeof (selectorInfo as any).selector === 'string'
      ? ((selectorInfo as any).selector as string)
      : 'input[type=\"file\"]';

  const response = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'select_file',
      ...buildBrowserTargetArgs(params.windowId),
      selector,
      filePath: params.filePath,
    },
    reason: 'Upload start image to Grok imagine',
    timeoutMs: 60000,
  });
  const meta = unwrapToolResult(response) || {};

  // Fail fast when file selection succeeded mechanically but attachment evidence never appears.
  const deadline = Date.now() + 6000;
  let verification = await verifyAttachment();
  while (!verification.attached && verification.pendingUpload && Date.now() < deadline) {
    await sleep(450);
    verification = await verifyAttachment();
  }
  if (!verification.attached) {
    throw new Error('Grok start image upload did not show attachment evidence.');
  }

  return { selector, meta, verification };
};

const captureView = async (appId: string | undefined, reason: string): Promise<ViewSummary> => {
  if (!appId) return {};
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'view', appId },
    reason,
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

const captureStartImage = async (
  appId: string | undefined,
  reason: string
): Promise<string | undefined> => {
  if (!appId) return undefined;
  const response = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'screenshot', appId, format: 'png' },
    reason,
  });
  const result = unwrapToolResult(response) || {};
  return typeof result.screenshotPath === 'string' && result.screenshotPath.trim().length
    ? result.screenshotPath
    : undefined;
};

const sendPromptViaDesktop = async (params: {
  windowId: string;
  appId?: string;
  prompt: string;
}) => {
  if (params.appId) {
    await runTool({
      toolName: 'p1_desktop',
      args: { action: 'focus', appId: params.appId },
      reason: 'Focus Grok window',
    });
  }

  await runBrowserScript(
    params.windowId,
    `(() => {
  const input = document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (!input) return { focused: false };
  input.scrollIntoView({ block: 'center', inline: 'center' });
  input.focus();
  if (document.execCommand) {
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
  } else {
    input.textContent = '';
  }
  return { focused: true };
})()`,
    'Focus Grok input'
  );

  await runTool({
    toolName: 'p1_desktop',
    args: { action: 'type', text: params.prompt, submit_command: true },
    reason: 'Type Grok prompt',
  });

  return { sent: true, method: 'desktop' };
};

const getImagineComposerSnapshot = async (
  windowId: string
): Promise<GrokImagineComposerSnapshot> => {
  const script = `(() => {
  const input =
    document.querySelector('textarea') ||
    document.querySelector('div[contenteditable="true"][role="textbox"]') ||
    document.querySelector('[contenteditable="true"]') ||
    document.querySelector('input[type="text"]');

  const inputText =
    input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement
      ? input.value || ''
      : ((input && input.textContent) || '');

  const pendingUpload = Boolean(
    document.querySelector(
      '[aria-busy="true"], [role="progressbar"], [data-testid*="upload" i], [aria-label*="uploading" i], [aria-label*="preparing" i]'
    )
  );

  const generationActive = Array.from(document.querySelectorAll('button, [role="button"], [aria-live], [class*="spinner" i]'))
    .some(el => {
      if (!(el instanceof HTMLElement)) return false;
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('title') ||
        el.textContent ||
        ''
      ).trim().toLowerCase();
      return (
        label.includes('stop') ||
        label.includes('cancel generation') ||
        label.includes('creating') ||
        label.includes('generating') ||
        label.includes('rendering')
      );
    });

  return {
    inputText,
    inputLength: (inputText || '').trim().length,
    generationActive,
    pendingUpload,
  };
})()`;

  const result = await runBrowserScript(windowId, script, 'Read Grok imagine composer state');
  const record = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  return {
    inputText: typeof record.inputText === 'string' ? record.inputText : '',
    inputLength: typeof record.inputLength === 'number' ? record.inputLength : 0,
    generationActive: record.generationActive === true,
    pendingUpload: record.pendingUpload === true,
  };
};

const waitForImagineComposerReady = async (windowId: string, timeoutMs = 3000): Promise<void> => {
  const deadline = Date.now() + Math.max(500, timeoutMs);
  while (Date.now() < deadline) {
    const state = await getImagineComposerSnapshot(windowId).catch(() => null);
    if (state && !state.pendingUpload) {
      return;
    }
    await sleep(400);
  }
};

const sendPrompt = async (windowId: string, prompt: string, appId?: string) => {
  const script = `(() => {
  const input = document.querySelector(
    'textarea[placeholder], textarea, ' +
    'div[contenteditable="true"][role="textbox"], ' +
    '[contenteditable="true"][aria-label], ' +
    '[contenteditable="true"][data-placeholder], ' +
    '[contenteditable="true"]'
  );
  if (!input) {
    return { sent: false };
  }
  const text = ${JSON.stringify(prompt)};

  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.value = text;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    input.focus();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(false);
      selection.addRange(range);
    }
    if (document.execCommand) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, text);
    } else {
      input.textContent = text;
    }
    input.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, cancelable: true, data: text, inputType: 'insertText' })
    );
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const button = document.querySelector(
    'button[aria-label="Submit"], button[aria-label*="Send" i], ' +
    'button[data-testid="send-button"], button[data-testid*="submit" i], ' +
    'button[type="submit"], form button:last-of-type'
  );
  const disabled = button instanceof HTMLButtonElement
    ? (button.disabled || button.getAttribute('aria-disabled') === 'true')
    : null;
  if (button instanceof HTMLButtonElement) {
    button.click();
    return { sent: true, method: 'button', disabled };
  }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { sent: true, method: 'enter', disabled };
})()`;

  const attempt = async () => runBrowserScript(windowId, script, 'Send Grok prompt');
  let result = await attempt();
  if (!result || typeof result !== 'object') {
    return {
      sent: false,
      error: 'send_script_failed',
    };
  }

  // If no input found (page may not be ready yet), retry a few times before giving up.
  if (
    (result as Record<string, unknown>).sent === false &&
    !(result as Record<string, unknown>).error
  ) {
    for (let retry = 0; retry < 3; retry++) {
      await sleep(600);
      const retryResult = await attempt();
      if (!retryResult || typeof retryResult !== 'object') break;
      result = retryResult;
      if ((result as Record<string, unknown>).sent !== false) break;
    }
  }

  if ('disabled' in result) {
    const disabled = Boolean((result as { disabled?: boolean | null }).disabled);
    if (disabled) {
      await ensureActiveConversation(windowId);
      await sleep(DEFAULT_WAIT_MS);
      result = await attempt();
      if (!result || typeof result !== 'object') {
        return {
          sent: false,
          error: 'send_script_failed_after_recover',
        };
      }
      const stillDisabled =
        'disabled' in result ? Boolean((result as { disabled?: boolean | null }).disabled) : false;
      if (stillDisabled) {
        return sendPromptViaDesktop({ windowId, appId, prompt });
      }
    }
  }

  return result;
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
  if (${openFirst ? 'true' : 'false'} && firstMatchEl) {
    firstMatchEl.click();
    opened = true;
  }

  return { query: ${JSON.stringify(query)}, count: matches.length, matches, opened };
})()`;

  return runBrowserScript(windowId, script, 'Search Grok conversations');
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/\"]',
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

  return runBrowserScript(windowId, script, 'Open Grok new chat');
};

const startImagine = async (params: {
  windowId: string;
  prompt: string;
  imagineType: 'image' | 'video';
}) => {
  const baseline = await getImagineComposerSnapshot(params.windowId).catch(() => ({
    inputText: '',
    inputLength: 0,
    generationActive: false,
    pendingUpload: false,
  }));
  const script = `(() => {
  const desired = ${JSON.stringify(params.imagineType)};

  const clickByText = (texts) => {
    const candidates = Array.from(document.querySelectorAll('button,[role="tab"],[role="button"],a'));
    for (const el of candidates) {
      const t = (el.textContent || '').trim().toLowerCase();
      if (!t) continue;
      if (texts.some(x => t === x || t.includes(x))) {
        el.click();
        return { clicked: true, text: t };
      }
    }
    return { clicked: false };
  };

  // Best-effort mode selection (UI varies). Don't fail if not found.
  if (desired === 'video') {
    clickByText(['video', 'animate', 'animation']);
  } else {
    clickByText(['image', 'images', 'photo', 'picture']);
  }

  const input =
    document.querySelector('textarea') ||
    document.querySelector('div[contenteditable="true"][role="textbox"]') ||
    document.querySelector('[contenteditable="true"]') ||
    document.querySelector('input[type="text"]');

  if (!input) {
    const login = Array.from(document.querySelectorAll('button,a')).some(el =>
      ((el.textContent || '')).toLowerCase().includes('sign in') ||
      ((el.textContent || '')).toLowerCase().includes('log in')
    );
    return { started: false, reason: login ? 'not_logged_in_or_blocked' : 'no_prompt_input' };
  }

  const text = ${JSON.stringify(params.prompt)};
  if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
    input.focus();
    input.value = text;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  } else {
    input.focus();
    if (document.execCommand) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, text);
    } else {
      input.textContent = text;
    }
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const isVisible = (el) => {
    try {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch {
      return false;
    }
  };

  const hasGenerateIntent = (el) => {
    const aria = (el.getAttribute && (el.getAttribute('aria-label') || '')) || '';
    const testid = (el.getAttribute && (el.getAttribute('data-testid') || '')) || '';
    const t = ((el.textContent || '')).trim();
    const hay = (aria + ' ' + testid + ' ' + t).toLowerCase();
    return (
      hay.includes('generate') ||
      hay.includes('create') ||
      hay.includes('imagine') ||
      hay.includes('make') ||
      hay.includes('go')
    );
  };

  const form = (input instanceof Element) ? input.closest('form') : null;
  if (form) {
    try {
      const submit = form.querySelector('button[type="submit"], input[type="submit"]');
      if (submit && isVisible(submit)) {
        submit.click();
        return { started: true, method: 'form_submit_click' };
      }
      if (typeof form.requestSubmit === 'function') {
        form.requestSubmit();
        return { started: true, method: 'form_requestSubmit' };
      }
    } catch {
      // continue to button scan
    }
  }

  const candidates = Array.from(document.querySelectorAll('button,[role="button"],a,input[type="submit"]'))
    .filter(isVisible);
  const generate = candidates.find(el => hasGenerateIntent(el));

  if (generate) {
    const disabled =
      (generate instanceof HTMLButtonElement && (generate.disabled || generate.getAttribute('aria-disabled') === 'true')) ||
      (generate instanceof HTMLInputElement && generate.disabled) ||
      (generate.getAttribute && generate.getAttribute('aria-disabled') === 'true') ||
      false;
    generate.click();
    return {
      started: true,
      method: 'click',
      disabled,
      label: (generate.textContent || '').trim(),
      ariaLabel: (generate.getAttribute && generate.getAttribute('aria-label')) || null,
    };
  }

  // Last resort: try keyboard submits (some UIs only respond to enter combos).
  try {
    const el = input instanceof HTMLElement ? input : null;
    if (el) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, ctrlKey: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, metaKey: true }));
      return { started: true, method: 'enter_fallback' };
    }
  } catch {
    // ignore
  }

  const loginWall = candidates.some(el => ((el.textContent || '')).toLowerCase().includes('sign in') || ((el.textContent || '')).toLowerCase().includes('log in'));
  return {
    started: false,
    reason: loginWall ? 'not_logged_in_or_blocked' : 'no_generate_button',
    debug: candidates.slice(0, 20).map(el => ({
      tag: (el.tagName || '').toLowerCase(),
      text: ((el.textContent || '')).trim().slice(0, 80),
      aria: (el.getAttribute && el.getAttribute('aria-label')) || null,
      testid: (el.getAttribute && el.getAttribute('data-testid')) || null,
    })),
  };
})()`;

  const initialResult = await runBrowserScript(params.windowId, script, 'Start Grok imagine');
  // Best-effort confirmation only; avoid deep chained retries/fallback submits.
  await sleep(1200);
  const current = await getImagineComposerSnapshot(params.windowId).catch(() => null);
  if (current && grokImagineSubmissionLooksStarted(params.prompt, baseline, current)) {
    return initialResult;
  }
  const initialRecord =
    initialResult && typeof initialResult === 'object'
      ? (initialResult as Record<string, unknown>)
      : {};
  const reason =
    typeof initialRecord.reason === 'string' ? initialRecord.reason : 'submit_not_confirmed';
  return {
    ...initialRecord,
    started: false,
    reason,
  };
};

/**
 * Inject a MutationObserver into the page that records all img/video URLs added to the DOM
 * after this call. Use getNewImagineUrls() to retrieve them, cleanupImagineObserver() to teardown.
 */
const injectImagineObserver = async (windowId: string): Promise<void> => {
  await runBrowserScript(
    windowId,
    `(() => {
      if (window.__aglitImagineObs) return;
      window.__aglitNewUrls = new Set();
      window.__aglitImagineObs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          for (const node of Array.from(m.addedNodes)) {
            if (!(node instanceof Element)) continue;
            const imgs = node.nodeName === 'IMG' ? [node] : Array.from(node.querySelectorAll('img'));
            for (const img of imgs) {
              const url = img.currentSrc || img.src || '';
              if (url && !url.startsWith('data:') && !url.startsWith('blob:')) window.__aglitNewUrls.add(url);
            }
            const vids = node.nodeName === 'VIDEO' ? [node] : Array.from(node.querySelectorAll('video'));
            for (const v of vids) {
              const url = v.currentSrc || v.src || '';
              if (url && !url.startsWith('data:') && !url.startsWith('blob:')) window.__aglitNewUrls.add(url);
            }
          }
          // Also check attribute changes on existing img elements (src change = new URL)
          if (m.type === 'attributes' && m.target instanceof HTMLImageElement) {
            const url = m.target.currentSrc || m.target.src || '';
            if (url && !url.startsWith('data:') && !url.startsWith('blob:')) window.__aglitNewUrls.add(url);
          }
        }
      });
      window.__aglitImagineObs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    })()`,
    'Inject imagine mutation observer'
  ).catch(() => {});
};

const getNewImagineUrls = async (windowId: string): Promise<string[]> => {
  try {
    const result = await runBrowserScript(
      windowId,
      `(() => ({ urls: Array.from(window.__aglitNewUrls || []) }))()`,
      'Get new imagine URLs'
    );
    return Array.isArray((result as any)?.urls) ? (result as any).urls : [];
  } catch {
    return [];
  }
};

const cleanupImagineObserver = async (windowId: string): Promise<void> => {
  await runBrowserScript(
    windowId,
    `(() => { if (window.__aglitImagineObs) { window.__aglitImagineObs.disconnect(); delete window.__aglitImagineObs; delete window.__aglitNewUrls; } })()`,
    'Cleanup imagine observer'
  ).catch(() => {});
};

const findImagineResult = async (windowId: string, imagineType: 'image' | 'video') => {
  const script = `(() => {
  const preferVideo = ${imagineType === 'video' ? 'true' : 'false'};

  const scoreEl = (el) => {
    try {
      const r = el.getBoundingClientRect();
      const area = Math.max(0, r.width) * Math.max(0, r.height);
      return area;
    } catch {
      return 0;
    }
  };

  // Keep elements in DOM order (querySelectorAll returns document order = top of page first).
  // Grok shows newest generation first, so the first element is the most recent result.
  // Do NOT sort by area — all history thumbnails have identical sizes which would cause
  // a random/stale selection instead of the newest generated item.
  const videos = Array.from(document.querySelectorAll('video'))
    .map(v => ({ url: v.currentSrc || v.src || '', score: scoreEl(v), tag: 'video' }))
    .filter(x => x.url && !x.url.startsWith('blob:') && !x.url.startsWith('data:'));

  const images = Array.from(document.querySelectorAll('img'))
    .map(img => ({ url: img.currentSrc || img.src || '', score: scoreEl(img), tag: 'img' }))
    .filter(x => x.url && !x.url.startsWith('data:'))
    .filter(x => x.score >= 100 * 100);

  const links = Array.from(document.querySelectorAll('a[href]'))
    .map(a => ({ url: a.href || '', text: (a.textContent || '').trim().toLowerCase(), score: scoreEl(a), tag: 'a' }))
    .filter(x => x.url && (x.url.includes('.mp4') || x.url.includes('.mov') || x.text.includes('download')));

  const candidates = [];
  if (preferVideo) {
    candidates.push(...videos, ...links, ...images);
  } else {
    candidates.push(...images, ...videos, ...links);
  }

  const best = candidates[0];
  return {
    found: Boolean(best && best.url),
    url: best?.url || null,
    tag: best?.tag || null,
    candidates: candidates.slice(0, 5),
  };
})()`;

  return runBrowserScript(windowId, script, 'Check Grok imagine result');
};

const isDesiredImagineResult = (result: any, imagineType: 'image' | 'video'): boolean => {
  const url = typeof result?.url === 'string' ? result.url : null;
  const tag = typeof result?.tag === 'string' ? result.tag : null;
  if (!url) return false;
  const lower = url.toLowerCase();

  if (imagineType === 'video') {
    // Don't treat thumbnails as a completed "video" result.
    if (lower.includes('_thumbnail')) return false;
    if (tag === 'video') return true;
    return lower.includes('.mp4') || lower.includes('.mov') || lower.includes('.webm');
  }

  // image
  if (lower.includes('_thumbnail')) return false;
  if (lower.includes('/share-videos/')) return false;
  if (tag === 'img') return true;
  // Some UIs provide downloadable links instead of <img>.
  return (
    lower.includes('.png') ||
    lower.includes('.jpg') ||
    lower.includes('.jpeg') ||
    lower.includes('.webp')
  );
};

const checkImagineResultStatus = async (params: {
  windowId: string;
  imagineType: 'image' | 'video';
}) => {
  const [result, status] = await Promise.all([
    findImagineResult(params.windowId, params.imagineType).catch(
      () => ({ found: false, url: null, tag: null, candidates: [] }) as any
    ),
    runBrowserScript(
      params.windowId,
      `(() => {
        const isVisible = (el) => {
          if (!(el instanceof HTMLElement)) return false;
          if (el.hidden) return false;
          const style = window.getComputedStyle(el);
          if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
          return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        };

        const loadingNodes = Array.from(
          document.querySelectorAll(
            '[aria-busy="true"], [role="progressbar"], [data-testid*="loading" i], [class*="loading" i], [class*="spinner" i]'
          )
        ).filter(isVisible);

        const stopButtons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(el => {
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
          return el.getAttribute('aria-disabled') !== 'true';
        });

        const statusRoot =
          document.querySelector('main') ||
          document.querySelector('[aria-live]') ||
          document.body;
        const statusText = ((statusRoot?.textContent || '').trim() || '').slice(0, 2000);
        const lower = statusText.toLowerCase();
        const generationActiveText =
          /\\b(generating|rendering|creating|processing|working|preparing)\\b/i.test(lower) &&
          !/\\b(ready|completed|finished|done)\\b/i.test(lower);

        return {
          loading: loadingNodes.length > 0 || stopButtons.length > 0 || generationActiveText,
          loadingNodeCount: loadingNodes.length,
          stopButtonCount: stopButtons.length,
          statusText,
        };
      })()`,
      'Check Grok imagine in-progress status'
    ).catch(() => ({ loading: false, statusText: '' }) as any),
  ]);

  const desiredFound = isDesiredImagineResult(result, params.imagineType);
  const loading = Boolean((status as any)?.loading);

  return {
    imagineType: params.imagineType,
    found: Boolean((result as any)?.found),
    desiredFound,
    inProgress: loading,
    ready: desiredFound && !loading,
    url: typeof (result as any)?.url === 'string' ? (result as any).url : null,
    tag: typeof (result as any)?.tag === 'string' ? (result as any).tag : null,
    candidates: Array.isArray((result as any)?.candidates) ? (result as any).candidates : [],
    statusText: typeof (status as any)?.statusText === 'string' ? (status as any).statusText : '',
    loadingNodeCount:
      typeof (status as any)?.loadingNodeCount === 'number' ? (status as any).loadingNodeCount : 0,
    stopButtonCount:
      typeof (status as any)?.stopButtonCount === 'number' ? (status as any).stopButtonCount : 0,
  };
};

const waitForImagineResult = async (params: {
  windowId: string;
  imagineType: 'image' | 'video';
  timeoutMs: number;
  pollMs?: number;
  skipUrls?: ReadonlySet<string>;
}) => {
  const pollMs = params.pollMs ? Math.max(250, Math.min(params.pollMs, 5000)) : 1500;
  const deadline = Date.now() + Math.max(1000, params.timeoutMs);
  // Wait up to 30s to see inProgress=true; after that accept any result (fallback for fast generation).
  const inProgressWindow = Date.now() + 30_000;

  let generationSeenInProgress = false;
  let observerInjected = false;
  let lastDesiredResult: any = null;

  try {
    while (Date.now() < deadline) {
      // Inject DOM mutation observer on first iteration so we track all new img/video URLs.
      if (!observerInjected) {
        await injectImagineObserver(params.windowId);
        observerInjected = true;
      }

      const [status, observerUrls] = await Promise.all([
        checkImagineResultStatus({ windowId: params.windowId, imagineType: params.imagineType }),
        getNewImagineUrls(params.windowId),
      ]);

      if (status.inProgress) {
        generationSeenInProgress = true;
      }

      const canAcceptResult = generationSeenInProgress || Date.now() > inProgressWindow;

      if (canAcceptResult && !status.inProgress) {
        // Prefer URLs that were newly added to the DOM after we started (mutation observer).
        // These are guaranteed to be from the current generation, not stale history.
        const freshUrls = observerUrls.filter(
          u =>
            !params.skipUrls?.has(u) &&
            isDesiredImagineResult(
              { found: true, url: u, tag: u.match(/\.(mp4|mov|webm)/i) ? 'video' : 'img' },
              params.imagineType
            )
        );
        if (freshUrls.length > 0) {
          return {
            found: true,
            url: freshUrls[0],
            tag: freshUrls[0].match(/\.(mp4|mov|webm)/i) ? 'video' : 'img',
            candidates: freshUrls.slice(0, 5).map(u => ({ url: u })),
          };
        }

        // Fallback: use checkImagineResultStatus result if it's not a known-stale URL.
        if (status.desiredFound) {
          const url = status.url;
          if (!url || !params.skipUrls?.has(url)) {
            lastDesiredResult = status;
            return status;
          }
        }
      }

      if (status.inProgress && status.desiredFound) {
        lastDesiredResult = status;
      }

      await sleep(pollMs);
    }
  } finally {
    await cleanupImagineObserver(params.windowId);
  }

  return lastDesiredResult ?? { found: false, url: null, timeoutMs: params.timeoutMs };
};

const resolveActionHardTimeoutMs = (input: NormalizedInput): number => {
  switch (input.action) {
    case 'imagine': {
      const generationBudget = Math.max(1_000, input.generationTimeoutMs);
      const downloadBudget = input.downloadResult ? Math.max(0, input.downloadResultTimeoutMs) : 0;
      const totalBudget = generationBudget + downloadBudget + 120_000;
      return Math.max(240_000, Math.min(totalBudget, 900_000));
    }
    case 'upload_image':
    case 'submit_prompt':
    case 'check_result':
    case 'google_login_assist':
    case 'list_google_accounts':
    case 'sign_in_assist':
      return 240_000;
    default:
      return 180_000;
  }
};

const run = async () => {
  resetWebToolRuntimeState();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  const hardTimeoutMs = resolveActionHardTimeoutMs(input);
  const hardTimeout = setTimeout(() => {
    const message = `custom_web_grok hard-timeout after ${hardTimeoutMs}ms for action "${input.action}".`;
    console.error('[custom_web_grok] Failed:', message);
    const output: GrokToolOutput = {
      success: false,
      action: input.action,
      error: message,
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(1);
  }, hardTimeoutMs);

  try {
    const targetUrl =
      input.action === 'open_settings'
        ? `${BASE_URL}/settings`
        : input.action === 'imagine' ||
            input.action === 'upload_image' ||
            input.action === 'submit_prompt' ||
            input.action === 'check_result'
          ? `${BASE_URL}/imagine`
          : input.action === 'google_login_assist' ||
              input.action === 'list_google_accounts' ||
              input.action === 'sign_in_assist'
            ? BASE_URL
            : BASE_URL;
    const nav = await navigateTo(targetUrl, input, 'Open Grok');

    if (input.waitMs) {
      await sleep(input.waitMs);
    }

    let data: GrokToolOutput['data'] | undefined;
    if (input.action === 'open' || input.action === 'check_login') {
      data = (await runCheckLoginAction(nav.windowId, checkGrokLoginState)) as any;
    } else if (input.action === 'new_chat') {
      data = (await runNewChatAction(nav.windowId, openNewChat)) as any;
    } else if (input.action === 'ask') {
      data = (await runAskAction(nav.windowId, input.prompt, nav.appId, DEFAULT_WAIT_MS, {
        ensureActiveConversation,
        sleep,
        sendPrompt,
      })) as any;
    } else if (input.action === 'check_result') {
      const imagineType = input.imagineType ?? 'image';
      data = (await runCheckResultAction(
        nav.windowId,
        imagineType,
        checkImagineResultStatus
      )) as any;
    } else if (input.action === 'upload_image') {
      data = (await runUploadImageAction(
        nav.windowId,
        {
          startImageUrl: input.startImageUrl,
          startImageFilePath: input.startImageFilePath,
        },
        {
          prepareStartImage,
          uploadStartImage,
          waitForImagineComposerReady,
        }
      )) as any;
    } else if (input.action === 'submit_prompt') {
      const imagineType = input.imagineType ?? 'image';
      data = (await runSubmitPromptAction(
        nav.windowId,
        input.prompt,
        imagineType,
        startImagine
      )) as any;
    } else if (input.action === 'imagine') {
      // Capture ALL pre-existing image/video URLs on the page before submitting.
      // The /imagine page shows full history, so every old generation is in the DOM.
      // We must ignore all of them and only return a URL that appears AFTER we submit.
      const preExistingUrls: ReadonlySet<string> = await (async () => {
        try {
          const snap = await runBrowserScript(
            nav.windowId,
            `(() => {
              const imgs = Array.from(document.querySelectorAll('img'))
                .map(img => img.currentSrc || img.src || '')
                .filter(u => u && !u.startsWith('data:'));
              const vids = Array.from(document.querySelectorAll('video'))
                .map(v => v.currentSrc || v.src || '')
                .filter(u => u && !u.startsWith('blob:') && !u.startsWith('data:'));
              return { urls: [...new Set([...imgs, ...vids])] };
            })()`,
            'Snapshot pre-existing imagine URLs'
          );
          const urls: string[] = Array.isArray((snap as any)?.urls) ? (snap as any).urls : [];
          return new Set(urls.filter(Boolean)) as ReadonlySet<string>;
        } catch {
          return new Set<string>() as ReadonlySet<string>;
        }
      })();
      const imagine = await runImagineAction(
        {
          prompt: input.prompt,
          imagineType: input.imagineType,
          waitMs: input.waitMs,
          generationTimeoutMs: input.generationTimeoutMs,
          downloadResult: input.downloadResult,
          downloadResultTimeoutMs: input.downloadResultTimeoutMs,
          autoPlayResult: input.autoPlayResult,
          startImageUrl: input.startImageUrl,
          startImageFilePath: input.startImageFilePath,
        },
        {
          windowId: nav.windowId,
          appId: nav.appId,
          screenshotPath: nav.screenshotPath,
        },
        {
          sleep,
          prepareStartImage,
          returnToImagine: async windowId => {
            await runTool({
              toolName: 'p1_browser',
              args: {
                action: 'navigate',
                ...buildBrowserTargetArgs(windowId),
                url: `${BASE_URL}/imagine`,
                openInBackground: true,
                background: true,
                active: false,
              },
              reason: 'Return to Grok imagine',
              timeoutMs: 60000,
            });
          },
          uploadStartImage,
          waitForImagineComposerReady,
          captureBrowserView,
          captureStartImage,
          startImagine,
          waitForImagineResult: args =>
            waitForImagineResult({ ...args, skipUrls: preExistingUrls }),
          guessDownloadFileName,
          downloadFileToSession,
          downloadFileViaDirectFetch,
          playVideo: async path => {
            await runTool({
              toolName: 'p1_system',
              args: { action: 'play_video', path },
              reason: 'Play Grok generated video',
              timeoutMs: 60000,
            });
          },
        }
      );
      data = imagine.data as any;
      if (imagine.canonicalScreenshotPath) {
        nav.screenshotPath = imagine.canonicalScreenshotPath;
      }
    } else if (input.action === 'search_conversations') {
      data = (await runSearchConversationsAction(
        nav.windowId,
        input.query,
        input.openFirst,
        searchConversations
      )) as any;
    } else if (input.action === 'google_login_assist') {
      data = (await runGoogleLoginAssistAction(
        nav.windowId,
        input.continueUrl,
        input.forceRelogin,
        runGoogleLoginAssist
      )) as any;
    } else if (input.action === 'list_google_accounts') {
      data = (await runListGoogleAccountsAction(
        nav.windowId,
        input.continueUrl,
        runListGoogleAccounts
      )) as any;
    } else if (input.action === 'sign_in_assist') {
      data = (await runSignInAssistAction(input, nav.windowId, runSignInAssist)) as any;
    }

    const view = input.returnView ? await captureView(nav.appId, 'Capture Grok view') : undefined;

    const output: GrokToolOutput = {
      success: true,
      action: input.action,
      prompt: input.prompt,
      query: input.query,
      url: nav.url,
      title: nav.title,
      windowId: nav.windowId,
      tabId: typeof nav.tabId === 'number' ? String(nav.tabId) : undefined,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      view,
      data,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  } finally {
    clearTimeout(hardTimeout);
  }
};

run()
  .then(() => {
    process.exit(0);
  })
  .catch(error => {
    console.error('[custom_web_grok] Failed:', error);
    const output: GrokToolOutput = {
      success: false,
      action: 'open',
      error: error instanceof Error ? error.message : String(error),
    };
    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(1);
  });
