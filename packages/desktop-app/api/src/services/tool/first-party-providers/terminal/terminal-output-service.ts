export const ANSI_ESCAPE_REGEX = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export const OSC_ESCAPE_REGEX = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const KEYPAD_MODE_ESCAPE_REGEX = /\u001b[=>]/g;
export const BELL_REGEX = /\u0007/g;
export const ZERO_WIDTH_REGEX = /\u200B/g;

export const PROMPT_REGEX =
  /^(?:(?:[\w.@\-~/\[\]{}()<>]+(?: [\w.@\-~/\[\]{}()<>]+)*)?\s*[$#%>] ?|➜\s+[\w.@\-~/:[\]{}()<>.]+(?:\s+git:\([^)]+\))?(?:\s+[!*?✗])?)$/;

export const stripBackspaces = (value: string): string => {
  if (!value || value.indexOf('\b') === -1) {
    return value;
  }
  const buffer: string[] = [];
  for (const char of value) {
    if (char === '\b') {
      if (buffer.length > 0) {
        buffer.pop();
      }
    } else {
      buffer.push(char);
    }
  }
  return buffer.join('');
};

export const stripControlSequences = (value: string): string =>
  value
    .replace(OSC_ESCAPE_REGEX, '')
    .replace(ANSI_ESCAPE_REGEX, '')
    .replace(KEYPAD_MODE_ESCAPE_REGEX, '')
    .replace(BELL_REGEX, '')
    .replace(ZERO_WIDTH_REGEX, '');

export const cleanForComparison = (value: string): string =>
  stripControlSequences(stripBackspaces(value)).trim();

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isCommandEchoLine = (line: string, command?: string): boolean => {
  if (!command) {
    return false;
  }
  const trimmed = cleanForComparison(line);
  if (!trimmed) {
    return false;
  }

  const normalizedCommand = command.trim();
  const [firstCommandLine] = normalizedCommand.split('\n');
  const normalizedFirstLine = firstCommandLine?.trim() ?? normalizedCommand;

  if (!normalizedCommand) {
    return false;
  }

  if (trimmed === normalizedCommand || trimmed === normalizedFirstLine) {
    return true;
  }

  // Match prompt + command (e.g., "➜ repo git status") with optional prompt characters.
  const promptCommandPattern = new RegExp(
    `^(?:[\\w.@\\-~\\/\\[\\]{}()<>]+(?: [\\w.@\\-~\\/\\[\\]{}()<>]+)*)?\\s*${escapeRegExp(
      normalizedFirstLine || normalizedCommand
    )}$`
  );
  if (promptCommandPattern.test(trimmed)) {
    return true;
  }

  // Command echoed twice without newline (e.g., "commandcommand")
  if (trimmed === normalizedCommand.repeat(2)) {
    return true;
  }

  return false;
};

const removeTrailingPrompts = (lines: string[]): string[] => {
  const result = [...lines];
  while (result.length > 0) {
    const trimmed = cleanForComparison(result[result.length - 1]);
    if (!trimmed) {
      result.pop();
      continue;
    }
    if (PROMPT_REGEX.test(trimmed)) {
      result.pop();
      continue;
    }
    break;
  }
  return result;
};

const removeLeadingCommandEchoes = (lines: string[], command?: string): string[] => {
  if (!command) {
    return [...lines];
  }
  const result = [...lines];
  while (result.length > 0) {
    if (isCommandEchoLine(result[0], command)) {
      result.shift();
      continue;
    }
    const trimmed = cleanForComparison(result[0]);
    if (!trimmed) {
      result.shift();
      continue;
    }
    break;
  }
  return result;
};

const dedupeConsecutiveLines = (lines: string[]): string[] => {
  const result: string[] = [];
  for (const line of lines) {
    const currentNormalized = cleanForComparison(line);
    if (!currentNormalized && result.length > 0 && !cleanForComparison(result[result.length - 1])) {
      continue;
    }
    if (
      result.length > 0 &&
      currentNormalized &&
      currentNormalized === cleanForComparison(result[result.length - 1])
    ) {
      continue;
    }
    result.push(line);
  }
  return result;
};

export const sanitizeTerminalOutput = (rawOutput: string | undefined, command?: string): string => {
  if (!rawOutput) {
    return '';
  }

  const commandOutputStart = command ? rawOutput.indexOf('\u0007') : -1;
  const source = commandOutputStart >= 0 ? rawOutput.slice(commandOutputStart + 1) : rawOutput;
  const normalized = stripBackspaces(source.replace(/\r/g, '\n'));
  const withoutEscapes = stripControlSequences(normalized);
  const split = withoutEscapes.split('\n');

  let processed = removeLeadingCommandEchoes(split, command);
  processed = dedupeConsecutiveLines(processed);
  processed = removeTrailingPrompts(processed);

  // Trim trailing blank lines
  while (processed.length > 0 && !cleanForComparison(processed[processed.length - 1])) {
    processed.pop();
  }

  return stripControlSequences(processed.join('\n')).replace(/\r/g, '').trimEnd();
};

export const sanitizeTerminalPreview = (bufferTail: string): string => {
  if (!bufferTail) {
    return '';
  }
  const normalized = stripControlSequences(stripBackspaces(bufferTail.replace(/\r/g, '\n')));
  const split = dedupeConsecutiveLines(normalized.split('\n'));
  const trimmed = removeTrailingPrompts(split);

  while (trimmed.length > 0 && !cleanForComparison(trimmed[trimmed.length - 1])) {
    trimmed.pop();
  }

  return stripControlSequences(trimmed.join('\n')).trimEnd();
};

export const TERMINAL_MODEL_OUTPUT_MAX_CHARS = 16_000;

export function trimTerminalTextForModel(
  value: string,
  maxChars: number = TERMINAL_MODEL_OUTPUT_MAX_CHARS
): { text: string; truncated: boolean; originalLength: number } {
  if (value.length <= maxChars) {
    return { text: value, truncated: false, originalLength: value.length };
  }

  const omitted = value.length - maxChars;
  const marker = `\n\n… [${omitted.toLocaleString()} characters omitted from chat; use p1_terminal action="view" for the complete output] …\n\n`;
  const available = Math.max(0, maxChars - marker.length);
  const headLength = Math.ceil(available * 0.6);
  const tailLength = available - headLength;
  return {
    text: `${value.slice(0, headLength)}${marker}${value.slice(-tailLength)}`,
    truncated: true,
    originalLength: value.length,
  };
}
