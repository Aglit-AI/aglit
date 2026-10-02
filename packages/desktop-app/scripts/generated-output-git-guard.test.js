const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');
const {
  assertGeneratedOutputsExcludedFromGit,
  knownDeployDeveloperCaches,
} = require('./utils/generated-output-git-guard.cjs');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-output-git-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = args => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git(['init', '-q']);
  return { root, output: path.join(root, '.aglit-ai', 'deploy'), git };
}

test('blocks generated cache ingestion by an enclosing home repository before materialization', t => {
  const { root, output, git } = fixture(t);
  const before = git(['count-objects', '-v']).toString();
  assert.throws(
    () => assertGeneratedOutputsExcludedFromGit([output]),
    /not ignored.*Git repository/
  );
  assert.equal(fs.existsSync(output), false);
  assert.equal(git(['count-objects', '-v']).toString(), before);
  assert.equal(fs.existsSync(path.join(root, '.git', 'info', 'exclude')), true);
});

test('accepts owner-approved exclusions without staging or changing them', t => {
  const { root, output, git } = fixture(t);
  const ignore = path.join(root, '.git', 'info', 'exclude');
  fs.appendFileSync(ignore, '\n/.aglit-ai/\n');
  const before = fs.readFileSync(ignore, 'utf8');
  assert.deepEqual(assertGeneratedOutputsExcludedFromGit([output, output]), [
    { output, gitRoot: root },
  ]);
  assert.equal(fs.readFileSync(ignore, 'utf8'), before);
  assert.equal(git(['ls-files']).toString(), '');
});

test('rejects already-tracked caches even when later ignore rules match', t => {
  const { root, output, git } = fixture(t);
  fs.mkdirSync(output, { recursive: true });
  const artifact = path.join(output, 'current-and-rollback-payload');
  fs.writeFileSync(artifact, 'preserve this payload');
  git(['add', '--', '.aglit-ai']);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\n/.aglit-ai/\n');
  const beforeIndex = git(['ls-files', '--stage']).toString();
  assert.throws(
    () => assertGeneratedOutputsExcludedFromGit([output]),
    /already-tracked.*ignore rules cannot/
  );
  assert.equal(fs.readFileSync(artifact, 'utf8'), 'preserve this payload');
  assert.equal(git(['ls-files', '--stage']).toString(), beforeIndex);
});

test('checks the nearest repository and keeps current, rollback and active-build data intact', t => {
  const { root, output } = fixture(t);
  const nested = path.join(root, 'project');
  fs.mkdirSync(nested);
  execFileSync('git', ['-C', nested, 'init', '-q']);
  fs.writeFileSync(path.join(nested, '.gitignore'), '/release/\n');
  const release = path.join(nested, 'release');
  fs.mkdirSync(release);
  for (const name of ['current', 'rollback', 'active-build.lock'])
    fs.writeFileSync(path.join(release, name), 'keep');
  assert.deepEqual(assertGeneratedOutputsExcludedFromGit([release]), [
    { output: release, gitRoot: nested },
  ]);
  assert.deepEqual(fs.readdirSync(release).sort(), ['active-build.lock', 'current', 'rollback']);
  assert.throws(() => assertGeneratedOutputsExcludedFromGit([output]), /not ignored/);
});

test('allows generated outputs outside Git repositories', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-output-outside-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(assertGeneratedOutputsExcludedFromGit([path.join(root, 'deploy')]), []);
});

test('includes prospective developer caches used by releases while avoiding source and user data', t => {
  const { root } = fixture(t);
  for (const relative of [
    '.gradle/caches',
    '.npm/_cacache',
    'Library/Developer/Xcode/DerivedData',
    'Documents',
  ]) {
    fs.mkdirSync(path.join(root, relative), { recursive: true });
  }
  const caches = knownDeployDeveloperCaches(root, 'darwin');
  assert.deepEqual(
    caches,
    [
      '.npm/_cacache',
      '.gradle/caches',
      'Library/pnpm/store',
      'Library/Caches/CocoaPods',
      'Library/Developer/Xcode/DerivedData',
    ].map(relative => path.join(root, relative))
  );
  assert.throws(() => assertGeneratedOutputsExcludedFromGit(caches), /not ignored/);
  fs.appendFileSync(
    path.join(root, '.git', 'info', 'exclude'),
    '\n/.gradle/caches/\n/.npm/_cacache/\n/Library/\n'
  );
  assert.equal(assertGeneratedOutputsExcludedFromGit(caches).length, 5);
  assert.equal(fs.existsSync(path.join(root, 'Documents')), true);
});

test('blocks absent unignored caches before a fresh build can recreate them and gives cache-specific recovery', t => {
  const { root, output } = fixture(t);
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\n/.aglit-ai/\n');
  assert.equal(assertGeneratedOutputsExcludedFromGit([output]).length, 1);
  const caches = knownDeployDeveloperCaches(root, 'darwin');
  assert.equal(caches.length, 5);
  for (const cache of caches) {
    assert.equal(fs.existsSync(cache), false);
    assert.throws(
      () => assertGeneratedOutputsExcludedFromGit([cache], { category: 'developer-cache' }),
      error => {
        assert.match(error.message, /not ignored/);
        assert.ok(error.message.includes(cache));
        assert.match(error.message, /tool's cache setting/);
        assert.doesNotMatch(error.message, /AGLIT_DEPLOY_WORK_DIR/);
        return true;
      }
    );
    assert.equal(fs.existsSync(cache), false);
  }
  fs.appendFileSync(
    path.join(root, '.git', 'info', 'exclude'),
    '\n/.gradle/caches/\n/.npm/_cacache/\n/Library/\n'
  );
  assert.equal(
    assertGeneratedOutputsExcludedFromGit(caches, { category: 'developer-cache' }).length,
    5
  );
});
