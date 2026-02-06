const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');
const { prepareDevRuntimeEmulationRoot } = require('./prepare-dev-runtime-emulation');

const args = process.argv.slice(2);
const envFile = path.resolve(__dirname, '..', '..', '..', '.env.development');
const platformSuffix =
  process.platform === 'darwin'
    ? 'macos'
    : process.platform === 'win32'
      ? 'windows'
      : process.platform === 'linux'
        ? 'linux'
        : process.platform;
const platformEnvFile = path.resolve(
  __dirname,
  '..',
  '..',
  '..',
  `.env.development.${platformSuffix}`
);
if (process.env.NODE_ENV !== 'production' && fs.existsSync(envFile)) {
  if (fs.existsSync(platformEnvFile)) {
    dotenv.config({ path: platformEnvFile });
  }
  dotenv.config({ path: envFile });
}

// Ensure node_modules/.bin is in PATH so that tools like `tsc` are available
// to child processes (nodemon, cmd.exe) that don't inherit pnpm's PATH setup.
const workspaceRoot = path.resolve(__dirname, '..', '..', '..');
const binDirs = [
  path.join(workspaceRoot, 'node_modules', '.bin'),
  path.join(__dirname, '..', 'node_modules', '.bin'),
];
const existingPath = process.env.PATH || process.env.Path || '';
const pathWithBins = [...binDirs, existingPath].join(path.delimiter);

const env = {
  ...process.env,
  PATH: pathWithBins,
  Path: pathWithBins,
  NODE_ENV: process.env.NODE_ENV || 'development',
  AGLIT_DESKTOP_DIST_DIR: 'packages/desktop-app/dist-dev',
  AGLIT_DISABLE_DIST_CACHE: '1',
};

try {
  const result = prepareDevRuntimeEmulationRoot({
    force: (process.env.AGLIT_FORCE_REFRESH_RUNTIME_EMULATION || '').trim() === '1',
  });
  env.AGLIT_RUNTIME_ROOT = result.runtimeRoot;
  console.log(
    `${result.reused ? 'Reusing' : 'Prepared'} runtime emulation root: ${result.runtimeRoot}`
  );
} catch (error) {
  console.error('Failed to prepare runtime emulation root:', error);
  process.exit(1);
}

if (process.platform === 'darwin') {
  const appName =
    env.AGLIT_DEV_ELECTRON_NAME || (env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)');
  try {
    const { distPath, updated } = prepareDevElectronDist({ appName });
    if (distPath) {
      env.ELECTRON_OVERRIDE_DIST_PATH = distPath;
      if (updated) {
        console.log(`✅ Prepared Electron dev bundle name: ${appName}`);
      }
    }
  } catch (error) {
    console.warn(
      '⚠️ Failed to prepare custom Electron dev bundle; continuing with default.',
      error
    );
  }
}

const nodemonBin = require.resolve('nodemon/bin/nodemon.js');
const child = spawn(process.execPath, [nodemonBin, ...args], {
  stdio: 'inherit',
  env,
});

child.on('exit', code => {
  process.exit(code ?? 0);
});

process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
