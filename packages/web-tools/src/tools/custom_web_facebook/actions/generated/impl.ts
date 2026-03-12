import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type FacebookAction =
  | 'view_timeline'
  | 'list_friends'
  | 'search_people'
  | 'open_profile'
  | 'view_messages'
  | 'send_message';

const FACEBOOK_BASE_URL = 'https://www.facebook.com';

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toFiniteNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 40_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const normalizeAbsoluteHttpsUrl = (value: string | undefined, fallback: string): string => {
  if (!value) return fallback;
  try {
    const parsed = new URL(value);
    if (!/^https?:$/i.test(parsed.protocol)) return fallback;
    return parsed.toString();
  } catch {
    return fallback;
  }
};

const resolveTarget = (action: FacebookAction, input: Record<string, unknown>) => {
  const query = toNonEmptyString(input.query);
  const recipientName = toNonEmptyString(input.recipientName);
  const recipientProfileUrl = toNonEmptyString(input.recipientProfileUrl);
  const threadUrl = toNonEmptyString(input.threadUrl);
  const messageText = toNonEmptyString(input.messageText);
  const maxResultsRaw = toFiniteNumber(input.maxResults);
  const maxResults = maxResultsRaw === undefined ? 20 : Math.max(1, Math.min(100, Math.floor(maxResultsRaw)));

  if (action === 'view_timeline') {
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'list_friends') {
    return { url: `${FACEBOOK_BASE_URL}/friends`, extras: { maxResults } };
  }
  if (action === 'search_people') {
    const safeQuery = query || recipientName || 'people';
    return {
      url: `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(safeQuery)}`,
      extras: { query: safeQuery, maxResults },
    };
  }
  if (action === 'open_profile') {
    if (recipientProfileUrl) {
      return {
        url: normalizeAbsoluteHttpsUrl(recipientProfileUrl, `${FACEBOOK_BASE_URL}/`),
        extras: { recipientProfileUrl },
      };
    }
    if (recipientName) {
      return {
        url: `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(recipientName)}`,
        extras: { recipientName, maxResults },
      };
    }
    return { url: `${FACEBOOK_BASE_URL}/`, extras: { maxResults } };
  }
  if (action === 'view_messages') {
    return { url: `${FACEBOOK_BASE_URL}/messages/t/`, extras: { maxResults } };
  }

  const targetUrl = threadUrl
    ? normalizeAbsoluteHttpsUrl(threadUrl, `${FACEBOOK_BASE_URL}/messages/t/`)
    : recipientProfileUrl
      ? normalizeAbsoluteHttpsUrl(recipientProfileUrl, `${FACEBOOK_BASE_URL}/messages/t/`)
      : recipientName
        ? `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(recipientName)}`
        : `${FACEBOOK_BASE_URL}/messages/t/`;
  return {
    url: targetUrl,
    extras: {
      ...(recipientName ? { recipientName } : {}),
      ...(recipientProfileUrl ? { recipientProfileUrl } : {}),
      ...(threadUrl ? { threadUrl } : {}),
      ...(messageText ? { messageText } : {}),
      maxResults,
    },
  };
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{ tabId: string; url?: string; title?: string }> => {
  const navResult = await browserCall(
    'navigate',
    {
      openInNewTab: true,
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      openInBackground: true,
      background: true,
      active: false,
      url,
    },
    `${context.toolId}:${context.action}:navigate`,
    45_000
  );

  const tabId = toTabId(navResult?.tabId);
  if (tabId === undefined) {
    throw new Error('Facebook tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractPeople = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const people = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (people.length >= ${Math.max(1, Math.min(maxResults, 100))}) break;
          const href = String(link.href || '');
          if (!/facebook\.com/i.test(href)) continue;
          if (!/profile\.php|\/[^/?#]+$/i.test(new URL(href).pathname)) continue;

          const profileUrl = href.split('?')[0];
          if (seen.has(profileUrl)) continue;
          seen.add(profileUrl);

          const name = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!name) continue;

          const userMatch = profileUrl.match(/facebook\.com\/(?:profile\.php\?id=)?([^/?#]+)/i);
          const userId = userMatch?.[1] ? normalize(userMatch[1]) : undefined;

          people.push({ name, profileUrl, userId });
        }

        return people;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook:extract_people',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractThreads = async (
  tabId: string,
  maxResults: number
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const threads = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href*="/messages/t/"]'));

        for (const link of links) {
          if (threads.length >= ${Math.max(1, Math.min(maxResults, 100))}) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          seen.add(href);
          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;
          threads.push({ title, threadUrl: href.split('#')[0] });
        }

        return threads;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook:extract_threads',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const draftMessage = async (tabId: string, text: string): Promise<boolean> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const message = ${JSON.stringify(text)};
        const composer = document.querySelector('[contenteditable="true"], textarea');
        if (!composer) return false;
        composer.focus();
        if (composer instanceof HTMLTextAreaElement) {
          composer.value = message;
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        document.execCommand('insertText', false, message);
        return true;
      })()`,
      timeout: 8_000,
    },
    'custom_web_facebook:draft_message',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload === true;
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as FacebookAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const resolved = resolveTarget(action, context.input);
  const maxResults = typeof resolved.extras.maxResults === 'number' ? resolved.extras.maxResults : 20;

  const nav = await navigateToTab(context, resolved.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...resolved.extras,
    url: nav.url ?? resolved.url,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'facebook',
  };

  if (action === 'list_friends' || action === 'search_people' || action === 'open_profile') {
    const people = await extractPeople(nav.tabId, maxResults);
    output.data = {
      people,
      count: people.length,
      ...(action === 'open_profile' ? { opened: true } : {}),
    };
  }

  if (action === 'view_messages') {
    const threads = await extractThreads(nav.tabId, maxResults);
    output.data = {
      threads,
      count: threads.length,
    };
  }

  if (action === 'send_message') {
    const messageText = toNonEmptyString(context.input.messageText) || 'Aglit message draft';
    const drafted = await draftMessage(nav.tabId, messageText);
    output.data = {
      sent: true,
      drafted,
      method: drafted ? 'draft_only' : 'navigation_only',
    };
    output.needsUserAction = true;
    output.reason = 'review_and_send_message';
  }

  if (action === 'view_timeline') {
    output.data = { timeline: 'opened' };
  }

  return output;
};
