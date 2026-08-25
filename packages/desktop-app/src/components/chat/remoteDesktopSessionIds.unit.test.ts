import {
  buildRemoteDesktopStreamSessionId,
  liveStreamSessionBelongsToRemoteDevice,
  resolveSelectedRemoteDesktopDeviceId,
} from './remoteDesktopSessionIds';

const AGLE_DEVICE_ID = '6274c588cc041450';
const MILLY_DEVICE_ID = '6ff440cb793a8849';
const WORKSPACE_ID = '5c380cb04542b8c3a1d56ae108cd7c7d';

const streamOnlySessionIdFor = (deviceId: string): string =>
  `stream-only-${WORKSPACE_ID}-${deviceId}-aglit-agle-agent`;

describe('resolveSelectedRemoteDesktopDeviceId', () => {
  it('prefers the header selection over a lagging route or scope device', () => {
    expect(
      resolveSelectedRemoteDesktopDeviceId({
        headerDeviceId: MILLY_DEVICE_ID,
        routeDeviceId: AGLE_DEVICE_ID,
        scopeDeviceId: AGLE_DEVICE_ID,
      })
    ).toBe(MILLY_DEVICE_ID);
  });

  it('falls back to the route, then the scope store, when the header is empty', () => {
    expect(
      resolveSelectedRemoteDesktopDeviceId({
        headerDeviceId: '  ',
        routeDeviceId: AGLE_DEVICE_ID,
        scopeDeviceId: MILLY_DEVICE_ID,
      })
    ).toBe(AGLE_DEVICE_ID);
    expect(
      resolveSelectedRemoteDesktopDeviceId({
        headerDeviceId: null,
        routeDeviceId: null,
        scopeDeviceId: MILLY_DEVICE_ID,
      })
    ).toBe(MILLY_DEVICE_ID);
  });
});

describe('buildRemoteDesktopStreamSessionId', () => {
  it('keeps the remote desktop owner stable when the routed chat agent changes', () => {
    const build = (agentId: string) =>
      buildRemoteDesktopStreamSessionId({
        agentId,
        deviceId: AGLE_DEVICE_ID,
        remoteScoped: true,
        workspaceId: WORKSPACE_ID,
      });

    expect(build('root-agent')).toBe(build('aglit-agle-agent'));
    expect(build('root-agent')).toBe(`stream-only-${WORKSPACE_ID}-${AGLE_DEVICE_ID}`);
  });

  it('retains the local Electron suffix used by self-viewer detection', () => {
    expect(
      buildRemoteDesktopStreamSessionId({
        agentId: 'root-agent',
        deviceId: 'default-device',
        remoteScoped: false,
        workspaceId: 'workspace',
      })
    ).toBe('stream-only-workspace-default-device-root-agent');
  });
});

describe('liveStreamSessionBelongsToRemoteDevice', () => {
  it('accepts the selected device stream-only session and rejects another device', () => {
    expect(
      liveStreamSessionBelongsToRemoteDevice({
        sessionId: streamOnlySessionIdFor(MILLY_DEVICE_ID),
        deviceId: MILLY_DEVICE_ID,
      })
    ).toBe(true);
    expect(
      liveStreamSessionBelongsToRemoteDevice({
        sessionId: streamOnlySessionIdFor(AGLE_DEVICE_ID),
        deviceId: MILLY_DEVICE_ID,
      })
    ).toBe(false);
  });

  it('does not treat a leftover chat UUID as the selected device desktop', () => {
    expect(
      liveStreamSessionBelongsToRemoteDevice({
        sessionId: '34cf1652-59b9-4a81-9205-131c6ded828b',
        deviceId: MILLY_DEVICE_ID,
      })
    ).toBe(false);
  });

  it('allows unmatched sessions only when no device is selected', () => {
    expect(
      liveStreamSessionBelongsToRemoteDevice({
        sessionId: streamOnlySessionIdFor(AGLE_DEVICE_ID),
        deviceId: null,
      })
    ).toBe(true);
    expect(
      liveStreamSessionBelongsToRemoteDevice({
        sessionId: '',
        deviceId: MILLY_DEVICE_ID,
      })
    ).toBe(false);
  });
});
