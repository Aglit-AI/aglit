import { clampMobileActionRailPosition } from './MobileDraggableActionRail';

describe('mobile draggable stream actions', () => {
  it('keeps the rail inside every safe-area edge', () => {
    const viewport = { width: 844, height: 390 };
    const rail = { width: 56, height: 220 };
    const insets = { top: 0, right: 21, bottom: 0, left: 59 };

    expect(clampMobileActionRailPosition({ left: -50, top: -50 }, rail, viewport, insets)).toEqual({
      left: 71,
      top: 12,
    });
    expect(clampMobileActionRailPosition({ left: 900, top: 500 }, rail, viewport, insets)).toEqual({
      left: 755,
      top: 158,
    });
  });
});
