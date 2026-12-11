#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const { packageRuntime } = require('./package-runtime-release.cjs');

async function buildRuntimeRelease(options) {
  const packageRoot = path.resolve(__dirname, '..'), repo = path.resolve(packageRoot, '../..');
  if (!options || Object.keys(options).some(key => !['baselineRoot', 'output', 'signingKeyPath', 'workDirectory', 'installDependencies'].includes(key)) ||
      !['baselineRoot', 'output', 'signingKeyPath', 'workDirectory'].every(key => typeof options[key] === 'string' && path.isAbsolute(options[key])) ||
      options.installDependencies !== undefined && typeof options.installDependencies !== 'boolean') throw Error('Invalid runtime build inputs');
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const base = path.resolve(options.baselineRoot), work = path.resolve(options.workDirectory);
  if (work === base || work.startsWith(base + path.sep) || fs.existsSync(work)) throw Error('Runtime output must be a new isolated directory');
  const baselineInfo = JSON.parse(fs.readFileSync(path.join(base, 'dist-electron/desktop-app/build-info.json'), 'utf8'));
  // Pipeline delivers sealed artifacts directly; Git enrollment and pulls stay retired.
  if (process.env.AGLIT_RUNTIME_RELEASE_FEED_URL) throw Error('Git runtime feeds are retired');
  const keyStat=fs.lstatSync(options.signingKeyPath);
  if(!keyStat.isFile()||keyStat.isSymbolicLink()||keyStat.size>16000||process.platform!=='win32'&&(keyStat.mode&0o077))throw Error('Protected release signing key required');
  const keyBytes = process.platform === 'win32'
    ? require('../../../scripts/deploy/pipeline-operator-config.cjs').readOperatorFile(options.signingKeyPath, {bound: true, maximumBytes: 16000, optional: false})
    : fs.readFileSync(options.signingKeyPath);
  const key = require('node:crypto').createPrivateKey(keyBytes);
  keyBytes.fill(0);
  const publicKey = require('node:crypto').createPublicKey(key).export({ type: 'spki', format: 'pem' });
  const { sha } = require('../api/src/services/deploy/runtime-release.cjs');
  if (baselineInfo.runtimeReleaseKeyId !== sha(require('node:crypto').createPublicKey(key).export({ type: 'spki', format: 'der' }))) {
    throw Error('Native installer must enroll this release key before runtime builds');
  }
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  const env = { ...process.env, NODE_ENV: 'production', AGLIT_BUILD_RUNTIME_RELEASE: '1',
    AGLIT_BUILD_OBFUSCATE_FIRST_PARTY: '1', AGLIT_VITE_MINIFY: '1',
    AGLIT_ELECTRON_DIST_DIR: path.join(work, 'dist-electron'),
    AGLIT_DESKTOP_DIST_DIR: path.join(work, 'dist'),
    AGLIT_VITE_BUILD_OUT_DIR: path.join(work, 'dist'),
    AGLIT_RUNTIME_RELEASE_PUBLIC_KEY: publicKey,
    AGLIT_RUNTIME_RELEASE_FEED_URL: '',
    AGLIT_SKIP_API_DECLARATIONS: '1', AGLIT_SKIP_ELECTRON_TYPE_CHECK: '1',
    AGLIT_DEPLOY_SOURCE_COMMIT: source,
    AGLIT_BUILD_API_DIRECT_TO_DIST_ELECTRON: '1', AGLIT_ELECTRON_SOURCEMAP: '0',
  };
  const pm = nativePackageManager('pnpm', { env });
  const run = (args, cwd = packageRoot) => {
    const start = Date.now();
    const result = spawnSync(pm.executable, [...pm.args, ...args], { cwd, env, stdio: 'inherit', timeout: 240000 });
    if (result.error || result.status !== 0) throw Error('Runtime component compilation failed: ' + args.join(' '));
    console.log(JSON.stringify({ runtimeBuildPhase: args.join(' '), elapsedMs: Date.now() - start }));
  };
  if (options.installDependencies) require('../../../scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies(packageRoot);
  // Staging lane: a runtime-api or types change ships as a workspace overlay
  // when the installed shell can verify one. Their output is rebuilt clean.
  const lane = require('./utils/runtime-source-compatibility.cjs').stagingApplicationLane();
  const applicationOverlay = require('./utils/application-overlay.cjs');
  const overlay = lane && process.platform === 'darwin' && applicationOverlay.baselineSupportsOverlay(base) &&
    applicationOverlay.overlayRequired(repo, baselineInfo.gitCommit, source);
  if (overlay) applicationOverlay.cleanRebuiltOutput(repo);
  // No prebuild hook: it rebuilds native helpers and installs Electron. This
  // preset only generates contracts, compiles shared code/API/UI and bundles JS.
  // Source generations compile interfaces/dependencies without regenerating native branding.
  run(['run', 'build:deps:source']);
  // The retained SDK is never replaced; its rebuilt bytes must match the installed ones.
  if (lane && process.platform === 'darwin') console.log(JSON.stringify({ retainedSdk: applicationOverlay.assertRetainedSdkUnchanged(repo, base) }));
  if (overlay) run(['run', 'build:node'], path.join(repo, 'packages/runtime-api'));
  run(['run', 'build:ui']);
  run(['run', 'build:api']);
  run(['run', 'build:electron']);
  run(['exec', 'node', 'scripts/build-mcp-stdio-server.js']);
  run(['exec', 'node', 'scripts/write-build-info.js']);
  if (overlay) console.log(JSON.stringify({ runtimeOverlay: applicationOverlay.writeOverlay({
    repo, baselineRoot: base, work, from: baselineInfo.gitCommit, to: source,
    entries: require('./package-runtime-release.cjs').stableFiles.map(name => path.join(work, 'dist-electron/desktop-app', name)) }) }));
  const { version } = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({ name: '@aglit-ai/desktop-app',
    productName: 'Aglit Mini Computer', version, main: 'dist-electron/desktop-app/electron/main.js' }), { flag: 'wx', mode: 0o444 });
  return packageRuntime({ root: work, baselineRoot: base, output: options.output, signingKeyPath: options.signingKeyPath, source });
}
if (require.main === module) {
  const options = {}, args = process.argv.slice(2);
  const names = { '--baseline-root': 'baselineRoot', '--output': 'output', '--signing-key': 'signingKeyPath', '--work-directory': 'workDirectory' };
  try {
    for (let index = 0; index < args.length; index++) {
      if (args[index] === '--install-dependencies' && options.installDependencies === undefined) options.installDependencies = true;
      else {
        const name = names[args[index]];
        if (!name || !args[index + 1] || options[name]) throw Error('Unknown or duplicate runtime build option');
        options[name] = args[++index];
      }
    }
    buildRuntimeRelease(options).then(result => console.log(JSON.stringify(result))).catch(error => { console.error(error.message); process.exitCode = 1; });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { buildRuntimeRelease };
