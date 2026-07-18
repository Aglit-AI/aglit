import { sanitizeToolResponseForStorage } from './sanitize-tool-response';

describe('sanitizeToolResponseForStorage credential redaction', () => {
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

  it('redacts query values in scheme-less URL text', () => {
    const result = sanitizeToolResponseForStorage({
      title:
        'accounts.example.test/sessionexpired?client_id=public-client&dsh=S304532333:1784234191088705&service=mail',
    }) as any;

    expect(result.title).toContain('client_id=public-client');
    expect(result.title).toContain('dsh=%5BREDACTED%5D');
    expect(result.title).not.toContain('S304532333:1784234191088705');
  });

  it('redacts case-insensitive query keys while preserving public context', () => {
    const result = sanitizeToolResponseForStorage({
      title:
        'accounts.example.test/sessionexpired?client_id=public-client&DSH=UPPERCASE_MARKER&State=STATE_MARKER&service=mail',
    }) as any;

    expect(result.title).toContain('client_id=public-client');
    expect(result.title).toContain('DSH=%5BREDACTED%5D');
    expect(result.title).toContain('State=%5BREDACTED%5D');
    expect(result.title).toContain('service=mail');
    expect(result.title).not.toContain('UPPERCASE_MARKER');
    expect(result.title).not.toContain('STATE_MARKER');
  });

  it('redacts credentials in commands, JSON, authorization, and embedded URLs', () => {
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

  it('preserves ordinary large text and proof paths while dropping inline image data', () => {
    const text = 'hello '.repeat(1000);
    const result = sanitizeToolResponseForStorage({
      content: [
        { type: 'text', text },
        {
          type: 'image',
          data: 'data:image/png;base64,iVBORw0KGgo='.repeat(200),
          screenshotPath: '/tmp/screenshot.png',
        },
      ],
    }) as any;

    expect(result.content[0].text).toBe(text);
    expect(result.content[1].data).toBeUndefined();
    expect(result.content[1].screenshotPath).toBe('/tmp/screenshot.png');
  });
});
