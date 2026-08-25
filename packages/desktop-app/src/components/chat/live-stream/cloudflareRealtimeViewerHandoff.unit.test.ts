import type { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';
import {
  buildCloudflareRealtimeViewerHandoffKey,
  claimCloudflareRealtimeViewer,
  consumeCloudflareRealtimeViewerHandoffRequest,
  parkCloudflareRealtimeViewer,
  requestCloudflareRealtimeViewerHandoff,
} from './cloudflareRealtimeViewerHandoff';

const createViewer = (isReusable = true) =>
  ({
    close: jest.fn().mockResolvedValue(undefined),
    detachEventHandlers: jest.fn(),
    isReusable,
  }) as unknown as CloudflareRealtimeViewer;

describe('cloudflareRealtimeViewerHandoff', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('consumes a media-source handoff request exactly once across chat session owners', () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    const key = buildCloudflareRealtimeViewerHandoffKey({
      deviceId: ' device-1 ',
      streamId: ' display-1 ',
    });

    requestCloudflareRealtimeViewerHandoff({ deviceId: 'device-1', streamId: 'display-1' });

    expect(key).toBe('device-1:display-1');
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(true);
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(false);
  });

  it('reclaims the same reusable viewer without closing its media session', () => {
    jest.useFakeTimers();
    const viewer = createViewer();
    const key = buildCloudflareRealtimeViewerHandoffKey({
      deviceId: 'device-1',
      streamId: 'stream-1',
    });

    parkCloudflareRealtimeViewer(key, viewer);

    expect(viewer.detachEventHandlers).toHaveBeenCalledTimes(1);
    expect(claimCloudflareRealtimeViewer(key)).toBe(viewer);
    expect(viewer.close).not.toHaveBeenCalled();

    jest.advanceTimersByTime(5_000);
    expect(viewer.close).not.toHaveBeenCalled();
  });

  it('closes an unclaimed viewer after the bounded handoff window', () => {
    jest.useFakeTimers();
    const viewer = createViewer();
    const key = 'agent:device:session:stream:workspace:unclaimed';

    parkCloudflareRealtimeViewer(key, viewer);
    jest.advanceTimersByTime(5_000);

    expect(viewer.close).toHaveBeenCalledTimes(1);
    expect(claimCloudflareRealtimeViewer(key)).toBeNull();
  });
});
