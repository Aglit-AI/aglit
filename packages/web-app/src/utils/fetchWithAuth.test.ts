import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('../hooks/useAuth', () => ({ redirectToLogin: jest.fn() }));
jest.mock('../config', () => ({ isLocalWebAppHost: () => true }));
jest.mock('@aglit-ai/public-api-client', () => ({
  isRemoteSessionSetupRequiredReason: () => false,
}));

import { setupGlobalFetchInterceptor } from './fetchWithAuth';
import { redirectToLogin } from '../hooks/useAuth';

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
    jest.clearAllMocks();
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

  it('does not redirect the whole app for a scoped authorization failure', async () => {
    const originalFetch = jest.fn<typeof fetch>().mockResolvedValue(makeResponse(401));
    window.fetch = originalFetch;
    setupGlobalFetchInterceptor();

    const response = await window.fetch('/remote-access/api/devices/device-1/stream');

    expect(response.status).toBe(401);
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it.each(['/users/me', '/api/users/me'])(
    'redirects after the authoritative auth check %s fails',
    async path => {
      const originalFetch = jest.fn<typeof fetch>().mockResolvedValue(makeResponse(401));
      window.fetch = originalFetch;
      setupGlobalFetchInterceptor();

      await window.fetch(path);

      expect(redirectToLogin).toHaveBeenCalledTimes(1);
    }
  );
});
