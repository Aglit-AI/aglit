import { parseSessionAssetReference, privateAssetRequest } from './session-asset-reference';

describe('private asset requests', () => {
  it('keeps filenames, host paths and retired signatures out of the transport URL', () => {
    const input = privateAssetRequest('GET', '/remote-access/api/session-assets/sessions/chat-1/host-file?path=%2FUsers%2Fallen%2Fsecret.txt&deviceId=device-1&workspaceId=workspace-1&signature=retired');
    expect(input.method).toBe('POST');
    expect(input.path).toBe('/remote-access/api/assets/read?deviceId=device-1');
    expect(parseSessionAssetReference((input.body as any).reference).query.path).toBe('/Users/allen/secret.txt');
    expect(parseSessionAssetReference((input.body as any).reference).query).not.toHaveProperty('signature');
  });
  it.each(['../secret', '%2e%2e/secret', '%2Fsecret', '%5Csecret', '%00secret', 'a//b', '%zz'])('rejects unsafe reference %s', name => {
    expect(() => parseSessionAssetReference(`/session-assets/agent/chat/${name}`)).toThrow();
  });
  it('preserves preview and original-download options inside the request body', () => {
    const input = privateAssetRequest('GET', '/session-assets/agent/chat/private%20photo.heic?raw=1&captureMode=cached');
    expect(input.path).toBe('/assets/read');
    expect(parseSessionAssetReference((input.body as any).reference)).toMatchObject({ assetPath: ['private photo.heic'], query: { raw: '1', captureMode: 'cached' } });
  });
  it('rejects duplicate options and leaves unrelated requests untouched', () => {
    expect(() => parseSessionAssetReference('/session-assets/agent/chat/file?path=a&path=b')).toThrow();
    expect(privateAssetRequest('GET', '/chats/active')).toEqual({ method: 'GET', path: '/chats/active', body: undefined });
  });
});