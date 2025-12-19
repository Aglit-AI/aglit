const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const coverageRoot = path.join(repoRoot, 'coverage');
const v8Root = path.join(repoRoot, '.v8-coverage');
const unitCoverageDir = path.join(coverageRoot, 'unit');
const integrationCoverageDir = path.join(coverageRoot, 'integration');
const e2eCoverageDir = path.join(coverageRoot, 'e2e');
const mergedCoverageDir = path.join(coverageRoot, 'merged');
const e2eV8Dir = path.join(v8Root, 'e2e');

const run = (command, args, env = {}) => {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

const cleanDir = dir => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
};

const buildCoverageBadge = percent => {
  const formatted = percent
    .toFixed(2)
    .replace(/\.00$/, '')
    .replace(/(\.\d)0$/, '$1');

  let color = 'red';
  if (percent >= 90) color = 'brightgreen';
  else if (percent >= 80) color = 'green';
  else if (percent >= 70) color = 'yellowgreen';
  else if (percent >= 60) color = 'yellow';
  else if (percent >= 50) color = 'orange';

  const encoded = encodeURIComponent(`${formatted}%`);
  return {
    formatted,
    url: `https://img.shields.io/badge/coverage-${encoded}-${color}.svg`,
  };
};

const updateReadmeBadge = percent => {
  const readmePath = path.join(repoRoot, 'README.md');
  const readme = fs.readFileSync(readmePath, 'utf8');
  const badge = buildCoverageBadge(percent);
  const next = readme.replace(
    /!\[Coverage\]\(https:\/\/img\.shields\.io\/badge\/coverage-[^)]+\)/,
    `![Coverage](${badge.url})`
  );

  if (next === readme) {
    throw new Error('Coverage badge not found in README.md');
  }

  fs.writeFileSync(readmePath, next);
  console.log(`Updated README coverage badge to ${badge.formatted}%`);
};

const readLineCoveragePercent = lcovPath => {
  const lcov = fs.readFileSync(lcovPath, 'utf8');
  let totalLines = 0;
  let hitLines = 0;

  for (const line of lcov.split('\n')) {
    if (line.startsWith('LF:')) {
      totalLines += Number(line.slice(3)) || 0;
    } else if (line.startsWith('LH:')) {
      hitLines += Number(line.slice(3)) || 0;
    }
  }

  return totalLines === 0 ? 0 : (hitLines / totalLines) * 100;
};

cleanDir(coverageRoot);
cleanDir(v8Root);

console.log('Running unit tests with coverage...');
run('corepack', [
  'pnpm@10.18.1',
  '--filter',
  '@aglit-ai/desktop-app',
  'exec',
  'jest',
  '--config',
  path.join(repoRoot, 'packages/desktop-app/jest.config.js'),
  '--coverage',
  '--coverageDirectory',
  unitCoverageDir,
], {
  NODE_OPTIONS: '--max-old-space-size=8192',
  SERVER_PORT: '49118',
  AGLIT_DESKTOP_BASE_URL: 'http://localhost:49118',
  AGLIT_API_URL: 'http://localhost:49118',
});

console.log('Running integration tests with coverage...');
run('corepack', [
  'pnpm@10.18.1',
  '--filter',
  '@aglit-ai/desktop-app',
  'exec',
  'jest',
  '--config',
  path.join(repoRoot, 'tests/integration/jest.config.js'),
  '--coverage',
  '--coverageDirectory',
  integrationCoverageDir,
], {
  NODE_OPTIONS: '--max-old-space-size=8192',
  SERVER_PORT: '49118',
  AGLIT_DESKTOP_BASE_URL: 'http://localhost:49118',
  AGLIT_API_URL: 'http://localhost:49118',
});

console.log('Running e2e tests with V8 coverage enabled...');
console.log('Rebuilding Electron main bundle with source maps...');
run('corepack', [
  'pnpm@10.18.1',
  '--filter',
  '@aglit-ai/desktop-app',
  'run',
  'build:electron',
], {
  AGLIT_ELECTRON_SOURCEMAP: '1',
});

cleanDir(e2eV8Dir);
run('corepack', [
  'pnpm@10.18.1',
  '--filter',
  '@aglit-ai/desktop-app',
  'run',
  'test:e2e:all',
], {
  NODE_V8_COVERAGE: e2eV8Dir,
  NODE_OPTIONS: '--enable-source-maps',
});

console.log('Generating e2e coverage report...');
run('corepack', [
  'pnpm@10.18.1',
  'exec',
  'c8',
  'report',
  '--temp-dir',
  e2eV8Dir,
  '--report-dir',
  e2eCoverageDir,
  '--reporter',
  'lcov',
  '--reporter',
  'text',
  '--include',
  'packages/desktop-app/api/src/services/agent/**',
  '--include',
  'packages/desktop-app/api/src/services/tool/**',
  '--exclude',
  '**/*.test.*',
  '--exclude',
  '**/*.spec.*',
]);

console.log('Merging coverage reports...');
cleanDir(mergedCoverageDir);
const mergedLcov = path.join(mergedCoverageDir, 'lcov.info');
const unitLcov = path.join(unitCoverageDir, 'lcov.info');
const integrationLcov = path.join(integrationCoverageDir, 'lcov.info');
const e2eLcov = path.join(e2eCoverageDir, 'lcov.info');

const mergeResult = spawnSync(
  'corepack',
  [
    'pnpm@10.18.1',
    'exec',
    'lcov-result-merger',
    unitLcov,
    integrationLcov,
    e2eLcov,
  ],
  {
    cwd: repoRoot,
    env: process.env,
    encoding: 'utf8',
  }
);

if (mergeResult.status !== 0) {
  process.stderr.write(mergeResult.stderr || '');
  process.exit(mergeResult.status ?? 1);
}

fs.writeFileSync(mergedLcov, mergeResult.stdout);

const percent = readLineCoveragePercent(mergedLcov);
updateReadmeBadge(percent);
console.log(`Merged line coverage: ${percent.toFixed(2)}%`);
