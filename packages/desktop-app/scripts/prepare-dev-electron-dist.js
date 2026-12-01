const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');
const { resolveLocalMacSigningIdentity } = require('./utils/macos-signing-identity');
const { prepareManagedMacSigningKeychain } = require('./utils/managed-macos-signing-keychain');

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
const DEFAULT_ICON_SOURCE = path.resolve(PACKAGE_DIR, '..', '..', 'assets', 'icons', 'icon-dev.icns');
const ROOT_NODE_MODULES = path.resolve(PACKAGE_DIR, '..', '..', 'node_modules');

const getAppBundleName = appName => `${appName}.app`;
const getAppBundlePath = appName => path.join(DEV_ELECTRON_DIST_DIR, getAppBundleName(appName));
const getElectronCompatBundlePath = () => path.join(DEV_ELECTRON_DIST_DIR, 'Electron.app');
const getResourcesPath = appName => path.join(getAppBundlePath(appName), 'Contents', 'Resources');
const getMacExecutablePath = appName =>
  path.join(getAppBundlePath(appName), 'Contents', 'MacOS', 'Electron');
const getFrameworksPath = appName => path.join(getAppBundlePath(appName), 'Contents', 'Frameworks');

function signDevAppIfAvailable(appName, bundleId) {
  if (process.env.SKIP_CODE_SIGNING === '1') {
    return;
  }
  const appPath = getAppBundlePath(appName);
  const adHoc = (process.env.CSC_NAME || '').trim() === '-';
  const requirement = `=identifier ${JSON.stringify(bundleId)}${adHoc ? '' : ' and anchor apple generic'}`;
  const verify = () => execFileSync(
    '/usr/bin/codesign',
    // Dev runtime/resources deliberately link outside this cached bundle, so
    // --strict symlink validation can never pass here, whatever the identity.
    ['--verify', '--deep', '-R', requirement, appPath],
    { stdio: 'ignore' }
  );
  try {
    verify();
    return;
  } catch {
    // Renaming Electron and changing its plist invalidates its original identity.
  }
  if (adHoc) {
    // This explicit development mode needs no certificate or Keychain access.
    // Derive each nested helper's identifier from its own plist; passing the
    // outer --identifier with --deep would assign it to every helper as well.
    execFileSync(
      '/usr/bin/codesign',
      ['--force', '--deep', '--timestamp=none', '--sign', '-', appPath],
      { stdio: 'inherit' }
    );
    verify();
    return;
  }
  const identity = resolveLocalMacSigningIdentity();
  if (!identity) return;
  const keychainPath = prepareManagedMacSigningKeychain();
  execFileSync(
    'codesign',
    [
      '--force',
      '--timestamp=none',
      '--identifier',
      bundleId,
      '--sign',
      identity,
      ...(keychainPath ? ['--keychain', keychainPath] : []),
      appPath,
    ],
    { stdio: 'inherit' }
  );
  verify();
}

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function replaceDirectory(sourcePath, destinationPath) {
  const retryableCodes = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM']);
  let lastError = null;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.rmSync(destinationPath, { recursive: true, force: true });
      fs.renameSync(sourcePath, destinationPath);
      return;
    } catch (error) {
      lastError = error;
      if (!retryableCodes.has(error?.code)) {
        throw error;
      }
      try {
        fs.rmSync(destinationPath, { recursive: true, force: true });
      } catch {
        // Best effort before retrying.
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * (attempt + 1));
    }
  }

  throw lastError;
}

function replaceWithSymlink(targetPath, linkPath) {
  fs.rmSync(linkPath, { recursive: true, force: true });
  const linkType = fs.statSync(targetPath).isDirectory() ? 'dir' : 'file';
  fs.symlinkSync(targetPath, linkPath, linkType);
}

function ensureRelativeSymlink(linkPath, targetRelativePath, type) {
  let needsUpdate = true;
  try {
    if (fs.lstatSync(linkPath).isSymbolicLink()) {
      const currentTarget = fs.readlinkSync(linkPath);
      if (currentTarget === targetRelativePath) {
        needsUpdate = false;
      }
    }
  } catch {
    // Fall through and rewrite the link.
  }

  if (!needsUpdate) {
    return;
  }

  fs.rmSync(linkPath, { recursive: true, force: true });
  fs.symlinkSync(targetRelativePath, linkPath, type);
}

function ensureElectronCompatBundleAlias(appName) {
  const appBundlePath = getAppBundlePath(appName);
  const compatBundlePath = getElectronCompatBundlePath();
  if (!fs.existsSync(appBundlePath)) {
    return;
  }

  const relativeTarget = path.relative(DEV_ELECTRON_DIST_DIR, appBundlePath);
  ensureRelativeSymlink(compatBundlePath, relativeTarget, 'dir');
}

function ensureFrameworkLayout(appName) {
  const frameworksPath = getFrameworksPath(appName);
  if (!fs.existsSync(frameworksPath)) {
    return;
  }

  for (const entry of fs.readdirSync(frameworksPath, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith('.framework')) {
      continue;
    }

    const frameworkName = path.basename(entry.name, '.framework');
    const frameworkPath = path.join(frameworksPath, entry.name);
    const versionsPath = path.join(frameworkPath, 'Versions');
    const versionAPath = path.join(versionsPath, 'A');
    if (!fs.existsSync(versionAPath)) {
      continue;
    }

    ensureRelativeSymlink(path.join(versionsPath, 'Current'), 'A', 'dir');

    // Mirror standard macOS framework layout by exposing all versioned entries
    // at the top-level via relative symlinks (binary, Resources, Libraries, etc).
    for (const versionEntry of fs.readdirSync(versionAPath, { withFileTypes: true })) {
      if (versionEntry.name === 'Versions') {
        continue;
      }

      const targetPath = path.join(versionAPath, versionEntry.name);
      if (!fs.existsSync(targetPath)) {
        continue;
      }

      const linkType = versionEntry.isDirectory() ? 'dir' : 'file';
      ensureRelativeSymlink(
        path.join(frameworkPath, versionEntry.name),
        path.join('Versions', 'Current', versionEntry.name),
        linkType
      );
    }

    // Ensure expected canonical framework binary link exists even if the package
    // has an unusual internal layout.
    const binaryInA = path.join(versionAPath, frameworkName);
    if (fs.existsSync(binaryInA)) {
      ensureRelativeSymlink(
        path.join(frameworkPath, frameworkName),
        path.join('Versions', 'Current', frameworkName),
        'file'
      );
    }
  }
}

function developmentEntryBytes() {
  return [
    "const fs = require('fs');",
    "const path = require('path');",
    'const entry = process.argv[1];',
    // LaunchServices (Dock, Finder, URL handoff) starts the bundle without an
    // entry. Decline that launch quietly instead of raising a crash dialog; the
    // Dev runtime starts only through its explicit launcher.
    "if (entry === undefined || (typeof entry === 'string' && (entry.startsWith('-psn_') || /^[a-z][a-z0-9+.-]*:\\/\\//i.test(entry)))) { process.stderr.write('Aglit Dev starts only through its launcher; ignoring an implicit launch.\\n'); process.exit(0); }",
    "if (typeof entry !== 'string' || !path.isAbsolute(entry) || !['main.js', 'runtime-supervisor.js'].includes(path.basename(entry)) || path.basename(path.dirname(entry)) !== 'electron' || path.basename(path.dirname(path.dirname(entry))) !== 'desktop-app') throw new Error('A current explicit development entry is required');",
    "if (fs.realpathSync(entry) !== entry || !fs.lstatSync(entry).isFile()) throw new Error('The development entry must be a canonical regular file');",
    'require(entry);',
    '',
  ].join('\n');
}

function ensureDevRuntimeLayout(appName) {
  const resourcesPath = getResourcesPath(appName);
  ensureDirectory(resourcesPath);
  const appDir = path.join(resourcesPath, 'app');
  ensureDirectory(appDir);

  const unpackedRoot = path.join(resourcesPath, 'app.asar.unpacked');
  if (process.env.NODE_ENV === 'development' && process.env.AGLIT_LOCAL_GUEST === '1') {
    const source = path.resolve(PACKAGE_DIR, '../../aglit-development-fleet-exclusions.json');
    const bytes = fs.readFileSync(source);
    if (bytes.length > 256 * 1024) throw new Error('Public development exclusions exceeded their bound');
    const value = JSON.parse(bytes);
    if (Object.keys(value).sort().join(',') !== 'kind,publicKeys' || value.kind !== 'aglit-fleet-public-key-exclusions-v1' ||
        !Array.isArray(value.publicKeys) || value.publicKeys.length < 1 || value.publicKeys.length > 100 ||
        value.publicKeys.some(key => typeof key !== 'string' || key.includes('PRIVATE KEY'))) throw new Error('Actual public exclusions required');
    fs.writeFileSync(path.join(resourcesPath, 'customer-fleet-public-keys.json'), bytes, { mode: 0o600 });
  }
  ensureDirectory(unpackedRoot);

  // Keep dev runtime paths in a packaged-like location so local dev mirrors prod lookups.
  const runtimeNodeModulesPath = fs.existsSync(ROOT_NODE_MODULES)
    ? ROOT_NODE_MODULES
    : path.join(PACKAGE_DIR, 'node_modules');
  const electronDistDir = resolveElectronDistDir({ packageDir: PACKAGE_DIR });

  const runtimeLinks = [
    [electronDistDir, path.join(unpackedRoot, 'dist-electron')],
    [runtimeNodeModulesPath, path.join(unpackedRoot, 'node_modules')],
  ];

  const resourceLinks = [
    [
      path.join(PACKAGE_DIR, 'resources', 'python-standalone'),
      path.join(resourcesPath, 'python-standalone'),
    ],
    [path.join(PACKAGE_DIR, 'resources', 'python-venvs'), path.join(resourcesPath, 'python-venvs')],
    [path.join(PACKAGE_DIR, 'resources', 'assets'), path.join(resourcesPath, 'assets')],
    [
      path.join(PACKAGE_DIR, 'resources', 'audio-runtime'),
      path.join(resourcesPath, 'audio-runtime'),
    ],
  ];

  for (const [targetPath, linkPath] of [...runtimeLinks, ...resourceLinks]) {
    if (!fs.existsSync(targetPath)) {
      continue;
    }
    replaceWithSymlink(targetPath, linkPath);
  }

  const entryPackageJsonPath = path.join(appDir, 'package.json');
  // Electron loads Resources/app even when an entry is passed on argv. Resolve
  // that explicit entry here so the supervisor and its immutable candidates do
  // not all fall through to the shared main.js symlink.
  fs.writeFileSync(path.join(appDir, 'dev-entry.cjs'), developmentEntryBytes(), 'utf8');
  const entryPackageJson = {
    name: 'aglit-ai-dev-electron-entry',
    private: true,
    main: './dev-entry.cjs',
  };
  fs.writeFileSync(entryPackageJsonPath, JSON.stringify(entryPackageJson, null, 2), 'utf8');
}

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

function safePlistText(value) {
  // Avoid breaking the plist if the app name contains special characters.
  return String(value || '')
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[<>]/g, '')
    .trim();
}

function ensureUrlSchemeRegistration(infoPlistPath, { appName, scheme }) {
  const plistBuddy = '/usr/libexec/PlistBuddy';
  if (!fs.existsSync(plistBuddy)) {
    return;
  }

  const safeName = safePlistText(appName);
  const safeScheme = String(scheme || '')
    .trim()
    .replace(/[<>\s]/g, '');
  if (!safeScheme) {
    return;
  }

  const run = command => {
    execFileSync(plistBuddy, ['-c', command, infoPlistPath], { stdio: 'ignore' });
  };

  try {
    run('Delete :CFBundleURLTypes');
  } catch {
    // Ignore if it didn't exist.
  }

  // Re-create CFBundleURLTypes deterministically.
  run('Add :CFBundleURLTypes array');
  run('Add :CFBundleURLTypes:0 dict');
  run('Add :CFBundleURLTypes:0:CFBundleTypeRole string Editor');
  run(`Add :CFBundleURLTypes:0:CFBundleURLName string ${safeName}`);
  run('Add :CFBundleURLTypes:0:CFBundleURLSchemes array');
  run(`Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${safeScheme}`);
}

function updateDevInfoPlist({ infoPlistPath, appName, bundleId, appScheme: requestedScheme }) {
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
  // Without this key macOS Local Network privacy silently denies the app's
  // SSH connection to its mini computer on the private VM network.
  updatedPlist = setPlistString(updatedPlist, 'NSLocalNetworkUsageDescription', 'Aglit connects to your mini computer on this Mac.');

  if (updatedPlist !== originalPlist) {
    fs.writeFileSync(infoPlistPath, updatedPlist, 'utf8');
  }

  // Ensure the dev bundle advertises the URL scheme so LaunchServices can route deep links.
  const appScheme =
    requestedScheme || process.env.AGLIT_APP_SCHEME ||
    (bundleId && bundleId.includes('-dev') ? 'aglit-ai-dev' : 'aglit-ai');
  try {
    ensureUrlSchemeRegistration(infoPlistPath, { appName, scheme: appScheme });
  } catch {
    // Best-effort; failure here should not block local dev.
  }

  return { iconName };
}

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

  // Guard against partial copies/interrupted rebuilds that leave the bundle
  // present but non-runnable (dyld missing framework executable).
  const requiredPaths = [
    getMacExecutablePath(appName),
    path.join(
      getAppBundlePath(appName),
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Electron Framework'
    ),
    path.join(
      getAppBundlePath(appName),
      'Contents',
      'Frameworks',
      'Electron Framework.framework',
      'Versions',
      'A',
      'Electron Framework'
    ),
  ];
  for (const requiredPath of requiredPaths) {
    if (!fs.existsSync(requiredPath)) {
      return false;
    }
  }

  // If the Info.plist is invalid/corrupted, force a rebuild.
  try {
    execFileSync('/usr/bin/plutil', ['-lint', infoPlistPath], { stdio: 'ignore' });
  } catch {
    return false;
  }

  // If framework symlinks point outside the bundle (e.g. absolute links into node_modules),
  // Chromium's resource lookups can fail (notably icudtl.dat), which makes Electron crash.
  // This can happen if the Electron dist copy step doesn't preserve relative symlinks.
  try {
    const frameworkBase = path.join(
      getAppBundlePath(appName),
      'Contents',
      'Frameworks',
      'Electron Framework.framework'
    );
    const currentLink = path.join(frameworkBase, 'Versions', 'Current');
    const resourcesLink = path.join(frameworkBase, 'Resources');
    for (const linkPath of [currentLink, resourcesLink]) {
      if (!fs.lstatSync(linkPath).isSymbolicLink()) {
        continue;
      }
      const target = fs.readlinkSync(linkPath);
      if (target.startsWith('/')) {
        return false;
      }
    }
  } catch {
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

  if (process.env.AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER === '1') {
    require('./customer-development-electron.cjs').verifySignedContainer({
      app: getAppBundlePath(appName), workspace: path.resolve(PACKAGE_DIR, '../..'),
      compiledRuntime: path.relative(path.resolve(PACKAGE_DIR, '../..'), path.resolve(process.env.AGLIT_DEV_PREBUILT_ENTRY || '', '../../..')),
    });
    return { distPath: DEV_ELECTRON_DIST_DIR, updated: false };
  }
  const electronVersion = readElectronVersion();
  if (shouldReuseDist(electronVersion, appName, bundleId)) {
    // A supervisor restart must reuse the executable retained task processes
    // are using without rewriting its plist, resources, or signature.
    const liveExecutables = execFileSync('/bin/ps', ['-axo', 'comm='], {
      encoding: 'utf8',
      timeout: 5000,
    }).split('\n');
    if (
      liveExecutables.some(executable => executable.trim().startsWith(`${DEV_ELECTRON_DIST_DIR}/`))
    ) {
      return { distPath: DEV_ELECTRON_DIST_DIR, updated: false };
    }
    ensureFrameworkLayout(appName);
    ensureElectronCompatBundleAlias(appName);
    const infoPlistPath = path.join(getAppBundlePath(appName), 'Contents', 'Info.plist');
    if (fs.existsSync(infoPlistPath)) {
      updateDevInfoPlist({ infoPlistPath, appName, bundleId });
    }
    ensureDevRuntimeLayout(appName);
    signDevAppIfAvailable(appName, bundleId);
    return { distPath: DEV_ELECTRON_DIST_DIR, updated: false };
  }

  // Retained native sessions can still execute Node/helpers from this bundle.
  // Never replace the shared executable tree while any such process is alive.
  let runningExecutables;
  try {
    runningExecutables = execFileSync('/bin/ps', ['-axo', 'comm='], {
      encoding: 'utf8',
      timeout: 5000,
    }).split('\n');
  } catch (cause) {
    const error = new Error('Cannot verify development executable ownership before replacement', {
      cause,
    });
    error.code = 'AGLIT_DEV_DIST_IN_USE';
    throw error;
  }
  if (
    runningExecutables.some(executable => executable.trim().startsWith(`${DEV_ELECTRON_DIST_DIR}/`))
  ) {
    const error = new Error(
      'Development executable bundle is still used by a live runtime or native session'
    );
    error.code = 'AGLIT_DEV_DIST_IN_USE';
    throw error;
  }
  const electronDistDir = getElectronDistDir();
  ensureDirectory(path.dirname(DEV_ELECTRON_DIST_DIR));
  const tempDistDir = fs.mkdtempSync(`${DEV_ELECTRON_DIST_DIR}-tmp-`);
  // Use ditto for macOS bundle copies. Node's fs.cpSync has historically produced
  // absolute symlinks in some environments, which breaks framework resource lookup.
  // Build into a fresh temp directory first, then swap it into place so stale
  // framework contents cannot poison the next local Electron restart.
  try {
    execFileSync('/usr/bin/ditto', [electronDistDir, tempDistDir]);
  } catch (error) {
    fs.rmSync(tempDistDir, { recursive: true, force: true });
    ensureDirectory(tempDistDir);
    fs.cpSync(electronDistDir, tempDistDir, {
      recursive: true,
      dereference: false,
      force: true,
      errorOnExist: false,
    });
  }
  replaceDirectory(tempDistDir, DEV_ELECTRON_DIST_DIR);

  const electronAppPath = path.join(DEV_ELECTRON_DIST_DIR, 'Electron.app');
  const appBundlePath = getAppBundlePath(appName);
  if (fs.existsSync(electronAppPath) && electronAppPath !== appBundlePath) {
    fs.rmSync(appBundlePath, { recursive: true, force: true });
    fs.renameSync(electronAppPath, appBundlePath);
  }

  ensureFrameworkLayout(appName);
  ensureElectronCompatBundleAlias(appName);

  const infoPlistPath = path.join(appBundlePath, 'Contents', 'Info.plist');
  const { iconName } = updateDevInfoPlist({ infoPlistPath, appName, bundleId });

  const iconTargetPath = path.join(appBundlePath, 'Contents', 'Resources', iconName);
  if (fs.existsSync(DEFAULT_ICON_SOURCE)) {
    try {
      ensureDirectory(path.dirname(iconTargetPath));
      fs.copyFileSync(DEFAULT_ICON_SOURCE, iconTargetPath);
    } catch (error) {
      console.warn(
        `⚠️ Failed to copy dev Electron icon from ${DEFAULT_ICON_SOURCE} to ${iconTargetPath}: ${error?.message ?? error}`
      );
    }
  }
  ensureDevRuntimeLayout(appName);
  signDevAppIfAvailable(appName, bundleId);
  fs.writeFileSync(VERSION_MARKER, `${electronVersion}\n`, 'utf8');

  return { distPath: DEV_ELECTRON_DIST_DIR, updated: true };
};

module.exports = { prepareDevElectronDist, developmentEntryBytes, updateDevInfoPlist };

if (require.main === module) {
  const appName = process.env.AGLIT_DEV_ELECTRON_NAME || 'Aglit AI (Dev)';
  const bundleId = process.env.AGLIT_DEV_BUNDLE_ID || 'ai.aglit-dev.desktop';
  const result = prepareDevElectronDist({ appName, bundleId });
  if (process.argv.includes('--print-path') && result.distPath) {
    console.log(result.distPath);
  }
}
