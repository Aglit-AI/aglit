#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);
const write = args.has('--write');

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'dist-dev',
  'dist-electron',
  'dist-dev-electron',
  'build',
  'coverage',
  'generated',
  '.cache',
  '.expo',
  '.next',
  '.wrangler',
  'release',
  'ios',
  'android',
]);

const IGNORED_FILE_SUFFIXES = [
  // This package emits native NodeNext ESM; relative imports must retain .js.
  path.join('packages', 'model-proxy-service', 'src', 'server.ts'),
  path.join('packages', 'model-proxy-service', 'scripts', 'glm-fallback.test.ts'),
  path.join('packages', 'model-proxy-service', 'scripts', 'smoke.ts'),
  path.join('packages', 'model-proxy-service', 'scripts', 'provider-fallback.test.ts'),
  path.join('packages', 'public-api', 'scripts', 'smoke-model-proxy.ts'),
];

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const FROM_RE = /(from\s*['"])(\.{1,2}\/[^'"]+?\.js)(['"])/g;
const DYNAMIC_IMPORT_RE = /(\bimport\s*\(\s*['"])(\.{1,2}\/[^'"]+?\.js)(['"]\s*\))/g;

const hasIgnoredSegment = targetPath =>
  targetPath.split(path.sep).some(segment => IGNORED_SEGMENTS.has(segment));

const nativeNodeConfigCache = new Map();
const usesNativeNodeResolution = directory => {
  if (nativeNodeConfigCache.has(directory)) return nativeNodeConfigCache.get(directory);
  const configPath = path.join(directory, 'tsconfig.json');
  let nativeNode = false;
  if (fs.existsSync(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const options = config.compilerOptions || {};
      nativeNode = [options.module, options.moduleResolution].some(value =>
        /^(nodenext|node16)$/i.test(String(value))
      );
    } catch {
      // Configurations this source normalizer cannot read retain the existing policy.
    }
  } else if (directory !== repoRoot && directory.startsWith(repoRoot + path.sep)) {
    nativeNode = usesNativeNodeResolution(path.dirname(directory));
  }
  nativeNodeConfigCache.set(directory, nativeNode);
  return nativeNode;
};

const isSourceFile = filePath => {
  // Native Node ESM resolves emitted .js files, even when their authored source is .ts.
  if (usesNativeNodeResolution(path.dirname(filePath))) return false;
  const relativePath = path.relative(repoRoot, filePath);
  if (IGNORED_FILE_SUFFIXES.some(suffix => relativePath === suffix)) {
    return false;
  }
  if (filePath.endsWith('.d.ts')) {
    return false;
  }
  return SOURCE_EXTENSIONS.some(extension => filePath.endsWith(extension));
};

const resolveExtensionlessTarget = (filePath, specifierWithoutJs) => {
  const absoluteBase = path.resolve(path.dirname(filePath), specifierWithoutJs);
  if (fs.existsSync(`${absoluteBase}.js`)) {
    return null;
  }

  for (const extension of SOURCE_EXTENSIONS) {
    if (fs.existsSync(`${absoluteBase}${extension}`)) {
      return specifierWithoutJs;
    }
  }

  if (fs.existsSync(absoluteBase) && fs.statSync(absoluteBase).isDirectory()) {
    if (fs.existsSync(path.join(absoluteBase, 'index.js'))) {
      return null;
    }
    for (const extension of SOURCE_EXTENSIONS) {
      if (fs.existsSync(path.join(absoluteBase, `index${extension}`))) {
        return specifierWithoutJs;
      }
    }
  }

  return null;
};

const rewriteFile = filePath => {
  let original;
  try {
    original = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return false;
    }
    throw error;
  }
  let changed = false;

  const rewrite = (_match, prefix, specifier, suffix) => {
    const nextSpecifier = resolveExtensionlessTarget(filePath, specifier.slice(0, -3));
    if (!nextSpecifier) {
      return `${prefix}${specifier}${suffix}`;
    }
    changed = true;
    return `${prefix}${nextSpecifier}${suffix}`;
  };

  const updated = original.replace(FROM_RE, rewrite).replace(DYNAMIC_IMPORT_RE, rewrite);

  if (changed && write) {
    fs.writeFileSync(filePath, updated, 'utf8');
  }

  return changed;
};

const walk = currentPath => {
  if (hasIgnoredSegment(path.relative(repoRoot, currentPath))) {
    return [];
  }

  let stat;
  try {
    stat = fs.statSync(currentPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return [];
    }
    throw error;
  }
  if (stat.isFile()) {
    return isSourceFile(currentPath) ? [currentPath] : [];
  }

  const results = [];
  let entries;
  try {
    entries = fs.readdirSync(currentPath);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      return [];
    }
    throw error;
  }
  for (const entry of entries) {
    results.push(...walk(path.join(currentPath, entry)));
  }
  return results;
};

const explicitRoots = rawArgs
  .filter(arg => !arg.startsWith('--'))
  .map(arg => path.resolve(repoRoot, arg));
const roots = explicitRoots.length > 0 ? explicitRoots : [path.join(repoRoot, 'packages')];
const candidateFiles = roots.flatMap(root => (fs.existsSync(root) ? walk(root) : []));
const changedFiles = [];

for (const filePath of candidateFiles) {
  if (rewriteFile(filePath)) {
    changedFiles.push(path.relative(repoRoot, filePath));
  }
}

if (!write && changedFiles.length > 0) {
  console.error('Found authored source files with dead relative .js imports.');
  console.error('Run: node scripts/source/normalize-relative-source-imports.js --write');
  for (const filePath of changedFiles) {
    console.error(`- ${filePath}`);
  }
  process.exit(1);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      mode: write ? 'write' : 'check',
      changedFiles: changedFiles.length,
    },
    null,
    2
  )
);
