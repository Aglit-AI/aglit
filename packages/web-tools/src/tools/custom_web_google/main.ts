#!/usr/bin/env -S npx ts-node
import type { GoogleToolInput, GoogleToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runSearchAction } from './actions/search';
import { runSearchImagesAction } from './actions/search-images';
import { runSearchNewsAction } from './actions/search-news';
import { runLatestNewsAction } from './actions/latest-news';
import { runSearchMapsAction } from './actions/search-maps';
import { runOpenGmailAction } from './actions/open-gmail';
import { runOpenCalendarAction } from './actions/open-calendar';
import { runSwitchAccountAction } from './actions/switch-account';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';
import { runClickContinueWithGoogleAction } from './actions/click-continue-with-google';

type GoogleAction =
  | GoogleToolInput['action']
  | 'google_login_assist'
  | 'latest_news'
  | 'click_continue_with_google';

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

type PageHint = {
  url?: string;
  title?: string;
  textHint?: string;
  htmlHint?: string;
  linkHints?: Array<{ text?: string; href?: string }>;
};

const BASE_URL = 'https://www.google.com';
const NEWS_TOP_STORIES_URL = 'https://news.google.com/topstories';
const DEFAULT_WAIT_MS = 1200;
const MAX_TEXT_HINT_CHARS = 900;
const MAX_HTML_HINT_CHARS = 1200;
const MAX_LINK_HINTS = 6;
const MAX_LINK_TEXT_CHARS = 80;
const MAX_LINK_HREF_CHARS = 220;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseIdentifier = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

const stringifyRecord = (value: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      typeof entry === 'string' ? entry : JSON.stringify(entry),
    ])
  );

type NormalizedInput = Omit<GoogleToolInput, 'action'> & {
  action: GoogleAction;
  waitMs: number;
  returnView: boolean;
  continueUrl?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as GoogleAction;
  const allowed: GoogleAction[] = [
    'open',
    'search',
    'search_images',
    'search_news',
    'latest_news',
    'search_maps',
    'open_gmail',
    'open_calendar',
    'switch_account',
    'google_login_assist',
    'click_continue_with_google',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    continueUrl: parseString((raw as any).continueUrl),
    windowId: parseIdentifier(raw.windowId),
    browserType: parseString(raw.browserType) as GoogleToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const navigateTo = async (
  url: string,
  input: NormalizedInput,
  reason: string
): Promise<NavigationResult> => {
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      ...(input.windowId ? { windowId: input.windowId } : {}),
      ...(input.browserType ? { browserType: input.browserType } : {}),
      ...(input.displayNumber !== undefined ? { displayNumber: input.displayNumber } : {}),
    },
    reason,
  });

  const navResult = unwrapToolResult(navResponse) || {};
  const windowId =
    parseIdentifier(navResult.windowId) || parseIdentifier(navResult.tabId) || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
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
  });
  const viewResult = unwrapToolResult(response) || {};
  const window = Array.isArray(viewResult.windows) ? viewResult.windows[0] : undefined;
  const vision = window?.vision || viewResult.vision || null;
  return {
    indexPath: vision?.indexPath,
    indexUri: vision?.indexUri,
    windowId: parseIdentifier(window?.windowId) || parseIdentifier(viewResult.windowId),
  };
};

const runBrowserScript = async (
  windowId: string,
  code: string,
  reason: string,
  timeoutMs: number = 15_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code, timeout: timeoutMs },
    reason,
    timeoutMs: Math.max(20_000, timeoutMs + 5000),
  });
  const result = unwrapToolResult(response);
  return (
    (result as any)?.returnValue ??
    (result as any)?.structuredResponse?.result ??
    (result as any)?.result ??
    result
  );
};

const readWindowContext = async (windowId: string): Promise<{ url?: string; title?: string }> =>
  (await runBrowserScript(
    windowId,
    `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
    'Read browser window context',
    8_000
  )) || {};

const clickContinueWithGoogleButton = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
      const lower = value => normalize(value).toLowerCase();
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return (
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          rect.width > 0 &&
          rect.height > 0 &&
          !el.hasAttribute('disabled') &&
          !el.hasAttribute('aria-disabled')
        );
      };
      const selectors = [
        '[data-provider="google"]',
        '[data-testid*="google" i]',
        'button[aria-label*="google" i]',
        'button',
        'a[aria-label*="google" i]',
        'a',
        'div[role="button"]'
      ];
      const matches = label => {
        const text = lower(label);
        if (!text || !text.includes('google')) return false;
        return (
          text.includes('continue') ||
          text.includes('sign in') ||
          text.includes('login') ||
          text.includes('log in') ||
          text.includes('use')
        );
      };
      for (const selector of selectors) {
        let nodes = [];
        try {
          nodes = Array.from(document.querySelectorAll(selector));
        } catch {
          nodes = [];
        }
        for (const node of nodes) {
          if (!(node instanceof HTMLElement) || !visible(node)) continue;
          const label = normalize(
            node.getAttribute('aria-label') ||
              node.textContent ||
              node.getAttribute('title') ||
              node.getAttribute('value') ||
              ''
          );
          if (!matches(label)) continue;
          node.click();
          return {
            ok: true,
            selector,
            label,
            tagName: node.tagName.toLowerCase(),
            url: String(location.href || ''),
            title: String(document.title || '')
          };
        }
      }
      return {
        ok: false,
        reason: 'continue_with_google_button_not_found',
        url: String(location.href || ''),
        title: String(document.title || '')
      };
    })()`,
    'Click Continue with Google button',
    12_000
  );

const inspectGoogleLoginStep = async (windowId: string) =>
  await runBrowserScript(
    windowId,
    `(() => {
      const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
      const visible = el => {
        if (!(el instanceof HTMLElement)) return false;
        const styles = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      };
      const passwordVisible = Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
      const emailVisible = Array.from(
        document.querySelectorAll(
          'input[type="email"], input#identifierId, input[name="identifier"], input[autocomplete="username"], input[name*="email" i], input[id*="email" i]'
        )
      ).some(visible);
      const errorText = Array.from(
        document.querySelectorAll('[role="alert"], [aria-live="assertive"], [aria-live="polite"], .o6cuMc, .LXRPh')
      )
        .filter(visible)
        .map(node => normalize(node.textContent || ''))
        .find(text => /invalid|couldn\\'?t find|could not find|try again|error/i.test(text));
      const stage = passwordVisible
        ? 'password_step'
        : errorText
          ? 'error'
          : emailVisible
            ? 'email_step'
            : 'next_step';
      return {
        stage,
        passwordVisible,
        emailVisible,
        errorText: errorText || null,
        url: String(location.href || ''),
        title: String(document.title || '')
      };
    })()`,
    'Inspect Google login step',
    8_000
  );

const capturePageHint = async (windowId: string): Promise<PageHint> =>
  (await runBrowserScript(
    windowId,
    `(() => {
      const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
      const text = normalize(document.body?.innerText || '');
      const hintRoot =
        document.querySelector('main') ||
        document.querySelector('#search') ||
        document.querySelector('#center_col') ||
        document.body ||
        document.documentElement;
      const html = String((hintRoot && hintRoot.outerHTML) || '');
      const linkHints = Array.from(document.querySelectorAll('a[href]'))
        .slice(0, ${MAX_LINK_HINTS})
        .map(node => ({
          text: normalize(node.textContent || '').slice(0, ${MAX_LINK_TEXT_CHARS}),
          href: typeof node.href === 'string' ? node.href.slice(0, ${MAX_LINK_HREF_CHARS}) : ''
        }))
        .filter(item => Boolean(item.text) || Boolean(item.href));
      return {
        url: String(location.href || ''),
        title: String(document.title || ''),
        textHint: text.slice(0, ${MAX_TEXT_HINT_CHARS}),
        htmlHint: html.slice(0, ${MAX_HTML_HINT_CHARS}),
        linkHints
      };
    })()`,
    'Capture Google page hint text/html',
    18_000
  )) || {};

const buildSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  return url.toString();
};

const buildImageSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('tbm', 'isch');
  return url.toString();
};

const buildNewsSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search`);
  url.searchParams.set('q', query);
  url.searchParams.set('tbm', 'nws');
  return url.toString();
};

const buildMapsSearchUrl = (query: string): string =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

let lastAction: GoogleAction = 'open';

const run = async () => {
  const startedAt = Date.now();
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const logs: string[] = [];
  const data: Record<string, unknown> = {};
  logs.push(`Action: ${input.action}`);
  if (input.query) logs.push(`Query: ${input.query}`);

  if (input.action === 'click_continue_with_google' && !input.windowId) {
    throw new Error('windowId is required for click_continue_with_google action.');
  }
  const targetUrl = resolveTargetUrl(
    input,
    BASE_URL,
    NEWS_TOP_STORIES_URL,
    buildSearchUrl,
    buildImageSearchUrl,
    buildNewsSearchUrl,
    buildMapsSearchUrl
  );

  let nav: NavigationResult;
  if (input.action === 'click_continue_with_google' && input.windowId) {
    const context = await readWindowContext(input.windowId);
    nav = {
      windowId: input.windowId,
      url: context.url,
      title: context.title,
    };
    logs.push(`Using existing browser window ${input.windowId}.`);
  } else {
    nav = await navigateTo(targetUrl, input, 'Open Google');
    logs.push(`Navigated to ${nav.url || targetUrl}`);
  }

  let outputUrl = nav.url || targetUrl;
  let outputTitle = nav.title;

  if (input.waitMs) {
    await sleep(input.waitMs);
    logs.push(`Waited ${input.waitMs}ms for page settle.`);
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'search') await runSearchAction();
  if (input.action === 'search_images') await runSearchImagesAction();
  if (input.action === 'search_news') await runSearchNewsAction();
  if (input.action === 'latest_news') await runLatestNewsAction();
  if (input.action === 'search_maps') await runSearchMapsAction();
  if (input.action === 'open_gmail') await runOpenGmailAction();
  if (input.action === 'open_calendar') await runOpenCalendarAction();
  if (input.action === 'switch_account') await runSwitchAccountAction();
  if (input.action === 'google_login_assist') await runGoogleLoginAssistAction();

  if (input.action === 'click_continue_with_google') {
    const clickResultRaw = await runClickContinueWithGoogleAction(
      nav.windowId,
      clickContinueWithGoogleButton
    );
    const clickResult =
      clickResultRaw && typeof clickResultRaw === 'object'
        ? (clickResultRaw as Record<string, unknown>)
        : {};
    data.googleLoginClick = clickResult;
    if (clickResult.ok !== true) {
      throw new Error(
        String(clickResult.reason || 'Unable to find a visible "Continue with Google" button.')
      );
    }
    logs.push(
      `Clicked Google login button (${String(clickResult.label || clickResult.selector || 'unknown')}).`
    );
    if (typeof clickResult.url === 'string' && clickResult.url.trim().length > 0) {
      outputUrl = clickResult.url;
    }
    if (typeof clickResult.title === 'string' && clickResult.title.trim().length > 0) {
      outputTitle = clickResult.title;
    }

    await sleep(Math.max(700, Math.min(input.waitMs || DEFAULT_WAIT_MS, 3500)));
    const loginProgress = await inspectGoogleLoginStep(nav.windowId);
    data.loginProgress = loginProgress;
    data.oauthAssist = {
      status: 'continue_with_google_clicked',
      stage: loginProgress?.stage || 'unknown',
      needsUserAction: true,
      ready: loginProgress?.stage !== 'error',
      reason:
        loginProgress?.stage === 'error'
          ? loginProgress?.errorText || 'Google login page reported an error'
          : 'Complete account selection/password/2FA in browser',
    };
    logs.push(
      `Login progress stage: ${String(loginProgress?.stage || 'unknown')}${
        loginProgress?.errorText ? ` (${loginProgress.errorText})` : ''
      }.`
    );
    if (typeof loginProgress?.url === 'string' && loginProgress.url.trim().length > 0) {
      outputUrl = loginProgress.url;
    }
    if (typeof loginProgress?.title === 'string' && loginProgress.title.trim().length > 0) {
      outputTitle = loginProgress.title;
    }
    if (loginProgress?.stage === 'error') {
      throw new Error(loginProgress?.errorText || 'Google login flow reported an error.');
    }
  }

  try {
    const hint = await capturePageHint(nav.windowId);
    data.pageHint = hint;
    logs.push(
      `Captured page hints (text=${String(hint?.textHint || '').length} chars, html=${
        String(hint?.htmlHint || '').length
      } chars).`
    );
  } catch (error) {
    logs.push(
      `Page hint capture failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture Google view') : undefined;
  data.elapsedMs = Date.now() - startedAt;
  logs.push(`Completed action in ${Number(data.elapsedMs || 0)}ms.`);

  const outputData: Record<string, unknown> = {
    ...data,
    logs: logs.join('\n'),
    windowId: nav.windowId,
    actionUrl: outputUrl,
    ...(input.action === 'google_login_assist'
      ? {
          loginAssist: 'google_account_chooser_opened',
          continueUrl: input.continueUrl || BASE_URL,
          needsUserAction: true,
        }
      : {}),
  };

  const output: GoogleToolOutput & { data?: Record<string, string>; debugHint?: string } = {
    success: true,
    action: input.action,
    query: input.query,
    url: outputUrl,
    title: outputTitle,
    windowId: nav.windowId,
    appId: nav.appId,
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    view,
    data: stringifyRecord(outputData),
    debugHint:
      'Treat pageHint.htmlHint as a navigation/context hint only; avoid brittle full-HTML parsing for final answers.',
  };

  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(0);
};

run().catch(error => {
  console.error('[custom_web_google] Failed:', error);
  const output: GoogleToolOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exitCode = 1;
});
