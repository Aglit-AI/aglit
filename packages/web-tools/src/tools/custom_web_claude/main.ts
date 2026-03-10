#!/usr/bin/env -S npx ts-node
import type { ClaudeToolInput, ClaudeToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runOpenSettingsAction } from './actions/open-settings';
import { runNewChatAction } from './actions/new-chat';
import { runAskAction } from './actions/ask';
import { runSearchConversationsAction } from './actions/search-conversations';
import { runGoogleLoginAssistAction } from './actions/google-login-assist';

type ClaudeAction = ClaudeToolInput['action'] | 'google_login_assist';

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

const BASE_URL = 'https://claude.ai';
const DEFAULT_WAIT_MS = 1200;
const LOGIN_URL = `${BASE_URL}/login`;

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

type NormalizedInput = ClaudeToolInput & {
  action: ClaudeAction;
  waitMs: number;
  returnView: boolean;
  openFirst: boolean;
  continueUrl?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as ClaudeAction;
  const allowed: ClaudeAction[] = [
    'open',
    'ask',
    'search_conversations',
    'new_chat',
    'open_settings',
    'google_login_assist',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    prompt: parseString(raw.prompt),
    query: parseString(raw.query),
    continueUrl: parseString((raw as any).continueUrl),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as ClaudeToolInput['browserType'],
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
  const navResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      url,
      openInBackground: true,
      active: false,
      ...(input.windowId ? { windowId: input.windowId } : {}),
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

  return {
    windowId,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const runBrowserScript = async (windowId: string, code: string, reason: string) => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action: 'execute_javascript', windowId, code },
    reason,
  });
  const result = unwrapToolResult(response);
  if (result && typeof result === 'object') {
    const anyResult = result as any;
    if (anyResult.returnValue !== undefined) return anyResult.returnValue;
    if (anyResult.structuredResponse?.result !== undefined)
      return anyResult.structuredResponse.result;
  }
  return (result as any)?.result ?? result;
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

const sendPrompt = async (windowId: string, prompt: string) => {
  const script = `(() => {
  const input = document.querySelector('textarea, div[contenteditable="true"][role="textbox"], [contenteditable="true"]');
  if (!input) {
    return { sent: false };
  }
  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.value = ${JSON.stringify(prompt)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    input.focus();
    input.textContent = ${JSON.stringify(prompt)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const button = document.querySelector('button[aria-label*="Send"], button[data-testid="send-button"], button[type="submit"]');
  if (button instanceof HTMLButtonElement) {
    button.click();
    return { sent: true, method: 'button' };
  }
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { sent: true, method: 'enter' };
})()`;

  return runBrowserScript(windowId, script, 'Send Claude prompt');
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

  return runBrowserScript(windowId, script, 'Search Claude conversations');
};

const openNewChat = async (windowId: string) => {
  const script = `(() => {
  const candidates = [
    'a[href=\"/new\"]',
    'a[aria-label*=\"New chat\" i]',
    'button[aria-label*=\"New chat\" i]'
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

  return runBrowserScript(windowId, script, 'Open Claude new chat');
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

const listBrowserTabs = async (
  windowId: string
): Promise<Array<{ url?: string; title?: string; active?: boolean }>> => {
  try {
    const response = await runTool({
      toolName: 'p1_browser',
      args: { action: 'list_tabs', windowId },
      reason: 'List browser tabs for Claude login assist',
      timeoutMs: 60000,
    });
    const result = unwrapToolResult(response) || {};
    const tabs = Array.isArray((result as any)?.tabs) ? (result as any).tabs : [];
    return tabs
      .filter((tab: any) => tab && typeof tab === 'object')
      .map((tab: any) => ({
        url: parseString(tab.url),
        title: parseString(tab.title),
        active: tab.active === true,
      }));
  } catch {
    return [];
  }
};

const clickLoginButton = async (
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
  const result = await runBrowserScript(windowId, script, 'Claude login assist: click sign in');
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
    };
  }
  return { clicked: false };
};

const clickContinueWithGoogle = async (
  windowId: string
): Promise<{ clicked: boolean; label?: string | null; href?: string | null }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const txt = (el) => String(el?.textContent || '').trim();
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const pick = candidates.find((el) => {
    const t = lower(txt(el));
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const title = lower(el.getAttribute?.('title') || '');
    const href = lower(el.getAttribute?.('href') || '');
    const combined = [t, aria, title, href].join(' ');
    return (
      combined.includes('google') &&
      (combined.includes('continue') ||
        combined.includes('sign in') ||
        combined.includes('login') ||
        combined.includes('log in') ||
        combined.includes('accounts.google.com') ||
        combined.includes('oauth'))
    );
  });
  if (!pick) return { clicked: false };
  const label = (txt(pick) || pick.getAttribute?.('aria-label') || '').trim();
  const href = pick.getAttribute?.('href') || '';
  try { pick.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    pick.click();
    return { clicked: true, label: label || null, href: href || null };
  } catch {
    return { clicked: false, label: label || null, href: href || null };
  }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Claude login assist: click continue with Google'
  );
  if (result && typeof result === 'object') {
    return {
      clicked: (result as any).clicked === true,
      label: parseString((result as any).label) || null,
      href: parseString((result as any).href) || null,
    };
  }
  return { clicked: false };
};

const findGoogleLoginHref = async (windowId: string): Promise<string> => {
  const script = `(() => {
  const anchors = Array.from(document.querySelectorAll('a[href]'));
  const normalize = (s) => String(s || '').toLowerCase();
  const match = anchors.find((a) => {
    const href = normalize(a.getAttribute('href') || a.href || '');
    const label = normalize([a.textContent || '', a.getAttribute('aria-label') || '', a.getAttribute('title') || ''].join(' '));
    return (
      (href.includes('accounts.google.com') || href.includes('oauth') || href.includes('auth')) &&
      (label.includes('google') || href.includes('google'))
    );
  });
  if (!match) return { href: '' };
  const raw = match.getAttribute('href') || match.href || '';
  try { return { href: new URL(raw, location.href).toString() }; } catch { return { href: raw }; }
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'Claude login assist: find Google auth href'
  );
  return result && typeof result === 'object' ? parseString((result as any).href) || '' : '';
};

const checkClaudeLoginState = async (
  windowId: string
): Promise<{ loggedOut: boolean; reason?: string }> => {
  const script = `(() => {
  const lower = (s) => (s || '').toLowerCase();
  const href = lower(location.href || '');
  if (
    href.includes('/login') ||
    href.includes('/signin') ||
    href.includes('/auth') ||
    href.includes('accounts.google.com')
  ) {
    return { loggedOut: true, reason: 'login_url' };
  }
  const body = lower(document.body?.innerText || '');
  const hasCredentialInput = Boolean(
    document.querySelector(
      'input[type="email"], input[type="password"], input[name*="email" i], input[name*="password" i]'
    )
  );
  if (hasCredentialInput) return { loggedOut: true, reason: 'credential_input_visible' };
  const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"]'));
  const hasLoginButton = candidates.some((el) => {
    const t = lower(el.textContent || '');
    const aria = lower(el.getAttribute?.('aria-label') || '');
    const combined = [t, aria].join(' ');
    return combined.includes('sign in') || combined.includes('log in') || combined.includes('login');
  });
  if (hasLoginButton) return { loggedOut: true, reason: 'login_button_visible' };
  if (body.includes('sign in') && body.includes('claude')) return { loggedOut: true, reason: 'signin_prompt' };
  return { loggedOut: false };
})()`;
  const result = await runBrowserScript(windowId, script, 'Claude login assist: check login state');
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
  continueUrl: string
): Promise<Record<string, string>> => {
  const tabsBefore = await listBrowserTabs(windowId);
  const clickedLogin = await clickLoginButton(windowId);
  await sleep(700);
  const clickedGoogle = await clickContinueWithGoogle(windowId);
  await sleep(900);

  const tabsAfter = await listBrowserTabs(windowId);
  const beforeSet = new Set(tabsBefore.map(tab => tab.url).filter(Boolean) as string[]);
  const newTabUrls = tabsAfter
    .map(tab => tab.url)
    .filter((url): url is string => Boolean(url))
    .filter(url => !beforeSet.has(url));
  const oauthUrl = newTabUrls.find(url => /accounts\.google\.com|oauth|auth/i.test(url)) || '';

  const fallbackGoogleUrl = clickedGoogle.href || (await findGoogleLoginHref(windowId));
  let openedGoogleUrl = '';
  if (!oauthUrl && fallbackGoogleUrl) {
    await runTool({
      toolName: 'p1_browser',
      args: {
        action: 'navigate',
        windowId,
        url: fallbackGoogleUrl,
        openInBackground: true,
        active: false,
      },
      reason: 'Claude login assist: open discovered Google auth URL',
      timeoutMs: 60000,
    }).catch(() => null);
    openedGoogleUrl = fallbackGoogleUrl;
    await sleep(700);
  }

  const pageInfo = await getPageInfo(windowId, 'Claude login assist page info');
  const loginState = await checkClaudeLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: undefined,
  }));

  const onGoogleAuthPage = (pageInfo.url || '').includes('accounts.google.com');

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
    openedGoogleUrl,
    requestedContinueUrl: continueUrl,
    needsUserAction: String(
      Boolean(oauthUrl) || onGoogleAuthPage || Boolean(openedGoogleUrl) || loginState.loggedOut
    ),
  };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl = resolveTargetUrl(input.action, BASE_URL, LOGIN_URL);
  const nav = await navigateTo(targetUrl, input, 'Open Claude');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: ClaudeToolOutput['data'] | undefined;
  if (input.action === 'new_chat') {
    data = await runNewChatAction(() => openNewChat(nav.windowId));
  } else if (input.action === 'ask') {
    data = await runAskAction(nav.windowId, input.prompt, sendPrompt);
  } else if (input.action === 'search_conversations') {
    data = await runSearchConversationsAction(
      nav.windowId,
      input.query,
      input.openFirst,
      searchConversations
    );
  } else if (input.action === 'google_login_assist') {
    data = await runGoogleLoginAssistAction(
      nav.windowId,
      input.continueUrl || BASE_URL,
      runGoogleLoginAssist
    );
  }
  if (input.action === 'open') await runOpenAction();
  if (input.action === 'open_settings') await runOpenSettingsAction();

  const view = input.returnView ? await captureView(nav.appId, 'Capture Claude view') : undefined;

  const output: ClaudeToolOutput = {
    success: true,
    action: input.action,
    prompt: input.prompt,
    query: input.query,
    url: nav.url,
    title: nav.title,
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

run().catch(error => {
  console.error('[custom_web_claude] Failed:', error);
  const output: ClaudeToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
