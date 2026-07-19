import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { resolveSuppliedText } from '../../../web-sdk/supplied-text';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'grok';
const BASE_URL = 'https://grok.com/imagine';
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
  'input[type="file"]',
];
const DEFAULT_IMAGE_GENERATION_TIMEOUT_MS = 50_000;
const DEFAULT_VIDEO_GENERATION_TIMEOUT_MS = 120_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
const DEFAULT_RESULT_IDLE_WAIT_MS = 2_500;
const DEFAULT_RESULT_SETTLE_WAIT_MS = 7_000;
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

const parseImagineType = (input: Record<string, unknown>): 'image' | 'video' => {
  const explicit = toNonEmptyString(input.imagineType)?.toLowerCase();
  if (explicit === 'video') return 'video';
  if (explicit === 'image') return 'image';
  const prompt = parsePrompt(input).toLowerCase();
  return /\b(video|clip|animate|animation|cinematic|motion|reel)\b/.test(prompt)
    ? 'video'
    : 'image';
};

const parseBoundedMs = (
  value: unknown,
  minMs: number,
  maxMs: number,
  fallbackMs: number
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallbackMs;
  return Math.max(minMs, Math.min(maxMs, Math.trunc(value)));
};

const parseFileAssetPaths = (input: Record<string, unknown>): string[] => {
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
        if (host.includes('accounts.google.com') || !host.includes('grok.com')) {
          return { ok: false, host, reason: 'not_on_grok_app' };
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
          if (nodes.some((node) => node instanceof HTMLElement && visible(node))) return { ok: true };
        }
        return { ok: false, host };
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
          20_000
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

const readMediaUrls = async (target: Target, reasonPrefix: string): Promise<string[]> => {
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
        const urls = [];
        const seen = new Set();
        const pushUrl = (candidate) => {
          const absolute = toAbsolute(candidate);
          if (!absolute || !/^https?:\/\//i.test(absolute)) return;
          if (seen.has(absolute)) return;
          seen.add(absolute);
          urls.push(absolute);
        };
        const messageNodes = Array.from(document.querySelectorAll('[data-testid="message"], article, main'));
        const latestMessage = messageNodes.length
          ? messageNodes[messageNodes.length - 1]
          : document.querySelector('main');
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
                const value = el.getAttribute?.(attr);
                if (value) pushUrl(value);
              }
            }
          }
        };
        collectFromRoot(latestMessage);
        if (urls.length === 0) {
          collectFromRoot(document.querySelector('main'));
        }
        collectFromRoot(document);
        const tokenize = (input) => {
          const out = [];
          let current = '';
          const separators = new Set([' ', '\n', '\r', '\t', '"', '<', '>', '(', ')', '[', ']', '{', '}', ',']);
          for (const ch of String(input || '')) {
            if (separators.has(ch)) {
              if (current) {
                out.push(current);
                current = '';
              }
            } else {
              current += ch;
            }
          }
          if (current) out.push(current);
          return out;
        };
        for (const scriptEl of Array.from(document.querySelectorAll('script'))) {
          const text = scriptEl.textContent || '';
          for (const token of tokenize(text)) {
            if (/^https?:\/\//i.test(token)) {
              pushUrl(token);
            }
          }
        }
        return { urls: urls.slice(0, 120) };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: read media urls`,
    15_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return Array.isArray(result.urls)
    ? result.urls.filter(
        (value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)
      )
    : [];
};

const NOISE_URL_RE =
  /(^|[\/._-])(profile(?:[_-]?images?)?|profile-picture|avatar|favicon|apple-touch-icon|logo|badge|gravatar)([\/._-]|$)/i;
const VIDEO_URL_RE =
  /(\.mp4(\?|$)|\.webm(\?|$)|\.mov(\?|$)|\.m3u8(\?|$)|[\/_-]video([\/_.-]|$)|\/clips?\/|\/videos?\/)/i;
const IMAGE_URL_RE = /(\.png(\?|$)|\.jpe?g(\?|$)|\.gif(\?|$)|\.webp(\?|$)|preview-image)/i;

const isDeterministicGrokMediaUrl = (url: string, imagineType: 'image' | 'video'): boolean => {
  const normalized = url.toLowerCase();
  if (NOISE_URL_RE.test(normalized)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathAndQuery = `${parsed.pathname.toLowerCase()}${parsed.search.toLowerCase()}`;
    if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com') {
      return false;
    }
    const isVideo = VIDEO_URL_RE.test(pathAndQuery) || host === 'video.twimg.com';
    const isImage =
      IMAGE_URL_RE.test(pathAndQuery) ||
      (host.endsWith('.twimg.com') && /\/media\//.test(pathAndQuery));

    if (host === 'video.twimg.com' || host.endsWith('.video.twimg.com')) {
      return imagineType === 'video' ? isVideo : isImage || isVideo;
    }
    if (host === 'pbs.twimg.com' || host.endsWith('.twimg.com')) {
      if (!isVideo && !isImage) return false;
      return imagineType === 'video' ? isVideo : isImage || isVideo;
    }
    if (host === 'grok.com' || host.endsWith('.grok.com')) {
      if (
        !/\/(download|media|files|attachments|cdn-cgi\/image|api\/|assets\/|imagine)/.test(
          pathAndQuery
        )
      ) {
        return false;
      }
      const explicitFormat = /format=(png|jpg|jpeg|webp|gif|mp4|webm|mov|m3u8)/.test(pathAndQuery);
      if (!isVideo && !isImage && !explicitFormat) return false;
      return imagineType === 'video'
        ? isVideo || /format=(mp4|webm|mov|m3u8)/.test(pathAndQuery)
        : isImage || isVideo || explicitFormat;
    }
    if (imagineType === 'video' && isVideo) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
};

const readImagineGenerationState = async (
  target: Target,
  reasonPrefix: string
): Promise<{ generationActive: boolean; assistantPending: boolean; status: string }> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const lower = (value) => normalize(value).toLowerCase();
        const visible = (el) => {
          if (!(el instanceof Element)) return false;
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

        const controls = Array.from(document.querySelectorAll('button, [role="button"], a'));
        const stopControl = controls.find(node => {
          if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return false;
          const label = lower(
            (node.getAttribute('aria-label') || '') +
              ' ' +
              (node.getAttribute('title') || '') +
              ' ' +
              (node.textContent || '')
          );
          if (!label) return false;
          return /\b(stop|cancel)\b/.test(label) && /\b(generate|generating|imagine|render|creating)\b/.test(label);
        });

        const loadingNodes = Array.from(
          document.querySelectorAll(
            '[aria-busy="true"], [role="progressbar"], [data-testid*="streaming" i], [data-testid*="typing" i], [data-testid*="loading" i], [class*="spinner" i], [class*="loading" i]'
          )
        ).some(node => {
          if (!(node instanceof Element) || !visible(node)) return false;
          const text = lower(node.textContent || '');
          return !text || /\b(generate|generating|render|creating|processing|loading|working)\b/.test(text);
        });

        const mainText = lower(
          document.querySelector('main')?.textContent || document.body?.textContent || ''
        );
        const statusTextActive =
          /\b(generating|rendering|creating|working on it|processing)\b/.test(mainText) &&
          !/\b(download(ed)?|completed?|finished|ready)\b/.test(mainText);

        const generationActive = Boolean(stopControl || loadingNodes || statusTextActive);
        return {
          generationActive,
          assistantPending: generationActive,
          status: generationActive ? 'generating' : 'ready',
        };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: imagine generation state`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return {
    generationActive: result.generationActive === true,
    assistantPending: result.assistantPending === true,
    status: toNonEmptyString(result.status) || 'unknown',
  };
};

const selectFreshGrokMediaUrls = (
  urls: string[],
  imagineType: 'image' | 'video',
  baselineUrls: ReadonlySet<string>
): string[] =>
  urls.filter(url => isDeterministicGrokMediaUrl(url, imagineType) && !baselineUrls.has(url));

const waitForMediaUrls = async (
  target: Target,
  reasonPrefix: string,
  imagineType: 'image' | 'video',
  timeoutMs: number,
  baselineUrls: ReadonlySet<string>,
  options?: { idleMs?: number; settleMs?: number }
): Promise<{
  urls: string[];
  generationActive: boolean;
  assistantPending: boolean;
  status: string;
  sawGeneration: boolean;
  timedOut: boolean;
}> => {
  const idleMs = Math.max(0, options?.idleMs ?? DEFAULT_RESULT_IDLE_WAIT_MS);
  const settleMs = Math.max(1_000, options?.settleMs ?? DEFAULT_RESULT_SETTLE_WAIT_MS);
  const deadline = Date.now() + Math.max(0, timeoutMs);

  let lastUrls: string[] = [];
  let lastStatus = 'unknown';
  let generationActive = false;
  let assistantPending = false;
  let sawGeneration = false;
  let idleSince = 0;
  let urlsSignature = '';
  let urlsChangedAt = 0;

  while (Date.now() < deadline) {
    const [urls, state] = await Promise.all([
      readMediaUrls(target, reasonPrefix).catch(() => [] as string[]),
      readImagineGenerationState(target, reasonPrefix).catch(
        () =>
          ({
            generationActive: false,
            assistantPending: false,
            status: 'unknown',
          }) as {
            generationActive: boolean;
            assistantPending: boolean;
            status: string;
          }
      ),
    ]);

    const now = Date.now();
    lastUrls = selectFreshGrokMediaUrls(urls, imagineType, baselineUrls);
    lastStatus = state.status;
    generationActive = state.generationActive;
    assistantPending = state.assistantPending;

    if (generationActive || assistantPending) {
      sawGeneration = true;
      idleSince = 0;
    } else if (!idleSince) {
      idleSince = now;
    }

    const nextSignature = lastUrls.length ? [...lastUrls].sort().join('|') : '';
    if (nextSignature !== urlsSignature) {
      urlsSignature = nextSignature;
      urlsChangedAt = now;
    }

    const idleForMs = idleSince > 0 ? now - idleSince : 0;
    const urlsStable =
      urlsSignature.length > 0 && urlsChangedAt > 0 && now - urlsChangedAt >= settleMs;
    if (!generationActive && !assistantPending && lastUrls.length > 0 && idleForMs >= idleMs) {
      if (urlsStable || now + 1_200 >= deadline) {
        return {
          urls: lastUrls,
          generationActive,
          assistantPending,
          status: lastStatus,
          sawGeneration,
          timedOut: false,
        };
      }
    }

    await sleep(1_200);
  }

  return {
    urls: lastUrls,
    generationActive,
    assistantPending,
    status: lastStatus,
    sawGeneration,
    timedOut: true,
  };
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
          return /\b(download|save|export)\b/.test(label);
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
  imagineType: 'image' | 'video',
  baselineUrls: ReadonlySet<string>,
  timeoutMs: number
): Promise<string[]> => {
  const clicked = await clickDownloadControl(target, reasonPrefix);
  if (!clicked) return [];
  await sleep(1_500);
  const rescanned = await readMediaUrls(target, `${reasonPrefix}: post-download-scan`);
  const mediaUrls = selectFreshGrokMediaUrls(rescanned, imagineType, baselineUrls);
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

const buildImaginePrompt = (params: {
  prompt: string;
  imagineType: 'image' | 'video';
  uploadedCount: number;
}): string => {
  const basePrompt = params.prompt
    ? /^\/imagine\b/i.test(params.prompt)
      ? params.prompt
      : `/imagine ${params.prompt}`
    : params.imagineType === 'video'
      ? '/imagine create a short cinematic clip'
      : '/imagine generate a high quality image';

  if (params.uploadedCount <= 0) {
    return basePrompt;
  }

  if (params.imagineType === 'video') {
    return `${basePrompt}\n\nUse the uploaded reference image as the exact starting frame and subject identity. Animate this same image with smooth cinematic motion; do not replace the subject, do not restyle from scratch, and do not generate unrelated scenes.`;
  }

  return `${basePrompt}\n\nUse the uploaded reference image as the primary source and preserve the core subject identity while applying the requested style.`;
};

export const runImagineAction = async (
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
  const imagineType = parseImagineType(context.input);
  const filePaths = parseFileAssetPaths(context.input);
  const ready = await composerVisible(target, reasonPrefix);
  if (!ready) {
    return {
      response: 'Grok requires sign-in before imagine.',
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

  const imaginePrompt = buildImaginePrompt({
    prompt,
    imagineType,
    uploadedCount: uploaded.length,
  });

  const baselineUrls = new Set(
    (
      await readMediaUrls(target, `${reasonPrefix}: baseline media`).catch(() => [] as string[])
    ).filter(url => isDeterministicGrokMediaUrl(url, imagineType))
  );

  await submitPrompt(target, imaginePrompt, reasonPrefix);
  const generationTimeoutMs = parseBoundedMs(
    context.input.generationTimeoutMs,
    10_000,
    120_000,
    imagineType === 'video'
      ? DEFAULT_VIDEO_GENERATION_TIMEOUT_MS
      : DEFAULT_IMAGE_GENERATION_TIMEOUT_MS
  );
  const downloadTimeoutMs = parseBoundedMs(
    context.input.downloadResultTimeoutMs,
    5_000,
    90_000,
    DEFAULT_DOWNLOAD_TIMEOUT_MS
  );
  const waited = await waitForMediaUrls(
    target,
    reasonPrefix,
    imagineType,
    generationTimeoutMs,
    baselineUrls
  );
  const urls = waited.urls;
  if (waited.generationActive || waited.assistantPending || urls.length === 0) {
    return {
      success: false,
      prompt: imaginePrompt,
      imagineType,
      response:
        (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
        (waited.timedOut
          ? imagineType === 'video'
            ? 'Imagine submitted; video is still generating.'
            : 'Imagine submitted; image is still generating.'
          : imagineType === 'video'
            ? 'Imagine submitted, but downloadable video is not ready yet.'
            : 'Imagine submitted, but downloadable media is not ready yet.'),
      attachments: [],
      pending: true,
      status: waited.status,
      error: 'media_not_ready',
      ...targetToResult(target),
    };
  }

  let attachments =
    urls.length > 0
      ? await downloadFirstUrls(target, urls, reasonPrefix, 1, downloadTimeoutMs)
      : [];
  if (attachments.length === 0) {
    attachments = await tryDownloadFromPageControls(
      target,
      reasonPrefix,
      imagineType,
      baselineUrls,
      downloadTimeoutMs
    );
  }
  if (attachments.length === 0) {
    return {
      success: false,
      prompt: imaginePrompt,
      imagineType,
      response:
        (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
        (imagineType === 'video'
          ? 'Imagine submitted, but downloadable video is not ready yet.'
          : 'Imagine submitted, but downloadable media is not ready yet.'),
      attachments: [],
      pending: true,
      status: waited.status,
      error: 'media_not_ready',
      ...targetToResult(target),
    };
  }

  return {
    success: true,
    prompt: imaginePrompt,
    imagineType,
    response:
      (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
      (attachments.length > 0
        ? 'Imagine completed.'
        : 'Imagine submitted; no downloadable media detected yet.'),
    attachments,
    status: waited.status,
    ...targetToResult(target),
  };
};
