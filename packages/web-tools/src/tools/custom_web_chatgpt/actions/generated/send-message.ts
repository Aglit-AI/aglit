import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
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
const DEFAULT_RESULT_WAIT_MS = 45_000;
const DEFAULT_SETTLE_WAIT_MS = 20_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
const DOWNLOAD_POLL_INTERVAL_MS = 1_000;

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
  toNonEmptyString(input.prompt) || toNonEmptyString(input.message) || '';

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

const composerVisible = async (target: Target, reasonPrefix: string): Promise<boolean> => {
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
          if (nodes.some((node) => node instanceof HTMLElement && visible(node))) {
            return { ok: true };
          }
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

const assistantTextLooksInProgress = (text: string): boolean => {
  const normalized = text.toLowerCase();
  return /\b(creating|rendering|generating|processing|working on)\b/.test(normalized);
};

const waitForAssistantAndUrls = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number
): Promise<{ response: string; urls: string[] }> => {
  const startedAt = Date.now();
  let latest: { response: string; urls: string[] } = { response: '', urls: [] };

  while (Date.now() - startedAt < timeoutMs) {
    const current = await readAssistantAndUrls(target, reasonPrefix);
    latest = current;
    const mediaUrls = current.urls.filter(isDeterministicChatGptMediaUrl);
    if (mediaUrls.length > 0) {
      return { response: current.response, urls: mediaUrls };
    }
    await sleep(1_500);
  }

  return { response: latest.response, urls: latest.urls.filter(isDeterministicChatGptMediaUrl) };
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
  timeoutMs: number
): Promise<string[]> => {
  const clicked = await clickDownloadControl(target, reasonPrefix);
  if (!clicked) return [];
  await sleep(1_500);
  const rescanned = await readAssistantAndUrls(target, `${reasonPrefix}: post-download-scan`);
  const mediaUrls = rescanned.urls.filter(isDeterministicChatGptMediaUrl);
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

  const prompt = parsePrompt(context.input);
  const filePaths = parseFileAssetPaths(context.input);
  const hasComposer = await composerVisible(target, reasonPrefix);
  if (!hasComposer) {
    return {
      success: false,
      response: 'ChatGPT requires sign-in before sending messages.',
      attachments: [],
      error: 'not_logged_in',
      ...targetToResult(target),
    };
  }

  const uploaded = filePaths.length > 0 ? await uploadFiles(target, filePaths, reasonPrefix) : [];
  if (filePaths.length > 0 && uploaded.length === 0) {
    return {
      success: false,
      response: 'Could not upload provided file(s).',
      attachments: [],
      error: 'attachment_upload_failed',
      ...targetToResult(target),
    };
  }

  if (prompt) {
    await submitPrompt(target, prompt, reasonPrefix);
  }

  const waitMsRaw = context.input.resultWaitMs;
  const waitMs =
    typeof waitMsRaw === 'number' && Number.isFinite(waitMsRaw)
      ? Math.max(1_500, Math.min(90_000, Math.trunc(waitMsRaw)))
      : uploaded.length > 0
        ? DEFAULT_RESULT_WAIT_MS
        : 5_000;
  let extracted = await waitForAssistantAndUrls(target, reasonPrefix, waitMs);
  const mediaUrls = extracted.urls.filter(isDeterministicChatGptMediaUrl);
  let attachments =
    mediaUrls.length > 0 ? await downloadFirstUrls(target, mediaUrls, reasonPrefix, 1) : [];
  const expectedMedia = promptLikelyRequestsMedia(prompt, uploaded.length > 0);
  if (
    expectedMedia &&
    attachments.length === 0 &&
    assistantTextLooksInProgress(extracted.response || '')
  ) {
    const settleWaitMsRaw = context.input.mediaSettleWaitMs;
    const settleWaitMs =
      typeof settleWaitMsRaw === 'number' && Number.isFinite(settleWaitMsRaw)
        ? Math.max(3_000, Math.min(60_000, Math.trunc(settleWaitMsRaw)))
        : uploaded.length > 0
          ? DEFAULT_SETTLE_WAIT_MS
          : 10_000;
    const settled = await waitForAssistantAndUrls(target, `${reasonPrefix}: settle`, settleWaitMs);
    if (settled.response) {
      extracted = settled;
    }
    const settledMediaUrls = settled.urls.filter(isDeterministicChatGptMediaUrl);
    if (settledMediaUrls.length > 0) {
      attachments = await downloadFirstUrls(target, settledMediaUrls, reasonPrefix, 1);
    }
  }

  if (expectedMedia && attachments.length === 0) {
    attachments = await tryDownloadFromPageControls(
      target,
      reasonPrefix,
      DEFAULT_DOWNLOAD_TIMEOUT_MS
    );
  }

  if (expectedMedia && attachments.length === 0) {
    const pending =
      assistantTextLooksInProgress(extracted.response) ||
      (uploaded.length > 0 && !extracted.response);
    return {
      success: false,
      prompt,
      response:
        (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
        (pending
          ? 'ChatGPT media is not ready yet.'
          : 'ChatGPT did not expose downloadable media for this request.'),
      attachments: [],
      error: pending ? 'media_not_ready' : 'media_not_detected',
      ...(pending ? { pending: true } : {}),
      ...(extracted.response ? { assistantText: extracted.response } : {}),
      ...targetToResult(target),
    };
  }

  return {
    success: true,
    prompt,
    response:
      (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
      (extracted.response || 'Message submitted.'),
    attachments,
    ...(extracted.response ? { assistantText: extracted.response } : {}),
    ...targetToResult(target),
  };
};
