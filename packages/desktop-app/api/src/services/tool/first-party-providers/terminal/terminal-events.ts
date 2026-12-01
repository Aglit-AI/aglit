import {
  PROMPT_REGEX,
  cleanForComparison,
  stripBackspaces,
  stripControlSequences,
} from './terminal-output-service';

export type TerminalEventType =
  | 'command_input'
  | 'command_output'
  | 'prompt'
  | 'job_status'
  | 'info';

export interface TerminalEvent {
  id: string;
  timestamp: number;
  type: TerminalEventType;
  text: string;
  raw?: string;
  commandId?: string;
}

const JOB_STATUS_REGEX = /^\[\d+\]\s+[+-]?\d+/;
const MAX_PENDING_LINE_CHARS = 16_384;

const generateEventId = (prefix: string): string =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Stateful parser that consumes sanitized PTY chunks and emits structured events.
 */
export class TerminalStreamParser {
  private buffer = '';
  private pendingLineTruncated = false;
  private lastCommand?: string;

  constructor() {}

  setLastCommand(command: string | undefined) {
    this.lastCommand = command ? command.trim() : undefined;
  }

  processChunk(chunk: string, commandId?: string): TerminalEvent[] {
    if (!chunk) {
      return [];
    }

    // Normalize carriage returns and strip OSC/ANSI sequences while preserving formatting intent.
    const normalized = stripControlSequences(stripBackspaces(chunk.replace(/\r/g, '\n')));
    if (!normalized) {
      return [];
    }

    this.buffer += normalized;

    const events: TerminalEvent[] = [];

    let newlineIndex: number;
    while ((newlineIndex = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      events.push(...this.parseLine(line, commandId, this.pendingLineTruncated));
      this.pendingLineTruncated = false;
    }

    // If buffer ends with prompt characters without newline, process it as a standalone line.
    const trimmedRemaining = cleanForComparison(this.buffer);
    if (!this.pendingLineTruncated && trimmedRemaining && PROMPT_REGEX.test(trimmedRemaining)) {
      events.push(...this.parseLine(this.buffer, commandId));
      this.buffer = '';
    }

    // Event-history limits do not apply until a newline arrives. Keep a detached tail here
    // so a long-running command without newlines cannot retain its entire output in memory.
    if (this.buffer.length > MAX_PENDING_LINE_CHARS) {
      this.buffer = Buffer.from(this.buffer.slice(-MAX_PENDING_LINE_CHARS), 'utf8').toString('utf8');
      this.pendingLineTruncated = true;
    }

    return events;
  }

  flush(commandId?: string): TerminalEvent[] {
    if (!this.buffer) {
      return [];
    }
    const events = this.parseLine(this.buffer, commandId, this.pendingLineTruncated);
    this.buffer = '';
    this.pendingLineTruncated = false;
    return events;
  }

  private parseLine(line: string, commandId?: string, truncated = false): TerminalEvent[] {
    const trimmed = cleanForComparison(line);
    if (!trimmed) {
      return [];
    }

    if (!truncated && this.lastCommand && this.isCommandEcho(trimmed, this.lastCommand)) {
      return [];
    }

    const displayText = stripControlSequences(line).replace(/\r/g, '').trimEnd();

    const baseEvent = {
      id: generateEventId('evt'),
      timestamp: Date.now(),
      text: displayText,
      raw: line,
      commandId,
    };

    if (!truncated && JOB_STATUS_REGEX.test(trimmed)) {
      return [
        {
          ...baseEvent,
          type: 'job_status',
        },
      ];
    }

    if (!truncated && PROMPT_REGEX.test(trimmed)) {
      return [
        {
          ...baseEvent,
          type: 'prompt',
        },
      ];
    }

    return [
      {
        ...baseEvent,
        type: 'command_output',
      },
    ];
  }

  private isCommandEcho(line: string, command: string): boolean {
    if (!command) {
      return false;
    }

    const normalizedLine = line.trim();
    const normalizedCommand = command.trim();

    if (normalizedLine === normalizedCommand) {
      return true;
    }

    // Defensive compatibility for persisted/raw PTY echoes from zsh/node-pty variants that repeat
    // only the first printable byte while executing the logical command once.
    if (normalizedCommand && normalizedLine === `${normalizedCommand[0]}${normalizedCommand}`) {
      return true;
    }

    // Prompt + command (e.g. "➜ repo git status")
    if (PROMPT_REGEX.test(normalizedLine)) {
      const promptless = normalizedLine.replace(PROMPT_REGEX, '').trim();
      if (promptless === normalizedCommand) {
        return true;
      }
    }

    return false;
  }
}
export const formatTerminalEvent = (event: TerminalEvent): string | null => {
  const text = stripControlSequences(event?.text ?? '').replace(/\r/g, '').trimEnd();
  if (!text) return null;
  return event.type === 'command_input' ? `$ ${text}` : text;
};
