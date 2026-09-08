import { coalescePublisherInput, publisherInputCoalesceKey } from './publisher-input-coalescing';

const request = { agentId: 'agent', sessionId: 'chat' };
const scroll = {
  type: 'scroll',
  target: { streamId: 'desktop', webrtcSessionId: 'viewer' },
  coordinateSystem: 'screen',
  x: 100,
  y: 200,
  deltaY: 3,
};

describe('publisher input backpressure', () => {
  it('preserves the distance of a scroll burst in one pending packet', () => {
    let pending: Record<string, unknown> | undefined;
    for (let i = 0; i < 1000; i++) {
      pending = coalescePublisherInput(pending, { ...scroll, deltaX: -1, seq: i });
    }
    expect(pending).toEqual({ ...scroll, deltaX: -1000, deltaY: 3000, seq: 999 });
    expect(scroll.deltaY).toBe(3);
  });

  it('does not coalesce across viewers, targets, coordinate systems, or scroll positions', () => {
    const key = publisherInputCoalesceKey(request, scroll);
    for (const packet of [
      { ...scroll, target: { ...scroll.target, webrtcSessionId: 'other-viewer' } },
      { ...scroll, target: { ...scroll.target, streamId: 'other-stream' } },
      { ...scroll, coordinateSystem: 'relative' },
      { ...scroll, x: 101 },
      { ...scroll, modifiers: { shift: true } },
    ])
      expect(publisherInputCoalesceKey(request, packet)).not.toBe(key);
    expect(publisherInputCoalesceKey({ ...request, agentId: 'other' }, scroll)).not.toBe(key);
  });

  it('keeps only the latest move but never coalesces clicks, keys, or drag ordering', () => {
    const move = { ...scroll, type: 'move' };
    expect(publisherInputCoalesceKey(request, move)).toBe(
      publisherInputCoalesceKey(request, { ...move, x: 200 })
    );
    expect(coalescePublisherInput(move, { ...move, x: 200 }).x).toBe(200);
    for (const type of ['click', 'type', 'key', 'mouseDown', 'mouseDrag', 'mouseUp']) {
      expect(publisherInputCoalesceKey(request, { ...scroll, type })).toBeNull();
    }
  });
});
