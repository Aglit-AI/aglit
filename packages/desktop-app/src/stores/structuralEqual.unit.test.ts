import { areStructurallyEqual } from './structuralEqual';

describe('areStructurallyEqual', () => {
  it('treats equivalent dates and plain records as equal', () => {
    expect(
      areStructurallyEqual(
        { at: new Date('2026-09-05T06:00:00.000Z'), n: 1 },
        { at: new Date('2026-09-05T06:00:00.000Z'), n: 1 }
      )
    ).toBe(true);
    expect(areStructurallyEqual({ n: 1 }, { n: 2 })).toBe(false);
  });

  it('does not walk host objects or live-stream snapshots', () => {
    const leftStream = { id: 'pc-left' };
    const rightStream = { id: 'pc-right' };
    Object.setPrototypeOf(leftStream, { recursive: leftStream });
    Object.setPrototypeOf(rightStream, { recursive: rightStream });

    expect(areStructurallyEqual(leftStream, rightStream)).toBe(false);
    expect(
      areStructurallyEqual(
        { id: 'chat-1', liveStreamSnapshots: leftStream, title: 'Same' },
        { id: 'chat-1', liveStreamSnapshots: rightStream, title: 'Same' }
      )
    ).toBe(true);
  });

  it('does not throw when a getter tries to recurse', () => {
    const cyclic: Record<string, unknown> = {};
    Object.defineProperty(cyclic, 'self', {
      enumerable: true,
      get() {
        return cyclic;
      },
    });

    expect(() => areStructurallyEqual(cyclic, { self: cyclic })).not.toThrow();
  });
});
