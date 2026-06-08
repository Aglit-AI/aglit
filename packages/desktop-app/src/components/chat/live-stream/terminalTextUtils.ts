// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;
const AGLIT_QUERY_MARKER_REGEX =
  /__AGLIT_QUERY_[A-Za-z0-9_]+_(?:START|END)__(?::\d+)?/;
const LITERAL_OSC_SEQUENCE_REGEX =
  /(?:\\u001[bB]|\\x1[bB])\][^\r\n]*(?:(?:\\u0007|\\x07|\\a)|(?:\\u001[bB]|\\x1[bB])\\\\)?/g;
const LITERAL_CSI_SEQUENCE_REGEX = /(?:\\u001[bB]|\\x1[bB])\[[0-?]*[ -/]*[@-~]/g;
const LITERAL_ESC_SEQUENCE_REGEX = /(?:\\u001[bB]|\\x1[bB])[@-Z\\-_]/g;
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

export function stripTerminalFormatting(value: string): string {
  if (!value) return '';
  const displayContent = sanitizeTerminalContentForDisplay(value);
  const withoutOsc = displayContent.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  return withoutEsc.replace(CONTROL_CHARS_REGEX, '');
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
