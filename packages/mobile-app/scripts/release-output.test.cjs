'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { resolveReleaseOutput, reserveReleaseOutput, isWithin } = require('./release-output.cjs');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.release-output-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'source'));
  return { root, home: root, repoRoot: path.join(root, 'source'), version: '1.2.3', build: 360, env: {} };
}
test('durable outputs are independent of executing source and unique for repeated version/build attempts', t => {
  const options = fixture(t);
  const first = resolveReleaseOutput(options);
  const second = resolveReleaseOutput(options);
  assert.ok(first.includes('/release-artifacts/ios/1.2.3-360/'));
  assert.notEqual(first, second);
  reserveReleaseOutput(first, { version: options.version, build: options.build });
  fs.writeFileSync(path.join(first, 'AglitAI.ipa'), 'signed');
  assert.throws(() => reserveReleaseOutput(first, {}), /EEXIST/);
  assert.equal(fs.readFileSync(path.join(first, 'AglitAI.ipa'), 'utf8'), 'signed');
});
test('explicit override supports intentional upload and preserves failed/partial attempts', t => {
  const options = fixture(t);
  const output = path.join(options.root, 'owned-export');
  assert.equal(resolveReleaseOutput({ ...options, args: ['--output-dir', output] }), output);
  reserveReleaseOutput(output, {});
  fs.mkdirSync(path.join(output, 'AglitAI.xcarchive'));
  assert.throws(() => reserveReleaseOutput(output, {}), /EEXIST/);
  assert.equal(resolveReleaseOutput({ ...options, uploadOnly: true, env: { AGLIT_IOS_OUTPUT_DIR: output } }), output);
  assert.throws(() => resolveReleaseOutput({ ...options, uploadOnly: true }), /requires/);
  assert.throws(() => resolveReleaseOutput({ ...options, args: ['--output-dir', '--build-only'] }), /requires/);
});
test('output boundaries reject source/cache/temp paths including symlink aliases, allow sibling prefixes', t => {
  const options = fixture(t);
  fs.symlinkSync(options.repoRoot, path.join(options.root, 'alias'));
  for (const output of [options.repoRoot, path.join(options.repoRoot, 'ios/export'), path.join(options.root, 'alias/export'), path.join(options.root, '.cache/export'), '/tmp/aglit-forbidden-export']) {
    assert.throws(() => resolveReleaseOutput({ ...options, args: ['--output-dir', output] }), /durable/);
  }
  const sibling = `${options.repoRoot}-releases`;
  assert.equal(resolveReleaseOutput({ ...options, args: ['--output-dir', sibling] }), sibling);
  assert.equal(isWithin(options.repoRoot, sibling), false);
});

test('actual archive builder refuses stale output and preserves partial signed archive on fallback', t => {
  const vm = require('node:vm');
  const crypto = require('node:crypto');
  const source = fs.readFileSync(path.join(__dirname, 'deploy-ios.js'), 'utf8');
  const options = fixture(t);
  const output = resolveReleaseOutput(options);
  reserveReleaseOutput(output, {});
  let calls = 0;
  const context = vm.createContext({ fs, path, crypto, SCHEME: 'AglitAI', IOS_PROJECT_PATH: options.repoRoot,
    log() {}, success() {}, reportXcodeFailure() {},
    withLowResourceXcode: value => value,
    buildArchiveCommand: (archive, signing, mode) => ({ archive, mode }),
    isRecoverableArchiveSigningFailure: () => true,
    runWithLog: command => {
      calls++;
      fs.mkdirSync(command.archive);
      fs.writeFileSync(path.join(command.archive, 'archive-bytes'), command.mode);
      return { ok: command.mode === 'unsigned', output: 'CodeSign failed' };
    },
  });
  vm.runInContext(source.slice(source.indexOf('function buildArchive(exportPath,'), source.indexOf('function exportArchive(')), context);
  const archive = context.buildArchive(output, {});
  assert.equal(calls, 2);
  assert.equal(fs.readFileSync(path.join(archive, 'archive-bytes'), 'utf8'), 'unsigned');
  const preserved = fs.readdirSync(output).find(name => name.includes('-signed-failed-'));
  assert.equal(fs.readFileSync(path.join(output, preserved, 'archive-bytes'), 'utf8'), 'signed');
  assert.throws(() => context.buildArchive(output, {}), /not empty/);
  assert.equal(calls, 2);
});
