import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const BASE_URL = 'https://www.reddit.com/';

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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return undefined;
};

const toTargetArgs = (target: { tabId?: string | number }): Record<string, unknown> => ({
  ...(target.tabId !== undefined ? { tabId: target.tabId } : {}),
});

const parsePayload = (result: any): any =>
  result?.returnValue ?? result?.structuredResponse?.result ?? result?.result ?? result;

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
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

type RedditAuthProbe = {
  currentUrl?: string;
  credentialInputsVisible: boolean;
  authPromptVisible: boolean;
  loginUrlDetected: boolean;
  blocked: boolean;
};

const probeRedditAuthState = async (tabId: string): Promise<RedditAuthProbe> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const href = String(location.href || '');
        const bodyText = String(document.body?.innerText || '').toLowerCase();
        const credentialInputsVisible = Boolean(
          document.querySelector(
            'input[type="password"], input[name="password"], input[name="username"], input[type="email"], input[autocomplete="username"]'
          )
        );
        const authPromptVisible = /\\blog in\\b|\\bsign up\\b|continue with google|continue with apple|forgot password|join reddit/i.test(
          bodyText
        );
        const loginUrlDetected = /reddit\\.com\\/(login|register|account\\/login)/i.test(href);
        const blocked =
          /blocked|suspended|verify your email|security check|something went wrong/i.test(bodyText);
        return {
          currentUrl: href,
          credentialInputsVisible,
          authPromptVisible,
          loginUrlDetected,
          blocked,
        };
      })()`,
      timeout: 10_000,
    },
    'custom_web_reddit:probe_auth',
    12_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      credentialInputsVisible: false,
      authPromptVisible: false,
      loginUrlDetected: false,
      blocked: false,
    };
  }

  const record = payload as Record<string, unknown>;
  return {
    currentUrl: toNonEmptyString(record.currentUrl),
    credentialInputsVisible: record.credentialInputsVisible === true,
    authPromptVisible: record.authPromptVisible === true,
    loginUrlDetected: record.loginUrlDetected === true,
    blocked: record.blocked === true,
  };
};

const isAuthenticated = (probe: RedditAuthProbe): boolean =>
  !probe.blocked &&
  !probe.loginUrlDetected &&
  !probe.credentialInputsVisible &&
  !probe.authPromptVisible;

const draftCreatePost = async (
  tabId: string,
  input: Record<string, unknown>
): Promise<{
  drafted: boolean;
  bodyFilled: boolean;
  bodyEditorFound: boolean;
  titleSelector?: string;
  bodySelector?: string;
  submitDisabled?: boolean;
  currentUrl?: string;
  error?: string;
}> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `((postTitle, postBody, preferMarkdown) => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const clickIfNeeded = element => {
          if (element && typeof element.click === 'function') {
            element.click();
            return true;
          }
          return false;
        };
        const setInputValue = (element, value) => {
          if (!element) return false;
          const proto =
            element instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : HTMLInputElement.prototype;
          const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
          if (descriptor?.set) {
            descriptor.set.call(element, value);
          } else {
            element.value = value;
          }
          element.dispatchEvent(new Event('input', { bubbles: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        };
        const setEditableValue = (element, value) => {
          if (!element) return false;
          element.focus();
          element.textContent = value;
          element.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        };

        const titleSelectors = [
          'textarea[name="title"]',
          'textarea[placeholder*="title" i]',
          'input[name="title"]',
          'input[placeholder*="title" i]',
          'textarea[data-testid*="title"]',
          'input[data-testid*="title"]'
        ];

        const titleEntry = titleSelectors
          .map(selector => ({ selector, element: document.querySelector(selector) }))
          .find(entry => entry.element instanceof HTMLTextAreaElement || entry.element instanceof HTMLInputElement);
        if (!titleEntry || !titleEntry.element) {
          return {
            drafted: false,
            bodyFilled: false,
            bodyEditorFound: false,
            error: 'title_input_not_found',
            currentUrl: String(location.href || '')
          };
        }

        const markdownTab = Array.from(document.querySelectorAll('button, [role="tab"]')).find(element =>
          /markdown/i.test(normalize(element.textContent))
        );
        const postTab = Array.from(document.querySelectorAll('button, [role="tab"]')).find(element =>
          /post$/i.test(normalize(element.textContent))
        );
        if (preferMarkdown) {
          clickIfNeeded(markdownTab);
        } else {
          clickIfNeeded(postTab);
        }

        setInputValue(titleEntry.element, String(postTitle || ''));

        const bodySelectors = [
          'textarea[name="text"]',
          'textarea[placeholder*="body" i]',
          'textarea[placeholder*="text" i]',
          '[contenteditable="true"][role="textbox"]',
          '[contenteditable="true"][data-testid*="body"]',
          '[contenteditable="true"][aria-label*="body" i]'
        ];

        const bodyEntry = bodySelectors
          .map(selector => ({ selector, element: document.querySelector(selector) }))
          .find(entry => entry.element instanceof HTMLTextAreaElement || entry.element instanceof HTMLElement);

        let bodyFilled = false;
        if (String(postBody || '').trim()) {
          if (bodyEntry?.element instanceof HTMLTextAreaElement) {
            bodyFilled = setInputValue(bodyEntry.element, String(postBody));
          } else if (bodyEntry?.element instanceof HTMLElement) {
            bodyFilled = setEditableValue(bodyEntry.element, String(postBody));
          }
        }

        const submitButton = Array.from(document.querySelectorAll('button')).find(element =>
          /post$/i.test(normalize(element.textContent)) || /submit/i.test(normalize(element.textContent))
        );

        return {
          drafted: true,
          bodyFilled,
          bodyEditorFound: Boolean(bodyEntry?.element),
          titleSelector: titleEntry.selector,
          bodySelector: bodyEntry?.selector,
          submitDisabled: submitButton instanceof HTMLButtonElement ? submitButton.disabled : undefined,
          currentUrl: String(location.href || '')
        };
      })(${JSON.stringify(toNonEmptyString(input.postTitle) || '')}, ${JSON.stringify(
        toNonEmptyString(input.postBody) || ''
      )}, ${JSON.stringify(toBoolean(input.preferMarkdownEditor) === true)})`,
      timeout: 15_000,
    },
    'custom_web_reddit:create_post:draft',
    20_000
  );

  const payload = parsePayload(response);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      drafted: false,
      bodyFilled: false,
      bodyEditorFound: false,
      error: 'draft_result_unavailable',
    };
  }

  const record = payload as Record<string, unknown>;
  return {
    drafted: record.drafted === true,
    bodyFilled: record.bodyFilled === true,
    bodyEditorFound: record.bodyEditorFound === true,
    titleSelector: toNonEmptyString(record.titleSelector),
    bodySelector: toNonEmptyString(record.bodySelector),
    submitDisabled: typeof record.submitDisabled === 'boolean' ? record.submitDisabled : undefined,
    currentUrl: toNonEmptyString(record.currentUrl),
    error: toNonEmptyString(record.error),
  };
};

const resolveUrl = (
  action: string,
  input: Record<string, unknown>
): { url: string; extras: Record<string, unknown> } => {
  const query = toNonEmptyString(input.query);
  const subreddit = toNonEmptyString(input.subreddit);
  const postTitle = toNonEmptyString(input.postTitle);
  const postBody = toNonEmptyString(input.postBody);

  if (action === 'create_post') {
    return {
      url: subreddit
        ? `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/submit`
        : 'https://www.reddit.com/submit',
      extras: {
        ...(subreddit ? { subreddit } : {}),
        ...(postTitle ? { postTitle } : {}),
        ...(postBody ? { postBody } : {}),
      },
    };
  }

  if (action === 'view_popular') {
    return {
      url: 'https://www.reddit.com/r/popular/',
      extras: { ...(query ? { query } : {}), ...(subreddit ? { subreddit } : {}) },
    };
  }

  if (action === 'open_subreddit' && subreddit) {
    return {
      url: `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/`,
      extras: { ...(query ? { query } : {}), subreddit },
    };
  }

  if (action === 'search' && query) {
    if (subreddit) {
      return {
        url: `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/search/?q=${encodeURIComponent(query)}&restrict_sr=1`,
        extras: { query, subreddit },
      };
    }
    return {
      url: `https://www.reddit.com/search/?q=${encodeURIComponent(query)}`,
      extras: { query },
    };
  }

  if (subreddit) {
    return {
      url: `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/`,
      extras: { ...(query ? { query } : {}), subreddit },
    };
  }

  return {
    url: BASE_URL,
    extras: { ...(query ? { query } : {}), ...(subreddit ? { subreddit } : {}) },
  };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action;
  if (action === 'create_post') {
    const subreddit = toNonEmptyString(context.input.subreddit);
    const postTitle = toNonEmptyString(context.input.postTitle);
    if (!subreddit) {
      throw new Error('subreddit is required for create_post');
    }
    if (!postTitle) {
      throw new Error('postTitle is required for create_post');
    }
  }

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined
      ? action === 'create_post'
        ? 2_000
        : 1_000
      : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const target = {
    tabId: toTabId(context.input.tabId),
  };

  const { url: targetUrl, extras } = resolveUrl(action, context.input);

  const navResult = await browserCall(
    'navigate',
    {
      ...toTargetArgs(target),
      ...(toNonEmptyString(context.input.browserType)
        ? { browserType: toNonEmptyString(context.input.browserType) }
        : {}),
      ...(toFiniteNumber(context.input.displayNumber) !== undefined
        ? { displayNumber: toFiniteNumber(context.input.displayNumber) }
        : {}),
      ...(target.tabId === undefined ? { openInNewTab: true } : {}),
      openInBackground: true,
      background: true,
      active: false,
      url: targetUrl,
    },
    `${context.toolId}:${action}: navigate`
  );

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const resolvedTarget = {
    tabId: toTabId(navResult?.tabId) ?? target.tabId,
    appId: toNonEmptyString(navResult?.appId) || 'reddit',
  };

  const pageInfoResult = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(resolvedTarget),
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 10_000,
    },
    `${context.toolId}:${action}: read page info`,
    20_000
  ).catch(() => ({}));
  const pageInfo = parsePayload(pageInfoResult) || {};

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...extras,
    url: toNonEmptyString(pageInfo?.url) ?? toNonEmptyString(navResult?.url) ?? targetUrl,
    title: toNonEmptyString(pageInfo?.title) ?? toNonEmptyString(navResult?.title),
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedTarget.appId,
    ...(toNonEmptyString(navResult?.capturePath) ? { capturePath: navResult.capturePath } : {}),
    ...(toNonEmptyString(navResult?.screenshotPath)
      ? { screenshotPath: navResult.screenshotPath }
      : {}),
  };

  if (action === 'create_post' && resolvedTarget.tabId !== undefined) {
    const authProbe = await probeRedditAuthState(String(resolvedTarget.tabId));
    if (!isAuthenticated(authProbe)) {
      return {
        success: false,
        action,
        ...extras,
        tabId: String(resolvedTarget.tabId),
        appId: resolvedTarget.appId,
        url: authProbe.currentUrl || output.url,
        title: output.title,
        error: 'not_logged_in_or_blocked',
        needsUserAction: true,
        ready: false,
        reason: 'sign_in_required',
        data: {
          login_url: authProbe.currentUrl || output.url,
          credential_inputs_visible: authProbe.credentialInputsVisible,
          auth_prompt_visible: authProbe.authPromptVisible,
          blocked: authProbe.blocked,
        },
      };
    }

    const draftResult = await draftCreatePost(String(resolvedTarget.tabId), context.input);
    if (!draftResult.drafted) {
      return {
        success: false,
        action,
        ...extras,
        tabId: String(resolvedTarget.tabId),
        appId: resolvedTarget.appId,
        url: draftResult.currentUrl || output.url,
        title: output.title,
        error: draftResult.error || 'reddit_post_editor_not_found',
        needsUserAction: true,
        ready: false,
        reason: 'compose_form_not_ready',
      };
    }

    output.drafted = true;
    output.needsUserAction = true;
    output.ready = false;
    output.reason = 'review_and_publish_post';
    output.data = {
      drafted: true,
      bodyFilled: draftResult.bodyFilled,
      bodyEditorFound: draftResult.bodyEditorFound,
      titleSelector: draftResult.titleSelector,
      bodySelector: draftResult.bodySelector,
      submitDisabled: draftResult.submitDisabled,
      currentUrl: draftResult.currentUrl || output.url,
      method: 'draft_only',
    };
  }

  return output;
};
