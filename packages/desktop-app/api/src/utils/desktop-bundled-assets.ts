import express, {type Express} from 'express';
import path from 'node:path';

/** Bundled UI files are public static resources. Mount these before the private
 * /assets API, whose authentication middleware otherwise consumes CSS/JS reads.
 * Missing files continue to the original authenticated asset router. */
export function mountDesktopBundledAssets(app: Pick<Express, 'use'>, distDir: string,
  packaged: boolean): void {
  const directories = packaged && distDir.includes('.asar')
    ? [distDir.replace('.asar', '.asar.unpacked'), distDir] : [distDir];
  for (const directory of directories) {
    app.use('/assets', express.static(path.join(directory, 'assets'), {
      index: false, dotfiles: 'deny', fallthrough: true, maxAge: 0,
      setHeaders: response => {
        response.setHeader('X-Aglit-Public-Bundle', '1');
        response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        response.setHeader('Pragma', 'no-cache');
      },
    }));
  }
  // The remote gateway may proxy only bundled UI files. Stop a missing public
  // asset here, before it can fall through to the private /assets router.
  app.use('/assets', (req, res, next) => {
    if (req.headers['x-aglit-public-bundle-only'] === '1') {
      res.status(404).end();
      return;
    }
    next();
  });
}
