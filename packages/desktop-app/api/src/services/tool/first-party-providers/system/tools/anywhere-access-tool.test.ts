import { callLocalSdkIpc } from '@aglit-ai/sdk';

jest.mock('tsyringe', () => ({
  container: { resolve: () => ({ getRegisteredDeviceId: async () => 'registered-device' }) },
}));

jest.mock('../../../../remote/remote-access-service', () => ({
  RemoteAccessService: class {},
  getDeviceInfo: jest.fn(() => ({
    deviceId: 'abcdef1234567890',
    deviceName: 'Mock Demo Mac',
  })),
}));

import { AnywhereAccessTool } from './anywhere-access-tool';

jest.mock('@aglit-ai/sdk', () => ({
  callLocalSdkIpc: jest.fn(),
}));

describe('AnywhereAccessTool', () => {
  const callLocalSdkIpcMock = jest.mocked(callLocalSdkIpc);

  beforeEach(() => {
    jest.restoreAllMocks();
    callLocalSdkIpcMock.mockReset();
  });

  it('enables anywhere access via the local system settings route', async () => {
    callLocalSdkIpcMock.mockResolvedValueOnce({
      success: true,
      publicUrl: 'https://demo.aglit.ai',
      requireTwoFactor: false,
    });

    const tool = new AnywhereAccessTool();
    const result = await tool.execute({ action: 'enable_anywhere_access' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'PUT',
      path: '/system/settings/anywhere-access',
      body: {
        enableAnywhereAccess: true,
      },
      headers: {
        'content-type': 'application/json',
      },
    });
    expect((result._meta as any)?.result?.enabled).toBe(true);
  });

  it('enables anywhere-access two-factor while preserving the current enable state', async () => {
    callLocalSdkIpcMock
      .mockResolvedValueOnce({
        success: true,
        settings: {
          enableAnywhereAccess: true,
          requireTwoFactor: false,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        publicUrl: 'https://demo.aglit.ai',
        requireTwoFactor: true,
      });

    const tool = new AnywhereAccessTool();
    const result = await tool.execute({ action: 'enable_anywhere_access_two_factor' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenNthCalledWith(1, {
      method: 'GET',
      path: '/system/settings',
      body: undefined,
      headers: undefined,
    });
    expect(callLocalSdkIpcMock).toHaveBeenNthCalledWith(2, {
      method: 'PUT',
      path: '/system/settings/anywhere-access',
      body: {
        enableAnywhereAccess: true,
        requireTwoFactor: true,
      },
      headers: {
        'content-type': 'application/json',
      },
    });
    expect((result._meta as any)?.result?.requireTwoFactor).toBe(true);
  });

  it('returns the active device id plus the persistent local device hash', async () => {
    callLocalSdkIpcMock.mockResolvedValueOnce({
      success: true,
      status: {
        enabled: true,
        tunnelUrl: 'https://device.trycloudflare.com',
        deviceId: 'vm-device:aglit.ai:demo_mac',
        deviceName: 'Demo Mac',
      },
    });

    const tool = new AnywhereAccessTool();
    const result = await tool.execute({ action: 'get_device_metadata' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/system/remote-user-access',
      body: undefined,
      headers: undefined,
    });
    expect((result._meta as any)?.result?.deviceId).toBe('vm-device:aglit.ai:demo_mac');
    expect((result._meta as any)?.result?.persistentDeviceIdHash).toMatch(/^[a-f0-9]{16}$/);
    expect((result._meta as any)?.result?.enabled).toBe(true);
  });
});
