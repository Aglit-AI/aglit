import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const OPEN_EVIDENCE_BASE_URL = 'https://www.openevidence.com';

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
    throw new Error('Open Evidence tool could not resolve a browser tabId.');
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
        const results = [];
        const seen = new Set();
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (results.length >= 12) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          if (!/openevidence\.com/i.test(href)) continue;
          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;
          seen.add(href);
          results.push({ title, url: href.split('#')[0] });
        }

        return results;
      })()`,
      timeout: 8_000,
    },
    'custom_web_open_evidence:extract_results',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const query = toNonEmptyString(context.input.query) || 'evidence based medicine';
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const targetUrl = `${OPEN_EVIDENCE_BASE_URL}/search?q=${encodeURIComponent(query)}`;

  const nav = await navigateToTab(context, targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  return {
    success: true,
    action: context.action,
    query,
    url: nav.url ?? targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'open_evidence',
    data: {
      results: await extractResults(nav.tabId),
    },
  };
};
