'use strict';
// node --test packages/desktop-app/scripts/utils/mac-application-eligibility.test.cjs
// Classifies files at the current checkout's HEAD; no build or network.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { needsNativePackage } = require('./mac-application-eligibility.cjs');

const repo = path.resolve(__dirname, '../../../..');
const source = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const native = needsNativePackage(repo, source);

test('developer and other-platform tooling needs no native Mac package', () => {
  for (const file of ['scripts/dev/premerge-compile-check.cjs', 'scripts/dev/path-lease.cjs', 'scripts/qa/x.cjs',
    'scripts/mobile/x.py', 'scripts/windows/x.ps1', 'scripts/git-hooks/pre-commit', 'docs/x.md',
    'scripts/staging/x.cjs', 'AGENTS.md', 'nx.json', 'scripts/dev-desktop-only.js']) {
    assert.strictEqual(native(file), false, file);
  }
});

test('scripts the Mac package build runs stay native', () => {
  for (const file of ['scripts/dev/low-resource-run.js', 'scripts/dev/windows-build-scheduling.cjs',
    'scripts/dev/stage-oauth-proxy.mjs']) {
    assert.strictEqual(native(file), true, file);
  }
});

test('package toolchain, manifests and unknown root inputs stay native', () => {
  for (const file of ['scripts/deploy/build-github-package.cjs', 'scripts/install/x.sh', 'scripts/vm/x.sh',
    'package.json', 'pnpm-lock.yaml', 'patches/nan.patch', 'assets/icons/x.png', 'unknown-root-file']) {
    assert.strictEqual(native(file), true, file);
  }
});
