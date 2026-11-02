const MIN_DESKTOP_SURFACE_RATIO = 0.45;
const MAX_DESKTOP_SURFACE_RATIO = 2.6;

export const resolveStableDesktopSurfaceAspectRatio = (
  renderSurfaceAspectRatio: string | undefined,
  effectiveRenderSurfaceSize: { width: number; height: number } | null | undefined
): string | undefined => {
  const parsedRatio = parseDesktopSurfaceAspectRatio(renderSurfaceAspectRatio);
  if (parsedRatio === null) {
    return undefined;
  }
  if (
    parsedRatio < MIN_DESKTOP_SURFACE_RATIO ||
    parsedRatio > MAX_DESKTOP_SURFACE_RATIO ||
    !effectiveRenderSurfaceSize ||
    !Number.isFinite(effectiveRenderSurfaceSize.width) ||
    !Number.isFinite(effectiveRenderSurfaceSize.height) ||
    effectiveRenderSurfaceSize.width <= 0 ||
    effectiveRenderSurfaceSize.height <= 0
  ) {
    return undefined;
  }
  return renderSurfaceAspectRatio;
};

export const parseDesktopSurfaceAspectRatio = (aspectRatio: string | undefined): number | null => {
  if (!aspectRatio) {
    return null;
  }
  const match = aspectRatio.match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/);
  if (!match) {
    return null;
  }
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return width / height;
};

export const resolveContainedDesktopSurfaceSize = (
  aspectRatio: string | undefined,
  availableSize: { width: number; height: number } | null | undefined
): { width: number; height: number } | null => {
  const ratio = parseDesktopSurfaceAspectRatio(aspectRatio);
  if (
    ratio === null ||
    !availableSize ||
    !Number.isFinite(availableSize.width) ||
    !Number.isFinite(availableSize.height) ||
    availableSize.width <= 0 ||
    availableSize.height <= 0
  ) {
    return null;
  }

  const availableRatio = availableSize.width / availableSize.height;
  if (!Number.isFinite(availableRatio) || availableRatio <= 0) {
    return null;
  }

  if (availableRatio > ratio) {
    return {
      width: Math.max(1, Math.round(availableSize.height * ratio)),
      height: Math.max(1, Math.round(availableSize.height)),
    };
  }

  return {
    width: Math.max(1, Math.round(availableSize.width)),
    height: Math.max(1, Math.round(availableSize.width / ratio)),
  };
};

export type DesktopVideoQuarterTurn = 0 | 90 | 180 | 270;

export const resolveContainedDesktopVideoGeometry = (
  intrinsicSize: { width: number; height: number },
  availableSize: { width: number; height: number } | null | undefined,
  rotation: DesktopVideoQuarterTurn = 0
): {
  intrinsicSize: { width: number; height: number };
  renderedBox: { left: number; top: number; width: number; height: number };
} | null => {
  const swapsAxes = rotation === 90 || rotation === 270;
  const orientedIntrinsicSize = swapsAxes
    ? { width: intrinsicSize.height, height: intrinsicSize.width }
    : intrinsicSize;
  const containedSize = resolveContainedDesktopSurfaceSize(
    `${orientedIntrinsicSize.width} / ${orientedIntrinsicSize.height}`,
    availableSize
  );
  if (!containedSize || !availableSize) {
    return null;
  }
  return {
    intrinsicSize: orientedIntrinsicSize,
    renderedBox: {
      left: (availableSize.width - containedSize.width) / 2,
      top: (availableSize.height - containedSize.height) / 2,
      ...containedSize,
    },
  };
};
