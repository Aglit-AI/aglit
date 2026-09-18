import assert from 'node:assert/strict';
import test from 'node:test';

import {
  claimGlmFallbackRequest,
  glmFallbackRequestKey,
  releaseGlmFallbackRequest,
  resetGlmFallbackDedupForTests,
} from '../src/glm-fallback';

test('GLM fallback rejects in-flight and recent duplicate bodies', () => {
  resetGlmFallbackDedupForTests();
  const key = glmFallbackRequestKey('scope-a', Buffer.from('{"model":"glm-5.3-flash-cloudflare"}'));
  assert.equal(claimGlmFallbackRequest(key, 1_000), 'ok');
  assert.equal(claimGlmFallbackRequest(key, 1_100), 'in_flight');
  releaseGlmFallbackRequest(key, 2_000);
  assert.equal(claimGlmFallbackRequest(key, 2_500), 'duplicate');
  assert.equal(claimGlmFallbackRequest(key, 6_000), 'ok');
});
