import { requestRuntimeApi } from '@aglit-ai/types';

import { readLocalModelAccountMetadata } from './localModelAccountMetadata';

jest.mock('@aglit-ai/types', () => ({
  ...jest.requireActual('@aglit-ai/types'),
  requestRuntimeApi: jest.fn(),
}));

const requestMock = jest.mocked(requestRuntimeApi);
const localUrl = 'http://127.0.0.1:49117';
const account = {
  id: 'ecb6178e-9320-4b2d-aac5-b11713b794dc',
  provider: 'codex',
  models: ['gpt-6-astra'],
};

describe('local model account metadata', () => {
  beforeEach(() => requestMock.mockReset());

  it('never requests remote or credential-bearing URLs', async () => {
    for (const url of [
      'https://console.aglit.ai',
      'http://192.168.1.2:49117',
      'http://user:pass@localhost:49117',
      'http://localhost:49117/remote-access/api/',
      'invalid',
    ]) {
      await expect(readLocalModelAccountMetadata(url)).resolves.toEqual({
        status: 'unavailable',
        accounts: [],
      });
    }
    expect(requestMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 503])('fails closed for HTTP %i', async status => {
    requestMock.mockResolvedValue({ ok: false, status } as Response);
    await expect(readLocalModelAccountMetadata(localUrl)).resolves.toEqual({
      status: 'unavailable',
      accounts: [],
    });
    expect(requestMock).toHaveBeenCalledWith({
      baseUrl: localUrl,
      context: 'base',
      endpoint: 'listLocalModelAccounts',
      params: {},
    });
  });

  it('fails closed for missing, duplicated, or credential-bearing references', async () => {
    for (const payload of [
      { accounts: [{ ...account, models: undefined }] },
      { accounts: [account, account] },
      { accounts: [{ ...account, token: 'secret' }] },
      { accounts: [{ ...account, provider: 'claude' }] },
    ]) {
      requestMock.mockResolvedValue({ ok: true, json: async () => payload } as Response);
      await expect(readLocalModelAccountMetadata(localUrl)).resolves.toEqual({
        status: 'unavailable',
        accounts: [],
      });
    }
  });

  it('returns only validated account references when the local host responds', async () => {
    requestMock.mockResolvedValue({
      ok: true,
      json: async () => ({ accounts: [account] }),
    } as Response);
    await expect(readLocalModelAccountMetadata(localUrl)).resolves.toEqual({
      status: 'available',
      accounts: [account],
    });
  });
});
