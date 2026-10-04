import { buildRemoteDeviceAuthQuery } from './remoteWorkspaceAuthParams';

describe('buildRemoteDeviceAuthQuery', () => {
  it('builds employee device auth query params', () => {
    expect(
      buildRemoteDeviceAuthQuery({
        deviceId: 'device_123',
        loginToken: 'login_token_123',
      })
    ).toEqual({
      deviceId: 'device_123',
      loginToken: 'login_token_123',
    });
  });

  it('omits empty values', () => {
    expect(
      buildRemoteDeviceAuthQuery({
        deviceId: 'device_123',
        loginToken: ' ',
      })
    ).toEqual({
      deviceId: 'device_123',
    });
  });
});

it('includes an explicit source team for remote auth without inventing one', () => {
  expect(buildRemoteDeviceAuthQuery({ deviceId: ' mike ', workspaceId: ' other-team ' })).toEqual({
    deviceId: 'mike',
    workspaceId: 'other-team',
  });
  expect(buildRemoteDeviceAuthQuery({ deviceId: 'mike', workspaceId: ' ' })).toEqual({
    deviceId: 'mike',
  });
});
