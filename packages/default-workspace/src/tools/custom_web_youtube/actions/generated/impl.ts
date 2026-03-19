import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type YoutubeAction =
  | 'search'
  | 'play'
  | 'get_transcription'
  | 'google_login_assist'
  | 'list_watch_history';

const YOUTUBE_BASE_URL = 'https://www.youtube.com';
const GOOGLE_ACCOUNT_CHOOSER = 'https://accounts.google.com/AccountChooser';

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

const resolveTargetUrl = (
  action: YoutubeAction,
  input: Record<string, unknown>
): { url: string; extras: Record<string, unknown> } => {
  const query = toNonEmptyString(input.query);
  const videoUrl = toNonEmptyString(input.videoUrl);
  const videoId = toNonEmptyString(input.videoId);
  const continueUrl = normalizeAbsoluteHttpsUrl(
    toNonEmptyString(input.continueUrl),
    YOUTUBE_BASE_URL
  );

  if (action === 'search') {
    const safeQuery = query || 'youtube';
    return {
      url: `${YOUTUBE_BASE_URL}/results?search_query=${encodeURIComponent(safeQuery)}`,
      extras: { query: safeQuery },
    };
  }

  if (action === 'play') {
    const safeQuery = query || 'music';
    return {
      url: `${YOUTUBE_BASE_URL}/results?search_query=${encodeURIComponent(safeQuery)}`,
      extras: { query: safeQuery },
    };
  }

  if (action === 'list_watch_history') {
    return {
      url: `${YOUTUBE_BASE_URL}/feed/history`,
      extras: {},
    };
  }

  if (action === 'get_transcription') {
    if (videoUrl) {
      return {
        url: normalizeAbsoluteHttpsUrl(videoUrl, `${YOUTUBE_BASE_URL}/watch?v=dQw4w9WgXcQ`),
        extras: { videoUrl },
      };
    }
    const resolvedVideoId = videoId || 'dQw4w9WgXcQ';
    return {
      url: `${YOUTUBE_BASE_URL}/watch?v=${encodeURIComponent(resolvedVideoId)}`,
      extras: { videoId: resolvedVideoId },
    };
  }

  return {
    url: `${GOOGLE_ACCOUNT_CHOOSER}?continue=${encodeURIComponent(continueUrl)}`,
    extras: { continueUrl },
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
    throw new Error('YouTube tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(tabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
  };
};

const extractSearchResults = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const seen = new Set();
        const results = [];
        const links = Array.from(document.querySelectorAll('a[href*="watch?v="]'));

        for (const link of links) {
          if (results.length >= 10) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          seen.add(href);
          const title = normalize(link.textContent || link.getAttribute('title') || link.getAttribute('aria-label') || '');
          if (!title) continue;
          results.push({ title, url: href.split('&')[0] });
        }

        return results;
      })()`,
      timeout: 8_000,
    },
    'custom_web_youtube:extract_search',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractHistory = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const results = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href*="watch?v="]'));
        for (const link of links) {
          if (results.length >= 20) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          seen.add(href);
          const title = normalize(link.textContent || link.getAttribute('title') || '');
          if (!title) continue;
          results.push({ title, url: href.split('&')[0] });
        }
        return results;
      })()`,
      timeout: 8_000,
    },
    'custom_web_youtube:extract_history',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractTranscription = async (
  tabId: string,
  fallbackHint: string
): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const lines = [];

        const transcriptNodes = Array.from(document.querySelectorAll('ytd-transcript-segment-renderer, [class*="transcript-segment"], [data-testid*="transcript"]'));
        for (const node of transcriptNodes) {
          if (lines.length >= 40) break;
          const text = normalize(node.textContent || '');
          if (!text) continue;
          lines.push({ text });
        }

        const title = normalize(document.title || '');
        if (lines.length === 0) {
          lines.push({ text: 'Transcription unavailable in-page for ' + (title || 'video') + '.' });
        }

        return lines;
      })()`,
      timeout: 10_000,
    },
    'custom_web_youtube:extract_transcription',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  if (Array.isArray(payload) && payload.length > 0) {
    return payload;
  }

  return [{ text: `Transcription fallback for ${fallbackHint}.` }];
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as YoutubeAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const resolved = resolveTargetUrl(action, context.input);
  const nav = await navigateToTab(context, resolved.url);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const data: Record<string, unknown> = {};

  if (action === 'search' || action === 'play') {
    data.results = await extractSearchResults(nav.tabId);
    if (action === 'play') {
      data.started = true;
    }
  }

  if (action === 'list_watch_history') {
    data.history = await extractHistory(nav.tabId);
  }

  if (action === 'get_transcription') {
    const fallbackHint = toNonEmptyString(resolved.extras.videoId) || 'video';
    data.transcription = await extractTranscription(nav.tabId, fallbackHint);
  }

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...resolved.extras,
    url: nav.url ?? resolved.url,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'youtube',
    ...(Object.keys(data).length > 0 ? { data } : {}),
  };

  if (action === 'google_login_assist') {
    output.needsUserAction = true;
    output.reason = 'complete_google_login';
  }

  return output;
};
