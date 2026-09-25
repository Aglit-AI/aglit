import { describe, expect, it } from '@jest/globals';
import * as crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import { createDesktopReleaseWorker } from '../desktop-release-worker';
import { createInMemoryR2 } from './helpers/in-memory-r2';

const app = createDesktopReleaseWorker({
  requireAuth: async (c, next) => {
    const hasUserAuth =
      Boolean(c.req.header('authorization')?.trim()) || Boolean(c.req.header('cookie')?.trim());
    if (!hasUserAuth) {
      return c.json({ error: 'Unauthorized' }, 401);
    }
    await next();
  },
});

const encode = (value: string): ArrayBuffer => new TextEncoder().encode(value).buffer;
const managedMacDeviceId = '6ff440cb793a8849';

const createMacReleaseR2 = async () => {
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
    releasePageUrl: 'https://console.aglit.ai/api/users/me/desktop/releases/mac',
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
  return r2;
};

const createSignedDeviceHeaders = (input: {
  method: string;
  requestUrl: string;
}): Record<string, string> => {
  const privateKeyPath = path.resolve(
    __dirname,
    '../../../../managed-devices/secrets/identities',
    managedMacDeviceId,
    'app-rsa-key.pem'
  );
  const privateKey = fs.readFileSync(privateKeyPath, 'utf8');
  const url = new URL(input.requestUrl);
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const signedPath = `${url.pathname}${url.search}`;
  const bodySha256 = crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex');
  const canonical = [
    `method=${input.method.toUpperCase()}`,
    `path=${signedPath}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `deviceId=${managedMacDeviceId}`,
    `bodySha256=${bodySha256}`,
  ].join('\n');
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), {
      key: privateKey,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    })
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');

  return {
    'x-aglit-device-id': managedMacDeviceId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': signedPath,
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-signature-version': 'v1',
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-request-signature': signature,
  };
};

describe('desktop release worker', () => {
  it('serves authenticated desktop release metadata and manifests from secure R2 artifacts', async () => {
    const r2 = await createMacReleaseR2();

    const env = { AGLIT_ARTIFACTS: r2 };
    const metadataResponse = await app.request(
      'https://console.aglit.ai/me/desktop/releases/mac',
      { method: 'GET', headers: { Authorization: 'Bearer test-user-token' } },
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
      'https://console.aglit.ai/me/desktop/releases/mac/latest-mac.yml',
      { method: 'GET', headers: { Authorization: 'Bearer test-user-token' } },
      env
    );
    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.headers.get('content-type')).toContain('text/yaml');
    expect(await manifestResponse.text()).toContain(
      'url: /api/users/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip'
    );

    const assetResponse = await app.request(
      'https://console.aglit.ai/me/desktop/releases/mac/assets/Aglit.AI-1.2.3-mac-arm64.zip',
      { method: 'GET', headers: { Authorization: 'Bearer test-user-token' } },
      env
    );
    expect(assetResponse.status).toBe(200);
    expect(assetResponse.headers.get('content-type')).toContain('application/zip');
    expect(await assetResponse.text()).toBe('zip');
  });

  it('rejects latest manifest requests without user auth or a device signature', async () => {
    const env = { AGLIT_ARTIFACTS: await createMacReleaseR2() };

    const response = await app.request(
      'https://console.aglit.ai/me/desktop/releases/mac/latest-mac.yml?noCache=test',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(401);
  });

  it('serves latest manifest requests with normal user auth', async () => {
    const env = { AGLIT_ARTIFACTS: await createMacReleaseR2() };

    const response = await app.request(
      'https://console.aglit.ai/me/desktop/releases/mac/latest-mac.yml?noCache=test',
      { method: 'GET', headers: { Cookie: 'aglit_session_id=session-123' } },
      env
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('version: 1.2.3');
  });

  it('serves latest manifest HEAD requests with managed-device signatures including noCache', async () => {
    const env = { AGLIT_ARTIFACTS: await createMacReleaseR2() };
    const requestUrl =
      'https://console.aglit.ai/me/desktop/releases/mac/latest-mac.yml?noCache=test';

    const response = await app.request(
      requestUrl,
      {
        method: 'HEAD',
        headers: createSignedDeviceHeaders({ method: 'HEAD', requestUrl }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/yaml');
  });

  it('serves latest manifest GET requests with managed-device signatures including noCache', async () => {
    const env = { AGLIT_ARTIFACTS: await createMacReleaseR2() };
    const requestUrl =
      'https://console.aglit.ai/me/desktop/releases/mac/latest-mac.yml?noCache=test';

    const response = await app.request(
      requestUrl,
      {
        method: 'GET',
        headers: createSignedDeviceHeaders({ method: 'GET', requestUrl }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('version: 1.2.3');
  });
});
