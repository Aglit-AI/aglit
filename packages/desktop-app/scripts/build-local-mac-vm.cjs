'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');

const desktop = path.resolve(__dirname, '..');
const engine = path.join(desktop, 'native/mac-store-vm-engine.swift');
const entitlements = path.join(desktop, 'resources/entitlements.desktop-vm.plist');
const catalogPath = require.resolve('../../host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs');
const catalogJson = require.resolve('../../host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.json');
const identifier = 'ai.aglit.desktop.vm-engine';
const requirement = `=identifier "${identifier}" and entitlement["com.apple.security.virtualization"] exists`;

function buildLocalMacVm() {
  const fingerprint = createHash('sha256');
  for (const file of [__filename, engine, entitlements, catalogPath, catalogJson]) {
    fingerprint.update(createHash('sha256').update(fs.readFileSync(file)).digest());
  }
  fingerprint.update(execFileSync('/usr/bin/xcrun', ['swiftc', '--version']));
  const cache = path.join(require('node:os').homedir(), 'Library', 'Caches', 'Aglit Dev', 'mac-vm');
  const output = path.join(cache, fingerprint.digest('hex'));
  const verify = helper => execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R', requirement, helper]);
  if (fs.existsSync(output)) {
    verify(path.join(output, 'store-vm-engine'));
    return output;
  }

  fs.mkdirSync(cache, {recursive: true, mode: 0o700});
  const temporary = fs.mkdtempSync(path.join(cache, 'building-'));
  try {
    const {customerMacVendorImages} = require(catalogPath);
    const keys = ['digest', 'manifestBytes', 'compressedBytes', 'diskBytes', 'diskFileBytes', 'layerCount', 'configLayerBytes', 'diskFormat', 'minHostMajor'];
    const images = customerMacVendorImages.map(image => `VendorImage(${keys.map(key => `${key}:${JSON.stringify(image[key])}`).join(',')})`);
    const swiftCatalog = path.join(temporary, 'vendor-image-catalog.swift');
    fs.writeFileSync(swiftCatalog, `let compiledVendorImages: [VendorImage] = [${images.join(',')}]\n`);
    const helper = path.join(temporary, 'store-vm-engine');
    console.log('[dev] Building and ad-hoc signing the local macOS VM engine.');
    execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-swift-version', '5', '-target', 'arm64-apple-macos14.0', '-D', 'AGLIT_DIRECT_DESKTOP_VM', '-D', 'AGLIT_LOCAL_DESKTOP_VM', '-framework', 'AppKit', '-framework', 'Virtualization', '-framework', 'Security', engine, swiftCatalog, '-o', helper], {stdio: 'inherit'});
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', identifier, '--entitlements', entitlements, helper], {stdio: 'inherit'});
    verify(helper);
    try { fs.renameSync(temporary, output); }
    catch (error) { if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error; }
    verify(path.join(output, 'store-vm-engine'));
    return output;
  } finally {
    fs.rmSync(temporary, {recursive: true, force: true});
  }
}

module.exports = {buildLocalMacVm};
if (require.main === module) console.log(buildLocalMacVm());
