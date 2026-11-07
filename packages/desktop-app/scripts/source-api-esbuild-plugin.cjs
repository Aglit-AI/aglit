"use strict";
const path = require('node:path');

// Only reviewed local source profiles use this boundary. Packaged releases keep
// their sealed bundle; source paths are never accepted by installed applications.
function sourceApiPlugin(packageDir) {
  const roots = ['api', 'electron'].map(name => path.join(packageDir, name) + path.sep);
  return {
    name: 'native-source-api-boundary',
    setup(build) {
      // Native state must have one logger and DI container. Renderer logging
      // remains bundled because sandboxed preloads cannot load Node packages.
      build.onResolve({filter: /^(?:electron-log(?:\/main)?|tsyringe|reflect-metadata)$/}, args =>
        ({path: args.path, external: true}));
      // This private source-owner check belongs to the original repository,
      // including its key verification. Never copy its registry into a bundle.
      build.onResolve({filter: /original-agle-pipeline-identity\.cjs$/}, args => {
        const file = path.resolve(args.resolveDir, args.path);
        return file === path.resolve(packageDir, '../pipeline-app/src/original-agle-pipeline-identity.cjs')
          ? {path: file, external: true} : undefined;
      });
      build.onResolve({filter: /^(?:\.\.?\/|@api\/)/}, async args => {
        if (args.pluginData?.nativeSourceResolved || args.kind === 'entry-point' ||
            args.importer !== path.join(packageDir, 'electron/main.ts')) return;
        const resolved = await build.resolve(args.path, {resolveDir: args.resolveDir,
          kind: args.kind, pluginData: {nativeSourceResolved: true}});
        if (resolved.errors.length || !roots.some(root => resolved.path.startsWith(root))) return;
        return {path: resolved.path, external: true};
      });
    },
  };
}
function sourceApiBanner() {
  return `if (process.type === 'browser') {
    const path = require('node:path'), fs = require('node:fs');
    const root = process.env.AGLIT_DEV_SOURCE_ROOT;
    if (!root || !path.isAbsolute(root) || fs.realpathSync(root) !== root)
      throw Error('Native source API requires its original canonical source');
    if (!require(path.join(root, 'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment())
      throw Error('Verified native source profile required');
    process.env.AGLIT_DEV_SOURCE_API = '1';
    process.env.TSX_TSCONFIG_PATH = path.join(root, 'packages/desktop-app/api/tsconfig.json');
    require('node:module').createRequire(path.join(root, 'package.json'))('tsx/cjs/api').register();
    for (const extension of ['.py', '.ps1', '.sh']) require.extensions[extension] = (module, file) => {
      module.exports = fs.readFileSync(file, 'utf8');
    };
  }`;
}
module.exports = {sourceApiPlugin, sourceApiBanner};
