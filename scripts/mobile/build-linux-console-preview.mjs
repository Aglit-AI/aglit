#!/usr/bin/env node
// Build the actual shared console renderer for the development Linux server.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, loadConfigFromFile } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const desktop = path.join(root, 'packages/desktop-app');
const outDir = path.resolve(process.argv[2] || path.join(desktop, 'dist-linux-console'));
if (fs.existsSync(outDir)) throw new Error('Use a new output directory for the console preview');
const origin = 'http://127.0.0.1:18976';
process.env.VITE_API_BASE_URL = `${origin}/__aglit-prod/remote-access/api`;
process.env.VITE_PUBLIC_API_BASE_URL = `${origin}/__aglit-prod/api`;
process.env.AGLIT_VITE_MAIN_ENTRY_ONLY = '1';
process.env.AGLIT_VITE_ENABLE_CHECKER = '0';
process.env.AGLIT_VITE_BUILD_OUT_DIR = outDir;
process.chdir(desktop);
const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, path.join(desktop, 'vite.config.ts'));
if (!loaded) throw new Error('Desktop renderer config is unavailable');
await build({
  ...loaded.config,
  configFile: false,
  root: desktop,
  publicDir: false,
  base: '/',
  build: {
    ...loaded.config.build,
    outDir,
    emptyOutDir: false,
    rolldownOptions: { ...loaded.config.build?.rolldownOptions, input: path.join(desktop, 'index.html') },
  },
});
const entry = path.join(outDir, 'index.html');
const html = fs.readFileSync(entry, 'utf8');
if (!html.includes('<head>')) throw new Error('Console HTML head is missing');
// Routing configuration only. No user/device IDs, tokens, or authenticated state.
const routing = { enabled: true, pageBasePath: '/', apiBasePath: '/__aglit-prod/remote-access/api', authReady: false };
const bootstrap = `<meta name="aglit-app-surface" content="remote"><script>window.__REMOTE_RUNTIME__=${JSON.stringify(routing)};window.__REMOTE_CHAT_API_BASE_PATH__=${JSON.stringify(routing.apiBasePath)};window.__REMOTE_CHAT_BASE_PATH__="/";window.__API_BASE_URL__=${JSON.stringify(`${origin}/__aglit-prod/remote-access/api`)};window.__AGLIT_DISABLE_CLOUDFLARE_ANALYTICS__=true;window.__AGLIT_DISABLE_GOOGLE_ANALYTICS__=true;</script>`;
fs.writeFileSync(entry, html.replace('<head>', `<head>${bootstrap}`));
for (const name of ['favicon.png', 'logo-icon.png', 'logo.png']) {
  const source = [path.join(desktop, 'public', name), path.join(root, 'packages/web-app/public', name)]
    .find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  if (source) fs.copyFileSync(source, path.join(outDir, name));
}
console.log(`Console preview built at ${outDir}`);
