import { getToolPillMouseWheelDelta } from './toolPillWheel';

const wheel = (overrides: Partial<WheelEvent> & { wheelDeltaY?: number } = {}) => ({
  deltaX: 0,
  deltaY: 100,
  deltaMode: 0,
  shiftKey: false,
  ctrlKey: false,
  ...overrides,
});

describe('tool pill mouse wheel scrolling', () => {
  it('redirects discrete Chrome mouse ticks in both directions', () => {
    expect(getToolPillMouseWheelDelta(wheel({ wheelDeltaY: -120 }), 300)).toBe(100);
    expect(getToolPillMouseWheelDelta(wheel({ deltaY: -4, wheelDeltaY: 120 }), 300)).toBe(-4);
  });

  it('normalizes line and page mouse wheels to pixels', () => {
    expect(getToolPillMouseWheelDelta(wheel({ deltaMode: 1, deltaY: 3 }), 300)).toBe(48);
    expect(getToolPillMouseWheelDelta(wheel({ deltaMode: 2, deltaY: -1 }), 300)).toBe(-300);
  });

  it.each([1.5, 12, 40, 80, 120])('leaves smooth trackpad delta %s native', deltaY => {
    expect(
      getToolPillMouseWheelDelta(wheel({ deltaY, wheelDeltaY: -deltaY * 3 }), 300)
    ).toBe(0);
  });

  it.each([
    { deltaX: 2, wheelDeltaY: -120 },
    { deltaX: 100, deltaY: 0 },
    { shiftKey: true, wheelDeltaY: -120 },
    { ctrlKey: true, wheelDeltaY: -120 },
    { deltaY: 0, wheelDeltaY: -120 },
    { wheelDeltaY: -37 },
    {},
  ])('preserves horizontal, modified, and ambiguous input: %j', event => {
    expect(getToolPillMouseWheelDelta(wheel(event), 300)).toBe(0);
  });
});