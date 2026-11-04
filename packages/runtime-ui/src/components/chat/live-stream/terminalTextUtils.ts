// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b(?:[=>]|[@-Z\\-_])/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;
// eslint-disable-next-line no-control-regex
const DISPLAY_CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const AGLIT_QUERY_MARKER_REGEX = /__AGLIT_QUERY_[A-Za-z0-9_]+_(?:START|END)__(?::\d+)?/;
const LITERAL_OSC_SEQUENCE_REGEX =
  /(?:\\u001[bB]|\\x1[bB])\][^\r\n]*(?:(?:\\u0007|\\x07|\\a)|(?:\\u001[bB]|\\x1[bB])\\\\)?/g;
const LITERAL_CSI_SEQUENCE_REGEX = /(?:\\u001[bB]|\\x1[bB])\[[0-?]*[ -/]*[@-~]/g;
const LITERAL_ESC_SEQUENCE_REGEX = /(?:\\u001[bB]|\\x1[bB])(?:[=>]|[@-Z\\-_])/g;
const SIMPLE_PROMPT_REGEX = /^(?:\([^)]+\)\s*)?[#$%>❯λ]$/;
const POWERSHELL_PROMPT_REGEX = /^PS\s+.+>$/;

export function stripAglitQueryMarkerLines(value: string): string {
  if (!value || !value.includes('__AGLIT_QUERY_')) {
    return value;
  }

  const parts = value.split(/(\r\n|\n|\r)/);
  let sanitized = '';
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? '';
    if (part === '\r\n' || part === '\n' || part === '\r') {
      sanitized += part;
      continue;
    }

    if (AGLIT_QUERY_MARKER_REGEX.test(part)) {
      if (parts[index + 1] === '\r\n' || parts[index + 1] === '\n' || parts[index + 1] === '\r') {
        index += 1;
      }
      continue;
    }

    sanitized += part;
  }
  return sanitized;
}

export function sanitizeTerminalContentForDisplay(value: string): string {
  if (!value) return '';
  const withoutAglitQueryMarkers = stripAglitQueryMarkerLines(value);
  return withoutAglitQueryMarkers
    .replace(LITERAL_OSC_SEQUENCE_REGEX, '')
    .replace(LITERAL_CSI_SEQUENCE_REGEX, '')
    .replace(LITERAL_ESC_SEQUENCE_REGEX, '');
}

export function stripTerminalFormatting(value: string, preserveLineBreaks = false): string {
  if (!value) return '';
  const displayContent = sanitizeTerminalContentForDisplay(value);
  const withoutOsc = displayContent.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  return withoutEsc.replace(preserveLineBreaks ? DISPLAY_CONTROL_CHARS_REGEX : CONTROL_CHARS_REGEX, '');
}

/**
 * Compact-preview line widths differ between desktop chat and mobile chat, so
 * proportional-by-cell truncation keeps long commands and paths visible in both.
 */
export const COMPACT_TERMINAL_PREVIEW_WIDTH = 120;

/** Minimal code-point-aware display width: wide/fullwidth = 2, else 1. */
function terminalCharColumns(codePoint: number): number {
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x2fffd) ||
    (codePoint >= 0x30000 && codePoint <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function truncateTerminalLineToWidth(value: string, width: number): string {
  if (!value) return '';
  let total = 0;
  for (const char of value) {
    total += terminalCharColumns(char.codePointAt(0) ?? 0);
  }
  if (total <= width) {
    return value;
  }
  const suffix = '…';
  const budget = Math.max(0, width - 1);
  let used = 0;
  let end = 0;
  for (const char of value) {
    const columns = terminalCharColumns(char.codePointAt(0) ?? 0);
    if (used + columns > budget) break;
    used += columns;
    end += char.length;
  }
  return `${value.slice(0, end)}${suffix}`;
}

export function hasVisibleTerminalText(value: string): boolean {
  return stripTerminalFormatting(value).trim().length > 0;
}

export function isPromptLikeTerminalLine(value: string): boolean {
  const normalized = stripTerminalFormatting(value).trimEnd();
  if (!normalized || normalized.length > 160) {
    return false;
  }

  if (SIMPLE_PROMPT_REGEX.test(normalized) || POWERSHELL_PROMPT_REGEX.test(normalized)) {
    return true;
  }

  const trailingChar = normalized.slice(-1);
  if (/[#$%❯λ]/.test(trailingChar)) {
    return /[@/~\\:]/.test(normalized) || normalized.startsWith('(');
  }

  if (trailingChar === '>') {
    return /^PS\s+/.test(normalized) || /^[A-Za-z]:\\/.test(normalized);
  }

  return false;
}
