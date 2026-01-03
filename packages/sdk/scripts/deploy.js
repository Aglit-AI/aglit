#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const tsPkg = path.join(root, 'typescript');
const jsPkg = path.join(root, 'javascript');

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  return res.status ?? 1;
}

function bumpPatch(version) {
  const parts = version.split('.').map(n => parseInt(n, 10));
  if (parts.length < 3 || parts.some(isNaN)) return version;
  parts[2] += 1;
  return parts.join('.');
}

function setPackageJsonVersion(pkgPath, version) {
  const pkgFile = path.join(pkgPath, 'package.json');
  const raw = fs.readFileSync(pkgFile, 'utf8');
  const data = JSON.parse(raw);
  data.version = version;
  fs.writeFileSync(pkgFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function main() {
  // Regenerate TypeScript and JavaScript clients before publishing
  const langs = ['typescript', 'javascript'].join(',');

  const genStatus = run(
    'node',
    ['scripts/generate-clients.js', '--run', '--langs', langs, '--runner', 'openapi-generator'],
    {
      cwd: root,
    }
  );
  if (genStatus !== 0) {
    process.exit(genStatus);
  }

  const authScript = path.join(__dirname, 'ensure-auth.js');
  const authStatus = run('node', [authScript], { cwd: root });
  if (authStatus !== 0) {
    process.exit(authStatus);
  }

  // Auto-bump versions
  const currentTs =
    JSON.parse(fs.readFileSync(path.join(tsPkg, 'package.json'), 'utf8')).version || '0.0.0';
  const nextVersion = bumpPatch(currentTs);
  setPackageJsonVersion(tsPkg, nextVersion);
  setPackageJsonVersion(jsPkg, nextVersion);

  const packagesToPublish = [
    { cwd: tsPkg, label: '@aglit-ai/sdk-typescript', version: nextVersion },
    { cwd: jsPkg, label: '@aglit-ai/sdk-javascript', version: nextVersion },
  ];

  for (const pkg of packagesToPublish) {
    console.log(`[deploy] Publishing ${pkg.label} (v${pkg.version}) ...`);
    const status = run('npm', ['publish', '--access', 'public'], { cwd: pkg.cwd });
    if (status !== 0) {
      process.exit(status);
    }
  }

  console.log('[deploy] TypeScript and JavaScript SDKs published successfully.');
}

main();
