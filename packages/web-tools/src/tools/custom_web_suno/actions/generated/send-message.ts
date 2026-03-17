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
  'textarea[placeholder*="style" i]',
  'textarea[aria-label*="style" i]',
  'input[placeholder*="style" i]',
  'input[aria-label*="style" i]',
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
  'button[aria-label^="Create"]',
  'main form button[type="submit"]',
  'main button[type="submit"]',
  'main button[aria-label*="create" i]',
  'main button[data-testid*="create" i]',
];

const DEFAULT_GENERATION_TIMEOUT_MS = 90_000;
const DEFAULT_UPLOAD_GENERATION_TIMEOUT_MS = 120_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 45_000;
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
  lyrics: toNonEmptyString(input.lyrics),
  style: toNonEmptyString(input.style),
  title: toNonEmptyString(input.title),
  instrumental: typeof input.instrumental === 'boolean' ? input.instrumental : undefined,
});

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
  if (normalized.lyrics && !normalized.style && looksLikeInstructionText(normalized.lyrics)) {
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
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
        const args = ${JSON.stringify(songArgs)};
        const response = {
          lyrics: 'empty',
          style: 'empty',
          title: 'empty',
          instrumental: 'not_requested',
        };

        const visible = (el) => {
          try {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          } catch {
            return true;
          }
        };

        const dispatchInput = (el) => {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };

        const setValue = (selectors, value) => {
          for (const selector of selectors) {
            const nodes = Array.from(document.querySelectorAll(selector));
            const target = nodes.find((node) => node instanceof HTMLElement && visible(node));
            if (!(target instanceof HTMLElement)) continue;

            target.focus?.();
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
              target.value = value;
              dispatchInput(target);
              return true;
            }
            if (target.getAttribute('contenteditable') === 'true') {
              target.textContent = value;
              dispatchInput(target);
              return true;
            }
          }
          return false;
        };

        if (typeof args.lyrics === 'string' && args.lyrics.trim()) {
          response.lyrics = setValue(
            [
              'textarea[name*="lyrics" i]',
              'textarea[placeholder*="lyrics" i]',
              'textarea[aria-label*="lyrics" i]',
            ],
            args.lyrics
          )
            ? 'set'
            : 'not_found';
        }

        if (typeof args.style === 'string' && args.style.trim()) {
          response.style = setValue(
            [
              'input[name*="style" i]',
              'textarea[name*="style" i]',
              'input[placeholder*="style" i]',
              'textarea[placeholder*="style" i]',
            ],
            args.style
          )
            ? 'set'
            : 'not_found';
        }

        if (typeof args.title === 'string' && args.title.trim()) {
          response.title = setValue(
            [
              'input[name*="title" i]',
              'textarea[name*="title" i]',
              'input[placeholder*="title" i]',
            ],
            args.title
          )
            ? 'set'
            : 'not_found';
        }

        if (typeof args.instrumental === 'boolean') {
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

          if (toggle instanceof HTMLElement) {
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

            if (args.instrumental) {
              if (inferred === true) {
                response.instrumental = 'on';
              } else {
                toggle.click();
                response.instrumental = inferred === false ? 'on' : 'requested_on';
              }
            } else if (inferred === false) {
              response.instrumental = 'off';
            } else {
              toggle.click();
              response.instrumental = inferred === true ? 'off' : 'requested_off';
            }
          } else {
            response.instrumental = 'not_found';
          }
        }

        return response;
      })()`,
      timeout: 12_000,
    },
    `${reasonPrefix}: apply args`,
    18_000
  ).catch(() => ({}) as Record<string, unknown>);

  const result =
    (payload.returnValue as Record<string, unknown>) ||
    (payload.result as Record<string, unknown>) ||
    payload;

  return {
    lyrics:
      result.lyrics === 'set' || result.lyrics === 'not_found' || result.lyrics === 'empty'
        ? result.lyrics
        : 'empty',
    style:
      result.style === 'set' || result.style === 'not_found' || result.style === 'empty'
        ? result.style
        : 'empty',
    title:
      result.title === 'set' || result.title === 'not_found' || result.title === 'empty'
        ? result.title
        : 'empty',
    instrumental:
      result.instrumental === 'on' ||
      result.instrumental === 'off' ||
      result.instrumental === 'requested_on' ||
      result.instrumental === 'requested_off' ||
      result.instrumental === 'not_found' ||
      result.instrumental === 'not_requested'
        ? result.instrumental
        : 'not_requested',
  };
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
        const dispatchInput = (el) => {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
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
        const isLyricsOrTitle = (el) => {
          const label = labelOf(el);
          return /\b(lyrics?|title)\b/.test(label);
        };
        const isPromptLike = (el) => {
          const label = labelOf(el);
          return /\b(describe|description|style|prompt|what.*song|song.*sound)\b/.test(label);
        };
        const setEditor = (editor) => {
          if (!(editor instanceof HTMLElement)) return false;
          editor.focus?.();
          if (editor instanceof HTMLInputElement || editor instanceof HTMLTextAreaElement) {
            editor.value = prompt;
            dispatchInput(editor);
            return true;
          }
          if (editor.getAttribute('contenteditable') === 'true') {
            editor.textContent = prompt;
            dispatchInput(editor);
            return true;
          }
          return false;
        };

        const explicitCandidates = [];
        for (const selector of selectors) {
          const nodes = Array.from(document.querySelectorAll(selector));
          for (const node of nodes) {
            if (!(node instanceof HTMLElement) || !visible(node) || isLyricsOrTitle(node)) continue;
            const label = labelOf(node);
            let score = 0;
            if (isPromptLike(node)) score += 8;
            if (/\b(describe|description|style)\b/.test(selector.toLowerCase())) score += 4;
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
            (node) => node instanceof HTMLElement && visible(node) && !isLyricsOrTitle(node)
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
      timeout: 12_000,
    },
    `${reasonPrefix}: set prompt via js`,
    18_000
  ).catch(() => ({}) as Record<string, unknown>);

  const typedResult =
    (setPromptResult.returnValue as Record<string, unknown>) ||
    (setPromptResult.result as Record<string, unknown>) ||
    setPromptResult;
  if (typedResult.typed !== true) {
    throw new Error('Could not locate a safe Suno style/description prompt field.');
  }

  let clicked = false;
  for (let attempt = 0; attempt < 8; attempt += 1) {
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
          for (const selector of selectors) {
            const nodes = Array.from(document.querySelectorAll(selector));
            const button = nodes.find(
              (node) => node instanceof HTMLElement && visible(node) && enabled(node)
            );
            if (button instanceof HTMLElement) {
              button.click();
              return { clicked: true };
            }
          }
          return { clicked: false };
        })()`,
        timeout: 10_000,
      },
      `${reasonPrefix}: click create`,
      15_000
    ).catch(() => ({}) as Record<string, unknown>);

    const clickPayload =
      (clickResult.returnValue as Record<string, unknown>) ||
      (clickResult.result as Record<string, unknown>) ||
      clickResult;
    if (clickPayload.clicked === true) {
      clicked = true;
      break;
    }
    await sleep(1_250);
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
  reasonPrefix: string
): Promise<SunoScanState> => {
  const payload = await browserCall(
    'execute_javascript',
    {
      ...toTargetArgs(target),
      code: String.raw`(() => {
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

        return { response, urls: deduped, songUrls };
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

  return { response, urls, songUrls };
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
  const derived = deriveAudioUrlsFromSongUrls(state.songUrls);
  const deduped = new Set<string>();
  for (const url of ranked) deduped.add(url);
  for (const url of derived) deduped.add(url);
  return [...deduped];
};

const waitForAudioUrls = async (
  target: Target,
  reasonPrefix: string,
  timeoutMs: number
): Promise<SunoScanState> => {
  const started = Date.now();
  let latest: SunoScanState = { response: '', urls: [], songUrls: [] };

  while (Date.now() - started < timeoutMs) {
    const current = await readResponseAndUrls(target, reasonPrefix);
    latest = current;
    const rankedAudio = preferredAudioUrls(current);
    if (rankedAudio.length > 0) {
      return { ...current, urls: rankedAudio };
    }
    await sleep(POLL_INTERVAL_MS);
  }

  return { ...latest, urls: preferredAudioUrls(latest) };
};

const resolveAudioFromSongPages = async (
  target: Target,
  songUrls: string[],
  reasonPrefix: string,
  timeoutMs: number
): Promise<{ target: Target; state: SunoScanState }> => {
  let currentTarget = target;
  const started = Date.now();
  let best: SunoScanState = { response: '', urls: [], songUrls: [] };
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
      Math.min(remaining, 20_000)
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

  const uploaded = filePaths.length > 0 ? await uploadFiles(target, filePaths, reasonPrefix) : [];
  if (filePaths.length > 0 && uploaded.length === 0) {
    return {
      response: 'Could not upload provided file(s).',
      attachments: [],
      error: 'attachment_upload_failed',
      ...targetToResult(target),
    };
  }

  const argState = await applySongArgs(target, songArgs, reasonPrefix);

  const resolvedPrompt = songArgs.style
    ? `Generate one short song in this style: ${songArgs.style}`
    : prompt
      ? `Generate one short song matching this direction: ${prompt}`
      : 'Generate one short high-quality song.';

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

  const generationTimeoutMs = parseBoundedMs(
    context.input.generationTimeoutMs,
    5_000,
    180_000,
    uploaded.length > 0 ? DEFAULT_UPLOAD_GENERATION_TIMEOUT_MS : DEFAULT_GENERATION_TIMEOUT_MS
  );
  const downloadResultTimeoutMs = parseBoundedMs(
    context.input.downloadResultTimeoutMs,
    5_000,
    90_000,
    DEFAULT_DOWNLOAD_TIMEOUT_MS
  );

  let extracted = await waitForAudioUrls(target, reasonPrefix, generationTimeoutMs);
  if (extracted.urls.length === 0 && extracted.songUrls.length > 0) {
    const resolved = await resolveAudioFromSongPages(
      target,
      extracted.songUrls,
      reasonPrefix,
      downloadResultTimeoutMs
    );
    target = resolved.target;
    if (resolved.state.urls.length > 0) {
      extracted = resolved.state;
    } else if (!extracted.response && resolved.state.response) {
      extracted = { ...extracted, response: resolved.state.response };
    }
  }

  let attachments =
    extracted.urls.length > 0
      ? await downloadFirstUrls(target, extracted.urls, reasonPrefix, 1, downloadResultTimeoutMs)
      : [];
  if (attachments.length === 0) {
    attachments = await tryDownloadFromPageControls(target, reasonPrefix, downloadResultTimeoutMs);
  }
  if (attachments.length === 0 && extracted.songUrls.length > 0) {
    const resolved = await resolveAudioFromSongPages(
      target,
      extracted.songUrls,
      `${reasonPrefix}: retry song pages`,
      downloadResultTimeoutMs
    );
    target = resolved.target;
    if (resolved.state.urls.length > 0) {
      extracted = resolved.state;
      attachments = await downloadFirstUrls(
        target,
        extracted.urls,
        reasonPrefix,
        1,
        downloadResultTimeoutMs
      );
    }
  }

  const marker =
    `Suno args applied: lyrics=${argState.lyrics}; style=${argState.style}; title=${argState.title}; ` +
    `instrumental=${argState.instrumental}.`;
  const responseParts = [marker];
  if (uploaded.length > 0) {
    responseParts.push(`Uploaded ${uploaded.length} file(s).`);
  }
  responseParts.push(
    attachments.length > 0
      ? 'Suno generation completed.'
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
          candidateUrls: extracted.urls.slice(0, 5),
          candidateSongUrls: extracted.songUrls.slice(0, 5),
        }
      : {}),
    ...targetToResult(target),
  };
};
