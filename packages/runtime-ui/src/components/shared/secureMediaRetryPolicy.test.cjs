const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const fixture = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, 'secureMediaRetryPolicy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { module: fixture, exports: fixture.exports });
const { shouldRetrySecureImageStatus: retry } = fixture.exports;

test('a proof announced before its bytes are available can recover without reopening chat', () => {
  assert.equal(retry(404, '/session-assets/owner/chat/proofs/result.png'), true);
  assert.equal(retry(200, '/session-assets/owner/chat/proofs/result.png'), false);
});
test('unrelated missing images and authorization failures remain terminal', () => {
  assert.equal(retry(404, '/images/missing.png'), false);
  for (const status of [400, 401, 403, 410]) {
    assert.equal(retry(status, '/session-assets/owner/chat/proofs/result.png'), false);
  }
});
test('existing transient image failures retain retry behavior', () => {
  for (const status of [408, 425, 429, 500, 503]) {
    assert.equal(retry(status, '/images/result.png'), true);
  }
});
