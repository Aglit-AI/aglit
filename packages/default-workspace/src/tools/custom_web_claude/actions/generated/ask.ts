import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { resolveSuppliedText } from '../../../web-sdk/supplied-text';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'claude';
const BASE_URL = 'https://claude.ai/';
const COMPOSER_SELECTORS = [
  'div[contenteditable="true"][role="textbox"]',
  'main div[contenteditable="true"]',
  'textarea',
  'form textarea',
];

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

const parsePrompt = (input: Record<string, unknown>): string =>
  resolveSuppliedText(input, 'prompt', 'message');

const composerVisible = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selectors = ${JSON.stringify(COMPOSER_SELECTORS)};
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          if (nodes.some((node) => node instanceof HTMLElement && visible(node))) return { ok: true };
        }
        return { ok: false };
      })()`,
      timeout: 6_000,
    },
    `${reasonPrefix}: composer visible`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return result.ok === true;
};

const submitPrompt = async (
  target: Target,
  prompt: string,
  reasonPrefix: string
): Promise<void> => {
  await browserCall(
    'type_text',
    {
      ...toTargetArgs(target),
      text: prompt,
      clear_before_type: false,
      submit_command: true,
    },
    `${reasonPrefix}: type and submit`,
    45_000
  );
};

const readResponse = async (target: Target, reasonPrefix: string): Promise<string> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const nodes = Array.from(document.querySelectorAll('main article, main [data-test-render-count], main'));
        return { response: normalize(nodes.length ? nodes[nodes.length - 1].textContent : '') };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: read response`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return toNonEmptyString(result.response) || '';
};

const readPageInfo = async (
  target: Target,
  reasonPrefix: string
): Promise<{ url?: string; title?: string }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 6_000,
    },
    `${reasonPrefix}: read page info`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return {
    url: toNonEmptyString(result.url),
    title: toNonEmptyString(result.title),
  };
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runAskAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:${context.action}`;
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);

  const prompt = parsePrompt(context.input);
  const ready = await composerVisible(target, reasonPrefix);
  if (!ready) {
    return {
      success: false,
      prompt,
      response: 'Claude requires sign-in before sending prompts.',
      attachments: [],
      error: 'not_logged_in',
      ...targetToResult(target),
    };
  }

  if (prompt) {
    await submitPrompt(target, prompt, reasonPrefix);
  }

  await sleep(4500);
  const response = await readResponse(target, reasonPrefix);
  const page = await readPageInfo(target, reasonPrefix);

  return {
    success: true,
    prompt,
    response: response || 'Prompt submitted.',
    attachments: [],
    ...(page.url ? { url: page.url } : {}),
    ...(page.title ? { title: page.title } : {}),
    ...targetToResult(target),
  };
};
