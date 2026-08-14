import fs from 'node:fs';
import path from 'node:path';

describe('authenticated app local proxy contract', () => {
  it('proxies hashed app-shell assets to the Public API that serves the login shell', () => {
    const config = fs.readFileSync(path.join(__dirname, '..', 'vite.config.app.ts'), 'utf8');
    const appAssetsProxy = config.slice(
      config.indexOf("'/app-assets':"),
      config.indexOf("'/__aglit-prod':")
    );

    expect(appAssetsProxy).toContain('target: localPublicApiTarget');
    expect(appAssetsProxy).toContain('changeOrigin: true');
  });
});
