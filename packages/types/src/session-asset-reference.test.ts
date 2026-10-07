import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseSessionAssetReference, privateAssetRequest } from './session-asset-reference';

describe('private asset requests', () => {
  it('keeps filenames, host paths and retired signatures out of the transport URL', () => {
    const input = privateAssetRequest('GET', '/remote-access/api/session-assets/sessions/chat-1/host-file?path=%2FUsers%2Fallen%2Fsecret.txt&deviceId=device-1&workspaceId=workspace-1&signature=retired');
    assert.equal(input.method, 'POST');
    assert.equal(input.path, '/remote-access/api/assets/read?deviceId=device-1');
    assert.equal(parseSessionAssetReference((input.body as any).reference).query.path, '/Users/allen/secret.txt');
    assert.equal(Object.prototype.hasOwnProperty.call(parseSessionAssetReference((input.body as any).reference).query, 'signature'), false);
  });
  for (const name of ['../secret', '%2e%2e/secret', '%2Fsecret', '%5Csecret', '%00secret', 'a//b', '%zz']) {
    it(`rejects unsafe reference ${name}`, () => {
      assert.throws(() => parseSessionAssetReference(`/session-assets/agent/chat/${name}`));
    });
  }
  it('preserves preview and original-download options inside the request body', () => {
    const input = privateAssetRequest('GET', '/session-assets/agent/chat/private%20photo.heic?raw=1&captureMode=cached');
    assert.equal(input.path, '/assets/read');
    const parsed = parseSessionAssetReference((input.body as any).reference);
    assert.deepEqual(parsed.assetPath, ['private photo.heic']);
    assert.deepEqual(parsed.query, { raw: '1', captureMode: 'cached' });
  });
  it('rejects duplicate options and leaves unrelated requests untouched', () => {
    assert.throws(() => parseSessionAssetReference('/session-assets/agent/chat/file?path=a&path=b'));
    assert.deepEqual(privateAssetRequest('GET', '/chats/active'), { method: 'GET', path: '/chats/active', body: undefined });
  });
});