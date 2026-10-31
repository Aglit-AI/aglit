'use strict';
// Build immutable compiler outputs through Nx; signing/packaging stay per job.
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const { pipelinePackageRoot } = require('../../../scripts/deploy/pipeline-package-root.cjs');
const { startStage } = require('../../../scripts/deploy/build-stage.cjs');
const { prepareManagedMacSigningKeychain } = require('./utils/managed-macos-signing-keychain');
const sha = process.env.AGLIT_DEPLOY_SOURCE_REVISION;
if (!process.env.AGLIT_PIPELINE_BUILD_LANE || process.env.AGLIT_PIPELINE_DEPENDENCIES_READY !== '1' ||
    !/^[a-f0-9]{40}$/.test(sha || '') || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim() !== sha) throw Error('Prepared exact-source Pipeline build required');
const pipelineRoot = pipelinePackageRoot(root);
const pipelineProject = require(path.join(pipelineRoot, 'package.json')).name;
require(path.join(pipelineRoot, 'scripts/workspaces.cjs')).ensureSelfReference();
const pm = nativePackageManager('pnpm');
const env = { ...process.env, NX_DAEMON: 'false', NX_SKIP_NX_CACHE: 'false', NODE_ENV: 'production' };
function run(args, stage) {
  const finish = startStage('desktop', stage);
  const result = spawnSync(pm.executable, [...pm.args, ...args], { cwd: root, env, stdio: 'inherit' });
  finish(result.status === 0 ? 'succeeded' : 'failed');
  if (result.error || result.status !== 0) throw Error('Pipeline desktop build step failed: ' + stage);
}
function nx(project, target) { run(['exec', 'nx', 'run', project + ':' + target, '--excludeTaskDependencies', '--outputStyle=static'], project === '@aglit-ai/desktop-app' ? target : 'dependency-' + project.split('/')[1]); }
// Generated source is needed even if remote Nx restores a dependency's dist.
run(['--filter', '@aglit-ai/types', 'run', 'generate:interfaces'], 'contracts');
for (const project of ['types', 'crypto', 'public-api-client', 'sdk']) nx('@aglit-ai/' + project, 'build');
run(['--filter', '@aglit-ai/runtime-api', 'run', 'build:node'], 'dependency-runtime-api');
// Pipeline's UI imports the compiled management module and its declarations.
run(['--filter', '@aglit-ai/shared-ui', 'run', 'build:management'], 'dependency-shared-ui-management');
nx(pipelineProject, 'build');
if (process.platform === 'darwin' && env.SKIP_CODE_SIGNING !== '1') {
  const keychainPath = prepareManagedMacSigningKeychain();
  if (keychainPath) env.CSC_KEYCHAIN = keychainPath;
}
for (const script of ['install:electron','build:screen-capture-helper','build:camera-capture-helper','build:windows-audio-capture-helper','build:windows-window-enumeration-helper','build:windows-input-helper','build:sdk-xpc-client','build:sdk-xpc-broker','patch:gradient-string','smart-rebuild']) {
  run(['--filter', '@aglit-ai/desktop-app', 'run', script], script.replace(/:/g, '-'));
}
if (env.AGLIT_ENABLE_HOME_ASSISTANT_HELPER_BUILD === '1') run(['--filter','@aglit-ai/desktop-app','run','build:home-assistant-helper'], 'home-assistant-helper');
for (const target of ['sync-interfaces', 'build-ui']) nx('@aglit-ai/desktop-app', target);
// Interface-cache restoration owns the generated directory. Recreate the native
// identity afterward and before Nx hashes either compiler's inputs, including on
// a cold builder restoring compiled outputs from the remote cache.
run(['--filter', '@aglit-ai/desktop-app', 'exec', 'node', 'scripts/prepare-windows-system-prompt-identity.cjs'], 'system-prompt-native-identity');
for (const target of ['build-api', 'build-electron', 'prepare-runtime']) nx('@aglit-ai/desktop-app', target);
// Source revision is delivery metadata, not a reason to invalidate unchanged code.
const finish = startStage('desktop', 'provenance');
const stamp = spawnSync(process.execPath, ['packages/desktop-app/scripts/write-build-info.js'], { cwd: root, env, stdio: 'inherit' });
finish(stamp.status === 0 ? 'succeeded' : 'failed');
if (stamp.error || stamp.status !== 0) throw Error('Pipeline desktop source stamping failed');
