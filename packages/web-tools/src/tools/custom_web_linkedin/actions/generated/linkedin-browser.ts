import type { GeneratedActionContext, GeneratedActionResult } from './types';
import {
  type LinkedinAction,
  openLinkedinOauthAssistTab,
  parsePayload,
  browserCall,
  readPageInfo,
  resolveLinkedinUrl,
  sleepForLinkedin,
  toFiniteNumber,
  toNonEmptyString,
  navigateToTab,
} from './shared';

const extractSearchResults = async (tabId: string): Promise<Array<Record<string, unknown>>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const isCandidate = href =>
          /linkedin\\.com\\/(in|company|posts|jobs)\\//i.test(href || '');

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
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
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
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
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
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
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

const maybeDraftPost = async (
  tabId: string,
  postText: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      tabId,
      code: `(() => {
        const editor = document.querySelector('[contenteditable="true"], div[role="textbox"]');
        if (!editor) {
          return { drafted: false, editorFound: false };
        }
        editor.focus();
        return { drafted: false, editorFound: true, selector: '[contenteditable="true"], div[role="textbox"]' };
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:maybe_draft_post',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  const data =
    payload && typeof payload === 'object' ? payload : { drafted: false, editorFound: false };
  if (data.editorFound === true) {
    try {
      await browserCall(
        'type_text',
        {
          tabId,
          selector: '[contenteditable="true"], div[role="textbox"]',
          visibleOnly: true,
          clear: true,
          text: postText,
          submit: false,
        },
        'custom_web_linkedin:maybe_draft_post:type_text',
        12_000
      );
      return { drafted: true, editorFound: true };
    } catch {
      return { drafted: false, editorFound: true };
    }
  }
  return data;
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
        return { drafted: false, editorFound: true, clickedMessageButton: Boolean(messageButton), selector: '[contenteditable="true"], div[role="textbox"], textarea' };
      })()`,
      timeout: 8_000,
    },
    'custom_web_linkedin:maybe_draft_message',
    10_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  const data =
    payload && typeof payload === 'object'
      ? payload
      : { drafted: false, editorFound: false, clickedMessageButton: false };
  if (data.editorFound === true) {
    try {
      await browserCall(
        'type_text',
        {
          tabId,
          selector: '[contenteditable="true"], div[role="textbox"], textarea',
          visibleOnly: true,
          clear: true,
          text: messageText,
          submit: false,
        },
        'custom_web_linkedin:maybe_draft_message:type_text',
        12_000
      );
      return {
        drafted: true,
        editorFound: true,
        clickedMessageButton: data.clickedMessageButton === true,
      };
    } catch {
      return {
        drafted: false,
        editorFound: true,
        clickedMessageButton: data.clickedMessageButton === true,
      };
    }
  }
  return data;
};

export const runLinkedinBrowserAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as LinkedinAction;
  if (action === 'google_login_assist') {
    const oauthAssist = await openLinkedinOauthAssistTab(context);
    return {
      success: true,
      action,
      url: oauthAssist.url ?? oauthAssist.oauthStartUrl,
      title: oauthAssist.title,
      tabId: oauthAssist.tabId,
      appId: 'linkedin',
      needsUserAction: true,
      reason: 'oauth_required',
      ready: false,
      data: {
        oauth_start_url: oauthAssist.oauthStartUrl,
        oauth_source: oauthAssist.oauthSource,
        ...(oauthAssist.setupHint ? { oauth_setup_hint: oauthAssist.setupHint } : {}),
        ...(oauthAssist.setupReason ? { oauth_setup_reason: oauthAssist.setupReason } : {}),
        ...(oauthAssist.requiredEnv ? { oauth_required_env: oauthAssist.requiredEnv } : {}),
      },
    };
  }

  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 700 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const resolved = resolveLinkedinUrl(action, context.input);
  const nav = await navigateToTab(context, resolved.url);

  if (waitMs > 0) {
    await sleepForLinkedin(waitMs);
  }

  const pageInfo = await readPageInfo(nav.tabId);

  const data: Record<string, unknown> = {};
  if (action === 'search') {
    data.results = await extractSearchResults(nav.tabId);
  }
  if (action === 'view_feed') {
    data.posts = await extractFeedPosts(nav.tabId);
    data.source = 'browser';
  }
  if (action === 'view_post') {
    data.post = await extractPostDetails(nav.tabId);
    data.source = 'browser';
  }
  if (action === 'view_messages') {
    data.threads = await extractMessageThreads(nav.tabId);
    data.source = 'browser';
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
    data.source = 'browser';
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
