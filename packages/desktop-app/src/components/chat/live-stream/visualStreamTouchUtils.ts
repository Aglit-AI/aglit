export interface ClientTouchPoint {
  clientX: number;
  clientY: number;
}

export const getTouchDistance = (first: ClientTouchPoint, second: ClientTouchPoint): number =>
  Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);

export const getTouchCentroid = (
  first: ClientTouchPoint,
  second: ClientTouchPoint
): { x: number; y: number } => ({
  x: (first.clientX + second.clientX) / 2,
  y: (first.clientY + second.clientY) / 2,
});
