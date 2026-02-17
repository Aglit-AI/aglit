#!/usr/bin/env -S npx ts-node
import type { LinkedinToolInput, LinkedinToolOutput } from './shared/action-tool-types';
import { resolveToolInput } from './shared/args';
import { runTool, sleep, unwrapToolResult, finalizeWebToolOutput } from './shared/runtime';

type LinkedinAction = LinkedinToolInput['action'] | 'google_login_assist';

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

const BASE_URL = 'https://www.linkedin.com';
const DEFAULT_WAIT_MS = 1200;
const POST_COMPOSER_WAIT_MS = 900;
const MESSAGE_OVERLAY_WAIT_MS = 900;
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

type NormalizedInput = LinkedinToolInput & {
  action: LinkedinAction;
  waitMs: number;
  returnView: boolean;
  confirmDelete: boolean;
  continueUrl?: string;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'view_feed') as LinkedinAction;
  const allowed: LinkedinAction[] = [
    'open',
    'search',
    'view_feed',
    'view_post',
    'make_post',
    'delete_post',
    'view_messages',
    'send_message',
    'google_login_assist',
  ];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    query: parseString(raw.query),
    postText: parseString(raw.postText),
    postUrl: parseString(raw.postUrl),
    postId: parseString(raw.postId),
    postUrn: parseString(raw.postUrn),
    messageText: parseString(raw.messageText),
    recipientProfileUrl: parseString(raw.recipientProfileUrl),
    threadUrl: parseString(raw.threadUrl),
    continueUrl: parseString((raw as any).continueUrl),
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as LinkedinToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
    confirmDelete: parseBoolean(raw.confirmDelete) ?? true,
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

const buildSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search/results/all/`);
  url.searchParams.set('keywords', query);
  return url.toString();
};

const buildPostUrl = (input: NormalizedInput): string | null => {
  if (input.postUrl) return input.postUrl;
  if (input.postUrn) {
    const urn = input.postUrn.startsWith('urn:li:activity:')
      ? input.postUrn
      : `urn:li:activity:${input.postUrn}`;
    return `${BASE_URL}/feed/update/${urn}/`;
  }
  if (input.postId) {
    return `${BASE_URL}/feed/update/urn:li:activity:${input.postId}/`;
  }
  return null;
};

const openPostComposer = async (windowId: string) => {
  const script = `(() => {
  const trigger = document.querySelector(
    'button[aria-label*="Start a post" i], button[aria-label*="Create a post" i], button[data-control-name="sharebox_trigger"], div[role="button"][data-control-name="sharebox_trigger"]'
  );
  if (trigger) {
    trigger.click();
    return { opened: true };
  }
  return { opened: false };
})()`;

  return runBrowserScript(windowId, script, 'Open LinkedIn post composer');
};

const submitPost = async (windowId: string, postText: string) => {
  const script = `(() => {
  const editor = document.querySelector(
    'div[role="textbox"][contenteditable="true"], div[contenteditable="true"], textarea'
  );
  if (!editor) {
    return { posted: false, reason: 'editor_not_found' };
  }

  if (editor instanceof HTMLTextAreaElement) {
    editor.focus();
    editor.value = ${JSON.stringify(postText)};
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    editor.focus();
    editor.textContent = ${JSON.stringify(postText)};
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const postButton = Array.from(document.querySelectorAll('button')).find(btn => {
    const text = (btn.textContent || '').toLowerCase();
    const label = (btn.getAttribute('aria-label') || '').toLowerCase();
    return !btn.disabled && (text.includes('post') || label.includes('post'));
  });
  if (postButton) {
    postButton.click();
    return { posted: true };
  }
  return { posted: false, reason: 'post_button_not_found' };
})()`;

  return runBrowserScript(windowId, script, 'Submit LinkedIn post');
};

const openPostMenu = async (windowId: string) => {
  const script = `(() => {
  const menuButton = document.querySelector(
    'button[aria-label*="More" i], button[aria-label*="More actions" i], button[aria-label*="control menu" i]'
  );
  if (menuButton) {
    menuButton.click();
    return { menuOpened: true };
  }
  return { menuOpened: false };
})()`;

  return runBrowserScript(windowId, script, 'Open LinkedIn post menu');
};

const clickDeletePost = async (windowId: string) => {
  const script = `(() => {
  const candidates = Array.from(document.querySelectorAll('[role="menuitem"], button, li'));
  const deleteItem = candidates.find(node => {
    const text = (node.textContent || '').toLowerCase();
    return text.includes('delete') || text.includes('remove');
  });
  if (deleteItem instanceof HTMLElement) {
    deleteItem.click();
    return { deleteClicked: true };
  }
  return { deleteClicked: false };
})()`;

  return runBrowserScript(windowId, script, 'Click LinkedIn delete post');
};

const confirmDeletePost = async (windowId: string) => {
  const script = `(() => {
  const buttons = Array.from(document.querySelectorAll('button'));
  const confirmButton = buttons.find(btn => {
    const text = (btn.textContent || '').toLowerCase();
    return text.includes('delete') || text.includes('confirm');
  });
  if (confirmButton) {
    confirmButton.click();
    return { deleteConfirmed: true };
  }
  return { deleteConfirmed: false };
})()`;

  return runBrowserScript(windowId, script, 'Confirm LinkedIn delete post');
};

const openMessageOverlay = async (windowId: string) => {
  const script = `(() => {
  const trigger = document.querySelector(
    'button[aria-label*="Message" i], a[aria-label*="Message" i], button[data-control-name*="message"]'
  );
  if (trigger) {
    trigger.click();
    return { opened: true };
  }
  return { opened: false };
})()`;

  return runBrowserScript(windowId, script, 'Open LinkedIn message overlay');
};

const sendMessage = async (windowId: string, messageText: string) => {
  const script = `(() => {
  const input = document.querySelector(
    'div[role="textbox"][contenteditable="true"], div[contenteditable="true"], textarea'
  );
  if (!input) {
    return { sent: false, reason: 'input_not_found' };
  }

  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.value = ${JSON.stringify(messageText)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    input.focus();
    input.textContent = ${JSON.stringify(messageText)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const sendButton = document.querySelector(
    'button[type="submit"], button[aria-label*="Send" i], button.msg-form__send-button'
  );
  if (sendButton instanceof HTMLButtonElement) {
    sendButton.click();
    return { sent: true };
  }

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { sent: true, method: 'enter' };
})()`;

  return runBrowserScript(windowId, script, 'Send LinkedIn message');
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
      reason: 'List browser tabs for LinkedIn login assist',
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
  const result = await runBrowserScript(windowId, script, 'LinkedIn login assist: click sign in');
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
    'LinkedIn login assist: click continue with Google'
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
    'LinkedIn login assist: find Google auth href'
  );
  return result && typeof result === 'object' ? parseString((result as any).href) || '' : '';
};

const checkLinkedinLoginState = async (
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
  if (body.includes('sign in') && body.includes('linkedin')) return { loggedOut: true, reason: 'signin_prompt' };
  return { loggedOut: false };
})()`;
  const result = await runBrowserScript(
    windowId,
    script,
    'LinkedIn login assist: check login state'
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
      reason: 'LinkedIn login assist: open discovered Google auth URL',
      timeoutMs: 60000,
    }).catch(() => null);
    openedGoogleUrl = fallbackGoogleUrl;
    await sleep(700);
  }

  const pageInfo = await getPageInfo(windowId, 'LinkedIn login assist page info');
  const loginState = await checkLinkedinLoginState(windowId).catch(() => ({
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

  let targetUrl = BASE_URL;
  let shouldOpenMessageOverlay = false;

  if (input.action === 'search') {
    if (!input.query) {
      throw new Error('query is required for search action.');
    }
    targetUrl = buildSearchUrl(input.query);
  } else if (input.action === 'view_feed' || input.action === 'make_post') {
    targetUrl = `${BASE_URL}/feed/`;
  } else if (input.action === 'view_post' || input.action === 'delete_post') {
    const postUrl = buildPostUrl(input);
    if (!postUrl) {
      throw new Error('postUrl, postId, or postUrn is required for post actions.');
    }
    targetUrl = postUrl;
  } else if (input.action === 'view_messages') {
    targetUrl = input.threadUrl || `${BASE_URL}/messaging/`;
  } else if (input.action === 'send_message') {
    if (!input.messageText) {
      throw new Error('messageText is required for send_message action.');
    }
    if (input.threadUrl) {
      targetUrl = input.threadUrl;
    } else if (input.recipientProfileUrl) {
      targetUrl = input.recipientProfileUrl;
      shouldOpenMessageOverlay = true;
    } else {
      targetUrl = `${BASE_URL}/messaging/`;
    }
  } else if (input.action === 'google_login_assist') {
    targetUrl = LOGIN_URL;
  }

  const nav = await navigateTo(targetUrl, input, 'Open LinkedIn');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  let data: LinkedinToolOutput['data'] | undefined;

  if (input.action === 'make_post') {
    if (!input.postText) {
      throw new Error('postText is required for make_post action.');
    }
    const opened = await openPostComposer(nav.windowId);
    await sleep(POST_COMPOSER_WAIT_MS);
    const submitted = await submitPost(nav.windowId, input.postText);
    data = { ...opened, ...submitted };
  }

  if (input.action === 'delete_post') {
    const menu = await openPostMenu(nav.windowId);
    await sleep(700);
    const deleteClick = await clickDeletePost(nav.windowId);
    let confirm = undefined;
    if (input.confirmDelete) {
      await sleep(700);
      confirm = await confirmDeletePost(nav.windowId);
    }
    data = { ...menu, ...deleteClick, ...(confirm ? confirm : {}) };
  }

  if (input.action === 'send_message') {
    if (shouldOpenMessageOverlay) {
      const opened = await openMessageOverlay(nav.windowId);
      await sleep(MESSAGE_OVERLAY_WAIT_MS);
      const sent = await sendMessage(nav.windowId, input.messageText || '');
      data = { ...opened, ...sent };
    } else {
      const sent = await sendMessage(nav.windowId, input.messageText || '');
      data = sent;
    }
  }
  if (input.action === 'google_login_assist') {
    data = await runGoogleLoginAssist(nav.windowId, input.continueUrl || BASE_URL);
  }

  const view = input.returnView ? await captureView(nav.appId, 'Capture LinkedIn view') : undefined;

  const output: LinkedinToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    postText: input.postText,
    postUrl: input.postUrl,
    postId: input.postId,
    postUrn: input.postUrn,
    messageText: input.messageText,
    recipientProfileUrl: input.recipientProfileUrl,
    threadUrl: input.threadUrl,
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
  console.error('[custom_web_linkedin] Failed:', error);
  const output: LinkedinToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
