import type { LiveStream } from '@aglit-ai/types';

import type { LiveStreamWindowVariant } from './live-stream-props';
import type { VisualStreamType } from './useVisualStreamInteraction';
export const extractNumericId = (
  id: string | number | null | undefined,
  options?: { prefix?: string }
): number | null => {
  if (typeof id === 'number' && Number.isFinite(id)) {
    return Math.trunc(id);
  }
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (options?.prefix) {
    const match = trimmed.match(new RegExp(`${options.prefix}(?::|-)(\\d+)(?::|$)?`, 'i'));
    if (match?.[1]) {
      const parsed = Number(match[1]);
      return Number.isFinite(parsed) ? parsed : null;
    }
  }

  const windowMatch = trimmed.match(/window(?::|-)(\d+)(?::|$)?/i);
  if (windowMatch?.[1]) {
    const parsed = Number(windowMatch[1]);
    return Number.isFinite(parsed) ? parsed : null;
  }

  const displayMatch = trimmed.match(/display(?::|-)(\d+)(?::|$)?/i);
  if (displayMatch?.[1]) {
    const parsed = Number(displayMatch[1]);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
};

export const isWebRtcVisualStreamType = (streamType: VisualStreamType): boolean =>
  streamType === 'desktop' || streamType === 'app' || streamType === 'browser';

export const isWindowsPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
  const userAgent = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  return /win/i.test(platform) || /windows/i.test(userAgent);
};

const hasWebRtcViewerSupport = (): boolean =>
  typeof window !== 'undefined' && typeof window.RTCPeerConnection === 'function';

const hasNativeDesktopWindowTarget = (windowId: string | null | undefined): boolean => {
  if (typeof windowId !== 'string') {
    return false;
  }
  const trimmed = windowId.trim();
  if (!trimmed) {
    return false;
  }
  return /^window:\d+(?::|$)/i.test(trimmed);
};

export const shouldUseDedicatedWebRtcVisualStream = ({
  captureTransport,
  appId,
  allowPreviewWebRtc = false,
  variant,
  sessionId,
  streamId,
  streamType,
  windowId,
}: {
  captureTransport?: LiveStream['captureTransport'];
  appId?: string | null;
  allowPreviewWebRtc?: boolean;
  variant: LiveStreamWindowVariant;
  status?: LiveStream['status'];
  sessionId?: string | null;
  streamId?: string | null;
  streamType: VisualStreamType;
  windowId?: string | null;
  latestActivityTimestamp?: number | null;
}): boolean =>
  captureTransport !== 'native-screenshot-frames' &&
  hasWebRtcViewerSupport() &&
  (variant === 'full' || (variant === 'preview' && allowPreviewWebRtc)) &&
  Boolean(sessionId) &&
  Boolean(streamId) &&
  isWebRtcVisualStreamType(streamType) &&
  (streamType !== 'browser' || hasNativeDesktopWindowTarget(windowId) || Boolean(appId));

export const resolveBrowserStreamTarget = ({
  appId,
  streamId,
  windowId,
  tabId,
  streamType,
}: {
  appId?: string | null;
  streamId?: string | null;
  windowId?: string | null;
  tabId?: string | number | null;
  streamType: VisualStreamType;
}): {
  isExtensionBrowserStream: boolean;
  browserTabId: number | null;
  browserInteractionWindowId: string | undefined;
} => {
  const normalizedStreamId = typeof streamId === 'string' ? streamId.trim() : '';
  const normalizedWindowId = typeof windowId === 'string' ? windowId.trim() : '';
  const normalizedTabId =
    typeof tabId === 'number'
      ? String(Math.trunc(tabId))
      : typeof tabId === 'string'
        ? tabId.trim()
        : '';
  const browserTabId =
    streamType === 'browser'
      ? (extractNumericId(normalizedTabId || null) ??
        // Extension captures are keyed by tab id. Chrome's containing window
        // is a different target even when both identifiers are numeric.
        (/^\d+$/.test(normalizedStreamId) ? extractNumericId(normalizedStreamId) : null) ??
        // Retain legacy streams whose window field was the tab identifier,
        // but never interpret a native window/display target as a browser tab.
        (/^\d+$/.test(normalizedWindowId) ? extractNumericId(normalizedWindowId) : null))
      : null;
  const isExtensionBrowserStream =
    streamType === 'browser' && (browserTabId != null || appId === 'browser');

  if (streamType !== 'browser') {
    return {
      isExtensionBrowserStream,
      browserTabId,
      browserInteractionWindowId: normalizedWindowId || undefined,
    };
  }

  return {
    isExtensionBrowserStream,
    browserTabId,
    browserInteractionWindowId:
      normalizedWindowId ||
      normalizedStreamId ||
      (browserTabId != null ? String(browserTabId) : undefined),
  };
};

export const resolveDesktopDisplayId = ({
  streamId,
  streamType,
  windowId,
}: {
  streamId?: string | null;
  streamType: VisualStreamType;
  windowId?: string | null;
}): number | undefined => {
  if (streamType !== 'desktop') {
    return undefined;
  }
  const parsed =
    extractNumericId(windowId, { prefix: 'display' }) ??
    extractNumericId(streamId, { prefix: 'display' });
  return parsed == null ? undefined : parsed;
};

export const hasVisualStreamInteractionContext = ({
  captureTransport,
  sessionId,
  employeeId,
  streamType,
  appId,
  browserInteractionWindowId,
  browserTabId,
}: {
  captureTransport?: LiveStream['captureTransport'];
  sessionId?: string | null;
  employeeId?: string | null;
  streamType: VisualStreamType;
  appId?: string | null;
  browserInteractionWindowId?: string | null;
  browserTabId?: number | null;
}): boolean => {
  if (captureTransport === 'native-screenshot-frames') return false;
  if (!sessionId) {
    return false;
  }

  const hasWindowId =
    typeof browserInteractionWindowId === 'string' && browserInteractionWindowId.trim().length > 0;

  switch (streamType) {
    case 'desktop':
      return true;
    case 'app':
      if (!employeeId) {
        return false;
      }
      return Boolean(appId && hasWindowId);
    case 'browser':
      if (!employeeId) {
        return false;
      }
      return Boolean(hasWindowId || browserTabId != null);
    default:
      return false;
  }
};
