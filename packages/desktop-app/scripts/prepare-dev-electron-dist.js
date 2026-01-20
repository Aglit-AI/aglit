const fs = require('fs');
const path = require('path');

const PACKAGE_DIR = path.resolve(__dirname, '..');
const resolveElectronPackagePath = () => {
  try {
    return require.resolve('electron/package.json', { paths: [PACKAGE_DIR] });
  } catch {
    return require.resolve('electron/package.json');
  }
};
const DEV_ELECTRON_DIST_DIR = path.join(PACKAGE_DIR, '.cache', 'dev-electron-dist');
const VERSION_MARKER = path.join(DEV_ELECTRON_DIST_DIR, '.electron-version');
const DEFAULT_ICON_SOURCE = path.resolve(PACKAGE_DIR, '..', '..', 'assets', 'icons', 'icon.icns');

const getAppBundleName = appName => `${appName}.app`;
const getAppBundlePath = appName => path.join(DEV_ELECTRON_DIST_DIR, getAppBundleName(appName));

const readElectronVersion = () => {
  const pkgPath = resolveElectronPackagePath();
  return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
};

const getElectronDistDir = () => {
  const pkgPath = resolveElectronPackagePath();
  return path.join(path.dirname(pkgPath), 'dist');
};

const getPlistString = (contents, key) => {
  const match = contents.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return match ? match[1] : null;
};

const setPlistString = (contents, key, value) => {
  const pattern = new RegExp(`<key>${key}</key>\\s*<string>[^<]*</string>`);
  const replacement = `<key>${key}</key>\n\t<string>${value}</string>`;
  if (pattern.test(contents)) {
    return contents.replace(pattern, replacement);
  }

  const dictPattern = /<dict>/;
  if (dictPattern.test(contents)) {
    return contents.replace(dictPattern, `<dict>\n\t${replacement}`);
  }

  return contents;
};

const shouldReuseDist = (version, appName, bundleId) => {
  if (!fs.existsSync(VERSION_MARKER)) {
    return false;
  }

  const markerVersion = fs.readFileSync(VERSION_MARKER, 'utf8').trim();
  if (markerVersion !== version) {
    return false;
  }

  const infoPlistPath = path.join(getAppBundlePath(appName), 'Contents', 'Info.plist');
  if (!fs.existsSync(infoPlistPath)) {
    return false;
  }

  const plistContents = fs.readFileSync(infoPlistPath, 'utf8');
  return (
    getPlistString(plistContents, 'CFBundleName') === appName &&
    getPlistString(plistContents, 'CFBundleDisplayName') === appName &&
    (!bundleId || getPlistString(plistContents, 'CFBundleIdentifier') === bundleId)
  );
};

const prepareDevElectronDist = ({ appName, bundleId }) => {
  if (process.platform !== 'darwin') {
    return { distPath: null, updated: false };
  }

  const electronVersion = readElectronVersion();
  if (shouldReuseDist(electronVersion, appName, bundleId)) {
    return { distPath: DEV_ELECTRON_DIST_DIR, updated: false };
  }

  fs.rmSync(DEV_ELECTRON_DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DEV_ELECTRON_DIST_DIR, { recursive: true });
  const electronDistDir = getElectronDistDir();
  fs.cpSync(electronDistDir, DEV_ELECTRON_DIST_DIR, { recursive: true });

  const electronAppPath = path.join(DEV_ELECTRON_DIST_DIR, 'Electron.app');
  const appBundlePath = getAppBundlePath(appName);
  if (fs.existsSync(electronAppPath) && electronAppPath !== appBundlePath) {
    fs.rmSync(appBundlePath, { recursive: true, force: true });
    fs.renameSync(electronAppPath, appBundlePath);
  }

  const infoPlistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  const originalPlist = fs.readFileSync(infoPlistPath, 'utf8');
  let updatedPlist = ['CFBundleName', 'CFBundleDisplayName'].reduce(
    (contents, key) => setPlistString(contents, key, appName),
    originalPlist
  );

  if (bundleId) {
    updatedPlist = setPlistString(updatedPlist, 'CFBundleIdentifier', bundleId);
  }

  const iconName = 'icon.icns';
  updatedPlist = setPlistString(updatedPlist, 'CFBundleIconFile', iconName);
  fs.writeFileSync(infoPlistPath, updatedPlist, 'utf8');

  const iconTargetPath = path.join(appBundlePath, 'Contents', 'Resources', iconName);
  if (fs.existsSync(DEFAULT_ICON_SOURCE)) {
    fs.copyFileSync(DEFAULT_ICON_SOURCE, iconTargetPath);
  }
  fs.writeFileSync(VERSION_MARKER, `${electronVersion}\n`, 'utf8');

  return { distPath: DEV_ELECTRON_DIST_DIR, updated: true };
};

module.exports = { prepareDevElectronDist };

if (require.main === module) {
  const appName = process.env.AGLIT_DEV_ELECTRON_NAME || 'Aglit AI (Dev)';
  const bundleId = process.env.AGLIT_DEV_BUNDLE_ID || 'ai.aglit-dev.desktop';
  const result = prepareDevElectronDist({ appName, bundleId });
  if (process.argv.includes('--print-path') && result.distPath) {
    console.log(result.distPath);
  }
}
