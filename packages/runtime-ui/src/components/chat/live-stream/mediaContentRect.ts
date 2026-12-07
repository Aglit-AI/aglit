export type MediaContentRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

/** Fractions (0..1) of the free letterbox space placed before the media, as in CSS object-position. */
export type MediaContentAlignment = { x: number; y: number };

const CENTERED_MEDIA_ALIGNMENT: MediaContentAlignment = { x: 0.5, y: 0.5 };

const parseObjectPositionComponent = (value: string | undefined): number => {
  const token = (value || '').trim().toLowerCase();
  if (token === 'left' || token === 'top') return 0;
  if (token === 'right' || token === 'bottom') return 1;
  if (token.endsWith('%')) {
    const percent = Number.parseFloat(token);
    if (Number.isFinite(percent)) return Math.min(1, Math.max(0, percent / 100));
  }
  return 0.5;
};

/**
 * Reads the computed object-position of a media element so input mapping matches
 * where the browser actually draws a letterboxed frame (for example top-anchored
 * streams while windowed chats are open).
 */
export const getMediaObjectPositionAlignment = (media: Element): MediaContentAlignment => {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return CENTERED_MEDIA_ALIGNMENT;
  }
  const objectPosition = window.getComputedStyle(media).objectPosition || '';
  const parts = objectPosition.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) {
    return CENTERED_MEDIA_ALIGNMENT;
  }
  return {
    x: parseObjectPositionComponent(parts[0]),
    y: parseObjectPositionComponent(parts[1]),
  };
};

export const getContainedMediaContentRect = (
  rect: MediaContentRect,
  naturalSize: { width: number; height: number },
  alignment: MediaContentAlignment = CENTERED_MEDIA_ALIGNMENT
): MediaContentRect => {
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    naturalSize.width <= 0 ||
    naturalSize.height <= 0
  ) {
    return rect;
  }

  const rectRatio = rect.width / rect.height;
  const mediaRatio = naturalSize.width / naturalSize.height;
  if (!Number.isFinite(rectRatio) || !Number.isFinite(mediaRatio) || mediaRatio <= 0) {
    return rect;
  }
  if (Math.abs(rectRatio - mediaRatio) / mediaRatio <= 0.01) {
    return rect;
  }

  if (rectRatio > mediaRatio) {
    const width = rect.height * mediaRatio;
    const left = rect.left + (rect.width - width) * alignment.x;
    return {
      left,
      top: rect.top,
      right: left + width,
      bottom: rect.bottom,
      width,
      height: rect.height,
    };
  }

  const height = rect.width / mediaRatio;
  const top = rect.top + (rect.height - height) * alignment.y;
  return {
    left: rect.left,
    top,
    right: rect.right,
    bottom: top + height,
    width: rect.width,
    height,
  };
};

export const getCoveredMediaContentRect = (
  rect: MediaContentRect,
  naturalSize: { width: number; height: number }
): MediaContentRect => {
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    naturalSize.width <= 0 ||
    naturalSize.height <= 0
  ) {
    return rect;
  }

  const rectRatio = rect.width / rect.height;
  const mediaRatio = naturalSize.width / naturalSize.height;
  if (!Number.isFinite(rectRatio) || !Number.isFinite(mediaRatio) || mediaRatio <= 0) {
    return rect;
  }
  if (Math.abs(rectRatio - mediaRatio) / mediaRatio <= 0.01) {
    return rect;
  }

  if (rectRatio > mediaRatio) {
    const height = rect.width / mediaRatio;
    const top = rect.top + (rect.height - height) / 2;
    return {
      left: rect.left,
      top,
      right: rect.right,
      bottom: top + height,
      width: rect.width,
      height,
    };
  }

  const width = rect.height * mediaRatio;
  const left = rect.left + (rect.width - width) / 2;
  return {
    left,
    top: rect.top,
    right: left + width,
    bottom: rect.bottom,
    width,
    height: rect.height,
  };
};
