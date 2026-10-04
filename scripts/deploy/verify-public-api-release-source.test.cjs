const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { verifyReleaseSource } = require('./verify-public-api-release-source.cjs');

test('rejects a stale release checkout, then accepts its integrated master update', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aglit-release-source-'));
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git(['init', '-b', 'master']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'user.name', 'Release test']);
    writeFileSync(path.join(root, 'source'), 'original');
    git(['add', 'source']); git(['commit', '-m', 'original']);
    git(['remote', 'add', 'origin', root]);
    const old = git(['rev-parse', 'HEAD']);
    writeFileSync(path.join(root, 'source'), 'merged fix');
    git(['commit', '-am', 'merged fix']);
    const merged = git(['rev-parse', 'HEAD']);
    git(['switch', '-c', 'stale', old]);
    assert.throws(() => verifyReleaseSource(root), /missing merged master changes/);
    git(['merge', '--ff-only', 'master']);
    assert.equal(verifyReleaseSource(root), merged);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
