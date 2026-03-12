import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

type LinkedinAction =
  | 'search'
  | 'view_feed'
  | 'view_post'
  | 'make_post'
  | 'delete_post'
  | 'view_messages'
  | 'send_message'
  | 'google_login_assist';

const LINKEDIN_BASE_URL = 'https://www.linkedin.com';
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

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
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
  timeoutMs = 20_000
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

const normalizeOptionalAbsoluteHttpsUrl = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (!/^https?:$/i.test(parsed.protocol)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
};

const buildPostUrl = (input: Record<string, unknown>): { url?: string; extras: Record<string, unknown> } => {
  const postUrl = toNonEmptyString(input.postUrl);
  const postId = toNonEmptyString(input.postId);
  const postUrn = toNonEmptyString(input.postUrn);

  if (postUrl) {
    const normalizedPostUrl = normalizeOptionalAbsoluteHttpsUrl(postUrl);
    return {
      ...(normalizedPostUrl ? { url: normalizedPostUrl } : {}),
      extras: { postUrl: normalizedPostUrl || postUrl },
    };
  }

  if (postUrn) {
    return {
      url: `${LINKEDIN_BASE_URL}/feed/update/${encodeURIComponent(postUrn)}/`,
      extras: { postUrn },
    };
  }

  if (postId) {
    const urn = `urn:li:activity:${postId}`;
    return {
      url: `${LINKEDIN_BASE_URL}/feed/update/${encodeURIComponent(urn)}/`,
      extras: { postId, postUrn: urn },
    };
  }

  return { extras: {} };
};

const resolveLinkedinUrl = (action: LinkedinAction, input: Record<string, unknown>) => {
  const query = toNonEmptyString(input.query);
  const postText = toNonEmptyString(input.postText);
  const messageText = toNonEmptyString(input.messageText);
  const recipientProfileUrl = toNonEmptyString(input.recipientProfileUrl);
  const threadUrl = toNonEmptyString(input.threadUrl);
  const continueUrl = normalizeAbsoluteHttpsUrl(
    toNonEmptyString(input.continueUrl),
    `${LINKEDIN_BASE_URL}/feed/`
  );

  if (action === 'search') {
    const safeQuery = query || 'linkedin';
    return {
      url: `${LINKEDIN_BASE_URL}/search/results/all/?keywords=${encodeURIComponent(safeQuery)}`,
      extras: { query: safeQuery },
    };
  }

  if (action === 'view_feed') {
    return { url: `${LINKEDIN_BASE_URL}/feed/`, extras: {} };
  }

  if (action === 'view_post') {
    const resolvedPost = buildPostUrl(input);
    return {
      url: resolvedPost.url || `${LINKEDIN_BASE_URL}/feed/`,
      extras: resolvedPost.extras,
    };
  }

  if (action === 'make_post') {
    return {
      url: `${LINKEDIN_BASE_URL}/feed/`,
      extras: { ...(postText ? { postText } : {}) },
      needsUserAction: true,
      reason: 'review_post_before_publish',
    };
  }

  if (action === 'delete_post') {
    const resolvedPost = buildPostUrl(input);
    return {
      url: resolvedPost.url || `${LINKEDIN_BASE_URL}/feed/`,
      extras: {
        ...resolvedPost.extras,
        ...(toBoolean(input.confirmDelete) !== undefined ? { confirmDelete: toBoolean(input.confirmDelete) } : {}),
      },
      needsUserAction: true,
      reason: 'confirm_post_deletion',
    };
  }

  if (action === 'view_messages') {
    return {
      url: `${LINKEDIN_BASE_URL}/messaging/`,
      extras: {},
    };
  }

  if (action === 'send_message') {
    const safeThreadUrl = normalizeAbsoluteHttpsUrl(threadUrl, `${LINKEDIN_BASE_URL}/messaging/`);
    const safeRecipientUrl = normalizeAbsoluteHttpsUrl(
      recipientProfileUrl,
      `${LINKEDIN_BASE_URL}/messaging/`
    );
    const targetUrl = threadUrl ? safeThreadUrl : safeRecipientUrl;
    return {
      url: targetUrl,
      extras: {
        ...(messageText ? { messageText } : {}),
        ...(recipientProfileUrl ? { recipientProfileUrl: safeRecipientUrl } : {}),
        ...(threadUrl ? { threadUrl: safeThreadUrl } : {}),
      },
      needsUserAction: true,
      reason: 'review_message_before_send',
    };
  }

  const chooserUrl = `${GOOGLE_ACCOUNT_CHOOSER}?continue=${encodeURIComponent(continueUrl)}`;
  return {
    url: chooserUrl,
    extras: { continueUrl },
    needsUserAction: true,
    reason: 'complete_google_login',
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
    25_000
  );

  const resolvedTabId = toTabId(navResult?.tabId);
  if (resolvedTabId === undefined) {
    throw new Error('LinkedIn tool could not resolve a browser tabId.');
  }

  return {
    tabId: String(resolvedTabId),
    url: toNonEmptyString(navResult?.url),
    title: toNonEmptyString(navResult?.title),
    capturePath: toNonEmptyString(navResult?.capturePath),
    screenshotPath: toNonEmptyString(navResult?.screenshotPath),
  };
};

const readPageInfo = async (tabId: string): Promise<{ url?: string; title?: string }> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || '') }))()`,
      timeout: 5_000,
    },
    'custom_web_linkedin:read_page_info',
    7_000
  ).catch(() => ({}));

  const payload = parsePayload(response) || {};
  return {
    url: toNonEmptyString(payload?.url),
    title: toNonEmptyString(payload?.title),
  };
};

const extractSearchResults = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const isCandidate = href =>
          /linkedin\.com\/(in|company|posts|jobs)\//i.test(href || '');

        const seen = new Set();
        const results = [];
        const links = Array.from(document.querySelectorAll('a[href]'));

        for (const link of links) {
          if (results.length >= 12) break;
          const href = String(link.href || '');
          if (!isCandidate(href)) continue;

          const key = href.split('#')[0];
          if (seen.has(key)) continue;
          seen.add(key);

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;

          const row = link.closest('div, li, article');
          const subtitle = normalize(
            row?.querySelector('p, [class*="entity-result__summary"], [class*="subline-level"]')?.textContent || ''
          ) || undefined;

          results.push({ title, url: key, subtitle });
        }

        return results;
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:extract_search_results',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractFeedPosts = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const posts = [];
        const cards = Array.from(document.querySelectorAll('article, [data-id], [class*="feed-shared-update"]'));

        for (const card of cards) {
          if (posts.length >= 8) break;
          const author = normalize(
            card.querySelector('a[href*="/in/"], a[href*="/company/"]')?.textContent || ''
          ) || undefined;
          const text = normalize(
            card.querySelector('[data-test-id="main-feed-activity-card"], .feed-shared-update-v2__description, [class*="update-components-text"]')?.textContent ||
              card.textContent ||
              ''
          );
          if (!text) continue;
          posts.push({ author, text: text.slice(0, 600) });
        }

        return posts;
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:extract_feed_posts',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const extractPostDetails = async (tabId: string): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const author = normalize(
          document.querySelector('a[href*="/in/"], a[href*="/company/"]')?.textContent || ''
        ) || undefined;
        const text = normalize(
          document.querySelector('[class*="update-components-text"], article')?.textContent || document.body.textContent || ''
        ) || undefined;
        return {
          author,
          text: text ? text.slice(0, 1200) : undefined,
        };
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:extract_post_details',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' ? payload : {};
};

const extractMessageThreads = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
        const seen = new Set();
        const threads = [];
        const links = Array.from(document.querySelectorAll('a[href*="/messaging/thread/"]'));

        for (const link of links) {
          if (threads.length >= 12) break;
          const href = String(link.href || '');
          if (!href || seen.has(href)) continue;
          seen.add(href);

          const title = normalize(link.textContent || link.getAttribute('aria-label') || '');
          if (!title) continue;

          threads.push({ title, url: href.split('#')[0] });
        }

        return threads;
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:extract_message_threads',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return Array.isArray(payload) ? payload : [];
};

const maybeDraftPost = async (tabId: string, postText: string): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const text = ${JSON.stringify(postText)};
        const editor = document.querySelector('[contenteditable="true"], div[role="textbox"]');
        if (!editor) {
          return { drafted: false, editorFound: false };
        }
        editor.focus();
        document.execCommand('insertText', false, text);
        return { drafted: true, editorFound: true };
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:maybe_draft_post',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' ? payload : { drafted: false, editorFound: false };
};

const maybeSendMessageDraft = async (
  tabId: string,
  messageText: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const text = ${JSON.stringify(messageText)};
        const buttons = Array.from(document.querySelectorAll('button, a[role="button"]'));
        const messageButton = buttons.find(button => {
          const label = String(button.textContent || button.getAttribute('aria-label') || '').toLowerCase();
          return label.includes('message') || label.includes('send message');
        });
        if (messageButton) {
          messageButton.click();
        }

        const editor = document.querySelector('[contenteditable="true"], div[role="textbox"], textarea');
        if (!editor) {
          return { drafted: false, editorFound: false, clickedMessageButton: Boolean(messageButton) };
        }

        editor.focus();
        if (editor instanceof HTMLTextAreaElement) {
          editor.value = text;
          editor.dispatchEvent(new Event('input', { bubbles: true }));
          return { drafted: true, editorFound: true, clickedMessageButton: Boolean(messageButton) };
        }

        document.execCommand('insertText', false, text);
        return { drafted: true, editorFound: true, clickedMessageButton: Boolean(messageButton) };
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:maybe_draft_message',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object'
    ? payload
    : { drafted: false, editorFound: false, clickedMessageButton: false };
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as LinkedinAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs = waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));

  const resolved = resolveLinkedinUrl(action, context.input);
  const nav = await navigateToTab(context, resolved.url);

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const pageInfo = await readPageInfo(nav.tabId);

  const data: Record<string, unknown> = {};
  if (action === 'search') {
    data.results = await extractSearchResults(nav.tabId);
  }
  if (action === 'view_feed') {
    data.posts = await extractFeedPosts(nav.tabId);
  }
  if (action === 'view_post') {
    data.post = await extractPostDetails(nav.tabId);
  }
  if (action === 'view_messages') {
    data.threads = await extractMessageThreads(nav.tabId);
  }
  if (action === 'make_post') {
    const postText = toNonEmptyString(context.input.postText);
    if (postText) {
      data.draft = await maybeDraftPost(nav.tabId, postText);
    }
  }
  if (action === 'send_message') {
    const messageText = toNonEmptyString(context.input.messageText);
    if (messageText) {
      data.draft = await maybeSendMessageDraft(nav.tabId, messageText);
    }
  }

  return {
    success: true,
    action,
    ...resolved.extras,
    url: pageInfo.url ?? nav.url ?? resolved.url,
    title: pageInfo.title ?? nav.title,
    tabId: nav.tabId,
    appId: 'linkedin',
    ...(nav.capturePath ? { capturePath: nav.capturePath } : {}),
    ...(nav.screenshotPath ? { screenshotPath: nav.screenshotPath } : {}),
    ...(Object.keys(data).length > 0 ? { data } : {}),
    ...(resolved.needsUserAction ? { needsUserAction: true } : {}),
    ...(resolved.reason ? { reason: resolved.reason } : {}),
  };
};
