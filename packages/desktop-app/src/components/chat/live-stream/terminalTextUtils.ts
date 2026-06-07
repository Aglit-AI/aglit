// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_EXCEPT_LAYOUT_REGEX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const SIMPLE_PROMPT_REGEX = /^(?:\([^)]+\)\s*)?[#$%>❯λ]$/;
const POWERSHELL_PROMPT_REGEX = /^PS\s+.+>$/;

export function stripTerminalFormatting(value: string): string {
  if (!value) return '';
  const withoutOsc = value.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  return withoutEsc.replace(CONTROL_CHARS_REGEX, '');
}

export function stripTerminalFormattingPreserveLayout(value: string): string {
  if (!value) return '';
  const withoutOsc = value.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  return withoutEsc.replace(CONTROL_CHARS_EXCEPT_LAYOUT_REGEX, '');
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
