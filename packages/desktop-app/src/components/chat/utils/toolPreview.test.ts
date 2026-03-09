import { describe, expect, it, jest } from '@jest/globals';
import * as os from 'os';
import * as path from 'path';

jest.mock('@aglit-ai/types', () => ({
  deriveToolIcon: (name: string) => `icon:${name}`,
  getToolSchema: (name: string) =>
    name === 'custom_web_suno' ? { appIcon: 'schema-suno-icon' } : undefined,
}));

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
    const framePath = path.join(os.tmpdir(), 'frame.png');
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_click',
      args: {},
      metadata: {
        latestFramePath: framePath,
        windowTitle: 'Browser',
        streamId: 'stream-1',
      },
      streams: [],
    });

    expect(result.frame?.path).toBe(framePath);
    expect(result.streamId).toBe('stream-1');
    expect(result.metadataLabel).toBe('Browser');
  });

  it('ignores terminal ansi metadata paths for image previews', () => {
    const framePath = path.join(os.tmpdir(), 'frame.ansi');
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_terminal_type',
      args: {},
      metadata: {
        latestFramePath: framePath,
        streamId: 'stream-2',
      },
      streams: [],
    });

    expect(result.frame).toBeNull();
    expect(result.streamId).toBe('stream-2');
  });

  it('falls back to the tool schema icon when metadata has no icon', () => {
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'custom_web_suno',
      args: {},
      metadata: {
        streamId: 'stream-3',
      },
      streams: [],
    });

    expect(result.streamIcon).toBe('schema-suno-icon');
  });
});
