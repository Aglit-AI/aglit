'use strict';
// Original managed Mac only. Exercise the real builder emitter and hook against
// isolated APFS copies; never publish or alter the retained build artifacts.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const [sourceRoot, sourceApp, oauthDirectory, candidateFile, output] = process.argv.slice(2);
if (process.platform !== 'darwin' || process.arch !== 'arm64' || !output || fs.existsSync(output)) throw Error('Fresh native output directory required');
for (const file of [sourceRoot, sourceApp, oauthDirectory, candidateFile, output]) if (!path.isAbsolute(file)) throw Error('Absolute native paths required');
const desktop = path.join(sourceRoot, 'packages/desktop-app');
const load = createRequire(path.join(desktop, 'electron-builder.config.cjs'));
const command = (program, args) => cp.execFileSync(program, args, { encoding: 'utf8', timeout: 180000, maxBuffer: 1048576 });
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const manifest = app => path.join(app, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json');
const resourceSeal = app => path.join(app, 'Contents/_CodeSignature/CodeResources');
const original = [hash(manifest(sourceApp)), hash(resourceSeal(sourceApp))];
const verify = app => command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"', app]);
verify(sourceApp);
fs.mkdirSync(output, { mode: 0o700 });
const app = path.join(output, 'Aglit AI.app');
command('/bin/cp', ['-cRp', sourceApp, app]);
process.env.AGLIT_GITHUB_RELEASE = '1';
process.env.AGLIT_GITHUB_RELEASE_PACKAGE = 'desktop-app';
process.env.AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY = oauthDirectory;
process.env.APPLE_SKIP_NOTARIZE = '1'; // Matches the canonical GitHub signing-only build.
process.env.CSC_KEYCHAIN = '/Users/admin/Library/Keychains/aglit-signing.keychain-db';
delete process.env.SKIP_CODE_SIGNING;
delete process.env.CSC_IDENTITY_AUTO_DISCOVERY;
load('../../scripts/deploy/macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
const marker = "if (process.platform === 'darwin' && process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {";
function wrapped(source) {
  const start = source.lastIndexOf(marker);
  if (start < 0) throw Error('Canonical OAuth wrapper missing');
  const end = source.indexOf('\nmodule.exports = config;', start);
  if (end < start) throw Error('Canonical config export missing');
  const config = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'))).build;
  const context = { config, require: load, path, process, __dirname: desktop };
  vm.runInNewContext(source.slice(start, end), context, { filename: candidateFile });
  return context.config;
}
const { AsyncEventEmitter } = load('app-builder-lib/out/util/asyncEventEmitter.js');
const { Packager } = load('app-builder-lib/out/packager.js');
const context = { appOutDir: output, electronPlatformName: 'darwin', packager: { appInfo: { productFilename: 'Aglit AI' } } };
async function invoke(config) {
  const eventEmitter = new AsyncEventEmitter();
  eventEmitter.on('afterSign', config.afterSign, 'user');
  await Packager.prototype.emitAfterSign.call({ eventEmitter }, context);
}
(async () => {
  const baseline = command('/usr/bin/git', ['-C', sourceRoot, 'show', '9961b1de8e68d9109902b5fe22c177bbcf732f50:packages/desktop-app/electron-builder.config.cjs']);
  let baselineFailure;
  try { await invoke(wrapped(baseline)); } catch (error) { baselineFailure = error.message; }
  if (baselineFailure !== 'signed is not a function') throw Error('Original failure was not reproduced: ' + baselineFailure);
  console.log(JSON.stringify({ event: 'baseline-reproduced', error: baselineFailure }));
  const beforeManifest = hash(manifest(app));
  await invoke(wrapped(fs.readFileSync(candidateFile, 'utf8')));
  verify(app);
  const afterManifest = hash(manifest(app));
  if (beforeManifest === afterManifest) throw Error('Real native provenance sealing was not exercised');
  // Exercise the pinned signer on a genuine nested app copy independently; the
  // enclosing app above retains the real original full-sign input and resources.
  const nestedSource = path.join(sourceApp, 'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/bin/screen-capture-helper.app');
  const nested = path.join(output, 'ScreenCaptureProbe.app');
  command('/bin/cp', ['-cRp', nestedSource, nested]);
  const signer = load('@electron/osx-sign');
  await signer.signAsync({ app: nested, platform: 'darwin', type: 'distribution', identity: 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)', keychain: process.env.CSC_KEYCHAIN, preAutoEntitlements: false, preEmbedProvisioningProfile: false, optionsForFile: () => ({ entitlements: path.join(desktop, 'entitlements.mac.plist'), hardenedRuntime: true }) });
  verify(nested);
  verify(sourceApp);
  if (original[0] !== hash(manifest(sourceApp)) || original[1] !== hash(resourceSeal(sourceApp))) throw Error('Original artifact changed');
  const versions = Object.fromEntries(['electron-builder', 'app-builder-lib', '@electron/osx-sign'].map(name => [name, load(name + '/package.json').version]));
  const result = { passed: true, baselineFailure, nativeProvenanceChanged: true, actualBuilderEmitter: true, actualPinnedSigner: true, strictPublisherVerification: true, originalPreserved: true, versions, at: new Date().toISOString() };
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(result) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify(result));
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
