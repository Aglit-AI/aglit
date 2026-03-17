import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type SearchConsoleAction = 'open_sitemaps' | 'submit_sitemap' | 'inspect_url';

const SEARCH_CONSOLE_BASE_URL = 'https://search.google.com/search-console';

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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (!normalized) return undefined;
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return undefined;
};

const toTabId = (value: unknown): string | number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
};

const toRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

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

const normalizePropertyUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^sc-domain:/i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, '')}`;
};

const normalizeInspectionUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed.replace(/^\/+/, '')}`;
};

const resolveTargetUrl = (
  action: SearchConsoleAction,
  input: Record<string, unknown>
): {
  targetUrl: string;
  propertyUrl?: string;
  sitemapUrl?: string;
  inspectionUrl?: string;
  dryRun: boolean;
} => {
  const propertyUrl = normalizePropertyUrl(toNonEmptyString(input.propertyUrl));
  const sitemapUrl = toNonEmptyString(input.sitemapUrl);
  const inspectionUrl = normalizeInspectionUrl(toNonEmptyString(input.inspectionUrl));
  const dryRun = toBoolean(input.dryRun) ?? false;

  if (action === 'open_sitemaps') {
    const targetUrl = propertyUrl
      ? `${SEARCH_CONSOLE_BASE_URL}/sitemaps?resource_id=${encodeURIComponent(propertyUrl)}`
      : `${SEARCH_CONSOLE_BASE_URL}/sitemaps`;
    return { targetUrl, propertyUrl, dryRun };
  }

  if (action === 'submit_sitemap') {
    if (!propertyUrl) {
      throw new Error('propertyUrl is required for submit_sitemap.');
    }
    if (!sitemapUrl) {
      throw new Error('sitemapUrl is required for submit_sitemap.');
    }
    return {
      targetUrl: `${SEARCH_CONSOLE_BASE_URL}/sitemaps?resource_id=${encodeURIComponent(propertyUrl)}`,
      propertyUrl,
      sitemapUrl,
      dryRun,
    };
  }

  if (!propertyUrl) {
    throw new Error('propertyUrl is required for inspect_url.');
  }
  if (!inspectionUrl) {
    throw new Error('inspectionUrl is required for inspect_url.');
  }
  return {
    targetUrl: `${SEARCH_CONSOLE_BASE_URL}/inspect?resource_id=${encodeURIComponent(propertyUrl)}&id=${encodeURIComponent(inspectionUrl)}`,
    propertyUrl,
    inspectionUrl,
    dryRun,
  };
};

const navigateToTab = async (
  context: GeneratedActionContext,
  url: string
): Promise<{
  tabId: string;
  url?: string;
  title?: string;
  capturePath?: string;
  screenshotPath?: string;
}> => {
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

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('Google Search Console tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const detectLoginRequired = async (tabId: string): Promise<boolean> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const bodyText = normalize(document.body?.innerText || '');
        const hasSignInText = bodyText.includes('sign in') || bodyText.includes('log in');
        const accountInput = document.querySelector('input[type="email"], input[name="identifier"]');
        const signInButton = Array.from(document.querySelectorAll('a, button')).some(el => {
          const text = normalize(el.textContent || el.getAttribute('aria-label') || '');
          return text.includes('sign in') || text.includes('log in');
        });
        return Boolean(accountInput || signInButton || hasSignInText);
      })()`,
      timeout: 8_000,
    },
    'custom_web_google_search_console:detect_login_required',
    10_000
  ).catch(() => ({}));

  return Boolean(parsePayload(response));
};

const runSubmitAttempt = async (
  tabId: string,
  sitemapUrl: string,
  dryRun: boolean
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const safeSitemap = ${JSON.stringify(sitemapUrl)};
        const inputSelectors = [
          'input[type="text"]',
          'input[type="url"]',
          'input[aria-label*="sitemap" i]',
          'input[placeholder*="sitemap" i]',
          'textarea[aria-label*="sitemap" i]'
        ];
        let inputEl = null;
        for (const selector of inputSelectors) {
          const candidate = document.querySelector(selector);
          if (candidate instanceof HTMLInputElement || candidate instanceof HTMLTextAreaElement) {
            inputEl = candidate;
            break;
          }
        }

        const findSubmitButton = () => {
          const controls = Array.from(document.querySelectorAll('button, [role="button"]'));
          return controls.find(el => {
            const text = normalize(el.textContent || el.getAttribute('aria-label') || '').toLowerCase();
            return text === 'submit' || text.includes('submit sitemap') || text.includes('add sitemap');
          }) || null;
        };

        const submitButton = findSubmitButton();
        const output = {
          inputFound: Boolean(inputEl),
          submitButtonFound: Boolean(submitButton),
          valueSet: false,
          submitClicked: false,
          statusText: '',
          inputSelector: '',
        };

        if (!inputEl) return output;
        output.inputSelector = 'input[type="text"], input[type="url"], input[aria-label*="sitemap" i], input[placeholder*="sitemap" i], textarea[aria-label*="sitemap" i]';
        inputEl.focus();

        const successNode = document.querySelector('[role="status"], [aria-live="polite"], .goog-inline-block');
        const statusText = normalize(successNode?.textContent || '');
        if (statusText) output.statusText = statusText;
        return output;
      })()`,
      timeout: 10_000,
    },
    'custom_web_google_search_console:submit_attempt',
    12_000
  ).catch(() => ({}));

  const output = toRecord(parsePayload(response));
  const inputSelector = toNonEmptyString(output.inputSelector);
  if (output.inputFound === true && inputSelector) {
    try {
      await browserCall(
        'type_text',
        {
          tabId,
          selector: inputSelector,
          visibleOnly: true,
          clear: true,
          text: sitemapUrl,
          submit: false,
        },
        'custom_web_google_search_console:submit_attempt:type_text',
        12_000
      );
      output.valueSet = true;
    } catch {
      output.valueSet = false;
    }
  }
  if (!dryRun && output.submitButtonFound === true) {
    const clickResult = await browserCall(
      'execute_javascript',
      {
        tabId,
        code: `(() => {
          const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          const controls = Array.from(document.querySelectorAll('button, [role="button"]'));
          const button = controls.find(el => {
            if (!(el instanceof HTMLElement)) return false;
            const label = normalize(el.textContent || el.getAttribute('aria-label') || '');
            return label === 'submit' || label.includes('submit sitemap') || label.includes('add sitemap');
          });
          if (!(button instanceof HTMLElement)) return { clicked: false };
          button.click();
          return { clicked: true };
        })()`,
        timeout: 8_000,
      },
      'custom_web_google_search_console:submit_attempt:click',
      10_000
    ).catch(() => ({}));
    const clickPayload = toRecord(parsePayload(clickResult));
    output.submitClicked = clickPayload.clicked === true;
  }
  return output;
};

const runInspectAttempt = async (
  tabId: string,
  inspectionUrl: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const target = ${JSON.stringify(inspectionUrl)};
        const inputSelectors = [
          'input[type="url"]',
          'input[aria-label*="Inspect" i]',
          'input[placeholder*="Inspect" i]',
          'input[placeholder*="URL" i]'
        ];
        let inputEl = null;
        for (const selector of inputSelectors) {
          const candidate = document.querySelector(selector);
          if (candidate instanceof HTMLInputElement) {
            inputEl = candidate;
            break;
          }
        }
        const output = {
          inputFound: Boolean(inputEl),
          valueSet: false,
          inputSelector: '',
        };
        if (!inputEl) return output;
        inputEl.focus();
        output.inputSelector = 'input[type="url"], input[aria-label*="Inspect" i], input[placeholder*="Inspect" i], input[placeholder*="URL" i]';
        return output;
      })()`,
      timeout: 8_000,
    },
    'custom_web_google_search_console:inspect_attempt',
    10_000
  ).catch(() => ({}));

  const output = toRecord(parsePayload(response));
  const inputSelector = toNonEmptyString(output.inputSelector);
  if (output.inputFound === true && inputSelector) {
    try {
      await browserCall(
        'type_text',
        {
          tabId,
          selector: inputSelector,
          visibleOnly: true,
          clear: true,
          text: inspectionUrl,
          submit: true,
        },
        'custom_web_google_search_console:inspect_attempt:type_text',
        12_000
      );
      output.valueSet = true;
    } catch {
      output.valueSet = false;
    }
  }
  return output;
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as SearchConsoleAction;
  const target = resolveTargetUrl(action, context.input);
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const nav = await navigateToTab(context, target.targetUrl);
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const loginRequired = await detectLoginRequired(nav.tabId);
  const output: Record<string, unknown> = {
    success: true,
    action,
    ...(target.propertyUrl ? { propertyUrl: target.propertyUrl } : {}),
    ...(target.sitemapUrl ? { sitemapUrl: target.sitemapUrl } : {}),
    ...(target.inspectionUrl ? { inspectionUrl: target.inspectionUrl } : {}),
    url: nav.url ?? target.targetUrl,
    title: nav.title,
    tabId: nav.tabId,
    appId: 'google_search_console',
    capturePath: nav.capturePath,
    screenshotPath: nav.screenshotPath,
    loginRequired,
    dryRun: target.dryRun,
  };

  if (action === 'submit_sitemap' && target.sitemapUrl) {
    const submitAttempt = await runSubmitAttempt(nav.tabId, target.sitemapUrl, target.dryRun);
    const statusText = toNonEmptyString(submitAttempt.statusText);
    output.statusText = statusText;
    output.submissionAttempted =
      Boolean(submitAttempt.valueSet) &&
      (!target.dryRun ? Boolean(submitAttempt.submitClicked) : true);
    output.submissionConfirmed =
      Boolean(statusText) && /submitted|added|success/i.test(statusText || '');
    output.data = {
      submitAttempt: {
        ...submitAttempt,
        loginRequired,
      },
    };
    return output;
  }

  if (action === 'inspect_url' && target.inspectionUrl) {
    const inspectAttempt = await runInspectAttempt(nav.tabId, target.inspectionUrl);
    output.data = {
      inspectAttempt: {
        ...inspectAttempt,
        loginRequired,
      },
    };
  }

  return output;
};
