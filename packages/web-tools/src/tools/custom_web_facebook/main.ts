#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { finalizeWebToolOutput, runTool, sleep, unwrapToolResult } from './shared/runtime';

type FacebookAction =
  | 'open'
  | 'view_timeline'
  | 'list_friends'
  | 'search_people'
  | 'open_profile'
  | 'view_messages'
  | 'send_message';

type FacebookToolInput = {
  action: FacebookAction;
  query?: string;
  recipientName?: string;
  recipientProfileUrl?: string;
  threadUrl?: string;
  messageText?: string;
  openFirstProfile?: boolean;
  maxResults?: number;
  windowId?: string;
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
};

type FacebookToolOutput = {
  success?: boolean;
  action?: string;
  query?: string;
  recipientName?: string;
  recipientProfileUrl?: string;
  threadUrl?: string;
  messageText?: string;
  url?: string;
  title?: string;
  windowId?: string;
  appId?: string;
  capturePath?: string;
  screenshotPath?: string;
  view?: {
    indexPath?: string;
    indexUri?: string;
    windowId?: string;
  };
  data?: Record<string, unknown>;
  error?: string;
};

type NavigationResult = {
  windowId: string;
  tabId?: string;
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

const BASE_URL = 'https://www.facebook.com';
const TIMELINE_URL = `${BASE_URL}/me`;
const FRIENDS_URL = `${BASE_URL}/me/friends`;
const MESSAGES_URL = `${BASE_URL}/messages/t/`;
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_MAX_RESULTS = 20;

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

type NormalizedInput = FacebookToolInput & {
  action: FacebookAction;
  waitMs: number;
  returnView: boolean;
  openFirstProfile: boolean;
  maxResults: number;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as FacebookAction;
  const allowed: FacebookAction[] = [
    'open',
    'view_timeline',
    'list_friends',
    'search_people',
    'open_profile',
    'view_messages',
    'send_message',
  ];

  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const maxResults = parseNumber(raw.maxResults);

  return {
    action,
    query: parseString(raw.query),
    recipientName: parseString(raw.recipientName),
    recipientProfileUrl: parseString(raw.recipientProfileUrl),
    threadUrl: parseString(raw.threadUrl),
    messageText: parseString(raw.messageText),
    openFirstProfile: parseBoolean(raw.openFirstProfile) ?? true,
    maxResults:
      maxResults && maxResults > 0
        ? Math.max(1, Math.min(Math.round(maxResults), 50))
        : DEFAULT_MAX_RESULTS,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as FacebookToolInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const buildSearchPeopleUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search/people/`);
  url.searchParams.set('q', query);
  return url.toString();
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
  const tabId = parseString(navResult.tabId) || String(navResult.tabId || '');
  const windowId = parseString(navResult.windowId) || tabId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    tabId: tabId || undefined,
    appId: navResult.appId,
    url: navResult.url || url,
    title: navResult.title,
    capturePath: navResult.capturePath,
    screenshotPath: navResult.screenshotPath,
  };
};

const navigateInWindow = async (windowId: string, url: string, reason: string): Promise<void> => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      windowId,
      url,
      openInBackground: true,
      active: false,
    },
    reason,
  });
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

const checkFacebookAuthState = async (
  windowId: string
): Promise<{ blocked: boolean; reason?: string; url?: string }> => {
  const script = `(() => {
  const currentUrl = String(location.href || '');
  const lowerUrl = currentUrl.toLowerCase();
  const body = String(document.body?.innerText || '').toLowerCase();
  const hasCredentialInput = Boolean(
    document.querySelector(
      'input[type="email"], input[type="password"], input[name*="email" i], input[name*="pass" i]'
    )
  );

  if (
    lowerUrl.includes('/login') ||
    lowerUrl.includes('checkpoint') ||
    lowerUrl.includes('/recover') ||
    lowerUrl.includes('/device') ||
    lowerUrl.includes('/auth')
  ) {
    return { blocked: true, reason: 'login_url', url: currentUrl };
  }

  if (hasCredentialInput) {
    return { blocked: true, reason: 'credential_inputs_visible', url: currentUrl };
  }

  if (
    body.includes('log in to facebook') ||
    body.includes('you must log in') ||
    body.includes('enter security code') ||
    body.includes('check your notifications on another device')
  ) {
    return { blocked: true, reason: 'auth_prompt_visible', url: currentUrl };
  }

  return { blocked: false, url: currentUrl };
})()`;

  const result = await runBrowserScript(windowId, script, 'Facebook auth state check');
  if (result && typeof result === 'object') {
    return {
      blocked: (result as any).blocked === true,
      reason: parseString((result as any).reason),
      url: parseString((result as any).url),
    };
  }
  return { blocked: false };
};

const collectTimelinePosts = async (windowId: string, maxResults: number) => {
  const script = `(() => {
  const limit = ${Math.max(1, Math.min(50, maxResults))};
  const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const posts = [];
  const articles = Array.from(document.querySelectorAll('[role="article"]'));

  for (const article of articles) {
    if (posts.length >= limit) break;
    const text = normalize(article.textContent || '');
    if (!text || text.length < 20) continue;

    const link = article.querySelector('a[href*="/posts/"], a[href*="/permalink/"], a[href*="story_fbid"], a[href*="/groups/"]');
    const href = link?.getAttribute('href') || link?.href || '';

    posts.push({
      snippet: text.slice(0, 320),
      postUrl: href ? (() => { try { return new URL(href, location.href).toString(); } catch { return href; } })() : undefined,
    });
  }

  return { posts, totalVisibleArticles: articles.length };
})()`;

  return runBrowserScript(windowId, script, 'Collect Facebook timeline posts');
};

const collectNamedProfileLinks = async (
  windowId: string,
  reason: string,
  maxResults: number,
  query?: string
) => {
  const script = `(() => {
  const limit = ${Math.max(1, Math.min(50, maxResults))};
  const query = ${JSON.stringify((query || '').toLowerCase())};
  const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const deny = ['home', 'friends', 'friend requests', 'watch', 'marketplace', 'groups', 'gaming', 'message', 'messages', 'follow', 'add friend'];

  const canonicalize = (href) => {
    try {
      const u = new URL(href, location.href);
      u.hash = '';
      u.searchParams.delete('__cft__');
      u.searchParams.delete('__tn__');
      u.searchParams.delete('comment_id');
      u.searchParams.delete('reply_comment_id');
      return u.toString();
    } catch {
      return href;
    }
  };

  const isLikelyProfileUrl = (href) => {
    const lower = String(href || '').toLowerCase();
    if (!lower.includes('facebook.com')) return false;
    if (lower.includes('/search/') || lower.includes('/messages/') || lower.includes('/events/') || lower.includes('/groups/') || lower.includes('/marketplace/') || lower.includes('/watch')) {
      return false;
    }
    if (lower.includes('profile.php?id=')) return true;
    return /facebook\.com\/[a-z0-9._-]+\/?(?:\?|$)/i.test(lower);
  };

  const seen = new Set();
  const results = [];
  const anchors = Array.from(document.querySelectorAll('a[href]'));

  for (const anchor of anchors) {
    if (results.length >= limit) break;
    const hrefRaw = anchor.getAttribute('href') || anchor.href || '';
    if (!hrefRaw) continue;
    const href = canonicalize(hrefRaw);
    if (!isLikelyProfileUrl(href)) continue;

    const name = normalize(anchor.textContent || anchor.getAttribute('aria-label') || '');
    if (!name || name.length < 2 || name.length > 80) continue;

    const lowerName = name.toLowerCase();
    if (deny.some(token => lowerName === token || lowerName.startsWith(token + ' '))) continue;
    if (query && !lowerName.includes(query)) continue;

    const key = lowerName + '|' + href.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({ name, url: href });
  }

  return { people: results, count: results.length };
})()`;

  return runBrowserScript(windowId, script, reason);
};

const openFirstSearchProfile = async (windowId: string, query?: string) => {
  const script = `(() => {
  const target = ${JSON.stringify((query || '').toLowerCase())};
  const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const links = Array.from(document.querySelectorAll('a[href]'));

  const candidates = links
    .map(link => {
      const name = normalize(link.textContent || link.getAttribute('aria-label') || '');
      const href = link.getAttribute('href') || link.href || '';
      return { link, name, href };
    })
    .filter(item => {
      if (!item.name || item.name.length < 2 || item.name.length > 80) return false;
      const lowerHref = item.href.toLowerCase();
      if (!lowerHref.includes('facebook.com')) return false;
      if (lowerHref.includes('/search/') || lowerHref.includes('/messages/')) return false;
      if (target && !item.name.toLowerCase().includes(target)) return false;
      return lowerHref.includes('profile.php?id=') || /facebook\.com\/[a-z0-9._-]+\/?(?:\?|$)/i.test(lowerHref);
    });

  const first = candidates[0];
  if (!first) return { opened: false };

  try { first.link.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    first.link.click();
    return { opened: true, openedName: first.name, openedUrl: first.href };
  } catch {
    return { opened: false, openedName: first.name, openedUrl: first.href };
  }
})()`;

  return runBrowserScript(windowId, script, 'Open first Facebook profile search result');
};

const collectMessageThreads = async (windowId: string, maxResults: number) => {
  const script = `(() => {
  const limit = ${Math.max(1, Math.min(50, maxResults))};
  const normalize = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const seen = new Set();
  const threads = [];

  const links = Array.from(document.querySelectorAll('a[href*="/messages/t/"], a[href*="messenger.com/t/"]'));
  for (const link of links) {
    if (threads.length >= limit) break;
    const name = normalize(link.textContent || link.getAttribute('aria-label') || '');
    if (!name || name.length < 2) continue;
    const hrefRaw = link.getAttribute('href') || link.href || '';
    if (!hrefRaw) continue;

    let href = hrefRaw;
    try { href = new URL(hrefRaw, location.href).toString(); } catch {}
    const key = name.toLowerCase() + '|' + href.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    threads.push({ name, threadUrl: href });
  }

  return { threads, count: threads.length };
})()`;

  return runBrowserScript(windowId, script, 'Collect Facebook message threads');
};

const clickMessageButtonOnProfile = async (windowId: string) => {
  const script = `(() => {
  const lower = (s) => String(s || '').toLowerCase();
  const candidates = Array.from(document.querySelectorAll('button,a,[role="button"],[role="link"]'));
  const match = candidates.find(node => {
    const text = lower(node.textContent || '');
    const aria = lower(node.getAttribute?.('aria-label') || '');
    const combined = text + ' ' + aria;
    return combined.includes('message');
  });

  if (!match) return { opened: false, reason: 'message_button_not_found' };

  try { match.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try {
    (match as HTMLElement).click();
    return { opened: true };
  } catch {
    return { opened: false, reason: 'message_button_click_failed' };
  }
})()`;

  return runBrowserScript(windowId, script, 'Open Facebook profile message composer');
};

const sendMessageInComposer = async (windowId: string, messageText: string) => {
  const script = `(() => {
  const text = ${JSON.stringify(messageText)};
  const input = document.querySelector(
    'div[role="textbox"][contenteditable="true"], div[contenteditable="true"][aria-label*="Message" i], p[contenteditable="true"], textarea'
  );

  if (!input) {
    return { sent: false, reason: 'message_input_not_found' };
  }

  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    input.focus();
    input.textContent = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const sendButton = document.querySelector(
    'button[aria-label*="Send" i], div[role="button"][aria-label*="Send" i], button[type="submit"]'
  );

  if (sendButton instanceof HTMLElement) {
    sendButton.click();
    return { sent: true, method: 'send_button' };
  }

  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
  return { sent: true, method: 'enter_key' };
})()`;

  return runBrowserScript(windowId, script, 'Send Facebook Messenger message');
};

const requiresAuth = (action: FacebookAction): boolean => {
  return action !== 'open';
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  let targetUrl = BASE_URL;

  if (input.action === 'view_timeline') {
    targetUrl = TIMELINE_URL;
  } else if (input.action === 'list_friends') {
    targetUrl = FRIENDS_URL;
  } else if (input.action === 'view_messages') {
    targetUrl = input.threadUrl || MESSAGES_URL;
  } else if (input.action === 'search_people') {
    if (!input.query) {
      throw new Error('query is required for search_people action.');
    }
    targetUrl = buildSearchPeopleUrl(input.query);
  } else if (input.action === 'open_profile') {
    if (input.recipientProfileUrl) {
      targetUrl = input.recipientProfileUrl;
    } else if (input.recipientName) {
      targetUrl = buildSearchPeopleUrl(input.recipientName);
    } else {
      throw new Error('recipientProfileUrl or recipientName is required for open_profile action.');
    }
  } else if (input.action === 'send_message') {
    if (!input.messageText) {
      throw new Error('messageText is required for send_message action.');
    }
    if (input.threadUrl) {
      targetUrl = input.threadUrl;
    } else if (input.recipientProfileUrl) {
      targetUrl = input.recipientProfileUrl;
    } else {
      targetUrl = MESSAGES_URL;
    }
  }

  const nav = await navigateTo(targetUrl, input, 'Open Facebook');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  if (requiresAuth(input.action)) {
    const authState = await checkFacebookAuthState(nav.windowId);
    if (authState.blocked) {
      throw new Error(`not_logged_in_or_blocked:${authState.reason || 'unknown'}`);
    }
  }

  let data: FacebookToolOutput['data'] | undefined;

  if (input.action === 'view_timeline') {
    const posts = await collectTimelinePosts(nav.windowId, input.maxResults);
    data = (posts && typeof posts === 'object' ? (posts as Record<string, unknown>) : {}) as Record<
      string,
      unknown
    >;
  }

  if (input.action === 'list_friends') {
    const friends = await collectNamedProfileLinks(
      nav.windowId,
      'Collect Facebook friends',
      input.maxResults
    );
    data =
      friends && typeof friends === 'object'
        ? (friends as Record<string, unknown>)
        : { friends: [] };
  }

  if (input.action === 'search_people') {
    const people = await collectNamedProfileLinks(
      nav.windowId,
      'Collect Facebook people search results',
      input.maxResults,
      input.query
    );
    data =
      people && typeof people === 'object' ? (people as Record<string, unknown>) : { people: [] };
  }

  if (input.action === 'open_profile' && input.recipientName && !input.recipientProfileUrl) {
    const opened = input.openFirstProfile
      ? await openFirstSearchProfile(nav.windowId, input.recipientName)
      : { opened: false, reason: 'openFirstProfile_disabled' };
    if ((opened as any)?.opened) {
      await sleep(900);
    }
    data = opened && typeof opened === 'object' ? (opened as Record<string, unknown>) : undefined;
  }

  if (input.action === 'view_messages') {
    const threads = await collectMessageThreads(nav.windowId, input.maxResults);
    data =
      threads && typeof threads === 'object'
        ? (threads as Record<string, unknown>)
        : { threads: [] };
  }

  if (input.action === 'send_message') {
    const sendData: Record<string, unknown> = {};

    if (input.threadUrl) {
      // Thread already selected via direct URL.
    } else if (input.recipientProfileUrl) {
      const openedFromProfile = await clickMessageButtonOnProfile(nav.windowId);
      Object.assign(
        sendData,
        openedFromProfile && typeof openedFromProfile === 'object' ? openedFromProfile : {}
      );
      await sleep(1100);
    } else if (input.recipientName) {
      await navigateInWindow(
        nav.windowId,
        buildSearchPeopleUrl(input.recipientName),
        'Navigate to Facebook people search for recipient'
      );
      await sleep(1200);
      const openedProfile = await openFirstSearchProfile(nav.windowId, input.recipientName);
      Object.assign(sendData, { openedProfile });
      if ((openedProfile as any)?.opened !== true) {
        throw new Error(
          `recipient_profile_not_found:${parseString((openedProfile as any)?.reason) || 'unknown'}`
        );
      }
      await sleep(1000);
      const openedFromSearch = await clickMessageButtonOnProfile(nav.windowId);
      Object.assign(sendData, {
        openedFromSearch,
      });
      if ((openedFromSearch as any)?.opened !== true) {
        throw new Error(
          `recipient_thread_not_found:${parseString((openedFromSearch as any)?.reason) || 'unknown'}`
        );
      }
      await sleep(1300);
    }

    const sent = await sendMessageInComposer(nav.windowId, input.messageText || '');
    Object.assign(sendData, sent && typeof sent === 'object' ? sent : {});
    data = sendData;
  }

  const refreshedPageInfo = await getPageInfo(nav.windowId, 'Read Facebook page info');

  const view = input.returnView ? await captureView(nav.appId, 'Capture Facebook view') : undefined;

  const output: FacebookToolOutput = {
    success: true,
    action: input.action,
    query: input.query,
    recipientName: input.recipientName,
    recipientProfileUrl: input.recipientProfileUrl,
    threadUrl: input.threadUrl,
    messageText: input.messageText,
    url: refreshedPageInfo.url || nav.url,
    title: refreshedPageInfo.title || nav.title,
    windowId: nav.windowId,
    ...(nav.tabId ? { tabId: nav.tabId } : {}),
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
  console.error('[custom_web_facebook] Failed:', error);
  const output: FacebookToolOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
