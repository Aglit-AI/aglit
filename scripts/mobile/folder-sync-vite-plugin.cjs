const path = require('node:path');
const { buildMobileFolderSync } = require('./build-folder-sync-browser.cjs');

/** Generate the ignored, lazy phone engine before Vite scans shared UI imports. */
function mobileFolderSyncPlugin() {
  const root = path.resolve(__dirname, '../..');
  let generation = Promise.resolve();
  const generate = () => generation = generation.catch(() => {}).then(() => buildMobileFolderSync({ quiet: true }));
  return {
    name: 'shared-mobile-folder-sync',
    resolveId(id) { if (id === 'virtual:aglit-mobile-folder-sync') return path.join(root, 'packages/runtime-ui/src/generated/mobile-folder-sync-engine.js'); },
    async configResolved() { await generate(); },
    configureServer(server) {
      const sources = [
        'packages/desktop-app/api/src/services/devices/folder-sync-core.cjs',
        'packages/desktop-app/api/src/services/devices/folder-sync-document.cjs',
        'scripts/mobile/folder-sync-browser/adapters.mjs', 'scripts/mobile/folder-sync-browser/entry.mjs',
        'scripts/mobile/folder-sync-browser/globals.mjs', 'scripts/mobile/folder-sync-browser/crypto.cjs',
      ].map(file => path.join(root, file));
      const owned = new Set(sources);
      server.watcher.add(sources);
      const changed = file => { if (owned.has(path.resolve(file))) void generate().catch(error => server.config.logger.error(error.message)); };
      server.watcher.on('change', changed);
      server.httpServer?.once('close', () => server.watcher.off('change', changed));
    },
  };
}
module.exports = { mobileFolderSyncPlugin };
