export type StreamViewportSize = {
  width: number;
  height: number;
};

export const resolveTinyLandscapeContentGeometry = (
  viewportSize: StreamViewportSize,
  actionRailWidth: number
) => {
  const usableWidth = Math.max(0, viewportSize.width - actionRailWidth);
  return {
    width: viewportSize.height,
    height: usableWidth,
    left: usableWidth / 2,
    top: viewportSize.height / 2,
  };
};
