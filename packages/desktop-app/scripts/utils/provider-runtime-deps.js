const fs = require('fs');
const path = require('path');

const DEFAULT_PROVIDER_ENTRY_PACKAGES = [
  '@anthropic-ai/claude-code',
  '@openai/codex',
  '@roamhq/wrtc',
  '@qwen-code/qwen-code',
  // Required at runtime for Anywhere Access tunnels and smoke checks.
  'cloudflared',
];

function normalizeTargetPlatform(platform) {
  if (platform === 'mac' || platform === 'macos' || platform === 'osx') {
    return 'darwin';
  }
  return platform;
}

function normalizeTargetArch(arch) {
  if (arch === 'aarch64') {
    return 'arm64';
  }
  if (arch === 'amd64') {
    return 'x64';
  }
  return arch;
}

function parsePlatformVariant(packageName) {
  const patterns = [
    { prefix: '@roamhq/wrtc-', parse: suffix => { const [platform, arch] = suffix.split('-'); return platform && arch ? { platform, arch } : null; } },
    {
      prefix: '@openai/codex-',
      parse: suffix => {
        const [platform, arch] = suffix.split('-');
        return platform && arch ? { platform, arch } : null;
      },
    },
    {
      prefix: '@github/copilot-',
      parse: suffix => {
        const [platform, arch] = suffix.split('-');
        return platform && arch ? { platform, arch } : null;
      },
    },
    {
      prefix: '@anthropic-ai/claude-code-',
      parse: suffix => {
        const [platform, arch] = suffix.split('-');
        return platform && arch ? { platform, arch } : null;
      },
    },
    {
      prefix: '@lydell/node-pty-',
      parse: suffix => {
        const [platform, arch] = suffix.split('-');
        return platform && arch ? { platform, arch } : null;
      },
    },
    {
      prefix: '@teddyzhu/clipboard-',
      parse: suffix => {
        const [platform, arch] = suffix.split('-');
        return platform && arch ? { platform, arch } : null;
      },
    },
  ];

  for (const pattern of patterns) {
    if (!packageName.startsWith(pattern.prefix)) {
      continue;
    }
    return pattern.parse(packageName.slice(pattern.prefix.length));
  }

  return null;
}

function isOptionalDependencyRelevantForTarget(depName, options = {}) {
  const targetPlatform = normalizeTargetPlatform(options.targetPlatform || process.platform);
  const targetArch = normalizeTargetArch(options.targetArch || process.arch);
  const variant = parsePlatformVariant(depName);

  if (!variant) {
    return true;
  }

  return (
    normalizeTargetPlatform(variant.platform) === targetPlatform &&
    normalizeTargetArch(variant.arch) === targetArch
  );
}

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
  targetPlatform = process.platform,
  targetArch = process.arch,
}) {
  const queue = [];
  const visitedDirs = new Set();
  const packageNames = new Set();
  // Map of the *requested* dependency name (package.json key) to the resolved directory.
  // This preserves npm alias installs like `"ink": "npm:@jrichman/ink@..."` where the
  // folder name (`node_modules/ink`) does not match package.json name (`@jrichman/ink`).
  const resolvedByRequestName = new Map();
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
    const alreadyVisited = visitedDirs.has(canonicalDir);
    if (!alreadyVisited) {
      visitedDirs.add(canonicalDir);
    }
    if (requestedName) packageNames.add(requestedName);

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

    if (requestedName && !resolvedByRequestName.has(requestedName)) {
      resolvedByRequestName.set(requestedName, {
        name: requestedName,
        actualName: currentPackageName,
        version: typeof packageJson.version === 'string' ? packageJson.version : null,
        packageDir: canonicalDir,
      });
    } else if (!requestedName && !resolvedByRequestName.has(currentPackageName)) {
      resolvedByRequestName.set(currentPackageName, {
        name: currentPackageName,
        actualName: currentPackageName,
        version: typeof packageJson.version === 'string' ? packageJson.version : null,
        packageDir: canonicalDir,
      });
    }

    if (alreadyVisited) {
      continue;
    }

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

    // Optional dependencies are runtime-relevant for some provider CLIs (e.g. Codex platform
    // packages). Include those that are installed on the current host; ignore missing ones.
    const optionalDeps =
      packageJson.optionalDependencies && typeof packageJson.optionalDependencies === 'object'
        ? Object.keys(packageJson.optionalDependencies)
        : [];
    for (const depName of optionalDeps) {
      if (
        !isOptionalDependencyRelevantForTarget(depName, {
          targetPlatform,
          targetArch,
        })
      ) {
        continue;
      }
      const resolvedDepDir = resolveInstalledPackageDir({
        fromDir: canonicalDir,
        packageName: depName,
      });
      if (!resolvedDepDir) {
        continue;
      }
      packageNames.add(depName);
      queue.push({ packageDir: resolvedDepDir, requestedName: depName });
    }
  }

  return {
    packages: Array.from(packageNames).sort(),
    resolved: Array.from(resolvedByRequestName.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    ),
    missing: Array.from(new Set(missing)).sort(),
  };
}

module.exports = {
  DEFAULT_PROVIDER_ENTRY_PACKAGES,
  collectProviderRuntimeDependencyClosure,
  isOptionalDependencyRelevantForTarget,
};
