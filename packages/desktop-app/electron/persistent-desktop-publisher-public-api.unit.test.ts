import { resolvePersistentPublisherPublicApiBaseUrl } from './persistent-desktop-publisher-public-api';

describe('resolvePersistentPublisherPublicApiBaseUrl', () => {
  const previousRuntimeMode = process.env.AGLIT_RUNTIME_MODE;
  const previousPackaged = process.env.AGLIT_IS_PACKAGED;

  afterEach(() => {
    if (previousRuntimeMode == null) delete process.env.AGLIT_RUNTIME_MODE;
    else process.env.AGLIT_RUNTIME_MODE = previousRuntimeMode;
    if (previousPackaged == null) delete process.env.AGLIT_IS_PACKAGED;
    else process.env.AGLIT_IS_PACKAGED = previousPackaged;
  });

  it('always uses app.aglit.ai in production', async () => {
    process.env.AGLIT_RUNTIME_MODE = 'production';
    delete process.env.AGLIT_IS_PACKAGED;

    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'http://127.0.0.1:8787',
        fetch,
        'https://app.aglit.dev'
      )
    ).resolves.toBe('https://app.aglit.ai');
  });

  it('always uses app.aglit.ai when packaged', async () => {
    process.env.AGLIT_RUNTIME_MODE = 'development';
    process.env.AGLIT_IS_PACKAGED = '1';

    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.dev',
        fetch,
        'http://127.0.0.1:8787'
      )
    ).resolves.toBe('https://app.aglit.ai');
  });

  it('preserves the verified HTTPS callback origin in development', async () => {
    process.env.AGLIT_RUNTIME_MODE = 'development';
    delete process.env.AGLIT_IS_PACKAGED;
    await expect(
      resolvePersistentPublisherPublicApiBaseUrl(
        'https://app.aglit.ai',
        fetch,
        'https://app.aglit.dev'
      )
    ).resolves.toBe('https://app.aglit.dev/');
  });

  it('rejects invalid signed callback origins instead of silently rerouting', async () => {
    process.env.AGLIT_RUNTIME_MODE = 'development';
    delete process.env.AGLIT_IS_PACKAGED;
    for (const origin of [
      'http://127.0.0.1:8787',
      'https://app.aglit.dev/path',
      'https://user:allen@aglit.ai',
      'https://app.aglit.dev/?query=1',
    ]) {
      await expect(
        resolvePersistentPublisherPublicApiBaseUrl('https://app.aglit.dev', fetch, origin)
      ).rejects.toThrow('Persistent publisher public API origin must be HTTPS');
    }
  });
});
