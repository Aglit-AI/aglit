import { describe, expect, it, jest } from '@jest/globals';
import * as os from 'os';
import * as path from 'path';

jest.mock('@aglit-ai/types', () => ({
  WELL_KNOWN_APP_IDS: {
    FILE: 'file',
    TERMINAL: 'terminal',
  },
  deriveToolIcon: (name: string) => `icon:${name}`,
  getToolSchema: (name: string) =>
    name === 'custom_web_suno' ? { appIcon: 'schema-suno-icon' } : undefined,
}));

jest.mock('../../../stores/liveStreamStore', () => ({
  deriveStreamTargetHints: jest.fn(() => ({ streamId: null })),
  findStreamForToolPreview: jest.fn(() => null),
  hasUniqueStreamTargetTuple: jest.fn(() => false),
  streamMatchesTargetTuple: jest.fn(() => true),
}));

import {
  computeClickOverlay,
  resolveToolPreviewFrame,
  resolveToolPreviewMetadata,
} from './toolPreview';

describe('resolveToolPreviewMetadata', () => {
  it('preserves an execution-specific frame from the persisted tool response', () => {
    const imageAssetUri = '/session-assets/agent/session/browser/view-123.png';
    const metadata = resolveToolPreviewMetadata({
      toolName: 'p1_browser',
      metadata: { resolvedToolId: 'p1_browser' },
      fullToolData: {
        response: {
          _meta: {
            action: 'view',
            imageAssetUri,
            streamId: 'browser-tab-1',
          },
        },
      },
    } as any);

    expect(metadata).toMatchObject({
      action: 'view',
      imageAssetUri,
      streamId: 'browser-tab-1',
    });
  });

  it('keeps each persisted browser screenshot ahead of the shared stream latest frame', () => {
    const firstScreenshot = '/session-assets/agent/session/browser/view-123.png';
    const secondScreenshot = '/session-assets/agent/session/browser/view-456.png';
    const latestSharedFrame = '/session-assets/agent/session/browser/latest.png';
    const stream = {
      streamId: 'browser-tab-1',
      appId: 'com.google.Chrome',
      tabId: 'tab-1',
      status: 'running',
      updatedAt: 300,
      frames: [{ type: 'visual', path: latestSharedFrame, timestamp: 300 }],
    } as any;
    const buildExecution = (id: string, imageAssetUri: string) =>
      ({
        id,
        toolName: 'p1_browser',
        arguments: { action: 'view', streamId: 'browser-tab-1' },
        metadata: { resolvedToolId: 'p1_browser' },
        fullToolData: {
          response: {
            _meta: {
              action: 'view',
              imageAssetUri,
              streamId: 'browser-tab-1',
            },
          },
        },
      }) as any;

    const resolveExecutionFrame = (execution: any) => {
      const restoredExecution = JSON.parse(JSON.stringify(execution));
      return resolveToolPreviewFrame({
        normalizedToolId: 'p1_browser',
        args: restoredExecution.arguments,
        metadata: resolveToolPreviewMetadata(restoredExecution),
        executionId: restoredExecution.id,
        streams: [stream],
      }).frame?.path;
    };

    expect(resolveExecutionFrame(buildExecution('exec-123', firstScreenshot))).toBe(
      firstScreenshot
    );
    expect(resolveExecutionFrame(buildExecution('exec-456', secondScreenshot))).toBe(
      secondScreenshot
    );
  });
});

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

  it('uses beforeFrame metadata when present', () => {
    const framePath = path.join(os.tmpdir(), 'before-frame.png');
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_attach_debugger',
      args: {},
      metadata: {
        beforeFrame: {
          path: framePath,
        },
        appName: 'Meridian',
      },
      streams: [],
    });

    expect(result.frame?.path).toBe(framePath);
    expect(result.metadataLabel).toBe('Meridian');
  });

  it('prefers the execution afterFrame over a newer live stream frame', () => {
    const proofPath = '/session-assets/sessions/session-1/apps/app/proof.webp';
    const livePath = '/session-assets/sessions/session-1/apps/app/later.webp';
    const stream = {
      streamId: 'window:15080',
      appId: 'ai.aglit-dev.desktop',
      windowId: '15080',
      status: 'running',
      updatedAt: 500,
      frames: [{ type: 'visual', path: livePath, timestamp: 500 }],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_desktop',
      args: { action: 'click', windowId: '15080' },
      metadata: {
        action: 'click',
        windowId: '15080',
        afterFrame: { sessionAssetUri: proofPath, timestamp: 400 },
      },
      streams: [stream],
    });

    expect(result.stream?.streamId).toBe('window:15080');
    expect(result.frame?.path).toBe(proofPath);
  });

  it('uses nested preview frame metadata when present', () => {
    const framePath = 'data:image/webp;base64,preview-frame';
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_attach_debugger',
      args: {},
      metadata: {
        preview: {
          frame: {
            path: framePath,
          },
        },
      },
      streams: [],
    });

    expect(result.frame?.path).toBe(framePath);
  });

  it.each([
    {
      label: 'asset',
      previewPayload: {
        asset: { kind: 'image', url: '/session-assets/agent/session/browser/frame.jpg' },
      },
    },
    {
      label: 'attachments',
      previewPayload: {
        attachments: [
          { kind: 'video', url: '/session-assets/agent/session/browser/recording.mp4' },
          { kind: 'image', sessionAssetUri: '/session-assets/agent/session/browser/frame.webp' },
        ],
      },
    },
    {
      label: 'asset field',
      previewPayload: {
        fields: [
          {
            name: 'proof',
            type: 'asset',
            value: [{ kind: 'image', path: '/session-assets/agent/session/browser/frame.png' }],
          },
        ],
      },
    },
  ])('uses a structured preview payload $label image', ({ previewPayload }) => {
    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_close',
      args: {},
      metadata: { previewPayload },
      streams: [],
    });

    expect(result.frame?.path).toMatch(/\/session-assets\/agent\/session\/browser\/frame\./);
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

  it('prefers tabId alias matching over windowId for browser streams', () => {
    const staleWindowMatch = {
      streamId: 'browser-stream-old',
      appId: 'com.google.Chrome',
      windowId: 'shared-window',
      tabId: 'tab-a',
      updatedAt: 100,
      timestamp: 100,
      status: 'ended',
      frames: [{ type: 'visual', path: path.join(os.tmpdir(), 'old.png'), timestamp: 100 }],
    } as any;
    const correctTabMatch = {
      streamId: 'browser-stream-new',
      appId: 'com.google.Chrome',
      windowId: 'shared-window',
      tabId: 'tab-b',
      updatedAt: 200,
      timestamp: 200,
      status: 'running',
      frames: [{ type: 'visual', path: path.join(os.tmpdir(), 'new.png'), timestamp: 200 }],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_click',
      args: {
        streamId: 'browser-stream-old',
        windowId: 'shared-window',
        tabId: 'tab-b',
      },
      metadata: {
        windowId: 'shared-window',
        tabId: 'tab-b',
      },
      streams: [staleWindowMatch, correctTabMatch],
    });

    expect(result.stream?.streamId).toBe('browser-stream-new');
    expect(result.frame?.path).toBe(path.join(os.tmpdir(), 'new.png'));
  });

  it('prefers executionId annotation matches before generic browser fallback', () => {
    const wrongChromeStream = {
      streamId: 'browser-stream-wrong',
      appId: 'com.google.Chrome',
      windowId: 'shared-window',
      tabId: 'tab-a',
      updatedAt: 300,
      timestamp: 300,
      status: 'running',
      frames: [{ type: 'visual', path: path.join(os.tmpdir(), 'wrong.png'), timestamp: 300 }],
    } as any;
    const annotatedChromeStream = {
      streamId: 'browser-stream-right',
      appId: 'com.google.Chrome',
      windowId: 'other-window',
      tabId: 'tab-b',
      updatedAt: 100,
      timestamp: 100,
      status: 'running',
      annotations: [{ timestamp: 100, executionId: 'exec-123' }],
      frames: [{ type: 'visual', path: path.join(os.tmpdir(), 'right.png'), timestamp: 100 }],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'custom_web_grok',
      args: {},
      executionId: 'exec-123',
      metadata: {
        appId: 'com.google.Chrome',
        windowName: 'Google Chrome',
      },
      streams: [wrongChromeStream, annotatedChromeStream],
    });

    expect(result.stream?.streamId).toBe('browser-stream-right');
    expect(result.frame?.path).toBe(path.join(os.tmpdir(), 'right.png'));
  });

  it('prefers metadata image preview frame for browser view actions', () => {
    const streamScreenshotPath = path.join(os.tmpdir(), 'browser-view-stream.png');
    const previewImageUrl = 'https://images.example.com/preview.png';
    const stream = {
      streamId: 'browser-stream-view',
      appId: 'com.google.Chrome',
      windowId: 'window:1',
      tabId: 'tab:12',
      updatedAt: 300,
      timestamp: 300,
      status: 'running',
      frames: [{ type: 'visual', path: streamScreenshotPath, timestamp: 300 }],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_view',
      args: {
        streamId: 'browser-stream-view',
      },
      metadata: {
        action: 'view',
        previewImageUrl,
        thumbnailPath: previewImageUrl,
      },
      streams: [stream],
    });

    expect(result.stream).toBeNull();
    expect(result.streamId).toBe('browser-stream-view');
    expect(result.frame?.path).toBe(previewImageUrl);
  });

  it('prefers metadata icon over stream icon for browser actions', () => {
    const stream = {
      streamId: 'browser-stream-icon',
      appId: 'com.google.Chrome',
      appIcon: 'browser-icon',
      windowId: 'window:12',
      tabId: 'tab:99',
      updatedAt: 300,
      timestamp: 300,
      status: 'running',
      frames: [
        { type: 'visual', path: path.join(os.tmpdir(), 'browser-icon.png'), timestamp: 300 },
      ],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_browser_click',
      args: {
        streamId: 'browser-stream-icon',
      },
      metadata: {
        action: 'click',
        tabId: '99',
        appIcon: 'website-favicon',
      },
      streams: [stream],
    });

    expect(result.stream?.streamId).toBe('browser-stream-icon');
    expect(result.streamIcon).toBe('website-favicon');
  });

  it('keeps terminal tools pinned to terminal streams instead of alias visual streams', () => {
    const terminalStream = {
      streamId: 'terminal-session-1',
      appId: 'terminal',
      appName: 'Terminal',
      windowId: 'terminal-session-1',
      updatedAt: 100,
      timestamp: 100,
      status: 'running',
      frames: [{ type: 'terminal', path: path.join(os.tmpdir(), 'terminal.ansi'), timestamp: 100 }],
    } as any;
    const itermVisualStream = {
      streamId: '131',
      appId: 'com.googlecode.iterm2',
      appName: 'iTerm',
      windowId: '131',
      updatedAt: 200,
      timestamp: 200,
      status: 'running',
      frames: [{ type: 'visual', path: path.join(os.tmpdir(), 'iterm.png'), timestamp: 200 }],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_terminal',
      args: {
        streamId: 'terminal-session-1',
        windowId: 'terminal-session-1',
      },
      metadata: {
        streamId: 'terminal-session-1',
        windowId: 'terminal-session-1',
        appId: 'terminal',
      },
      streams: [terminalStream, itermVisualStream],
    });

    expect(result.stream?.streamId).toBe('terminal-session-1');
    expect(result.stream?.appId).toBe('terminal');
    expect(result.frame).toBeNull();
  });

  it('does not attach live stream previews to terminal query searches', () => {
    const terminalStream = {
      streamId: 'terminal-query-1',
      appId: 'terminal',
      appName: 'Terminal',
      windowId: 'terminal-query-1',
      updatedAt: 100,
      timestamp: 100,
      status: 'ended',
      frames: [{ type: 'terminal', path: path.join(os.tmpdir(), 'query.ansi'), timestamp: 100 }],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_terminal',
      args: {
        action: 'query',
        streamId: 'terminal-query-1',
      },
      metadata: {
        streamId: 'terminal-query-1',
      },
      streams: [terminalStream],
    });

    expect(result.stream).toBeNull();
    expect(result.streamId).toBe('terminal-query-1');
    expect(result.frame).toBeNull();
  });

  it('prefers file streams for file mutation previews', () => {
    const terminalStream = {
      streamId: 'terminal-session-1',
      appId: 'terminal',
      appName: 'Terminal',
      windowId: 'terminal-session-1',
      updatedAt: 200,
      timestamp: 200,
      status: 'running',
      frames: [{ type: 'terminal', path: path.join(os.tmpdir(), 'terminal.ansi'), timestamp: 200 }],
    } as any;
    const fileStream = {
      streamId: 'file-src-app-tsx',
      appId: 'file',
      appName: 'File',
      windowId: '/repo/src/App.tsx',
      updatedAt: 100,
      timestamp: 100,
      status: 'ended',
      frames: [
        {
          type: 'file',
          operation: 'update',
          summary: 'Updated file',
          before: 'old',
          after: 'new',
          diff: '-old\n+new',
          timestamp: 100,
        },
      ],
    } as any;

    const result = resolveToolPreviewFrame({
      normalizedToolId: 'p1_file',
      args: {
        action: 'write',
        path: '/repo/src/App.tsx',
      },
      metadata: {
        action: 'write',
        windowId: 'file-src-app-tsx',
      },
      streams: [terminalStream, fileStream],
    });

    expect(result.stream?.streamId).toBe('file-src-app-tsx');
    expect(result.stream?.appId).toBe('file');
  });
});
