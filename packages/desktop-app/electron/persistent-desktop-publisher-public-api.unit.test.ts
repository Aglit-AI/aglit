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
  const previousRuntimeMode = process.env.AGLIT_RUNTIME_MODE;
  const previousPackaged = process.env.AGLIT_IS_PACKAGED;

  afterEach(() => {
    resetPersistentPublisherPublicApiProbe();
    if (previousPublicApi == null) delete process.env.AGLIT_PUBLIC_API_BASE_URL;
    else process.env.AGLIT_PUBLIC_API_BASE_URL = previousPublicApi;
    if (previousPublisherApi == null)
      delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    else process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL = previousPublisherApi;
    if (previousLocalPort == null) delete process.env.AGLIT_LOCAL_PUBLIC_API_PORT;
    else process.env.AGLIT_LOCAL_PUBLIC_API_PORT = previousLocalPort;
    if (previousRuntimeMode == null) delete process.env.AGLIT_RUNTIME_MODE;
    else process.env.AGLIT_RUNTIME_MODE = previousRuntimeMode;
    if (previousPackaged == null) delete process.env.AGLIT_IS_PACKAGED;
    else process.env.AGLIT_IS_PACKAGED = previousPackaged;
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

  it('registers with the local Public API from unpackaged desktop-dev when health is ready', async () => {
    delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    delete process.env.AGLIT_IS_PACKAGED;
    process.env.AGLIT_RUNTIME_MODE = 'development';
    process.env.AGLIT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
    process.env.AGLIT_LOCAL_PUBLIC_API_PORT = '8787';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.ai',
        async () =>
          new Response(JSON.stringify({ status: 'healthy' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    ).resolves.toBe('http://127.0.0.1:8787');
  });

  it('keeps packaged production on app.aglit.ai even when local 8787 is healthy', async () => {
    delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    process.env.AGLIT_RUNTIME_MODE = 'production';
    process.env.AGLIT_IS_PACKAGED = '1';
    process.env.AGLIT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
    process.env.AGLIT_LOCAL_PUBLIC_API_PORT = '8787';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.ai',
        async () =>
          new Response(JSON.stringify({ status: 'healthy' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
      )
    ).resolves.toBe('https://app.aglit.ai');
  });

  it('prefers an orchestration-provided origin over the production fallback', async () => {
    delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    process.env.AGLIT_RUNTIME_MODE = 'production';
    process.env.AGLIT_IS_PACKAGED = '1';
    process.env.AGLIT_PUBLIC_API_BASE_URL = 'https://app.aglit.ai';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.ai',
        async () => {
          throw new Error('should not probe when orchestration provides an origin');
        },
        'http://127.0.0.1:8787/'
      )
    ).resolves.toBe('http://127.0.0.1:8787');
  });

  it('rejects an arbitrary orchestration origin at the signed managed-device boundary', async () => {
    delete process.env.AGLIT_PERSISTENT_PUBLISHER_PUBLIC_API_BASE_URL;
    process.env.AGLIT_RUNTIME_MODE = 'production';
    process.env.AGLIT_IS_PACKAGED = '1';

    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.ai',
        async () => {
          throw new Error('packaged runtime must not probe');
        },
        'https://attacker.example'
      )
    ).resolves.toBe('https://app.aglit.ai');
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
