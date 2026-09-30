import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'claude';
const BASE_URL = 'https://claude.ai/';

type Target = { tabId?: string | number; windowId?: string };

const toNonEmptyString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : undefined;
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
  timeoutMs = 30_000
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

const ensureTab = async (target: Target, url: string, reasonPrefix: string): Promise<Target> => {
  const opened = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      url,
      openInBackground: true,
      background: true,
      active: false,
    },
    `${reasonPrefix}: navigate`
  );
  return extractTarget(opened, target);
};

const findConversations = async (
  target: Target,
  query: string,
  reasonPrefix: string
): Promise<{ total: number; preview: Array<{ text: string; href: string }> }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const needle = ${JSON.stringify(query.toLowerCase())};
        const out = [];
        const seen = new Set();
        for (const el of Array.from(document.querySelectorAll('a[href], button, [role="button"]'))) {
          const text = normalize(el.textContent || el.getAttribute?.('aria-label') || '');
          if (!text) continue;
          if (needle && !text.toLowerCase().includes(needle)) continue;
          const href = normalize(el.getAttribute?.('href') || '');
          const key = text + '|' + href;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ text, href });
          if (out.length >= 20) break;
        }
        return { total: out.length, preview: out.slice(0, 10) };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: search conversations`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;

  const preview = Array.isArray(result.preview)
    ? result.preview
        .filter((entry): entry is Record<string, unknown> =>
          Boolean(entry && typeof entry === 'object')
        )
        .map(entry => ({
          text: toNonEmptyString(entry.text) || '',
          href: toNonEmptyString(entry.href) || '',
        }))
        .filter(entry => Boolean(entry.text))
    : [];

  const total =
    typeof result.total === 'number' && Number.isFinite(result.total)
      ? result.total
      : preview.length;
  return { total, preview };
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runSearchConversationsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const query = toNonEmptyString(context.input.query) || '';

  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);
  await sleep(1200);

  const found = await findConversations(target, query, reasonPrefix);
  return {
    success: true,
    ...(query ? { query } : {}),
    response: `Found ${found.total} matching conversation entries.`,
    attachments: [],
    data: {
      total: found.total,
      preview: found.preview,
    },
    ...targetToResult(target),
  };
};
