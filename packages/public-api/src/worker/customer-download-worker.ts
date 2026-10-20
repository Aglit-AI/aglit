import { Hono, type Context } from 'hono';
import { fetchGitHubCustomerRelease, type CustomerGitHubEnv } from './customer-github-release';
import { createCustomerFactoryDownloadWorker } from './customer-factory-download';

type CustomerDownloadContext = Context<{ Bindings: CustomerGitHubEnv }>;

/** Public exception exposes only publisher-admitted customer downloads, never fleet/user data. */
export const createPublicCustomerDownloadWorker = (): Hono<{ Bindings: CustomerGitHubEnv }> => {
  const app = new Hono<{ Bindings: CustomerGitHubEnv }>();
  app.route('/', createCustomerFactoryDownloadWorker());
  for (const target of ['mac', 'win'] as const) {
  const windows = target === 'win';
  const base = '/api/downloads/customer/' + (windows ? 'windows' : 'mac');
  const manifestName = windows ? 'customer-installer-windows.json' : 'customer-installer.json';
  const admitted = (c: CustomerDownloadContext) =>
    fetchGitHubCustomerRelease(c.env, target, c.req.param('version'));
  app.get(base, async c => {
    if (new URL(c.req.url).search) return c.json({ error: 'Bad Request' }, 400);
    const release = await admitted(c);
    if (!release) return c.json({ error: 'Not Found' }, 404);
    const assets = release.assets.filter(asset =>
      asset.name === release.manifest.fileName || asset.name === manifestName);
    if (assets.length !== 2 || assets.some(asset => !Number.isSafeInteger(asset.size) || (asset.size ?? 0) <= 0 || typeof asset.contentType !== 'string')) {
      return c.json({ error: 'Not Found' }, 404);
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ success: true, platform: target, tagName: release.tagName,
      assets: assets.map(({ name, size, contentType }) => ({ name, size, contentType })) });
  });
  app.get(`${base}/versions/:version/assets/:assetName`, async c => {
    const version = c.req.param('version');
    const name = c.req.param('assetName');
    if (new URL(c.req.url).search || !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version) ||
        !(windows
          ? /^(customer-installer-windows\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-windows-x64\.exe)$/
          : /^(customer-installer\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-mac-arm64\.dmg)$/).test(name)) {
      return c.json({ error: 'Bad Request' }, 400);
    }
    const release = await admitted(c);
    if (!release || release.tagName !== version ||
        (name !== manifestName && name !== release.manifest.fileName)) {
      return c.json({ error: 'Not Found' }, 404);
    }
    if (name === manifestName) {
      c.header('Cache-Control', 'no-store');
      return c.json(release.manifest);
    }
    // The admitted receipt pins this exact filename/version; no asset-provided URL.
    c.header('Cache-Control', 'no-store');
    return c.redirect(release.assetUrl(name), 302);
  });
  }
  return app;
};
