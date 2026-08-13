import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../hooks/useAuth', () => ({ redirectToLogin: jest.fn() }));
jest.mock('../config', () => ({ isLocalWebAppHost: () => true }));
jest.mock('@aglit-ai/public-api-client', () => ({
  isRemoteSessionSetupRequiredReason: () => false,
}));

import { setupGlobalFetchInterceptor } from './fetchWithAuth';

describe('global fetch CSRF recovery', () => {
  const makeResponse = (status: number, body = '{}') =>
    ({
      status,
      ok: status >= 200 && status < 300,
      clone() {
        return this;
      },
      async json() {
        return JSON.parse(body);
      },
    }) as Response;

  beforeEach(() => {
    Object.defineProperty(document, 'cookie', { writable: true, value: 'aglit_csrf_token=old' });
  });

  it('refreshes the authenticated CSRF cookie and retries a mutation once', async () => {
    const originalFetch = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(makeResponse(403, JSON.stringify({ error: 'csrf_invalid' })))
      .mockImplementationOnce(async () => {
        document.cookie = 'aglit_csrf_token=new';
        return makeResponse(200);
      })
      .mockResolvedValueOnce(makeResponse(200));
    window.fetch = originalFetch;
    setupGlobalFetchInterceptor();

    const response = await window.fetch('/remote-access/api/mutate', { method: 'POST' });

    expect(response.status).toBe(200);
    expect(originalFetch).toHaveBeenCalledTimes(3);
    expect(originalFetch.mock.calls[1]?.[0]).toBe('/api/users/me');
    expect(new Headers(originalFetch.mock.calls[2]?.[1]?.headers).get('X-AGLIT-CSRF')).toBe('new');
  });
});
