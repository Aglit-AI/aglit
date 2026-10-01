import { buildRemoteWorkspaceHomepageLoginUrl } from './remoteWorkspaceAuthRedirect';

test('console login opens the homepage dialog and keeps the exact employee chat', () => {
  const path = '/employees/6ff440cb793a8849/chats/c5699dba-9fb4-44f2-b65a-b7585e496098';
  const result = new URL(
    buildRemoteWorkspaceHomepageLoginUrl(
      `https://console.aglit.ai/?login=1&redirectTo=${encodeURIComponent(path)}`
    )
  );
  expect(result.origin).toBe('https://aglit.ai');
  expect(result.searchParams.get('login')).toBe('1');
  expect(result.searchParams.get('redirectTo')).toBe(`https://console.aglit.ai${path}`);
});

test('external and executable return destinations never pass through homepage login', () => {
  for (const destination of [
    'https://evil.example/steal',
    'javascript:alert(1)',
    '//evil.example/',
  ]) {
    const result = new URL(
      buildRemoteWorkspaceHomepageLoginUrl(
        `https://console.aglit.ai/?login=1&redirectTo=${encodeURIComponent(destination)}`
      )
    );
    expect(result.searchParams.get('redirectTo')).toBe('https://console.aglit.ai/');
  }
});

test('local console uses the local homepage with the same return path', () => {
  const result = new URL(
    buildRemoteWorkspaceHomepageLoginUrl('https://console.aglit.app/employees/milly/chats/chat')
  );
  expect(result.origin).toBe('https://aglit.app');
  expect(result.searchParams.get('redirectTo')).toBe(
    'https://console.aglit.app/employees/milly/chats/chat'
  );
});

test('loopback desktop Vite uses the configured HTTPS local homepage for login', () => {
  const currentUrl = 'http://127.0.0.1:5174/setup/local-employee';
  const result = new URL(buildRemoteWorkspaceHomepageLoginUrl(currentUrl));

  expect(result.origin).toBe('https://aglit.app');
  expect(result.searchParams.get('login')).toBe('1');
  expect(result.searchParams.get('redirectTo')).toBe(currentUrl);
});

test('vanity legacy links normalize through the homepage rather than console login', () => {
  for (const suffix of ['ai', 'app']) {
    const result = new URL(
      buildRemoteWorkspaceHomepageLoginUrl(
        `https://anthropic.aglit.${suffix}/remote-access?workspaceId=workspace123&deviceId=device123&surface=home`
      )
    );
    expect(result.origin).toBe(`https://aglit.${suffix}`);
    expect(result.searchParams.get('login')).toBe('1');
    expect(result.searchParams.get('redirectTo')).toBe(
      `https://anthropic.aglit.${suffix}/employees/device123/chats`
    );
  }
});
