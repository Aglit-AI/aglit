#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const args = {
    appPath: path.resolve(process.cwd(), '../../release/mac-arm64/Aglit AI.app'),
    allowSealedAppPatch: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--app') {
      args.appPath = path.resolve(argv[++i]);
      continue;
    }
    if (arg === '--allow-sealed-app-patch') {
      args.allowSealedAppPatch = true;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  return args;
}

function isUnderApplications(filePath) {
  if (!filePath || process.platform !== 'darwin') {
    return false;
  }
  const resolved = path.resolve(filePath);
  const applicationsRoot = path.resolve('/Applications');
  return resolved === applicationsRoot || resolved.startsWith(applicationsRoot + path.sep);
}

function assertSafePatchTarget(args) {
  if (
    args.allowSealedAppPatch ||
    (process.env.AGLIT_ALLOW_SEALED_APP_PATCH || '').trim() === '1'
  ) {
    return;
  }
  if (isUnderApplications(args.appPath)) {
    throw new Error(
      'Refusing to sync runtime into sealed installed app resources under /Applications: ' +
        args.appPath +
        '. Use the managed full-bundle deploy path, or pass --allow-sealed-app-patch only for emergency manual repair.'
    );
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  assertSafePatchTarget(args);
  const appPath = args.appPath;
  const sourceDist = path.resolve(process.cwd(), 'dist-electron');
  const resourcesDir = path.join(appPath, 'Contents', 'Resources');

  if (!fs.existsSync(appPath)) {
    throw new Error(`Managed app bundle not found: ${appPath}`);
  }
  if (!fs.existsSync(sourceDist)) {
    throw new Error(`dist-electron not found: ${sourceDist}`);
  }

  const targetRoots = [
    path.join(resourcesDir, 'app.asar.unpacked'),
    path.join(resourcesDir, 'app'),
  ];
  const targetRoot =
    targetRoots.find(candidate => fs.existsSync(path.join(candidate, 'dist-electron'))) ||
    targetRoots[0];
  const targetDist = path.join(targetRoot, 'dist-electron');

  fs.rmSync(targetDist, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDist), { recursive: true });
  fs.cpSync(sourceDist, targetDist, { recursive: true });

  const mainEntry = path.join(targetDist, 'desktop-app', 'electron', 'main.js');
  const apiEntry = path.join(targetDist, 'desktop-app', 'api', 'src', 'index.js');
  if (!fs.existsSync(mainEntry)) {
    throw new Error(`Synced runtime is missing Electron main bundle: ${mainEntry}`);
  }
  if (!fs.existsSync(apiEntry)) {
    throw new Error(`Synced runtime is missing packaged API bundle: ${apiEntry}`);
  }

  console.log(`Synced managed runtime into ${targetDist}`);
}

try {
  main();
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}
