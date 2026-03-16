import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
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

const parseImagineType = (input: Record<string, unknown>): 'image' | 'video' => {
  const explicit = toNonEmptyString(input.imagineType)?.toLowerCase();
  if (explicit === 'video') return 'video';
  if (explicit === 'image') return 'image';
  const prompt = parsePrompt(input).toLowerCase();
  return /\b(video|clip|animate|animation|cinematic|motion|reel)\b/.test(prompt)
    ? 'video'
    : 'image';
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

const readMediaUrls = async (target: Target, reasonPrefix: string): Promise<string[]> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const urls = [];
        for (const el of Array.from(document.querySelectorAll('a[href], img[src], source[src], video[src]'))) {
          const href = el.getAttribute('href');
          const src = el.getAttribute('src');
          const value = normalize(href || src || '');
          if (!value) continue;
          if (/^https?:\/\//i.test(value)) urls.push(value);
        }
        return { urls: Array.from(new Set(urls)).slice(0, 120) };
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

const NOISE_URL_RE = /(profile-picture|avatar|favicon|logo|badge|icon)/i;
const VIDEO_URL_RE =
  /(\.mp4(\?|$)|\.webm(\?|$)|\.mov(\?|$)|\.m3u8(\?|$)|[\/_-]video([\/_.-]|$)|\/clips?\/|\/videos?\/)/i;
const IMAGE_URL_RE = /(\.png(\?|$)|\.jpe?g(\?|$)|\.gif(\?|$)|\.webp(\?|$)|preview-image)/i;

const mediaUrlScore = (url: string, imagineType: 'image' | 'video'): number => {
  if (NOISE_URL_RE.test(url)) return -100;
  const isVideo = VIDEO_URL_RE.test(url);
  const isImage = IMAGE_URL_RE.test(url);
  if (imagineType === 'video') {
    if (isVideo) return 100;
    if (isImage) return 5;
    return 0;
  }
  if (isImage) return 90;
  if (isVideo) return 20;
  return 10;
};

const waitForMediaUrls = async (
  target: Target,
  reasonPrefix: string,
  imagineType: 'image' | 'video',
  timeoutMs: number
): Promise<string[]> => {
  const started = Date.now();
  let bestImageFallback: string[] = [];
  while (Date.now() - started < timeoutMs) {
    const urls = await readMediaUrls(target, reasonPrefix);
    const ranked = urls
      .map(url => ({ url, score: mediaUrlScore(url, imagineType) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map(entry => entry.url);
    if (ranked.length > 0) {
      if (imagineType === 'video') {
        const videos = ranked.filter(url => VIDEO_URL_RE.test(url));
        if (videos.length > 0) return videos;
        if (bestImageFallback.length === 0) {
          bestImageFallback = ranked.filter(url => IMAGE_URL_RE.test(url)).slice(0, 3);
        }
      } else {
        return ranked;
      }
    }
    await sleep(1200);
  }
  // For video requests, returning image-only URLs causes false-positive "success".
  return imagineType === 'video' ? [] : bestImageFallback;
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
    .replace(/^[`"'(]+/, '')
    .replace(/[)`"',.;:]+$/, '')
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
      const completedPath = await waitForDownloadedFilePath(target, streamId, reasonPrefix, timeoutMs);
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

  await submitPrompt(target, imaginePrompt, reasonPrefix);
  const urls = await waitForMediaUrls(
    target,
    reasonPrefix,
    imagineType,
    uploaded.length > 0 ? 140_000 : 110_000
  );
  const attachments = urls.length > 0 ? await downloadFirstUrls(target, urls, reasonPrefix, 1) : [];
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
    ...targetToResult(target),
  };
};
