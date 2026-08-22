import { Response as NodeFetchResponse } from 'node-fetch';

import {
  resetPersistentPublisherPublicApiProbe,
  resolvePersistentPublisherPublicApiBaseUrl,
} from './persistent-desktop-publisher-public-api';

Object.defineProperty(globalThis, 'Response', { configurable: true, value: NodeFetchResponse });

describe('resolvePersistentPublisherPublicApiBaseUrl', () => {
  const previousPublicApi = process.env.AGLIT_PUBLIC_API_BASE_URL;
  const previousPublisherApi = process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
  const previousLocalPort = process.env.AGLIT_LOCAL_PUBLIC_API_PORT;

  afterEach(() => {
    resetPersistentPublisherPublicApiProbe();
    if (previousPublicApi == null) delete process.env.AGLIT_PUBLIC_API_BASE_URL;
    else process.env.AGLIT_PUBLIC_API_BASE_URL = previousPublicApi;
    if (previousPublisherApi == null) delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    else process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL = previousPublisherApi;
    if (previousLocalPort == null) delete process.env.AGLIT_LOCAL_PUBLIC_API_PORT;
    else process.env.AGLIT_LOCAL_PUBLIC_API_PORT = previousLocalPort;
  });

  it('uses an explicit publisher origin when configured', async () => {
    process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL = 'http://127.0.0.1:8787/';
    process.env.AGLIT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl('https://app.aglit.ai', async () => {
        throw new Error('should not probe when configured');
      })
    ).resolves.toBe('http://127.0.0.1:8787');
  });

  it('registers with the local Public API when its health endpoint is ready', async () => {
    delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    process.env.AGLIT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
    process.env.AGLIT_LOCAL_PUBLIC_API_PORT = '8787';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.ai',
        async () => new Response('ok', { status: 200 })
      )
    ).resolves.toBe('http://127.0.0.1:8787');
  });

  it('keeps production when no local Public API is listening', async () => {
    delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    delete process.env.AGLIT_PUBLIC_API_BASE_URL;
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl('https://app.aglit.ai', async () => {
        throw new Error('connect ECONNREFUSED');
      })
    ).resolves.toBe('https://app.aglit.ai');
  });
});
