import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../web-sdk';
import { resolveSuppliedText } from '../../../web-sdk/supplied-text';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'gemini';
const BASE_URL = 'https://gemini.google.com/app';
const COMPOSER_SELECTORS = [
  'textarea',
  'div[contenteditable="true"]',
  'rich-textarea div[contenteditable="true"]',
];
const GEMINI_READY_CTA_PATTERNS = [
  'chat with gemini',
  'new chat',
  'start chatting',
  'try gemini',
] as const;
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
const DEFAULT_RESPONSE_TIMEOUT_MS = 20_000;
const DEFAULT_MEDIA_TIMEOUT_MS = 95_000;
const DEFAULT_IDLE_WAIT_MS = 2_500;
const DEFAULT_SETTLE_WAIT_MS = 7_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
const DOWNLOAD_POLL_INTERVAL_MS = 1_000;
const MEDIA_POLL_INTERVAL_MS = 1_200;

type Target = { tabId?: string | number; windowId?: string };
type GeminiResponseStatus = {
  response: string;
  mediaUrls: string[];
  loading: boolean;
  inProgress: boolean;
  ready: boolean;
  status: string;
  stopVisible: boolean;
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

const parseBoundedMs = (
  value: unknown,
  minMs: number,
  maxMs: number,
  fallbackMs: number
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallbackMs;
  return Math.max(minMs, Math.min(maxMs, Math.trunc(value)));
};

const firstDefined = (...values: unknown[]): unknown =>
  values.find(value => value !== undefined && value !== null);

const browserCall = async (
  action: string,
  args: Record<string, unknown>,
  reason: string,
  timeoutMs = 30_000
): Promise<Record<string, unknown>> => {
  const response = await runTool({
    toolName: 'p1_codex_browser',
    args: { action, ...args },
    reason,
    timeoutMs,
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

type GeminiPageState = {
  ready: boolean;
  signedIn: boolean;
  hasGoogleSignIn: boolean;
  hasReadyCta: boolean;
  hasRetryError: boolean;
  errorMessage: string;
  host: string;
  currentUrl: string;
};

type GeminiClickTarget = {
  x: number;
  y: number;
  kind: 'dismiss' | 'entry';
  href?: string;
};

const readGeminiPageState = async (
  target: Target,
  reasonPrefix: string
): Promise<GeminiPageState> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const selectors = ${JSON.stringify(COMPOSER_SELECTORS)};
        const ctaPatterns = ${JSON.stringify([...GEMINI_READY_CTA_PATTERNS])};
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const labelFor = (el) =>
          String(
            el?.getAttribute?.('aria-label') ||
              el?.getAttribute?.('title') ||
              el?.textContent ||
              ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
        const host = String(location.hostname || '').toLowerCase();
        const bodyText = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim();
        const bodyTextLower = bodyText.toLowerCase();
        const ready = selectors.some(selector =>
          Array.from(document.querySelectorAll(selector)).some(
            node => node instanceof HTMLElement && visible(node)
          )
        );
        const visibleControls = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        ).filter(node => node instanceof HTMLElement && visible(node));
        const labels = visibleControls.map(node => labelFor(node)).filter(Boolean);
        const hasGoogleSignIn = labels.some(
          label => label.includes('google') && /(continue|sign in|login|log in|use)/.test(label)
        );
        const hasReadyCta = labels.some(label =>
          ctaPatterns.some(pattern => label.includes(pattern))
        );
        const hasRetryError = /something went wrong|try again|refresh the page|unexpected error/.test(
          bodyTextLower
        );
        const signedIn = Boolean(
          ready ||
            hasReadyCta ||
            labels.some(label => label.includes('google account')) ||
            document.querySelector(
              'img[alt*="google account" i], img[alt*="profile" i], [aria-label*="google account" i], [aria-label*="profile" i], [data-account-email]'
            )
        );
        return {
          ready,
          signedIn,
          hasGoogleSignIn,
          hasReadyCta,
          hasRetryError,
          errorMessage: hasRetryError ? bodyText.slice(0, 240) : '',
          host,
          currentUrl: String(location.href || ''),
        };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: page state`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  let currentUrl = toNonEmptyString(result.currentUrl) || '';
  let host = toNonEmptyString(result.host) || '';
  const ready = result.ready === true;
  let signedIn = result.signedIn === true;
  let hasGoogleSignIn = result.hasGoogleSignIn === true;
  const hasReadyCta = result.hasReadyCta === true;
  const hasRetryError = result.hasRetryError === true;
  const errorMessage = toNonEmptyString(result.errorMessage) || '';

  const stateLooksIndeterminate =
    !currentUrl &&
    !host &&
    !ready &&
    !signedIn &&
    !hasGoogleSignIn &&
    !hasReadyCta &&
    !hasRetryError &&
    !errorMessage;

  if (stateLooksIndeterminate) {
    const urlPayload = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: 'window.location.href',
        timeout: 6_000,
      },
      `${reasonPrefix}: current url fallback`,
      12_000
    ).catch(() => ({}) as Record<string, unknown>);
    const urlResult =
      (urlPayload.returnValue as Record<string, unknown>) ||
      (urlPayload.result as Record<string, unknown>) ||
      urlPayload;
    const fallbackUrl =
      toNonEmptyString(urlResult.url) ||
      toNonEmptyString(urlResult.currentUrl) ||
      toNonEmptyString(urlResult.href) ||
      (typeof urlPayload.returnValue === 'string'
        ? toNonEmptyString(urlPayload.returnValue)
        : undefined) ||
      (typeof urlPayload.result === 'string' ? toNonEmptyString(urlPayload.result) : undefined) ||
      '';
    if (fallbackUrl) {
      currentUrl = fallbackUrl;
      try {
        host = new URL(fallbackUrl).hostname.toLowerCase();
      } catch {
        host = '';
      }
      const normalizedUrl = fallbackUrl.toLowerCase();
      const googleAuthUrl =
        host.includes('accounts.google.com') ||
        /\/signin|\/login|service=gemini|continue=https?:\/\/gemini\.google\.com/i.test(
          normalizedUrl
        );
      if (host.includes('gemini.google.com') && !googleAuthUrl) {
        signedIn = true;
      }
      if (googleAuthUrl) {
        hasGoogleSignIn = true;
      }
    }
  }

  return {
    ready,
    signedIn,
    hasGoogleSignIn,
    hasReadyCta,
    hasRetryError,
    errorMessage,
    host,
    currentUrl,
  };
};

const parsePrompt = (input: Record<string, unknown>): string =>
  resolveSuppliedText(input, 'prompt', 'message');

const promptLikelyRequestsMedia = (prompt: string, hasInputFiles: boolean): boolean => {
  const normalized = prompt.toLowerCase();
  if (!normalized) return false;
  if (
    /\b(image|photo|picture|illustration|render|poster|thumbnail|icon|avatar|edit|remix|stylize|generate|create)\b/.test(
      normalized
    )
  ) {
    return true;
  }
  if (!hasInputFiles) return false;
  return /\b(visual|variation|restyle|reference image|this image)\b/.test(normalized);
};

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

const composerVisible = async (target: Target, reasonPrefix: string): Promise<boolean> =>
  (await readGeminiPageState(target, reasonPrefix)).ready;

const extractHrefCandidate = (node: HTMLElement): string => {
  const directHref =
    node instanceof HTMLAnchorElement
      ? node.href
      : toNonEmptyString(node.getAttribute('href')) ||
        toNonEmptyString(node.getAttribute('data-href')) ||
        toNonEmptyString(node.getAttribute('data-url'));
  if (directHref) {
    return directHref;
  }
  const anchor = node.closest('a[href]');
  return anchor instanceof HTMLAnchorElement ? anchor.href : '';
};

const recoverGeminiEntry = async (target: Target, reasonPrefix: string): Promise<void> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const ctaPatterns = ${JSON.stringify([...GEMINI_READY_CTA_PATTERNS])};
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
          const asAny = el;
          if (typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const controls = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        );
        const findMatch = (patterns) =>
          controls.find(node => {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return false;
            const label = String(
              node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            return Boolean(label && patterns.some(pattern => label.includes(pattern)));
          });
        const dismiss = findMatch(['got it', 'dismiss', 'close', 'ok']);
        if (dismiss instanceof HTMLElement) {
          aglitNativeClick(dismiss);
          return { clicked: true, kind: 'dismiss' };
        }
        const cta = findMatch(ctaPatterns);
        if (cta instanceof HTMLElement) {
          aglitNativeClick(cta);
          return { clicked: true, kind: 'entry' };
        }
        return { clicked: false, kind: '' };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: recover entry`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  if (result.clicked === true) {
    await sleep(result.kind === 'dismiss' ? 500 : 1_200);
    const stateAfterDomClick = await readGeminiPageState(target, reasonPrefix).catch(() => ({
      ready: false,
      signedIn: false,
      hasGoogleSignIn: false,
      hasReadyCta: false,
      hasRetryError: false,
      errorMessage: '',
      host: '',
    }));
    if (
      stateAfterDomClick.ready ||
      (result.kind === 'dismiss' && !stateAfterDomClick.hasReadyCta) ||
      (result.kind === 'entry' && !stateAfterDomClick.hasReadyCta)
    ) {
      return;
    }
  }

  const clickTargetPayload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const ctaPatterns = ${JSON.stringify([...GEMINI_READY_CTA_PATTERNS])};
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
          const asAny = el;
          if (typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
          return el.getAttribute('aria-disabled') !== 'true';
        };
        const controls = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label], [title]')
        );
        const resolveTarget = (patterns, kind) => {
          for (const node of controls) {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
            const label = String(
              node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (!label || !patterns.some(pattern => label.includes(pattern))) continue;
            const rect = node.getBoundingClientRect();
            return {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
              kind,
              label,
              area: Math.max(1, Math.round(rect.width * rect.height)),
              href:
                (node instanceof HTMLAnchorElement ? node.href : '') ||
                node.getAttribute('href') ||
                node.getAttribute('data-href') ||
                node.getAttribute('data-url') ||
                node.closest('a[href]')?.getAttribute('href') ||
                '',
            };
          }
          return null;
        };
        const dismissTarget = resolveTarget(['got it', 'dismiss', 'close', 'ok'], 'dismiss');
        if (dismissTarget) return dismissTarget;
        const entryTargets = controls
          .map(node => {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return null;
            const label = String(
              node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
            if (!label || !ctaPatterns.some(pattern => label.includes(pattern))) return null;
            const rect = node.getBoundingClientRect();
            return {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
              kind: 'entry',
              label,
              area: Math.max(1, Math.round(rect.width * rect.height)),
              href:
                (node instanceof HTMLAnchorElement ? node.href : '') ||
                node.getAttribute('href') ||
                node.getAttribute('data-href') ||
                node.getAttribute('data-url') ||
                node.closest('a[href]')?.getAttribute('href') ||
                '',
            };
          })
          .filter(Boolean)
          .sort((a, b) => {
            const labelScore = target =>
              target.label.includes('chat with gemini') ? 3 : target.label.includes('new chat') ? 2 : 1;
            return labelScore(b) - labelScore(a) || b.area - a.area;
          });
        return entryTargets[0] || { x: 0, y: 0, kind: '' };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: recover entry target`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);
  const clickTarget = ((clickTargetPayload.returnValue as Record<string, unknown>) ||
    (clickTargetPayload.result as Record<string, unknown>) ||
    clickTargetPayload) as Record<string, unknown>;
  const x = typeof clickTarget.x === 'number' ? Math.trunc(clickTarget.x) : 0;
  const y = typeof clickTarget.y === 'number' ? Math.trunc(clickTarget.y) : 0;
  const kind =
    clickTarget.kind === 'dismiss' ? 'dismiss' : clickTarget.kind === 'entry' ? 'entry' : '';
  const href = toNonEmptyString(clickTarget.href);
  if (kind === 'entry' && href) {
    await browserCall(
      'navigate',
      {
        ...toTargetArgs(target),
        url: href,
        background: true,
        active: false,
      },
      `${reasonPrefix}: recover entry href`,
      15_000
    ).catch(() => ({}) as Record<string, unknown>);
    await sleep(2_000);
    return;
  }
  if (x > 0 && y > 0 && kind) {
    await browserCall(
      'click',
      {
        ...toTargetArgs(target),
        x,
        y,
        active: kind === 'entry',
        background: kind === 'entry' ? false : true,
      },
      `${reasonPrefix}: recover entry click`,
      15_000
    ).catch(() => ({}) as Record<string, unknown>);
    await sleep(kind === 'dismiss' ? 600 : 2_000);
  }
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
            aglitNativeClick(node);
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

const readGeminiResponseStatus = async (
  target: Target,
  reasonPrefix: string
): Promise<GeminiResponseStatus> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const lower = (value) => normalize(value).toLowerCase();
        const sanitizeText = (value) => {
          const text = normalize(value);
          if (!text) return '';
          if (
            text.includes("(function(){'use strict'") ||
            text.includes('this.gbar_=this.gbar_||{};') ||
            text.includes('WIZ_global_data')
          ) {
            return '';
          }
          return text;
        };
        const toAbsolute = (value) => {
          const raw = normalize(value);
          if (!raw) return '';
          try {
            return new URL(raw, location.href).toString();
          } catch {
            return raw;
          }
        };
        const dedupe = (values) => {
          const out = [];
          const seen = new Set();
          for (const value of values) {
            const absolute = toAbsolute(value);
            if (!absolute || seen.has(absolute)) continue;
            seen.add(absolute);
            out.push(absolute);
          }
          return out;
        };
        const isVisible = (el) => {
          if (!el || !(el instanceof Element)) return false;
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== 'hidden' &&
            style.display !== 'none'
          );
        };
        const looksLikeNoise = (value) =>
          /avatar|profile|favicon|logo|emoji|icon|gemini_sparkle|lamda\/images|googleusercontent\.com\/a\//i.test(
            lower(value)
          );
        const collectUrls = (root) => {
          if (!root || !(root instanceof Element)) return [];
          const out = [];
          const selectors = [
            'img[src]',
            'img[srcset]',
            'video[src]',
            'video source[src]',
            'audio[src]',
            'audio source[src]',
            'source[src]',
            'a[href]',
            '[data-url]',
            '[data-src]',
            '[data-href]',
            '[data-download-url]',
          ];
          for (const selector of selectors) {
            for (const node of Array.from(root.querySelectorAll(selector))) {
              const attrs = ['src', 'srcset', 'href', 'data-url', 'data-src', 'data-href', 'data-download-url'];
              for (const attr of attrs) {
                const raw = node.getAttribute ? node.getAttribute(attr) : '';
                if (!raw) continue;
                if (attr === 'srcset') {
                  const first = String(raw).split(',')[0]?.trim()?.split(/\s+/)[0];
                  if (first) out.push(first);
                  continue;
                }
                out.push(raw);
              }
              const directSrc = node.currentSrc || node.src || '';
              if (directSrc) out.push(directSrc);
            }
          }
          return out;
        };
        const responseRoots = Array.from(
          document.querySelectorAll(
            'model-response, [data-message-author-role="assistant"], [data-response], .response-content, .message-content, [data-testid*="response" i], article'
          )
        );
        const scopedRoot = (() => {
          for (let index = responseRoots.length - 1; index >= 0; index -= 1) {
            const root = responseRoots[index];
            const text = sanitizeText(root?.innerText || root?.textContent || '');
            const hasMedia = Boolean(root?.querySelector?.('img, video, audio, source, a[href], canvas'));
            if (hasMedia || text) return root;
          }
          return responseRoots.length > 0 ? responseRoots[responseRoots.length - 1] : null;
        })();
        const pageRoot = document.querySelector('main') || document.body;
        const responseText = sanitizeText(
          scopedRoot?.innerText || scopedRoot?.textContent || pageRoot?.innerText || ''
        );
        const pageText = sanitizeText(pageRoot?.innerText || '');
        const mediaUrls = dedupe([
          ...collectUrls(scopedRoot),
          ...(scopedRoot ? [] : collectUrls(pageRoot)),
        ]).filter(url => !!url && !looksLikeNoise(url));

        const controls = Array.from(document.querySelectorAll('button, [role="button"]'));
        const stopNode = controls.find(el => {
          if (!isVisible(el)) return false;
          const label = lower([
            el.textContent || '',
            el.getAttribute('aria-label') || '',
            el.getAttribute('title') || '',
          ].join(' '));
          if (!label) return false;
          if (!/stop|generating|stop response/.test(label)) return false;
          if (el.getAttribute('aria-disabled') === 'true') return false;
          return !(el.disabled === true);
        });
        const loadingNodes = Array.from(
          document.querySelectorAll(
            '[aria-busy="true"], [role="progressbar"], [data-testid*="loading" i], [data-testid*="streaming" i], [class*="spinner" i], [class*="loading" i]'
          )
        ).some(node => {
          if (!(node instanceof Element) || !isVisible(node)) return false;
          const text = lower(node.textContent || '');
          return !text || /upload|attach|processing|loading|preparing|generating|creating|working/.test(text);
        });
        const loadingTextVisible =
          /loading|generating|creating image|making image|working on it|rendering/i.test(pageText);
        const inProgress = Boolean((stopNode || loadingNodes || loadingTextVisible) && mediaUrls.length === 0);
        const ready = Boolean(mediaUrls.length > 0 || (!inProgress && responseText));

        return {
          response: responseText ? responseText.slice(0, 4000) : '',
          mediaUrls: mediaUrls.slice(0, 64),
          loading: inProgress,
          inProgress,
          ready,
          status: inProgress ? 'generating' : ready ? 'ready' : 'idle',
          stopVisible: Boolean(stopNode),
        };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: read response status`,
    12_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;
  return {
    response: toNonEmptyString(result.response) || '',
    mediaUrls: Array.isArray(result.mediaUrls)
      ? result.mediaUrls.filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        )
      : [],
    loading: result.loading === true,
    inProgress: result.inProgress === true,
    ready: result.ready === true,
    status: toNonEmptyString(result.status) || 'unknown',
    stopVisible: result.stopVisible === true,
  };
};

const GEMINI_NOISE_MEDIA_RE =
  /(avatar|profile(?:[_-]?images?)?|profile-picture|favicon|apple-touch-icon|logo|badge|gravatar|gemini_sparkle|lamda\/images|googleusercontent\.com\/a\/)/i;
const GEMINI_MEDIA_EXT_RE =
  /\.(png|jpe?g|webp|gif|bmp|svg|mp4|mov|webm|m4v|m3u8|mp3|wav|m4a|aac|ogg)(\?|#|$)/i;

const isGeminiSignalMediaUrl = (url: string): boolean => {
  const normalized = url.toLowerCase();
  if (!normalized || GEMINI_NOISE_MEDIA_RE.test(normalized)) return false;
  if (/^(blob:|data:image\/|data:video\/|data:audio\/)/i.test(normalized)) return true;
  if (!/^https?:\/\//i.test(normalized)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathAndQuery = `${parsed.pathname.toLowerCase()}${parsed.search.toLowerCase()}`;
    if (GEMINI_MEDIA_EXT_RE.test(pathAndQuery)) return true;
    if (
      /googleusercontent\.com|gstatic\.com|ggpht\.com|googleapis\.com|gemini\.google\.com/.test(
        host
      ) &&
      /image|photo|media|generated|artifact|download|blob|usercontent|render|thumbnail|preview/.test(
        pathAndQuery
      )
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
};

const isGeminiDeterministicDownloadUrl = (url: string): boolean => {
  const normalized = url.toLowerCase();
  if (!/^https?:\/\//i.test(normalized)) return false;
  if (GEMINI_NOISE_MEDIA_RE.test(normalized)) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathAndQuery = `${parsed.pathname.toLowerCase()}${parsed.search.toLowerCase()}`;
    if (GEMINI_MEDIA_EXT_RE.test(pathAndQuery)) return true;
    if (/googleusercontent\.com|ggpht\.com/.test(host)) return true;
    if (
      /gemini\.google\.com|gstatic\.com|googleapis\.com/.test(host) &&
      /image|photo|media|generated|artifact|download|blob|render/.test(pathAndQuery)
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
};

const selectFreshMediaUrls = (
  urls: string[],
  excludeUrls?: ReadonlySet<string>,
  filter: (url: string) => boolean = isGeminiSignalMediaUrl
): string[] => {
  const filtered = urls.filter(filter);
  if (!excludeUrls || excludeUrls.size === 0) return filtered;
  return filtered.filter(url => !excludeUrls.has(url));
};

const waitForGeminiCompletion = async (
  target: Target,
  reasonPrefix: string,
  options: {
    timeoutMs: number;
    idleMs: number;
    settleMs: number;
    expectMedia: boolean;
    baselineUrls: ReadonlySet<string>;
  }
): Promise<{
  response: string;
  status: string;
  inProgress: boolean;
  ready: boolean;
  mediaUrls: string[];
  freshMediaUrls: string[];
  sawInProgress: boolean;
  timedOut: boolean;
}> => {
  const timeoutMs = Math.max(0, options.timeoutMs);
  const deadline = Date.now() + timeoutMs;
  let lastResult: GeminiResponseStatus = {
    response: '',
    mediaUrls: [],
    loading: false,
    inProgress: false,
    ready: false,
    status: 'unknown',
    stopVisible: false,
  };
  let lastFreshMediaUrls: string[] = [];
  let sawInProgress = false;
  let idleSince = 0;
  let urlsSignature = '';
  let urlsChangedAt = 0;

  while (Date.now() < deadline) {
    const result = await readGeminiResponseStatus(target, reasonPrefix);
    lastResult = result;
    const now = Date.now();

    const freshSignalUrls = selectFreshMediaUrls(result.mediaUrls, options.baselineUrls);
    lastFreshMediaUrls = freshSignalUrls;

    if (result.inProgress || result.loading || result.stopVisible) {
      sawInProgress = true;
      idleSince = 0;
    } else if (!idleSince) {
      idleSince = now;
    }

    const signature = freshSignalUrls.length ? [...freshSignalUrls].sort().join('|') : '';
    if (signature !== urlsSignature) {
      urlsSignature = signature;
      urlsChangedAt = now;
    }

    const idleForMs = idleSince > 0 ? now - idleSince : 0;
    const urlsStable =
      urlsSignature.length > 0 &&
      urlsChangedAt > 0 &&
      now - urlsChangedAt >= Math.max(0, options.settleMs);

    if (!options.expectMedia) {
      if (!result.inProgress && result.ready) {
        return {
          response: result.response,
          status: result.status,
          inProgress: result.inProgress,
          ready: result.ready,
          mediaUrls: result.mediaUrls,
          freshMediaUrls: lastFreshMediaUrls,
          sawInProgress,
          timedOut: false,
        };
      }
    } else if (!result.inProgress && freshSignalUrls.length > 0 && idleForMs >= options.idleMs) {
      if (urlsStable || now + MEDIA_POLL_INTERVAL_MS >= deadline) {
        return {
          response: result.response,
          status: result.status,
          inProgress: result.inProgress,
          ready: result.ready,
          mediaUrls: result.mediaUrls,
          freshMediaUrls: lastFreshMediaUrls,
          sawInProgress,
          timedOut: false,
        };
      }
    }

    await sleep(MEDIA_POLL_INTERVAL_MS);
  }

  return {
    response: lastResult.response,
    status: lastResult.status,
    inProgress: lastResult.inProgress,
    ready: lastResult.ready,
    mediaUrls: lastResult.mediaUrls,
    freshMediaUrls: lastFreshMediaUrls,
    sawInProgress,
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
          aglitNativeClick(preferred);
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
  baselineUrls: ReadonlySet<string>,
  timeoutMs: number
): Promise<string[]> => {
  const clicked = await clickDownloadControl(target, reasonPrefix);
  if (!clicked) return [];
  await sleep(1_500);
  const rescanned = await readGeminiResponseStatus(target, `${reasonPrefix}: post-download-scan`);
  const mediaUrls = selectFreshMediaUrls(
    rescanned.mediaUrls,
    baselineUrls,
    isGeminiDeterministicDownloadUrl
  );
  if (mediaUrls.length === 0) return [];
  return await downloadFirstUrls(target, mediaUrls, `${reasonPrefix}: post-download`, 1, timeoutMs);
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
  let pageState = await readGeminiPageState(target, reasonPrefix);
  if (pageState.hasRetryError) {
    await recoverGeminiEntry(target, reasonPrefix);
    pageState = await readGeminiPageState(target, reasonPrefix);
    if (pageState.hasRetryError) {
      await browserCall(
        'navigate',
        {
          ...toTargetArgs(target),
          url: BASE_URL,
          background: true,
          active: false,
        },
        `${reasonPrefix}: recover retry error navigate`,
        15_000
      ).catch(() => ({}) as Record<string, unknown>);
      await sleep(1_500);
      pageState = await readGeminiPageState(target, reasonPrefix);
    }
    if (pageState.hasRetryError) {
      target = await ensureTab({ tabId: undefined, windowId: undefined }, BASE_URL, reasonPrefix);
      await sleep(1_200);
      pageState = await readGeminiPageState(target, reasonPrefix);
    }
  }
  if (pageState.hasReadyCta) {
    await recoverGeminiEntry(target, reasonPrefix);
    pageState = await readGeminiPageState(target, reasonPrefix);
  }
  const ready = pageState.ready;
  if (!ready) {
    return {
      response: pageState.signedIn
        ? pageState.hasRetryError
          ? 'Gemini is signed in but the app is showing a recoverable error page.'
          : 'Gemini is signed in but the message composer is not ready yet.'
        : 'Gemini requires sign-in before sending prompts.',
      attachments: [],
      error: pageState.signedIn ? 'composer_not_ready' : 'not_logged_in',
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

  if (!prompt) {
    return {
      success: true,
      prompt,
      response: uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s).` : 'Ready.',
      attachments: uploaded,
      ...targetToResult(target),
    };
  }

  const expectsMedia = promptLikelyRequestsMedia(prompt, uploaded.length > 0);
  const responseTimeoutMs = parseBoundedMs(
    firstDefined(
      context.input.responseTimeoutMs,
      context.input.resultTimeoutMs,
      context.input.generationTimeoutMs,
      context.input.generationResultTimeoutMs
    ),
    5_000,
    180_000,
    expectsMedia ? DEFAULT_MEDIA_TIMEOUT_MS : DEFAULT_RESPONSE_TIMEOUT_MS
  );
  const settleMs = parseBoundedMs(
    firstDefined(context.input.resultSettleMs, context.input.settleWaitMs, context.input.settleMs),
    1_000,
    30_000,
    DEFAULT_SETTLE_WAIT_MS
  );
  const idleMs = parseBoundedMs(
    firstDefined(context.input.resultIdleMs, context.input.idleWaitMs, context.input.idleMs),
    0,
    15_000,
    DEFAULT_IDLE_WAIT_MS
  );
  const downloadTimeoutMs = parseBoundedMs(
    firstDefined(context.input.downloadResultTimeoutMs, context.input.downloadTimeoutMs),
    5_000,
    90_000,
    DEFAULT_DOWNLOAD_TIMEOUT_MS
  );

  const baselineStatus = await readGeminiResponseStatus(target, `${reasonPrefix}: baseline status`);
  const baselineMediaUrls = new Set(
    baselineStatus.mediaUrls.filter(url => isGeminiSignalMediaUrl(url))
  );

  await submitPrompt(target, prompt, reasonPrefix);

  const completion = await waitForGeminiCompletion(target, reasonPrefix, {
    timeoutMs: responseTimeoutMs,
    idleMs,
    settleMs,
    expectMedia: expectsMedia,
    baselineUrls: baselineMediaUrls,
  });
  const response = completion.response || '';

  if (expectsMedia) {
    if (completion.inProgress || completion.freshMediaUrls.length === 0) {
      return {
        success: false,
        prompt,
        response:
          (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
          (response ||
            (completion.timedOut
              ? 'Gemini image generation is still running.'
              : 'Gemini image generation is not complete yet.')),
        attachments: [],
        pending: true,
        status: completion.status,
        error: 'media_not_ready',
        ...targetToResult(target),
      };
    }

    const mediaUrls = selectFreshMediaUrls(
      completion.freshMediaUrls,
      undefined,
      isGeminiDeterministicDownloadUrl
    );
    let attachments =
      mediaUrls.length > 0
        ? await downloadFirstUrls(target, mediaUrls, reasonPrefix, 1, downloadTimeoutMs)
        : [];
    if (attachments.length === 0) {
      attachments = await tryDownloadFromPageControls(
        target,
        reasonPrefix,
        baselineMediaUrls,
        downloadTimeoutMs
      );
    }
    if (attachments.length === 0) {
      return {
        success: true,
        prompt,
        response:
          (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
          (response || 'Gemini media generation completed and is visibly present in the chat.'),
        attachments: [],
        status: completion.status,
        ...targetToResult(target),
      };
    }

    return {
      success: true,
      prompt,
      response:
        (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
        (response || 'Gemini media generation completed.'),
      attachments,
      status: completion.status,
      ...targetToResult(target),
    };
  }

  return {
    success: true,
    prompt,
    response:
      (uploaded.length > 0 ? `Uploaded ${uploaded.length} file(s). ` : '') +
      (response || 'Message submitted.'),
    attachments: [],
    status: completion.status,
    ...targetToResult(target),
  };
};
