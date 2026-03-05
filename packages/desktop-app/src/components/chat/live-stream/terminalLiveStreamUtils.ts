import type { LiveStream, TerminalFrame, ToolAnnotation } from '@aglit-ai/types';

import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { fetchTextWithSignedHeaders } from '../../shared/SecureMedia';

// eslint-disable-next-line no-control-regex
const OSC_SEQUENCE_REGEX = /\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
// eslint-disable-next-line no-control-regex
const CSI_SEQUENCE_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// eslint-disable-next-line no-control-regex
const ESC_SEQUENCE_REGEX = /\u001b[@-Z\\-_]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/g;

/**
 * Extract all terminal frames from the frames array.
 */
export function getTerminalFrames(frames: LiveStream['frames']): TerminalFrame[] {
  if (!Array.isArray(frames) || frames.length === 0) {
    return [];
  }
  return frames.filter((frame): frame is TerminalFrame => frame.type === 'terminal');
}

/**
 * Get the latest annotation for footer display.
 */
export function getLatestAnnotation(
  annotations: ToolAnnotation[] | undefined
): ToolAnnotation | null {
  if (!Array.isArray(annotations) || annotations.length === 0) {
    return null;
  }
  return annotations[annotations.length - 1];
}

/**
 * Format footer text from annotation.
 * Includes tool display name when available: "Tool Name: reason"
 */
export function formatFooterText(annotation: ToolAnnotation | null): string | null {
  if (!annotation) {
    return null;
  }

  const reason = annotation.toolReason || annotation.action || null;
  if (!reason) {
    return null;
  }

  const displayName = (annotation as ToolAnnotation & { displayName?: string }).displayName;
  if (displayName && typeof displayName === 'string' && displayName.trim()) {
    return `${displayName.trim()}: ${reason}`;
  }

  return reason;
}

/**
 * Format timestamp for display.
 */
export function formatTimestamp(ts: number): string {
  const date = new Date(ts);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

/**
 * Truncate text to show first N characters with ellipsis.
 */
export function truncateText(text: string, maxLength: number): string {
  if (!text || text.length <= maxLength) return text;
  return text.slice(0, maxLength) + '…';
}

/**
 * Get latest meaningful line from terminal text for preview.
 */
export function getLatestPreviewLine(text: string): string {
  if (!text) return '';
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i] ?? '';
    if (!hasVisibleTerminalText(candidate)) {
      continue;
    }
    return candidate.trim();
  }
  return '';
}

export function hasVisibleTerminalText(value: string): boolean {
  if (!value) return false;
  const withoutOsc = value.replace(OSC_SEQUENCE_REGEX, '');
  const withoutCsi = withoutOsc.replace(CSI_SEQUENCE_REGEX, '');
  const withoutEsc = withoutCsi.replace(ESC_SEQUENCE_REGEX, '');
  const withoutControls = withoutEsc.replace(CONTROL_CHARS_REGEX, '');
  return withoutControls.trim().length > 0;
}

/**
 * Cache for loaded terminal frame content.
 */
export const terminalContentCache = new Map<string, string>();

/**
 * Load terminal content from asset path.
 */
export async function loadTerminalContent(path: string): Promise<string> {
  const cached = terminalContentCache.get(path);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const url = resolveSessionAssetSrc([path]);
    if (!url) {
      console.warn('[TerminalLiveStreamWindow] Could not resolve asset URL for frame', { path });
      return '';
    }

    const content = await fetchTextWithSignedHeaders(url);
    terminalContentCache.set(path, content);
    return content;
  } catch (error) {
    console.warn(`[TerminalLiveStreamWindow] Error loading terminal content from ${path}:`, error);
    return '';
  }
}
