import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';

export type ClickOverlay = { xPercent: number; yPercent: number };

const clamp = (value: number, min = 0, max = 1) => Math.min(Math.max(value, min), max);

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
};

export const normalizeToolIdentifier = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  const segments = trimmed.split('__').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : trimmed;
};

export const getLatestVisualFrameEntry = (stream?: LiveStream | null): VisualFrame | null => {
  if (!stream?.frames || stream.frames.length === 0) {
    return null;
  }
  for (let i = stream.frames.length - 1; i >= 0; i -= 1) {
    const frame = stream.frames[i];
    if (frame && frame.type === 'visual') {
      return frame as VisualFrame;
    }
  }
  return null;
};

export const findStreamForToolPreview = (
  normalizedToolId: string,
  args: Record<string, any>,
  streams: LiveStream[]
): LiveStream | null => {
  if (!streams.length) {
    return null;
  }

  const streamIdFromArgs = toIdentifierString(args.streamId);
  if (streamIdFromArgs) {
    const direct = streams.find(stream => stream.streamId === streamIdFromArgs);
    if (direct) {
      return direct;
    }
  }

  const findByAppId = (appId: string, predicate?: (stream: LiveStream) => boolean) => {
    const normalizedAppId = appId.toLowerCase();
    return (
      streams.find(
        stream =>
          typeof stream.appId === 'string' &&
          stream.appId.toLowerCase() === normalizedAppId &&
          (!predicate || predicate(stream))
      ) ?? null
    );
  };

  const browserMatch = () => {
    const browserId = toIdentifierString(args.browserId ?? args.windowId);
    return (
      findByAppId(WELL_KNOWN_APP_IDS.BROWSER, stream =>
        browserId ? stream.windowId === browserId : true
      ) ?? null
    );
  };

  const desktopMatch = () => {
    const displayId = toIdentifierString(args.displayId);
    if (displayId) {
      const direct = streams.find(
        stream =>
          stream.appId === WELL_KNOWN_APP_IDS.DESKTOP &&
          (stream.windowId === displayId || stream.windowName?.includes(displayId))
      );
      if (direct) {
        return direct;
      }
    }
    const screenIndex =
      typeof args.screenIndex === 'number' && Number.isFinite(args.screenIndex)
        ? String(Math.max(1, Math.floor(args.screenIndex)))
        : undefined;
    if (screenIndex) {
      const byIndex = streams.find(stream => stream.windowName?.includes(screenIndex));
      if (byIndex) {
        return byIndex;
      }
    }
    return findByAppId(WELL_KNOWN_APP_IDS.DESKTOP);
  };

  const appMatch = () => {
    const bundleId = toIdentifierString(args.bundleId ?? args.appId);
    const windowId = toIdentifierString(args.windowId);
    if (bundleId) {
      const exact = streams.find(
        stream =>
          stream.appId?.toLowerCase() === bundleId.toLowerCase() &&
          (!windowId || stream.windowId === windowId)
      );
      if (exact) {
        return exact;
      }
      return streams.find(stream => stream.appId?.toLowerCase() === bundleId.toLowerCase()) ?? null;
    }
    return null;
  };

  if (normalizedToolId.startsWith('p1_browser_')) {
    const target = browserMatch();
    if (target) return target;
  }

  if (normalizedToolId.startsWith('p1_desktop_')) {
    const target = desktopMatch();
    if (target) return target;
  }

  if (normalizedToolId.startsWith('p1_app_')) {
    const target = appMatch();
    if (target) return target;
  }

  if (normalizedToolId.startsWith('p1_terminal_')) {
    const target = findByAppId(WELL_KNOWN_APP_IDS.TERMINAL);
    if (target) return target;
  }

  // Fallback to the newest visual stream
  const withRecentFrame = streams.find(stream => getLatestVisualFrameEntry(stream));
  if (withRecentFrame) {
    return withRecentFrame;
  }

  return streams[0] ?? null;
};

export const isClickToolIdentifier = (normalizedToolId: string): boolean => {
  if (!normalizedToolId) {
    return false;
  }
  return (
    normalizedToolId.includes('_click') ||
    normalizedToolId.endsWith('click') ||
    normalizedToolId.includes('pointer')
  );
};

export const computeClickOverlay = (
  normalizedToolId: string,
  args: Record<string, any>,
  frame: VisualFrame
): ClickOverlay | null => {
  const baseWidth =
    frame.viewportWidth ?? frame.captureWidth ?? frame.displayBounds?.width ?? undefined;
  const baseHeight =
    frame.viewportHeight ?? frame.captureHeight ?? frame.displayBounds?.height ?? undefined;
  if (!baseWidth || !baseHeight) {
    return null;
  }

  const rawX =
    toFiniteNumber(args.x) ??
    toFiniteNumber(args.screenX) ??
    toFiniteNumber(args.clientX) ??
    toFiniteNumber(args.point?.x);
  const rawY =
    toFiniteNumber(args.y) ??
    toFiniteNumber(args.screenY) ??
    toFiniteNumber(args.clientY) ??
    toFiniteNumber(args.point?.y);

  if (rawX == null || rawY == null) {
    return null;
  }

  let adjustedX = rawX;
  let adjustedY = rawY;

  let coordinateSystem =
    typeof args.coordinateSystem === 'string'
      ? args.coordinateSystem.toLowerCase()
      : undefined;
  if (!coordinateSystem) {
    if (normalizedToolId.startsWith('p1_browser_')) {
      coordinateSystem = 'viewport';
    } else if (normalizedToolId.startsWith('p1_app_')) {
      coordinateSystem = 'window';
    } else {
      coordinateSystem = 'screen';
    }
  }

  if (coordinateSystem === 'screen' && frame.displayBounds) {
    if (frame.displayBounds.x !== undefined) {
      adjustedX -= frame.displayBounds.x;
    }
    if (frame.displayBounds.y !== undefined) {
      adjustedY -= frame.displayBounds.y;
    }
  }

  if (
    coordinateSystem === 'viewport' &&
    (frame.scrollX !== undefined || frame.scrollY !== undefined)
  ) {
    adjustedX += frame.scrollX ?? 0;
    adjustedY += frame.scrollY ?? 0;
  }

  if (
    coordinateSystem === 'window' &&
    (frame.offsetX !== undefined || frame.offsetY !== undefined)
  ) {
    adjustedX += frame.offsetX ?? 0;
    adjustedY += frame.offsetY ?? 0;
  }

  const xPercent = clamp(adjustedX / baseWidth);
  const yPercent = clamp(adjustedY / baseHeight);
  return { xPercent, yPercent };
};

export interface ToolPreviewResolutionParams {
  normalizedToolId: string;
  args: Record<string, any>;
  streams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
}

export interface ToolPreviewResolution {
  stream: LiveStream | null;
  frame: VisualFrame | null;
  streamId: string | null;
}

export const resolveToolPreviewFrame = ({
  normalizedToolId,
  args,
  streams,
  resolveStreamById,
}: ToolPreviewResolutionParams): ToolPreviewResolution => {
  if (!normalizedToolId) {
    return { stream: null, frame: null, streamId: null };
  }

  const streamIdFromArgs = toIdentifierString(args.streamId);
  let stream: LiveStream | null = null;

  if (streamIdFromArgs && resolveStreamById) {
    stream = resolveStreamById(streamIdFromArgs);
  }

  if (!stream) {
    stream = findStreamForToolPreview(normalizedToolId, args, streams);
  }

  const frame = stream ? getLatestVisualFrameEntry(stream) : null;
  return {
    stream,
    frame,
    streamId: stream?.streamId ?? streamIdFromArgs ?? null,
  };
};
