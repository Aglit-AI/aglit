#!/usr/bin/env -S npx ts-node
import { resolveToolInput } from './shared/args';
import { finalizeWebToolOutput, runTool, sleep, unwrapToolResult } from './shared/runtime';
import { resolveTargetUrl } from './actions/resolve-target-url';
import { runOpenAction } from './actions/open';
import { runListFriendsAction } from './actions/list-friends';
import { runSearchFriendsAction } from './actions/search-friends';

type FacebookFriendsAction = 'open' | 'list_friends' | 'search_friends';

type FacebookFriendsInput = {
  action: FacebookFriendsAction;
  query?: string;
  maxResults?: number;
  windowId?: string;
  browserType?: 'chrome' | 'safari' | 'firefox' | 'edge';
  displayNumber?: number;
  waitMs?: number;
  returnView?: boolean;
};

type FacebookFriend = {
  name: string;
  profileUrl: string;
  userId?: string;
};

type FacebookFriendsOutput = {
  success?: boolean;
  action?: string;
  query?: string;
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
  data?: {
    people: FacebookFriend[];
    count: number;
  };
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

const BASE_URL = 'https://www.facebook.com';
const FRIENDS_URL = `${BASE_URL}/me/friends`;
const DEFAULT_WAIT_MS = 1200;
const DEFAULT_MAX_RESULTS = 20;

const RESERVED_PROFILE_PATHS = new Set([
  'about',
  'ads',
  'bookmarks',
  'events',
  'friends',
  'gaming',
  'groups',
  'home',
  'login',
  'marketplace',
  'me',
  'messages',
  'notifications',
  'pages',
  'photos',
  'privacy',
  'profile.php',
  'reel',
  'reels',
  'search',
  'settings',
  'share',
  'watch',
]);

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

type NormalizedInput = FacebookFriendsInput & {
  action: FacebookFriendsAction;
  waitMs: number;
  returnView: boolean;
  maxResults: number;
};

const normalizeInput = (raw: Record<string, unknown>): NormalizedInput => {
  const action = (parseString(raw.action) || 'open') as FacebookFriendsAction;
  const allowed: FacebookFriendsAction[] = ['open', 'list_friends', 'search_friends'];
  if (!allowed.includes(action)) {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);
  const maxResults = parseNumber(raw.maxResults);

  return {
    action,
    query: parseString(raw.query),
    maxResults:
      maxResults && maxResults > 0
        ? Math.max(1, Math.min(Math.round(maxResults), 50))
        : DEFAULT_MAX_RESULTS,
    windowId: parseString(raw.windowId),
    browserType: parseString(raw.browserType) as FacebookFriendsInput['browserType'],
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
  const tabId =
    parseString(navResult.tabId) ||
    (navResult.tabId !== undefined && navResult.tabId !== null
      ? String(navResult.tabId)
      : undefined);
  const windowId = parseString(navResult.windowId) || tabId || input.windowId;
  if (!windowId) {
    throw new Error('Browser windowId missing after navigation.');
  }

  return {
    windowId,
    tabId,
    appId: parseString(navResult.appId),
    url: parseString(navResult.url) || url,
    title: parseString(navResult.title),
    capturePath: parseString(navResult.capturePath),
    screenshotPath: parseString(navResult.screenshotPath),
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

const collectPeople = async (windowId: string, query: string | undefined, maxResults: number) => {
  const script = `(() => {
    const query = ${JSON.stringify((query || '').toLowerCase())};
    const limit = ${Math.max(1, Math.min(50, maxResults))};
    const normalize = text => String(text || '').replace(/\\s+/g, ' ').trim();
    const deny = ['home', 'friends', 'friend requests', 'watch', 'marketplace', 'groups', 'gaming', 'messages'];

    const canonicalize = href => {
      try {
        const url = new URL(href, location.href);
        if (!url.hostname.toLowerCase().includes('facebook.com')) return undefined;
        url.hash = '';
        url.searchParams.delete('__cft__');
        url.searchParams.delete('__tn__');
        url.searchParams.delete('comment_id');
        url.searchParams.delete('reply_comment_id');
        return url.toString();
      } catch {
        return undefined;
      }
    };

    const isLikelyProfileUrl = href => {
      const lower = String(href || '').toLowerCase();
      if (!lower.includes('facebook.com')) return false;
      if (
        lower.includes('/search/') ||
        lower.includes('/messages/') ||
        lower.includes('/events/') ||
        lower.includes('/groups/') ||
        lower.includes('/marketplace/') ||
        lower.includes('/watch/')
      ) {
        return false;
      }
      if (lower.includes('profile.php?id=')) return true;
      return /facebook\.com\/[a-z0-9._-]+\/?(?:\?|$)/i.test(lower);
    };

    const seen = new Set();
    const people = [];
    const links = Array.from(document.querySelectorAll('a[href]'));

    for (const link of links) {
      if (people.length >= limit) break;
      const href = canonicalize(link.getAttribute('href') || link.href || '');
      if (!href || !isLikelyProfileUrl(href)) continue;

      const name = normalize(link.textContent || link.getAttribute('aria-label') || link.getAttribute('title') || '');
      if (!name || name.length < 2 || name.length > 80) continue;

      const lowerName = name.toLowerCase();
      if (deny.some(token => lowerName === token || lowerName.startsWith(token + ' '))) continue;
      if (query && !lowerName.includes(query)) continue;

      const key = lowerName + '|' + href.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      people.push({ name, profileUrl: href });
    }

    return { people, count: people.length };
  })()`;

  return runBrowserScript(windowId, script, 'Collect Facebook friends/search people');
};

const extractFacebookUserId = (profileUrl: string): string | undefined => {
  try {
    const url = new URL(profileUrl);
    if (!url.hostname.toLowerCase().includes('facebook.com')) return undefined;

    if (url.pathname.toLowerCase() === '/profile.php') {
      return parseString(url.searchParams.get('id'));
    }

    const segments = url.pathname
      .split('/')
      .map(segment => segment.trim())
      .filter(Boolean);
    if (segments.length === 0) return undefined;

    const first = segments[0].toLowerCase();
    if (RESERVED_PROFILE_PATHS.has(first)) return undefined;

    return parseString(decodeURIComponent(segments[0]));
  } catch {
    return undefined;
  }
};

const normalizePeopleResult = (raw: unknown): { people: FacebookFriend[]; count: number } => {
  const rawPeople =
    raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).people)
      ? ((raw as Record<string, unknown>).people as Array<Record<string, unknown>>)
      : [];

  const people: FacebookFriend[] = [];
  for (const item of rawPeople) {
    const name = parseString(item.name);
    const profileUrl = parseString(item.profileUrl) || parseString(item.url);
    if (!name || !profileUrl) continue;
    people.push({
      name,
      profileUrl,
      userId: extractFacebookUserId(profileUrl),
    });
  }

  return { people, count: people.length };
};

const run = async () => {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  const targetUrl = resolveTargetUrl(input, BASE_URL, FRIENDS_URL, buildPeopleSearchUrl);

  const nav = await navigateTo(targetUrl, input, 'Open Facebook friends tool');

  if (input.waitMs) {
    await sleep(input.waitMs);
  }

  if (input.action !== 'open') {
    const authState = await checkFacebookAuthState(nav.windowId);
    if (authState.blocked) {
      throw new Error(`not_logged_in_or_blocked:${authState.reason || 'unknown'}`);
    }
  }

  let data: FacebookFriendsOutput['data'];
  if (input.action === 'list_friends' || input.action === 'search_friends') {
    const collect = () =>
      collectPeople(
        nav.windowId,
        input.action === 'search_friends' ? input.query : undefined,
        input.maxResults
      );
    data =
      input.action === 'list_friends'
        ? ((await runListFriendsAction(
            collect,
            normalizePeopleResult
          )) as FacebookFriendsOutput['data'])
        : ((await runSearchFriendsAction(
            collect,
            normalizePeopleResult
          )) as FacebookFriendsOutput['data']);
  }
  if (input.action === 'open') await runOpenAction();

  const refreshedPage = await getPageInfo(nav.windowId);
  const view = input.returnView
    ? await captureView(nav.appId, 'Capture Facebook friends view')
    : undefined;

  const output: FacebookFriendsOutput = {
    success: true,
    action: input.action,
    query: input.query,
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
};

run().catch(error => {
  console.error('[custom_web_facebook_friends] Failed:', error);
  const output: FacebookFriendsOutput = {
    success: false,
    action: 'open',
    error: error instanceof Error ? error.message : String(error),
  };
  console.log(JSON.stringify(finalizeWebToolOutput(output), null, 2));
  process.exit(1);
});
