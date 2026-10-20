#!/usr/bin/env node
'use strict';
// Existing-VM host component only. No factory VM, registry publication or enrollment.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const pkg = path.resolve(__dirname, '..');
const state = path.join(root, '.deploy-state/host-app-managed.json');
const platform = process.platform === 'darwin' && process.arch === 'arm64' ? 'mac' :
  process.platform === 'win32' && process.arch === 'x64' ? 'windows' : null;
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
function run(program, args, env = process.env) {
  const result = spawnSync(program, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error || result.status !== 0) throw Error(`Managed Host command failed: ${program}`);
}
const node = (file, args = [], env) => run(process.execPath, [path.join(root, file), ...args], env);
function localDeviceId() {
  // Discovery supplies only a selector; the existing installer rechecks native
  // enrollment custody, original host/user/VM and registered public-key pins.
  const options = { encoding: 'utf8', timeout: 12000, maxBuffer: 16384 };
  const id = platform === 'mac'
    ? execFileSync('/usr/bin/plutil', ['-extract', 'deviceId', 'raw', '-o', '-',
      '/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json'], options).trim()
    : execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from("$ErrorActionPreference='Stop';$file=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'Aglit AI Host Controller/managed/host-vm-enrollment.json';$record=Get-Content -LiteralPath $file -Raw|ConvertFrom-Json;[Console]::Write([string]$record.deviceId)", 'utf16le').toString('base64')], options).trim();
  if (!/^[a-f0-9]{16}$/.test(id)) throw Error('Exact existing local enrolled device ID required');
  return id;
}
async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}
async function artifact(manifestPath, source, version) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.kind !== 'aglit-managed-host-installer' || manifest.sourceCommit !== source ||
      manifest.version !== version || manifest.platform !== platform || manifest.signed !== true ||
      manifest.arch !== (platform === 'mac' ? 'arm64' : 'x64') ||
      manifest.notarized !== (platform === 'mac') || typeof manifest.fileName !== 'string' ||
      path.basename(manifest.fileName) !== manifest.fileName) throw Error('Matching signed managed Host manifest required');
  if (platform === 'windows' && (!process.env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT ||
      !process.env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT ||
      manifest.publisher?.subject !== process.env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT ||
      manifest.publisher?.certificateThumbprint !== process.env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT)) {
    throw Error('Existing operator Windows publisher pins must match the built installer');
  }
  const installer = path.join(path.dirname(manifestPath), manifest.fileName);
  const stat = fs.lstatSync(installer);
  if (!stat.isFile() || stat.size !== manifest.size || await digest(installer) !== manifest.sha256) {
    throw Error('Managed Host installer differs from its manifest');
  }
  return { manifest, manifestPath, installer };
}
async function build(source, version) {
  if (fs.existsSync(state)) {
    try {
      const previous = JSON.parse(fs.readFileSync(state, 'utf8'));
      if (previous.source === source && previous.version === version && previous.platform === platform) {
        await artifact(previous.manifestPath, source, version);
        console.log(`Reusing built managed Host: ${previous.manifestPath}`);
        return;
      }
    } catch { console.log('Retained managed Host output unavailable; preparing a new build'); }
  }
  const suffix = crypto.randomUUID();
  const workspace = path.join(root, 'release/managed-host-' + suffix);
  const controller = path.join(pkg, '.build/customer-controller-' + suffix);
  const output = path.join(root, 'release/customer-' + suffix);
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
  const schema = require('../../../scripts/deploy/managed-controller-entry.schema.json');
  const entry = Object.fromEntries(Object.entries(schema.properties).map(([key, rule]) =>
    [key, key === 'sourceCommit' ? source : key === 'version' ? version : rule.const]));
  const entryPath = path.join(workspace, 'managed-host-entry.json');
  fs.writeFileSync(entryPath, JSON.stringify(entry) + '\n', { flag: 'wx', mode: 0o600 });
  const env = { ...process.env, NODE_ENV: 'production', AGLIT_CUSTOMER_ENTRY_MANIFEST: entryPath,
    AGLIT_CUSTOMER_CONTROLLER_BUILD: path.join(controller, 'customer-controller-build.json'),
    AGLIT_CUSTOMER_OUTPUT_DIR: output };
  for (const key of ['AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST', 'AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST',
    'AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE', 'AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS',
    'AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST', 'AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST',
    'AGLIT_CUSTOMER_GUEST_RELEASE_TRUST']) delete env[key];
  if (platform === 'mac') {
    if (!env.APPLE_NOTARY_PROFILE) throw Error('Existing APPLE_NOTARY_PROFILE is required');
    env.CSC_NAME ||= 'Aglit AI, Inc. (8DVJD3J343)';
  } else {
    if (!env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT || !env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT) {
      throw Error('Existing Windows signing subject and certificate thumbprint are required');
    }
    env.AGLIT_CUSTOMER_WINDOWS_SIGNED = '1';
    env.AGLIT_CUSTOMER_WINDOWS_ALLOW_UNSIGNED_MANAGED = '0';
  }
  node('packages/host-app/scripts/build.cjs', [controller], env);
  run(process.execPath, [require.resolve('electron-builder/cli.js'), '--publish', 'never', '--projectDir', pkg, '--config',
    path.join(pkg, platform === 'mac' ? 'electron-builder.customer.config.cjs' : 'electron-builder.windows-controller.config.cjs'),
    ...(platform === 'mac' ? ['--mac', '--arm64', '--dir'] : ['--win', '--x64'])], env);
  const directory = platform === 'mac' ? path.join(workspace, 'artifacts') : output;
  if (platform === 'mac') node('scripts/deploy/package-customer-mac.cjs', ['--app',
    path.join(output, 'mac-arm64/Aglit AI.app'), '--output', directory, '--version', version, '--source', source,
    '--identity', env.CSC_NAME.startsWith('Developer ID Application:') ? env.CSC_NAME : 'Developer ID Application: ' + env.CSC_NAME,
    '--notary-profile', env.APPLE_NOTARY_PROFILE], env);
  const manifestPath = path.join(directory, platform === 'mac' ? 'customer-installer.json' : 'customer-installer-windows.json');
  await artifact(manifestPath, source, version);
  fs.mkdirSync(path.dirname(state), { recursive: true });
  fs.writeFileSync(state, JSON.stringify({ source, version, platform, manifestPath }) + '\n', { mode: 0o600 });
  console.log(`Built managed Host: ${manifestPath}`);
}
async function main() {
  const [action, ...args] = process.argv.slice(2).filter(arg => arg !== '--');
  if (action === '--help' || args.includes('--help')) {
    console.log('build: signed existing-VM Host component; deploy --device-id <registered-id> or deploy-local [--manifest <absolute.json>] [--launch]: install prebuilt bytes locally on the original physical host. No customer publication, VM provisioning or runtime-health claim.');
    return;
  }
  if (!platform || !['build', 'deploy', 'deploy-local'].includes(action)) throw Error('Native Mac ARM64 or Windows x64 build/deploy required');
  const options = {};
  for (let i = 0; i < args.length;) {
    if (args[i] === '--launch') {
      if (platform !== 'mac' || !['deploy', 'deploy-local'].includes(action) || options['--launch']) {
        throw Error('Use --launch once with a native Mac managed deployment');
      }
      options['--launch'] = true; i++; continue;
    }
    if (!['deploy', 'deploy-local'].includes(action) || !['--device-id', '--manifest'].includes(args[i]) ||
        (action === 'deploy-local' && args[i] === '--device-id') || options[args[i]] || !args[i + 1]) {
      throw Error('Use deploy --device-id <id> or deploy-local [--manifest <absolute.json>]');
    }
    options[args[i]] = args[i + 1]; i += 2;
  }
  if (git('status', '--porcelain', '--untracked-files=no')) throw Error('Committed source checkout required');
  const source = git('rev-parse', 'HEAD'), version = require('../package.json').version;
  if (action === 'build') return build(source, version);
  if (action === 'deploy-local') options['--device-id'] = localDeviceId();
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'packages/pipeline-app/data/managed-device-registry.json')));
  const device = registry.find(item => item.deviceId === options['--device-id']);
  if (!device || !device.rolloutEnabled || device.platform !== (platform === 'mac' ? 'mac' : 'win') ||
      device.runtimeTarget === 'host' || !device.vmName || !/^[a-f0-9]{64}$/.test(device.deviceIdentity?.publicKeyFingerprint)) {
    throw Error('Explicit registered existing-VM device and original public-key fingerprint required');
  }
  const manifestPath = options['--manifest'] || JSON.parse(fs.readFileSync(state, 'utf8')).manifestPath;
  if (!path.isAbsolute(manifestPath)) throw Error('Absolute prebuilt manifest path required');
  const built = await artifact(manifestPath, source, version);
  if (platform === 'mac') run('/bin/sh', [path.join(root, 'scripts/deploy/install-shared-host-controller.sh'),
    '--installer', built.installer, '--manifest', manifestPath, '--source', source, '--sha256', built.manifest.sha256,
    '--expected-device-id', device.deviceId, '--expected-public-key', device.deviceIdentity.publicKeyFingerprint,
    ...(options['--launch'] ? ['--launch'] : [])]);
  else run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(root, 'scripts/deploy/install-shared-host-controller.ps1'), '-Installer', built.installer, '-Manifest', manifestPath,
    '-Source', source, '-Sha256', built.manifest.sha256, '-ExpectedDeviceId', device.deviceId,
    '-ExpectedPublicKeyFingerprint', device.deviceIdentity.publicKeyFingerprint,
    '-ExpectedPublisherSubject', process.env.AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT,
    '-ExpectedPublisherCertificateThumbprint', process.env.AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT]);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
