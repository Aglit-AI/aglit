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
    delete (window as Window & { __AGLIT_DEMO_COMPUTER__?: boolean }).__AGLIT_DEMO_COMPUTER__;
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

  it('uses the demo marker from remote HTML when settings omit the flag', async () => {
    (window as Window & { __AGLIT_DEMO_COMPUTER__?: boolean }).__AGLIT_DEMO_COMPUTER__ = true;
    (typedApi.get as jest.Mock).mockResolvedValue({ success: true, settings: {} });

    await expect(fetchProviderSettings()).resolves.toMatchObject({ isDemoComputer: true });
  });

  it('keeps the demo marker when settings are unavailable', async () => {
    (window as Window & { __AGLIT_DEMO_COMPUTER__?: boolean }).__AGLIT_DEMO_COMPUTER__ = true;
    (typedApi.get as jest.Mock).mockRejectedValue(new Error('settings unavailable'));

    await expect(fetchProviderSettings()).resolves.toMatchObject({ isDemoComputer: true });
  });
});
