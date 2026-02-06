const fs = require('fs');
const path = require('path');

const DEFAULT_PROVIDER_ENTRY_PACKAGES = [
  '@anthropic-ai/claude-code',
  '@openai/codex',
  '@qwen-code/qwen-code',
  '@google/gemini-cli',
  '@google/gemini-cli-core',
];

function packageNameToSegments(packageName) {
  return packageName.split('/');
}

function getPackageDir(nodeModulesRoot, packageName) {
  return path.join(nodeModulesRoot, ...packageNameToSegments(packageName));
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function getPackageJsonPath(packageDir) {
  return path.join(packageDir, 'package.json');
}

function collectRuntimeDependencyNames(packageJson) {
  const names = new Set();

  const addKeys = obj => {
    if (!obj || typeof obj !== 'object') {
      return;
    }
    for (const key of Object.keys(obj)) {
      names.add(key);
    }
  };

  addKeys(packageJson.dependencies);

  if (packageJson.peerDependencies && typeof packageJson.peerDependencies === 'object') {
    const peerMeta =
      packageJson.peerDependenciesMeta && typeof packageJson.peerDependenciesMeta === 'object'
        ? packageJson.peerDependenciesMeta
        : {};
    for (const depName of Object.keys(packageJson.peerDependencies)) {
      const peerInfo = peerMeta[depName];
      const isOptionalPeer = peerInfo && typeof peerInfo === 'object' && peerInfo.optional === true;
      if (!isOptionalPeer) {
        names.add(depName);
      }
    }
  }

  if (Array.isArray(packageJson.bundleDependencies)) {
    for (const depName of packageJson.bundleDependencies) {
      if (typeof depName === 'string' && depName.trim().length > 0) {
        names.add(depName.trim());
      }
    }
  }

  return Array.from(names);
}

function resolveInstalledPackageDir({ fromDir, packageName }) {
  const segments = packageNameToSegments(packageName);
  let current = path.resolve(fromDir);

  while (true) {
    const candidateDir = path.join(current, 'node_modules', ...segments);
    if (fs.existsSync(getPackageJsonPath(candidateDir))) {
      return candidateDir;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
}

function collectProviderRuntimeDependencyClosure({
  nodeModulesRoot,
  entryPackages = DEFAULT_PROVIDER_ENTRY_PACKAGES,
}) {
  const queue = [];
  const visitedDirs = new Set();
  const packageNames = new Set();
  const missing = [];

  for (const entryPackage of entryPackages) {
    const entryDir = getPackageDir(nodeModulesRoot, entryPackage);
    if (!fs.existsSync(getPackageJsonPath(entryDir))) {
      missing.push(entryPackage);
      continue;
    }
    packageNames.add(entryPackage);
    queue.push({ packageDir: entryDir, requestedName: entryPackage });
  }

  while (queue.length > 0) {
    const { packageDir, requestedName } = queue.shift();
    const canonicalDir = fs.realpathSync.native(packageDir);
    if (visitedDirs.has(canonicalDir)) {
      if (requestedName) {
        packageNames.add(requestedName);
      }
      continue;
    }
    visitedDirs.add(canonicalDir);
    if (requestedName) {
      packageNames.add(requestedName);
    }

    const packageJsonPath = getPackageJsonPath(canonicalDir);
    if (!fs.existsSync(packageJsonPath)) {
      continue;
    }

    let packageJson;
    try {
      packageJson = readJsonFile(packageJsonPath);
    } catch {
      continue;
    }

    const currentPackageName =
      typeof packageJson.name === 'string' && packageJson.name.trim().length > 0
        ? packageJson.name
        : path.basename(canonicalDir);
    packageNames.add(currentPackageName);

    const deps = collectRuntimeDependencyNames(packageJson);
    for (const depName of deps) {
      const resolvedDepDir = resolveInstalledPackageDir({
        fromDir: canonicalDir,
        packageName: depName,
      });
      if (!resolvedDepDir) {
        missing.push(depName);
        continue;
      }
      packageNames.add(depName);
      queue.push({ packageDir: resolvedDepDir, requestedName: depName });
    }
  }

  return {
    packages: Array.from(packageNames).sort(),
    missing: Array.from(new Set(missing)).sort(),
  };
}

module.exports = {
  DEFAULT_PROVIDER_ENTRY_PACKAGES,
  collectProviderRuntimeDependencyClosure,
};
