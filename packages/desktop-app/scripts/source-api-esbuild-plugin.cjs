"use strict";
const path = require('node:path');

// Only reviewed local source profiles use this boundary. Packaged releases keep
// their sealed bundle; source paths are never accepted by installed applications.
function sourceApiPlugin(packageDir) {
  const roots = ['api', 'electron'].map(name => path.join(packageDir, name) + path.sep);
  return {
    name: 'native-source-api-boundary',
    setup(build) {
      build.onLoad({filter: /[\\/]electron[\\/]main\.ts$/}, args => {
        const fs=require('node:fs');
        const {rewriteWorkspaceDynamicImports}=require('../../../scripts/dev/native-source-module-loader.cjs');
        return {contents:rewriteWorkspaceDynamicImports(fs.readFileSync(args.path,'utf8'),args.path),
          loader:'ts',resolveDir:path.dirname(args.path)};
      });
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
    require('node:module').createRequire(path.join(root, 'package.json'))('tsx/esm/api').register({
      tsconfig: process.env.TSX_TSCONFIG_PATH
    });
    require(path.join(root, 'scripts/dev/native-source-module-loader.cjs')).installNativeSourceModuleLoader(root);
    for (const extension of ['.py', '.ps1', '.sh']) require.extensions[extension] = (module, file) => {
      module.exports = fs.readFileSync(file, 'utf8');
    };
  }`;
}
// External source modules execute through the native loader, so they do not
// appear in the sealed bundle's input list. Record their compiler graph too.
async function recordSourceApiInputs(esbuild, result, packageDir, external) {
  if (!process.env.AGLIT_DEV_SOURCE_INPUTS_FILE) return;
  const sourceRoot = path.resolve(packageDir, '../..');
  const entries = [...new Set(Object.values(result.metafile.outputs).flatMap(output =>
    output.imports.filter(entry => entry.external && path.isAbsolute(entry.path) &&
      entry.path.startsWith(sourceRoot + path.sep) && !entry.path.split(path.sep).includes('node_modules'))
      .map(entry => entry.path)))];
  if (!entries.length) throw Error('Native source API input graph unavailable');
  const graphEntries = entries.filter(file => !file.endsWith('/original-agle-pipeline-identity.cjs'));
  const options = {entryPoints: graphEntries, absWorkingDir: sourceRoot, bundle: true,
    write: false, metafile: true, packages: 'external', platform: 'node', format: 'cjs',
    target: 'node20', outdir: path.join(sourceRoot, '.unused-source-graph'), outbase: sourceRoot,
    loader: {'.py': 'text', '.sh': 'text', '.ps1': 'text'}, external,
    plugins: [{name: 'source-graph-native-owner-boundary', setup(build) {
      build.onResolve({filter: /original-agle-pipeline-identity\.cjs$/}, args =>
        ({path: path.resolve(args.resolveDir, args.path), external: true}));
    }}], logLevel: 'silent'};
  const graph = await esbuild.build(options);
  require('../../../scripts/dev/development-source-inputs.cjs').recordDevelopmentInputs(graph, options);
}
module.exports = {sourceApiPlugin, sourceApiBanner, recordSourceApiInputs};
