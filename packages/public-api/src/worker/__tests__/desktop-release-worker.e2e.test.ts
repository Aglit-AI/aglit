import { describe, expect, it } from '@jest/globals';

import { createDesktopReleaseWorker } from '../desktop-release-worker';
import { createInMemoryR2 } from './helpers/in-memory-r2';

const app = createDesktopReleaseWorker({
  requireAuth: async (_c, next) => {
    await next();
  },
});

const encode = (value: string): ArrayBuffer => new TextEncoder().encode(value).buffer;

describe('desktop release worker', () => {
  it('serves authenticated desktop release metadata and manifests from secure R2 artifacts', async () => {
    const r2 = createInMemoryR2();
    const metadata = {
      success: true,
      platform: 'mac',
      repo: 'secure-r2:desktop/releases/mac',
      tagName: 'v1.2.3',
      releaseName: 'Aglit AI 1.2.3',
      publishedAt: '2026-06-01T00:00:00.000Z',
      downloadUrl: '/api/users/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip',
      assetName: 'Aglit.AI-1.2.3-mac-arm64.zip',
      assetSizeBytes: 3,
      assetContentType: 'application/zip',
      managedUpdateAsset: {
        name: 'Aglit.AI-1.2.3-mac-arm64.zip',
        contentType: 'application/zip',
        size: 3,
        url: '/api/users/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip',
      },
      manifestUrl: '/api/users/me/desktop/releases/mac/latest-mac.yml',
      manifestName: 'latest-mac.yml',
      releasePageUrl: 'https://app.aglit.ai/api/users/me/desktop/releases/mac',
      assetNames: ['Aglit.AI-1.2.3-mac-arm64.zip'],
      assets: [
        {
          name: 'Aglit.AI-1.2.3-mac-arm64.zip',
          contentType: 'application/zip',
          size: 3,
          url: '/api/users/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip',
        },
      ],
    };
    await r2.put('desktop/releases/mac/latest.json', encode(JSON.stringify(metadata)), {
      httpMetadata: { contentType: 'application/json' },
    });
    await r2.put(
      'desktop/releases/mac/latest-mac.yml',
      encode(
        'version: 1.2.3\npath: Aglit.AI-1.2.3-mac-arm64.zip\nfiles:\n  - url: Aglit.AI-1.2.3-mac-arm64.zip\n    sha512: abc\n    size: 3\n'
      ),
      { httpMetadata: { contentType: 'text/yaml' } }
    );
    await r2.put(
      'desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip.parts/000000',
      encode('z'),
      {
        httpMetadata: { contentType: 'application/octet-stream' },
      }
    );
    await r2.put(
      'desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip.parts/000001',
      encode('ip'),
      {
        httpMetadata: { contentType: 'application/octet-stream' },
      }
    );
    await r2.put(
      'desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip.parts/manifest.json',
      encode(
        JSON.stringify({
          assetName: 'Aglit.AI-1.2.3-mac-arm64.zip',
          size: 3,
          contentType: 'application/zip',
          partCount: 2,
        })
      ),
      { httpMetadata: { contentType: 'application/json' } }
    );

    const env = { AGLIT_ARTIFACTS: r2 };
    const metadataResponse = await app.request(
      'https://app.aglit.ai/me/desktop/releases/mac',
      { method: 'GET' },
      env
    );
    expect(metadataResponse.status).toBe(200);
    await expect(metadataResponse.json()).resolves.toMatchObject({
      success: true,
      assetName: 'Aglit.AI-1.2.3-mac-arm64.zip',
      managedUpdateAsset: {
        url: '/api/users/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip',
      },
      manifestUrl: '/api/users/me/desktop/releases/mac/latest-mac.yml',
    });

    const manifestResponse = await app.request(
      'https://app.aglit.ai/me/desktop/releases/mac/latest-mac.yml',
      { method: 'GET' },
      env
    );
    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.headers.get('content-type')).toContain('text/yaml');
    expect(await manifestResponse.text()).toContain(
      'url: /api/users/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip'
    );

    const assetResponse = await app.request(
      'https://app.aglit.ai/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip',
      { method: 'GET' },
      env
    );
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get('content-type')).toContain('application/zip');
    expect(await assetResponse.text()).toBe('zip');
  });
});
