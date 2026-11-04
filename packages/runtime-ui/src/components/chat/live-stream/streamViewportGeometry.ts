export type StreamViewportSize = {
  width: number;
  height: number;
};

export const resolveTinyLandscapeContentGeometry = (
  viewportSize: StreamViewportSize,
  actionRailSize: number,
  actionRailPlacement: 'vertical' | 'overlay-bottom' = 'vertical'
) => {
  if (actionRailPlacement === 'overlay-bottom') {
    // The rotated mobile action rail overlays the bottom safe-area strip. Do not
    // shrink the media around it: the desktop should still use the full viewport.
    return {
      width: viewportSize.height,
      height: viewportSize.width,
      left: viewportSize.width / 2,
      top: viewportSize.height / 2,
    };
  }

  const usableWidth = Math.max(0, viewportSize.width - actionRailSize);
  return {
    width: viewportSize.height,
    height: usableWidth,
    left: usableWidth / 2,
    top: viewportSize.height / 2,
  };
};
