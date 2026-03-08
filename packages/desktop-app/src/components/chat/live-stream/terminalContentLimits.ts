export const MAX_FULL_TERMINAL_CONTENT_CHARS = 200_000;
export const MAX_COMPACT_TERMINAL_CONTENT_CHARS = 80_000;

export function capTerminalContent(value: string, maxChars: number): string {
  if (!value || value.length <= maxChars) {
    return value;
  }
  return value.slice(-maxChars);
}

export function capTerminalContentForVariant(value: string, variant: 'full' | 'compact'): string {
  return capTerminalContent(
    value,
    variant === 'compact' ? MAX_COMPACT_TERMINAL_CONTENT_CHARS : MAX_FULL_TERMINAL_CONTENT_CHARS
  );
}

export function appendTerminalChunk(
  existing: string,
  chunk: string,
  variant: 'full' | 'compact'
): string {
  if (!chunk) {
    return existing;
  }
  return capTerminalContentForVariant(`${existing}${chunk}`, variant);
}
