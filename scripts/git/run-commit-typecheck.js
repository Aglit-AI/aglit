#!/usr/bin/env node

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const rootPackageJson = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')
);

const run = (command, args, label) => {
  console.log(`[pre-commit:typecheck] ${label}`);
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
  });
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1);
  }
};

const hasCorepack = () => {
  const result = spawnSync('corepack', ['--version'], {
    cwd: repoRoot,
    stdio: 'ignore',
    env: process.env,
  });
  return (result.status ?? 1) === 0;
};

const runPnpm = (args, label) => {
  if (hasCorepack()) {
    run('corepack', ['pnpm', ...args], label);
    return;
  }
  run('pnpm', args, label);
};

const readJson = filePath => {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
};

const getStagedFiles = () => {
  const output = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return output
    .split('\n')
    .map(file => file.trim())
    .filter(Boolean);
};

const stagedFiles = getStagedFiles();
if (stagedFiles.length === 0) {
  process.exit(0);
}

const fullRepoTriggerPatterns = [
  /^package\.json$/,
  /^pnpm-lock\.yaml$/,
  /^nx\.json$/,
  /^tsconfig\.base\.json$/,
  /^scripts\/sync\//,
];

const stagedNodeScripts = stagedFiles.filter(
  file => file.startsWith('scripts/') && /\.(?:cjs|mjs|js)$/.test(file)
);
for (const file of stagedNodeScripts) {
  run(process.execPath, ['--check', file], `Syntax-checking ${file}`);
}

if (stagedFiles.some(file => fullRepoTriggerPatterns.some(pattern => pattern.test(file)))) {
  runPnpm(
    ['-r', '--workspace-concurrency=1', '--if-present', 'run', 'type-check'],
    'Running workspace type-checks'
  );
  process.exit(0);
}

const packagesToCheck = new Map();

for (const file of stagedFiles) {
  const parts = file.split(path.sep);
  if (parts[0] !== 'packages' || parts.length < 2) {
    continue;
  }
  const packageDir = path.join(repoRoot, 'packages', parts[1]);
  const packageJsonPath = path.join(packageDir, 'package.json');
  const packageJson = readJson(packageJsonPath);
  const packageName = packageJson?.name;
  const hasTypeCheckScript = Boolean(packageJson?.scripts?.['type-check']);
  if (!packageName || !hasTypeCheckScript) {
    continue;
  }
  packagesToCheck.set(packageName, { packageName, packageDir });
}

if (packagesToCheck.size === 0) {
  console.log('[pre-commit:typecheck] No staged packages with type-check scripts. Skipping.');
  process.exit(0);
}

const packageNames = Array.from(packagesToCheck.keys()).sort((a, b) => a.localeCompare(b));
for (const packageName of packageNames) {
  runPnpm(['--filter', packageName, 'run', 'type-check'], `Type-checking ${packageName}`);
}
