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
        response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        response.setHeader('Pragma', 'no-cache');
      },
    }));
  }
}
