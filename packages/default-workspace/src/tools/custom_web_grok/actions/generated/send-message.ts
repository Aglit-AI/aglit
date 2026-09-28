import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { resolveSuppliedText } from '../../../web-sdk/supplied-text';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'grok';
const BASE_URL = 'https://grok.com/';
const COMPOSER_SELECTORS = [
  'textarea',
  'form textarea',
  'div[contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
  'form div[contenteditable="true"][role="textbox"]',
];
const FILE_SELECTORS = [
  'input[type="file"][name="files"]',
  'main input[type="file"][accept*="image" i]',
  'main input[type="file"][accept*="video" i]',
  'main input[type="file"][name="files"]',
  'input[type="file"]',
];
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

const parseFileAssetPaths = (input: Record<string, unknown>): string[] => {
  const aliases = [
    'fileAssetPaths',
    'fileAssetPath',
    'filePath',
    'imagePath',
    'imageFilePath',
  ] as const;
  const out = new Set<string>();
  for (const key of aliases) {
    const value = input[key];
    if (Array.isArray(value)) {
      for (const entry of value) {
        const parsed = toNonEmptyString(entry);
        if (parsed) out.add(parsed);
      }
      continue;
    }
    const parsed = toNonEmptyString(value);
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

const uploadFiles = async (
  target: Target,
  filePaths: string[],
  reasonPrefix: string
): Promise<string[]> => {
  const uploaded: string[] = [];
  for (const filePath of filePaths) {
    let selected = false;
    for (const selector of FILE_SELECTORS) {
      try {
        await browserCall(
          'select_file',
          { ...toTargetArgs(target), selector, filePath },
          `${reasonPrefix}: upload file`,
          50_000
        );
        selected = true;
        break;
      } catch {
        // Try next selector.
      }
    }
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

const readResponseAndUrls = async (
  target: Target,
  reasonPrefix: string
): Promise<{ response: string; urls: string[] }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const assistantNodes = Array.from(
          document.querySelectorAll(
            '[data-message-author-role="assistant"], [data-testid="message"][data-author="assistant"]'
          )
        );
        const messageNodes =
          assistantNodes.length > 0
            ? assistantNodes
            : Array.from(document.querySelectorAll('[data-testid="message"], article'));
        const latestMessage = messageNodes.length
          ? messageNodes[messageNodes.length - 1]
          : document.querySelector('main');
        const response = normalize(latestMessage?.textContent || '');
        const urls = [];
        const seen = new Set();
        const pushUrl = (value) => {
          const normalized = normalize(value);
          if (!normalized) return;
          try {
            const absolute = new URL(normalized, location.href).toString();
            if (!/^https?:\/\//i.test(absolute)) return;
            if (seen.has(absolute)) return;
            seen.add(absolute);
            urls.push(absolute);
          } catch {}
        };
        const collect = (root) => {
          if (!(root instanceof Element)) return;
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
          for (const selector of selectors) {
            for (const el of Array.from(root.querySelectorAll(selector))) {
              const idText = normalize(
                (el.getAttribute('aria-label') || '') +
                  ' ' +
                  (el.getAttribute('alt') || '') +
                  ' ' +
                  (el.className || '')
              ).toLowerCase();
              if (/(^|\b)(avatar|profile)(\b|$)/.test(idText)) continue;
              const attrs = ['href', 'src', 'data-url', 'data-src', 'data-href', 'data-download-url'];
              for (const attr of attrs) {
                const candidate = el.getAttribute(attr);
                if (candidate) pushUrl(candidate);
              }
            }
          }
        };
        collect(latestMessage);
        if (urls.length === 0) {
          collect(document.querySelector('main'));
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

const GROK_NOISE_MEDIA_RE =
  /(^|[\/._-])(avatar|profile(?:[_-]?images?)?|favicon|apple-touch-icon|badge|gravatar|logo)([\/._-]|$)/i;
const GROK_MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|mp4|mov|webm|m3u8)(\?|$)/i;

const isDeterministicGrokMediaUrl = (url: string): boolean => {
  const normalized = url.toLowerCase();
  if (GROK_NOISE_MEDIA_RE.test(normalized)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathAndQuery = `${parsed.pathname.toLowerCase()}${parsed.search.toLowerCase()}`;
    if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com') {
      return false;
    }
    if (host === 'video.twimg.com' || host.endsWith('.video.twimg.com')) {
      return (
        /\/(ext_tw_video|tweet_video|amplify_video)\//.test(pathAndQuery) ||
        GROK_MEDIA_EXT_RE.test(pathAndQuery)
      );
    }
    if (host === 'pbs.twimg.com' || host.endsWith('.twimg.com')) {
      return /\/media\//.test(pathAndQuery) || GROK_MEDIA_EXT_RE.test(pathAndQuery);
    }
    if (host === 'grok.com' || host.endsWith('.grok.com')) {
      if (
        !/\/(download|media|files|attachments|cdn-cgi\/image|api\/|assets\/|imagine)/.test(
          pathAndQuery
        )
      ) {
        return false;
      }
      return (
        GROK_MEDIA_EXT_RE.test(pathAndQuery) ||
        /format=(png|jpg|jpeg|webp|mp4|webm|gif)/.test(pathAndQuery)
      );
    }
  } catch {
    return false;
  }
  return false;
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
  const directCandidates = [
    meta.filePath,
    meta.savedPath,
    meta.downloadPath,
    meta.path,
    meta.file_path,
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
  const directCandidates = [
    meta.downloadStreamId,
    meta.download_stream_id,
    meta.streamId,
    meta.stream_id,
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

    const status = toNonEmptyString(progress.status)?.toLowerCase() || '';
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
        { ...toTargetArgs(target), url, suggestFilenameFromUrl: true },
        `${reasonPrefix}: download`,
        60_000
      );
      const directPath = extractDownloadPath(result);
      if (directPath && fs.existsSync(directPath)) {
        attachments.push(directPath);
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
      if (completedPath && fs.existsSync(completedPath)) attachments.push(completedPath);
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
  const ready = await composerVisible(target, reasonPrefix);
  if (!ready) {
    return {
      response: 'Grok requires sign-in before sending prompts.',
      attachments: [],
      error: 'not_logged_in',
      ...targetToResult(target),
    };
  }

  const uploaded = filePaths.length > 0 ? await uploadFiles(target, filePaths, reasonPrefix) : [];

  if (prompt) {
    await submitPrompt(target, prompt, reasonPrefix);
  }

  await sleep(uploaded.length > 0 ? 35_000 : 6_000);

  const extracted = await readResponseAndUrls(target, reasonPrefix);
  const mediaUrls = extracted.urls.filter(isDeterministicGrokMediaUrl);
  const attachments =
    mediaUrls.length > 0 ? await downloadFirstUrls(target, mediaUrls, reasonPrefix, 1) : [];

  return {
    success: true,
    prompt,
    response:
      (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
      (extracted.response || 'Message submitted.'),
    attachments,
    ...targetToResult(target),
  };
};
