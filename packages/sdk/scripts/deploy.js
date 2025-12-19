#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const tsPkg = path.join(root, 'typescript');
const jsPkg = path.join(root, 'javascript');
const rubyPkg = path.join(root, 'ruby');
const rustPkg = path.join(root, 'rust');
const goPkg = path.join(root, 'go');
const javaPkg = path.join(root, 'java');
const scalaPkg = path.join(root, 'scala');
const cppPkg = path.join(root, 'cpp');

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

function updateRubyVersion(version) {
  const gemspecPath = path.join(rubyPkg, 'aglit-ai-sdk-ruby.gemspec');
  const raw = fs.readFileSync(gemspecPath, 'utf8');
  const updated = raw.replace(/spec.version\s*=\s*['"][^'"]+['"]/, `spec.version       = '${version}'`);
  fs.writeFileSync(gemspecPath, updated, 'utf8');
}

function updateCargoVersion(version) {
  const cargoPath = path.join(rustPkg, 'Cargo.toml');
  const raw = fs.readFileSync(cargoPath, 'utf8');
  const updated = raw.replace(/version\s*=\s*"[^"]+"/, `version = "${version}"`);
  fs.writeFileSync(cargoPath, updated, 'utf8');
}

function updatePomVersion(version) {
  const pomPath = path.join(javaPkg, 'pom.xml');
  const raw = fs.readFileSync(pomPath, 'utf8');
  const updated = raw.replace(/<version>[^<]+<\/version>/, `<version>${version}</version>`);
  fs.writeFileSync(pomPath, updated, 'utf8');
}

function updateSbtVersion(version) {
  const sbtPath = path.join(scalaPkg, 'build.sbt');
  const raw = fs.readFileSync(sbtPath, 'utf8');
  const updated = raw.replace(/version\s*:=\s*"[^"]+"/, `version := "${version}"`);
  fs.writeFileSync(sbtPath, updated, 'utf8');
}

function main() {
  // Always regenerate all clients locally before publishing.
  const allLangs = [
    'typescript',
    'javascript',
    'python',
    'java',
    'rust',
    'cpp',
    'ruby',
    'go',
    'scala',
  ].join(',');

  const genStatus = run('node', ['scripts/generate-clients.js', '--run', '--langs', allLangs, '--runner', 'openapi-generator'], {
    cwd: root,
  });
  if (genStatus !== 0) {
    process.exit(genStatus);
  }

  const authScript = path.join(__dirname, 'ensure-auth.js');
  const authStatus = run('node', [authScript], { cwd: root });
  if (authStatus !== 0) {
    process.exit(authStatus);
  }

  // Auto-bump versions (single version across all languages for consistency)
  const currentTs = JSON.parse(fs.readFileSync(path.join(tsPkg, 'package.json'), 'utf8')).version || '0.0.0';
  const nextVersion = bumpPatch(currentTs);
  setPackageJsonVersion(tsPkg, nextVersion);
  setPackageJsonVersion(jsPkg, nextVersion);
  updateRubyVersion(nextVersion);
  updateCargoVersion(nextVersion);
  updatePomVersion(nextVersion);
  updateSbtVersion(nextVersion);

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

  // Ruby (optional)
  const gemFile = `aglit-ai-sdk-ruby-${nextVersion}.gem`;
  console.log('[deploy] Building Ruby gem ...');
  let status = run('gem', ['build', 'aglit-ai-sdk-ruby.gemspec'], { cwd: rubyPkg });
  if (status !== 0) process.exit(status);
  console.log('[deploy] Publishing Ruby gem ...');
  status = run('gem', ['push', gemFile], { cwd: rubyPkg });
  if (status !== 0) process.exit(status);

  // Rust (optional)
  console.log('[deploy] Publishing Rust crate ...');
  status = run('cargo', ['publish'], { cwd: rustPkg });
  if (status !== 0) process.exit(status);

  if (process.env.GO_SDK_PUBLISH === '1') {
    console.log('[deploy] Publishing Go SDK ...');
    status = run('node', ['scripts/publish-go.js'], {
      cwd: root,
      env: {
        ...process.env,
        GO_SDK_PUSH: process.env.GO_SDK_PUSH || '1',
      },
    });
    if (status !== 0) process.exit(status);
  } else {
    console.log('[deploy] Skipping Go SDK publish (set GO_SDK_PUBLISH=1 to enable).');
  }

  console.log('[deploy] Publishing Java (Maven) ...');
  status = run('mvn', ['-B', 'deploy', '-DskipTests'], { cwd: javaPkg });
  if (status !== 0) process.exit(status);

  console.log('[deploy] Publishing Scala (sbt) ...');
  status = run('sbt', ['publish'], { cwd: scalaPkg });
  if (status !== 0) process.exit(status);

  console.log('[deploy] C++ not auto-published. Add Conan/vcpkg/CMake packaging to enable.');
}

main();
