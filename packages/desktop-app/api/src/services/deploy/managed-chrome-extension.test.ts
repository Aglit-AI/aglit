import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ensureManagedChromeExtensionArtifacts,
  getManagedChromeExtensionPaths,
} from './managed-chrome-extension';
describe('direct managed Chrome deployment', () => {
  let root: string;
  let source: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-extension-'));
    source = path.join(root, 'source');
    fs.mkdirSync(source);
    fs.writeFileSync(
      path.join(source, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'Test',
        version: '1.0.0',
        update_url: 'https://obsolete.example/update.xml',
      })
    );
    fs.writeFileSync(path.join(source, 'background.js'), 'const value = 1;');
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('prepares a reusable production bundle without a CRX, Chrome packer, or update URL', async () => {
    const first = await ensureManagedChromeExtensionArtifacts({
      sourceDirectory: source,
      userDataPath: root,
    });
    const paths = getManagedChromeExtensionPaths(root);
    const key = fs.readFileSync(paths.key, 'utf8');
    const second = await ensureManagedChromeExtensionArtifacts({
      sourceDirectory: source,
      userDataPath: root,
    });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(paths.unpacked, 'manifest.json'), 'utf8')
    );
    expect(second).toEqual(first);
    expect(first.extensionId).toMatch(/^[a-p]{32}$/);
    expect(manifest.update_url).toBeUndefined();
    expect(manifest.key).toBeTruthy();
    expect(fs.readFileSync(paths.key, 'utf8')).toBe(key);
    expect(fs.existsSync(paths.crx)).toBe(false);
    expect(fs.existsSync(paths.updateManifest)).toBe(false);
    expect(fs.readFileSync(path.join(paths.unpacked, 'native-host-profile.js'), 'utf8')).toContain(
      '"prod"'
    );
  });
  it('rejects changed bytes without a version bump and preserves the published bundle', async () => {
    const first = await ensureManagedChromeExtensionArtifacts({
      sourceDirectory: source,
      userDataPath: root,
    });
    fs.writeFileSync(path.join(source, 'background.js'), 'const value = 2;');
    await expect(
      ensureManagedChromeExtensionArtifacts({ sourceDirectory: source, userDataPath: root })
    ).rejects.toThrow('without a version bump');
    const paths = getManagedChromeExtensionPaths(root);
    expect(JSON.parse(fs.readFileSync(paths.metadata, 'utf8'))).toEqual(first);
    expect(fs.readFileSync(path.join(paths.unpacked, 'background.js'), 'utf8')).toBe(
      'const value = 1;'
    );
  });
});
