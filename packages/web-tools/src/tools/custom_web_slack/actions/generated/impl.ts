import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const BASE_URL = 'https://app.slack.com/client';
const SLACK_HOST_PATTERN = /(^|\.)slack\.com$/i;

type SlackAction =
  | 'open'
  | 'open_workspace'
  | 'open_channel'
  | 'search'
  | 'send_message'
  | 'get_messages'
  | 'search_threads'
  | 'search_private_groups';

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

const toMaxResults = (value: unknown, fallback = 20): number => {
  const raw = toFiniteNumber(value);
  if (raw === undefined) return fallback;
  return Math.max(1, Math.min(100, Math.floor(raw)));
};

const normalizeSlackUrl = (value: unknown): string | undefined => {
  const text = toNonEmptyString(value);
  if (!text) return undefined;
  try {
    const parsed = new URL(text);
    if (!/^https?:$/i.test(parsed.protocol)) return undefined;
    if (!SLACK_HOST_PATTERN.test(parsed.hostname)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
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

const readPageInfo = async (
  target: { tabId?: string | number },
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const pageInfoResult = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => ({ url: String(location.href || ''), title: String(document.title || ''), pathname: String(location.pathname || '') }))()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: read page info`,
    20_000
  ).catch(() => ({}));
  const payload = parsePayload(pageInfoResult);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

const waitForSlackPageReady = async (
  target: { tabId?: string | number },
  options: {
    reasonPrefix: string;
    requireComposer?: boolean;
    requireMessageSurface?: boolean;
    requireSearchSurface?: boolean;
    maxWaitMs?: number;
    pollMs?: number;
  }
): Promise<Record<string, unknown>> => {
  const maxWaitMs = Math.max(500, options.maxWaitMs ?? 15_000);
  const pollMs = Math.max(200, options.pollMs ?? 500);
  const maxAttempts = Math.max(1, Math.ceil(maxWaitMs / pollMs));
  let lastStatus: Record<string, unknown> = {};

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const response = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: `(() => {
          const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
          const path = String(location.pathname || '');
          const title = normalize(document.title || '');
          const bodyText = normalize(document.body?.innerText || '');
          const hasComposer = Boolean(
            document.querySelector(
              '[data-qa="texty_input"][contenteditable="true"], [data-qa="message_input"] [contenteditable="true"], [aria-label^="Message to"][contenteditable="true"], [role="textbox"][contenteditable="true"]'
            )
          );
          const hasMessageSurface = Boolean(
            document.querySelector(
              '[data-qa="message_container"], [data-qa="virtual-list-item"], .c-message_kit__message, .c-virtual_list__item'
            )
          );
          const hasSearchSurface = Boolean(
            document.querySelector(
              '[data-qa*="search_result"], [data-qa*="search-result"], [role="listitem"], a[href*="/archives/"][href*="/p"]'
            )
          );
          return {
            url: String(location.href || ''),
            pathname: path,
            title,
            hasComposer,
            hasMessageSurface,
            hasSearchSurface,
            bodyTextStart: bodyText.slice(0, 240),
          };
        })()`,
        timeout: 10_000,
      },
      `${options.reasonPrefix}: wait for Slack page readiness`,
      15_000
    ).catch(() => ({}));

    const payload = parsePayload(response);
    const status =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {};
    lastStatus = status;

    const pathname = toNonEmptyString(status.pathname) || '';
    const hasComposer = status.hasComposer === true;
    const hasMessageSurface = status.hasMessageSurface === true;
    const hasSearchSurface = status.hasSearchSurface === true;
    const isSearchPath = /\/search(?:\/|$)/i.test(pathname);

    const ready = options.requireComposer
      ? hasComposer
      : options.requireSearchSurface
        ? hasSearchSurface || isSearchPath
        : options.requireMessageSurface
          ? hasMessageSurface || hasComposer
          : hasComposer || hasMessageSurface || hasSearchSurface || isSearchPath;

    if (ready) {
      return {
        ...status,
        ready: true,
        attempts: attempt + 1,
      };
    }

    await sleep(pollMs);
  }

  return {
    ...lastStatus,
    ready: false,
    attempts: maxAttempts,
  };
};

const resolveUrl = (
  action: SlackAction,
  input: Record<string, unknown>
): { url: string; extras: Record<string, unknown> } => {
  const workspaceId = toNonEmptyString(input.workspaceId);
  const channelId = toNonEmptyString(input.channelId);
  const query = toNonEmptyString(input.query);
  const messageText = toNonEmptyString(input.messageText);
  const threadUrl = normalizeSlackUrl(input.threadUrl);
  const maxResults = toMaxResults(input.maxResults);
  const dryRun = toBoolean(input.dryRun);

  const workspaceBase = workspaceId ? `${BASE_URL}/${encodeURIComponent(workspaceId)}` : BASE_URL;
  const commonExtras: Record<string, unknown> = {
    ...(workspaceId ? { workspaceId } : {}),
    ...(channelId ? { channelId } : {}),
    ...(query ? { query } : {}),
    ...(messageText ? { messageText } : {}),
    ...(threadUrl ? { threadUrl } : {}),
    ...(typeof dryRun === 'boolean' ? { dryRun } : {}),
    maxResults,
  };

  if (action === 'open_channel') {
    if (workspaceId && channelId) {
      return {
        url: `${workspaceBase}/${encodeURIComponent(channelId)}`,
        extras: commonExtras,
      };
    }
    return {
      url: workspaceBase,
      extras: commonExtras,
    };
  }

  if (action === 'open_workspace') {
    return {
      url: workspaceBase,
      extras: commonExtras,
    };
  }

  if (action === 'search' || action === 'search_threads' || action === 'search_private_groups') {
    return {
      url: workspaceId
        ? `${workspaceBase}/search/search-${encodeURIComponent(query || '')}`
        : workspaceBase,
      extras: commonExtras,
    };
  }

  if (action === 'send_message' || action === 'get_messages') {
    if (threadUrl) {
      return { url: threadUrl, extras: commonExtras };
    }
    if (workspaceId && channelId) {
      return {
        url: `${workspaceBase}/${encodeURIComponent(channelId)}`,
        extras: commonExtras,
      };
    }
    return { url: workspaceBase, extras: commonExtras };
  }

  return {
    url: workspaceBase,
    extras: commonExtras,
  };
};

const collectVisibleMessages = async (
  target: { tabId?: string | number },
  maxResults: number,
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const extractMessageFromNode = (node) => {
          const author = normalize(
            node.querySelector('[data-qa="message_sender_name"], [data-qa="message_sender"], .c-message__sender, .c-message__sender_link')?.textContent || ''
          );
          const timestamp = normalize(
            node.querySelector('time, [data-qa="timestamp_label"]')?.textContent || ''
          );
          const textParts = Array.from(
            node.querySelectorAll('[data-qa="message-text"], [data-qa="message_content"], .p-rich_text_section, .c-message_kit__text')
          )
            .map(entry => normalize(entry.textContent || ''))
            .filter(Boolean);
          const text = normalize(textParts.join(' ')) || normalize(node.textContent || '');
          const threadUrl = node.querySelector('a[href*="/thread/"], a[href*="/archives/"][href*="/p"]')?.href || '';
          if (!text) return null;
          return {
            author: author || undefined,
            timestamp: timestamp || undefined,
            text,
            threadUrl: threadUrl || undefined,
          };
        };

        let containers = Array.from(document.querySelectorAll('[data-qa="message_container"]'));
        if (containers.length === 0) {
          containers = Array.from(document.querySelectorAll('[data-qa="message_content"]'))
            .map(node => node.closest('[data-qa="message_container"]') || node)
            .filter(Boolean);
        }

        const dedupe = new Set();
        const out = [];
        for (const container of containers) {
          const parsed = extractMessageFromNode(container);
          if (!parsed) continue;
          const key = [parsed.author || '', parsed.timestamp || '', parsed.text].join('|');
          if (dedupe.has(key)) continue;
          dedupe.add(key);
          out.push(parsed);
        }

        const channelName = normalize(
          document.querySelector('[data-qa="channel_name"], [data-qa="channel_name_button"], [data-qa="channel_sidebar_name"]')?.textContent || ''
        );
        const messageInputAria = normalize(
          document.querySelector('[data-qa="texty_input"]')?.getAttribute('aria-label') || ''
        );
        const path = String(location.pathname || '');
        const channelMatch = path.match(/\\/client\\/[^/]+\\/([A-Z0-9]+)/);
        const channelId = channelMatch ? String(channelMatch[1] || '') : '';

        const limit = ${Math.max(1, Math.min(100, maxResults))};
        return {
          messages: out.slice(-limit),
          totalVisibleMessages: out.length,
          channelName: channelName || undefined,
          channelId: channelId || undefined,
          messageInputAria: messageInputAria || undefined,
        };
      })()`,
      timeout: 15_000,
    },
    `${reasonPrefix}: collect visible messages`,
    20_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

const setComposerMessage = async (
  target: { tabId?: string | number },
  messageText: string,
  dryRun: boolean,
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const composerProbe = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const selectors = [
          '[data-qa="texty_input"][contenteditable="true"]',
          '[data-qa="message_input"] [data-qa="texty_input"]',
          '[data-qa="message_input"] [contenteditable="true"]',
          '[aria-label^="Message to"][contenteditable="true"]',
          '[role="textbox"][contenteditable="true"].ql-editor',
          '[role="textbox"][contenteditable="true"]',
        ];
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        for (const selector of selectors) {
          const node = document.querySelector(selector);
          if (node instanceof HTMLElement) {
            return {
              found: true,
              selector,
              ariaLabel: normalize(node.getAttribute('aria-label') || ''),
              textLength: normalize(node.textContent || '').length,
            };
          }
        }
        return { found: false };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: discover composer selector`,
    15_000
  ).catch(() => ({}));

  const composerProbePayload = parsePayload(composerProbe);
  const composerSelector =
    composerProbePayload &&
    typeof composerProbePayload === 'object' &&
    !Array.isArray(composerProbePayload)
      ? toNonEmptyString(composerProbePayload.selector)
      : undefined;

  let typeTextError: string | undefined;
  if (composerSelector) {
    try {
      await browserCall(
        'type_text',
        {
          ...toTargetArgs(target),
          selector: composerSelector,
          visibleOnly: true,
          clear: true,
          text: messageText,
          ...(dryRun ? {} : { submit: true }),
        },
        `${reasonPrefix}: type into composer with browser type_text`,
        20_000
      );

      return {
        success: true,
        sent: !dryRun,
        dryRun,
        method: 'browser_type_text',
        composerSelector,
      };
    } catch (error) {
      typeTextError = error instanceof Error ? error.message : String(error || 'type_text_failed');
    }
  }

  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const text = ${JSON.stringify(messageText)};
        const dryRun = ${dryRun ? 'true' : 'false'};
        const selectors = [
          '[data-qa="texty_input"][contenteditable="true"]',
          '[data-qa="message_input"] [data-qa="texty_input"]',
          '[data-qa="message_input"] [contenteditable="true"]',
          '[aria-label^="Message to"][contenteditable="true"]',
          '[role="textbox"][contenteditable="true"].ql-editor',
          '[role="textbox"][contenteditable="true"]',
        ];

        const findComposer = () => {
          for (const selector of selectors) {
            const node = document.querySelector(selector);
            if (node instanceof HTMLElement) {
              return { node, selector };
            }
          }
          return null;
        };

        const composerHit = findComposer();
        if (!composerHit) {
          return { success: false, reason: 'composer_not_found', typeTextError: ${JSON.stringify(
            typeTextError || ''
          )} || undefined };
        }

        const composer = composerHit.node;
        try {
          composer.focus();
        } catch {}

        let usedExecCommand = false;
        try {
          const selected = document.execCommand('selectAll', false);
          const cleared = document.execCommand('delete', false);
          const inserted = document.execCommand('insertText', false, text);
          usedExecCommand = Boolean(selected || cleared || inserted);
        } catch {
          usedExecCommand = false;
        }

        if (!usedExecCommand) {
          composer.textContent = text;
        }

        try {
          composer.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              inputType: 'insertText',
              data: text,
            })
          );
        } catch {
          composer.dispatchEvent(new Event('input', { bubbles: true }));
        }
        composer.dispatchEvent(new Event('change', { bubbles: true }));

        if (dryRun) {
          return {
            success: true,
            sent: false,
            dryRun: true,
            composerSelector: composerHit.selector,
            usedExecCommand,
            method: 'execute_javascript',
            typeTextError: ${JSON.stringify(typeTextError || '')} || undefined,
          };
        }

        const sendButton = document.querySelector('[data-qa="texty_send_button"], button[data-qa="texty_send_button"], button[aria-label*="Send message" i]');
        if (sendButton instanceof HTMLElement) {
          const ariaDisabled = String(sendButton.getAttribute('aria-disabled') || '').toLowerCase();
          const disabledAttr = sendButton.getAttribute('disabled');
          const disabled = ariaDisabled === 'true' || disabledAttr !== null;
          if (!disabled) {
            sendButton.click();
            return {
              success: true,
              sent: true,
              dryRun: false,
              method: 'button_click',
              composerSelector: composerHit.selector,
              usedExecCommand,
            };
          }
        }

        const keyInit = {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        };
        composer.dispatchEvent(new KeyboardEvent('keydown', keyInit));
        composer.dispatchEvent(new KeyboardEvent('keypress', keyInit));
        composer.dispatchEvent(new KeyboardEvent('keyup', keyInit));
        return {
          success: true,
          sent: true,
          dryRun: false,
          method: 'keyboard_enter',
          composerSelector: composerHit.selector,
          usedExecCommand,
          typeTextError: ${JSON.stringify(typeTextError || '')} || undefined,
        };
      })()`,
      timeout: 15_000,
    },
    `${reasonPrefix}: set composer message`,
    20_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

const verifyMessageSent = async (
  target: { tabId?: string | number },
  messageText: string,
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const normalizedNeedle = messageText.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalizedNeedle) {
    return { found: false, reason: 'empty_message' };
  }

  for (let attempt = 0; attempt < 25; attempt += 1) {
    const response = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: `(() => {
          const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
          const nodes = Array.from(
            document.querySelectorAll(
              '[data-qa="message_container"], [data-qa="message_content"], [data-qa="message-text"], .c-message_kit__message, .c-message_kit__text, .p-rich_text_section, [data-qa="virtual-list-item"]'
            )
          );
          const lastTexts = nodes
            .slice(-40)
            .map(node => normalize(node.textContent || ''))
            .filter(Boolean);
          const needle = ${JSON.stringify(normalizedNeedle)};
          const found = lastTexts.some(text => text.includes(needle));
          const composerText = normalize(
            document.querySelector('[data-qa="texty_input"], [data-qa="message_input"] [contenteditable="true"]')?.textContent || ''
          );
          const foundInComposer = Boolean(composerText && composerText.includes(needle));
          return {
            found,
            foundInComposer,
            lastTexts: lastTexts.slice(-10),
            title: String(document.title || ''),
            pathname: String(location.pathname || ''),
          };
        })()`,
        timeout: 10_000,
      },
      `${reasonPrefix}: verify message sent`,
      12_000
    ).catch(() => ({}));

    const payload = parsePayload(response);
    const found = payload && typeof payload === 'object' && payload.found === true;
    if (found) {
      return payload as Record<string, unknown>;
    }
    await sleep(600);
  }

  return { found: false };
};

const ensureSlackSearchPage = async (
  target: { tabId?: string | number },
  query: string,
  mode: 'all' | 'threads' | 'private',
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const querySuffix =
    mode === 'threads'
      ? `${query} in:threads`
      : mode === 'private'
        ? `${query} is:private`
        : query;

  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const path = String(location.pathname || '');
        const match = path.match(/\\/client\\/([^/]+)/);
        const workspaceId = match ? String(match[1] || '') : '';
        const encoded = encodeURIComponent(${JSON.stringify(querySuffix)});
        const targetUrl = workspaceId
          ? \`https://app.slack.com/client/\${workspaceId}/search/search-\${encoded}\`
          : \`https://app.slack.com/client/search/search-\${encoded}\`;
        const changed = String(location.href || '') !== targetUrl;
        if (changed) {
          location.assign(targetUrl);
        }
        return { changed, targetUrl, workspaceId: workspaceId || undefined, queryUsed: ${JSON.stringify(
          querySuffix
        )} };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: ensure search page`,
    15_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

const collectSearchResults = async (
  target: { tabId?: string | number },
  maxResults: number,
  mode: 'all' | 'threads' | 'private',
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const sourceNodes = Array.from(
          document.querySelectorAll(
            '[data-qa*="search_result"], [data-qa*="search-result"], [data-qa*="result"], [role="listitem"], a[href*="/archives/"], a[href*="/thread/"]'
          )
        ).slice(0, 600);
        const out = [];
        const seen = new Set();
        for (const node of sourceNodes) {
          const anchor = node.matches('a[href]') ? node : node.querySelector('a[href]');
          const href = normalize(anchor?.href || '');
          const text = normalize(node.textContent || anchor?.textContent || '');
          const aria = normalize(node.getAttribute?.('aria-label') || anchor?.getAttribute?.('aria-label') || '');
          if (!href && !text) continue;
          const channelMatch = href.match(/\\/archives\\/([A-Z0-9]+)/i);
          const channelId = channelMatch ? String(channelMatch[1] || '').toUpperCase() : '';
          const isThread = /\\/thread\\//i.test(href) || /\\bthread\\b|\\breplies?\\b/i.test(\`\${text} \${aria}\`);
          const isPrivate =
            /\\/archives\\/G[A-Z0-9]+/i.test(href) ||
            /^G[A-Z0-9]+$/i.test(channelId) ||
            /\\bprivate channel\\b|\\bprivate group\\b/i.test(\`\${text} \${aria}\`);
          const key = href || \`\${text}|\${aria}\`;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push({
            title: text || aria || undefined,
            url: href || undefined,
            channelId: channelId || undefined,
            isThread,
            isPrivate,
          });
        }
        const mode = ${JSON.stringify(mode)};
        const filtered =
          mode === 'threads'
            ? out.filter(entry => entry.isThread)
            : mode === 'private'
              ? out.filter(entry => entry.isPrivate)
              : out;
        const limit = ${Math.max(1, Math.min(100, maxResults))};
        return {
          results: filtered.slice(0, limit),
          totalMatches: filtered.length,
          totalScanned: out.length,
        };
      })()`,
      timeout: 15_000,
    },
    `${reasonPrefix}: collect search results`,
    20_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

export const runToolAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const action = context.action as SlackAction;
  const waitMsRaw = toFiniteNumber(context.input.waitMs);
  const waitMs =
    waitMsRaw === undefined ? 1_000 : Math.max(0, Math.min(10_000, Math.floor(waitMsRaw)));
  const maxResults = toMaxResults(context.input.maxResults);
  const dryRun = toBoolean(context.input.dryRun) === true;
  const query = toNonEmptyString(context.input.query);
  const messageText = toNonEmptyString(context.input.messageText);

  const target = {
    tabId: toTabId(context.input.tabId),
  };

  const { url: targetUrl, extras } = resolveUrl(action, context.input);

  const canReuseCurrentTabWithoutNavigate =
    target.tabId !== undefined &&
    ((action === 'send_message' &&
      !toNonEmptyString(context.input.workspaceId) &&
      !toNonEmptyString(context.input.channelId) &&
      !normalizeSlackUrl(context.input.threadUrl)) ||
      (action === 'get_messages' &&
        !toNonEmptyString(context.input.workspaceId) &&
        !toNonEmptyString(context.input.channelId) &&
        !normalizeSlackUrl(context.input.threadUrl)) ||
      ((action === 'search' || action === 'search_threads' || action === 'search_private_groups') &&
        !toNonEmptyString(context.input.workspaceId)));

  let navResult: any = {};
  let navigationError: string | undefined;
  if (!canReuseCurrentTabWithoutNavigate) {
    try {
      navResult = await browserCall(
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
    } catch (error) {
      navigationError = error instanceof Error ? error.message : String(error || 'navigation_failed');
      if (target.tabId === undefined) {
        return {
          success: false,
          action,
          ...extras,
          error: navigationError,
        };
      }
    }
  }

  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const resolvedTarget = {
    tabId: toTabId(navResult?.tabId) ?? target.tabId,
    appId: toNonEmptyString(navResult?.appId) || 'slack',
  };

  const reasonPrefix = `${context.toolId}:${action}`;

  let queryUsed = query;
  let searchContext: Record<string, unknown> | null = null;
  if (action === 'search' || action === 'search_threads' || action === 'search_private_groups') {
    if (!query) {
      return {
        success: false,
        action,
        ...extras,
        ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
        appId: resolvedTarget.appId,
        error: 'query is required for search actions.',
      };
    }

    const mode = action === 'search_threads' ? 'threads' : action === 'search_private_groups' ? 'private' : 'all';
    searchContext = await ensureSlackSearchPage(resolvedTarget, query, mode, reasonPrefix);
    queryUsed =
      toNonEmptyString(searchContext?.queryUsed) ||
      (mode === 'threads'
        ? `${query} in:threads`
        : mode === 'private'
          ? `${query} is:private`
          : query);
    await sleep(Math.max(waitMs, 1200));
  }

  let readiness: Record<string, unknown> | undefined;
  if (action === 'send_message') {
    readiness = await waitForSlackPageReady(resolvedTarget, {
      reasonPrefix,
      requireComposer: true,
      requireMessageSurface: true,
      maxWaitMs: 20_000,
    });
  } else if (action === 'get_messages' || action === 'open_channel') {
    readiness = await waitForSlackPageReady(resolvedTarget, {
      reasonPrefix,
      requireMessageSurface: true,
      maxWaitMs: 15_000,
    });
  } else if (action === 'search' || action === 'search_threads' || action === 'search_private_groups') {
    readiness = await waitForSlackPageReady(resolvedTarget, {
      reasonPrefix,
      requireSearchSurface: true,
      maxWaitMs: 15_000,
    });
  }

  const pageInfo = await readPageInfo(resolvedTarget, reasonPrefix);

  const output: GeneratedActionResult = {
    success: true,
    action,
    ...extras,
    ...(queryUsed ? { query: queryUsed } : {}),
    url: toNonEmptyString(pageInfo?.url) ?? toNonEmptyString(navResult?.url) ?? targetUrl,
    title: toNonEmptyString(pageInfo?.title) ?? toNonEmptyString(navResult?.title),
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedTarget.appId,
    ...(toNonEmptyString(navResult?.capturePath) ? { capturePath: navResult.capturePath } : {}),
    ...(toNonEmptyString(navResult?.screenshotPath)
      ? { screenshotPath: navResult.screenshotPath }
      : {}),
    ...(navigationError ? { debugHint: `navigate_failed_fallback_to_existing_tab: ${navigationError}` } : {}),
    ...(readiness && readiness.ready !== true
      ? { debugHint: `slack_page_not_ready_before_${action}` }
      : {}),
  };

  if (action === 'get_messages') {
    const messagesPayload = await collectVisibleMessages(
      resolvedTarget,
      maxResults,
      reasonPrefix
    );
    return {
      ...output,
      data: {
        messages: Array.isArray(messagesPayload.messages) ? messagesPayload.messages : [],
        count: Array.isArray(messagesPayload.messages) ? messagesPayload.messages.length : 0,
        totalVisibleMessages:
          typeof messagesPayload.totalVisibleMessages === 'number'
            ? messagesPayload.totalVisibleMessages
            : undefined,
        channelName: toNonEmptyString(messagesPayload.channelName),
        channelId:
          toNonEmptyString(messagesPayload.channelId) || toNonEmptyString(context.input.channelId),
        messageInputAria: toNonEmptyString(messagesPayload.messageInputAria),
        readiness,
      } as Record<string, unknown>,
    };
  }

  if (action === 'send_message') {
    if (!messageText) {
      return {
        ...output,
        success: false,
        error: 'messageText is required for send_message.',
      };
    }

    if (readiness && readiness.ready !== true) {
      return {
        ...output,
        success: false,
        error: 'Slack channel composer did not become ready in time.',
        data: {
          messageText,
          readiness,
        } as Record<string, unknown>,
      };
    }

    const sendPayload = await setComposerMessage(
      resolvedTarget,
      messageText,
      dryRun,
      reasonPrefix
    );
    if (sendPayload.success !== true) {
      return {
        ...output,
        success: false,
        error:
          toNonEmptyString(sendPayload.reason) ||
          'Failed to locate Slack composer or send control.',
        data: sendPayload as Record<string, unknown>,
      };
    }

    const verification = dryRun
      ? { found: false, dryRun: true }
      : await verifyMessageSent(resolvedTarget, messageText, reasonPrefix);

    const verified = dryRun || verification.found === true;
    return {
      ...output,
      success: verified,
      ...(verified ? {} : { error: 'Message send was attempted but not verified in visible messages.' }),
      data: {
        messageText,
        dryRun,
        readiness,
        send: sendPayload,
        verification,
      } as Record<string, unknown>,
    };
  }

  if (action === 'search' || action === 'search_threads' || action === 'search_private_groups') {
    const mode = action === 'search_threads' ? 'threads' : action === 'search_private_groups' ? 'private' : 'all';
    const searchPayload = await collectSearchResults(resolvedTarget, maxResults, mode, reasonPrefix);
    return {
      ...output,
      data: {
        query: queryUsed,
        mode,
        workspaceId:
          toNonEmptyString(searchContext?.workspaceId) || toNonEmptyString(context.input.workspaceId),
        targetSearchUrl: toNonEmptyString(searchContext?.targetUrl),
        results: Array.isArray(searchPayload.results) ? searchPayload.results : [],
        count: Array.isArray(searchPayload.results) ? searchPayload.results.length : 0,
        totalMatches:
          typeof searchPayload.totalMatches === 'number' ? searchPayload.totalMatches : undefined,
        totalScanned:
          typeof searchPayload.totalScanned === 'number' ? searchPayload.totalScanned : undefined,
        readiness,
      } as Record<string, unknown>,
    };
  }

  return output;
};
