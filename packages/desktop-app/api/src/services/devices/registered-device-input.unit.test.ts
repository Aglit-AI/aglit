const mockGetSession = jest.fn();
const mockAssignments = jest.fn();
const mockConnection = jest.fn();
const mockExecute = jest.fn();

jest.mock('tsyringe', () => ({ container: { resolve: () => ({ getSession: mockGetSession }) } }));
jest.mock('../core/file-storage-manager', () => ({ FileStorageManager: class {} }));
jest.mock('../core/desktop/remote-desktop-webrtc-service', () => ({
  RemoteDesktopWebRtcService: class {},
}));
jest.mock('../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: (...args: unknown[]) => mockAssignments(...args),
}));
jest.mock('./registered-device-service', () => ({
  resolveAssignedDeviceConnection: (...args: unknown[]) => mockConnection(...args),
}));
const mockFrameSize = jest.fn(() => ({ width: 400, height: 800 }));
jest.mock('./registered-device-capture', () => ({
  getRegisteredDeviceFrameSize: (...args: unknown[]) => mockFrameSize(...args),
}));
jest.mock('../tool/first-party-providers/iphone/tools/iphone-tool', () => ({
  IphoneTool: class {
    executeRegisteredAction = mockExecute;
  },
}));
jest.mock('../tool/first-party-providers/android/tools/android-tool', () => ({
  AndroidTool: class {
    executeRegisteredAction = mockExecute;
  },
}));

import { dispatchRegisteredDeviceInput } from './registered-device-input';
import type { WebRtcInputMessage } from '../core/desktop/remote-desktop-webrtc-input-dispatch';

const session = {
  agentId: 'agent-1',
  chatSessionId: 'chat-1',
  streamId: 'stream-1',
  target: {
    registeredDeviceId: 'phone-1',
    workspaceId: 'workspace-1',
    primaryLaptopDeviceId: 'laptop-1',
  },
};
const packet = (registeredDeviceId: string | undefined = 'phone-1') =>
  ({
    type: 'type',
    text: 'hello',
    target: {
      registeredDeviceId,
      webrtcSessionId: 'rtc-1',
      streamId: 'stream-1',
      chatSessionId: 'chat-1',
      streamType: 'desktop',
    },
  }) as WebRtcInputMessage;

beforeEach(() => {
  jest.clearAllMocks();
  mockFrameSize.mockReturnValue({ width: 400, height: 800 });
  mockGetSession.mockReturnValue(session);
  mockAssignments.mockResolvedValue([]);
  mockConnection.mockReturnValue({
    transport: 'adb',
    hostDeviceId: 'laptop-1',
    host: 'host',
    port: 5037,
    serial: 'serial-1',
  });
  mockExecute.mockResolvedValue(undefined);
});

it('rejects omitted device identity on a persisted registered session', async () => {
  const message = packet();
  delete message.target.registeredDeviceId;
  await expect(dispatchRegisteredDeviceInput('agent-1', 'chat-1', message)).rejects.toThrow(
    'no longer bound'
  );
  expect(mockExecute).not.toHaveBeenCalled();
});

it('rejects a different selected device before native input', async () => {
  await expect(
    dispatchRegisteredDeviceInput('agent-1', 'chat-1', packet('phone-2'))
  ).rejects.toThrow('no longer bound');
  expect(mockAssignments).not.toHaveBeenCalled();
  expect(mockExecute).not.toHaveBeenCalled();
});

it('rejects input when the session is deleted during assignment resolution', async () => {
  mockAssignments.mockImplementation(async () => {
    mockGetSession.mockReturnValue(null);
    return [];
  });
  await expect(dispatchRegisteredDeviceInput('agent-1', 'chat-1', packet())).rejects.toThrow(
    'released before native dispatch'
  );
  expect(mockExecute).not.toHaveBeenCalled();
});

it('uses the exact registered native connection for authorized input', async () => {
  await expect(dispatchRegisteredDeviceInput('agent-1', 'chat-1', packet())).resolves.toBe(true);
  expect(mockExecute).toHaveBeenCalledWith(
    'type',
    { text: 'hello' },
    { transport: 'adb', hostDeviceId: 'laptop-1', host: 'host', port: 5037, serial: 'serial-1' },
    expect.objectContaining({ agentId: 'agent-1', sessionId: 'chat-1' })
  );
});

const pointerPacket = (
  type: 'mouseDown' | 'mouseDrag' | 'mouseUp',
  x: number,
  y: number,
  rtcId: string
) =>
  ({
    type,
    x,
    y,
    target: { ...packet().target, webrtcSessionId: rtcId },
  }) as WebRtcInputMessage;

it('turns an ordered pointer drag into one native swipe, never a release-position tap', async () => {
  for (const message of [
    pointerPacket('mouseDown', 120, 600, 'swipe-sequence'),
    pointerPacket('mouseDrag', 120, 400, 'swipe-sequence'),
    pointerPacket('mouseUp', 120, 180, 'swipe-sequence'),
  ])
    await dispatchRegisteredDeviceInput('agent-1', 'chat-1', message);
  expect(mockExecute).toHaveBeenCalledTimes(1);
  expect(mockExecute).toHaveBeenCalledWith(
    'swipe',
    { startX: 120, startY: 600, endX: 120, endY: 180 },
    expect.anything(),
    expect.anything()
  );
});

it('does not tap for a release without a down in the same signaling session', async () => {
  await dispatchRegisteredDeviceInput(
    'agent-1',
    'chat-1',
    pointerPacket('mouseDown', 100, 100, 'old-viewer')
  );
  await dispatchRegisteredDeviceInput(
    'agent-1',
    'chat-1',
    pointerPacket('mouseUp', 100, 100, 'replacement-viewer')
  );
  expect(mockExecute).not.toHaveBeenCalled();
});

it('consumes a stationary pointer sequence once', async () => {
  await dispatchRegisteredDeviceInput(
    'agent-1',
    'chat-1',
    pointerPacket('mouseDown', 100, 100, 'tap-sequence')
  );
  await dispatchRegisteredDeviceInput(
    'agent-1',
    'chat-1',
    pointerPacket('mouseUp', 100, 100, 'tap-sequence')
  );
  await dispatchRegisteredDeviceInput(
    'agent-1',
    'chat-1',
    pointerPacket('mouseUp', 100, 100, 'tap-sequence')
  );
  expect(mockExecute).toHaveBeenCalledTimes(1);
  expect(mockExecute).toHaveBeenCalledWith(
    'tap',
    { x: 100, y: 100 },
    expect.anything(),
    expect.anything()
  );
});

const keyPacket = (key: string) =>
  ({
    type: 'key',
    key,
    target: packet().target,
  }) as WebRtcInputMessage;

it('presses lock on iPhone and power on Android', async () => {
  mockConnection.mockReturnValue({
    transport: 'ios_bridge',
    bridgeUrl: 'http://bridge',
    udid: 'udid-1',
  });
  await dispatchRegisteredDeviceInput('agent-1', 'chat-1', keyPacket('Lock'));
  expect(mockExecute).toHaveBeenCalledWith(
    'press',
    expect.objectContaining({ button: 'lock' }),
    expect.anything(),
    expect.anything()
  );

  mockExecute.mockClear();
  mockConnection.mockReturnValue({
    transport: 'adb',
    hostDeviceId: 'laptop-1',
    host: 'host',
    port: 5037,
    serial: 'serial-1',
  });
  await dispatchRegisteredDeviceInput('agent-1', 'chat-1', keyPacket('Power'));
  expect(mockExecute).toHaveBeenCalledWith(
    'press',
    expect.objectContaining({ button: 'power' }),
    expect.anything(),
    expect.anything()
  );
});

it('taps from a click even when live geometry has not been recorded yet', async () => {
  mockFrameSize.mockReturnValue(undefined);
  const click = {
    type: 'click',
    x: 120,
    y: 240,
    clickType: 'left',
    target: packet().target,
  } as WebRtcInputMessage;
  await expect(dispatchRegisteredDeviceInput('agent-1', 'chat-1', click)).resolves.toBe(true);
  expect(mockExecute).toHaveBeenCalledWith(
    'tap',
    expect.objectContaining({ x: 120, y: 240 }),
    expect.anything(),
    expect.anything()
  );
});

it('presses volume and home hardware buttons', async () => {
  await dispatchRegisteredDeviceInput('agent-1', 'chat-1', keyPacket('VolumeUp'));
  await dispatchRegisteredDeviceInput('agent-1', 'chat-1', keyPacket('volume-down'));
  await dispatchRegisteredDeviceInput('agent-1', 'chat-1', keyPacket('Home'));
  expect(mockExecute).toHaveBeenNthCalledWith(
    1,
    'press',
    expect.objectContaining({ button: 'volume-up' }),
    expect.anything(),
    expect.anything()
  );
  expect(mockExecute).toHaveBeenNthCalledWith(
    2,
    'press',
    expect.objectContaining({ button: 'volume-down' }),
    expect.anything(),
    expect.anything()
  );
  expect(mockExecute).toHaveBeenNthCalledWith(
    3,
    'press',
    expect.objectContaining({ button: 'home' }),
    expect.anything(),
    expect.anything()
  );
});
