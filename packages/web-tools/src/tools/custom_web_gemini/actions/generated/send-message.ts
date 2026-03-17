import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'gemini';
const BASE_URL = 'https://gemini.google.com/app';
const COMPOSER_SELECTORS = [
  'textarea',
  'div[contenteditable="true"]',
  'rich-textarea div[contenteditable="true"]',
];
const FILE_SELECTORS = [
  'main input[type="file"]',
  'main input[type="file"][accept*="image" i]',
  'main input[type="file"][accept*="audio" i]',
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
const UPLOAD_EVIDENCE_SELECTORS = [
  'main [data-testid*="attachment" i]',
  'main [data-testid*="file" i]',
  'main [aria-label*="attachment" i]',
  'main [aria-label*="uploaded" i]',
  'main img[src^="blob:"]',
  'main img[src*="googleusercontent"]',
  'main a[href^="blob:"]',
  'main [data-file-name]',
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
        if (host.includes('accounts.google.com')) {
          return { ok: false, host, reason: 'google_sign_in_page' };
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

const verifyUploadedFilesVisible = async (
  target: Target,
  reasonPrefix: string,
  minimumCount: number
): Promise<boolean> => {
  if (minimumCount <= 0) return true;
  const started = Date.now();
  while (Date.now() - started < 12_000) {
    const payload = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const selectors = ${JSON.stringify(UPLOAD_EVIDENCE_SELECTORS)};
          const visible = (el) => {
            try {
              const rect = el.getBoundingClientRect();
              const style = window.getComputedStyle(el);
              return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
            } catch {
              return true;
            }
          };
          let count = 0;
          for (const selector of selectors) {
            const nodes = Array.from(document.querySelectorAll(selector));
            count += nodes.filter((node) => node instanceof HTMLElement && visible(node)).length;
          }
          return { count };
        })()`,
        timeout: 6_000,
      },
      `${reasonPrefix}: verify uploaded files`,
      12_000
    ).catch(() => ({}) as Record<string, unknown>);
    const result =
      (payload.returnValue as Record<string, unknown>) ||
      (payload.result as Record<string, unknown>) ||
      payload;
    const count =
      typeof result.count === 'number' && Number.isFinite(result.count)
        ? Math.trunc(result.count)
        : 0;
    if (count >= minimumCount) {
      return true;
    }
    await sleep(1_000);
  }
  return false;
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

const readResponse = async (target: Target, reasonPrefix: string): Promise<string> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const nodes = Array.from(document.querySelectorAll('message-content, [data-response-id], article, main'));
        return { response: normalize(nodes.length ? nodes[nodes.length - 1].textContent : '') };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: read response`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return toNonEmptyString(result.response) || '';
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
      response: 'Gemini requires sign-in before sending prompts.',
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
  if (uploaded.length > 0) {
    const visible = await verifyUploadedFilesVisible(target, reasonPrefix, 1);
    if (!visible) {
      return {
        success: false,
        response: 'Gemini did not show the uploaded file(s) in the composer.',
        attachments: [],
        error: 'attachment_upload_not_visible',
        ...targetToResult(target),
      };
    }
  }

  if (prompt) {
    await submitPrompt(target, prompt, reasonPrefix);
  }

  await sleep(uploaded.length > 0 ? 10_000 : 6_000);
  const response = await readResponse(target, reasonPrefix);

  return {
    success: true,
    prompt,
    response:
      (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
      (response || 'Message submitted.'),
    attachments: uploaded,
    ...targetToResult(target),
  };
};
