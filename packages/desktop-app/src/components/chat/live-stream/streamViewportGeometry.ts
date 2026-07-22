export type StreamViewportSize = {
  width: number;
  height: number;
};

export const resolveTinyLandscapeContentGeometry = (
  viewportSize: StreamViewportSize,
  actionRailSize: number,
  actionRailPlacement: 'vertical' | 'horizontal' = 'vertical'
) => {
  if (actionRailPlacement === 'horizontal') {
    const usableHeight = Math.max(0, viewportSize.height - actionRailSize);
    return {
      width: usableHeight,
      height: viewportSize.width,
      left: viewportSize.width / 2,
      top: actionRailSize + usableHeight / 2,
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
