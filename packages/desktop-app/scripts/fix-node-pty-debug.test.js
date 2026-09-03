const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  patchNodePtyAsarPathRewrites,
  stagePatchedNodePtyRuntimeSources,
} = require('./fix-node-pty-debug');

const unsafeSource = [
  "helperPath = helperPath.replace('app.asar', 'app.asar.unpacked');",
  "helperPath = helperPath.replace('node_modules.asar', 'node_modules.asar.unpacked');",
].join('\n');

function executePatchedSource(source, helperPath) {
  return Function(
    'initialHelperPath',
    `let helperPath = initialHelperPath;\n${source}\nreturn helperPath;`
  )(helperPath);
}

test('keeps an already-unpacked packaged helper path unchanged', () => {
  const patchedSource = patchNodePtyAsarPathRewrites(unsafeSource);
  const packagedPath =
    '/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper';

  assert.equal(executePatchedSource(patchedSource, packagedPath), packagedPath);
  assert.doesNotMatch(executePatchedSource(patchedSource, packagedPath), /unpacked\.unpacked/);
});

test('rewrites original asar path segments for packaged node-pty', () => {
  const patchedSource = patchNodePtyAsarPathRewrites(unsafeSource);

  assert.equal(
    executePatchedSource(
      patchedSource,
      '/Applications/Aglit AI.app/Contents/Resources/app.asar/node_modules/node-pty/spawn-helper'
    ),
    '/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/spawn-helper'
  );
});

test('patch transformation is idempotent', () => {
  const patchedSource = patchNodePtyAsarPathRewrites(unsafeSource);

  assert.equal(patchNodePtyAsarPathRewrites(patchedSource), patchedSource);
  assert.doesNotMatch(patchedSource, /replace\('app\.asar'/);
  assert.doesNotMatch(patchedSource, /replace\('node_modules\.asar'/);
});

test('stages packaged node-pty sources without the unsafe helper rewrite', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-node-pty-stage-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const sourcePackage = path.join(tempRoot, 'source', 'node-pty');
  const stagedPackage = path.join(tempRoot, 'Aglit AI.app', 'app.asar.unpacked', 'node-pty');
  for (const relativePath of ['lib/unixTerminal.js', 'src/unixTerminal.ts']) {
    const sourcePath = path.join(sourcePackage, relativePath);
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.writeFileSync(sourcePath, unsafeSource);
  }
  const requiredArtifacts = [
    'package.json',
    'lib/index.js',
    path.join('prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
    path.join('prebuilds', `${process.platform}-${process.arch}`, 'pty.node'),
  ];
  for (const relativePath of requiredArtifacts) {
    const sourcePath = path.join(sourcePackage, relativePath);
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    fs.writeFileSync(sourcePath, relativePath === 'package.json' ? '{"name":"node-pty"}' : 'x');
  }
  const releasePath = path.join(sourcePackage, 'build', 'Release');
  fs.mkdirSync(releasePath, { recursive: true });
  fs.symlinkSync('Release', path.join(sourcePackage, 'build', 'Debug'), 'dir');

  const stagedPaths = stagePatchedNodePtyRuntimeSources(sourcePackage, stagedPackage);

  assert.equal(stagedPaths.length, 5);
  for (const relativePath of requiredArtifacts) {
    assert.ok(fs.existsSync(path.join(stagedPackage, relativePath)), `${relativePath} was staged`);
  }
  const stagedRuntime = fs.readFileSync(path.join(stagedPackage, 'lib/unixTerminal.js'), 'utf8');
  assert.doesNotMatch(stagedRuntime, /replace\('app\.asar'/);
  assert.doesNotMatch(stagedRuntime, /replace\('node_modules\.asar'/);
  const packagedHelperPath =
    '/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper';
  assert.equal(executePatchedSource(stagedRuntime, packagedHelperPath), packagedHelperPath);
  const stagedDebugPath = path.join(stagedPackage, 'build', 'Debug');
  assert.equal(fs.readlinkSync(stagedDebugPath), 'Release');
});
