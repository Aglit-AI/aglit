const fs = require('fs');
const os = require('os');
const path = require('path');
const { collectProviderRuntimeDependencyClosure } = require('./utils/provider-runtime-deps');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');

const PACKAGE_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(PACKAGE_DIR, '..', '..');
const ROOT_NODE_MODULES = path.join(REPO_ROOT, 'node_modules');
const DIST_ELECTRON_DIR = resolveElectronDistDir({ packageDir: PACKAGE_DIR });
// Bump to invalidate cached dev runtime roots when the assembly logic changes.
const RUNTIME_LAYOUT_VERSION = 9;
const WORKSPACE_RUNTIME_PACKAGES = ['@aglit-ai/types', '@aglit-ai/runtime-api'];

function getDefaultBaseDirectory() {
  // Keep dev runtime emulation in a stable project-local cache path.
  // On Windows, `%LOCALAPPDATA%/Aglit AI (Dev)/runtime-emulation` can become locked
  // by stale runtime processes and fail with EPERM during dev restarts.
  // Using a workspace-local cache keeps the runtime writable and isolated per checkout.
  return path.join(PACKAGE_DIR, '.cache', 'runtime-emulation');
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

function getPackageVersionAtPath(packageDir) {
  const packageJsonPath = path.join(packageDir, 'package.json');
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

function resolveWorkspacePackageDir(packageName) {
  const packageSegments = packageName.split('/');
  const candidates = [path.join(PACKAGE_DIR, 'node_modules', ...packageSegments)];

  if (packageName.startsWith('@aglit-ai/')) {
    const packageLeaf = packageSegments[1];
    if (packageLeaf) {
      candidates.push(path.join(REPO_ROOT, 'packages', packageLeaf));
    }
  }

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    try {
      const resolvedCandidate = fs.realpathSync.native(candidate);
      if (fs.existsSync(path.join(resolvedCandidate, 'package.json'))) {
        return resolvedCandidate;
      }
    } catch {
      if (fs.existsSync(path.join(candidate, 'package.json'))) {
        return candidate;
      }
    }
  }

  return null;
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
  const workspacePackageVersions = WORKSPACE_RUNTIME_PACKAGES.map(packageName => {
    const packageDir = resolveWorkspacePackageDir(packageName);
    return {
      packageName,
      version: packageDir ? getPackageVersionAtPath(packageDir) : null,
    };
  });

  return JSON.stringify(
    {
      runtimeLayoutVersion: RUNTIME_LAYOUT_VERSION,
      platform: process.platform,
      arch: process.arch,
      distMainMtimeMs: distStat ? Math.floor(distStat.mtimeMs) : 0,
      venvManifestMtimeMs: venvManifestStat ? Math.floor(venvManifestStat.mtimeMs) : 0,
      providerVersions,
      workspacePackageVersions,
    },
    null,
    2
  );
}

function ensureRuntimeSourceReady() {
  if (!fs.existsSync(DIST_ELECTRON_DIR)) {
    throw new Error(
      `Electron dist directory not found at ${DIST_ELECTRON_DIR}. Run pnpm --filter @aglit-ai/desktop-app run build:electron first.`
    );
  }

  const runtimeNodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  const requiredPaths = [
    path.join(DIST_ELECTRON_DIR, 'desktop-app', 'electron', 'main.js'),
    path.join(DIST_ELECTRON_DIR, 'runtime', runtimeNodeName),
  ];
  const missing = requiredPaths.filter(requiredPath => !fs.existsSync(requiredPath));
  if (missing.length > 0) {
    throw new Error(
      `Electron dist is incomplete (missing required runtime markers):\n${missing.join('\n')}\nRun pnpm --filter @aglit-ai/desktop-app run build:electron first.`
    );
  }
  const standalone = path.join(DIST_ELECTRON_DIR, 'desktop-app', 'standalone');
  if (!['mcp-stdio-server.js', 'mcp-stdio-server.bundle.js'].every(file =>
    fs.existsSync(path.join(standalone, file)))) {
    require('node:child_process').execFileSync(process.execPath,
      [path.join(PACKAGE_DIR, 'scripts', 'build-mcp-stdio-server.js')],
      { cwd: PACKAGE_DIR, env: { ...process.env, NODE_ENV: 'development', AGLIT_ELECTRON_DIST_DIR: DIST_ELECTRON_DIR },
        stdio: 'inherit', timeout: 120000 });
  }

}

function hasRuntimeMarkers(runtimeRoot) {
  const runtimeNodeName = process.platform === 'win32' ? 'node.exe' : 'node';
  return (
    fs.existsSync(path.join(runtimeRoot, 'dist-electron')) &&
    fs.existsSync(path.join(runtimeRoot, 'node_modules')) &&
    fs.existsSync(path.join(runtimeRoot, 'dist-electron', 'runtime', runtimeNodeName))
  );
}

function shouldCopyPackageEntry(packageRoot, entryPath) {
  const rel = path.relative(packageRoot, entryPath);
  if (!rel || rel === '.') {
    return true;
  }

  // pnpm creates per-package node_modules trees composed mostly of symlinks.
  // If we dereference+copy them, we duplicate huge dependency graphs and can hit
  // collisions like EEXIST on nested `node_modules/.bin` during runtime assembly.
  // Top-level deps are copied separately via the provider closure.
  const parts = rel.split(path.sep);
  if (!parts.includes('node_modules')) {
    return true;
  }

  // Some packages rely on pnpm's nested dependency layout for correct ESM/CJS resolution.
  // These nested trees are small (<2MB) so it's safe to include them in the dev runtime.
  const normalizedRoot = packageRoot.replaceAll(path.sep, '/');
  const allowNestedNodeModules = [
    // npm-run-path@6 relies on unicorn-magic exports (e.g. traversePathUp) that are
    // satisfied via its own nested dependency under pnpm. If we strip nested
    // node_modules, provider processes can crash at startup under the bundled Node runtime.
    '/node_modules/npm-run-path',
    '/node_modules/@joshua.litt/get-ripgrep',
  ];
  return allowNestedNodeModules.some(suffix => normalizedRoot.endsWith(suffix));
}

function copyPackageIntoRuntime({ packageName, runtimeNodeModulesRoot }) {
  const sourcePath = path.join(ROOT_NODE_MODULES, ...packageName.split('/'));
  const destinationPath = path.join(runtimeNodeModulesRoot, ...packageName.split('/'));
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Missing package in root node_modules: ${packageName} (${sourcePath})`);
  }
  if (process.env.AGLIT_DEV_RUNTIME_COPY_NODE_MODULES !== '1') {
    if (linkDirectoryOnly(sourcePath, destinationPath)) {
      return;
    }
  }
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.rmSync(destinationPath, { recursive: true, force: true });
  try {
    fs.cpSync(sourcePath, destinationPath, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });
    return;
  } catch (error) {
    // Some provider packages include optional/broken symlinks under vendor trees.
    // Others can trip pnpm nested node_modules/.bin collisions when dereferenced.
    // Retry without dereferencing so symlinks are preserved instead of failing the whole runtime assembly.
    const canRetryWithoutDereference = error?.code === 'ENOENT' || error?.code === 'EEXIST';
    if (!canRetryWithoutDereference) {
      throw error;
    }
  }

  fs.rmSync(destinationPath, { recursive: true, force: true });
  fs.cpSync(sourcePath, destinationPath, {
    recursive: true,
    dereference: false,
    force: true,
    errorOnExist: false,
  });
}

function copyWorkspacePackageIntoRuntime({ packageName, runtimeNodeModulesRoot }) {
  const sourcePath = resolveWorkspacePackageDir(packageName);
  const destinationPath = path.join(runtimeNodeModulesRoot, ...packageName.split('/'));
  if (!sourcePath) {
    throw new Error(`Missing workspace package for runtime emulation: ${packageName}`);
  }
  if (process.env.AGLIT_DEV_RUNTIME_COPY_NODE_MODULES !== '1') {
    if (linkDirectoryOnly(sourcePath, destinationPath)) {
      return;
    }
  }
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.rmSync(destinationPath, { recursive: true, force: true });
  try {
    fs.cpSync(sourcePath, destinationPath, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
      filter: entryPath => shouldCopyPackageEntry(sourcePath, entryPath),
    });
    return;
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      throw error;
    }
  }

  fs.rmSync(destinationPath, { recursive: true, force: true });
  fs.cpSync(sourcePath, destinationPath, {
    recursive: true,
    dereference: false,
    force: true,
    errorOnExist: false,
    filter: entryPath => shouldCopyPackageEntry(sourcePath, entryPath),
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

function linkDirectoryOnly(sourcePath, destinationPath) {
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
    return false;
  }
}

function preparePackagedLikeResources(runtimeContainerDir) {
  const runtimeResourcesRoot = path.join(runtimeContainerDir, 'resources');
  fs.mkdirSync(runtimeResourcesRoot, { recursive: true });

  const linkedDirs = [
    ['python-standalone', path.join(PACKAGE_DIR, 'resources', 'python-standalone')],
    ['assets', path.join(PACKAGE_DIR, 'resources', 'assets')],
    ['audio-runtime', path.join(PACKAGE_DIR, 'resources', 'audio-runtime')],
  ];

  for (const [dirName, sourcePath] of linkedDirs) {
    const destinationPath = path.join(runtimeResourcesRoot, dirName);
    linkOrCopyDirectory(sourcePath, destinationPath);
  }

  // Local dev should work even when the current version isn't published to GitHub Releases yet.
  // Prefer linking local venv archives into the emulated resources
  // root, and fall back to manifest-only when symlinks aren't available (common on Windows).
  const includeArchives = process.env.AGLIT_DEV_RUNTIME_INCLUDE_VENV_ARCHIVES !== '0';
  const venvSourceRoot = path.join(PACKAGE_DIR, 'resources', 'python-venvs');
  const venvDestRoot = path.join(runtimeResourcesRoot, 'python-venvs');

  let venvsLinked = false;
  if (includeArchives) {
    venvsLinked = linkDirectoryOnly(venvSourceRoot, venvDestRoot);
  }

  if (!venvsLinked) {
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
      if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_DESKTOP_VM !== '1') {
        throw new Error(`Missing runtime venv manifest: ${sourceManifestPath}`);
      }
      console.warn('[dev] No bundled Python venv manifest; packaged Python environments are unavailable in this Dev session.');
    } else {
      fs.copyFileSync(sourceManifestPath, destinationManifestPath);
    }
  }

  return runtimeResourcesRoot;
}

function prepareDevRuntimeEmulationRoot(options = {}) {
  const force = options.force === true;
  const signedResourcesRoot = options.signedResourcesRoot;
  const verbose = options.verbose === true || process.env.AGLIT_DEV_RUNTIME_PREP_VERBOSE === '1';
  const logPhase = message => {
    if (verbose) {
      console.log(`[prepare-dev-runtime-emulation] ${message}`);
    }
  };
  const baseDir = path.resolve(
    options.baseDir ||
      process.env.AGLIT_DEV_RUNTIME_ROOT_BASE ||
      process.env.AGLIT_RUNTIME_ROOT_BASE ||
      getDefaultBaseDirectory()
  );
  const pointerPath = path.join(baseDir, 'current-runtime.txt');
  const desktopAppVersion = getDesktopAppVersion();
  const resourceMode = signedResourcesRoot ? '-signed-resources' : '';
  let runtimeId = `runtime-v${desktopAppVersion}-${process.platform}-${process.arch}-layout${RUNTIME_LAYOUT_VERSION}${resourceMode}`;

  logPhase('validating source markers');
  ensureRuntimeSourceReady();

  logPhase('collecting provider dependency closure');
  const providerClosure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: ROOT_NODE_MODULES,
  });
  const toleratedMissingProviderDeps = new Set(['is-stream']);
  const nonToleratedMissingDeps = providerClosure.missing.filter(
    depName => !toleratedMissingProviderDeps.has(depName)
  );
  if (nonToleratedMissingDeps.length > 0) {
    throw new Error(
      `Provider runtime dependency closure incomplete in root node_modules:\n${nonToleratedMissingDeps.join('\n')}`
    );
  }
  const toleratedMissingDeps = providerClosure.missing.filter(depName =>
    toleratedMissingProviderDeps.has(depName)
  );
  if (toleratedMissingDeps.length > 0) {
    console.warn(
      `[prepare-dev-runtime-emulation] Ignoring tolerated missing provider deps: ${toleratedMissingDeps.join(', ')}`
    );
  }

  const distMainPath = path.join(DIST_ELECTRON_DIR, 'desktop-app', 'electron', 'main.js');
  logPhase('building fingerprint');
  const fingerprint = buildFingerprint({
    providerPackages: providerClosure.packages,
    distMainPath,
  });
  const resolveRuntimePaths = id => {
    const runtimeContainerDir = path.join(baseDir, id);
    const runtimeRoot = path.join(runtimeContainerDir, 'app.asar.unpacked');
    const runtimeResourcesRoot = path.join(runtimeContainerDir, 'resources');
    const runtimeNodeModulesRoot = path.join(runtimeRoot, 'node_modules');
    const markerPath = path.join(runtimeContainerDir, '.runtime-fingerprint.json');
    return {
      runtimeContainerDir,
      runtimeRoot,
      runtimeResourcesRoot,
      runtimeNodeModulesRoot,
      markerPath,
    };
  };

  let {
    runtimeContainerDir,
    runtimeRoot,
    runtimeResourcesRoot,
    runtimeNodeModulesRoot,
    markerPath,
  } = resolveRuntimePaths(runtimeId);

  if (
    !force &&
    fs.existsSync(runtimeRoot) &&
    fs.existsSync(signedResourcesRoot || runtimeResourcesRoot) &&
    fs.existsSync(markerPath) &&
    hasRuntimeMarkers(runtimeRoot)
  ) {
    const existingFingerprint = fs.readFileSync(markerPath, 'utf8');
    if (existingFingerprint === fingerprint) {
      fs.mkdirSync(baseDir, { recursive: true });
      fs.writeFileSync(pointerPath, `${runtimeRoot}\n`, 'utf8');
      return {
        runtimeRoot,
        resourcesRoot: signedResourcesRoot || runtimeResourcesRoot,
        reused: true,
        packageCount: providerClosure.resolved?.length || providerClosure.packages.length,
      };
    }
  }

  if (fs.existsSync(runtimeContainerDir)) {
    try {
      logPhase(`removing stale runtime container ${runtimeContainerDir}`);
      fs.rmSync(runtimeContainerDir, { recursive: true, force: true });
    } catch (error) {
      const canRecoverFromDeleteError =
        error?.code === 'EPERM' || error?.code === 'EBUSY' || error?.code === 'ENOTEMPTY';
      if (!canRecoverFromDeleteError) {
        throw error;
      }
      runtimeId = `${runtimeId}-recovery-${Date.now()}`;
      ({
        runtimeContainerDir,
        runtimeRoot,
        runtimeResourcesRoot,
        runtimeNodeModulesRoot,
        markerPath,
      } = resolveRuntimePaths(runtimeId));
      console.warn(
        `[prepare-dev-runtime-emulation] Runtime directory cleanup failed (${error?.code ?? 'unknown'}). Falling back to ${runtimeContainerDir}`
      );
    }
  }

  logPhase(`creating runtime root ${runtimeRoot}`);
  fs.mkdirSync(runtimeRoot, { recursive: true });

  const distElectronTarget = path.join(runtimeRoot, 'dist-electron');
  logPhase('linking Electron dist');
  if (!linkDirectoryOnly(DIST_ELECTRON_DIR, distElectronTarget)) {
    logPhase('symlink failed; copying Electron dist');
    fs.cpSync(DIST_ELECTRON_DIR, distElectronTarget, {
      recursive: true,
      dereference: true,
      force: true,
      errorOnExist: false,
    });
  }

  // Copy full provider runtime dependency closure. This intentionally includes nested node_modules
  // trees when present so the dev runtime behaves like the packaged app.
  logPhase(`copying provider packages (${providerClosure.packages.length})`);
  for (const packageName of providerClosure.packages) {
    logPhase(`copy provider package ${packageName}`);
    copyPackageIntoRuntime({
      packageName,
      runtimeNodeModulesRoot,
    });
  }

  logPhase(`copying workspace packages (${WORKSPACE_RUNTIME_PACKAGES.length})`);
  for (const packageName of WORKSPACE_RUNTIME_PACKAGES) {
    logPhase(`copy workspace package ${packageName}`);
    copyWorkspacePackageIntoRuntime({
      packageName,
      runtimeNodeModulesRoot,
    });
  }

  logPhase('preparing resources');
  if (!signedResourcesRoot) preparePackagedLikeResources(runtimeContainerDir);

  logPhase('writing markers');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(markerPath, fingerprint, 'utf8');
  fs.writeFileSync(pointerPath, `${runtimeRoot}\n`, 'utf8');

  return {
    runtimeRoot,
    resourcesRoot: signedResourcesRoot || runtimeResourcesRoot,
    reused: false,
    packageCount: providerClosure.packages.length + WORKSPACE_RUNTIME_PACKAGES.length,
  };
}

module.exports = {
  prepareDevRuntimeEmulationRoot,
};

if (require.main === module) {
  const force = process.argv.includes('--force');
  const verbose = process.argv.includes('--verbose');
  const printPathOnly = process.argv.includes('--print-path');
  try {
    const result = prepareDevRuntimeEmulationRoot({ force, verbose });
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
