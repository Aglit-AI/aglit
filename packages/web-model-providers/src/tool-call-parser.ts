import type { ToolCall } from './types';

type ParsedResponse = {
  toolCalls: ToolCall[];
  finalText?: string;
  parsedJson?: unknown;
};

const JSON_BLOCK_REGEX = /```(?:json)?\s*([\s\S]*?)```/i;
const TOOL_BLOCK_REGEX = /<tool_calls?>\s*([\s\S]*?)<\/tool_calls?>/i;
const INLINE_JSON_REGEX = /\{[\s\S]*\}/;

const extractJsonBlock = (text: string): string | null => {
  const fenced = text.match(JSON_BLOCK_REGEX);
  if (fenced?.[1]) return fenced[1].trim();
  const toolBlock = text.match(TOOL_BLOCK_REGEX);
  if (toolBlock?.[1]) return toolBlock[1].trim();
  const inline = text.match(INLINE_JSON_REGEX);
  if (inline?.[0]) return inline[0].trim();
  return null;
};

const findBalancedJson = (text: string): string | null => {
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let start = -1;
  let candidate: string | null = null;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (char === '\\') {
      if (inString) escapeNext = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (char === '{' || char === '[') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidate = text.slice(start, i + 1);
      }
    }
  }

  return candidate;
};

const parseJson = (text: string): unknown | null => {
  const direct = extractJsonBlock(text);
  if (direct) {
    try {
      return JSON.parse(direct);
    } catch {
      // fall through
    }
  }

  const balanced = findBalancedJson(text);
  if (balanced) {
    try {
      return JSON.parse(balanced);
    } catch {
      return null;
    }
  }

  return null;
};

const normalizeToolCall = (value: any): ToolCall | null => {
  if (!value || typeof value !== 'object') return null;
  const name =
    typeof value.name === 'string'
      ? value.name
      : typeof value.tool === 'string'
        ? value.tool
        : typeof value.toolName === 'string'
          ? value.toolName
          : null;
  if (!name) return null;
  const args =
    (value.arguments as Record<string, unknown> | undefined) ??
    (value.args as Record<string, unknown> | undefined) ??
    (value.parameters as Record<string, unknown> | undefined) ??
    (value.input as Record<string, unknown> | undefined);
  return { name, arguments: args };
};

const extractToolCallsFromValue = (value: any): ToolCall[] => {
  if (!value || typeof value !== 'object') return [];

  const candidates: unknown[] = [];
  const direct =
    value.tool_calls ??
    value.toolCalls ??
    value.tool_use ??
    value.toolUse ??
    value.tools ??
    value.calls ??
    value.actions;

  if (Array.isArray(direct)) {
    candidates.push(...direct);
  } else if (direct && typeof direct === 'object') {
    candidates.push(direct);
  }

  if (value.tool && typeof value.tool === 'object') {
    candidates.push(value.tool);
  }

  if (Array.isArray(value)) {
    candidates.push(...value);
  }

  return candidates.map(normalizeToolCall).filter((call): call is ToolCall => Boolean(call));
};

const extractFinalText = (value: any): string | undefined => {
  if (!value || typeof value !== 'object') return undefined;
  const raw =
    value.final ?? value.response ?? value.answer ?? value.text ?? value.output ?? value.message;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : undefined;
};

export const parseToolCallsFromText = (text: string): ParsedResponse => {
  const parsedJson = parseJson(text);
  if (!parsedJson) {
    return { toolCalls: [], finalText: text.trim() || undefined };
  }

  const toolCalls = extractToolCallsFromValue(parsedJson);
  const finalText = extractFinalText(parsedJson) ?? undefined;

  return {
    toolCalls,
    finalText,
    parsedJson,
  };
};
