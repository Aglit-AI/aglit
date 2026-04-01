import { callLocalSdkIpc } from '@aglit-ai/sdk';

import { DeviceRegistrationTool } from './device-registration-tool';

jest.mock('@aglit-ai/sdk', () => ({
  callLocalSdkIpc: jest.fn(),
}));

describe('DeviceRegistrationTool', () => {
  const callLocalSdkIpcMock = jest.mocked(callLocalSdkIpc);

  beforeEach(() => {
    jest.restoreAllMocks();
    callLocalSdkIpcMock.mockReset();
  });

  it('loads registration context and derives available scopes', async () => {
    callLocalSdkIpcMock
      .mockResolvedValueOnce({
        success: true,
        user: { email: 'manager@example.com' },
      })
      .mockResolvedValueOnce({
        success: true,
        status: {
          enabled: true,
          tunnelUrl: 'https://device.trycloudflare.com',
          deviceId: 'device-123',
          deviceName: 'MacBook Pro',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        registrations: [
          {
            registrationType: 'personal',
            deviceId: 'device-123',
            deviceName: 'MacBook Pro',
            enabled: true,
            shared: false,
          },
        ],
      })
      .mockResolvedValueOnce({
        success: true,
        roles: [
          {
            id: 'role-1',
            role: 'organization_admin',
            scopeType: 'organization',
            scopeId: 'eng',
            companyId: 'example.com',
            organizationId: 'eng',
            updatedAt: '2026-03-28T00:00:00.000Z',
          },
        ],
      })
      .mockResolvedValueOnce({
        success: true,
        joinOptions: {
          organizations: [{ organizationId: 'eng', memberCount: 10, isMember: true }],
          teams: [{ teamId: 'platform', organizationId: 'eng', memberCount: 5, isMember: true }],
        },
      });

    const tool = new DeviceRegistrationTool();
    const result = await tool.execute({ action: 'get_device_registration_context' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/oauth/user',
      body: undefined,
      headers: undefined,
    });
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'GET',
      path: '/oauth/company/overview?companyId=example.com&limit=100',
      body: undefined,
      headers: undefined,
    });
    expect((result._meta as any)?.result?.availableScopes).toEqual([
      {
        scopeType: 'organization',
        scopeId: 'eng',
        companyId: 'example.com',
        organizationId: 'eng',
      },
      {
        scopeType: 'team',
        scopeId: 'platform',
        companyId: 'example.com',
        organizationId: 'eng',
        teamId: 'platform',
      },
    ]);
  });

  it('registers the current local device when no scoped override is provided', async () => {
    callLocalSdkIpcMock
      .mockResolvedValueOnce({
        success: true,
        status: {
          enabled: true,
          tunnelUrl: 'https://device.trycloudflare.com',
          deviceId: 'device-123',
          deviceName: 'MacBook Pro',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        deviceId: 'device-123',
      });

    const tool = new DeviceRegistrationTool();
    const result = await tool.execute({ action: 'register_device' });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenNthCalledWith(1, {
      method: 'GET',
      path: '/system/remote-user-access',
      body: undefined,
      headers: undefined,
    });
    expect(callLocalSdkIpcMock).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/oauth/remote-devices',
      body: {
        deviceId: 'device-123',
        deviceName: 'MacBook Pro',
        tunnelUrl: 'https://device.trycloudflare.com',
        enabled: true,
      },
      headers: {
        'content-type': 'application/json',
      },
    });
    expect((result._meta as any)?.result?.registrationMode).toBe('personal');
  });

  it('registers a scoped simulator-style device using explicit overrides', async () => {
    callLocalSdkIpcMock.mockResolvedValueOnce({
      success: true,
      deviceId: 'simulator-deadbeef',
    });

    const tool = new DeviceRegistrationTool();
    const result = await tool.execute({
      action: 'register_device',
      scopeType: 'company',
      companyId: 'aglit.ai',
      deviceId: 'simulator-deadbeef',
      deviceName: 'iPhone Simulator',
      tunnelUrl: 'https://desktop-proxy.trycloudflare.com',
      enabled: true,
    });

    expect(result.isError).toBe(false);
    expect(callLocalSdkIpcMock).toHaveBeenCalledTimes(1);
    expect(callLocalSdkIpcMock).toHaveBeenCalledWith({
      method: 'POST',
      path: '/oauth/remote-devices/scoped',
      body: {
        deviceId: 'simulator-deadbeef',
        deviceName: 'iPhone Simulator',
        tunnelUrl: 'https://desktop-proxy.trycloudflare.com',
        enabled: true,
        scopeType: 'company',
        scopeId: 'aglit.ai',
        companyId: 'aglit.ai',
      },
      headers: {
        'content-type': 'application/json',
      },
    });
    expect((result._meta as any)?.result?.registrationMode).toBe('scoped');
  });

  it('rejects team-scoped registration without organizationId', async () => {
    const tool = new DeviceRegistrationTool();
    const result = await tool.execute({
      action: 'register_device',
      scopeType: 'team',
      companyId: 'aglit.ai',
      deviceId: 'device-123',
      deviceName: 'Device',
      tunnelUrl: 'https://device.trycloudflare.com',
    });

    expect(result.isError).toBe(true);
    expect(String(result.content?.[0]?.text)).toContain('organizationId is required');
    expect(callLocalSdkIpcMock).not.toHaveBeenCalled();
  });
});
