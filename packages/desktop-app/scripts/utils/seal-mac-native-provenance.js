'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { computeBuildIdentity } = require('./build-info-fingerprint');

function command(program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8', timeout: 120000 });
  if (result.error || result.status !== 0) {
    throw new Error(`${program} failed: ${result.error?.message || result.stderr || result.status}`);
  }
  return result.stdout + result.stderr;
}

// electron-builder re-signs nested helpers after build-info is generated. Bind
// their final bytes before notarization, then re-seal only the outer resources.
function sealMacNativeProvenance(appPath, entitlementsPath, keychain, sign) {
  command('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath]);
  const signature = command('/usr/bin/codesign', ['-dv', '--verbose=4', appPath]);
  const identity = signature.match(/^Authority=(Developer ID Application: Allen Wang \(JXF6MR68Q8\))$/m)?.[1];
  if (!identity || !/^TeamIdentifier=JXF6MR68Q8$/m.test(signature)) {
    throw new Error('Final native provenance requires the Allen Wang Developer ID');
  }
  const root = path.join(appPath, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app');
  const manifestPath = path.join(root, 'build-info.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.files)) throw new Error('Missing native provenance manifest');
  const required = ['bin/screen-capture-helper', 'bin/screen-capture-helper.app/Contents/MacOS/screen-capture-helper'];
  const finalFiles = required.map(relativePath => {
    const entries = manifest.files.filter(file => file.path === relativePath);
    if (entries.length !== 1) throw new Error(`Missing or duplicate native provenance: ${relativePath}`);
    const filename = path.join(root, relativePath);
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Invalid native artifact: ${relativePath}`);
    const bytes = fs.readFileSync(filename);
    return { path: relativePath, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  });
  const nativeFilesUnchanged = finalFiles.every(actual => {
    const expected = manifest.files.find(file => file.path === actual.path);
    return expected.sha256 === actual.sha256 && expected.bytes === actual.bytes;
  });
  const files = nativeFilesUnchanged ? manifest.files
    : [...manifest.files.filter(file => !required.includes(file.path)), ...finalFiles]
      .sort((a, b) => a.path.localeCompare(b.path));
  const buildIdentity = computeBuildIdentity({ ...manifest, files });
  if (nativeFilesUnchanged && manifest.fingerprint === buildIdentity.fingerprint &&
      manifest.buildId === buildIdentity.buildId) return false;
  // Nested signing changes executable bytes. The aggregate identity must follow
  // those bytes before the outer signature and notarization seal this manifest.
  manifest.files = files;
  Object.assign(manifest, buildIdentity);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const args = ['--force', '--options', 'runtime', '--timestamp',
    '--entitlements', entitlementsPath, ...(keychain ? ['--keychain', keychain] : []), '--sign', identity, appPath];
  if (sign) sign(args);
  else command('/usr/bin/codesign', args);
  command('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath]);
  for (const expected of finalFiles) {
    const bytes = fs.readFileSync(path.join(root, expected.path));
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
      throw new Error('Outer sealing unexpectedly changed a native helper');
    }
  }
  return true;
}

module.exports = { sealMacNativeProvenance };
