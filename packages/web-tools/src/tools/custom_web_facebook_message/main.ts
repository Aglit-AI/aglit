#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { finalizeWebToolOutput, runTool, sleep, unwrapToolResult } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenProfileAction } from './actions/open-profile';
import { runSendMessageAction } from './actions/send-message';

type FacebookMessageAction = 'open_profile' | 'send_message';

type FacebookMessageInput = {
  action: FacebookMessageAction;
  exactUserId?: string;
  profileUrl?: string;
  searchQuery?: string;
  messageText?: string;
  windowId?: string;
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
};

type FacebookMessageOutput = {
  success?: boolean;
  action?: string;
  exactUserId?: string;
  profileUrl?: string;
  searchQuery?: string;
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
  appId?: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
};

const BASE_URL = 'https://www.facebook.com';
const DEFAULT_WAIT_MS = 1200;
const DEDICATED_TAB_MARKER_PREFIX = '__aglit_fb_message_tab__';
let lastAction: FacebookMessageAction | undefined;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const parseWindowId = (value: unknown): string | undefined => {
  const asString = parseString(value);
  if (asString) return asString;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return undefined;
};

const parseBoolean = (value: unknown): boolean | undefined => {
  if (typeof value !== 'boolean') return undefined;
  return value;
};

type NormalizedInput = FacebookMessageInput & {
  action: FacebookMessageAction;
  waitMs: number;
  returnView: boolean;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open_profile') as FacebookMessageAction;
  const allowed: FacebookMessageAction[] = ['open_profile', 'send_message'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    exactUserId: parseString(raw.exactUserId) || parseString(raw.userId),
    profileUrl: parseString(raw.profileUrl) || parseString(raw.recipientProfileUrl),
    searchQuery: parseString(raw.searchQuery) || parseString(raw.recipientName),
    messageText: parseString(raw.messageText),
    windowId: parseWindowId(raw.windowId),
    browserType: parseString(raw.browserType) as FacebookMessageInput['browserType'],
    displayNumber: parseNumber(raw.displayNumber),
    waitMs: waitMs && waitMs >= 0 ? Math.min(waitMs, 10000) : DEFAULT_WAIT_MS,
    returnView: parseBoolean(raw.returnView) ?? false,
  };
};

const buildPeopleSearchUrl = (query: string): string => {
  const url = new URL(`${BASE_URL}/search/people/`);
  url.searchParams.set('q', query);
  return url.toString();
};

const buildProfileUrlFromExactUserId = (exactUserId: string): string => {
  const trimmed = exactUserId.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const normalizedPath = trimmed.replace(/^\/+/, '').replace(/\/+$/, '');
  return `${BASE_URL}/${normalizedPath}`;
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
  const windowId = parseString(navResult.windowId) || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    appId: parseString(navResult.appId),
    url: parseString(navResult.url) || url,
    title: parseString(navResult.title),
    capturePath: parseString(navResult.capturePath),
    screenshotPath: parseString(navResult.screenshotPath),
  };
};

const navigateInWindow = async (windowId: string, url: string, reason: string): Promise<void> => {
  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'navigate',
      windowId,
      url,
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

const getDedicatedTabMarker = async (windowId: string): Promise<string | undefined> => {
  const result = await runBrowserScript(
    windowId,
    `(() => {
      const prefix = ${JSON.stringify(DEDICATED_TAB_MARKER_PREFIX)};
      const value = String(window.name || '').trim();
      return value.startsWith(prefix) ? value : null;
    })()`,
    'Read Facebook dedicated tab marker'
  );
  return parseString(result);
};

const createDedicatedTabMarker = (): string =>
  `${DEDICATED_TAB_MARKER_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const setDedicatedTabMarker = async (windowId: string, marker: string): Promise<string> => {
  const result = await runBrowserScript(
    windowId,
    `(() => {
      const marker = ${JSON.stringify(marker)};
      window.name = marker;
      return String(window.name || '');
    })()`,
    'Set Facebook dedicated tab marker'
  );
  const stored = parseString(result);
  if (!stored || stored !== marker) {
    throw new Error('failed_to_set_dedicated_tab_marker');
  }
  return stored;
};

const ensureDedicatedTabMarker = async (windowId: string): Promise<string> => {
  const existing = await getDedicatedTabMarker(windowId);
  if (existing) return existing;
  return setDedicatedTabMarker(windowId, createDedicatedTabMarker());
};

const requireDedicatedTabMarker = async (windowId: string): Promise<string> => {
  const marker = await getDedicatedTabMarker(windowId);
  if (!marker) {
    throw new Error(
      'send_message_requires_dedicated_tab: call open_profile first and reuse its windowId.'
    );
  }
  return marker;
};

const captureView = async (
  appId: string | undefined,
  reason: string
): Promise<{ indexPath?: string; indexUri?: string; windowId?: string }> => {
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
    indexPath: parseString(vision?.indexPath),
    indexUri: parseString(vision?.indexUri),
    windowId: parseString(window?.windowId) || parseString(viewResult.windowId),
  };
};

const getPageInfo = async (windowId: string): Promise<{ url?: string; title?: string }> => {
  try {
    const result = await runBrowserScript(
      windowId,
      '({ url: location.href, title: document.title })',
      'Read Facebook page info'
    );
    if (result && typeof result === 'object') {
      return {
        url: parseString((result as Record<string, unknown>).url),
        title: parseString((result as Record<string, unknown>).title),
      };
    }
  } catch {
    // Ignore page info failures.
  }

  return {};
};

const checkFacebookAuthState = async (
  windowId: string
): Promise<{ blocked: boolean; reason?: string }> => {
  const script = `(() => {
    const currentUrl = String(location.href || '').toLowerCase();
    const body = String(document.body?.innerText || '').toLowerCase();
    const hasCredentialInput = Boolean(
      document.querySelector(
        'input[type="email"], input[type="password"], input[name*="email" i], input[name*="pass" i]'
      )
    );

    if (
      currentUrl.includes('/login') ||
      currentUrl.includes('checkpoint') ||
      currentUrl.includes('/recover') ||
      currentUrl.includes('/device')
    ) {
      return { blocked: true, reason: 'login_url' };
    }

    if (hasCredentialInput) {
      return { blocked: true, reason: 'credential_inputs_visible' };
    }

    if (
      body.includes('log in to facebook') ||
      body.includes('you must log in') ||
      body.includes('enter security code')
    ) {
      return { blocked: true, reason: 'auth_prompt_visible' };
    }

    return { blocked: false };
  })()`;

  const result = await runBrowserScript(windowId, script, 'Facebook auth state check');
  if (result && typeof result === 'object') {
    return {
      blocked: (result as any).blocked === true,
      reason: parseString((result as any).reason),
    };
  }
  return { blocked: false };
};

const openFirstSearchProfile = async (windowId: string, query?: string) => {
  const script = `(() => {
    const target = ${JSON.stringify((query || '').toLowerCase())};
    const normalize = text => String(text || '').replace(/\\s+/g, ' ').trim();
    const links = Array.from(document.querySelectorAll('a[href]'));

    const candidates = links
      .map(link => {
        const name = normalize(link.textContent || link.getAttribute('aria-label') || link.getAttribute('title') || '');
        const hrefRaw = link.getAttribute('href') || link.href || '';
        let href = hrefRaw;
        try { href = new URL(hrefRaw, location.href).toString(); } catch {}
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
    if (!first) return { opened: false, reason: 'profile_not_found' };

    try { first.link.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try {
      first.link.click();
      return { opened: true, openedName: first.name, openedUrl: first.href };
    } catch {
      return { opened: false, reason: 'profile_click_failed', openedName: first.name, openedUrl: first.href };
    }
  })()`;

  return runBrowserScript(windowId, script, 'Open first Facebook profile result');
};

const hasMessageComposerInput = async (windowId: string): Promise<boolean> => {
  const script = `(() => {
    const inMessagesRoute = /\\/messages\\//i.test(String(location.href || ''));
    if (!inMessagesRoute) return false;

    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const looksLikeCommentBox = node => {
      const aria = normalize(node.getAttribute?.('aria-label') || '');
      const placeholder = normalize(node.getAttribute?.('placeholder') || '');
      const combined = aria + ' ' + placeholder;
      if (combined.includes('comment') || combined.includes('reply')) return true;
      return Boolean(
        node.closest(
          '[aria-label*="comment" i], [data-testid*="comment" i], article, [role="article"], [role="feed"], [data-pagelet*="FeedUnit"]'
        )
      );
    };

    const candidates = Array.from(
      document.querySelectorAll(
        'div[role="textbox"][contenteditable="true"], div[contenteditable="true"], p[contenteditable="true"], textarea'
      )
    );
    return candidates.some(node => {
      if (!(node instanceof HTMLElement)) return false;
      if (looksLikeCommentBox(node)) return false;
      const marker = normalize(node.getAttribute('aria-label') || '') + ' ' + normalize(node.getAttribute('placeholder') || '');
      return marker.includes('message') || inMessagesRoute;
    });
  })()`;

  const result = await runBrowserScript(windowId, script, 'Check Facebook message composer');
  return result === true;
};

const isInactiveChatPromptVisible = async (windowId: string): Promise<boolean> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const pageText = normalize(document.body?.innerText || '');
    return pageText.includes('this chat is no longer active');
  })()`;

  const result = await runBrowserScript(windowId, script, 'Check inactive Facebook chat prompt');
  return result === true;
};

const switchToOtherChatIfPrompted = async (
  windowId: string
): Promise<{ switched: boolean; reason?: string }> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const pageText = normalize(document.body?.innerText || '');
    if (!pageText.includes('this chat is no longer active')) {
      return { switched: false, reason: 'inactive_chat_prompt_not_present' };
    }

    const candidates = Array.from(document.querySelectorAll('button, [role="button"], a'));
    const match = candidates.find(node => {
      const text = normalize(node.textContent || '');
      const aria = normalize(node.getAttribute?.('aria-label') || '');
      const title = normalize(node.getAttribute?.('title') || '');
      const combined = text + ' ' + aria + ' ' + title;
      return combined.includes('switch to other chat');
    });

    if (!match) {
      return { switched: false, reason: 'switch_button_not_found' };
    }

    try { match.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try {
      match.click();
      return { switched: true };
    } catch {
      return { switched: false, reason: 'switch_button_click_failed' };
    }
  })()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'Switch inactive Facebook chat when prompted'
  );
  if (result && typeof result === 'object') {
    return {
      switched: (result as any).switched === true,
      reason: parseString((result as any).reason),
    };
  }
  return { switched: false, reason: 'unknown' };
};

const isPrivateThreadContext = async (
  windowId: string
): Promise<{ inThread: boolean; url?: string; reason?: string }> => {
  const script = `(() => {
    const href = String(location.href || '');
    const lower = href.toLowerCase();
    if (!lower.includes('/messages/')) {
      return { inThread: false, url: href, reason: 'not_messages_route' };
    }

    const hasThreadPath = /\\/messages\\/(t|new)\\//i.test(href) || /\\/messages\\/?$/i.test(href);
    const hasMessageInput = Boolean(
      document.querySelector(
        'div[role="textbox"][contenteditable="true"][aria-label*="Message" i], textarea[aria-label*="Message" i], textarea[placeholder*="Message" i]'
      )
    );
    if (!hasThreadPath && !hasMessageInput) {
      return { inThread: false, url: href, reason: 'messages_route_without_thread_or_input' };
    }

    return { inThread: true, url: href };
  })()`;

  const result = await runBrowserScript(windowId, script, 'Verify Facebook private thread context');
  if (result && typeof result === 'object') {
    return {
      inThread: (result as any).inThread === true,
      url: parseString((result as any).url),
      reason: parseString((result as any).reason),
    };
  }
  return { inThread: false, reason: 'unknown' };
};

const recoverInactiveChatIfNeeded = async (
  windowId: string
): Promise<{
  recovered: boolean;
  attempts: Array<{
    switched: boolean;
    reason?: string;
    promptVisible: boolean;
    composerReady: boolean;
  }>;
}> => {
  const attempts: Array<{
    switched: boolean;
    reason?: string;
    promptVisible: boolean;
    composerReady: boolean;
  }> = [];

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const switched = await switchToOtherChatIfPrompted(windowId);
    if (switched.switched) {
      await sleep(900);
    }
    const promptVisible = await isInactiveChatPromptVisible(windowId);
    const composerReady = await hasMessageComposerInput(windowId);
    attempts.push({
      switched: switched.switched,
      reason: switched.reason,
      promptVisible,
      composerReady,
    });
    if (!promptVisible && composerReady) {
      return { recovered: true, attempts };
    }
    await sleep(500);
  }

  return { recovered: false, attempts };
};

const sendMessageInComposer = async (
  windowId: string,
  messageText: string,
  mode: 'auto' | 'enter' = 'auto'
) => {
  const script = `(() => {
    const text = ${JSON.stringify(messageText)};
    const mode = ${JSON.stringify(mode)};
    const inMessagesRoute = /\\/messages\\//i.test(String(location.href || ''));
    if (!inMessagesRoute) {
      return { sent: false, reason: 'not_in_private_messages_route' };
    }

    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const looksLikeCommentBox = node => {
      const aria = normalize(node.getAttribute?.('aria-label') || '');
      const placeholder = normalize(node.getAttribute?.('placeholder') || '');
      const combined = aria + ' ' + placeholder;
      if (combined.includes('comment') || combined.includes('reply')) return true;
      return Boolean(
        node.closest(
          '[aria-label*="comment" i], [data-testid*="comment" i], article, [role="article"], [role="feed"], [data-pagelet*="FeedUnit"]'
        )
      );
    };

    const candidates = Array.from(
      document.querySelectorAll(
        'div[role="textbox"][contenteditable="true"], div[contenteditable="true"], p[contenteditable="true"], textarea'
      )
    );
    const input = candidates.find(node => {
      if (!(node instanceof HTMLElement)) return false;
      if (looksLikeCommentBox(node)) return false;
      const marker = normalize(node.getAttribute('aria-label') || '') + ' ' + normalize(node.getAttribute('placeholder') || '');
      return marker.includes('message') || inMessagesRoute;
    });

    if (!input) {
      return { sent: false, reason: 'message_input_not_found' };
    }

    if (input instanceof HTMLTextAreaElement) {
      input.focus();
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      input.focus();
      const selection = window.getSelection?.();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(input);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      try { document.execCommand('insertText', false, text); } catch {}
      if (!String(input.textContent || '').trim()) {
        input.textContent = text;
      }
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (mode !== 'enter') {
      const sendButton = document.querySelector(
        'button[aria-label*="Send" i], div[role="button"][aria-label*="Send" i], button[type="submit"], [data-testid*="send" i]'
      );

      if (sendButton instanceof HTMLElement) {
        sendButton.click();
        return { sent: true, method: 'send_button' };
      }
    }

    const keyboardPayload = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    input.dispatchEvent(new KeyboardEvent('keydown', keyboardPayload));
    input.dispatchEvent(new KeyboardEvent('keypress', keyboardPayload));
    input.dispatchEvent(new KeyboardEvent('keyup', keyboardPayload));
    return { sent: true, method: 'enter_key' };
  })()`;

  return runBrowserScript(windowId, script, 'Send Facebook message');
};

const didMessageAppearInThread = async (
  windowId: string,
  messageText: string
): Promise<boolean> => {
  const script = `(() => {
    if (!/\\/messages\\//i.test(String(location.href || ''))) {
      return false;
    }
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const target = normalize(${JSON.stringify(messageText)});
    if (!target) return false;

    const candidates = Array.from(
      document.querySelectorAll(
        '[role="row"] [dir="auto"], div[dir="auto"], span[dir="auto"], p, div[data-testid*="message" i]'
      )
    );

    for (const node of candidates) {
      if (!(node instanceof HTMLElement)) continue;
      if (node.closest('[contenteditable="true"], textarea')) continue;
      const text = normalize(node.textContent || '');
      if (!text) continue;
      if (text === target || text.includes(target)) {
        return true;
      }
    }

    return false;
  })()`;

  const result = await runBrowserScript(
    windowId,
    script,
    'Check whether sent Facebook message is visible'
  );
  return result === true;
};

const waitForMessageToAppear = async (
  windowId: string,
  messageText: string,
  maxWaitMs: number
): Promise<boolean> => {
  const deadline = Date.now() + Math.max(1000, maxWaitMs);
  while (Date.now() < deadline) {
    const visible = await didMessageAppearInThread(windowId, messageText);
    if (visible) return true;
    await sleep(700);
  }
  return false;
};

const extractProfileDisplayName = async (windowId: string): Promise<string | undefined> => {
  const script = `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const h1 = document.querySelector('h1');
    const h1Text = normalize(h1?.textContent || '');
    if (h1Text && h1Text.length >= 2 && h1Text.length <= 120) {
      return h1Text;
    }

    const title = normalize(document.title || '');
    const cleaned = normalize(title.replace(/^\\(\\d+\\)\\s*/, '').replace(/\\s*\\|.*$/, ''));
    if (cleaned && cleaned.length >= 2 && cleaned.length <= 120) {
      return cleaned;
    }

    return null;
  })()`;

  const result = await runBrowserScript(windowId, script, 'Extract Facebook profile display name');
  return parseString(result);
};

const normalizePotentialUserId = (value: string | undefined): string | undefined => {
  const raw = parseString(value);
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (/^\/profile\.php$/i.test(url.pathname || '')) {
        const idParam = parseString(url.searchParams.get('id') || undefined);
        if (idParam) return idParam;
      }
      const pathSegment = url.pathname
        .split('/')
        .map(part => part.trim())
        .filter(Boolean)[0];
      return parseString(pathSegment);
    } catch {
      return undefined;
    }
  }
  return parseString(raw.split(/[/?#]/)[0]);
};

const formatExactUserIdForSearch = (value: string | undefined): string | undefined => {
  const normalized = normalizePotentialUserId(value);
  if (!normalized) return undefined;
  const expanded = normalized
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return parseString(expanded);
};

const openComposerFromSearchFlow = async (
  windowId: string,
  searchQuery: string,
  data: Record<string, unknown>
) => {
  const switchedBeforeOpen = await switchToOtherChatIfPrompted(windowId);
  data.switchFromInactiveSearchPrompt = switchedBeforeOpen;
  if (switchedBeforeOpen.switched) {
    await sleep(900);
  }

  const openedProfile = await openFirstSearchProfile(windowId, searchQuery);
  data.openedProfile = openedProfile;

  if ((openedProfile as any)?.opened !== true) {
    throw new Error(
      `recipient_profile_not_found:${parseString((openedProfile as any)?.reason) || 'unknown'}`
    );
  }

  await sleep(1000);
  const openedProfileUrl = parseString((openedProfile as any)?.openedUrl);
  const threadUserId = normalizePotentialUserId(openedProfileUrl);
  data.searchResolvedThreadUserId = threadUserId;
  if (!threadUserId) {
    throw new Error('recipient_thread_not_resolved_from_profile');
  }

  await navigateInWindow(
    windowId,
    `${BASE_URL}/messages/t/${encodeURIComponent(threadUserId)}`,
    'Open private Facebook thread from search profile'
  );
  await sleep(1200);

  const switchedAfterOpen = await switchToOtherChatIfPrompted(windowId);
  data.switchFromInactiveSearchAfterOpen = switchedAfterOpen;
  if (switchedAfterOpen.switched) {
    await sleep(900);
  }
  data.searchInactiveRecovery = await recoverInactiveChatIfNeeded(windowId);

  await sleep(1200);
  return { threadUserId };
};

const resolveTargetProfileUrl = (input: NormalizedInput): string | undefined => {
  if (input.exactUserId) {
    return buildProfileUrlFromExactUserId(input.exactUserId);
  }
  if (input.profileUrl) {
    return input.profileUrl;
  }
  return undefined;
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);
  lastAction = input.action;
  const data: Record<string, unknown> = {};
  let nav: NavigationResult | undefined;

  try {
    const exactProfileUrl = resolveTargetProfileUrl(input);

    if (input.action === 'send_message' && !input.messageText) {
      throw new Error('messageText is required for send_message action.');
    }
    if (input.action === 'send_message' && !input.windowId) {
      throw new Error(
        'send_message_requires_window_id: call open_profile first and pass its windowId to send_message.'
      );
    }
    if (input.action === 'send_message' && input.windowId) {
      data.dedicatedTabMarker = await requireDedicatedTabMarker(input.windowId);
    }

    const initialUrl = resolveTargetUrl(
      { exactProfileUrl, searchQuery: input.searchQuery },
      buildPeopleSearchUrl
    );
    nav = await navigateTo(initialUrl, input, 'Open Facebook profile/message flow');
    if (input.action === 'open_profile') {
      data.dedicatedTabMarker = await ensureDedicatedTabMarker(nav.windowId);
    }

    if (input.waitMs) {
      await sleep(input.waitMs);
    }

    const authState = await checkFacebookAuthState(nav.windowId);
    if (authState.blocked) {
      throw new Error(`not_logged_in_or_blocked:${authState.reason || 'unknown'}`);
    }

    if (input.action === 'open_profile') {
      if (!exactProfileUrl && input.searchQuery) {
        const profileWindowId = nav.windowId;
        const openedProfile = await runOpenProfileAction(true, () =>
          openFirstSearchProfile(profileWindowId, input.searchQuery)
        );
        data.openedProfile = openedProfile;
        if ((openedProfile as any)?.opened === true) {
          await sleep(1000);
        }
      }
    }

    if (input.action === 'send_message') {
      await runSendMessageAction();
      if (exactProfileUrl) {
        const threadUserId = normalizePotentialUserId(input.exactUserId);
        if (threadUserId) {
          await navigateInWindow(
            nav.windowId,
            `${BASE_URL}/messages/t/${encodeURIComponent(threadUserId)}`,
            'Open direct Facebook thread from exact user id'
          );
          await sleep(1200);
        }

        const switchedBeforeExactOpen = await switchToOtherChatIfPrompted(nav.windowId);
        data.switchFromInactiveExactPrompt = switchedBeforeExactOpen;
        if (switchedBeforeExactOpen.switched) {
          await sleep(900);
        }

        let composerReady = await hasMessageComposerInput(nav.windowId);
        data.exactComposerReady = composerReady;
        if (!composerReady) {
          const fallbackQuery = input.searchQuery || input.exactUserId;
          if (!fallbackQuery) {
            throw new Error('recipient_thread_not_found:exact_composer_not_ready');
          }

          await navigateInWindow(
            nav.windowId,
            buildPeopleSearchUrl(fallbackQuery),
            'Search Facebook people to recover message composer'
          );
          await sleep(1200);
          await openComposerFromSearchFlow(nav.windowId, fallbackQuery, data);
          composerReady = await hasMessageComposerInput(nav.windowId);
        }
      } else if (input.searchQuery) {
        await openComposerFromSearchFlow(nav.windowId, input.searchQuery, data);
      }

      const switchedBeforeSend = await switchToOtherChatIfPrompted(nav.windowId);
      data.switchFromInactiveBeforeSend = switchedBeforeSend;
      if (switchedBeforeSend.switched) {
        await sleep(900);
      }
      data.preSendInactiveRecovery = await recoverInactiveChatIfNeeded(nav.windowId);
      const privateContext = await isPrivateThreadContext(nav.windowId);
      data.privateThreadContext = privateContext;
      if (!privateContext.inThread) {
        throw new Error(`private_thread_not_ready:${privateContext.reason || 'unknown'}`);
      }

      const firstAttempt = await sendMessageInComposer(
        nav.windowId,
        input.messageText || '',
        'auto'
      );
      data.sent = (firstAttempt as any)?.sent === true;
      data.sendResult = firstAttempt;

      if ((firstAttempt as any)?.sent !== true) {
        throw new Error(
          `message_send_failed:${parseString((firstAttempt as any)?.reason) || 'unknown'}`
        );
      }

      let confirmed = await waitForMessageToAppear(nav.windowId, input.messageText || '', 9000);
      if (!confirmed) {
        const secondAttempt = await sendMessageInComposer(
          nav.windowId,
          input.messageText || '',
          'enter'
        );
        data.sendRetryResult = secondAttempt;
        if ((secondAttempt as any)?.sent === true) {
          confirmed = await waitForMessageToAppear(nav.windowId, input.messageText || '', 9000);
        }
      }

      if (!confirmed && exactProfileUrl) {
        const threadUserId = normalizePotentialUserId(input.exactUserId);
        if (threadUserId) {
          await navigateInWindow(
            nav.windowId,
            `${BASE_URL}/messages/t/${encodeURIComponent(threadUserId)}`,
            'Retry exact Facebook thread for send confirmation'
          );
          await sleep(1200);
          data.exactThreadRecoverySwitch = await switchToOtherChatIfPrompted(nav.windowId);
          data.exactThreadRecovery = await recoverInactiveChatIfNeeded(nav.windowId);

          const threadSend = await sendMessageInComposer(
            nav.windowId,
            input.messageText || '',
            'auto'
          );
          data.exactThreadSendResult = threadSend;
          if ((threadSend as any)?.sent === true) {
            confirmed = await waitForMessageToAppear(nav.windowId, input.messageText || '', 9000);
          }
          if (!confirmed) {
            const threadSendRetry = await sendMessageInComposer(
              nav.windowId,
              input.messageText || '',
              'enter'
            );
            data.exactThreadSendRetryResult = threadSendRetry;
            if ((threadSendRetry as any)?.sent === true) {
              confirmed = await waitForMessageToAppear(nav.windowId, input.messageText || '', 9000);
            }
          }
        }
      }

      if (!confirmed && exactProfileUrl) {
        const derivedName = await extractProfileDisplayName(nav.windowId);
        const fallbackQueries = [
          derivedName,
          input.searchQuery,
          formatExactUserIdForSearch(input.exactUserId),
          input.exactUserId,
        ]
          .map(value => parseString(value))
          .filter((value, index, arr): value is string => {
            if (!value) return false;
            const lower = value.toLowerCase();
            if (lower === 'facebook') return false;
            return arr.findIndex(entry => (entry || '').toLowerCase() === lower) === index;
          });

        data.exactFallbackQueries = fallbackQueries;

        for (const fallbackQuery of fallbackQueries) {
          await navigateInWindow(
            nav.windowId,
            buildPeopleSearchUrl(fallbackQuery),
            'Fallback to Facebook people search for exact profile message send'
          );
          await sleep(1200);
          await openComposerFromSearchFlow(nav.windowId, fallbackQuery, data);

          const thirdAttempt = await sendMessageInComposer(
            nav.windowId,
            input.messageText || '',
            'auto'
          );
          data.sendFallbackResult = thirdAttempt;
          data.exactFallbackQueryUsed = fallbackQuery;
          if ((thirdAttempt as any)?.sent === true) {
            confirmed = await waitForMessageToAppear(nav.windowId, input.messageText || '', 9000);
            if (confirmed) {
              break;
            }
          }
        }
      }

      data.confirmed = confirmed;
      if (!confirmed) {
        throw new Error('message_not_confirmed_in_thread');
      }
    }

    const refreshedPage = await getPageInfo(nav.windowId);
    const view = input.returnView
      ? await captureView(nav.appId, 'Capture Facebook message view')
      : undefined;

    const output: FacebookMessageOutput = {
      success: true,
      action: input.action,
      exactUserId: input.exactUserId,
      profileUrl: input.profileUrl,
      searchQuery: input.searchQuery,
      messageText: input.messageText,
      url: refreshedPage.url || nav.url,
      title: refreshedPage.title || nav.title,
      windowId: nav.windowId,
      appId: nav.appId,
      capturePath: nav.capturePath,
      screenshotPath: nav.screenshotPath,
      view,
      data,
    };

    console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
    process.exit(0);
  } catch (error) {
    const page = nav ? await getPageInfo(nav.windowId).catch(() => ({})) : {};
    const message = error instanceof Error ? error.message : String(error);
    const errorContext = {
      action: input.action,
      exactUserId: input.exactUserId,
      profileUrl: input.profileUrl,
      searchQuery: input.searchQuery,
      windowId: nav?.windowId,
      navUrl: nav?.url,
      pageUrl: parseString((page as Record<string, unknown>).url),
      pageTitle: parseString((page as Record<string, unknown>).title),
      data,
      error: message,
    };

    console.error(
      '[custom_web_facebook_message] Failed context:',
      JSON.stringify(errorContext, null, 2)
    );
    const wrapped = error instanceof Error ? error : new Error(String(error));
    (wrapped as any).toolAction = input.action;
    throw wrapped;
  }
};

run().catch(error => {
  console.error('[custom_web_facebook_message] Failed:', error);
  const output: FacebookMessageOutput = {
    success: false,
    action: lastAction,
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
