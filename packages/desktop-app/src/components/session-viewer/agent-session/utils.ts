import { StreamMedia } from '../../../types/sessionStreamTypes';
import type { LiveStreamMedia as StoreLiveStreamMedia } from '../../../stores/sessionStreamingStore';

export const toStoreLiveStreamMedia = (
  media: StreamMedia | null | undefined
): StoreLiveStreamMedia | null => {
  if (!media) {
    return null;
  }
  if (media.kind === 'text') {
    return {
      kind: 'text',
      text: media.text,
      label: media.label ?? null,
      format: media.format,
      metadata: media.metadata ?? null,
    };
  }
  return {
    kind: media.kind,
    src: media.src,
    mimeType: media.mimeType,
    label: media.label ?? null,
    metadata: media.metadata ?? null,
  };
};

export const formatDateIso = (value: Date | string): string => {
  try {
    if (value instanceof Date) {
      return value.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
  } catch {
    return String(value);
  }
};

export const truncateText = (value: string, maxLength = 600): string => {
  if (!value) {
    return '';
  }
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength).trimEnd()}…`;
};

export const safePrettyJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2);
  } catch (error) {
    console.error(
      '⚠️ [AgentSessionDialog] Failed to stringify payload for improvement prompt:',
      error
    );
    return typeof value === 'string' ? value : String(value);
  }
};

export const flattenStructuredData = (value: unknown, prefix: string): string[] => {
  const lines: string[] = [];

  const append = (linePrefix: string, primitive: unknown) => {
    if (primitive === undefined) {
      lines.push(`${linePrefix}: undefined`);
    } else if (primitive === null) {
      lines.push(`${linePrefix}: null`);
    } else if (primitive instanceof Date) {
      lines.push(`${linePrefix}: ${primitive.toISOString()}`);
    } else if (typeof primitive === 'object') {
      lines.push(`${linePrefix}: ${safePrettyJson(primitive)}`);
    } else {
      lines.push(`${linePrefix}: ${String(primitive)}`);
    }
  };

  const walk = (current: unknown, currentPrefix: string) => {
    if (current === null || current === undefined) {
      append(currentPrefix, current);
      return;
    }

    if (Array.isArray(current)) {
      if (current.length === 0) {
        append(currentPrefix, '[]');
        return;
      }
      current.forEach((item, index) => {
        const nextPrefix = `${currentPrefix}[${index}]`;
        if (typeof item === 'object' && item !== null) {
          walk(item, nextPrefix);
        } else {
          append(nextPrefix, item);
        }
      });
      return;
    }

    if (current instanceof Date) {
      append(currentPrefix, current.toISOString());
      return;
    }

    if (typeof current === 'object') {
      const entries = Object.entries(current as Record<string, unknown>);
      if (entries.length === 0) {
        append(currentPrefix, '{}');
        return;
      }
      entries.forEach(([key, nested]) => {
        const nextPrefix = currentPrefix ? `${currentPrefix}.${key}` : key;
        if (typeof nested === 'object' && nested !== null && !(nested instanceof Date)) {
          walk(nested, nextPrefix);
        } else {
          append(nextPrefix, nested);
        }
      });
      return;
    }

    append(currentPrefix, current);
  };

  walk(value, prefix);
  return lines;
};

export const extractMessageContent = (value: any): string => {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    const joined = value
      .map(entry => {
        if (!entry) return '';
        if (typeof entry === 'string') return entry;
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        if (typeof entry === 'object' && typeof entry.value === 'string') {
          return entry.value;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
    if (joined.trim().length > 0) {
      return joined;
    }
  }
  if (value && typeof value === 'object' && typeof value.text === 'string') {
    return value.text;
  }
  return safePrettyJson(value);
};
