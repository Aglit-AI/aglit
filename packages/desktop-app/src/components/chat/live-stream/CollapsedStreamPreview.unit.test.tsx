import type { LiveStream } from '@aglit-ai/types';
import { render } from '@testing-library/react';

import { CollapsedStreamPreview } from './CollapsedStreamPreview';

let mockLiveStreamState: {
  streams: Record<string, Record<string, LiveStream>>;
} = { streams: {} };

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (
    selector: (state: { streams: Record<string, Record<string, LiveStream>> }) => unknown
  ) => selector(mockLiveStreamState),
  deriveStreamTargetHints: () => ({}),
  findBestMatchingLiveStreamAcrossSessions: () => null,
  getVisualFrames: (entry: LiveStream) =>
    (entry.frames ?? []).filter(frame => frame?.type === 'visual'),
  hasUniqueStreamTargetTuple: () => false,
  streamMatchesTargetTuple: () => false,
}));

jest.mock('../../shared/SecureMedia', () => ({
  SecureImage: ({ src, className }: { src: string; className?: string }) => (
    <img alt="" data-testid="collapsed-preview-frame" src={src} className={className} />
  ),
  resolveSessionAssetSrc: (paths: string[]) => paths[0],
}));

jest.mock('../shared/ToolPillIcon', () => ({
  ToolPillIcon: ({
    src,
    sizeClassName,
    className,
    fallback,
  }: {
    src?: string | null;
    sizeClassName?: string;
    className?: string;
    fallback?: React.ReactNode;
  }) =>
    src ? (
      <img alt="" src={src} className={[sizeClassName, className].filter(Boolean).join(' ')} />
    ) : (
      <>{fallback}</>
    ),
}));

const buildMeridianStream = (): LiveStream =>
  ({
    streamId: 'meridian-stream',
    appId: 'com.meridian.desktop',
    appName: 'Meridian',
    appIcon: '/icons/meridian.png',
    windowId: 'window-1',
    windowName: 'Meridian',
    status: 'running',
    timestamp: 100,
    createdAt: 100,
    updatedAt: 100,
    sessionId: 'session-1',
    agentId: 'agent-1',
    annotations: [],
    frames: [
      {
        type: 'visual',
        path: '/frames/meridian.png',
        timestamp: 100,
      },
    ],
  }) as LiveStream;

describe('CollapsedStreamPreview', () => {
  beforeEach(() => {
    mockLiveStreamState = {
      streams: {
        'session-1': {
          'meridian-stream': buildMeridianStream(),
        },
      },
    };
  });

  it('keeps the Meridian app icon size stable when the thumbnail is emphasized', () => {
    const { container, rerender } = render(
      <CollapsedStreamPreview
        sessionId="session-1"
        streamId="meridian-stream"
        onExpand={() => {}}
      />
    );

    const normalIcon = getMeridianIcon(container);
    const normalIconBox = normalIcon.closest('span');

    expect(normalIcon.className).toContain('h-full');
    expect(normalIcon.className).toContain('w-full');
    expect(normalIconBox?.style.width).toBe('14px');
    expect(normalIconBox?.style.height).toBe('14px');

    rerender(
      <CollapsedStreamPreview
        sessionId="session-1"
        streamId="meridian-stream"
        emphasized
        onExpand={() => {}}
      />
    );

    const emphasizedIcon = getMeridianIcon(container);
    const emphasizedIconBox = emphasizedIcon.closest('span');

    expect(emphasizedIcon.className).toContain('h-full');
    expect(emphasizedIcon.className).toContain('w-full');
    expect(emphasizedIconBox?.style.width).toBe('14px');
    expect(emphasizedIconBox?.style.height).toBe('14px');
  });
});

function getMeridianIcon(container: HTMLElement): HTMLImageElement {
  const icon = container.querySelector('img[src="/icons/meridian.png"]');
  if (!(icon instanceof HTMLImageElement)) {
    throw new Error('Expected Meridian app icon to render');
  }
  return icon;
}
