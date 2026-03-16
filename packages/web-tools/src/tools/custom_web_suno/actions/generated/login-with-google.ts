import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'suno';
const BASE_URL = 'https://suno.com/create';
const COMPOSER_SELECTORS = [
  'textarea[placeholder*="Describe" i]',
  'textarea[aria-label*="describe" i]',
  'textarea[name*="description" i]',
  'main textarea',
  'textarea',
  'input[type="text"]',
  '[role="textbox"]',
  'div[contenteditable="true"]',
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
  const tabId = toTabId(payload.targetTabId ?? payload.tabId ?? payload.tab) ?? fallback.tabId;
  const windowId =
    toWindowId(payload.targetWindowId ?? payload.windowId ?? payload.window) ?? fallback.windowId;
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

const clickInPageGoogleSignIn = async (
  target: Target,
  reasonPrefix: string
): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const enabled = (el) => {
          const asAny = el;
          if (typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const candidates = Array.from(document.querySelectorAll('button, a[role="button"], [role="button"], a'));
        for (const node of candidates) {
          if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
          const label = normalize(
            String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.textContent || '') +
              ' ' +
              String(node.getAttribute('title') || '')
          );
          if (!label.includes('google')) continue;
          if (!/(continue|sign in|login|log in|use)/.test(label)) continue;
          node.click();
          return { clicked: true };
        }
        return { clicked: false };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: click in-page google sign-in`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return result.clicked === true;
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runLoginWithGoogleAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:${context.action}`;
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);
  await sleep(700);
  const ready = await composerVisible(target, reasonPrefix);

  if (ready) {
    return {
      response: 'Suno login is ready.',
      attachments: [],
      ...targetToResult(target),
    };
  }

  const clickedGoogle = await clickInPageGoogleSignIn(target, reasonPrefix);
  await sleep(900);
  const readyAfterClick = await composerVisible(target, reasonPrefix);
  if (readyAfterClick) {
    return {
      response: 'Suno login is ready.',
      attachments: [],
      ...targetToResult(target),
    };
  }

  if (!clickedGoogle) {
    return {
      response: 'Open Suno sign-in and click Continue with Google on-page, then retry.',
      attachments: [],
      error: 'not_logged_in',
      ...targetToResult(target),
    };
  }

  return {
    response: 'Clicked in-page Continue with Google. Complete sign-in and retry.',
    attachments: [],
    error: 'not_logged_in',
    ...targetToResult(target),
  };
};
