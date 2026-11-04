import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePublicBundledAssetPath } from './public-bundled-asset-path';

test('public bundle paths reject traversal and layered decoding', () => {
  for (const path of [
    '/../private', '/%2e%2e/private', '/%252e%252e/private',
    '/nested/%2fprivate', '/nested/%5cprivate', '/nested\\private',
    '//private', '/nested//private', '/.env', '/nested/%00private',
  ]) {
    assert.equal(parsePublicBundledAssetPath(path), null, path);
  }
});

test('public bundle paths preserve a safe hashed asset URL', () => {
  assert.deepEqual(parsePublicBundledAssetPath('/fonts/inter-a1b2c3d4.woff2'), {
    relativePath: 'fonts/inter-a1b2c3d4.woff2',
    urlPath: 'fonts/inter-a1b2c3d4.woff2',
  });
  assert.deepEqual(parsePublicBundledAssetPath('/fonts/hello%20world-a1b2c3d4.woff2'), {
    relativePath: 'fonts/hello world-a1b2c3d4.woff2',
    urlPath: 'fonts/hello%20world-a1b2c3d4.woff2',
  });
});
