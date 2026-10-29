import { Hono } from 'hono';
import { customerHostStore } from '../../../host-setup-shared/src/contracts/customer-host-store.cjs';

/** Fixed public store metadata only. Legacy artifact paths never contact storage. */
export const createPublicCustomerDownloadWorker = (): Hono => {
  const app = new Hono();
  for (const platform of ['mac', 'windows'] as const) {
    const base = '/api/downloads/customer/' + platform;
    app.get(base, c => {
      c.header('Cache-Control', 'no-store');
      if (new URL(c.req.url).search) return c.json({ error: 'Bad Request' }, 400);
      return c.json({ success: true, platform, ...customerHostStore(platform) });
    });
    app.get(`${base}/versions/:version/assets/:assetName`, c => {
      c.header('Cache-Control', 'no-store');
      const version = c.req.param('version');
      const name = c.req.param('assetName');
      if (new URL(c.req.url).search || !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(version) ||
          !(platform === 'windows'
            ? /^(customer-installer-windows\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-windows-x64\.exe)$/
            : /^(customer-installer\.json|Aglit\.Customer-[0-9]+\.[0-9]+\.[0-9]+-mac-arm64\.dmg)$/).test(name)) {
        return c.json({ error: 'Bad Request' }, 400);
      }
      return c.json({ error: 'Host installers are distributed through app stores', ...customerHostStore(platform) }, 410);
    });
  }
  app.get('/api/downloads/customer/mac/factories/:archiveName', c => {
    c.header('Cache-Control', 'no-store');
    if (new URL(c.req.url).search || !/^[a-f0-9]{64}\.tvm$/.test(c.req.param('archiveName'))) {
      return c.json({ error: 'Bad Request' }, 400);
    }
    return c.json({ error: 'Factory archive distribution retired' }, 410);
  });
  return app;
};
