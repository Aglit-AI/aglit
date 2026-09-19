import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';

import {
  createManagedChromeExtensionUpdateServer,
  deriveChromeExtensionId,
  ensureManagedChromeExtensionArtifacts,
  getManagedChromeExtensionPaths,
  getPreparedChromeExtensionLoadArgs,
  installManagedChromeExtensionMacPolicy,
  MANAGED_CHROME_EXTENSION_CRX_PATH,
  MANAGED_CHROME_EXTENSION_METADATA_PATH,
  getManagedChromeExtensionMacPolicyPath,
  MANAGED_CHROME_EXTENSION_UPDATE_PATH,
  writeManagedChromeExtensionPolicyFile,
} from './managed-chrome-extension';

const request = async (port: number, pathname: string) =>
  new Promise<{ status: number; contentType: string; body: Buffer }>((resolve, reject) => {
    http
      .get({ hostname: '127.0.0.1', port, path: pathname }, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk)));
        response.on('end', () =>
          resolve({
            status: response.statusCode || 0,
            contentType: String(response.headers['content-type'] || ''),
            body: Buffer.concat(chunks),
          })
        );
      })
      .once('error', reject);
  });

describe('managed Chrome extension deployment', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-extension-test-'));
    delete process.env.AGLIT_MANAGED_CHROME_EXTENSION_KEY_PATH;
  });

  afterEach(() => {
    delete process.env.AGLIT_MANAGED_CHROME_EXTENSION_KEY_PATH;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('derives the stable Chrome ID from the RSA public key', () => {
    expect(getManagedChromeExtensionMacPolicyPath('managed-user')).toBe(
      '/Library/Preferences/com.google.Chrome.plist'
    );
    const first = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const second = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const firstDer = first.publicKey.export({ type: 'spki', format: 'der' });
    const secondDer = second.publicKey.export({ type: 'spki', format: 'der' });

    expect(deriveChromeExtensionId(firstDer)).toMatch(/^[a-p]{32}$/);
    expect(deriveChromeExtensionId(firstDer)).toBe(deriveChromeExtensionId(firstDer));
    expect(deriveChromeExtensionId(firstDer)).not.toBe(deriveChromeExtensionId(secondDer));
  });

  it('only adds a Chrome load argument for a prepared extension bundle', async () => {
    const legacyPath = path.join(tempRoot, 'chrome-extension');
    expect(getPreparedChromeExtensionLoadArgs(tempRoot)).toEqual([]);

    await fs.promises.mkdir(legacyPath, { recursive: true });
    await fs.promises.writeFile(path.join(legacyPath, 'manifest.json'), '{}');

    expect(getPreparedChromeExtensionLoadArgs(tempRoot)).toEqual([
      `--load-extension=${legacyPath}`,
    ]);

    const managedPaths = getManagedChromeExtensionPaths(tempRoot);
    await fs.promises.mkdir(managedPaths.unpacked, { recursive: true });
    await fs.promises.writeFile(managedPaths.metadata, '{}');
    await fs.promises.writeFile(path.join(managedPaths.unpacked, 'manifest.json'), '{}');
    const previousManagedDevice = process.env.AGLIT_MANAGED_DEVICE;
    process.env.AGLIT_MANAGED_DEVICE = '1';
    try {
      expect(getPreparedChromeExtensionLoadArgs(tempRoot)).toEqual([
        `--load-extension=${managedPaths.unpacked}`,
      ]);
    } finally {
      if (previousManagedDevice === undefined) delete process.env.AGLIT_MANAGED_DEVICE;
      else process.env.AGLIT_MANAGED_DEVICE = previousManagedDevice;
    }
  });

  (process.platform === 'darwin' ? it : it.skip)(
    'packs a reusable CRX with the installed Chrome packer',
    async () => {
      const sourceDirectory = path.resolve(__dirname, '../../../../../chrome-extension');
      const first = await ensureManagedChromeExtensionArtifacts({
        sourceDirectory,
        userDataPath: tempRoot,
      });
      const paths = getManagedChromeExtensionPaths(tempRoot);
      const firstCrx = await fs.promises.readFile(paths.crx);
      const second = await ensureManagedChromeExtensionArtifacts({
        sourceDirectory,
        userDataPath: tempRoot,
      });

      expect(first.extensionId).toMatch(/^[a-p]{32}$/);
      expect(first.version).toBe(require('../../../../../chrome-extension/manifest.json').version);
      expect(firstCrx.subarray(0, 4).toString('ascii')).toBe('Cr24');
      expect(second).toEqual(first);
      expect(await fs.promises.readFile(paths.key, 'utf8')).toContain('PRIVATE KEY');
    },
    30_000
  );

  (process.platform === 'darwin' ? it : it.skip)(
    'rejects changed extension bytes that reuse an installed version',
    async () => {
      const sourceDirectory = path.join(tempRoot, 'extension');
      await fs.promises.mkdir(sourceDirectory, { recursive: true });
      await fs.promises.writeFile(
        path.join(sourceDirectory, 'manifest.json'),
        JSON.stringify({ manifest_version: 3, name: 'Managed test', version: '1.0.0' })
      );
      await fs.promises.writeFile(path.join(sourceDirectory, 'background.js'), 'const value = 1;');
      await ensureManagedChromeExtensionArtifacts({ sourceDirectory, userDataPath: tempRoot });

      await fs.promises.writeFile(path.join(sourceDirectory, 'background.js'), 'const value = 2;');

      await expect(
        ensureManagedChromeExtensionArtifacts({ sourceDirectory, userDataPath: tempRoot })
      ).rejects.toThrow('content changed without a version bump (still 1.0.0)');
    },
    30_000
  );

  it('serves only the prebuilt update artifacts from its dedicated listener', async () => {
    const paths = getManagedChromeExtensionPaths(tempRoot);
    await fs.promises.mkdir(paths.root, { recursive: true });
    await Promise.all([
      fs.promises.writeFile(paths.updateManifest, '<gupdate />'),
      fs.promises.writeFile(paths.crx, Buffer.from('Cr24-test')),
      fs.promises.writeFile(paths.metadata, '{"extensionId":"abcdefghijklmnopabcdefghijklmnop"}'),
    ]);
    const server = createManagedChromeExtensionUpdateServer(paths);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const [update, crx, metadata, missing] = await Promise.all([
        request(port, MANAGED_CHROME_EXTENSION_UPDATE_PATH),
        request(port, MANAGED_CHROME_EXTENSION_CRX_PATH),
        request(port, MANAGED_CHROME_EXTENSION_METADATA_PATH),
        request(port, '/health'),
      ]);
      expect(update).toMatchObject({ status: 200, contentType: 'application/xml; charset=utf-8' });
      expect(crx).toMatchObject({ status: 200, contentType: 'application/x-chrome-extension' });
      expect(metadata).toMatchObject({
        status: 200,
        contentType: 'application/json; charset=utf-8',
      });
      expect(missing.status).toBe(404);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('preserves unrelated Chrome policy while adding the managed force-install record', async () => {
    const existingPolicyPath = path.join(tempRoot, 'existing.plist');
    const outputPath = path.join(tempRoot, 'output.plist');
    await fs.promises.writeFile(
      existingPolicyPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>HomepageLocation</key><string>https://example.com</string><key>ExtensionSettings</key><dict><key>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</key><dict><key>installation_mode</key><string>allowed</string></dict></dict></dict></plist>`
    );
    await writeManagedChromeExtensionPolicyFile({
      existingPolicyPath,
      outputPath,
      metadata: {
        extensionId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        updateUrl: 'http://127.0.0.1:49119/chrome-extension/update.xml',
      },
    });

    const output = await fs.promises.readFile(outputPath, 'utf8');
    expect(output).toContain('HomepageLocation');
    expect(output).toContain('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(output).toContain('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(output).toContain('force_installed');
    expect(output).toContain('override_update_url');
  });

  it('keeps the updater available when macOS policy installation lacks elevation', async () => {
    const installed = await installManagedChromeExtensionMacPolicy({
      policyPath: path.join(tempRoot, 'managed-policy.plist'),
      metadata: {
        extensionId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        version: '1.2.40',
        sourceHash: 'source-hash',
        updateUrl: 'http://127.0.0.1:49119/chrome-extension/update.xml',
        crxUrl: 'http://127.0.0.1:49119/chrome-extension/aglit-ai-managed.crx',
        generatedAt: new Date(0).toISOString(),
      },
      runCommand: async () => {
        throw new Error('sudo unavailable');
      },
    });

    expect(installed).toBe(false);
  });
});
