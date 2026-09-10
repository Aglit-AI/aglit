const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateQaBuildArgs } = require('./deploy-android');
const valid = ['--qa-debug-signing', '--apk', '--build-only', '--skip-git', '--no-bump'];

test('normal Android builds retain their production signing path', () => {
  assert.equal(validateQaBuildArgs(['--apk', '--build-only']), false);
});

test('QA signing only permits an explicit local build that preserves versions and git', () => {
  assert.equal(validateQaBuildArgs(valid), true);
  for (const required of valid.slice(1)) {
    assert.throws(() => validateQaBuildArgs(valid.filter(arg => arg !== required)), /QA debug signing requires/);
  }
  for (const forbidden of ['--eas', '--submit-only', '--send-for-review', '--artifact=other.apk', '--track=internal']) {
    assert.throws(() => validateQaBuildArgs([...valid, forbidden]), /QA debug signing requires/);
  }
});
