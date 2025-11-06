const ANSI_ESCAPE_REGEX = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const BELL_REGEX = /\u0007/g;
const ZERO_WIDTH_REGEX = /\u200B/g;

const PROMPT_REGEX = /^(?:[\w.@\-~/\[\]{}()<>]+(?: [\w.@\-~/\[\]{}()<>]+)*)?[$#%>➜] ?$/;

const cleanForComparison = (value: string): string =>
  value.replace(ANSI_ESCAPE_REGEX, '').replace(BELL_REGEX, '').replace(ZERO_WIDTH_REGEX, '').trim();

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
  if (!normalizedCommand) {
    return false;
  }

  if (trimmed === normalizedCommand) {
    return true;
  }

  // Match prompt + command (e.g., "➜ repo git status") with optional prompt characters.
  const promptCommandPattern = new RegExp(
    `^(?:[\\w.@\\-~\\/\\[\\]{}()<>]+(?: [\\w.@\\-~\\/\\[\\]{}()<>]+)*)?\\s*${escapeRegExp(
      normalizedCommand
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

  const normalized = rawOutput.replace(/\r/g, '\n');
  const split = normalized.split('\n');

  let processed = removeLeadingCommandEchoes(split, command);
  processed = dedupeConsecutiveLines(processed);
  processed = removeTrailingPrompts(processed);

  // Trim trailing blank lines
  while (processed.length > 0 && !cleanForComparison(processed[processed.length - 1])) {
    processed.pop();
  }

  return processed.join('\n').replace(/\r/g, '').trimEnd();
};

export const sanitizeTerminalPreview = (bufferTail: string): string => {
  if (!bufferTail) {
    return '';
  }
  const normalized = bufferTail.replace(/\r/g, '\n');
  const split = dedupeConsecutiveLines(normalized.split('\n'));
  const trimmed = removeTrailingPrompts(split);

  while (trimmed.length > 0 && !cleanForComparison(trimmed[trimmed.length - 1])) {
    trimmed.pop();
  }

  return trimmed.join('\n').trimEnd();
};
