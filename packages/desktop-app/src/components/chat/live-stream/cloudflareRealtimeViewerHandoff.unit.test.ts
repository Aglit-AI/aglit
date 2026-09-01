import type { CloudflareRealtimeViewer } from './cloudflareRealtimeViewer';
import {
  buildCloudflareRealtimeViewerHandoffKey,
  claimCloudflareRealtimeViewer,
  claimPendingCloudflareRealtimeViewer,
  consumeCloudflareRealtimeViewerHandoffRequest,
  parkCloudflareRealtimeViewer,
  requestCloudflareRealtimeViewerHandoff,
} from './cloudflareRealtimeViewerHandoff';

const createViewer = (isReusable = true, handoffMediaPriority = isReusable ? 2 : 0) =>
  ({
    close: jest.fn().mockResolvedValue(undefined),
    detachEventHandlers: jest.fn(),
    handoffMediaPriority,
    isReusable,
  }) as unknown as CloudflareRealtimeViewer;

describe('cloudflareRealtimeViewerHandoff', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps a media-source handoff request available until a viewer is claimed', () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });
    const key = buildCloudflareRealtimeViewerHandoffKey({
      deviceId: ' device-1 ',
      streamId: ' display-1 ',
    });
    const viewer = createViewer();

    requestCloudflareRealtimeViewerHandoff({ deviceId: 'device-1', streamId: 'display-1' });

    expect(key).toBe('device-1:display-1');
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(true);
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(true);

    parkCloudflareRealtimeViewer(key, viewer);
    expect(claimCloudflareRealtimeViewer(key)).toBe(viewer);
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(false);
  });

  it('keeps the live-media viewer when multiple owners unmount during one transition', () => {
    jest.useFakeTimers();
    const key = 'device-1:display-1';
    const dormantViewer = createViewer(true, 1);
    const liveViewer = createViewer(true, 2);

    requestCloudflareRealtimeViewerHandoff({ deviceId: 'device-1', streamId: 'display-1' });
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(true);
    parkCloudflareRealtimeViewer(key, dormantViewer);
    expect(consumeCloudflareRealtimeViewerHandoffRequest(key)).toBe(true);
    parkCloudflareRealtimeViewer(key, liveViewer);

    expect(dormantViewer.close).toHaveBeenCalledTimes(1);
    expect(claimCloudflareRealtimeViewer(key)).toBe(liveViewer);
    expect(liveViewer.close).not.toHaveBeenCalled();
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

  it('waits for the outgoing presentation to park its viewer', async () => {
    jest.useFakeTimers();
    const viewer = createViewer();
    const key = 'device-1:display-1';

    requestCloudflareRealtimeViewerHandoff({ deviceId: 'device-1', streamId: 'display-1' });
    const claim = claimPendingCloudflareRealtimeViewer(key);
    parkCloudflareRealtimeViewer(key, viewer);
    await jest.runOnlyPendingTimersAsync();

    await expect(claim).resolves.toBe(viewer);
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
