import fs from 'node:fs';
import { runTool, sleep, unwrapToolResult } from '../../../../web-sdk';
import type { GeneratedActionContext, GeneratedActionResult } from './types';

const APP_ID = 'suno';
const BASE_URL = 'https://suno.com/create';
const COMPOSER_SELECTORS = [
  'textarea[placeholder*="Describe" i]',
  'textarea[aria-label*="describe" i]',
  'textarea[name*="description" i]',
  'main textarea',
  'textarea',
  'input[type="text"]',
  '[role="textbox"]',
  'div[contenteditable="true"]',
];
const PROMPT_COMPOSER_SELECTORS = [
  'textarea[placeholder*="describe" i]',
  'textarea[aria-label*="describe" i]',
  'textarea[name*="description" i]',
  'main [role="textbox"]',
  'main div[contenteditable="true"]',
  'main textarea',
  'main input[type="text"]',
];
const FILE_SELECTORS = [
  'main input[type="file"][accept*="audio" i]',
  'main input[type="file"][accept*="video" i]',
  'input[type="file"]',
];
const CREATE_BUTTON_SELECTORS = [
  'button[aria-label="Create song"]',
  'button[aria-label*="create song" i]',
  'button[data-testid*="create-song" i]',
  'main form button[type="submit"]',
  'main button[type="submit"]',
  'main button[aria-label*="create" i]',
  'main button[data-testid*="create" i]',
];

const DEFAULT_GENERATION_TIMEOUT_MS = 120_000;
const DEFAULT_UPLOAD_GENERATION_TIMEOUT_MS = 180_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 1_500;
const DOWNLOAD_POLL_INTERVAL_MS = 1_000;

const NOISE_URL_RE =
  /(avatar|profile|favicon|logo|icon|badge|apple-touch-icon|thumbnail|thumb|cover-art|sil-\d+\.mp3|silent|silence)/i;
const SONG_URL_RE = /\/song\/[a-z0-9-]+/i;
const AUDIO_URL_RE =
  /(\.mp3(\?|$)|\.wav(\?|$)|\.m4a(\?|$)|\.ogg(\?|$)|\.flac(\?|$)|\/audio\/|\/stream\/|\/playback\/|\/rendered\/|\/song\/[^/?#]+\/audio)/i;

type Target = { tabId?: string | number; windowId?: string };

type SongArgs = {
  lyrics?: string;
  style?: string;
  title?: string;
  instrumental?: boolean;
};

type ArgApplyState = {
  lyrics: 'set' | 'empty' | 'not_found';
  style: 'set' | 'empty' | 'not_found';
  title: 'set' | 'empty' | 'not_found';
  instrumental: 'not_requested' | 'on' | 'off' | 'requested_on' | 'requested_off' | 'not_found';
};

type SunoScanState = {
  response: string;
  urls: string[];
  songUrls: string[];
  matchedSongUrls: string[];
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

const parseBoundedMs = (
  value: unknown,
  minMs: number,
  maxMs: number,
  fallbackMs: number
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallbackMs;
  return Math.max(minMs, Math.min(maxMs, Math.trunc(value)));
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

const toUrlKey = (value: string): string => {
  try {
    const parsed = new URL(value);
    return `${parsed.origin.toLowerCase()}${parsed.pathname.toLowerCase()}`;
  } catch {
    return '';
  }
};

const toUrlKeySet = (urls: string[]): Set<string> => {
  const out = new Set<string>();
  for (const url of urls) {
    const key = toUrlKey(url);
    if (key) out.add(key);
  }
  return out;
};

const filterFreshUrls = (urls: string[], existingUrlKeys: Set<string>): string[] =>
  urls.filter(url => {
    const key = toUrlKey(url);
    return key ? !existingUrlKeys.has(key) : true;
  });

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

const parseSongArgs = (input: Record<string, unknown>): SongArgs => ({
  lyrics:
    toNonEmptyString(input.lyrics) ||
    toNonEmptyString(input.lyricsText) ||
    toNonEmptyString(input.lyrics_text) ||
    toNonEmptyString(input.songLyrics) ||
    toNonEmptyString(input.song_lyrics),
  style:
    toNonEmptyString(input.style) ||
    toNonEmptyString(input.styleText) ||
    toNonEmptyString(input.style_text),
  title:
    toNonEmptyString(input.title) ||
    toNonEmptyString(input.songTitle) ||
    toNonEmptyString(input.song_title),
  instrumental: typeof input.instrumental === 'boolean' ? input.instrumental : undefined,
});

const parseBooleanFlag = (value: unknown): boolean =>
  value === true || value === 'true' || value === '1' || value === 1;

const looksLikeInstructionText = (value: string): boolean => {
  const normalized = value.toLowerCase().trim();
  if (!normalized) return false;
  const instructionTerms =
    /\b(create|generate|make|use|transform|style|vibe|genre|tempo|mood|no text|no logo|watermark|download|instrumental)\b/;
  const newlineCount = (value.match(/\n/g) || []).length;
  const punctuationDensity = (value.match(/[,.!?;:]/g) || []).length / Math.max(value.length, 1);
  const likelyNaturalLyrics =
    newlineCount >= 2 || (newlineCount >= 1 && value.length < 220) || punctuationDensity > 0.04;
  return instructionTerms.test(normalized) && !likelyNaturalLyrics;
};

const normalizeSongArgs = (songArgs: SongArgs, prompt: string): SongArgs => {
  const normalized: SongArgs = { ...songArgs };
  const promptText = toNonEmptyString(prompt);
  if (!normalized.style && promptText) {
    normalized.style = promptText;
  }
  if (
    normalized.lyrics &&
    !normalized.style &&
    normalized.lyrics.length <= 140 &&
    !/\n/.test(normalized.lyrics) &&
    looksLikeInstructionText(normalized.lyrics)
  ) {
    normalized.style = normalized.lyrics;
    normalized.lyrics = undefined;
  }
  return normalized;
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
    'imagePath',
    'imageFilePath',
    'audioPath',
    'audioPaths',
    'audioFilePath',
    'audioFilePaths',
    'audioInputPath',
    'audioInputPaths',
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
        if (host.includes('accounts.google.com') || !host.includes('suno.com')) {
          return { ok: false, host, reason: 'not_on_suno_app' };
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

const applySongArgs = async (
  target: Target,
  songArgs: SongArgs,
  reasonPrefix: string
): Promise<ArgApplyState> => {
  const state: ArgApplyState = {
    lyrics: 'empty',
    style: 'empty',
    title: 'empty',
    instrumental: 'not_requested',
  };

  const focusAndMarkField = async (
    marker: string,
    selectors: string[],
    keywords: string[]
  ): Promise<boolean> => {
    const payload = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const marker = ${JSON.stringify(marker)};
          const selectors = ${JSON.stringify(selectors)};
          const keywords = ${JSON.stringify(keywords)}.map((value) => String(value || '').toLowerCase());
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
            if (asAny && typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
            return el.getAttribute('aria-disabled') !== 'true';
          };
          const labelOf = (el) => {
            if (!(el instanceof HTMLElement)) return '';
            const own = String(
              el.getAttribute('aria-label') ||
                el.getAttribute('placeholder') ||
                el.getAttribute('name') ||
                el.getAttribute('id') ||
                el.getAttribute('data-testid') ||
                ''
            );
            const id = el.getAttribute('id');
            const linked =
              id && typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? document.querySelector('label[for="' + CSS.escape(id) + '"]')
                : null;
            const container = el.closest('label, [data-testid], [role="group"], section, article, div');
            return String(
              own +
                ' ' +
                ((linked instanceof HTMLElement ? linked.textContent : '') || '') +
                ' ' +
                ((container instanceof HTMLElement ? container.textContent : '') || '')
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
          };
          const editors = Array.from(
            document.querySelectorAll(
              'textarea, input[type="text"], [role="textbox"], [contenteditable="true"]'
            )
          ).filter((node) => node instanceof HTMLElement && visible(node) && enabled(node));
          for (const node of Array.from(document.querySelectorAll('[data-aglit-suno-field]'))) {
            node.removeAttribute('data-aglit-suno-field');
          }

          const mark = (node) => {
            if (!(node instanceof HTMLElement)) return false;
            node.setAttribute('data-aglit-suno-field', marker);
            node.focus?.();
            return true;
          };

          for (const selector of selectors) {
            const hit = Array.from(document.querySelectorAll(selector)).find(
              (node) => node instanceof HTMLElement && visible(node) && enabled(node)
            );
            if (mark(hit)) return { found: true, strategy: 'selector' };
          }

          const scored = editors
            .map((node) => {
              if (!(node instanceof HTMLElement)) return { node, score: -1 };
              const label = labelOf(node);
              let score = 0;
              for (const keyword of keywords) {
                if (label.includes(keyword)) score += 6;
              }
              if (node instanceof HTMLTextAreaElement) score += 2;
              if (node.getAttribute('contenteditable') === 'true') score += 1;
              if (node instanceof HTMLInputElement && node.type === 'text') score += 1;
              return { node, score };
            })
            .sort((a, b) => b.score - a.score);
          const best = scored.find((entry) => entry.score >= 6)?.node;
          if (mark(best)) return { found: true, strategy: 'keyword' };

          return { found: false };
        })()`,
        timeout: 8_000,
      },
      `${reasonPrefix}: focus field`,
      12_000
    ).catch(() => ({}) as Record<string, unknown>);

    const result =
      (payload.returnValue as Record<string, unknown>) ||
      (payload.result as Record<string, unknown>) ||
      payload;
    return result.found === true;
  };

  const verifyMarkedFieldValue = async (marker: string, expected: string): Promise<boolean> => {
    const payload = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const marker = ${JSON.stringify(marker)};
          const expected = String(${JSON.stringify(expected)} || '');
          const node = document.querySelector('[data-aglit-suno-field="' + marker + '"]');
          if (!(node instanceof HTMLElement)) return { ok: false };
          const value =
            node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
              ? String(node.value || '')
              : String(node.textContent || '');
          const norm = (input) => String(input || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const valueNorm = norm(value);
          const expectedNorm = norm(expected);
          if (!expectedNorm) return { ok: valueNorm.length > 0 };
          return {
            ok:
              valueNorm === expectedNorm ||
              valueNorm.includes(expectedNorm.slice(0, Math.min(expectedNorm.length, 40))),
          };
        })()`,
        timeout: 8_000,
      },
      `${reasonPrefix}: verify field value`,
      10_000
    ).catch(() => ({}) as Record<string, unknown>);
    const result =
      (payload.returnValue as Record<string, unknown>) ||
      (payload.result as Record<string, unknown>) ||
      payload;
    return result.ok === true;
  };

  const setMarkedFieldWithJs = async (marker: string, value: string): Promise<boolean> => {
    const payload = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const marker = ${JSON.stringify(marker)};
          const value = String(${JSON.stringify(value)} || '');
          const node = document.querySelector('[data-aglit-suno-field="' + marker + '"]');
          if (!(node instanceof HTMLElement)) return { ok: false };
          const dispatch = (el) => {
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
          };
          node.focus?.();
          if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
            node.value = value;
            dispatch(node);
            return { ok: true, mode: 'input' };
          }
          if (node.getAttribute('contenteditable') === 'true') {
            node.textContent = value;
            dispatch(node);
            return { ok: true, mode: 'contenteditable' };
          }
          return { ok: false };
        })()`,
        timeout: 8_000,
      },
      `${reasonPrefix}: set field via js`,
      10_000
    ).catch(() => ({}) as Record<string, unknown>);
    const result =
      (payload.returnValue as Record<string, unknown>) ||
      (payload.result as Record<string, unknown>) ||
      payload;
    return result.ok === true;
  };

  const typeIntoMarkedField = async (marker: string, value: string): Promise<boolean> => {
    try {
      await browserCall(
        'type_text',
        {
          ...toTargetArgs(target),
          selector: `[data-aglit-suno-field="${marker}"]`,
          visibleOnly: true,
          clear_before_type: true,
          clear: true,
          text: value,
          submit_command: false,
          submit: false,
        },
        `${reasonPrefix}: type field`,
        20_000
      );
      if (await verifyMarkedFieldValue(marker, value)) return true;
    } catch {
      // fallback below
    }
    if (!(await setMarkedFieldWithJs(marker, value))) return false;
    return await verifyMarkedFieldValue(marker, value);
  };

  const tryTypedField = async (
    field: 'lyrics' | 'style' | 'title',
    value: string | undefined,
    selectors: string[],
    keywords: string[]
  ): Promise<void> => {
    if (!value) return;
    const marker = `aglit-${field}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6)}`;
    const focused = await focusAndMarkField(marker, selectors, keywords);
    if (!focused) {
      state[field] = 'not_found';
      return;
    }
    state[field] = (await typeIntoMarkedField(marker, value)) ? 'set' : 'not_found';
  };

  await tryTypedField(
    'lyrics',
    songArgs.lyrics,
    [
      'textarea[name*="lyrics" i]',
      'textarea[id*="lyrics" i]',
      'textarea[placeholder*="lyrics" i]',
      'textarea[aria-label*="lyrics" i]',
      '[contenteditable="true"][aria-label*="lyrics" i]',
      '[role="textbox"][aria-label*="lyrics" i]',
      '[data-testid*="lyrics" i] textarea',
      '[data-testid*="lyrics" i] [contenteditable="true"]',
    ],
    ['lyrics', 'lyric']
  );
  await tryTypedField(
    'style',
    songArgs.style,
    [
      'input[name*="style" i]',
      'textarea[name*="style" i]',
      'input[placeholder*="style" i]',
      'textarea[placeholder*="style" i]',
      'textarea[aria-label*="style" i]',
      'input[aria-label*="style" i]',
      '[data-testid*="style" i] textarea',
      '[data-testid*="style" i] input',
    ],
    ['style', 'genre', 'vibe', 'mood']
  );
  await tryTypedField(
    'title',
    songArgs.title,
    [
      'input[name*="title" i]',
      'textarea[name*="title" i]',
      'input[placeholder*="title" i]',
      'textarea[placeholder*="title" i]',
      'input[aria-label*="title" i]',
      'textarea[aria-label*="title" i]',
    ],
    ['title', 'song title', 'name']
  );

  if (typeof songArgs.instrumental === 'boolean') {
    const payload = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const requested = ${songArgs.instrumental ? 'true' : 'false'};
          const visible = (el) => {
            try {
              const rect = el.getBoundingClientRect();
              const style = window.getComputedStyle(el);
              return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
            } catch {
              return true;
            }
          };
          const candidates = [
            ...Array.from(document.querySelectorAll('button[aria-label*="instrumental" i]')),
            ...Array.from(document.querySelectorAll('[role="switch"][aria-label*="instrumental" i]')),
            ...Array.from(document.querySelectorAll('input[type="checkbox"][name*="instrumental" i]')),
            ...Array.from(document.querySelectorAll('[data-testid*="instrumental" i]')),
          ];
          let toggle = candidates.find((node) => node instanceof HTMLElement && visible(node));
          if (!toggle) {
            const labeled = Array.from(document.querySelectorAll('label, button, span, div')).find(
              node =>
                node instanceof HTMLElement &&
                visible(node) &&
                /instrumental/i.test(String(node.textContent || '').trim())
            );
            toggle = labeled || null;
          }
          if (!(toggle instanceof HTMLElement)) return { instrumental: 'not_found' };

          const checkbox =
            toggle instanceof HTMLInputElement && toggle.type === 'checkbox'
              ? toggle
              : toggle.querySelector('input[type="checkbox"]');
          const ariaPressed = toggle.getAttribute('aria-pressed');
          const ariaChecked = toggle.getAttribute('aria-checked');
          const inferred =
            checkbox instanceof HTMLInputElement
              ? checkbox.checked
              : ariaPressed === 'true'
                ? true
                : ariaPressed === 'false'
                  ? false
                  : ariaChecked === 'true'
                    ? true
                    : ariaChecked === 'false'
                      ? false
                      : undefined;
          if (requested) {
            if (inferred === true) return { instrumental: 'on' };
            toggle.click();
            return { instrumental: inferred === false ? 'on' : 'requested_on' };
          }
          if (inferred === false) return { instrumental: 'off' };
          toggle.click();
          return { instrumental: inferred === true ? 'off' : 'requested_off' };
        })()`,
        timeout: 8_000,
      },
      `${reasonPrefix}: set instrumental`,
      10_000
    ).catch(() => ({}) as Record<string, unknown>);
    const result =
      (payload.returnValue as Record<string, unknown>) ||
      (payload.result as Record<string, unknown>) ||
      payload;
    state.instrumental =
      result.instrumental === 'on' ||
      result.instrumental === 'off' ||
      result.instrumental === 'requested_on' ||
      result.instrumental === 'requested_off' ||
      result.instrumental === 'not_found' ||
      result.instrumental === 'not_requested'
        ? result.instrumental
        : 'not_requested';
  }

  return state;
};

const ensureAdvancedInputsVisible = async (
  target: Target,
  reasonPrefix: string
): Promise<'opened' | 'already_open' | 'not_found'> => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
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
            const asAny = el;
            if (asAny && typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
            return el.getAttribute('aria-disabled') !== 'true';
          };
          const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const labelOf = (el) =>
            normalize(
              String(el.getAttribute('aria-label') || '') +
                ' ' +
                String(el.getAttribute('title') || '') +
                ' ' +
                String(el.getAttribute('data-testid') || '') +
                ' ' +
                String(el.textContent || '')
            );
          const lyricsFieldSelectors = [
            'textarea[name*="lyrics" i]',
            'textarea[id*="lyrics" i]',
            'textarea[placeholder*="lyrics" i]',
            'textarea[aria-label*="lyrics" i]',
            '[contenteditable="true"][aria-label*="lyrics" i]',
            '[role="textbox"][aria-label*="lyrics" i]',
            '[data-testid*="lyrics" i] textarea',
            '[data-testid*="lyrics" i] [contenteditable="true"]',
          ];
          const hasVisibleLyricsField = lyricsFieldSelectors.some((selector) =>
            Array.from(document.querySelectorAll(selector)).some(
              (node) => node instanceof HTMLElement && visible(node)
            )
          );
          if (hasVisibleLyricsField) return { state: 'already_open' };

          const explicitSelectors = [
            'button[aria-label*="advanced" i]',
            '[role="button"][aria-label*="advanced" i]',
            '[data-testid*="advanced" i]',
            'button[aria-label*="custom" i]',
            '[role="button"][aria-label*="custom" i]',
            '[role="tab"][aria-label*="custom" i]',
            'button[aria-label*="lyrics" i]',
            '[role="tab"][aria-label*="lyrics" i]',
          ];
          const candidates = [];
          for (const selector of explicitSelectors) {
            for (const node of Array.from(document.querySelectorAll(selector))) {
              if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
              const label = labelOf(node);
              let score = 0;
              if (label.includes('advanced')) score += 10;
              if (label.includes('custom')) score += 8;
              if (label.includes('lyrics')) score += 6;
              if (label.includes('song details')) score += 5;
              candidates.push({ node, score });
            }
          }

          if (candidates.length === 0) {
            for (const node of Array.from(document.querySelectorAll('button, [role="button"], [role="tab"]'))) {
              if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) continue;
              const label = labelOf(node);
              if (!label) continue;
              if (!/\b(advanced|custom|lyrics)\b/.test(label)) continue;
              let score = 0;
              if (label.includes('advanced')) score += 7;
              if (label.includes('custom')) score += 5;
              if (label.includes('lyrics')) score += 4;
              candidates.push({ node, score });
            }
          }

          if (candidates.length === 0) return { state: 'not_found' };
          candidates.sort((a, b) => b.score - a.score);
          const best = candidates[0]?.node;
          if (!(best instanceof HTMLElement)) return { state: 'not_found' };
          best.click();
          return { state: 'opened' };
        })()`,
        timeout: 6_000,
      },
      `${reasonPrefix}: ensure advanced`,
      8_000
    ).catch(() => ({}) as Record<string, unknown>);

    const result =
      (payload.returnValue as Record<string, unknown>) ||
      (payload.result as Record<string, unknown>) ||
      payload;
    const state = toNonEmptyString(result.state);
    if (state === 'already_open') {
      return state;
    }
    if (state === 'opened') {
      await sleep(900);
      continue;
    }
    await sleep(450);
  }

  return 'not_found';
};

const submitPrompt = async (
  target: Target,
  prompt: string,
  reasonPrefix: string
): Promise<void> => {
  const setPromptResult = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const prompt = ${JSON.stringify(prompt)};
        const selectors = ${JSON.stringify(PROMPT_COMPOSER_SELECTORS)};
        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };
        const markPromptEditor = (editor) => {
          for (const prior of Array.from(document.querySelectorAll('[data-aglit-suno-prompt-target=\"1\"]'))) {
            prior.removeAttribute('data-aglit-suno-prompt-target');
          }
          for (const prior of Array.from(document.querySelectorAll('[data-aglit-suno-composer-root=\"1\"]'))) {
            prior.removeAttribute('data-aglit-suno-composer-root');
          }
          editor.setAttribute('data-aglit-suno-prompt-target', '1');
          const root = editor.closest('form, section, article, [role=\"group\"], main, div');
          if (root instanceof HTMLElement) {
            root.setAttribute('data-aglit-suno-composer-root', '1');
          }
        };
        const labelOf = (el) =>
          String(
            el.getAttribute('aria-label') ||
              el.getAttribute('placeholder') ||
              el.getAttribute('name') ||
              el.getAttribute('id') ||
              el.getAttribute('data-testid') ||
              ''
          ).toLowerCase();
        const isAdvancedField = (el) => {
          const label = labelOf(el);
          return /\b(lyrics?|title|style|genre|vibe|instrumental)\b/.test(label);
        };
        const isPromptLike = (el) => {
          const label = labelOf(el);
          return /\b(describe|description|prompt|what.*song|song.*sound)\b/.test(label);
        };
        const setEditor = (editor) => {
          if (!(editor instanceof HTMLElement)) return false;
          editor.focus?.();
          if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
            markPromptEditor(editor);
            return true;
          }
          if (editor.getAttribute('contenteditable') === 'true') {
            markPromptEditor(editor);
            return true;
          }
          return false;
        };

        const explicitCandidates = [];
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          for (const node of nodes) {
            if (!(node instanceof HTMLElement) || !visible(node) || isAdvancedField(node)) continue;
            const label = labelOf(node);
            let score = 0;
            if (isPromptLike(node)) score += 8;
            if (/\b(describe|description)\b/.test(selector.toLowerCase())) score += 4;
            if (!label) score += 1; // allow unlabeled composer controls in Suno UI variants
            explicitCandidates.push({ node, score });
          }
        }
        explicitCandidates.sort((a, b) => b.score - a.score);
        const explicitBest = explicitCandidates.find(entry => entry.score >= 0)?.node;
        if (setEditor(explicitBest)) {
          return { typed: true, strategy: 'explicit_prompt_selectors' };
        }

        const fallbacks = Array.from(
          document.querySelectorAll(
            'textarea, input[type="text"], [role="textbox"], div[contenteditable="true"]'
          )
        )
          .filter(
            (node) => node instanceof HTMLElement && visible(node) && !isAdvancedField(node)
          )
          .map((node) => {
            const label = labelOf(node);
            let score = 0;
            if (isPromptLike(node)) score += 6;
            if (/\b(message|input)\b/.test(label)) score += 2;
            if (!label) score += 1;
            return { node, score };
          })
          .sort((a, b) => b.score - a.score);

        const best = fallbacks.find(entry => entry.score >= 0)?.node;
        if (setEditor(best)) {
          return { typed: true, strategy: 'scored_fallback' };
        }

        return { typed: false, strategy: 'none' };
      })()`,
      timeout: 8_000,
    },
    `${reasonPrefix}: set prompt via js`,
    10_000
  ).catch(() => ({}) as Record<string, unknown>);

  const typedResult =
    (setPromptResult.returnValue as Record<string, unknown>) ||
    (setPromptResult.result as Record<string, unknown>) ||
    setPromptResult;
  if (typedResult.typed !== true) {
    throw new Error('Could not locate a safe Suno style/description prompt field.');
  }

  let typedPrompt = false;
  try {
    await browserCall(
      'type_text',
      {
        ...toTargetArgs(target),
        selector: '[data-aglit-suno-prompt-target="1"]',
        visibleOnly: true,
        clear: true,
        text: prompt,
        submit: false,
      },
      `${reasonPrefix}: type prompt`,
      20_000
    );
    typedPrompt = true;
  } catch {
    // fallback below
  }
  if (!typedPrompt) {
    const jsFallback = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const prompt = ${JSON.stringify(prompt)};
          const target = document.querySelector('[data-aglit-suno-prompt-target="1"]');
          if (!(target instanceof HTMLElement)) return { ok: false, reason: 'missing_target' };
          const dispatch = (el) => {
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true }));
          };
          target.focus?.();
          if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
            target.value = prompt;
            dispatch(target);
            return { ok: true, mode: 'input' };
          }
          if (target.getAttribute('contenteditable') === 'true') {
            target.textContent = prompt;
            dispatch(target);
            return { ok: true, mode: 'contenteditable' };
          }
          return { ok: false, reason: 'unsupported_target' };
        })()`,
        timeout: 8_000,
      },
      `${reasonPrefix}: type prompt js fallback`,
      12_000
    ).catch(() => ({}) as Record<string, unknown>);
    const jsResult =
      (jsFallback.returnValue as Record<string, unknown>) ||
      (jsFallback.result as Record<string, unknown>) ||
      jsFallback;
    if (jsResult.ok !== true) {
      throw new Error('Could not type prompt into Suno composer.');
    }
  }
  await sleep(250);

  let clicked = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const clickResult = await browserCall(
      'execute_javascript',
      {
        ...toTargetArgs(target),
        code: String.raw`(() => {
          const selectors = ${JSON.stringify(CREATE_BUTTON_SELECTORS)};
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
            if (asAny && typeof asAny.disabled === 'boolean' && asAny.disabled) return false;
            const ariaDisabled = el.getAttribute('aria-disabled');
            return ariaDisabled !== 'true';
          };
          const hasBadLabel = (label) =>
            /\b(new workspace|workspace|create workspace|cover|thumbnail|project|app)\b/.test(label);
          const labelOf = (el) =>
            String(
              el.getAttribute('aria-label') ||
                el.getAttribute('title') ||
                el.getAttribute('data-testid') ||
                el.textContent ||
                ''
            )
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
          const promptAnchor = document.querySelector('[data-aglit-suno-prompt-target=\"1\"]');
          const composerRoot =
            (document.querySelector('[data-aglit-suno-composer-root=\"1\"]') ||
              (promptAnchor instanceof HTMLElement
                ? promptAnchor.closest('form, section, article, [role=\"group\"], main, div')
                : null)) instanceof HTMLElement
              ? (document.querySelector('[data-aglit-suno-composer-root=\"1\"]') ||
                  (promptAnchor instanceof HTMLElement
                    ? promptAnchor.closest('form, section, article, [role=\"group\"], main, div')
                    : null))
              : null;
          const inComposer = (node) =>
            composerRoot instanceof HTMLElement ? composerRoot.contains(node) : false;

          const scoreButton = (node) => {
            if (!(node instanceof HTMLElement) || !visible(node) || !enabled(node)) return -999;
            const label = labelOf(node);
            if (!label) return inComposer(node) ? 4 : -999;
            if (hasBadLabel(label)) return -999;
            if (/\b(download|save|export|library|share|copy)\b/.test(label)) return -999;
            if (/\b(lyrics|style|advanced)\b/.test(label)) return -999;

            let score = 0;
            if (/\bcreate song\b/.test(label)) score += 16;
            else if (/^create$/.test(label)) score += 12;
            else if (/\bgenerate\b/.test(label)) score += 10;
            else if (/\bcreate\b/.test(label)) score += 8;
            else return -999;

            if (inComposer(node)) score += 6;
            if (node.tagName.toLowerCase() === 'button') score += 1;
            return score;
          };

          let best = null;
          let bestScore = -999;
          for (const selector of selectors) {
            const nodes = Array.from(document.querySelectorAll(selector));
            for (const node of nodes) {
              const score = scoreButton(node);
              if (score > bestScore) {
                best = node;
                bestScore = score;
              }
            }
          }
          if (best instanceof HTMLElement && bestScore >= 10) {
            best.click();
            return { clicked: true, strategy: 'selector_scored', score: bestScore, label: labelOf(best) };
          }

          const broadCandidates = Array.from(
            document.querySelectorAll('button, [role="button"], [role="tab"], a[role="button"]')
          )
            .map((node) => {
              const score = scoreButton(node);
              return { node, score };
            })
            .sort((a, b) => b.score - a.score);

          const broadBest = broadCandidates.find((entry) => entry.score >= 10)?.node;
          if (broadBest instanceof HTMLElement) {
            broadBest.click();
            return { clicked: true, strategy: 'broad_text', score: scoreButton(broadBest), label: labelOf(broadBest) };
          }

          return { clicked: false, strategy: 'none' };
        })()`,
        timeout: 6_000,
      },
      `${reasonPrefix}: click create`,
      8_000
    ).catch(() => ({}) as Record<string, unknown>);

    const clickPayload =
      (clickResult.returnValue as Record<string, unknown>) ||
      (clickResult.result as Record<string, unknown>) ||
      clickResult;
    if (clickPayload.clicked === true) {
      clicked = true;
      break;
    }
    await sleep(700);
  }
  if (clicked) return;

  await browserCall(
    'type_text',
    {
      ...toTargetArgs(target),
      text: '',
      clear_before_type: false,
      submit_command: true,
    },
    `${reasonPrefix}: fallback submit`,
    20_000
  ).catch(() => {
    throw new Error('send_message_requires_dedicated_tab');
  });
};

const readResponseAndUrls = async (
  target: Target,
  reasonPrefix: string,
  expectedTitle?: string
): Promise<SunoScanState> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const expectedTitle = String(${JSON.stringify(expectedTitle || '')} || '')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase();
        const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
        const httpPattern = new RegExp('^https?://', 'i');
        const songPattern = new RegExp('/song/[a-z0-9-]+', 'i');
        const toAbsolute = (value) => {
          const normalized = normalize(value);
          if (!normalized) return '';
          try {
            return new URL(normalized, location.href).toString();
          } catch {
            return '';
          }
        };

        const nodes = Array.from(
          document.querySelectorAll(
            'main, article, [data-testid*="song" i], [data-testid*="track" i], a[href*="/song/"]'
          )
        );
        const response = normalize(nodes.length ? nodes[nodes.length - 1].textContent : '');

        const urls = [];
        const pushUrl = (candidate) => {
          const absolute = toAbsolute(candidate);
          if (!absolute || !httpPattern.test(absolute)) return;
          urls.push(absolute);
        };

        const selectors = [
          'a[href]',
          'audio[src]',
          'audio source[src]',
          'source[src]',
          '[data-audio-url]',
          '[data-url]',
          '[data-href]',
          '[data-download-url]',
        ];

        for (const selector of selectors) {
          for (const el of Array.from(document.querySelectorAll(selector))) {
            for (const attr of ['href', 'src', 'data-audio-url', 'data-url', 'data-href', 'data-download-url']) {
              const value = el.getAttribute?.(attr);
              if (value) pushUrl(value);
            }
          }
        }

        const tokenize = (input) => {
          const out = [];
          let current = '';
          const separators = new Set([' ', '\\n', '\\r', '\\t', '\"', '<', '>', '(', ')', '[', ']', '{', '}', ',']);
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
            if (!(token.startsWith('http://') || token.startsWith('https://'))) continue;
            const lower = token.toLowerCase();
            if (
              lower.includes('.mp3') ||
              lower.includes('.wav') ||
              lower.includes('.m4a') ||
              lower.includes('.ogg') ||
              lower.includes('/audio')
            ) {
              pushUrl(token);
            }
          }
        }

        const deduped = Array.from(new Set(urls)).slice(0, 140);
        const songUrls = deduped.filter(url => songPattern.test(url)).slice(0, 20);
        const matchedSongUrls = [];
        if (expectedTitle) {
          for (const link of Array.from(document.querySelectorAll('a[href*="/song/"]'))) {
            if (!(link instanceof HTMLElement)) continue;
            const href = link.getAttribute('href');
            if (!href) continue;
            const absolute = toAbsolute(href);
            if (!absolute || !songPattern.test(absolute)) continue;
            const container =
              link.closest('article, section, li, [data-testid*="song" i], [data-testid*="track" i], main') ||
              link.parentElement;
            const contextText = normalize(
              (container?.textContent || '') + ' ' + (link.textContent || '')
            ).toLowerCase();
            if (contextText.includes(expectedTitle)) {
              matchedSongUrls.push(absolute);
            }
          }
        }

        return {
          response,
          urls: deduped,
          songUrls,
          matchedSongUrls: Array.from(new Set(matchedSongUrls)).slice(0, 20)
        };
      })()`,
      timeout: 10_000,
    },
    `${reasonPrefix}: read result`,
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
  const songUrls = Array.isArray(result.songUrls)
    ? result.songUrls.filter(
        (value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)
      )
    : [];
  const matchedSongUrls = Array.isArray(result.matchedSongUrls)
    ? result.matchedSongUrls.filter(
        (value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)
      )
    : [];

  return { response, urls, songUrls, matchedSongUrls };
};

const audioUrlScore = (url: string): number => {
  if (NOISE_URL_RE.test(url)) return -100;
  if (AUDIO_URL_RE.test(url)) return 100;
  if (SONG_URL_RE.test(url)) return 20;
  if (/suno|cdn\.suno|media|audio|stream/.test(url.toLowerCase())) return 12;
  return 0;
};

const rankAudioUrls = (urls: string[]): string[] =>
  urls
    .map(url => ({ url, score: audioUrlScore(url) }))
    .filter(entry => entry.score >= 60)
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.url);

const deriveAudioUrlsFromSongUrls = (songUrls: string[]): string[] => {
  const derived: string[] = [];
  for (const songUrl of songUrls) {
    const match = songUrl.match(/\/song\/([a-z0-9-]+)/i);
    const songId = match?.[1]?.trim();
    if (!songId) continue;
    derived.push(`https://cdn1.suno.ai/${songId}.mp3`);
  }
  return [...new Set(derived)];
};

const preferredAudioUrls = (state: SunoScanState): string[] => {
  const ranked = rankAudioUrls(state.urls);
  const prioritizedSongUrls =
    state.matchedSongUrls.length > 0 ? state.matchedSongUrls : state.songUrls;
  const derived = deriveAudioUrlsFromSongUrls(prioritizedSongUrls);
  const deduped = new Set<string>();
  for (const url of ranked) deduped.add(url);
  for (const url of derived) deduped.add(url);
  return [...deduped];
};

const waitForAudioUrls = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number,
  options?: { expectedTitle?: string; existingUrlKeys?: Set<string> }
): Promise<SunoScanState> => {
  const started = Date.now();
  let latest: SunoScanState = { response: '', urls: [], songUrls: [], matchedSongUrls: [] };
  const expectedTitle = options?.expectedTitle;
  const existingUrlKeys = options?.existingUrlKeys;

  while (Date.now() - started < timeoutMs) {
    const current = await readResponseAndUrls(target, reasonPrefix, expectedTitle);
    latest = current;
    const prioritized = preferredAudioUrls(current);
    const fresh = existingUrlKeys ? filterFreshUrls(prioritized, existingUrlKeys) : prioritized;
    if (fresh.length > 0) {
      return { ...current, urls: fresh };
    }
    await sleep(POLL_INTERVAL_MS);
  }

  const fallback = preferredAudioUrls(latest);
  const freshFallback = existingUrlKeys ? filterFreshUrls(fallback, existingUrlKeys) : fallback;
  return { ...latest, urls: freshFallback };
};

const resolveAudioFromSongPages = async (
  target: Target,
  songUrls: string[],
  reasonPrefix: string,
  timeoutMs: number,
  options?: { expectedTitle?: string; existingUrlKeys?: Set<string> }
): Promise<{ target: Target; state: SunoScanState }> => {
  let currentTarget = target;
  const started = Date.now();
  let best: SunoScanState = { response: '', urls: [], songUrls: [], matchedSongUrls: [] };
  const candidates = [...new Set(songUrls)].slice(0, 2);

  for (const songUrl of candidates) {
    const elapsed = Date.now() - started;
    if (elapsed >= timeoutMs) break;

    const opened = await browserCall(
      'navigate',
      {
        ...toTargetArgs(currentTarget),
        url: songUrl,
        openInBackground: true,
        background: true,
        active: false,
      },
      `${reasonPrefix}: open song page`,
      30_000
    ).catch(() => ({}) as Record<string, unknown>);
    currentTarget = extractTarget(opened, currentTarget);

    const remaining = Math.max(5_000, timeoutMs - (Date.now() - started));
    const scanned = await waitForAudioUrls(
      currentTarget,
      `${reasonPrefix}: scan song page`,
      Math.min(remaining, 20_000),
      options
    );
    if (scanned.response) {
      best = scanned;
    }
    if (scanned.urls.length > 0) {
      return { target: currentTarget, state: scanned };
    }
  }

  return { target: currentTarget, state: best };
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

const waitForLatestDownloadInContext = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number
): Promise<string> => {
  const started = Date.now();
  let fallbackPath = '';
  while (Date.now() - started < timeoutMs) {
    const progress = await browserCall(
      'check_download_progress',
      { ...toTargetArgs(target) },
      `${reasonPrefix}: latest download progress`,
      25_000
    ).catch(() => ({}) as Record<string, unknown>);
    const pathCandidate = extractDownloadPath(progress);
    if (pathCandidate) {
      fallbackPath = pathCandidate;
      if (fs.existsSync(pathCandidate)) return pathCandidate;
    }
    const nestedMeta =
      progress._meta && typeof progress._meta === 'object'
        ? (progress._meta as Record<string, unknown>)
        : null;
    const status = toNonEmptyString(progress.status ?? nestedMeta?.status)?.toLowerCase() || '';
    if (status === 'completed' || status === 'complete') {
      return pathCandidate || fallbackPath;
    }
    await sleep(DOWNLOAD_POLL_INTERVAL_MS);
  }
  return fallbackPath && fs.existsSync(fallbackPath) ? fallbackPath : '';
};

const tryDownloadFromPageControls = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number
): Promise<string[]> => {
  const clicked = await clickDownloadControl(target, reasonPrefix);
  if (!clicked) return [];
  const downloaded = await waitForLatestDownloadInContext(target, reasonPrefix, timeoutMs);
  return downloaded ? [downloaded] : [];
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
        Math.min(60_000, Math.max(12_000, timeoutMs))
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

const mergeArgState = (base: ArgApplyState, next: ArgApplyState): ArgApplyState => ({
  lyrics: next.lyrics !== 'empty' ? next.lyrics : base.lyrics,
  style: next.style !== 'empty' ? next.style : base.style,
  title: next.title !== 'empty' ? next.title : base.title,
  instrumental: next.instrumental !== 'not_requested' ? next.instrumental : base.instrumental,
});

export const runSendMessageAction = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  const reasonPrefix = `${context.toolId}:${context.action}`;
  const waitForResultOnly =
    parseBooleanFlag(context.input.waitForResultOnly) || parseBooleanFlag(context.input.skipSubmit);
  let target: Target = {
    tabId: toTabId(context.input.tabId),
    windowId: toWindowId(context.input.windowId),
  };
  if (target.tabId === undefined) target.windowId = undefined;

  target = await ensureTab(target, BASE_URL, reasonPrefix);

  const prompt = parsePrompt(context.input);
  const songArgs = normalizeSongArgs(parseSongArgs(context.input), prompt);
  const filePaths = parseFileAssetPaths(context.input);

  const ready = await composerVisible(target, reasonPrefix);
  if (!ready) {
    return {
      response: 'Suno requires sign-in before sending prompts.',
      attachments: [],
      error: 'not_logged_in',
      ...targetToResult(target),
    };
  }

  const uploaded = waitForResultOnly
    ? []
    : filePaths.length > 0
      ? await uploadFiles(target, filePaths, reasonPrefix)
      : [];
  if (!waitForResultOnly && filePaths.length > 0 && uploaded.length === 0) {
    return {
      response: 'Could not upload provided file(s).',
      attachments: [],
      error: 'attachment_upload_failed',
      ...targetToResult(target),
    };
  }

  let argState: ArgApplyState = {
    lyrics: 'empty',
    style: 'empty',
    title: 'empty',
    instrumental: 'not_requested',
  };
  let resolvedPrompt = prompt || 'Generate one short high-quality song.';
  let existingUrlKeys = new Set<string>();

  if (!waitForResultOnly) {
    const hasAdvancedArgs =
      Boolean(songArgs.lyrics) ||
      Boolean(songArgs.style) ||
      Boolean(songArgs.title) ||
      typeof songArgs.instrumental === 'boolean';
    if (hasAdvancedArgs) {
      await ensureAdvancedInputsVisible(target, reasonPrefix);
    }
    argState = await applySongArgs(target, songArgs, reasonPrefix);
    if (songArgs.lyrics && argState.lyrics !== 'set') {
      await ensureAdvancedInputsVisible(target, reasonPrefix);
      const retryState = await applySongArgs(target, songArgs, reasonPrefix);
      argState = mergeArgState(argState, retryState);
    }

    if (songArgs.style && argState.style !== 'set') {
      resolvedPrompt = `${resolvedPrompt} Style guidance: ${songArgs.style}`;
    }
    const baseline = await readResponseAndUrls(
      target,
      `${reasonPrefix}: baseline`,
      songArgs.title
    ).catch((): SunoScanState => ({ response: '', urls: [], songUrls: [], matchedSongUrls: [] }));
    existingUrlKeys = toUrlKeySet([
      ...baseline.urls,
      ...baseline.songUrls,
      ...deriveAudioUrlsFromSongUrls(baseline.songUrls),
    ]);

    try {
      await submitPrompt(target, resolvedPrompt, reasonPrefix);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || 'submit_failed');
      return {
        response: `Suno prompt submit failed: ${message}`,
        attachments: [],
        error: message,
        ...targetToResult(target),
      };
    }
  }

  const generationTimeoutMs = parseBoundedMs(
    context.input.generationTimeoutMs,
    5_000,
    420_000,
    uploaded.length > 0 ? DEFAULT_UPLOAD_GENERATION_TIMEOUT_MS : DEFAULT_GENERATION_TIMEOUT_MS
  );
  const downloadResultTimeoutMs = parseBoundedMs(
    context.input.downloadResultTimeoutMs,
    5_000,
    120_000,
    DEFAULT_DOWNLOAD_TIMEOUT_MS
  );
  const hardBudgetDeadline =
    Date.now() +
    Math.min(Math.max(generationTimeoutMs + downloadResultTimeoutMs + 30_000, 90_000), 420_000);
  const remainingBudgetMs = (): number => Math.max(2_000, hardBudgetDeadline - Date.now());

  const scanTimeoutMs = Math.min(generationTimeoutMs, remainingBudgetMs());
  const extracted = await waitForAudioUrls(target, reasonPrefix, scanTimeoutMs, {
    expectedTitle: songArgs.title,
    existingUrlKeys,
  });

  let downloadTarget = target;
  let attachments =
    extracted.urls.length > 0
      ? await downloadFirstUrls(
          downloadTarget,
          extracted.urls,
          reasonPrefix,
          1,
          Math.min(downloadResultTimeoutMs, remainingBudgetMs())
        )
      : [];

  let resolvedState = extracted;
  if (
    attachments.length === 0 &&
    remainingBudgetMs() > 5_000 &&
    (extracted.matchedSongUrls.length > 0 || extracted.songUrls.length > 0)
  ) {
    const resolved = await resolveAudioFromSongPages(
      downloadTarget,
      extracted.matchedSongUrls.length > 0 ? extracted.matchedSongUrls : extracted.songUrls,
      `${reasonPrefix}: resolve from song page`,
      Math.min(generationTimeoutMs, remainingBudgetMs()),
      { expectedTitle: songArgs.title, existingUrlKeys }
    );
    downloadTarget = resolved.target;
    resolvedState = resolved.state;
    if (resolved.state.urls.length > 0) {
      attachments = await downloadFirstUrls(
        downloadTarget,
        resolved.state.urls,
        `${reasonPrefix}: song-page`,
        1,
        Math.min(downloadResultTimeoutMs, remainingBudgetMs())
      );
    }
  }

  if (attachments.length === 0 && remainingBudgetMs() > 5_000) {
    attachments = await tryDownloadFromPageControls(
      downloadTarget,
      `${reasonPrefix}: page-control`,
      Math.min(downloadResultTimeoutMs, remainingBudgetMs())
    );
  }

  const marker = waitForResultOnly
    ? 'Suno wait mode: checking existing generation results in this tab.'
    : `Suno args applied: lyrics=${argState.lyrics}; style=${argState.style}; title=${argState.title}; ` +
      `instrumental=${argState.instrumental}.`;
  const responseParts = [marker];
  if (!waitForResultOnly && uploaded.length > 0) {
    responseParts.push(`Uploaded ${uploaded.length} file(s).`);
  }
  responseParts.push(
    attachments.length > 0
      ? 'Suno generation completed.'
      : waitForResultOnly
        ? 'Suno generation still processing; downloadable audio not ready yet.'
        : 'Suno generation submitted; downloadable audio not ready yet.'
  );
  if (extracted.response) {
    responseParts.push(`Page: ${extracted.response.slice(0, 280)}`);
  }

  return {
    success: attachments.length > 0,
    prompt: resolvedPrompt,
    response: responseParts.join(' '),
    attachments,
    ...(attachments.length === 0 ? { error: 'audio_not_ready' } : {}),
    ...(attachments.length === 0
      ? {
          pending: true,
          candidateUrls: (resolvedState.urls.length > 0
            ? resolvedState.urls
            : extracted.urls
          ).slice(0, 5),
          candidateSongUrls: (resolvedState.songUrls.length > 0
            ? resolvedState.songUrls
            : extracted.songUrls
          ).slice(0, 5),
        }
      : {}),
    ...targetToResult(target),
  };
};
