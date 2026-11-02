import type { LiveStream, TerminalFrame, ToolAnnotation } from '@aglit-ai/types';

import {
  buildSessionAssetUrl,
  fetchTextWithSignedHeaders,
  resolveScopedSecureMediaUrl,
  resolveSessionAssetSrc,
} from '@/components/shared/SecureMedia';
import { hasVisibleTerminalText, isPromptLikeTerminalLine } from './terminalTextUtils';

export { hasVisibleTerminalText } from './terminalTextUtils';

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
  let previousVisibleLine = '';
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const candidate = lines[i] ?? '';
    if (!hasVisibleTerminalText(candidate)) {
      continue;
    }
    if (!previousVisibleLine) {
      previousVisibleLine = candidate.trim();
      continue;
    }
    if (isPromptLikeTerminalLine(previousVisibleLine)) {
      return candidate.trim();
    }
    return previousVisibleLine;
  }
  return previousVisibleLine;
}

/**
 * Cache for loaded terminal frame content.
 */
export const terminalContentCache = new Map<string, string>();

const shouldDebugTerminalAssetLoads = (): boolean =>
  typeof window !== 'undefined' &&
  (window as unknown as { __AGLIT_DEBUG_TERMINAL_ASSETS__?: boolean })
    .__AGLIT_DEBUG_TERMINAL_ASSETS__ === true;

const resolveTerminalAssetUrl = (path: string): string | undefined => {
  const resolved = resolveSessionAssetSrc([path]);
  if (resolved) {
    return resolved;
  }

  if (!path.includes('/session-assets/')) {
    return undefined;
  }

  // Terminal frames are session assets too. During remote bootstrap the image
  // resolver can decline them before auth state has settled, so keep the
  // canonical remote-access asset route as a replay fallback.
  return buildSessionAssetUrl(path) ?? resolveScopedSecureMediaUrl(path) ?? path;
};

/**
 * Load terminal content from asset path.
 */
export async function loadTerminalContent(path: string): Promise<string> {
  const cached = terminalContentCache.get(path);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const url = resolveTerminalAssetUrl(path);
    if (!url) {
      return '';
    }

    const content = await fetchTextWithSignedHeaders(url);
    terminalContentCache.set(path, content);
    return content;
  } catch (error) {
    if (shouldDebugTerminalAssetLoads()) {
      console.warn(`[TerminalLiveStreamWindow] Error loading terminal content from ${path}:`, error);
    }
    return '';
  }
}
