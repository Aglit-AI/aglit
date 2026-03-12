import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type FacebookFriendsAction = 'list_friends' | 'search_friends';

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
    throw new Error('Facebook friends tool could not resolve a browser tabId.');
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
          const profileUrl = href.split('?')[0];
          if (seen.has(profileUrl)) continue;
          const name = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!name) continue;
          seen.add(profileUrl);
          const userMatch = profileUrl.match(/facebook\.com\/(?:profile\.php\?id=)?([^/?#]+)/i);
          people.push({ name, profileUrl, userId: userMatch?.[1] || undefined });
        }
        return people;
      })()`,
      timeout: 10_000,
    },
    'custom_web_facebook_friends:extract_people',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as FacebookFriendsAction;
  const query = toNonEmptyString(context.input.query);
  const maxRaw = toFiniteNumber(context.input.maxResults);
  const maxResults = maxRaw === undefined ? 30 : Math.max(1, Math.min(100, Math.floor(maxRaw)));
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const targetUrl =
    action === 'search_friends'
      ? `${FACEBOOK_BASE_URL}/search/people/?q=${encodeURIComponent(query || 'friend')}`
      : `${FACEBOOK_BASE_URL}/friends`;

  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const people = await extractPeople(nav.tabId, maxResults);
  return {
    success: true,
    action,
    ...(query ? { query } : {}),
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'facebook_friends',
    data: {
      people,
      count: people.length,
    },
  };
};
