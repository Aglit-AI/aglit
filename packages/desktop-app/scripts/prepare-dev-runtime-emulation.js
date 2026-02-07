const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectProviderRuntimeDependencyClosure } = require('./utils/provider-runtime-deps');

const PACKAGE_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(PACKAGE_DIR, '..', '..');
const ROOT_NODE_MODULES = path.join(REPO_ROOT, 'node_modules');
const DIST_ELECTRON_DIR = path.join(PACKAGE_DIR, 'dist-electron');
const RUNTIME_LAYOUT_VERSION = 2;

function getDefaultBaseDirectory() {
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'Aglit AI (Dev)', 'runtime-emulation');
  }
  return path.join(os.tmpdir(), 'aglit-ai-dev-runtime-emulation');
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function getDesktopAppVersion() {
  const packageJson = readJson(path.join(PACKAGE_DIR, 'package.json'));
  if (
    !packageJson ||
    typeof packageJson.version !== 'string' ||
    packageJson.version.trim().length === 0
  ) {
    throw new Error(
      `Unable to resolve desktop-app package version from ${PACKAGE_DIR}\\package.json`
    );
  }
  return packageJson.version.trim();
}

function getPackageVersion(nodeModulesRoot, packageName) {
  const packageJsonPath = path.join(nodeModulesRoot, ...packageName.split('/'), 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    return null;
  }
  try {
    const json = readJson(packageJsonPath);
    return typeof json.version === 'string' ? json.version : null;
  } catch {
    return null;
  }
}

function buildFingerprint({ providerPackages, distMainPath }) {
  const distStat = fs.existsSync(distMainPath) ? fs.statSync(distMainPath) : null;
  const venvManifestPath = path.join(
    PACKAGE_DIR,
    'resources',
    'python-venvs',
    process.platform,
    'manifest.json'
  );
  const venvManifestStat = fs.existsSync(venvManifestPath) ? fs.statSync(venvManifestPath) : null;
  const providerVersions = providerPackages.map(packageName => ({
    packageName,
    version: getPackageVersion(ROOT_NODE_MODULES, packageName),
  }));

  return JSON.stringify(
    {
      runtimeLayoutVersion: RUNTIME_LAYOUT_VERSION,
      platform: process.platform,
      arch: process.arch,
      distMainMtimeMs: distStat ? Math.floor(distStat.mtimeMs) : 0,
      venvManifestMtimeMs: venvManifestStat ? Math.floor(venvManifestStat.mtimeMs) : 0,
      providerVersions,
    },
    null,
    2
  );
}

function ensureRuntimeSourceReady() {
  if (!fs.existsSync(DIST_ELECTRON_DIR)) {
    throw new Error(
      `dist-electron not found at ${DIST_ELECTRON_DIR}. Run pnpm --filter @aglit-ai/desktop-app run build:electron first.`
    );
  }
}

function copyPackageIntoRuntime({ packageName, runtimeNodeModulesRoot }) {
  const sourcePath = path.join(ROOT_NODE_MODULES, ...packageName.split('/'));
  const destinationPath = path.join(runtimeNodeModulesRoot, ...packageName.split('/'));
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Missing package in root node_modules: ${packageName} (${sourcePath})`);
  }
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.cpSync(sourcePath, destinationPath, {
    recursive: true,
    dereference: true,
    force: true,
    errorOnExist: false,
  });
}

function linkOrCopyDirectory(sourcePath, destinationPath) {
  if (!fs.existsSync(sourcePath)) {
    return false;
  }
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.rmSync(destinationPath, { recursive: true, force: true });

  try {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(sourcePath, destinationPath, linkType);
    return true;
  } catch {
    fs.cpSync(sourcePath, destinationPath, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });
    return true;
  }
}

function preparePackagedLikeResources(runtimeContainerDir) {
  const runtimeResourcesRoot = path.join(runtimeContainerDir, 'resources');
  fs.mkdirSync(runtimeResourcesRoot, { recursive: true });

  const linkedDirs = [
    ['python-standalone', path.join(PACKAGE_DIR, 'resources', 'python-standalone')],
    ['sparkle-cli', path.join(PACKAGE_DIR, 'resources', 'sparkle-cli')],
    ['assets', path.join(PACKAGE_DIR, 'resources', 'assets')],
    ['vision', path.join(PACKAGE_DIR, 'resources', 'vision')],
  ];

  for (const [dirName, sourcePath] of linkedDirs) {
    const destinationPath = path.join(runtimeResourcesRoot, dirName);
    linkOrCopyDirectory(sourcePath, destinationPath);
  }

  // Emulate packaged runtime: only manifest is present under resources/python-venvs.
  const sourceManifestPath = path.join(
    PACKAGE_DIR,
    'resources',
    'python-venvs',
    process.platform,
    'manifest.json'
  );
  const destinationManifestPath = path.join(
    runtimeResourcesRoot,
    'python-venvs',
    process.platform,
    'manifest.json'
  );
  fs.rmSync(path.join(runtimeResourcesRoot, 'python-venvs'), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destinationManifestPath), { recursive: true });
  if (!fs.existsSync(sourceManifestPath)) {
    throw new Error(`Missing runtime venv manifest: ${sourceManifestPath}`);
  }
  fs.copyFileSync(sourceManifestPath, destinationManifestPath);

  return runtimeResourcesRoot;
}

function prepareDevRuntimeEmulationRoot(options = {}) {
  const force = options.force === true;
  const baseDir = path.resolve(
    options.baseDir ||
      process.env.AGLIT_DEV_RUNTIME_ROOT_BASE ||
      process.env.AGLIT_RUNTIME_ROOT_BASE ||
      getDefaultBaseDirectory()
  );
  const pointerPath = path.join(baseDir, 'current-runtime.txt');
  const desktopAppVersion = getDesktopAppVersion();
  const runtimeId = `runtime-v${desktopAppVersion}-${process.platform}-${process.arch}`;

  ensureRuntimeSourceReady();

  const providerClosure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: ROOT_NODE_MODULES,
  });
  if (providerClosure.missing.length > 0) {
    throw new Error(
      `Provider runtime dependency closure incomplete in root node_modules:\n${providerClosure.missing.join('\n')}`
    );
  }

  const distMainPath = path.join(DIST_ELECTRON_DIR, 'desktop-app', 'electron', 'main.js');
  const fingerprint = buildFingerprint({
    providerPackages: providerClosure.packages,
    distMainPath,
  });
  const runtimeContainerDir = path.join(baseDir, runtimeId);
  const runtimeRoot = path.join(runtimeContainerDir, 'app.asar.unpacked');
  const runtimeResourcesRoot = path.join(runtimeContainerDir, 'resources');
  const runtimeNodeModulesRoot = path.join(runtimeRoot, 'node_modules');
  const markerPath = path.join(runtimeContainerDir, '.runtime-fingerprint.json');

  if (
    !force &&
    fs.existsSync(runtimeRoot) &&
    fs.existsSync(runtimeResourcesRoot) &&
    fs.existsSync(markerPath)
  ) {
    const existingFingerprint = fs.readFileSync(markerPath, 'utf8');
    if (existingFingerprint === fingerprint) {
      fs.mkdirSync(baseDir, { recursive: true });
      fs.writeFileSync(pointerPath, `${runtimeRoot}\n`, 'utf8');
      return {
        runtimeRoot,
        resourcesRoot: runtimeResourcesRoot,
        reused: true,
        packageCount: providerClosure.packages.length,
      };
    }
  }

  if (fs.existsSync(runtimeContainerDir)) {
    fs.rmSync(runtimeContainerDir, { recursive: true, force: true });
  }

  fs.mkdirSync(runtimeRoot, { recursive: true });

  const distElectronTarget = path.join(runtimeRoot, 'dist-electron');
  fs.cpSync(DIST_ELECTRON_DIR, distElectronTarget, {
    recursive: true,
    dereference: true,
    force: true,
    errorOnExist: false,
  });

  for (const packageName of providerClosure.packages) {
    copyPackageIntoRuntime({
      packageName,
      runtimeNodeModulesRoot,
    });
  }

  preparePackagedLikeResources(runtimeContainerDir);

  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(markerPath, fingerprint, 'utf8');
  fs.writeFileSync(pointerPath, `${runtimeRoot}\n`, 'utf8');

  return {
    runtimeRoot,
    resourcesRoot: runtimeResourcesRoot,
    reused: false,
    packageCount: providerClosure.packages.length,
  };
}

module.exports = {
  prepareDevRuntimeEmulationRoot,
};

if (require.main === module) {
  const force = process.argv.includes('--force');
  const printPathOnly = process.argv.includes('--print-path');
  try {
    const result = prepareDevRuntimeEmulationRoot({ force });
    if (printPathOnly) {
      console.log(result.runtimeRoot);
    } else {
      console.log(
        `[prepare-dev-runtime-emulation] ${result.reused ? 'Reused' : 'Prepared'} ${result.runtimeRoot} (${result.packageCount} packages)`
      );
    }
  } catch (error) {
    console.error(`[prepare-dev-runtime-emulation] ${error.message}`);
    process.exit(1);
  }
}
