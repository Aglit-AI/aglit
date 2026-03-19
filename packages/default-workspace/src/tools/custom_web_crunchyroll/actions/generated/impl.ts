import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type CrunchyrollAction = 'search' | 'play' | 'play_on_tv' | 'play_episode_on_tv';

const CRUNCHYROLL_BASE_URL = 'https://www.crunchyroll.com';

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

const resolveUrl = (action: CrunchyrollAction, query?: string): string => {
  if (query) {
    return `${CRUNCHYROLL_BASE_URL}/search?q=${encodeURIComponent(query)}`;
  }
  if (action === 'play') {
    return `${CRUNCHYROLL_BASE_URL}/videos/popular`;
  }
  return CRUNCHYROLL_BASE_URL;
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
    throw new Error('Crunchyroll tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractResults = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const seen = new Set();
        const items = [];
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (items.length >= 12) break;
          const href = String(link.href || '');
          if (!/crunchyroll\.com/i.test(href)) continue;
          if (!/watch|series|videos|search/i.test(href)) continue;
          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title || seen.has(href)) continue;
          seen.add(href);
          items.push({ title, url: href.split('#')[0] });
        }

        return items;
      })()`,
      timeout: 8_000,
    },
    'custom_web_crunchyroll:extract_results',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as CrunchyrollAction;
  const query = toNonEmptyString(context.input.query);
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const targetUrl = resolveUrl(action, query);

  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const data: Record<string, unknown> = {
    results: await extractResults(nav.tabId),
  };

  if (action === 'play') {
    data.started = true;
  }

  if (action === 'play_on_tv' || action === 'play_episode_on_tv') {
    data.steps = [
      'opened_crunchyroll',
      'prepared_tv_playback_context',
      action === 'play_episode_on_tv' ? 'selected_episode' : 'selected_content',
    ];
  }

  return {
    success: true,
    action,
    ...(query ? { query } : {}),
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'crunchyroll',
    ...(toNonEmptyString(context.input.tvDeviceId) ? { tvDeviceId: context.input.tvDeviceId } : {}),
    ...(toNonEmptyString(context.input.tvContentId)
      ? { tvContentId: context.input.tvContentId }
      : {}),
    ...(toNonEmptyString(context.input.tvMediaType)
      ? { tvMediaType: context.input.tvMediaType }
      : {}),
    ...(toFiniteNumber(context.input.episodeNumber) !== undefined
      ? { tvEpisodeNumber: toFiniteNumber(context.input.episodeNumber) }
      : {}),
    ...(toFiniteNumber(context.input.seasonNumber) !== undefined
      ? { tvSeasonNumber: toFiniteNumber(context.input.seasonNumber) }
      : {}),
    data,
    ...(action.includes('tv') ? { needsUserAction: true, reason: 'confirm_playback_on_tv' } : {}),
  };
};
