import { cpSync, existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const sharedContractFiles = ['oauth-proxy-release.cjs', 'oauth-proxy-release.d.cts'];
const policyFiles = ['account-pool.cjs', 'account-pool.d.cts', 'response-tools.cjs', 'response-tools.d.cts'];
function policyPackage(root) {
  const source = JSON.parse(readFileSync(join(root, 'packages/runtime-api/package.json'), 'utf8'));
  return JSON.stringify({ name: source.name, version: source.version, exports: {
    './provider/account-pool': source.exports['./provider/account-pool'],
    './provider/response-tools': source.exports['./provider/response-tools'],
  } }) + '\n';
}

function builtFiles(root) {
  const files = {};
  const collect = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = join(prefix, entry.name), file = join(directory, entry.name);
      if (entry.isDirectory()) collect(file, name);
      else if (entry.isFile()) files[name] = createHash('sha256').update(readFileSync(file)).digest('hex');
      else throw new Error('Built model runtime must contain only regular files.');
    }
  };
  collect(join(root, 'packages/model-proxy-service/dist/src'), 'src');
  collect(join(root, 'packages/host-setup-shared/dist/native'), 'shared-native');
  collect(join(root, 'packages/host-setup-shared/dist/contracts'), 'shared-built-contracts');
  for (const name of sharedContractFiles)
    files['shared-contracts/' + name] = createHash('sha256').update(readFileSync(join(root, 'packages/host-setup-shared/src/contracts', name))).digest('hex');
  for (const name of policyFiles)
    files['runtime-policy/provider/' + name] = createHash('sha256').update(readFileSync(join(root, 'packages/runtime-api/provider', name))).digest('hex');
  files['runtime-policy/package.json'] = createHash('sha256').update(policyPackage(root)).digest('hex');
  return files;
}

export function writeBuildManifest(root, sourceCommit) {
  const files = builtFiles(root);
  writeFileSync(join(root, 'packages/model-proxy-service/dist/build-source.json'), JSON.stringify({ sourceCommit, files }) + '\n');
}

export function verifyBuildManifest(root, sourceCommit) {
  const manifest = JSON.parse(readFileSync(join(root, 'packages/model-proxy-service/dist/build-source.json'), 'utf8'));
  const files = builtFiles(root);
  if (!sourceCommit || manifest.sourceCommit !== sourceCommit ||
      Object.keys(files).length !== Object.keys(manifest.files || {}).length ||
      Object.entries(files).some(([name, hash]) => manifest.files[name] !== hash)) {
    throw new Error('Built model runtime differs from its exact source revision; run package build.');
  }
  return manifest;
}

export function copySharedNativeRuntime(root, bundleRoot) {
  const destination = join(bundleRoot, 'dependencies/host-setup-shared');
  mkdirSync(destination, { recursive: true });
  cpSync(join(root, 'packages/host-setup-shared/dist/native'), join(destination, 'dist/native'), { recursive: true });
  cpSync(join(root, 'packages/host-setup-shared/dist/contracts'), join(destination, 'dist/contracts'), { recursive: true });
  mkdirSync(join(destination, 'src/contracts'), { recursive: true });
  for (const name of sharedContractFiles)
    cpSync(join(root, 'packages/host-setup-shared/src/contracts', name), join(destination, 'src/contracts', name));
  const shared = JSON.parse(readFileSync(join(root, 'packages/host-setup-shared/package.json'), 'utf8'));
  writeFileSync(join(destination, 'package.json'), JSON.stringify({ name: shared.name, version: shared.version, type: shared.type, exports: shared.exports }) + '\n');
  const policies = join(bundleRoot, 'dependencies/runtime-api');
  mkdirSync(join(policies, 'provider'), { recursive: true });
  for (const name of policyFiles) cpSync(join(root, 'packages/runtime-api/provider', name), join(policies, 'provider', name));
  writeFileSync(join(policies, 'package.json'), policyPackage(root));
}

// The server now imports sibling runtime modules. Shipping just server.js
// produces a release that cannot boot, even when the local build succeeds.
export function copyModelProxyRuntime(source, destination) {
  for (const file of ['server.js', 'glm-fallback.js', 'oauth-proxy-library.js']) {
    if (!existsSync(join(source, file))) throw new Error(`Missing built runtime module: ${file}`);
  }
  cpSync(source, destination, { recursive: true });
}

export function copyManagedDeviceRegistry(source, destination) {
  const entries = JSON.parse(readFileSync(source, 'utf8'));
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('Managed device registry must be a nonempty array');
  }
  const publicIdentities = entries.map(entry => {
    const deviceId = entry.deviceId?.trim();
    const publicKey = entry.deviceIdentity?.publicKey?.trim();
    if (!deviceId || !publicKey) throw new Error('Managed device registry identity is incomplete');
    return { deviceId, deviceIdentity: { publicKey } };
  });
  writeFileSync(destination, JSON.stringify(publicIdentities, null, 2) + '\n');
}
