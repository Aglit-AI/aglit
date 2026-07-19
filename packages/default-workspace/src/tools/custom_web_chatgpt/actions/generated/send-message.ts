import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { resolveSuppliedText } from '../../../web-sdk/supplied-text';
import { resolveChatgptDownloadCandidates } from '../../download-url';
import { assistantTextLooksInProgress } from '../../status-heuristics';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'chatgpt';
const BASE_URL = 'https://chatgpt.com/';
const COMPOSER_SELECTORS = [
  '#prompt-textarea',
  'textarea#prompt-textarea',
  'div[contenteditable="true"][role="textbox"]',
  'form textarea',
  'main form [contenteditable="true"][role="textbox"]',
];
const FILE_SELECTORS = [
  'main form input[type="file"]',
  'form input[type="file"]',
  'input[type="file"]',
];
const UPLOAD_TRIGGER_SELECTORS = [
  'button[aria-label*="upload" i]',
  'button[aria-label*="attach" i]',
  '[role="button"][aria-label*="upload" i]',
  '[role="button"][aria-label*="attach" i]',
  '[role="menuitem"][aria-label*="upload" i]',
  '[role="menuitem"][aria-label*="attach" i]',
  'button[title*="upload" i]',
  'button[title*="attach" i]',
];
const DEFAULT_RESULT_WAIT_MS = 180_000;
const DEFAULT_SETTLE_WAIT_MS = 20_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
const DOWNLOAD_POLL_INTERVAL_MS = 1_000;
const CHATGPT_LOGGED_OUT_PATTERNS = [
  /\byou(?:'|’)ll need to be logged in to chatgpt\b/i,
  /\byou need to be logged in to chatgpt\b/i,
  /by messaging chatgpt, an ai chatbot, you agree to our terms/i,
];

type Target = { tabId?: string | number; windowId?: string };
type ImageCandidate = {
  src: string;
  href?: string;
  width?: number;
  height?: number;
};
type AssistantResponseCandidate = {
  response?: unknown;
  responseSettled?: unknown;
};

type CompletedAssistantTextOptions = {
  requireSettled?: boolean;
};

type ComposerVisibilityState = {
  ready: boolean;
  requiresLogin: boolean;
  indeterminate: boolean;
};

export const resolveCompletedAssistantText = (
  candidate: AssistantResponseCandidate,
  options: CompletedAssistantTextOptions = {}
): string => {
  const text = typeof candidate.response === 'string' ? candidate.response.trim() : '';
  if (!text) {
    return '';
  }
  if (options.requireSettled && candidate.responseSettled !== true) {
    return '';
  }
  return text;
};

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

const matchesChatGptHost = (value: unknown): boolean => {
  const text = toNonEmptyString(value);
  if (!text) return false;
  try {
    const host = new URL(text).hostname.toLowerCase();
    return host.includes('chatgpt.com') || host.includes('chat.openai.com');
  } catch {
    return false;
  }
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

export const pickChatGptTabId = (
  tabs: Array<Record<string, unknown>>,
  fallback?: string | number
): string | number | undefined => {
  const exact = tabs.find(entry => {
    const entryTabId = toTabId(entry.tabId ?? entry.id);
    return (
      fallback !== undefined && entryTabId !== undefined && String(entryTabId) === String(fallback)
    );
  });
  if (exact && matchesChatGptHost(exact.url)) {
    return toTabId(exact.tabId ?? exact.id);
  }

  const activeHostMatch = tabs.find(
    entry => (entry.active === true || entry.isActive === true) && matchesChatGptHost(entry.url)
  );
  if (activeHostMatch) {
    return toTabId(activeHostMatch.tabId ?? activeHostMatch.id);
  }

  const firstHostMatch = tabs.find(entry => matchesChatGptHost(entry.url));
  return firstHostMatch ? toTabId(firstHostMatch.tabId ?? firstHostMatch.id) : undefined;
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

const recoverChatGptTarget = async (target: Target, reasonPrefix: string): Promise<Target> => {
  const payload = await browserCall(
    'list_tabs',
    {
      ...toTargetArgs(target),
      includeAllWindows: true,
    },
    `${reasonPrefix}: recover chatgpt tab`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  const tabs = Array.isArray(result.tabs)
    ? result.tabs.filter((entry): entry is Record<string, unknown> =>
        Boolean(entry && typeof entry === 'object')
      )
    : [];
  const recoveredTabId = pickChatGptTabId(tabs, target.tabId);
  if (recoveredTabId === undefined) {
    return target;
  }
  const recoveredTab = tabs.find(entry => {
    const entryTabId = toTabId(entry.tabId ?? entry.id);
    return entryTabId !== undefined && String(entryTabId) === String(recoveredTabId);
  });
  return {
    tabId: recoveredTabId,
    windowId: toWindowId(recoveredTab?.windowId ?? recoveredTab?.window) ?? target.windowId,
  };
};

const parsePrompt = (input: Record<string, unknown>): string =>
  resolveSuppliedText(input, 'prompt', 'message');

const assistantTextShowsAuthBlock = (value: string): boolean =>
  CHATGPT_LOGGED_OUT_PATTERNS.some(pattern => pattern.test(value));

const getAttachmentCandidate = (entry: unknown): unknown => {
  if (!entry || typeof entry !== 'object') return entry;
  const record = entry as Record<string, unknown>;
  return (
    record.url ??
    record.path ??
    record.filePath ??
    record.file_path ??
    record.sessionAssetUri ??
    record.src ??
    null
  );
};

const parseFileAssetPaths = (input: Record<string, unknown>): string[] => {
  const aliases = [
    'fileAssetPaths',
    'fileAssetPath',
    'filePath',
    'startImageFilePath',
    'startImagePath',
    'startImage',
    'imagePath',
    'imageFilePath',
    'imageFilePaths',
    'referenceImagePaths',
    'attachments',
  ] as const;
  const out = new Set<string>();
  for (const key of aliases) {
    const value = input[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        const parsed = toNonEmptyString(getAttachmentCandidate(entry));
        if (parsed) out.add(parsed);
      }
      continue;
    }
    const parsed = toNonEmptyString(getAttachmentCandidate(value));
    if (parsed) out.add(parsed);
  }
  return [...out];
};

const resolveChatGptHostState = async (
  target: Target,
  reasonPrefix: string
): Promise<Pick<ComposerVisibilityState, 'requiresLogin' | 'indeterminate'>> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: 'window.location.href',
      timeout: 6_000,
    },
    `${reasonPrefix}: composer url fallback`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  const currentUrl =
    toNonEmptyString(result.url) ||
    toNonEmptyString(result.currentUrl) ||
    toNonEmptyString(result.href) ||
    (typeof payload.returnValue === 'string' ? toNonEmptyString(payload.returnValue) : undefined) ||
    (typeof payload.result === 'string' ? toNonEmptyString(payload.result) : undefined) ||
    '';
  if (!currentUrl) {
    return { requiresLogin: false, indeterminate: true };
  }
  try {
    const parsed = new URL(currentUrl);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('accounts.google.com') || host.includes('auth.openai.com')) {
      return { requiresLogin: true, indeterminate: false };
    }
    if (host.includes('chatgpt.com') || host.includes('chat.openai.com')) {
      return { requiresLogin: false, indeterminate: true };
    }
  } catch {
    return { requiresLogin: false, indeterminate: true };
  }
  return { requiresLogin: false, indeterminate: false };
};

const composerVisible = async (
  target: Target,
  reasonPrefix: string
): Promise<ComposerVisibilityState> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const host = String(location.hostname || '').toLowerCase();
        const isChatHost = host.includes('chatgpt.com') || host.includes('chat.openai.com');
        if (host.includes('accounts.google.com') || host.includes('auth.openai.com') || !isChatHost) {
          return { ok: false, host, reason: 'not_on_chatgpt_app' };
        }
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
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
        const authControls = Array.from(
          document.querySelectorAll('button, a[role="button"], [role="button"], a')
        );
        for (const node of authControls) {
          if (!(node instanceof HTMLElement) || !visible(node)) continue;
          const label = normalize(
            String(node.getAttribute('aria-label') || '') +
              ' ' +
              String(node.getAttribute('title') || '') +
              ' ' +
              String(node.textContent || '')
          );
          if (!label) continue;
          if (/\b(log in|login|sign in|continue with google|continue with email|get started|sign up)\b/.test(label)) {
            return { ok: false, host, reason: 'login_gate_visible', loginLabel: label };
          }
        }
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          if (nodes.some((node) => node instanceof HTMLElement && visible(node))) {
            return { ok: true };
          }
        }
        return { ok: false };
      })()`,
      timeout: 12_000,
    },
    `${reasonPrefix}: composer visible`,
    20_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  if (result.ok === true) {
    return { ready: true, requiresLogin: false, indeterminate: false };
  }
  if (result.reason === 'not_on_chatgpt_app') {
    const host = toNonEmptyString(result.host) || '';
    if (host.includes('accounts.google.com') || host.includes('auth.openai.com')) {
      return { ready: false, requiresLogin: true, indeterminate: false };
    }
  }
  if (result.reason === 'login_gate_visible') {
    return { ready: false, requiresLogin: true, indeterminate: false };
  }
  if (Object.keys(result).length === 0) {
    const fallback = await resolveChatGptHostState(target, reasonPrefix);
    return {
      ready: false,
      requiresLogin: fallback.requiresLogin,
      indeterminate: fallback.indeterminate,
    };
  }
  return { ready: false, requiresLogin: false, indeterminate: false };
};

const openUploadSurface = async (target: Target, reasonPrefix: string): Promise<void> => {
  await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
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
          const anyEl = el;
          if (anyEl && typeof anyEl.disabled === 'boolean' && anyEl.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const clickFirst = (nodes) => {
          for (const node of nodes) {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
            node.click();
            return true;
          }
          return false;
        };

        const selectors = ${JSON.stringify(UPLOAD_TRIGGER_SELECTORS)};
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          if (clickFirst(nodes)) return { clicked: true, via: selector };
        }

        const textTargets = Array.from(
          document.querySelectorAll('button, [role="button"], [role="menuitem"]')
        );
        const matched = textTargets.filter(node => {
          if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return false;
          const label = String(
            node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
          ).toLowerCase();
          if (!label) return false;
          return /\b(upload|attach|file|files|photo|image|computer)\b/.test(label);
        });
        if (clickFirst(matched)) return { clicked: true, via: 'text_match' };

        return { clicked: false };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: open upload surface`,
    10_000
  ).catch(() => ({}) as Record<string, unknown>);
};

const discoverFileInputSelectors = async (
  target: Target,
  reasonPrefix: string
): Promise<string[]> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const esc = (value) => {
          try {
            return CSS.escape(String(value));
          } catch {
            return String(value).replace(/["\\]/g, '\\$&');
          }
        };
        const selectors = [];
        for (const node of Array.from(document.querySelectorAll('input[type="file"]'))) {
          if (!(node instanceof HTMLInputElement)) continue;
          if (node.id) selectors.push('#' + esc(node.id));
          const name = node.getAttribute('name');
          if (name) selectors.push('input[type="file"][name="' + esc(name) + '"]');
          const testId = node.getAttribute('data-testid');
          if (testId) selectors.push('input[type="file"][data-testid="' + esc(testId) + '"]');
          if (node.closest('main')) selectors.push('main input[type="file"]');
          if (node.closest('form')) selectors.push('form input[type="file"]');
          selectors.push('input[type="file"]');
        }
        return { selectors: Array.from(new Set(selectors)) };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: discover file inputs`,
    10_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return Array.isArray(result.selectors)
    ? result.selectors.filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0
      )
    : [];
};

const trySelectSingleFile = async (
  target: Target,
  filePath: string,
  reasonPrefix: string
): Promise<boolean> => {
  const deadline = Date.now() + 28_000;
  for (let pass = 0; pass < 3 && Date.now() < deadline; pass += 1) {
    if (pass > 0) {
      await openUploadSurface(target, reasonPrefix);
      await sleep(300);
    }
    const discovered = await discoverFileInputSelectors(target, reasonPrefix);
    const selectors = Array.from(new Set([...discovered, ...FILE_SELECTORS]));
    for (const selector of selectors) {
      if (Date.now() >= deadline) break;
      const remaining = deadline - Date.now();
      const timeoutMs = Math.max(3_000, Math.min(8_000, remaining));
      try {
        await browserCall(
          'select_file',
          { ...toTargetArgs(target), selector, filePath },
          `${reasonPrefix}: upload file`,
          timeoutMs
        );
        return true;
      } catch {
        // Try next selector.
      }
    }
  }
  return false;
};

const uploadFiles = async (
  target: Target,
  filePaths: string[],
  reasonPrefix: string
): Promise<string[]> => {
  const uploaded: string[] = [];
  for (const filePath of filePaths) {
    const selected = await trySelectSingleFile(target, filePath, reasonPrefix);
    if (selected) uploaded.push(filePath);
  }
  return uploaded;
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

const readAssistantAndUrls = async (
  target: Target,
  reasonPrefix: string
): Promise<{ response: string; urls: string[] }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const toAbsolute = (value) => {
          const normalized = normalize(value);
          if (!normalized) return '';
          try {
            return new URL(normalized, location.href).toString();
          } catch {
            return '';
          }
        };
        const assistantNodes = Array.from(
          document.querySelectorAll('[data-message-author-role="assistant"]')
        );
        const articleNodes = Array.from(document.querySelectorAll('article'));
        const latestAssistant = assistantNodes.length
          ? assistantNodes[assistantNodes.length - 1]
          : articleNodes.length
            ? articleNodes[articleNodes.length - 1]
            : null;
        const response = normalize(
          latestAssistant?.textContent ||
            document.querySelector('[data-message-author-role="assistant"]')?.textContent ||
            document.querySelector('main')?.textContent ||
            ''
        );
        const urls = [];
        const seen = new Set();
        const pushUrl = (candidate) => {
          const absolute = toAbsolute(candidate);
          if (!absolute || !/^https?:\/\//i.test(absolute)) return;
          if (seen.has(absolute)) return;
          seen.add(absolute);
          urls.push(absolute);
        };
        const selectors = [
          'a[href]',
          'img[src]',
          'source[src]',
          'video[src]',
          '[data-url]',
          '[data-src]',
          '[data-href]',
          '[data-download-url]',
        ];
        const collectFromRoot = (root) => {
          if (!(root instanceof Element)) return;
          for (const selector of selectors) {
            const nodes = Array.from(root.querySelectorAll(selector));
            for (const el of nodes) {
              const element = el instanceof Element ? el : null;
              if (!element) continue;
              const idText = normalize(
                (element.getAttribute('aria-label') || '') +
                  ' ' +
                  (element.getAttribute('alt') || '') +
                  ' ' +
                  (element.className || '')
              ).toLowerCase();
              if (/(^|\b)(avatar|profile)(\b|$)/.test(idText)) {
                continue;
              }
              const attrs = ['href', 'src', 'data-url', 'data-src', 'data-href', 'data-download-url'];
              for (const attr of attrs) {
                const value = el.getAttribute?.(attr);
                if (value) pushUrl(value);
              }
            }
          }
        };
        collectFromRoot(latestAssistant);
        collectFromRoot(latestAssistant?.closest?.('article'));
        if (urls.length === 0) {
          collectFromRoot(document.querySelector('main'));
        }
        return { response, urls: urls.slice(0, 40) };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: read response and urls`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  const response = toNonEmptyString(result.response) || '';
  const urls = Array.isArray(result.urls)
    ? result.urls.filter(
        (value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)
      )
    : [];
  return { response, urls };
};

const CHATGPT_NOISE_MEDIA_RE =
  /(cdn\.auth0\.com\/avatars\/|(^|[\/._-])(avatar|profile(?:[_-]?images?)?|gravatar|favicon|apple-touch-icon|badge)([\/._-]|$))/i;
const MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|mp4|mov|webm|m4v)(\?|$)/i;

const isDeterministicChatGptMediaUrl = (url: string): boolean => {
  const normalized = url.toLowerCase();
  if (CHATGPT_NOISE_MEDIA_RE.test(normalized)) return false;
  if (/^https?:\/\/chatgpt\.com\/images\/?(?:\?.*)?$/i.test(normalized)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathName = parsed.pathname.toLowerCase();
    const pathAndQuery = `${pathName}${parsed.search.toLowerCase()}`;
    if (
      (host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) &&
      (pathName === '/' ||
        pathName === '/images' ||
        pathName === '/c' ||
        pathName === '/gpts' ||
        pathName === '/share')
    ) {
      return false;
    }
    if (
      (host === 'chatgpt.com' || host.endsWith('.chatgpt.com')) &&
      (/\/backend-api\/estuary\/content/.test(pathName) || /\/backend-api\/files\//.test(pathName))
    ) {
      return true;
    }
    if (host.endsWith('.oaiusercontent.com') || host.includes('openaiusercontent.com')) {
      return true;
    }
    if (host.includes('oaidalleapiprodscus.blob.core.windows.net')) {
      return true;
    }
    if (host.endsWith('.oaistatic.com') && MEDIA_EXT_RE.test(pathAndQuery)) {
      return true;
    }
    if (/openai|oaiusercontent/.test(host) && MEDIA_EXT_RE.test(pathAndQuery)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

const promptLikelyRequestsMedia = (prompt: string, hasInputFiles: boolean): boolean => {
  if (hasInputFiles) return true;
  const normalized = prompt.toLowerCase();
  if (!normalized) return false;
  return /\b(image|photo|picture|wallpaper|background|illustration|render|poster|thumbnail|icon|avatar|edit|remix|stylize)\b/.test(
    normalized
  );
};

const assistantTextShowsImageCreated = (text?: string): boolean =>
  typeof text === 'string' && /\bimage\s+created\b/i.test(text);

const selectFreshDeterministicMediaUrls = (
  urls: string[],
  excludeUrls?: ReadonlySet<string>
): string[] => {
  const deterministic = urls.filter(isDeterministicChatGptMediaUrl);
  if (!excludeUrls || excludeUrls.size === 0) {
    return deterministic;
  }
  return deterministic.filter(url => !excludeUrls.has(url));
};

const extractLatestAssistantImageCandidate = async (
  target: Target,
  reasonPrefix: string
): Promise<{
  candidate?: ImageCandidate;
  assistantText?: string;
  generationActive?: boolean;
  assistantPending?: boolean;
  imageCreated?: boolean;
}> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const main = document.querySelector('main') || document.body;
        const isVisible = (el) => {
          if (!(el instanceof HTMLElement)) return false;
          if (el.hidden) return false;
          const style = window.getComputedStyle(el);
          if (!style || style.display === 'none' || style.visibility === 'hidden') return false;
          return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        };
        const pickBestSrc = (img) => {
          const candidates = [];
          const srcset = String(img.getAttribute('srcset') || img.srcset || '').trim();
          if (srcset) {
            const entries = srcset
              .split(',')
              .map(part => part.trim())
              .filter(Boolean)
              .map(part => {
                const pieces = part.split(/\s+/).filter(Boolean);
                const url = pieces[0] || '';
                const descriptor = pieces[1] || '';
                let score = 0;
                if (/^\d+w$/i.test(descriptor)) score = Number(descriptor.replace(/w$/i, ''));
                else if (/^\d+(\.\d+)?x$/i.test(descriptor)) {
                  score = Math.round(Number(descriptor.replace(/x$/i, '')) * 1000);
                }
                return { url, score: Number.isFinite(score) ? score : 0 };
              })
              .filter(entry => !!entry.url);
            candidates.push(...entries);
          }
          const current = img.currentSrc || img.src || '';
          if (current) candidates.push({ url: current, score: 1 });
          if (!candidates.length) return '';
          candidates.sort((a, b) => b.score - a.score);
          return candidates[0]?.url || '';
        };
        const turns = Array.from(
          main.querySelectorAll(
            '[data-message-author-role="assistant"], [data-testid*="assistant" i], [data-author-role="assistant"]'
          )
        ).filter(el => {
          if (!(el instanceof HTMLElement)) return false;
          const text = (el.textContent || '').trim();
          return text.length > 0 || !!el.querySelector('img');
        });
        const detectGenerationActive = () => {
          const stopButtons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(el => {
            if (!(el instanceof HTMLElement)) return false;
            if (!isVisible(el)) return false;
            const label = (
              el.getAttribute('aria-label') ||
              el.getAttribute('title') ||
              el.textContent ||
              ''
            ).trim();
            if (!label) return false;
            if (!/\bstop(\s+generating)?\b/i.test(label)) return false;
            return el.getAttribute('aria-disabled') !== 'true';
          });
          if (stopButtons.length) return true;
          const streaming = main.querySelector(
            '[data-testid*="streaming" i], [data-testid*="typing" i], [aria-label*="generating" i], [aria-busy="true"]'
          );
          if (streaming) return true;
          return false;
        };
        const detectAssistantPending = (turn) => {
          if (!turn) return true;
          const turnText = (turn.textContent || '').toLowerCase();
          const hasCompletedText = /\bimage\s+(created|generated|ready)\b/i.test(turnText);
          const hasInProgressText =
            /\b(creating|analyzing|processing|rendering|generating)\s+images?\b/i.test(turnText) ||
            /\bimage\s+(is\s+)?(being\s+)?(created|generated)\b/i.test(turnText) ||
            /\bworking on\b/i.test(turnText);
          const pendingNodes = turn.querySelector(
            '[role="progressbar"], [aria-busy="true"], [data-testid*="streaming" i], [data-testid*="typing" i], [data-state="running" i]'
          );
          if (hasCompletedText && !pendingNodes) return false;
          if (hasInProgressText && !hasCompletedText) return true;
          if (pendingNodes) return true;
          const statusLike = Array.from(
            turn.querySelectorAll('[class*="loading" i], [class*="spinner" i], [data-testid*="tool" i]')
          ).some(el => {
            if (!(el instanceof HTMLElement)) return false;
            if (!isVisible(el)) return false;
            const text = (el.textContent || '').trim();
            if (!text) return false;
            return /\b(analyzing|analysis|processing|generating|thinking|running|working|preparing)\b/i.test(text);
          });
          return statusLike;
        };
        const generationActive = detectGenerationActive();
        const pickTurn = turns.length ? turns[turns.length - 1] : null;
        const assistantPending = pickTurn ? detectAssistantPending(pickTurn) : generationActive;
        const text = ((pickTurn || main).textContent || '').trim();
        const assistantText = text ? text.slice(0, 4000) : null;
        const statusText = Array.from(
          document.querySelectorAll(
            '[role="status"], [aria-live], [data-testid*="status" i], [data-testid*="toast" i]'
          )
        )
          .map(node => (node instanceof HTMLElement ? node.textContent || '' : ''))
          .join(' ');
        const imageCreated =
          /\bimage\s+created\b/i.test(assistantText || '') ||
          /\bimage\s+created\b/i.test(statusText) ||
          /\bimage\s+created\b/i.test(main.textContent || '');
        const scope = pickTurn || main;
        const imgs = Array.from(scope.querySelectorAll('img'));
        if (!imgs.length) return { assistantText, generationActive, assistantPending, imageCreated };
        const scored = imgs
          .map((img, idx) => {
            const src = pickBestSrc(img);
            const w = img.naturalWidth || img.width || 0;
            const h = img.naturalHeight || img.height || 0;
            const area = (w || 0) * (h || 0);
            return { img, src, w, h, area, idx };
          })
          .filter(entry => {
            if (!entry.src) return false;
            if (!entry.img.complete) return false;
            if (!entry.img.naturalWidth || !entry.img.naturalHeight) return false;
            if (entry.src.startsWith('data:')) return false;
            if (entry.w && entry.h && entry.w < 96 && entry.h < 96) return false;
            if (/favicon|logo|avatar|spinner|loading/i.test(entry.src)) return false;
            return true;
          })
          .sort((a, b) => (b.idx - a.idx) || (b.area - a.area));
        const best = scored[0];
        if (!best) return { assistantText, generationActive, assistantPending, imageCreated };
        const a = best.img.closest('a');
        const href = a && a instanceof HTMLAnchorElement ? a.href : null;
        return {
          assistantText,
          generationActive,
          assistantPending,
          imageCreated,
          candidate: {
            src: best.src,
            href: href || null,
            width: best.w || null,
            height: best.h || null,
          },
        };
      })()`,
      timeout: 12_000,
    },
    `${reasonPrefix}: extract image candidate`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  const candidateRaw =
    result.candidate && typeof result.candidate === 'object'
      ? (result.candidate as Record<string, unknown>)
      : null;
  const src = toNonEmptyString(candidateRaw?.src);
  const href = toNonEmptyString(candidateRaw?.href);
  const width =
    typeof candidateRaw?.width === 'number' && Number.isFinite(candidateRaw.width)
      ? Math.trunc(candidateRaw.width)
      : undefined;
  const height =
    typeof candidateRaw?.height === 'number' && Number.isFinite(candidateRaw.height)
      ? Math.trunc(candidateRaw.height)
      : undefined;
  return {
    candidate: src
      ? {
          src,
          ...(href ? { href } : {}),
          ...(typeof width === 'number' ? { width } : {}),
          ...(typeof height === 'number' ? { height } : {}),
        }
      : undefined,
    assistantText: toNonEmptyString(result.assistantText),
    generationActive:
      typeof result.generationActive === 'boolean' ? result.generationActive : undefined,
    assistantPending:
      typeof result.assistantPending === 'boolean' ? result.assistantPending : undefined,
    imageCreated: result.imageCreated === true,
  };
};

const waitForGeneratedMedia = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number,
  baselineUrls: ReadonlySet<string>,
  options?: { settleMs?: number; idleMs?: number }
): Promise<{
  response: string;
  urls: string[];
  candidate?: ImageCandidate;
  assistantPending: boolean;
  generationActive: boolean;
  imageCreatedIndicator: boolean;
}> => {
  const settleMs = Math.min(Math.max(options?.settleMs ?? 8_000, 2_000), 45_000);
  const idleMs = Math.min(Math.max(options?.idleMs ?? 3_000, 0), 30_000);
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const startedAt = Date.now();
  let lastLogAt = startedAt;

  let lastResponse = '';
  let lastUrls: string[] = [];
  let lastCandidate: ImageCandidate | undefined;
  let lastCandidateSignature: string | null = null;
  let candidateLastChangedAt = 0;
  let lastUrlsSignature: string | null = null;
  let urlsLastChangedAt = 0;
  let generationBecameIdleAt = 0;
  let assistantBecameIdleAt = 0;
  let lastGenerationActive = true;
  let lastAssistantPending = true;
  let currentGenerationActive = true;
  let currentAssistantPending = true;
  let currentImageCreatedIndicator = false;

  while (Date.now() < deadline) {
    const [assistantAndUrls, candidateData] = await Promise.all([
      readAssistantAndUrls(target, reasonPrefix).catch(() => ({ response: '', urls: [] })),
      extractLatestAssistantImageCandidate(target, reasonPrefix).catch(
        () =>
          ({
            candidate: undefined,
            assistantText: undefined,
            generationActive: undefined,
            assistantPending: undefined,
            imageCreated: undefined,
          }) as {
            candidate?: ImageCandidate;
            assistantText?: string;
            generationActive?: boolean;
            assistantPending?: boolean;
            imageCreated?: boolean;
          }
      ),
    ]);

    const now = Date.now();
    const freshUrls = selectFreshDeterministicMediaUrls(assistantAndUrls.urls, baselineUrls);
    lastUrls = freshUrls;
    lastResponse = candidateData.assistantText || assistantAndUrls.response || lastResponse || '';

    const generationActive = !!candidateData.generationActive;
    const assistantTextPending = assistantTextLooksInProgress(lastResponse);
    const assistantPending =
      (candidateData.assistantPending === undefined
        ? generationActive
        : !!candidateData.assistantPending) || assistantTextPending;
    currentGenerationActive = generationActive;
    currentAssistantPending = assistantPending;

    if (generationActive) {
      generationBecameIdleAt = 0;
    } else if (!generationBecameIdleAt || lastGenerationActive) {
      generationBecameIdleAt = now;
    }
    lastGenerationActive = generationActive;

    if (assistantPending) {
      assistantBecameIdleAt = 0;
    } else if (!assistantBecameIdleAt || lastAssistantPending) {
      assistantBecameIdleAt = now;
    }
    lastAssistantPending = assistantPending;

    const nextCandidate = candidateData.candidate;
    if (nextCandidate?.src && !baselineUrls.has(nextCandidate.src)) {
      lastCandidate = nextCandidate;
      const signature = [
        nextCandidate.src,
        nextCandidate.href || '',
        String(nextCandidate.width || ''),
        String(nextCandidate.height || ''),
      ].join('|');
      if (signature !== lastCandidateSignature) {
        lastCandidateSignature = signature;
        candidateLastChangedAt = now;
      }
    }

    const generationIsIdle =
      !generationActive && generationBecameIdleAt > 0 && now - generationBecameIdleAt >= idleMs;
    const assistantIsComplete =
      !assistantPending && assistantBecameIdleAt > 0 && now - assistantBecameIdleAt >= idleMs;
    const readyForDownload = generationIsIdle && assistantIsComplete;
    const hasImageCreatedIndicator =
      candidateData.imageCreated === true || assistantTextShowsImageCreated(lastResponse);
    currentImageCreatedIndicator = hasImageCreatedIndicator;
    const candidateIsStable =
      !!lastCandidateSignature &&
      candidateLastChangedAt > 0 &&
      now - candidateLastChangedAt >= settleMs;

    const urlsSignature = freshUrls.length ? [...freshUrls].sort().join('|') : '';
    if (urlsSignature && urlsSignature !== lastUrlsSignature) {
      lastUrlsSignature = urlsSignature;
      urlsLastChangedAt = now;
    }
    const urlsAreStable =
      !!urlsSignature && urlsLastChangedAt > 0 && now - urlsLastChangedAt >= settleMs;

    if (readyForDownload && hasImageCreatedIndicator && (candidateIsStable || urlsAreStable)) {
      return {
        response: lastResponse,
        urls: lastUrls,
        candidate: lastCandidate,
        assistantPending,
        generationActive,
        imageCreatedIndicator: hasImageCreatedIndicator,
      };
    }

    if (
      readyForDownload &&
      !lastCandidateSignature &&
      !urlsSignature &&
      now - startedAt >= settleMs + idleMs
    ) {
      return {
        response: lastResponse,
        urls: lastUrls,
        candidate: lastCandidate,
        assistantPending: currentAssistantPending,
        generationActive: currentGenerationActive,
        imageCreatedIndicator: currentImageCreatedIndicator,
      };
    }

    if (now - lastLogAt > 12_000) {
      lastLogAt = now;
      console.error(
        `[custom_web_chatgpt] waiting_for_image elapsedMs=${now - startedAt} baseline=${baselineUrls.size} candidateStable=${candidateIsStable} generationActive=${generationActive} assistantPending=${assistantPending}`
      );
    }
    await sleep(2_000);
  }

  return {
    response: lastResponse,
    urls: lastUrls,
    candidate: lastCandidate,
    assistantPending: currentAssistantPending,
    generationActive: currentGenerationActive,
    imageCreatedIndicator: currentImageCreatedIndicator,
  };
};

const waitForAssistantAndUrls = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number,
  excludeUrls?: ReadonlySet<string>
): Promise<{ response: string; urls: string[] }> => {
  const startedAt = Date.now();
  let latest: { response: string; urls: string[] } = { response: '', urls: [] };
  let lastComplete: { response: string; urls: string[] } | null = null;
  let lastStableResponse = '';
  let stableResponseSince = 0;

  while (Date.now() - startedAt < timeoutMs) {
    const current = await readAssistantAndUrls(target, reasonPrefix);
    const mediaUrls = selectFreshDeterministicMediaUrls(current.urls, excludeUrls);
    latest = { response: current.response, urls: mediaUrls };
    if (mediaUrls.length > 0) {
      return { response: current.response, urls: mediaUrls };
    }
    const normalizedResponse = current.response.replace(/\s+/g, ' ').trim();
    if (normalizedResponse && !assistantTextLooksInProgress(current.response)) {
      lastComplete = latest;
      if (normalizedResponse !== lastStableResponse) {
        lastStableResponse = normalizedResponse;
        stableResponseSince = Date.now();
      } else if (Date.now() - stableResponseSince >= 2_000) {
        return latest;
      }
    } else {
      lastStableResponse = '';
      stableResponseSince = 0;
    }
    await sleep(1_500);
  }

  return lastComplete ?? latest;
};

const isUsableDownloadStreamId = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^\d+$/.test(trimmed)) return false;
  if (/^(window|display):\d+(?::|$)/i.test(trimmed)) return false;
  if (trimmed.startsWith('desktop:')) return false;
  return true;
};

const normalizePathCandidate = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const locationMatch = value.match(/Location:\s*([^\n\r]+)/i);
  const raw = (locationMatch?.[1] || value).trim();
  if (!raw) return '';
  return raw
    .replace(/^[`"']+/, '')
    .replace(/[`"',.;:]+$/, '')
    .trim();
};

const extractDownloadPathFromText = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim().length === 0) return '';
  const locationMatch = value.match(/Location:\s*([^\n\r]+)/i);
  if (locationMatch?.[1]) {
    return normalizePathCandidate(locationMatch[1]);
  }
  return '';
};

const extractDownloadPath = (meta: Record<string, unknown>): string => {
  const nestedMeta =
    meta._meta && typeof meta._meta === 'object' ? (meta._meta as Record<string, unknown>) : null;
  const directCandidates = [
    meta.filePath,
    meta.savedPath,
    meta.downloadPath,
    meta.path,
    meta.file_path,
    nestedMeta?.filePath,
    nestedMeta?.savedPath,
    nestedMeta?.downloadPath,
    nestedMeta?.path,
    nestedMeta?.file_path,
  ];
  for (const candidate of directCandidates) {
    const parsed = normalizePathCandidate(candidate);
    if (parsed) return parsed;
  }

  const content = Array.isArray(meta.content) ? meta.content : [];
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') continue;
    const parsed = extractDownloadPathFromText((entry as Record<string, unknown>).text);
    if (parsed) return parsed;
  }
  return '';
};

const extractStreamIdFromText = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim().length === 0) return '';
  const match = value.match(/Stream ID:\s*([A-Za-z0-9._:-]+)/i);
  if (!match?.[1]) return '';
  const candidate = match[1].trim();
  return isUsableDownloadStreamId(candidate) ? candidate : '';
};

const resolveDownloadStreamId = (meta: Record<string, unknown>): string => {
  const nestedMeta =
    meta._meta && typeof meta._meta === 'object' ? (meta._meta as Record<string, unknown>) : null;
  const directCandidates = [
    meta.downloadStreamId,
    meta.download_stream_id,
    meta.streamId,
    meta.stream_id,
    nestedMeta?.downloadStreamId,
    nestedMeta?.download_stream_id,
    nestedMeta?.streamId,
    nestedMeta?.stream_id,
  ];
  for (const candidate of directCandidates) {
    if (isUsableDownloadStreamId(candidate)) {
      return candidate.trim();
    }
  }

  const content = Array.isArray(meta.content) ? meta.content : [];
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') continue;
    const parsed = extractStreamIdFromText((entry as Record<string, unknown>).text);
    if (parsed) return parsed;
  }
  return '';
};

const waitForDownloadedFilePath = async (
  target: Target,
  streamId: string,
  reasonPrefix: string,
  timeoutMs: number
): Promise<string> => {
  const started = Date.now();
  let fallbackPath = '';
  while (Date.now() - started < timeoutMs) {
    const progress = await browserCall(
      'check_download_progress',
      { streamId, ...toTargetArgs(target) },
      `${reasonPrefix}: download progress`,
      25_000
    ).catch(() => ({}) as Record<string, unknown>);

    const nestedMeta =
      progress._meta && typeof progress._meta === 'object'
        ? (progress._meta as Record<string, unknown>)
        : null;
    const status = toNonEmptyString(progress.status ?? nestedMeta?.status)?.toLowerCase() || '';
    const pathCandidate = extractDownloadPath(progress);
    if (pathCandidate) {
      fallbackPath = pathCandidate;
      if (fs.existsSync(pathCandidate)) return pathCandidate;
    }
    if (status === 'completed' || status === 'complete') {
      return pathCandidate || fallbackPath;
    }
    if (status === 'error' || status === 'failed' || status === 'cancelled') {
      return '';
    }
    await sleep(DOWNLOAD_POLL_INTERVAL_MS);
  }
  return fallbackPath && fs.existsSync(fallbackPath) ? fallbackPath : '';
};

const waitForLocalFile = async (filePath: string, timeoutMs = 8_000): Promise<string> => {
  const candidate = toNonEmptyString(filePath) || '';
  if (!candidate) return '';
  if (fs.existsSync(candidate)) return candidate;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(250);
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
};

const clickDownloadControl = async (target: Target, reasonPrefix: string): Promise<boolean> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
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
          const anyEl = el;
          if (anyEl && typeof anyEl.disabled === 'boolean' && anyEl.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const controls = Array.from(document.querySelectorAll('button, a, [role="button"]'));
        const preferred = controls.find((node) => {
          if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return false;
          const label = String(
            node.getAttribute('aria-label') ||
              node.textContent ||
              node.getAttribute('title') ||
              ''
          ).toLowerCase();
          if (!label) return false;
          if (/\b(stop|generating|loading|cancel)\b/.test(label)) return false;
          return /\b(download|save image|save video|export)\b/.test(label);
        });
        if (preferred instanceof HTMLElement) {
          preferred.click();
          return { clicked: true };
        }
        return { clicked: false };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: click download control`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return result.clicked === true;
};

const tryDownloadFromPageControls = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number,
  excludeUrls?: ReadonlySet<string>
): Promise<string[]> => {
  const clicked = await clickDownloadControl(target, reasonPrefix);
  if (!clicked) return [];
  await sleep(1_500);
  const rescanned = await readAssistantAndUrls(target, `${reasonPrefix}: post-download-scan`);
  const mediaUrls = selectFreshDeterministicMediaUrls(rescanned.urls, excludeUrls);
  if (mediaUrls.length === 0) return [];
  return await downloadFirstUrls(target, mediaUrls, `${reasonPrefix}: post-download`, 1, timeoutMs);
};

const downloadFirstUrls = async (
  target: Target,
  urls: string[],
  reasonPrefix: string,
  limit = 1,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS
): Promise<string[]> => {
  const attachments: string[] = [];
  for (const url of urls.slice(0, Math.max(0, limit))) {
    try {
      const result = await browserCall(
        'download_file',
        {
          ...toTargetArgs(target),
          url,
          suggestFilenameFromUrl: true,
        },
        `${reasonPrefix}: download media`,
        60_000
      );
      const directPath = extractDownloadPath(result);
      const directReadyPath = directPath ? await waitForLocalFile(directPath, 8_000) : '';
      if (directReadyPath) {
        attachments.push(directReadyPath);
        continue;
      }
      const streamId = resolveDownloadStreamId(result);
      if (!streamId) continue;
      const completedPath = await waitForDownloadedFilePath(
        target,
        streamId,
        reasonPrefix,
        timeoutMs
      );
      const completedReadyPath = completedPath ? await waitForLocalFile(completedPath, 8_000) : '';
      if (completedReadyPath) attachments.push(completedReadyPath);
    } catch {
      // best effort
    }
  }
  return attachments;
};

const normalizeAttachments = (attachments: string[]): string[] =>
  Array.from(
    new Set(
      attachments
        .map(value => toNonEmptyString(value))
        .filter((value): value is string => typeof value === 'string')
    )
  );

const toAssetFields = (attachments: string[]) => {
  const normalized = normalizeAttachments(attachments);
  const first = normalized[0];
  return {
    attachments: normalized,
    assets: normalized,
    ...(first ? { downloadedImagePath: first } : {}),
  };
};

const targetToResult = (
  target: Target
): Pick<GeneratedActionResult, 'tabId' | 'windowId' | 'appId'> => ({
  tabId: target.tabId !== undefined ? String(target.tabId) : '',
  windowId: target.windowId || '',
  appId: APP_ID,
});

export const runSendMessageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:${context.action}`;
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);
  target = await recoverChatGptTarget(target, reasonPrefix);

  const prompt = parsePrompt(context.input);
  const filePaths = parseFileAssetPaths(context.input);
  let composerState = await composerVisible(target, reasonPrefix);
  if (!composerState.ready && !composerState.requiresLogin) {
    const recoveredTarget = await recoverChatGptTarget(target, reasonPrefix);
    if (String(recoveredTarget.tabId ?? '') !== String(target.tabId ?? '')) {
      target = recoveredTarget;
      composerState = await composerVisible(target, reasonPrefix);
    }
  }
  if (!composerState.ready) {
    return {
      success: false,
      response: composerState.requiresLogin
        ? 'ChatGPT requires sign-in before sending messages.'
        : composerState.indeterminate
          ? 'ChatGPT is open but the message composer could not be confirmed yet.'
          : 'ChatGPT is open but the message composer is not ready yet.',
      ...toAssetFields([]),
      error: composerState.requiresLogin ? 'not_logged_in' : 'composer_not_ready',
      ...targetToResult(target),
    };
  }

  const uploaded = filePaths.length > 0 ? await uploadFiles(target, filePaths, reasonPrefix) : [];
  if (filePaths.length > 0 && uploaded.length === 0) {
    return {
      success: false,
      response: 'Could not upload provided file(s).',
      ...toAssetFields([]),
      error: 'attachment_upload_failed',
      ...targetToResult(target),
    };
  }

  const baselineSnapshot = await readAssistantAndUrls(target, `${reasonPrefix}: baseline`).catch(
    () => ({ response: '', urls: [] })
  );
  const baselineCandidateData = await extractLatestAssistantImageCandidate(
    target,
    `${reasonPrefix}: baseline`
  ).catch(() => ({}) as { candidate?: ImageCandidate });
  const baselineMediaUrls = new Set(
    [
      ...baselineSnapshot.urls.filter(isDeterministicChatGptMediaUrl),
      baselineCandidateData.candidate?.src,
      baselineCandidateData.candidate?.href,
    ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
  );

  if (prompt) {
    await submitPrompt(target, prompt, reasonPrefix);
  }

  const expectedMedia = promptLikelyRequestsMedia(prompt, uploaded.length > 0);
  const waitMsRaw = context.input.resultWaitMs;
  const waitMs =
    typeof waitMsRaw === 'number' && Number.isFinite(waitMsRaw)
      ? Math.max(1_500, Math.min(120_000, Math.trunc(waitMsRaw)))
      : expectedMedia
        ? DEFAULT_RESULT_WAIT_MS
        : uploaded.length > 0
          ? 15_000
          : 5_000;
  let extracted: { response: string; urls: string[] } = { response: '', urls: [] };
  let attachments: string[] = [];
  let generationActive = false;
  let assistantPending = false;
  let imageCreatedIndicator = false;

  if (expectedMedia) {
    const waited = await waitForGeneratedMedia(target, reasonPrefix, waitMs, baselineMediaUrls, {
      settleMs: 8_000,
      idleMs: 3_000,
    });
    extracted = { response: waited.response, urls: waited.urls };
    generationActive = waited.generationActive;
    assistantPending = waited.assistantPending;
    imageCreatedIndicator = waited.imageCreatedIndicator;
    if (imageCreatedIndicator) {
      const downloadCandidates = resolveChatgptDownloadCandidates({
        candidate: waited.candidate
          ? {
              src: waited.candidate.src,
              ...(waited.candidate.href ? { href: waited.candidate.href } : {}),
            }
          : undefined,
        imageUrls: waited.urls,
      }).filter((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url));
      if (downloadCandidates.length > 0) {
        attachments = await downloadFirstUrls(
          target,
          downloadCandidates,
          reasonPrefix,
          Math.min(8, downloadCandidates.length)
        );
      }
    }
  } else {
    extracted = await waitForAssistantAndUrls(target, reasonPrefix, waitMs);
    if (assistantTextLooksInProgress(extracted.response)) {
      return {
        success: false,
        prompt,
        response:
          (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
          'ChatGPT response is not ready yet.',
        ...toAssetFields([]),
        error: 'response_not_ready',
        pending: true,
        assistantText: extracted.response,
        ...targetToResult(target),
      };
    }
    const mediaUrls = extracted.urls.filter(isDeterministicChatGptMediaUrl);
    attachments =
      mediaUrls.length > 0 ? await downloadFirstUrls(target, mediaUrls, reasonPrefix, 1) : [];
  }

  if (expectedMedia && imageCreatedIndicator && attachments.length === 0) {
    attachments = await tryDownloadFromPageControls(
      target,
      reasonPrefix,
      DEFAULT_DOWNLOAD_TIMEOUT_MS,
      baselineMediaUrls
    );
  }

  if (expectedMedia && attachments.length === 0) {
    if (assistantTextShowsAuthBlock(extracted.response)) {
      return {
        success: false,
        prompt,
        response:
          (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
          'ChatGPT still appears signed out for this request.',
        ...toAssetFields([]),
        error: 'not_logged_in',
        needsUserAction: true,
        assistantText: extracted.response,
        ...targetToResult(target),
      };
    }
    const pending =
      generationActive ||
      assistantPending ||
      !imageCreatedIndicator ||
      assistantTextLooksInProgress(extracted.response) ||
      (uploaded.length > 0 && !extracted.response);
    if (!pending && imageCreatedIndicator) {
      const responseSettled = true;
      const completedAssistantText = resolveCompletedAssistantText(
        {
          response: extracted.response,
          responseSettled,
        },
        { requireSettled: false }
      );
      return {
        success: true,
        prompt,
        response:
          (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
          (completedAssistantText ||
            'ChatGPT media generation completed and is visibly present in the conversation.'),
        ...toAssetFields([]),
        responseSettled,
        ...(completedAssistantText ? { assistantText: completedAssistantText } : {}),
        ...targetToResult(target),
      };
    }
    return {
      success: false,
      prompt,
      response:
        (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
        (pending
          ? 'ChatGPT media is not ready yet.'
          : 'ChatGPT did not expose downloadable media for this request.'),
      ...toAssetFields([]),
      error: pending ? 'media_not_ready' : 'media_not_detected',
      ...(pending ? { pending: true } : {}),
      ...(extracted.response ? { assistantText: extracted.response } : {}),
      ...targetToResult(target),
    };
  }

  const responseSettled = expectedMedia
    ? !generationActive && !assistantPending && !assistantTextLooksInProgress(extracted.response)
    : !assistantTextLooksInProgress(extracted.response);
  const completedAssistantText = resolveCompletedAssistantText(
    {
      response: extracted.response,
      responseSettled,
    },
    { requireSettled: expectedMedia }
  );
  return {
    success: true,
    prompt,
    response:
      (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
      (completedAssistantText || (prompt ? 'Message submitted.' : 'Ready.')),
    ...toAssetFields(attachments),
    responseSettled,
    ...(completedAssistantText ? { assistantText: completedAssistantText } : {}),
    ...targetToResult(target),
  };
};
