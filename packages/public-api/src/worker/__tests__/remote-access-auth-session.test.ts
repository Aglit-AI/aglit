import {
  normalizeRemoteSessionResponseCookies,
  rewriteRemoteSessionSetCookie,
  splitSetCookieHeaderValue,
} from '../remote-access/auth-session';

describe('remote access session cookie normalization', () => {
  it('removes upstream scope and confines remote sessions to remote access', () => {
    expect(
      rewriteRemoteSessionSetCookie(
        'aglit_remote_session=abc123; Domain=tunnel.example.com; Path=/; HttpOnly; SameSite=Lax',
        'https://app.aglit.ai/remote-access/user/api/chats/active'
      )
    ).toBe(
      'aglit_remote_session=abc123; HttpOnly; Path=/remote-access; SameSite=Strict; Secure'
    );
  });

  it('splits collapsed cookies without splitting an Expires timestamp', () => {
    expect(
      splitSetCookieHeaderValue(
        'aglit_public_chat_session=chat123; Expires=Wed, 21 Oct 2015 07:28:00 GMT; Path=/, aglit_remote_session=remote123; Path=/'
      )
    ).toEqual([
      'aglit_public_chat_session=chat123; Expires=Wed, 21 Oct 2015 07:28:00 GMT; Path=/',
      'aglit_remote_session=remote123; Path=/',
    ]);
  });

  it('normalizes both public chat and remote session cookies', () => {
    const headers = new Headers({
      'set-cookie':
        'aglit_public_chat_session=chat123; Domain=tunnel.example.com; Path=/; HttpOnly; SameSite=Lax, aglit_remote_session=remote123; Domain=tunnel.example.com; Path=/; HttpOnly; SameSite=Lax',
    });

    normalizeRemoteSessionResponseCookies(
      headers,
      'https://app.aglit.ai/remote-access/user/api/chats/active'
    );

    const normalized = headers.get('set-cookie') ?? '';
    expect(normalized).toContain('aglit_public_chat_session=chat123');
    expect(normalized).toContain('aglit_remote_session=remote123');
    expect(normalized).not.toContain('Domain=tunnel.example.com');
    expect(normalized.match(/Path=\/remote-access/g)).toHaveLength(2);
  });
});
