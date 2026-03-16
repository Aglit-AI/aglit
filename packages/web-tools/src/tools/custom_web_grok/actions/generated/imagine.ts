import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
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

const parseImagineType = (input: Record<string, unknown>): 'image' | 'video' => {
  const explicit = toNonEmptyString(input.imagineType)?.toLowerCase();
  if (explicit === 'video') return 'video';
  if (explicit === 'image') return 'image';
  const prompt = parsePrompt(input).toLowerCase();
  return /\b(video|clip|animate|animation|cinematic|motion)\b/.test(prompt) ? 'video' : 'image';
};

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

const waitForMediaUrls = async (
  target: Target,
  reasonPrefix: string,
  imagineType: 'image' | 'video',
  timeoutMs: number
): Promise<string[]> => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const urls = await readMediaUrls(target, reasonPrefix);
    const filtered = urls.filter(url => {
      if (imagineType === 'video') {
        return /video|mp4|webm|x\.com|twimg|grok/i.test(url);
      }
      return /image|png|jpe?g|gif|webp|x\.com|twimg|grok/i.test(url);
    });
    if (filtered.length > 0) return filtered;
    await sleep(1200);
  }
  return [];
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
        { ...toTargetArgs(target), url, suggestFilenameFromUrl: true },
        `${reasonPrefix}: download`,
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

  const imaginePrompt = prompt
    ? /^\/imagine\b/i.test(prompt)
      ? prompt
      : `/imagine ${prompt}`
    : imagineType === 'video'
      ? '/imagine create a short cinematic clip'
      : '/imagine generate a high quality image';

  await submitPrompt(target, imaginePrompt, reasonPrefix);
  const urls = await waitForMediaUrls(
    target,
    reasonPrefix,
    imagineType,
    uploaded.length > 0 ? 140_000 : 110_000
  );
  const attachments = urls.length > 0 ? await downloadFirstUrls(target, urls, reasonPrefix, 1) : [];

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
