const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Managed bundles use one deterministic release number on every platform. Count
// only extension commits so unrelated app releases do not reload Chrome.
function extensionRevisionCount(repoRoot, revision = 'HEAD') {
  const git = args => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  if (git(['rev-parse', '--is-shallow-repository']) !== 'false') {
    throw new Error('Managed extension versioning requires complete Git history');
  }
  return git(['rev-list', '--count', revision, '--', 'packages/chrome-extension']);
}
function managedExtensionVersion(baseVersion, count) {
  if (!/^\d+\.\d+\.\d+$/.test(baseVersion)) {
    throw new Error('Canonical extension version must have three numeric components');
  }
  const parts = [...baseVersion.split('.'), String(count)];
  if (parts.some(p => !/^(0|[1-9]\d*)$/.test(p) || Number(p) > 65535) || Number(count) < 1) {
    throw new Error('Managed extension revision is outside Chrome version limits');
  }
  return parts.join('.');
}
function stageManagedExtension({ repoRoot, destination, revisionCount = process.env.AGLIT_MANAGED_EXTENSION_REVISION_COUNT }) {
  const source = path.join(repoRoot, 'packages/chrome-extension');
  if (path.resolve(destination) === path.resolve(source)) throw new Error('Cannot overwrite extension source');
  const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
  const count = revisionCount || extensionRevisionCount(repoRoot, process.env.AGLIT_DEPLOY_SOURCE_COMMIT || 'HEAD');
  const version = managedExtensionVersion(manifest.version, count);
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true, dereference: true });
  fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify({ ...manifest, version }, null, 2) + '\n');
  return version;
}
module.exports = { extensionRevisionCount, managedExtensionVersion, stageManagedExtension };
if (require.main === module) {
  const [repoRoot, destination] = process.argv.slice(2);
  if (!repoRoot || !destination) throw new Error('Usage: managed-chrome-extension-version.cjs <repo> <destination>');
  console.log(stageManagedExtension({ repoRoot, destination }));
}
