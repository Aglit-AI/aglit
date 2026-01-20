const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');

const args = process.argv.slice(2);
const envFile = path.resolve(__dirname, '..', '..', '..', '.env.development');
if (process.env.NODE_ENV !== 'production' && fs.existsSync(envFile)) {
  dotenv.config({ path: envFile });
}

const env = {
  ...process.env,
  AGLIT_DESKTOP_DIST_DIR: 'packages/desktop-app/dist-dev',
  AGLIT_DISABLE_DIST_CACHE: '1',
};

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
