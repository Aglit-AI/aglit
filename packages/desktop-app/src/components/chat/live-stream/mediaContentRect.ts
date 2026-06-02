export type MediaContentRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export const getContainedMediaContentRect = (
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
  }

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
