export type MeridianWindowBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export const resolveWindowRelativeMeridianPoint = (
  point: { x: number; y: number },
  bounds: MeridianWindowBounds
): { x: number; y: number } => {
  const looksWindowRelative =
    point.x >= 0 && point.y >= 0 && point.x <= bounds.width && point.y <= bounds.height;
  if (looksWindowRelative) {
    return point;
  }

  const looksScreenRelative =
    point.x >= bounds.x &&
    point.y >= bounds.y &&
    point.x <= bounds.x + bounds.width &&
    point.y <= bounds.y + bounds.height;
  if (looksScreenRelative) {
    return {
      x: point.x - bounds.x,
      y: point.y - bounds.y,
    };
  }

  return point;
};
