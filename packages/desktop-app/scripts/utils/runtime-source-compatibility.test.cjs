'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { changedSourceNeedsNativeRelease, sourceChangesSupportRuntimeRelease } = require('./runtime-source-compatibility.cjs');

test('ordinary application changes remain candidates for final compiled-byte qualification', () => {
  const files = [
    'packages/desktop-app/src/App.tsx',
    'packages/desktop-app/electron/computer-use-update.ts',
  ];
  assert.equal(sourceChangesSupportRuntimeRelease(files), true);
  for (const file of files) assert.equal(changedSourceNeedsNativeRelease(file), false, file);
});

test('native custody, supervisor, contracts and build inputs still require an installer', () => {
  const files = [
    'packages/pipeline-app/src/pipeline-controller-activation-recovery.cjs',
    'packages/pipeline-app/src/pipeline-automatic-repair.cjs',
    'packages/desktop-app/api/src/services/core/device-pipeline-agent-adapter.ts',
    'packages/desktop-app/electron/computer-use-application.cjs',
    'packages/desktop-app/scripts/utils/runtime-source-compatibility.cjs',
    'packages/pipeline-app/src/pipeline-controller-custody.cjs',
    'packages/pipeline-app/src/pipeline-controller-supervisor.cjs',
    'packages/pipeline-app/src/pipeline-automatic-repair.schema.json',
    'packages/pipeline-app/src/unreviewed-worker.cjs',
    'packages/desktop-app/electron/runtime-native-entry.ts',
    'packages/desktop-app/electron/runtime-supervisor.ts',
    'packages/desktop-app/api/src/services/deploy/runtime-generation-supervisor.ts',
    'packages/desktop-app/scripts/package-runtime-release.cjs',
    'packages/desktop-app/scripts/build-runtime-release.cjs',
    'packages/desktop-app/scripts/utils/runtime-source-compatibility.test.cjs',
    'packages/desktop-app/native/helper.swift',
    'pnpm-lock.yaml',
  ];
  for (const file of files) {
    assert.equal(changedSourceNeedsNativeRelease(file), true, file);
    assert.equal(sourceChangesSupportRuntimeRelease(['packages/desktop-app/src/App.tsx', file]), false, file);
  }
});

test('exact allowances do not accept neighboring or noncanonical paths', () => {
  for (const file of [
    '/packages/pipeline-app/src/pipeline-automatic-repair.cjs',
    'packages/pipeline-app/src/../src/pipeline-automatic-repair.cjs',
    'packages\\pipeline-app\\src\\pipeline-automatic-repair.cjs',
    'packages/pipeline-app/src/pipeline-automatic-repair.cjs/native.js',
    'packages/desktop-app/scripts/utils/runtime-source-compatibility.cjs/child.js',
    '', null,
  ]) assert.equal(changedSourceNeedsNativeRelease(file), true, String(file));
});
