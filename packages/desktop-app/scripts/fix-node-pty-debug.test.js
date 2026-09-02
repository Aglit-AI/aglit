const assert = require('node:assert/strict');
const test = require('node:test');

const { patchNodePtyAsarPathRewrites } = require('./fix-node-pty-debug');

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
