import { sanitizeToolResponseForStorage } from './sanitize-tool-response';

describe('sanitizeToolResponseForStorage', () => {
  it('removes inline image data while preserving path references', () => {
    const result = sanitizeToolResponseForStorage({
      content: [
        {
          type: 'image',
          data: 'data:image/png;base64,iVBORw0KGgo='.repeat(200),
          screenshotPath: '/tmp/screenshot.png',
          sessionAssetUri: 'aglit-session-asset://sessions/session-1/frame.png',
        },
      ],
      _meta: {
        result: {
          screenshotData: 'A'.repeat(4096),
          screenshotPath: '/tmp/meta-screenshot.png',
          nested: {
            imageData: 'B'.repeat(4096),
            localPath: '/tmp/nested.png',
          },
        },
      },
    }) as any;

    expect(result.content[0].data).toBeUndefined();
    expect(result.content[0].screenshotPath).toBe('/tmp/screenshot.png');
    expect(result.content[0].sessionAssetUri).toBe(
      'aglit-session-asset://sessions/session-1/frame.png'
    );
    expect(result._meta.result.screenshotData).toBeUndefined();
    expect(result._meta.result.screenshotPath).toBe('/tmp/meta-screenshot.png');
    expect(result._meta.result.nested.imageData).toBeUndefined();
    expect(result._meta.result.nested.localPath).toBe('/tmp/nested.png');
  });

  it('does not remove ordinary large text output', () => {
    const text = 'hello '.repeat(1000);
    const result = sanitizeToolResponseForStorage({
      content: [{ type: 'text', text }],
      _meta: { result: { output: text } },
    }) as any;

    expect(result.content[0].text).toBe(text);
    expect(result._meta.result.output).toBe(text);
  });

  it('redacts sensitive object fields while preserving routing and account context', () => {
    const result = sanitizeToolResponseForStorage({
      username: 'allen@aglit.ai',
      sessionId: 'session-123',
      clientId: 'public-client-id',
      password: 'correct horse battery staple',
      access_token: 'oauth-access-token',
      nested: {
        Authorization: 'Bearer top-secret',
        privateKey: 'private-key-bytes',
      },
    }) as any;

    expect(result).toEqual({
      username: 'allen@aglit.ai',
      sessionId: 'session-123',
      clientId: 'public-client-id',
      password: '[REDACTED]',
      access_token: '[REDACTED]',
      nested: {
        Authorization: '[REDACTED]',
        privateKey: '[REDACTED]',
      },
    });
  });

  it('redacts OAuth query values, including secrets in a nested continue URL', () => {
    const result = sanitizeToolResponseForStorage({
      url: 'https://accounts.example.test/oauth?client_id=public-client&state=state-secret&code=code-secret&continue=https%3A%2F%2Faccounts.example.test%2Fconsent%3Fpart%3Dconsent-secret%26scope%3Dopenid',
    }) as any;

    const url = new URL(result.url);
    expect(url.searchParams.get('client_id')).toBe('public-client');
    expect(url.searchParams.get('state')).toBe('[REDACTED]');
    expect(url.searchParams.get('code')).toBe('[REDACTED]');

    const continueUrl = new URL(url.searchParams.get('continue')!);
    expect(continueUrl.searchParams.get('part')).toBe('[REDACTED]');
    expect(continueUrl.searchParams.get('scope')).toBe('openid');
  });

  it('redacts credentials in command, JSON, authorization, and embedded URL text', () => {
    const result = sanitizeToolResponseForStorage({
      output:
        'TOKEN=plain-token Authorization: Bearer bearer-token {"password":"json-password"} open https://example.test/callback?state=oauth-state&workspaceId=workspace-123',
    }) as any;

    expect(result.output).toContain('TOKEN=[REDACTED]');
    expect(result.output).toContain('Authorization: Bearer [REDACTED]');
    expect(result.output).toContain('{"password":"[REDACTED]"}');
    expect(result.output).toContain('state=%5BREDACTED%5D');
    expect(result.output).toContain('workspaceId=workspace-123');
    expect(result.output).not.toContain('plain-token');
    expect(result.output).not.toContain('bearer-token');
    expect(result.output).not.toContain('json-password');
    expect(result.output).not.toContain('oauth-state');
  });
});
