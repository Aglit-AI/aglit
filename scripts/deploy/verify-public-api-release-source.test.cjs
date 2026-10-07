const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { verifyReleaseSource } = require('./verify-public-api-release-source.cjs');

test('rejects a stale release checkout, then accepts its integrated master update', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aglit-release-source-'));
  const git = args =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git(['init', '-b', 'master']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'user.name', 'Release test']);
    writeFileSync(path.join(root, 'source'), 'original');
    git(['add', 'source']);
    git(['commit', '-m', 'original']);
    git(['remote', 'add', 'origin', root]);
    const old = git(['rev-parse', 'HEAD']);
    writeFileSync(path.join(root, 'source'), 'merged fix');
    git(['commit', '-am', 'merged fix']);
    const merged = git(['rev-parse', 'HEAD']);
    git(['switch', '-c', 'stale', old]);
    assert.throws(() => verifyReleaseSource(root), /missing merged master changes/);
    git(['merge', '--ff-only', 'master']);
    assert.equal(verifyReleaseSource(root), merged);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('archived releases verify their exact frozen commit through the source Git checkout', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'aglit-archived-release-source-'));
  const git = args =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git(['init', '-b', 'master']);
    git(['config', 'user.email', 'test@example.invalid']);
    git(['config', 'user.name', 'Release test']);
    writeFileSync(path.join(root, 'source'), 'original');
    git(['add', 'source']);
    git(['commit', '-m', 'original']);
    git(['remote', 'add', 'origin', root]);
    const old = git(['rev-parse', 'HEAD']);
    writeFileSync(path.join(root, 'source'), 'merged fix');
    git(['commit', '-am', 'merged fix']);
    const merged = git(['rev-parse', 'HEAD']);
    const archive = path.join(root, 'archive');
    mkdirSync(archive);
    const manifestPath = path.join(root, 'manifest.json');
    const saveManifest = revision =>
      writeFileSync(
        manifestPath,
        JSON.stringify({
          sourceRoot: archive,
          sourceCommit: revision,
          sourceTree: git(['rev-parse', `${revision}^{tree}`]),
        })
      );
    const env = {
      AGLIT_DEPLOY_COMMITTED_SOURCE: '1',
      AGLIT_DEPLOY_SOURCE_GIT_ROOT: root,
      AGLIT_DEPLOY_SOURCE_MANIFEST: manifestPath,
      AGLIT_DEPLOY_SOURCE_COMMIT: old,
    };
    saveManifest(old);
    assert.throws(() => verifyReleaseSource(archive, env), /missing merged master changes/);
    saveManifest(merged);
    env.AGLIT_DEPLOY_SOURCE_COMMIT = merged;
    assert.equal(verifyReleaseSource(archive, env), merged);
    assert.throws(
      () => verifyReleaseSource(archive, { ...env, AGLIT_DEPLOY_SOURCE_COMMIT: old }),
      /does not match this archive/
    );
    assert.throws(
      () => verifyReleaseSource(archive, { ...env, AGLIT_DEPLOY_SOURCE_GIT_ROOT: undefined }),
      /Git provenance is missing/
    );
    writeFileSync(
      manifestPath,
      JSON.stringify({ sourceRoot: archive, sourceCommit: merged, sourceTree: 'wrong' })
    );
    assert.throws(() => verifyReleaseSource(archive, env), /tree provenance/);
    assert.throws(() => verifyReleaseSource(archive, {}), /Git root does not match/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
