import { googleOauthBaseUrls } from './google-oauth-endpoint';
describe('Google OAuth runtime routing', () => {
  it('pins explicit configuration without cross-runtime fallthrough', () => {
    expect(
      googleOauthBaseUrls({ AGLIT_OAUTH_BASE_URL: 'http://127.0.0.1:49117', SERVER_PORT: '55217' })
    ).toEqual(['http://127.0.0.1:49117']);
  });
  it('uses the active runtime endpoint or port before legacy defaults', () => {
    expect(googleOauthBaseUrls({ AGLIT_SDK_HTTP_BASE_URL: 'http://127.0.0.1:55217/' })).toEqual([
      'http://127.0.0.1:55217',
    ]);
    expect(googleOauthBaseUrls({ SERVER_PORT: '55217' })).toEqual(['http://127.0.0.1:55217']);
  });
  it('rejects malformed endpoint configuration without contacting another app', () => {
    expect(() => googleOauthBaseUrls({ AGLIT_OAUTH_BASE_URL: 'file:///tmp/oauth' })).toThrow();
    expect(() => googleOauthBaseUrls({ SERVER_PORT: '99999' })).toThrow();
  });
});
