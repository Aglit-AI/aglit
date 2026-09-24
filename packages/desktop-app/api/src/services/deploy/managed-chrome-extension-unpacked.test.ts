import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  deriveChromeExtensionId,
  getManagedChromeExtensionPaths,
  prepareManagedChromeExtensionUnpacked,
} from './managed-chrome-extension';

describe('managed unpacked Chrome identity preparation', () => {
  let root: string;
  let source: string;
  let metadata: { extensionId: string; version: string; sourceHash: string; updateUrl: string };
  const writeMetadata = () =>
    fs.writeFileSync(getManagedChromeExtensionPaths(root).metadata, JSON.stringify(metadata));
  const sourceHash = () => {
    const hash = crypto.createHash('sha256');
    for (const name of fs.readdirSync(source).sort())
      hash.update(`f:${name}\0`).update(fs.readFileSync(path.join(source, name)));
    return hash.digest('hex');
  };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-unpacked-'));
    source = path.join(root, 'source');
    fs.mkdirSync(source);
    fs.writeFileSync(
      path.join(source, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        version: '1.2.50',
        name: 'Existing managed extension',
        key: 'wrong-source-key',
      })
    );
    fs.writeFileSync(path.join(source, 'background.js'), "import './native-host-profile.js';\n");
    const paths = getManagedChromeExtensionPaths(root);
    fs.mkdirSync(paths.root, { recursive: true });
    const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    fs.writeFileSync(paths.key, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
    });
    metadata = {
      extensionId: deriveChromeExtensionId(keys.publicKey.export({ type: 'spki', format: 'der' })),
      version: '1.2.50',
      sourceHash: sourceHash(),
      updateUrl: 'http://127.0.0.1:49119/chrome-extension/update.xml',
    };
    writeMetadata();
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('preserves the existing managed key and publishes an exact-ID production bundle idempotently', () => {
    const paths = getManagedChromeExtensionPaths(root);
    const key = fs.readFileSync(paths.key, 'utf8');
    const result = prepareManagedChromeExtensionUnpacked({
      sourceDirectory: source,
      userDataPath: root,
    });
    const manifest = JSON.parse(fs.readFileSync(path.join(result.path, 'manifest.json'), 'utf8'));
    expect(deriveChromeExtensionId(Buffer.from(manifest.key, 'base64'))).toBe(metadata.extensionId);
    expect(manifest.version).toBe(metadata.version);
    expect(manifest.update_url).toBeUndefined();
    expect(fs.readFileSync(path.join(result.path, 'native-host-profile.js'), 'utf8')).toBe(
      'globalThis.AGLIT_NATIVE_HOST_PROFILE = "prod";\n'
    );
    expect(fs.readFileSync(paths.key, 'utf8')).toBe(key);
    expect(fs.readdirSync(result.path)).not.toContain('managed-extension.pem');
    expect(
      prepareManagedChromeExtensionUnpacked({ sourceDirectory: source, userDataPath: root }).updated
    ).toBe(false);
  });

  it('preserves the managed bundle when a serving legacy runtime replaces its own bundle', () => {
    const prepared = prepareManagedChromeExtensionUnpacked({
      sourceDirectory: source,
      userDataPath: root,
    });
    const legacy = path.join(root, 'chrome-extension');
    fs.mkdirSync(legacy);
    fs.writeFileSync(path.join(legacy, 'manifest.json'), '{"version":"1.2.34"}');
    fs.rmSync(legacy, { recursive: true });
    fs.cpSync(source, legacy, { recursive: true });
    expect(prepared.path).toBe(getManagedChromeExtensionPaths(root).unpacked);
    expect(
      deriveChromeExtensionId(
        Buffer.from(
          JSON.parse(fs.readFileSync(path.join(prepared.path, 'manifest.json'), 'utf8')).key,
          'base64'
        )
      )
    ).toBe(metadata.extensionId);
    expect(
      prepareManagedChromeExtensionUnpacked({ sourceDirectory: source, userDataPath: root }).updated
    ).toBe(false);
  });

  it.each(['identity', 'version', 'source'] as const)(
    'rejects mismatched %s before changing the live target',
    mismatch => {
      const result = prepareManagedChromeExtensionUnpacked({
        sourceDirectory: source,
        userDataPath: root,
      });
      const previous = fs.realpathSync(result.path);
      if (mismatch === 'identity') metadata.extensionId = 'a'.repeat(32);
      if (mismatch === 'version') metadata.version = '1.2.51';
      if (mismatch === 'source')
        fs.appendFileSync(path.join(source, 'background.js'), '// changed');
      writeMetadata();
      expect(() =>
        prepareManagedChromeExtensionUnpacked({ sourceDirectory: source, userDataPath: root })
      ).toThrow(/does not match/);
      expect(fs.realpathSync(result.path)).toBe(previous);
    }
  );

  (process.platform === 'darwin' ? it : it.skip)(
    'atomically replaces a real directory while keeping the registered path and managed identity',
    () => {
      const first = prepareManagedChromeExtensionUnpacked({
        sourceDirectory: source,
        userDataPath: root,
      });
      const initial = fs.realpathSync(first.path);
      const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
      manifest.version = '1.2.51';
      fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest));
      metadata.version = manifest.version;
      metadata.sourceHash = sourceHash();
      writeMetadata();
      const second = prepareManagedChromeExtensionUnpacked({
        sourceDirectory: source,
        userDataPath: root,
      });
      expect(second.path).toBe(first.path);
      expect(fs.realpathSync(second.path)).toBe(initial);
      expect(fs.lstatSync(second.path).isSymbolicLink()).toBe(false);
      expect(fs.existsSync(initial)).toBe(true);
      expect(
        JSON.parse(fs.readFileSync(path.join(second.path, 'manifest.json'), 'utf8')).version
      ).toBe('1.2.51');
      expect(
        fs.existsSync(path.join(getManagedChromeExtensionPaths(root).root, '.unpacked-stage'))
      ).toBe(false);
    }
  );

  (process.platform === 'darwin' ? it : it.skip)(
    'preserves the original directory if atomic publication fails',
    () => {
      const target = getManagedChromeExtensionPaths(root).unpacked;
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'original.txt'), 'preserve');
      jest.spyOn(require('child_process'), 'execFileSync').mockImplementation(() => {
        throw new Error('publish failed');
      });
      expect(() =>
        prepareManagedChromeExtensionUnpacked({ sourceDirectory: source, userDataPath: root })
      ).toThrow('publish failed');
      expect(fs.readFileSync(path.join(target, 'original.txt'), 'utf8')).toBe('preserve');
      expect(
        fs.existsSync(
          path.join(getManagedChromeExtensionPaths(root).root, '.unpacked-prepare.lock')
        )
      ).toBe(false);
    }
  );
});
