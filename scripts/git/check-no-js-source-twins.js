#!/usr/bin/env node

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');
const stagedOutput = execFileSync(
  'git',
  ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
  {
    cwd: repoRoot,
    encoding: 'utf8',
  }
);

const stagedFiles = stagedOutput
  .split('\n')
  .map(line => line.trim())
  .filter(Boolean);

if (stagedFiles.length === 0) {
  process.exit(0);
}

const SOURCE_JS_PATTERN = /\.(jsx?)$/i;
const IGNORED_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'dist-electron',
  'dist-dev',
  'dist-dev-electron',
  'build',
  'coverage',
  '.expo',
  '.next',
  'release',
  'ios',
  'android',
]);

const hasIgnoredSegment = relativePath =>
  relativePath.split(/[\\/]/).some(segment => IGNORED_SEGMENTS.has(segment));

const findTypeScriptTwin = relativePath => {
  if (!SOURCE_JS_PATTERN.test(relativePath)) {
    return null;
  }

  const absolutePath = path.join(repoRoot, relativePath);
  const extension = path.extname(absolutePath);
  const basename = absolutePath.slice(0, -extension.length);

  for (const twinExtension of ['.ts', '.tsx']) {
    const candidate = `${basename}${twinExtension}`;
    if (fs.existsSync(candidate)) {
      return path.relative(repoRoot, candidate);
    }
  }

  return null;
};

const violations = stagedFiles
  .filter(relativePath => relativePath.startsWith('packages/'))
  .filter(relativePath => SOURCE_JS_PATTERN.test(relativePath))
  .filter(relativePath => !hasIgnoredSegment(relativePath))
  .map(relativePath => ({
    file: relativePath,
    twin: findTypeScriptTwin(relativePath),
  }))
  .filter(entry => entry.twin);

if (violations.length === 0) {
  process.exit(0);
}

console.error('Source-of-truth violation: staged JavaScript source twins were found.');
console.error('Edit the TypeScript source instead of the sibling JS file.');
for (const violation of violations) {
  console.error(`- ${violation.file}`);
  console.error(`  TS source of truth: ${violation.twin}`);
}
process.exit(1);
