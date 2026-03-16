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

const downloadFirstUrls = async (
  target: Target,
  urls: string[],
  reasonPrefix: string,
  limit = 1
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
      const path =
        toNonEmptyString(result.filePath) ||
        toNonEmptyString(result.savedPath) ||
        toNonEmptyString(result.downloadPath) ||
        toNonEmptyString(result.path);
      if (path) attachments.push(path);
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
  const extracted = await waitForAssistantAndUrls(target, reasonPrefix, waitMs);
  const mediaUrls = extracted.urls.filter(url => mediaUrlScore(url) >= 3);
  const attachments =
    mediaUrls.length > 0 ? await downloadFirstUrls(target, mediaUrls, reasonPrefix, 1) : [];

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
