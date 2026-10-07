const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { stagedArtifacts } = require('./check-no-generated-artifacts');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-artifact-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  git('init', '-q');
  const write = name => {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), 'fixture');
  };
  return { root, git, write };
}

test('rejects real staged captures and compiler outputs even after forced staging', t => {
  const { root, git, write } = fixture(t);
  fs.writeFileSync(path.join(root, '.gitignore'), 'docs/remote-access/screenshots/\n');
  const artifacts = [
    'docs/remote-access/screenshots/proof.png',
    '.agents/proofs/result.json', 'proof/recording.webm', 'AGLE-417/after.png',
    'docs/web-mock-reference/mock.jpg',
    'release-proof/iphone/after.jpg', 'agle2028-task-chat-proof.png',
    '.swift-cache/clang/cache.pcm', 'test-coverage-reports/unit/report.html',
    'packages/tool/coverage/report.json', 'QA_OK_fixture/Default/Cache/data',
    'packages/desktop-app/native/helper/.build/cache.bin',
    'packages/public-api/remote-access-dev-dist/assets/bundle.js',
    'proof/odd name\nwith newline.png',
  ];
  for (const name of artifacts) { write(name); git('add', '-f', '--', name); }
  assert.deepEqual(stagedArtifacts(root).map(item => item.name).sort(), artifacts.sort());
});

test('permits functional app assets, authored docs and source files', t => {
  const { root, git, write } = fixture(t);
  for (const name of ['packages/web-app/src/assets/logo.png', 'docs/guide.md',
    'docs/remote-access/screenshots/report.md', 'release-proof/report.md',
    'packages/desktop-app/native/helper/main.swift']) {
    write(name); git('add', '--', name);
  }
  assert.deepEqual(stagedArtifacts(root), []);
});

test('permits removal of historical artifacts while checking only staged changes', t => {
  const { root, git, write } = fixture(t);
  write('proof/old.png'); git('add', '.');
  git('-c', 'user.name=Artifact Test', '-c', 'user.email=test@localhost', 'commit', '-qm', 'fixture');
  git('rm', '--', 'proof/old.png');
  write('proof/unstaged.png');
  assert.deepEqual(stagedArtifacts(root), []);
});