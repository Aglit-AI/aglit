const { spawn } = require('child_process');
const path = require('path');
const { prepareDevElectronDist } = require('./prepare-dev-electron-dist');

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: node scripts/launch-electron.js <main.js> [args...]');
  process.exit(1);
}

const env = { ...process.env };
let electronBin = null;

if (process.platform === 'darwin') {
  const appName =
    env.AGLIT_DEV_ELECTRON_NAME || (env.NODE_ENV === 'production' ? 'Aglit AI' : 'Aglit AI (Dev)');
  const bundleId =
    env.AGLIT_DEV_BUNDLE_ID ||
    (env.NODE_ENV === 'production' ? 'ai.aglit.desktop' : 'ai.aglit-dev.desktop');
  try {
    if (env.NODE_ENV !== 'production') {
      env.AGLIT_DEV_BUNDLE_ID = bundleId;
    }
    const allowedRaw = env.AGLIT_SDK_ALLOWED_PARENT_IDS || 'ai.aglit.desktop';
    const allowedIds = new Set(
      allowedRaw
        .split(',')
        .map(value => value.trim())
        .filter(Boolean)
    );
    allowedIds.add(bundleId);
    env.AGLIT_SDK_ALLOWED_PARENT_IDS = Array.from(allowedIds).join(',');

    const { distPath, updated } = prepareDevElectronDist({ appName, bundleId });
    if (distPath) {
      electronBin = path.join(distPath, `${appName}.app`, 'Contents', 'MacOS', 'Electron');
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

if (!electronBin) {
  try {
    electronBin = require('electron');
  } catch (error) {
    console.error('❌ Unable to resolve Electron binary.', error);
    process.exit(1);
  }
}

const child = spawn(electronBin, args, { stdio: 'inherit', env });

child.on('exit', code => {
  process.exit(code ?? 0);
});

process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
