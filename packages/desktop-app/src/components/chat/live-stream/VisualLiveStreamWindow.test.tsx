/// <reference types="jest" />
/**
 * VisualLiveStreamWindow.test.tsx
 *
 * Unit tests for visual frame filtering logic.
 */
import type { ToolAnnotation, VisualFrame } from '@aglit-ai/types';

import { MAX_VISUAL_TIMELINE_FRAMES, selectFilteredVisualFrames } from './visualFrameFilter';

const buildFrame = (timestamp: number): VisualFrame => ({
  type: 'visual',
  path: `asset://frame-${timestamp}.png`,
  timestamp,
});

describe('selectFilteredVisualFrames', () => {
  it('returns all frames when annotations exist but none map to frames', () => {
    const frames = [buildFrame(1000), buildFrame(2000), buildFrame(3000)];
    const annotations: ToolAnnotation[] = [
      { action: 'noop', toolReason: 'test', timestamp: 999999 },
    ];
    const filtered = selectFilteredVisualFrames(frames, new Map(), annotations, false);
    expect(filtered).toHaveLength(frames.length);
  });

  it('returns all frames when annotations are missing', () => {
    const frames = [buildFrame(1000), buildFrame(2000)];
    const filtered = selectFilteredVisualFrames(frames, new Map(), null, false);
    expect(filtered).toHaveLength(frames.length);
  });

  it('returns filtered frames when action mapping exists', () => {
    const frames = [
      buildFrame(1000),
      buildFrame(2000),
      buildFrame(3000),
      buildFrame(4000),
      buildFrame(5000),
    ];
    const annotations: ToolAnnotation[] = [
      { action: 'click', toolReason: 'test', timestamp: 2000, coordinates: { x: 1, y: 2 } },
    ];
    const map = new Map<number, ToolAnnotation>([[2, annotations[0]]]);
    const filtered = selectFilteredVisualFrames(frames, map, annotations, false);
    expect(filtered).toHaveLength(4);
    expect(filtered[0]?.timestamp).toBe(2000);
    expect(filtered[1]?.timestamp).toBe(3000);
    expect(filtered[2]?.timestamp).toBe(4000);
    expect(filtered[3]?.timestamp).toBe(5000);
  });

  it('returns all frames when filtering would leave only one frame', () => {
    const frames = [buildFrame(1000), buildFrame(2000), buildFrame(3000)];
    const annotations: ToolAnnotation[] = [
      { action: 'click', toolReason: 'test', timestamp: 2000, coordinates: { x: 1, y: 2 } },
    ];
    const map = new Map<number, ToolAnnotation>([[1, annotations[0]]]);
    const filtered = selectFilteredVisualFrames(frames, map, annotations, false);
    expect(filtered).toHaveLength(frames.length);
  });

  it('bounds an expanded timeline with no annotations to the most recent frames', () => {
    const frames = Array.from({ length: 40 }, (_, index) => buildFrame(index + 1));

    const filtered = selectFilteredVisualFrames(frames, new Map(), null, false);

    expect(filtered).toHaveLength(MAX_VISUAL_TIMELINE_FRAMES);
    expect(filtered[0]?.timestamp).toBe(40 - MAX_VISUAL_TIMELINE_FRAMES + 1);
    expect(filtered.at(-1)?.timestamp).toBe(40);
  });

  it('keeps recent frames and recent action evidence within the timeline bound', () => {
    const frames = Array.from({ length: 40 }, (_, index) => buildFrame(index + 1));
    const annotations: ToolAnnotation[] = [
      { action: 'click', toolReason: 'older action', timestamp: 6 },
      { action: 'type', toolReason: 'recent action', timestamp: 22 },
    ];
    const map = new Map<number, ToolAnnotation>([
      [5, annotations[0]],
      [21, annotations[1]],
    ]);

    const filtered = selectFilteredVisualFrames(frames, map, annotations, false);

    expect(filtered).toHaveLength(MAX_VISUAL_TIMELINE_FRAMES);
    expect(filtered.map(frame => frame.timestamp)).toEqual(
      expect.arrayContaining([21, 22, 23, 33, 40])
    );
  });
});
