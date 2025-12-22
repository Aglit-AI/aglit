import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../../stores/liveStreamStore', () => ({
  deriveStreamTargetHints: jest.fn(() => ({ streamId: null })),
  findStreamForToolPreview: jest.fn(() => null),
}));

import { computeClickOverlay, resolveToolPreviewFrame } from './toolPreview';

describe('computeClickOverlay', () => {
  it('calculates percent coordinates within the frame', () => {
    // Coordinates should normalize to a 0..1 range.
    const frame = { viewportWidth: 200, viewportHeight: 100 } as any;
    const overlay = computeClickOverlay({ x: 50, y: 25 }, frame);

    expect(overlay).toEqual({ xPercent: 0.25, yPercent: 0.25 });
  });

  it('adjusts for display bounds and clamps values', () => {
    // Screen coordinates should be offset by display bounds.
    const frame = {
      captureWidth: 100,
      captureHeight: 100,
      displayBounds: { x: 10, y: 20, width: 100, height: 100 },
    } as any;
    const overlay = computeClickOverlay({ x: 5, y: 5 }, frame);

    expect(overlay).toEqual({ xPercent: 0, yPercent: 0 });
  });
});

describe('resolveToolPreviewFrame', () => {
  it('uses metadata frame/path data when no stream is resolved', () => {
    // Metadata should produce a frame and label even without streams.
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_click',
      args: {},
      metadata: {
        latestFramePath: '/tmp/frame.png',
        windowTitle: 'Browser',
        streamId: 'stream-1',
      },
      streams: [],
    });

    expect(result.frame?.path).toBe('/tmp/frame.png');
    expect(result.streamId).toBe('stream-1');
    expect(result.metadataLabel).toBe('Browser');
  });
});
