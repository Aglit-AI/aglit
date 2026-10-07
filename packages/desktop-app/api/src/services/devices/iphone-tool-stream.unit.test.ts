import {
  buildIphoneToolStream,
  registerIphoneToolStream,
  selectIphoneToolStreamDevice,
} from './iphone-tool-stream';

jest.mock('../tool/first-party-providers/common/tart-guest-gateway', () => ({
  rewriteTartGuestBridgeUrl: (url: string) => url.replace(/\/$/, ''),
}));

const phone = {
  deviceId: 'phone',
  displayName: 'Assigned iPhone',
  kind: 'phone' as const,
  platform: 'ios' as const,
  capabilities: ['screen_view' as const],
};
const registry = {
  devices: [
    {
      descriptor: {
        deviceId: 'laptop',
        displayName: 'Laptop',
        kind: 'laptop',
        platform: 'mac',
        capabilities: ['screen_view'],
      },
      workspaceIds: ['workspace'],
    },
    { descriptor: phone, workspaceIds: ['workspace'] },
    { descriptor: { ...phone, deviceId: 'other-phone' }, workspaceIds: ['workspace'] },
  ],
  runtimeRegistrations: [
    {
      deviceId: 'laptop',
      availability: 'online',
      connection: { transport: 'desktop', hostDeviceId: 'laptop' },
    },
    {
      deviceId: 'phone',
      availability: 'online',
      connection: {
        transport: 'ios_bridge',
        hostDeviceId: 'laptop',
        udid: 'native-phone',
        bridgeUrl: 'http://bridge/',
      },
    },
    {
      deviceId: 'other-phone',
      availability: 'online',
      connection: {
        transport: 'ios_bridge',
        hostDeviceId: 'laptop',
        udid: 'other-native',
        bridgeUrl: 'http://bridge/',
      },
    },
  ],
};
const assignments = [
  {
    employeeId: 'employee',
    agentId: 'agent',
    primaryLaptopDeviceId: 'laptop',
    additionalDeviceIds: ['phone'],
  },
];
const scope = { workspaceId: 'workspace', agentId: 'agent', primaryLaptopDeviceId: 'laptop' };
const target = { udid: 'native-phone', bridgeUrl: 'http://bridge' };

const mockScope = jest.fn();
const mockAssignments = jest.fn();
const mockPublish = jest.fn();
const mockPersist = jest.fn();
jest.mock('tsyringe', () => ({
  container: {
    resolve: (token: { name: string }) =>
      token.name === 'FileStorageManager'
        ? {}
        : { publishEvent: mockPublish, persistStreamSnapshot: mockPersist },
  },
}));
jest.mock('../core/file-storage-manager', () => ({
  FileStorageManager: class FileStorageManager {},
}));
jest.mock('../tool/first-party-providers/system/tools/workspace-scope', () => ({
  resolveWorkspaceScope: (...args: unknown[]) => mockScope(...args),
}));
jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: (...args: unknown[]) => mockAssignments(...args),
}));
jest.mock('../live-stream/live-stream-controller-service', () => ({
  LiveStreamControllerService: class LiveStreamControllerService {},
}));

describe('iPhone stream publication', () => {
  const context = { id: 'call', agentId: 'agent', sessionId: 'chat' };
  const originalHost = process.env.AGLIT_MANAGED_DEVICE_ID;
  beforeAll(() => {
    jest.doMock(
      '../../../../../public-api/src/worker/registered-device-catalog.json',
      () => registry
    );
  });
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.AGLIT_MANAGED_DEVICE_ID = 'laptop';
    mockScope.mockResolvedValue({ workspaceId: 'workspace', workspaceIdSource: 'session' });
    mockAssignments.mockResolvedValue(assignments);
  });
  afterAll(() => {
    if (originalHost === undefined) delete process.env.AGLIT_MANAGED_DEVICE_ID;
    else process.env.AGLIT_MANAGED_DEVICE_ID = originalHost;
  });
  it('publishes and persists the exact assigned phone in the original chat', async () => {
    const stream = await registerIphoneToolStream(target, context);
    expect(stream?.registeredDeviceId).toBe('phone');
    expect(mockScope).toHaveBeenCalledWith({}, {}, context);
    expect(mockAssignments).toHaveBeenCalledWith({}, 'workspace');
    expect(mockPublish).toHaveBeenCalledWith('agent', 'chat', stream);
    expect(mockPersist).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent',
        sessionId: 'chat',
        streamId: 'device:phone',
        snapshot: stream,
      })
    );
  });
  it('does not publish using default workspace or an unassigned native target', async () => {
    mockScope.mockResolvedValueOnce({ workspaceId: 'workspace', workspaceIdSource: 'default' });
    expect(await registerIphoneToolStream(target, context)).toBeNull();
    expect(mockAssignments).not.toHaveBeenCalled();
    expect(await registerIphoneToolStream({ ...target, udid: 'other-native' }, context)).toBeNull();
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockPersist).not.toHaveBeenCalled();
  });
});

describe('iPhone tool stream assignment', () => {
  it('binds the actual phone and bridge within the session employee assignment', () => {
    expect(selectIphoneToolStreamDevice(registry, assignments, scope, target)?.deviceId).toBe(
      'phone'
    );
    expect(
      selectIphoneToolStreamDevice(registry, assignments, scope, {
        ...target,
        udid: 'other-native',
      })
    ).toBeNull();
    expect(
      selectIphoneToolStreamDevice(registry, assignments, scope, {
        ...target,
        bridgeUrl: 'http://other',
      })
    ).toBeNull();
    expect(() =>
      selectIphoneToolStreamDevice(
        registry,
        assignments,
        { ...scope, workspaceId: 'other' },
        target
      )
    ).toThrow();
    expect(() =>
      selectIphoneToolStreamDevice(registry, assignments, { ...scope, agentId: 'other' }, target)
    ).toThrow();
  });

  it('does not select offline or differently hosted registrations', () => {
    for (const change of [{ availability: 'offline' }]) {
      const changed = {
        ...registry,
        runtimeRegistrations: registry.runtimeRegistrations.map(entry =>
          entry.deviceId === 'phone' ? { ...entry, ...change } : entry
        ),
      };
      expect(selectIphoneToolStreamDevice(changed, assignments, scope, target)).toBeNull();
    }
    const wrongHost = {
      ...registry,
      runtimeRegistrations: registry.runtimeRegistrations.map(entry =>
        entry.deviceId === 'phone'
          ? { ...entry, connection: { ...entry.connection, hostDeviceId: 'other' } }
          : entry
      ),
    };
    expect(() => selectIphoneToolStreamDevice(wrongHost, assignments, scope, target)).toThrow();
  });

  it('uses the same device stream for repeated actions and retains scoped screenshot proof', () => {
    const context = { agentId: 'agent', sessionId: 'chat' };
    const initial = buildIphoneToolStream(phone, context);
    const proof = '/session-assets/agent/chat/iphone/proof.png';
    const after = buildIphoneToolStream(phone, context, proof);
    expect(initial).toMatchObject({
      streamId: 'device:phone',
      registeredDeviceId: 'phone',
      appId: 'desktop',
      appName: 'Assigned iPhone',
      desktopPlatform: 'ios',
      status: 'running',
      frames: [],
    });
    expect(after.streamId).toBe(initial.streamId);
    expect(after.frames).toEqual([expect.objectContaining({ type: 'visual', path: proof })]);
    expect(JSON.stringify(after)).not.toContain('bridge');
    expect(JSON.stringify(after)).not.toContain('native-phone');
  });

  it('never registers hidden, unscoped, hydration-only or cancelled calls', async () => {
    for (const context of [
      undefined,
      { id: 'call', agentId: 'agent' },
      { id: 'call', agentId: 'agent', sessionId: 'hidden' },
      { id: 'call', agentId: 'agent', sessionId: 'chat', hiddenFromConversation: true },
      { id: 'call', agentId: 'agent', sessionId: 'chat', persistExecution: false },
      { id: 'call', agentId: 'agent', sessionId: 'chat', abortSignal: AbortSignal.abort() },
    ])
      expect(await registerIphoneToolStream(target, context)).toBeNull();
  });
});
