import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const BASE_URL = 'https://app.slack.com/client';
const SLACK_HOST_PATTERN = /(^|\.)slack\.com$/i;
const SLACK_MANIFEST_CREATE_URL = 'https://slack.com/api/apps.manifest.create';

type SlackAction =
  | 'open'
  | 'open_workspace'
  | 'open_channel'
  | 'search'
  | 'send_message'
  | 'get_messages'
  | 'search_threads'
  | 'search_private_groups'
  | 'application_create'
  | 'setup_slack_trigger'
  | 'discover_slack_credentials'
  // Back-compat aliases
  | 'configure_socket_mode'
  | 'discover_socket_mode'
  | 'setup_socket_mode_trigger'
  | 'socket_mode_discover_fields';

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

const normalizeSlackAppId = (value: unknown): string | undefined => {
  const text = toNonEmptyString(value)?.toUpperCase();
  if (!text) return undefined;
  const match = text.match(/A(?=[A-Z0-9]{8,}\b)(?=[A-Z0-9]*\d)[A-Z0-9]{8,}/);
  return match?.[0];
};

const toMaxResults = (value: unknown, fallback = 20): number => {
  const raw = toFiniteNumber(value);
  if (raw === undefined) return fallback;
  return Math.max(1, Math.min(100, Math.floor(raw)));
};

const maskToken = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  if (value.length <= 10) {
    return `${value.slice(0, 3)}...${value.slice(-2)}`;
  }
  return `${value.slice(0, 6)}...${value.slice(-4)}`;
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

const normalizeSlackConfigToken = (value: unknown): string | undefined => {
  const token = toNonEmptyString(value);
  if (!token) return undefined;
  // Slack app configuration tokens are user/workspace-scoped and typically start with xoxe.
  if (/^xoxe(?:\.[a-z0-9_-]+)?-[a-z0-9-]+$/i.test(token)) {
    return token;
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

const taskCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 45_000
): Promise<any> => {
  const response = await runTool({
    toolName: 'p1_task',
    args: { action, ...args },
    reason,
    timeoutMs,
    hiddenFromConversation: true,
  });
  return unwrapToolResult(response) || {};
};

const parseJsonSafe = (value: string): Record<string, unknown> | null => {
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
};

const buildDefaultSlackManifest = (appName: string): Record<string, unknown> => ({
  display_information: {
    name: appName,
    description: 'Aglit Slack Socket Mode bridge app',
    background_color: '#1d9bd1',
  },
  features: {
    bot_user: {
      display_name: 'aglit-bot',
      always_online: false,
    },
  },
  oauth_config: {
    scopes: {
      bot: [
        'app_mentions:read',
        'chat:write',
        'channels:history',
        'groups:history',
        'im:history',
        'mpim:history',
      ],
    },
  },
  settings: {
    socket_mode_enabled: true,
    event_subscriptions: {
      bot_events: [
        'app_mention',
        'message.channels',
        'message.groups',
        'message.im',
        'message.mpim',
      ],
    },
  },
});

const createSlackAppViaManifestApi = async (input: {
  configToken: string;
  appName: string;
  manifestOverride?: Record<string, unknown>;
  reasonPrefix: string;
}): Promise<{
  success: boolean;
  appId?: string;
  appRoot?: string;
  appUrl?: string;
  error?: string;
  diagnostics?: Record<string, unknown>;
}> => {
  const manifest = input.manifestOverride ?? buildDefaultSlackManifest(input.appName);
  const attempts: Array<{ mode: 'json' | 'form'; status: number; ok: boolean; error?: string }> =
    [];

  const runAttempt = async (mode: 'json' | 'form') => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${input.configToken}`,
    };
    let body: string;
    if (mode === 'json') {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      body = JSON.stringify({ manifest });
    } else {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=utf-8';
      body = `manifest=${encodeURIComponent(JSON.stringify(manifest))}`;
    }

    let response: Response;
    try {
      response = await fetch(SLACK_MANIFEST_CREATE_URL, {
        method: 'POST',
        headers,
        body,
      });
    } catch (error) {
      attempts.push({
        mode,
        status: 0,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    const rawText = await response.text().catch(() => '');
    const payload = parseJsonSafe(rawText) ?? {};
    const ok = response.ok && payload.ok === true;
    const appId = normalizeSlackAppId(payload.app_id ?? payload.appId);
    attempts.push({
      mode,
      status: response.status,
      ok,
      ...(payload.error ? { error: String(payload.error) } : {}),
    });

    if (!ok || !appId) {
      return {
        ok: false,
        payload,
      };
    }

    const appRoot = `https://api.slack.com/apps/${encodeURIComponent(appId)}`;
    return {
      ok: true,
      appId,
      appRoot,
      appUrl: `${appRoot}/oauth`,
      payload,
    };
  };

  const first = await runAttempt('json');
  if (first?.ok) {
    return {
      success: true,
      appId: first.appId,
      appRoot: first.appRoot,
      appUrl: first.appUrl,
      diagnostics: { attempts },
    };
  }

  const second = await runAttempt('form');
  if (second?.ok) {
    return {
      success: true,
      appId: second.appId,
      appRoot: second.appRoot,
      appUrl: second.appUrl,
      diagnostics: { attempts },
    };
  }

  const payloadError =
    (second &&
      second.payload &&
      toNonEmptyString((second.payload as Record<string, unknown>).error)) ||
    (first &&
      first.payload &&
      toNonEmptyString((first.payload as Record<string, unknown>).error)) ||
    undefined;
  const lastStatus = attempts.length > 0 ? attempts[attempts.length - 1]?.status : 0;

  return {
    success: false,
    error: payloadError || `Slack app creation failed (HTTP ${lastStatus || 'unknown'})`,
    diagnostics: { attempts },
  };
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

  return {
    success: false,
    sent: false,
    dryRun,
    reason: composerSelector ? 'type_text_failed' : 'composer_not_found',
    ...(typeTextError ? { typeTextError } : {}),
  };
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
    mode === 'threads' ? `${query} in:threads` : mode === 'private' ? `${query} is:private` : query;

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

const clickTokenRevealControls = async (
  target: { tabId?: string | number },
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        const nodes = Array.from(document.querySelectorAll('button, a[role="button"], [role="button"]'));
        let clicked = 0;
        for (const node of nodes) {
          const label = normalize(
            node.textContent || node.getAttribute?.('aria-label') || node.getAttribute?.('title') || ''
          );
          if (!label) continue;
          if (!/token/.test(label)) continue;
          if (!/(show|reveal|display|view)/.test(label)) continue;
          try {
            if (node instanceof HTMLElement) {
              node.click();
              clicked += 1;
            }
          } catch {
            // noop
          }
        }
        return { clicked };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: reveal token controls`,
    15_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

const readSlackTokensFromPage = async (
  target: { tabId?: string | number },
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const response = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: `(() => {
        const APP_TOKEN_RE = /xapp-[a-z0-9-]+/ig;
        const BOT_TOKEN_RE = /xoxb-[a-z0-9-]+/ig;
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const collectStrings = () => {
          const values = [];
          const push = value => {
            if (!value) return;
            const text = normalize(value);
            if (!text) return;
            values.push(text);
          };
          push(document.body?.innerText || '');
          const nodes = document.querySelectorAll('input, textarea, code, pre, span, div, p');
          for (const node of nodes) {
            if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
              push(node.value);
              push(node.getAttribute('value') || '');
            } else {
              push(node.textContent || '');
            }
          }
          return values;
        };
        const findFirst = (regex, values) => {
          for (const value of values) {
            const match = value.match(regex);
            if (match && match[0]) return String(match[0]);
          }
          return '';
        };
        const values = collectStrings();
        const appIdMatch = String(location.pathname || '').match(/\\/apps\\/(A[A-Z0-9]+)/i);
        return {
          appToken: findFirst(APP_TOKEN_RE, values) || undefined,
          botToken: findFirst(BOT_TOKEN_RE, values) || undefined,
          appId: appIdMatch ? String(appIdMatch[1] || '').toUpperCase() : undefined,
          url: String(location.href || ''),
          title: String(document.title || ''),
        };
      })()`,
      timeout: 15_000,
    },
    `${reasonPrefix}: read token candidates`,
    20_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
};

const resolveSlackAppFromOpenTabs = async (
  reasonPrefix: string,
  requestedAppName?: string | null
): Promise<{
  tabId?: string | number;
  appId?: string;
  appRoot?: string;
  diagnostics?: Record<string, unknown>;
}> => {
  const response = await browserCall(
    'list_tabs',
    { includeAllWindows: true },
    `${reasonPrefix}: list open tabs for Slack app discovery`,
    20_000
  ).catch(() => ({}));

  const payload = parsePayload(response);
  const tabsCandidates = [
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>).tabs : undefined,
    response && typeof response === 'object'
      ? (response as Record<string, unknown>).tabs
      : undefined,
    payload && typeof payload === 'object' && (payload as any)._meta
      ? ((payload as any)._meta as Record<string, unknown>).tabs
      : undefined,
    response && typeof response === 'object' && (response as any)._meta
      ? ((response as any)._meta as Record<string, unknown>).tabs
      : undefined,
  ];

  const tabs = tabsCandidates.find(entry => Array.isArray(entry)) as
    | Array<Record<string, unknown>>
    | undefined;
  if (!tabs || tabs.length === 0) {
    return {
      diagnostics: { tabFallbackCandidates: 0 },
    };
  }

  const desired = requestedAppName?.toLowerCase().trim() || null;
  const appTabs = tabs
    .map(tab => {
      const url = normalizeSlackUrl(tab.url);
      if (!url || !/api\.slack\.com\/apps/i.test(url)) {
        return null;
      }
      const appIdFromPath = normalizeSlackAppId(url.match(/\/apps\/(A[A-Z0-9]+)/i)?.[1]);
      const appIdFromQuery = normalizeSlackAppId(url.match(/[?&]id=(A[A-Z0-9]+)/i)?.[1]);
      const appId = appIdFromPath ?? appIdFromQuery;
      if (!appId) {
        return null;
      }
      const title = toNonEmptyString(tab.title) || undefined;
      const isActive = tab.isActive === true;
      const tabId = toTabId(tab.tabId) ?? toTabId(tab.id) ?? toTabId(tab.index);
      return {
        appId,
        appRoot: `https://api.slack.com/apps/${encodeURIComponent(appId)}`,
        url,
        title,
        isActive,
        tabId,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  if (appTabs.length === 0) {
    const browserListResponse = await browserCall(
      'list',
      {},
      `${reasonPrefix}: list browser sessions for Slack app discovery`,
      20_000
    ).catch(() => ({}));
    const browserListPayload = parsePayload(browserListResponse);
    const browserCandidates = [
      browserListPayload && typeof browserListPayload === 'object'
        ? (browserListPayload as Record<string, unknown>).browsers
        : undefined,
      browserListResponse && typeof browserListResponse === 'object'
        ? (browserListResponse as Record<string, unknown>).browsers
        : undefined,
      browserListPayload &&
      typeof browserListPayload === 'object' &&
      (browserListPayload as any)._meta
        ? ((browserListPayload as any)._meta as Record<string, unknown>).browsers
        : undefined,
      browserListResponse &&
      typeof browserListResponse === 'object' &&
      (browserListResponse as any)._meta
        ? ((browserListResponse as any)._meta as Record<string, unknown>).browsers
        : undefined,
    ];
    const browserSessions = browserCandidates.find(entry => Array.isArray(entry)) as
      | Array<Record<string, unknown>>
      | undefined;
    const sessionMatches = (browserSessions || [])
      .map(entry => {
        const url = normalizeSlackUrl(entry.url ?? entry.currentUrl);
        if (!url || !/api\.slack\.com\/apps/i.test(url)) {
          return null;
        }
        const appId =
          normalizeSlackAppId(url.match(/\/apps\/(A[A-Z0-9]+)/i)?.[1]) ??
          normalizeSlackAppId(url.match(/[?&]id=(A[A-Z0-9]+)/i)?.[1]);
        if (!appId) {
          return null;
        }
        const title = toNonEmptyString(entry.title) || undefined;
        const sessionId = toNonEmptyString(entry.sessionId) || undefined;
        return {
          appId,
          appRoot: `https://api.slack.com/apps/${encodeURIComponent(appId)}`,
          url,
          title,
          sessionId,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

    if (sessionMatches.length > 0) {
      const desired = requestedAppName?.toLowerCase().trim() || null;
      let selected = sessionMatches[0]!;
      if (desired) {
        const desiredMatch = sessionMatches.find(entry =>
          `${entry.title || ''} ${entry.url}`.toLowerCase().includes(desired)
        );
        if (desiredMatch) {
          selected = desiredMatch;
        }
      }
      return {
        appId: selected.appId,
        appRoot: selected.appRoot,
        diagnostics: {
          tabFallbackCandidates: tabs.length,
          browserSessionFallbackCandidates: browserSessions?.length ?? 0,
          browserSessionFallbackMatches: sessionMatches.slice(0, 5).map(entry => ({
            appId: entry.appId,
            url: entry.url,
            title: entry.title,
            sessionId: entry.sessionId,
          })),
          selectedBrowserSessionFallbackAppId: selected.appId,
          selectedBrowserSessionFallbackUrl: selected.url,
        },
      };
    }

    return {
      diagnostics: {
        tabFallbackCandidates: tabs.length,
        browserSessionFallbackCandidates: browserSessions?.length ?? 0,
        tabSlackPages: tabs
          .map(tab => normalizeSlackUrl(tab.url))
          .filter((url): url is string => typeof url === 'string' && /api\.slack\.com/i.test(url))
          .slice(0, 5),
      },
    };
  }

  let selected = appTabs[0]!;
  if (desired) {
    const nameMatch = appTabs.find(entry =>
      `${entry.title || ''} ${entry.url}`.toLowerCase().includes(desired)
    );
    if (nameMatch) {
      selected = nameMatch;
    }
  } else {
    const activeMatch = appTabs.find(entry => entry.isActive);
    if (activeMatch) {
      selected = activeMatch;
    }
  }

  return {
    tabId: selected.tabId,
    appId: selected.appId,
    appRoot: selected.appRoot,
    diagnostics: {
      tabFallbackCandidates: tabs.length,
      tabFallbackMatches: appTabs.slice(0, 5).map(entry => ({
        appId: entry.appId,
        url: entry.url,
        title: entry.title,
        isActive: entry.isActive,
      })),
      selectedTabFallbackAppId: selected.appId,
      selectedTabFallbackUrl: selected.url,
    },
  };
};

const resolveSlackAppRoot = async (
  context: GeneratedActionContext,
  target: { tabId?: string | number },
  reasonPrefix: string
): Promise<{
  tabId?: string | number;
  appId?: string;
  appRoot?: string;
  diagnostics?: Record<string, unknown>;
}> => {
  const requestedAppId = normalizeSlackAppId(context.input.slackAppId);
  const requestedAppUrl = normalizeSlackUrl(context.input.slackAppUrl);
  const requestedAppName = toNonEmptyString(context.input.slackAppName)?.toLowerCase();

  if (requestedAppId) {
    return {
      tabId: target.tabId,
      appId: requestedAppId,
      appRoot: `https://api.slack.com/apps/${encodeURIComponent(requestedAppId)}`,
    };
  }

  if (requestedAppUrl) {
    const match = requestedAppUrl.match(/\/apps\/(A[A-Z0-9]+)/i);
    if (match?.[1]) {
      const appId = String(match[1]).toUpperCase();
      return {
        tabId: target.tabId,
        appId,
        appRoot: `https://api.slack.com/apps/${encodeURIComponent(appId)}`,
      };
    }
  }

  let resolvedTabId = target.tabId;
  if (requestedAppUrl) {
    const navResult = await browserCall(
      'navigate',
      {
        ...toTargetArgs({ tabId: resolvedTabId }),
        ...(resolvedTabId === undefined ? { openInNewTab: true } : {}),
        openInBackground: true,
        background: true,
        active: false,
        url: requestedAppUrl,
      },
      `${reasonPrefix}: open provided Slack app URL`,
      30_000
    );
    resolvedTabId = toTabId(navResult?.tabId) ?? resolvedTabId;
    const tokens = await readSlackTokensFromPage({ tabId: resolvedTabId }, reasonPrefix);
    const appId = toNonEmptyString(tokens.appId)?.toUpperCase();
    if (appId) {
      return {
        tabId: resolvedTabId,
        appId,
        appRoot: `https://api.slack.com/apps/${encodeURIComponent(appId)}`,
      };
    }
  }

  const directoryNav = await browserCall(
    'navigate',
    {
      ...toTargetArgs({ tabId: resolvedTabId }),
      ...(resolvedTabId === undefined ? { openInNewTab: true } : {}),
      openInBackground: true,
      background: true,
      active: false,
      url: 'https://api.slack.com/apps',
    },
    `${reasonPrefix}: open Slack app directory`,
    30_000
  );
  resolvedTabId = toTabId(directoryNav?.tabId) ?? resolvedTabId;
  await sleep(1200);

  const appPickResult = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs({ tabId: resolvedTabId }),
      code: `(() => {
        const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
        const normalizeLower = value => normalize(value).toLowerCase();
        const desired = ${JSON.stringify(requestedAppName || '')};
        const links = Array.from(document.querySelectorAll('a[href]'));
        const url = String(location.href || '');
        const title = normalize(document.title || '');
        const bodyText = normalize(document.body?.innerText || '');
        const loginRequired =
          /slack/i.test(\`\${title} \${bodyText.slice(0, 400)}\`) &&
          /(sign in|log in|login|authenticate|continue to slack)/i.test(
            \`\${title} \${bodyText.slice(0, 400)}\`
          );
        const extractAppId = value => {
          const match = String(value || '')
            .toUpperCase()
            .match(/A(?=[A-Z0-9]{8,}\\b)(?=[A-Z0-9]*\\d)[A-Z0-9]{8,}/);
          return match ? String(match[0]) : '';
        };
        const candidates = links
          .map(link => ({
            href: String((link instanceof HTMLAnchorElement ? link.href : link.getAttribute('href')) || ''),
            label: normalize(link.textContent || ''),
            appId: extractAppId(link instanceof HTMLAnchorElement ? link.href : link.getAttribute('href')),
          }))
          .filter(entry => entry.appId && /\\/apps\\//i.test(entry.href));

        let selected = null;
        if (desired) {
          selected = candidates.find(entry => normalizeLower(entry.label).includes(desired)) || null;
        }
        if (!selected && candidates.length > 0) {
          selected = candidates[0];
        }

        const currentPathMatch = String(location.pathname || '').match(/\\/apps\\/(A[A-Z0-9]+)/i);
        const currentPathAppId = currentPathMatch ? String(currentPathMatch[1] || '').toUpperCase() : undefined;
        const bodyAppIdHints = Array.from(
          new Set(
            (
              String(document.body?.innerText || '')
                .toUpperCase()
                .match(/A(?=[A-Z0-9]{8,}\\b)(?=[A-Z0-9]*\\d)[A-Z0-9]{8,}/g) || []
            ).slice(0, 20)
          )
        ).slice(0, 8);
        const html = String(document.documentElement?.innerHTML || '').toUpperCase();
        const htmlPathHints = Array.from(
          new Set(
            (html.match(/\\/APPS\\/(A(?=[A-Z0-9]{8,}\\b)(?=[A-Z0-9]*\\d)[A-Z0-9]{8,})/g) || [])
              .map(value => {
                const match = value.match(/\\/APPS\\/(A[A-Z0-9]+)/);
                return match ? String(match[1]) : '';
              })
              .filter(Boolean)
              .slice(0, 20)
          )
        ).slice(0, 8);
        const htmlQueryHints = Array.from(
          new Set(
            (html.match(/[?&]ID=(A(?=[A-Z0-9]{8,}\\b)(?=[A-Z0-9]*\\d)[A-Z0-9]{8,})/g) || [])
              .map(value => {
                const match = value.match(/[?&]ID=(A[A-Z0-9]+)/);
                return match ? String(match[1]) : '';
              })
              .filter(Boolean)
              .slice(0, 20)
          )
        ).slice(0, 8);

        return {
          url,
          title,
          loginRequired,
          currentPathAppId,
          bodyAppIdHints,
          htmlPathHints,
          htmlQueryHints,
          selectedUrl: selected?.href || undefined,
          selectedLabel: selected?.label || undefined,
          selectedAppId: selected?.appId || undefined,
          candidateCount: candidates.length,
          candidatesPreview: candidates.slice(0, 5),
        };
      })()`,
      timeout: 12_000,
    },
    `${reasonPrefix}: locate Slack app link`,
    20_000
  ).catch(() => ({}));

  const appPickPayload = parsePayload(appPickResult);
  const payloadRecord =
    appPickPayload && typeof appPickPayload === 'object' && !Array.isArray(appPickPayload)
      ? (appPickPayload as Record<string, unknown>)
      : null;
  const selectedUrl = payloadRecord ? normalizeSlackUrl(payloadRecord.selectedUrl) : undefined;
  const selectedAppId = payloadRecord
    ? normalizeSlackAppId(payloadRecord.selectedAppId)
    : undefined;
  const currentPathAppId = payloadRecord
    ? normalizeSlackAppId(payloadRecord.currentPathAppId)
    : undefined;
  const bodyAppIdHints = payloadRecord?.bodyAppIdHints;
  const htmlPathHints = payloadRecord?.htmlPathHints;
  const htmlQueryHints = payloadRecord?.htmlQueryHints;
  const hintedAppIds = Array.isArray(bodyAppIdHints)
    ? bodyAppIdHints
        .map(entry => normalizeSlackAppId(entry))
        .filter((entry): entry is string => typeof entry === 'string')
        .slice(0, 5)
    : [];
  const hintedHtmlPathAppIds = Array.isArray(htmlPathHints)
    ? htmlPathHints
        .map(entry => normalizeSlackAppId(entry))
        .filter((entry): entry is string => typeof entry === 'string')
        .slice(0, 5)
    : [];
  const hintedHtmlQueryAppIds = Array.isArray(htmlQueryHints)
    ? htmlQueryHints
        .map(entry => normalizeSlackAppId(entry))
        .filter((entry): entry is string => typeof entry === 'string')
        .slice(0, 5)
    : [];

  if (selectedAppId) {
    return {
      tabId: resolvedTabId,
      appId: selectedAppId,
      appRoot: `https://api.slack.com/apps/${encodeURIComponent(selectedAppId)}`,
    };
  }

  if (selectedUrl) {
    const appMatch = selectedUrl.match(/\/apps\/(A[A-Z0-9]+)/i);
    if (appMatch?.[1]) {
      const appId = String(appMatch[1]).toUpperCase();
      return {
        tabId: resolvedTabId,
        appId,
        appRoot: `https://api.slack.com/apps/${encodeURIComponent(appId)}`,
      };
    }
  }

  if (currentPathAppId) {
    return {
      tabId: resolvedTabId,
      appId: currentPathAppId,
      appRoot: `https://api.slack.com/apps/${encodeURIComponent(currentPathAppId)}`,
    };
  }

  const hintedUnique = Array.from(
    new Set([...hintedAppIds, ...hintedHtmlPathAppIds, ...hintedHtmlQueryAppIds])
  );
  if (hintedUnique.length === 1 && hintedUnique[0]) {
    return {
      tabId: resolvedTabId,
      appId: hintedUnique[0],
      appRoot: `https://api.slack.com/apps/${encodeURIComponent(hintedUnique[0])}`,
    };
  }

  const tabFallback = await resolveSlackAppFromOpenTabs(reasonPrefix, requestedAppName);
  if (tabFallback.appId && tabFallback.appRoot) {
    return {
      tabId: tabFallback.tabId ?? resolvedTabId,
      appId: tabFallback.appId,
      appRoot: tabFallback.appRoot,
      diagnostics: {
        ...(payloadRecord ?? {}),
        ...(tabFallback.diagnostics ?? {}),
      },
    };
  }

  return {
    tabId: resolvedTabId,
    diagnostics: {
      ...(payloadRecord ?? {}),
      ...(tabFallback.diagnostics ?? {}),
    },
  };
};

const ensureSlackTriggerTaskConfigured = async (
  taskName: string,
  taskDescription: string,
  agentId: string,
  messageTemplate: string,
  appToken: string,
  botToken: string,
  reasonPrefix: string
): Promise<Record<string, unknown>> => {
  const listPayload = parsePayload(
    await taskCall(
      'list',
      { search: taskName },
      `${reasonPrefix}: list existing tasks for Slack trigger setup`
    )
  );

  const tasks =
    listPayload && typeof listPayload === 'object' && Array.isArray((listPayload as any).tasks)
      ? ((listPayload as any).tasks as Array<Record<string, unknown>>)
      : [];
  const existingTask = tasks.find(task => {
    const name = toNonEmptyString(task?.name);
    return name ? name.toLowerCase() === taskName.toLowerCase() : false;
  });

  const taskConfig = {
    name: taskName,
    description: taskDescription,
    status: 'active',
    categories: ['slack', 'socket-mode', 'auto-setup'],
    trigger: [{ type: 'webhook', eventType: 'slack.message_received' }],
    sequence: {
      tool: {
        id: 'slack-lucas-chat',
        type: 'call-tool',
        label: 'Route Slack message to Lucas',
        description: 'Send the inbound Slack message to Lucas in autopilot mode.',
        config: {
          toolId: 'p1_chat',
          agentId: agentId || 'root-agent',
          arguments: {
            action: 'send_message',
            agent_id: agentId || 'root-agent',
            message: messageTemplate,
            enable_autopilot: true,
            await_final_message: true,
            focus: false,
          },
          metadata: {
            taskExecution: {
              openWindowedChat: false,
              autoApproveTools: true,
            },
          },
        },
      },
    },
  };

  const taskWritePayload = parsePayload(
    existingTask?.id
      ? await taskCall(
          'update',
          {
            taskId: existingTask.id,
            ...taskConfig,
          },
          `${reasonPrefix}: update Slack trigger task`
        )
      : await taskCall('create', taskConfig, `${reasonPrefix}: create Slack trigger task`)
  );

  const updatedTask =
    taskWritePayload && typeof taskWritePayload === 'object'
      ? ((taskWritePayload as any).task as Record<string, unknown> | undefined)
      : undefined;

  const taskId = toNonEmptyString(updatedTask?.id) || toNonEmptyString(existingTask?.id);
  if (!taskId) {
    throw new Error('Failed to create or update Slack trigger task.');
  }

  const socketEnablePayload = parsePayload(
    await taskCall(
      'enable',
      {
        mode: 'slack_socket_mode',
        slackSocketModeEnabled: true,
        slackAppToken: appToken,
        slackBotToken: botToken,
      },
      `${reasonPrefix}: configure Slack Socket Mode credentials`
    )
  );

  const configPayload = parsePayload(
    await taskCall('get_config', {}, `${reasonPrefix}: fetch task webhook/socket configuration`)
  );

  return {
    taskId,
    taskName,
    taskAction: existingTask?.id ? 'updated' : 'created',
    slackSocketMode:
      (socketEnablePayload as Record<string, unknown> | undefined)?.slackSocketMode ??
      (configPayload as Record<string, unknown> | undefined)?.slackSocketMode,
    webhookEnabled:
      (configPayload as Record<string, unknown> | undefined)?.enabled === true ? true : false,
  };
};

const runSetupSocketModeTriggerAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:setup_slack_trigger`;
  const taskName =
    toNonEmptyString(context.input.taskName) || 'Slack Lucas E2E (Socket Mode Auto Setup)';
  const taskDescription =
    toNonEmptyString(context.input.taskDescription) ||
    'Auto-configured Socket Mode trigger for inbound Slack messages routed to Lucas.';
  const agentId = toNonEmptyString(context.input.agentId) || 'root-agent';
  const messageTemplate =
    toNonEmptyString(context.input.messageTemplate) ||
    'Handle this Slack request from the user: {{results.webhook.payload.event.text}}';
  const configToken =
    normalizeSlackConfigToken(context.input.slackConfigToken) ??
    normalizeSlackConfigToken(process.env.AGLIT_SLACK_CONFIG_TOKEN);
  const createAppRequested = toBoolean(context.input.slackCreateAppIfMissing);
  const createAppIfMissing =
    createAppRequested === true || (createAppRequested !== false && Boolean(configToken));
  const newAppName =
    toNonEmptyString(context.input.slackNewAppName) ||
    `Aglit Socket Mode ${new Date().toISOString().slice(0, 10)}`;
  const manifestOverrideRaw = context.input.slackAppManifest;
  const manifestOverride = (() => {
    if (
      manifestOverrideRaw &&
      typeof manifestOverrideRaw === 'object' &&
      !Array.isArray(manifestOverrideRaw)
    ) {
      return manifestOverrideRaw as Record<string, unknown>;
    }
    const manifestText = toNonEmptyString(manifestOverrideRaw);
    if (!manifestText) return undefined;
    return parseJsonSafe(manifestText) ?? undefined;
  })();

  const initialTarget = {
    tabId: toTabId(context.input.tabId),
  };

  const initialResolvedApp = await resolveSlackAppRoot(context, initialTarget, reasonPrefix);
  const resolvedTarget = { tabId: initialResolvedApp.tabId };
  let resolvedApp = initialResolvedApp;
  let appCreation: Record<string, unknown> | null = null;

  if (!resolvedApp.appRoot && createAppIfMissing && configToken) {
    const created = await createSlackAppViaManifestApi({
      configToken,
      appName: newAppName,
      manifestOverride,
      reasonPrefix,
    });
    appCreation = {
      attempted: true,
      success: created.success,
      ...(created.appId ? { appId: created.appId } : {}),
      ...(created.appUrl ? { appUrl: created.appUrl } : {}),
      ...(created.error ? { error: created.error } : {}),
      ...(created.diagnostics ? { diagnostics: created.diagnostics } : {}),
    };

    if (created.success && created.appId && created.appRoot) {
      resolvedApp = {
        tabId: resolvedTarget.tabId,
        appId: created.appId,
        appRoot: created.appRoot,
        diagnostics: {
          ...(resolvedApp.diagnostics && typeof resolvedApp.diagnostics === 'object'
            ? (resolvedApp.diagnostics as Record<string, unknown>)
            : {}),
          appCreation,
        },
      };
      if (created.appUrl) {
        const navResult = await browserCall(
          'navigate',
          {
            ...toTargetArgs(resolvedTarget),
            ...(resolvedTarget.tabId === undefined ? { openInNewTab: true } : {}),
            openInBackground: true,
            background: true,
            active: false,
            url: created.appUrl,
          },
          `${reasonPrefix}: open created Slack app`,
          30_000
        ).catch(() => ({}));
        resolvedTarget.tabId = toTabId((navResult as any)?.tabId) ?? resolvedTarget.tabId;
      }
    }
  }

  if (!resolvedApp.appRoot) {
    const diagnostics =
      resolvedApp.diagnostics && typeof resolvedApp.diagnostics === 'object'
        ? (resolvedApp.diagnostics as Record<string, unknown>)
        : {};
    const loginRequired = diagnostics?.loginRequired === true;
    const creationFailed =
      appCreation?.attempted === true && appCreation?.success !== true ? true : false;
    return {
      success: false,
      action: 'setup_slack_trigger',
      ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
      needsUserAction: true,
      reason: creationFailed
        ? 'slack_app_create_failed'
        : loginRequired
          ? 'slack_login_required'
          : 'slack_app_not_found',
      ...(toNonEmptyString(diagnostics?.url) ? { url: String(diagnostics?.url) } : {}),
      ...(toNonEmptyString(diagnostics?.title) ? { title: String(diagnostics?.title) } : {}),
      error: creationFailed
        ? `Slack app creation failed. ${toNonEmptyString(appCreation?.error) || 'Provide a valid slackConfigToken (xoxe...) and retry.'}`
        : loginRequired
          ? 'Slack authentication appears to be required before app lookup. Sign in to api.slack.com, then retry setup.'
          : 'Could not resolve a Slack app configuration page. Provide slackAppId/slackAppUrl or ensure api.slack.com/apps is accessible.',
      ...(Object.keys(diagnostics).length > 0 || appCreation
        ? {
            data: {
              appDiscovery: {
                candidateCount: diagnostics.candidateCount,
                selectedLabel: diagnostics.selectedLabel,
                selectedUrl: diagnostics.selectedUrl,
                currentPathAppId: diagnostics.currentPathAppId,
                bodyAppIdHints: diagnostics.bodyAppIdHints,
                htmlPathHints: diagnostics.htmlPathHints,
                htmlQueryHints: diagnostics.htmlQueryHints,
                tabFallbackCandidates: diagnostics.tabFallbackCandidates,
                tabFallbackMatches: diagnostics.tabFallbackMatches,
                selectedTabFallbackAppId: diagnostics.selectedTabFallbackAppId,
                selectedTabFallbackUrl: diagnostics.selectedTabFallbackUrl,
                browserSessionFallbackCandidates: diagnostics.browserSessionFallbackCandidates,
                browserSessionFallbackMatches: diagnostics.browserSessionFallbackMatches,
                selectedBrowserSessionFallbackAppId:
                  diagnostics.selectedBrowserSessionFallbackAppId,
                selectedBrowserSessionFallbackUrl: diagnostics.selectedBrowserSessionFallbackUrl,
              },
              ...(appCreation ? { appCreation } : {}),
              createAppIfMissing,
              hasConfigToken: Boolean(configToken),
            },
          }
        : {}),
    };
  }

  let appToken: string | undefined;
  let botToken: string | undefined;
  let activeUrl: string | undefined;
  let activeTitle: string | undefined;

  const tokenPages = [`${resolvedApp.appRoot}/oauth`, `${resolvedApp.appRoot}/general`];
  for (const pageUrl of tokenPages) {
    const navResult = await browserCall(
      'navigate',
      {
        ...toTargetArgs(resolvedTarget),
        ...(resolvedTarget.tabId === undefined ? { openInNewTab: true } : {}),
        openInBackground: true,
        background: true,
        active: false,
        url: pageUrl,
      },
      `${reasonPrefix}: open token page`,
      35_000
    );
    resolvedTarget.tabId = toTabId(navResult?.tabId) ?? resolvedTarget.tabId;
    await sleep(1200);
    await clickTokenRevealControls(resolvedTarget, reasonPrefix);
    await sleep(400);
    const tokenPayload = await readSlackTokensFromPage(resolvedTarget, reasonPrefix);
    appToken = appToken || toNonEmptyString(tokenPayload.appToken) || undefined;
    botToken = botToken || toNonEmptyString(tokenPayload.botToken) || undefined;
    activeUrl = toNonEmptyString(tokenPayload.url) || activeUrl;
    activeTitle = toNonEmptyString(tokenPayload.title) || activeTitle;
    if (appToken && botToken) {
      break;
    }
  }

  if (!appToken || !botToken) {
    return {
      success: false,
      action: 'setup_slack_trigger',
      ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
      appId: resolvedApp.appId,
      url: activeUrl,
      title: activeTitle,
      needsUserAction: true,
      reason: 'slack_tokens_not_found',
      error:
        'Could not automatically extract both Slack tokens. Open the app OAuth/General pages in api.slack.com, reveal tokens, then retry.',
      data: {
        hasAppToken: Boolean(appToken),
        hasBotToken: Boolean(botToken),
      },
    };
  }

  const setup = await ensureSlackTriggerTaskConfigured(
    taskName,
    taskDescription,
    agentId,
    messageTemplate,
    appToken,
    botToken,
    reasonPrefix
  );

  return {
    success: true,
    action: 'setup_slack_trigger',
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedApp.appId,
    url: activeUrl,
    title: activeTitle,
    data: {
      ...setup,
      ...(appCreation ? { appCreation } : {}),
      hasAppToken: true,
      hasBotToken: true,
      appTokenMasked: maskToken(appToken),
      botTokenMasked: maskToken(botToken),
    },
  };
};

const runApplicationCreateAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:application_create`;
  const configToken =
    normalizeSlackConfigToken(context.input.slackConfigToken) ??
    normalizeSlackConfigToken(process.env.AGLIT_SLACK_CONFIG_TOKEN);
  const appName =
    toNonEmptyString(context.input.slackNewAppName) ||
    `Aglit Socket Mode ${new Date().toISOString().slice(0, 10)}`;
  const manifestOverrideRaw = context.input.slackAppManifest;
  const manifestOverride = (() => {
    if (
      manifestOverrideRaw &&
      typeof manifestOverrideRaw === 'object' &&
      !Array.isArray(manifestOverrideRaw)
    ) {
      return manifestOverrideRaw as Record<string, unknown>;
    }
    const manifestText = toNonEmptyString(manifestOverrideRaw);
    if (!manifestText) return undefined;
    return parseJsonSafe(manifestText) ?? undefined;
  })();

  if (!configToken) {
    return {
      success: false,
      action: 'application_create',
      needsUserAction: true,
      reason: 'slack_config_token_missing',
      error:
        'Slack app creation requires a configuration token. Provide slackConfigToken (xoxe...) or set AGLIT_SLACK_CONFIG_TOKEN.',
    };
  }

  const created = await createSlackAppViaManifestApi({
    configToken,
    appName,
    manifestOverride,
    reasonPrefix,
  });

  const appCreation: Record<string, unknown> = {
    attempted: true,
    success: created.success,
    ...(created.appId ? { appId: created.appId } : {}),
    ...(created.appUrl ? { appUrl: created.appUrl } : {}),
    ...(created.error ? { error: created.error } : {}),
    ...(created.diagnostics ? { diagnostics: created.diagnostics } : {}),
  };

  if (!created.success || !created.appId || !created.appRoot) {
    return {
      success: false,
      action: 'application_create',
      needsUserAction: true,
      reason: 'slack_app_create_failed',
      error: `Slack app creation failed. ${created.error || 'Unknown error.'}`,
      data: {
        appCreation,
      },
    };
  }

  const openCreatedAppRequested = toBoolean(context.input.openCreatedApp);
  const openCreatedApp = openCreatedAppRequested !== false;
  const target = { tabId: toTabId(context.input.tabId) };
  let resolvedTabId = target.tabId;
  let activeUrl: string | undefined = created.appUrl ?? created.appRoot;
  let activeTitle: string | undefined;

  if (openCreatedApp && activeUrl) {
    const navResult = await browserCall(
      'navigate',
      {
        ...toTargetArgs(target),
        ...(target.tabId === undefined ? { openInNewTab: true } : {}),
        openInBackground: true,
        background: true,
        active: false,
        url: activeUrl,
      },
      `${reasonPrefix}: open created Slack app`,
      30_000
    ).catch(() => ({}));
    resolvedTabId = toTabId(navResult?.tabId) ?? resolvedTabId;
    const pageInfo = await readPageInfo({ tabId: resolvedTabId }, reasonPrefix).catch(
      () => ({}) as Record<string, unknown>
    );
    activeUrl = toNonEmptyString(pageInfo?.url) || activeUrl;
    activeTitle = toNonEmptyString(pageInfo?.title) || activeTitle;
  }

  return {
    success: true,
    action: 'application_create',
    appId: created.appId,
    ...(activeUrl ? { url: activeUrl } : {}),
    ...(activeTitle ? { title: activeTitle } : {}),
    ...(resolvedTabId !== undefined ? { tabId: String(resolvedTabId) } : {}),
    data: {
      appCreation,
      openCreatedApp,
    },
  };
};

const runSocketModeDiscoverFieldsAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:discover_slack_credentials`;
  const configToken =
    normalizeSlackConfigToken(context.input.slackConfigToken) ??
    normalizeSlackConfigToken(process.env.AGLIT_SLACK_CONFIG_TOKEN);
  const createAppRequested = toBoolean(context.input.slackCreateAppIfMissing);
  const createAppIfMissing =
    createAppRequested === true || (createAppRequested !== false && Boolean(configToken));
  const newAppName =
    toNonEmptyString(context.input.slackNewAppName) ||
    `Aglit Socket Mode ${new Date().toISOString().slice(0, 10)}`;
  const manifestOverrideRaw = context.input.slackAppManifest;
  const manifestOverride = (() => {
    if (
      manifestOverrideRaw &&
      typeof manifestOverrideRaw === 'object' &&
      !Array.isArray(manifestOverrideRaw)
    ) {
      return manifestOverrideRaw as Record<string, unknown>;
    }
    const manifestText = toNonEmptyString(manifestOverrideRaw);
    if (!manifestText) return undefined;
    return parseJsonSafe(manifestText) ?? undefined;
  })();

  const initialTarget = {
    tabId: toTabId(context.input.tabId),
  };

  const initialResolvedApp = await resolveSlackAppRoot(context, initialTarget, reasonPrefix);
  const resolvedTarget = { tabId: initialResolvedApp.tabId };
  let resolvedApp = initialResolvedApp;
  let appCreation: Record<string, unknown> | null = null;

  if (!resolvedApp.appRoot && createAppIfMissing && configToken) {
    const created = await createSlackAppViaManifestApi({
      configToken,
      appName: newAppName,
      manifestOverride,
      reasonPrefix,
    });
    appCreation = {
      attempted: true,
      success: created.success,
      ...(created.appId ? { appId: created.appId } : {}),
      ...(created.appUrl ? { appUrl: created.appUrl } : {}),
      ...(created.error ? { error: created.error } : {}),
      ...(created.diagnostics ? { diagnostics: created.diagnostics } : {}),
    };

    if (created.success && created.appId && created.appRoot) {
      resolvedApp = {
        tabId: resolvedTarget.tabId,
        appId: created.appId,
        appRoot: created.appRoot,
        diagnostics: {
          ...(resolvedApp.diagnostics && typeof resolvedApp.diagnostics === 'object'
            ? (resolvedApp.diagnostics as Record<string, unknown>)
            : {}),
          appCreation,
        },
      };
      if (created.appUrl) {
        const navResult = await browserCall(
          'navigate',
          {
            ...toTargetArgs(resolvedTarget),
            ...(resolvedTarget.tabId === undefined ? { openInNewTab: true } : {}),
            openInBackground: true,
            background: true,
            active: false,
            url: created.appUrl,
          },
          `${reasonPrefix}: open created Slack app`,
          30_000
        ).catch(() => ({}));
        resolvedTarget.tabId = toTabId((navResult as any)?.tabId) ?? resolvedTarget.tabId;
      }
    }
  }

  if (!resolvedApp.appRoot) {
    const diagnostics =
      resolvedApp.diagnostics && typeof resolvedApp.diagnostics === 'object'
        ? (resolvedApp.diagnostics as Record<string, unknown>)
        : {};
    const loginRequired = diagnostics?.loginRequired === true;
    const creationFailed =
      appCreation?.attempted === true && appCreation?.success !== true ? true : false;
    return {
      success: false,
      action: 'discover_slack_credentials',
      ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
      needsUserAction: true,
      reason: creationFailed
        ? 'slack_app_create_failed'
        : loginRequired
          ? 'slack_login_required'
          : 'slack_app_not_found',
      ...(toNonEmptyString(diagnostics?.url) ? { url: String(diagnostics?.url) } : {}),
      ...(toNonEmptyString(diagnostics?.title) ? { title: String(diagnostics?.title) } : {}),
      error: creationFailed
        ? `Slack app creation failed. ${toNonEmptyString(appCreation?.error) || 'Provide a valid slackConfigToken (xoxe...) and retry.'}`
        : loginRequired
          ? 'Slack authentication appears to be required before app lookup. Sign in to api.slack.com, then retry setup.'
          : 'Could not resolve a Slack app configuration page. Provide slackAppId/slackAppUrl or ensure api.slack.com/apps is accessible.',
      ...(Object.keys(diagnostics).length > 0 || appCreation
        ? {
            data: {
              appDiscovery: {
                candidateCount: diagnostics.candidateCount,
                selectedLabel: diagnostics.selectedLabel,
                selectedUrl: diagnostics.selectedUrl,
                currentPathAppId: diagnostics.currentPathAppId,
                bodyAppIdHints: diagnostics.bodyAppIdHints,
                htmlPathHints: diagnostics.htmlPathHints,
                htmlQueryHints: diagnostics.htmlQueryHints,
                tabFallbackCandidates: diagnostics.tabFallbackCandidates,
                tabFallbackMatches: diagnostics.tabFallbackMatches,
                selectedTabFallbackAppId: diagnostics.selectedTabFallbackAppId,
                selectedTabFallbackUrl: diagnostics.selectedTabFallbackUrl,
                browserSessionFallbackCandidates: diagnostics.browserSessionFallbackCandidates,
                browserSessionFallbackMatches: diagnostics.browserSessionFallbackMatches,
                selectedBrowserSessionFallbackAppId:
                  diagnostics.selectedBrowserSessionFallbackAppId,
                selectedBrowserSessionFallbackUrl: diagnostics.selectedBrowserSessionFallbackUrl,
              },
              ...(appCreation ? { appCreation } : {}),
              createAppIfMissing,
              hasConfigToken: Boolean(configToken),
            },
          }
        : {}),
    };
  }

  let appToken: string | undefined;
  let botToken: string | undefined;
  let activeUrl: string | undefined;
  let activeTitle: string | undefined;

  const tokenPages = [`${resolvedApp.appRoot}/oauth`, `${resolvedApp.appRoot}/general`];
  for (const pageUrl of tokenPages) {
    const navResult = await browserCall(
      'navigate',
      {
        ...toTargetArgs(resolvedTarget),
        ...(resolvedTarget.tabId === undefined ? { openInNewTab: true } : {}),
        openInBackground: true,
        background: true,
        active: false,
        url: pageUrl,
      },
      `${reasonPrefix}: open token page`,
      35_000
    );
    resolvedTarget.tabId = toTabId(navResult?.tabId) ?? resolvedTarget.tabId;
    await sleep(1200);
    await clickTokenRevealControls(resolvedTarget, reasonPrefix);
    await sleep(400);
    const tokenPayload = await readSlackTokensFromPage(resolvedTarget, reasonPrefix);
    appToken = appToken || toNonEmptyString(tokenPayload.appToken) || undefined;
    botToken = botToken || toNonEmptyString(tokenPayload.botToken) || undefined;
    activeUrl = toNonEmptyString(tokenPayload.url) || activeUrl;
    activeTitle = toNonEmptyString(tokenPayload.title) || activeTitle;
    if (appToken && botToken) {
      break;
    }
  }

  const hasAppToken = Boolean(appToken);
  const hasBotToken = Boolean(botToken);
  if (!hasAppToken || !hasBotToken) {
    return {
      success: false,
      action: 'discover_slack_credentials',
      ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
      appId: resolvedApp.appId,
      url: activeUrl,
      title: activeTitle,
      needsUserAction: true,
      reason: 'slack_tokens_not_found',
      error:
        'Could not automatically extract both Slack tokens. Open the app OAuth/General pages in api.slack.com, reveal tokens, then retry.',
      data: {
        appRoot: resolvedApp.appRoot,
        ...(appCreation ? { appCreation } : {}),
        hasAppToken,
        hasBotToken,
        appTokenMasked: maskToken(appToken),
        botTokenMasked: maskToken(botToken),
      },
    };
  }

  return {
    success: true,
    action: 'discover_slack_credentials',
    ...(resolvedTarget.tabId !== undefined ? { tabId: String(resolvedTarget.tabId) } : {}),
    appId: resolvedApp.appId,
    url: activeUrl,
    title: activeTitle,
    data: {
      appRoot: resolvedApp.appRoot,
      ...(appCreation ? { appCreation } : {}),
      hasAppToken: true,
      hasBotToken: true,
      appTokenMasked: maskToken(appToken),
      botTokenMasked: maskToken(botToken),
    },
  };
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

  if (
    action === 'setup_slack_trigger' ||
    action === 'configure_socket_mode' ||
    action === 'setup_socket_mode_trigger'
  ) {
    return runSetupSocketModeTriggerAction(context);
  }
  if (action === 'application_create') {
    return runApplicationCreateAction(context);
  }
  if (
    action === 'discover_slack_credentials' ||
    action === 'discover_socket_mode' ||
    action === 'socket_mode_discover_fields'
  ) {
    return runSocketModeDiscoverFieldsAction(context);
  }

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
      navigationError =
        error instanceof Error ? error.message : String(error || 'navigation_failed');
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

    const mode =
      action === 'search_threads'
        ? 'threads'
        : action === 'search_private_groups'
          ? 'private'
          : 'all';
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
  } else if (
    action === 'search' ||
    action === 'search_threads' ||
    action === 'search_private_groups'
  ) {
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
    ...(navigationError
      ? { debugHint: `navigate_failed_fallback_to_existing_tab: ${navigationError}` }
      : {}),
    ...(readiness && readiness.ready !== true
      ? { debugHint: `slack_page_not_ready_before_${action}` }
      : {}),
  };

  if (action === 'get_messages') {
    const messagesPayload = await collectVisibleMessages(resolvedTarget, maxResults, reasonPrefix);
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

    const sendPayload = await setComposerMessage(resolvedTarget, messageText, dryRun, reasonPrefix);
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
      ...(verified
        ? {}
        : { error: 'Message send was attempted but not verified in visible messages.' }),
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
    const mode =
      action === 'search_threads'
        ? 'threads'
        : action === 'search_private_groups'
          ? 'private'
          : 'all';
    const searchPayload = await collectSearchResults(
      resolvedTarget,
      maxResults,
      mode,
      reasonPrefix
    );
    return {
      ...output,
      data: {
        query: queryUsed,
        mode,
        workspaceId:
          toNonEmptyString(searchContext?.workspaceId) ||
          toNonEmptyString(context.input.workspaceId),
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
