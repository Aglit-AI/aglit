import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { createDesktopReleaseWorker } from '../desktop-release-worker';
const app = createDesktopReleaseWorker({ requireAuth: async (c, next) => {
  if (!c.req.header('Authorization')) return c.json({ error: 'Unauthorized' }, 401);
  await next();
}});
const root = 'https://console.aglit.app/me/desktop/releases/mac';
const release = { tag_name: 'v1.2.3', assets: [
  { name: 'App-1.2.3.dmg', url: 'https://api.github.com/repos/Aglit-AI/desktop-app-release-mac/releases/assets/1' },
  { name: 'App-1.2.3.zip', url: 'https://api.github.com/repos/Aglit-AI/desktop-app-release-mac/releases/assets/2', browser_download_url: 'https://github.com/private/zip' },
  { name: 'latest-mac.yml', url: 'https://api.github.com/repos/Aglit-AI/desktop-app-release-mac/releases/assets/3' },
] };
afterEach(() => { jest.restoreAllMocks(); });
describe('GitHub release downloads', () => {
  it('uses GitHub by default when R2 has no release', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(release)));
    const response = await app.request(root, { headers: { Authorization: 'Bearer user' } }, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ assetName: 'App-1.2.3.dmg' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('GitHub storage bypasses stale R2 releases', async () => {
    const get = jest.fn<() => Promise<null>>().mockResolvedValue(null);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(release)));
    const response = await app.request(root, { headers: { Authorization: 'Bearer user' } }, { PUBLIC_API_DESKTOP_RELEASE_STORAGE: 'github', AGLIT_ARTIFACTS: { get } as any });
    expect(response.status).toBe(200); expect(get).not.toHaveBeenCalled();
  });
  it('R2 storage prevents GitHub fallback', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    const response = await app.request(root, { headers: { Authorization: 'Bearer user' } }, { PUBLIC_API_DESKTOP_RELEASE_STORAGE: 'r2' });
    expect(response.status).toBe(404); expect(fetch).not.toHaveBeenCalled();
  });
  it('explicitly disabled fallback never fetches GitHub', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    const response = await app.request(root, { headers: { Authorization: 'Bearer user' } }, { PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK: '0' });
    expect(response.status).toBe(404); expect(fetch).not.toHaveBeenCalled();
  });
  it('requires authentication before fetching release information', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');
    expect((await app.request(root)).status).toBe(401); expect(fetch).not.toHaveBeenCalled();
  });
  it('downloads private assets through the authenticated GitHub API', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(release))).mockResolvedValueOnce(new Response('zip'));
    const response = await app.request(root + '/assets/App-1.2.3.zip', { headers: { Authorization: 'Bearer user' } }, { PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN: 'test-secret' });
    expect(await response.text()).toBe('zip');
    expect(fetch.mock.calls[1][0]).toBe(release.assets[1].url);
    expect(fetch.mock.calls[1][1]?.headers).toMatchObject({ Authorization: 'Bearer test-secret', Accept: 'application/octet-stream' });
  });
  it('rewrites GitHub updater manifests to authenticated download routes', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(release))).mockResolvedValueOnce(new Response('version: 1.2.3\nfiles:\n  url: App-1.2.3.zip\n'));
    const response = await app.request(root + '/latest-mac.yml', { headers: { Authorization: 'Bearer user' } }, { PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN: 'test-secret' });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('/api/users/me/desktop/releases/mac/assets/App-1.2.3.zip');
    expect(fetch.mock.calls[1][0]).toBe(release.assets[2].url);
  });
});
