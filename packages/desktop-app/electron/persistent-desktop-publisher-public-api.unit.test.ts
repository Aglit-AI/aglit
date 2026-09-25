import { resolvePersistentPublisherPublicApiBaseUrl } from './persistent-desktop-publisher-public-api';

describe('resolvePersistentPublisherPublicApiBaseUrl', () => {
  const previousAppOrigin = process.env.AGLIT_APP_ORIGIN;
  const previousPublicApi = process.env.AGLIT_PUBLIC_API_BASE_URL;
  const previousPublicApiUrl = process.env.AGLIT_PUBLIC_API_URL;

  afterEach(() => {
    if (previousAppOrigin == null) delete process.env.AGLIT_APP_ORIGIN;
    else process.env.AGLIT_APP_ORIGIN = previousAppOrigin;
    if (previousPublicApi == null) delete process.env.AGLIT_PUBLIC_API_BASE_URL;
    else process.env.AGLIT_PUBLIC_API_BASE_URL = previousPublicApi;
    if (previousPublicApiUrl == null) delete process.env.AGLIT_PUBLIC_API_URL;
    else process.env.AGLIT_PUBLIC_API_URL = previousPublicApiUrl;
  });

  it('uses the process API origin instead of the browser app host', async () => {
    delete process.env.AGLIT_PUBLIC_API_URL;
    process.env.AGLIT_PUBLIC_API_URL = 'http://127.0.0.1:58887';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://console.aglit.ai',
        fetch,
        'https://console.aglit.app'
      )
    ).resolves.toBe('http://127.0.0.1:58887/');
  });

  it('uses the signed callback origin from AGLIT_APP_ORIGIN', async () => {
    delete process.env.AGLIT_PUBLIC_API_URL;
    process.env.AGLIT_APP_ORIGIN = 'https://console.aglit.ai';
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://console.aglit.ai',
        fetch,
        'https://console.aglit.app'
      )
    ).resolves.toBe('https://console.aglit.app/');
  });

  it('uses AGLIT_APP_ORIGIN when orchestration does not include an origin', async () => {
    delete process.env.AGLIT_PUBLIC_API_URL;
    process.env.AGLIT_APP_ORIGIN = 'https://console.aglit.ai';
    await expect(resolvePersistentPublisherPublicApiBaseUrl(undefined, fetch, null)).resolves.toBe(
      'https://console.aglit.ai/'
    );
  });

  it('rejects invalid callback origins', async () => {
    delete process.env.AGLIT_PUBLIC_API_URL;
    process.env.AGLIT_APP_ORIGIN = 'https://console.aglit.app';
    for (const origin of [
      'http://127.0.0.1:8787',
      'https://console.aglit.app/path',
      'https://user:allen@aglit.ai',
      'https://console.aglit.app/?query=1',
    ]) {
      await expect(
        resolvePersistentPublisherPublicApiBaseUrl(undefined, fetch, origin)
      ).rejects.toThrow('Persistent publisher public API origin must be HTTPS');
    }
  });
});
