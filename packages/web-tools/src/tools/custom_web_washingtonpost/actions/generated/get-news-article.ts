import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'washingtonpost';
const BASE_URL = 'https://www.washingtonpost.com';
const NEWS_URL = 'https://www.washingtonpost.com';
const HEADLINE_SELECTORS = [
  'main article h1 a[href]',
  'main article h2 a[href]',
  'main article h3 a[href]',
  'main h2 a[href]',
  'main h3 a[href]',
  'article a[href]',
];

const DEFAULT_WAIT_MS = 1_200;
const MAX_WAIT_MS = 10_000;
const DEFAULT_LIMIT = 5;

type Target = {
  tabId?: string | number;
  windowId?: string;
};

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

const toWindowId = (value: unknown): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  return toNonEmptyString(value);
};

const toTargetArgs = (target: Target): Record<string, unknown> => {
  if (target.tabId !== undefined) return { tabId: target.tabId };
  if (target.windowId) return { windowId: target.windowId };
  return {};
};

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 35_000
): Promise<Record<string, unknown>> => {
  const response = await runTool({
    toolName: 'p1_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return (unwrapToolResult(response) || {}) as Record<string, unknown>;
};

const extractTarget = (payload: Record<string, unknown>, fallback: Target): Target => {
  const tabId =
    toTabId(payload.targetTabId ?? payload.tabId ?? payload.tab ?? payload.targetTab) ??
    fallback.tabId;
  const windowId =
    toWindowId(
      payload.targetWindowId ?? payload.windowId ?? payload.window ?? payload.targetWindow
    ) ?? fallback.windowId;
  return { tabId, windowId };
};

const navigate = async (
  target: Target,
  url: string,
  reasonPrefix: string
): Promise<{
  target: Target;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
  const nav = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    reasonPrefix
  );

  return {
    target: extractTarget(nav, target),
    url: toNonEmptyString(nav.url),
    title: toNonEmptyString(nav.title),
    capturePath: toNonEmptyString(nav.capturePath),
    screenshotPath: toNonEmptyString(nav.screenshotPath),
  };
};

const parseHeadlines = (raw: unknown): Array<{ title: string; url: string }> => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === 'object')
    )
    .map(entry => ({
      title: toNonEmptyString(entry.title) || '',
      url: toNonEmptyString(entry.url) || '',
    }))
    .filter(
      entry =>
        entry.title.length > 0 &&
        (entry.url.startsWith('http://') || entry.url.startsWith('https://'))
    );
};

const readHeadlines = async (
  target: Target,
  limit: number,
  reasonPrefix: string
): Promise<Array<{ title: string; url: string }>> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code:
        '(() => {' +
        'const selectors = ' +
        JSON.stringify(HEADLINE_SELECTORS) +
        ';' +
        'const normalize = (value) => String(value || "").replace(/\\s+/g, " ").trim();' +
        'const max = ' +
        String(Math.max(1, limit)) +
        ';' +
        'const out = [];' +
        'const seen = new Set();' +
        'for (const selector of selectors) {' +
        '  for (const el of Array.from(document.querySelectorAll(selector))) {' +
        '    const title = normalize(el.textContent || el.getAttribute("aria-label") || "");' +
        '    const href = normalize(el.getAttribute("href") || "");' +
        '    if (!title) continue;' +
        '    let url = "";' +
        '    try { url = new URL(href, location.href).href; } catch { continue; }' +
        '    if (!(url.startsWith("http://") || url.startsWith("https://"))) continue;' +
        '    if (seen.has(url)) continue;' +
        '    seen.add(url);' +
        '    out.push({ title, url });' +
        '    if (out.length >= max) return out;' +
        '  }' +
        '}' +
        'if (out.length === 0) {' +
        '  for (const el of Array.from(document.querySelectorAll("a[href]"))) {' +
        '    const title = normalize(el.textContent || el.getAttribute("aria-label") || "");' +
        '    if (title.length < 12) continue;' +
        '    let url = "";' +
        '    try { url = new URL(el.getAttribute("href") || "", location.href).href; } catch { continue; }' +
        '    if (!(url.startsWith("http://") || url.startsWith("https://"))) continue;' +
        '    if (seen.has(url)) continue;' +
        '    seen.add(url);' +
        '    out.push({ title, url });' +
        '    if (out.length >= max) break;' +
        '  }' +
        '}' +
        'return out;' +
        '})()',
      timeout: 10_000,
    },
    reasonPrefix,
    14_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;

  return parseHeadlines(result);
};

const readArticle = async (
  target: Target,
  articleUrl: string,
  reasonPrefix: string
): Promise<{ id: string; title: string; url: string; content: string }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code:
        '(() => {' +
        'const normalize = (value) => String(value || "").replace(/\\s+/g, " ").trim();' +
        'const title = normalize(document.title || document.querySelector("h1")?.textContent || "Untitled article");' +
        'const paraNodes = Array.from(document.querySelectorAll("article p, main p, p"));' +
        'let paragraphs = paraNodes.map((p) => normalize(p.textContent || "")).filter((text) => text.length > 24);' +
        'if (paragraphs.length === 0) {' +
        '  const bodyText = normalize(document.body?.innerText || "");' +
        '  paragraphs = bodyText.split(/[.!?]\\s+/).map((s) => normalize(s)).filter((text) => text.length > 24).slice(0, 12);' +
        '}' +
        'let content = paragraphs.slice(0, 12).join("\\n\\n");' +
        'if (content.length < 80) {' +
        '  const body = normalize(document.body?.innerText || "");' +
        '  content = body.slice(0, 4000);' +
        '}' +
        'return { title, content, pageUrl: String(location.href || "") };' +
        '})()',
      timeout: 10_000,
    },
    reasonPrefix,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;

  const title = toNonEmptyString(result.title) || 'Untitled article';
  const pageUrl = toNonEmptyString(result.pageUrl) || articleUrl;
  const content = toNonEmptyString(result.content) || '';

  const idBase =
    (title || pageUrl)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'article';

  return {
    id: idBase,
    title,
    url: pageUrl,
    content,
  };
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runGetNewsArticleAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = context.toolId + ':' + context.action;
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };

  if (target.tabId === undefined) {
    target.windowId = undefined;
  }

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined
      ? DEFAULT_WAIT_MS
      : Math.max(0, Math.min(MAX_WAIT_MS, Math.floor(waitMsRaw)));

  let articleUrl =
    toNonEmptyString(context.input.articleUrl) ||
    toNonEmptyString(context.input.url) ||
    toNonEmptyString(context.input.targetUrl);

  if (!articleUrl) {
    const nav = await navigate(target, NEWS_URL || BASE_URL, reasonPrefix + ':open_for_article');
    target = nav.target;

    if (waitMs > 0) {
      await sleep(waitMs);
    }

    const headlines = await readHeadlines(target, 1, reasonPrefix + ':pick_headline');
    articleUrl = headlines[0]?.url;
    if (!articleUrl) {
      return {
        success: false,
        action: context.action,
        error: 'No article URL found on news page.',
        ...(nav.url ? { url: nav.url } : {}),
        ...(nav.title ? { title: nav.title } : {}),
        data: { articles: [] },
        ...targetToResult(target),
      };
    }
  }

  const nav = await navigate(target, articleUrl, reasonPrefix + ':open_article');
  target = nav.target;

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const article = await readArticle(target, articleUrl, reasonPrefix + ':extract_article');

  return {
    success: true,
    action: context.action,
    ...(nav.url ? { url: nav.url } : { url: article.url }),
    ...(nav.title ? { title: nav.title } : {}),
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    data: { articles: [article] },
    ...targetToResult(target),
  };
};
