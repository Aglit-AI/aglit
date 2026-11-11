'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');

const env = process.env;
const useCache = ['darwin', 'win32'].includes(process.platform) &&
  env.AGLIT_GITHUB_RELEASE === '1' && env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app' &&
  env.AGLIT_DESKTOP_ENVIRONMENT === 'staging' && /^[a-f0-9]{40}$/.test(env.AGLIT_PIPELINE_SOURCE_COMMIT ?? '') &&
  path.isAbsolute(env.NX_CACHE_DIRECTORY ?? '') && !env.AGLIT_VITE_BUILD_OUT_DIR?.trim();
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
const launcher = useCache ? nativePackageManager('pnpm') : { executable: process.execPath, args: [] };
const args = useCache
  ? ['exec', 'nx', 'run', '@aglit-ai/desktop-app:build-ui-bundle', '--excludeTaskDependencies', '--outputStyle=static']
  : [vite, 'build', '--mode', 'production'];
const result = spawnSync(launcher.executable, [...launcher.args, ...args], {
  cwd: path.resolve(__dirname, '..'), stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
