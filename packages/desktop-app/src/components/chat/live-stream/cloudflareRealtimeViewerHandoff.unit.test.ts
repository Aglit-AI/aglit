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

  it('consumes a presentation handoff request exactly once', () => {
    jest.useFakeTimers({ now: 1_700_000_000_000 });

    requestCloudflareRealtimeViewerHandoff(' session-1 ');

    expect(consumeCloudflareRealtimeViewerHandoffRequest('session-1')).toBe(true);
    expect(consumeCloudflareRealtimeViewerHandoffRequest('session-1')).toBe(false);
  });

  it('reclaims the same reusable viewer without closing its media session', () => {
    jest.useFakeTimers();
    const viewer = createViewer();
    const key = buildCloudflareRealtimeViewerHandoffKey({
      agentId: 'agent-1',
      deviceId: 'device-1',
      sessionId: 'session-1',
      streamId: 'stream-1',
      workspaceId: 'workspace-1',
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
