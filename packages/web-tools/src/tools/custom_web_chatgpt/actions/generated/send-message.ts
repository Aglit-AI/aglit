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
        const assistantNodes = Array.from(document.querySelectorAll('[data-message-author-role="assistant"], article, main'));
        const response = normalize(assistantNodes.length ? assistantNodes[assistantNodes.length - 1].textContent : '');
        const urls = [];
        for (const el of Array.from(document.querySelectorAll('a[href], img[src], source[src], video[src]'))) {
          const href = el.getAttribute('href');
          const src = el.getAttribute('src');
          const value = normalize(href || src || '');
          if (!value) continue;
          if (/^https?:\/\//i.test(value)) urls.push(value);
        }
        return { response, urls: Array.from(new Set(urls)).slice(0, 40) };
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

const mediaUrlScore = (url: string): number => {
  const normalized = url.toLowerCase();
  let score = 0;
  if (/openai|oaidalle|chatgpt|chat\.openai|cdn\.openai|openaiusercontent/.test(normalized))
    score += 4;
  if (/blob\.core\.windows\.net|azureedge|amazonaws|cloudfront/.test(normalized)) score += 2;
  if (/image|png|jpg|jpeg|webp|gif|video|mp4|mov|webm/.test(normalized)) score += 2;
  if (/download|attachment|file/.test(normalized)) score += 1;
  return score;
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
    const ranked = current.urls
      .map(url => ({ url, score: mediaUrlScore(url) }))
      .sort((a, b) => b.score - a.score);
    if (ranked.length > 0 && ranked[0]?.score >= 3) {
      return { response: current.response, urls: ranked.map(entry => entry.url) };
    }
    await sleep(1_500);
  }

  const fallbackRanked = latest.urls
    .map(url => ({ url, score: mediaUrlScore(url) }))
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.url);
  return { response: latest.response, urls: fallbackRanked };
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
        {
          ...toTargetArgs(target),
          url,
          suggestFilenameFromUrl: true,
        },
        `${reasonPrefix}: download media`,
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
      ? Math.max(1_500, Math.min(180_000, Math.trunc(waitMsRaw)))
      : uploaded.length > 0
        ? 70_000
        : 6_000;
  let extracted = await waitForAssistantAndUrls(target, reasonPrefix, waitMs);
  const mediaUrls = extracted.urls.filter(url => mediaUrlScore(url) >= 3);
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
        ? Math.max(3_000, Math.min(90_000, Math.trunc(settleWaitMsRaw)))
        : uploaded.length > 0
          ? 45_000
          : 20_000;
    const settled = await waitForAssistantAndUrls(target, `${reasonPrefix}: settle`, settleWaitMs);
    if (settled.response) {
      extracted = settled;
    }
    const settledMediaUrls = settled.urls.filter(url => mediaUrlScore(url) >= 3);
    if (settledMediaUrls.length > 0) {
      attachments = await downloadFirstUrls(target, settledMediaUrls, reasonPrefix, 1);
    }
  }

  if (expectedMedia && attachments.length === 0) {
    const pending = assistantTextLooksInProgress(extracted.response);
    return {
      success: false,
      prompt,
      response:
        (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
        (pending
          ? 'ChatGPT is still generating media; downloadable output is not ready yet.'
          : 'ChatGPT did not expose downloadable media for this request.'),
      attachments: [],
      error: pending ? 'media_still_generating' : 'media_not_detected',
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
