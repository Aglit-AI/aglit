export interface ClientTouchPoint {
  clientX: number;
  clientY: number;
}

export const getTouchDistance = (first: ClientTouchPoint, second: ClientTouchPoint): number =>
  Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
