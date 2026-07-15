import { isViteDevRuntimeAssetPath } from './vite-dev-proxy-paths';

describe('isViteDevRuntimeAssetPath', () => {
  it.each([
    '/@vite/client',
    '/src/main.tsx',
    '/shared/provider-auth-sequences.json',
    '/node_modules/.vite-desktop/deps/react.js',
    '/assets/index.css',
  ])('proxies Vite runtime module path %s', pathname => {
    expect(isViteDevRuntimeAssetPath(pathname)).toBe(true);
  });

  it.each(['/chats/session-id', '/devices/device-id', '/remote-access/api/health'])(
    'does not classify application path %s as a Vite runtime module',
    pathname => {
      expect(isViteDevRuntimeAssetPath(pathname)).toBe(false);
    }
  );
});
