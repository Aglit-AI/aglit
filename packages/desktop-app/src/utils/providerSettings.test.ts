/// <reference types="jest" />

jest.mock('../api/desktop-api', () => ({
  typedApi: {
    get: jest.fn(),
  },
}));

jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: jest.fn(() => ({
    enabled: false,
    authReady: true,
  })),
}));

import { typedApi } from '../api/desktop-api';
import { fetchProviderSettings } from './providerSettings';

describe('fetchProviderSettings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('defaults to aglit when user settings do not specify a chat provider', async () => {
    (typedApi.get as jest.Mock).mockResolvedValue({
      success: true,
      settings: {
        providerSettings: {},
      },
    });

    await expect(fetchProviderSettings()).resolves.toMatchObject({
      chatProvider: 'aglit',
      visionProvider: 'aglit',
    });
  });
});
