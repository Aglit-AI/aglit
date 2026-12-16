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
      // The source API initializes this module's registered device identity.
      // Native routing must read that same instance instead of a bundled copy.
      build.onResolve({filter: /^@aglit-ai\/runtime-api\/node\/conversations\/session-config-utils$/}, args =>
        args.importer === path.join(packageDir, 'electron/main.ts')
          ? {path: args.path, external: true} : undefined);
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
// The tree this generation was compiled from. It is the canonical checkout,
// except when the Dev watcher fell back to the profile's committed-source
// snapshot (scripts/dev/committed-source-snapshot.cjs). That generation's
// external API modules live in the snapshot, so its loader, tsconfig and
// dependencies must come from the snapshot too; otherwise tsx compiles them
// without the API tsconfig (no decorators). Any other build root keeps the
// canonical source, exactly as before.
function sourceModuleRootExpression(sourceRootExpression) {
  const buildRoot = path.resolve(__dirname, '../../..');
  return `((sourceRoot) => {
    const path = require('node:path'), fs = require('node:fs'), built = ${JSON.stringify(buildRoot)};
    const profile = process.env.AGLIT_DEV_COMPUTER_USE_ROOT;
    if (built === sourceRoot || !profile || !path.isAbsolute(profile) ||
        built !== path.join(profile, 'committed-source') || fs.realpathSync(built) !== built) return sourceRoot;
    return built;
  })(${sourceRootExpression})`;
}
function sourceApiBanner() {
  return `if (process.type === 'browser') {
    const path = require('node:path'), fs = require('node:fs');
    const root = process.env.AGLIT_DEV_SOURCE_ROOT;
    if (!root || !path.isAbsolute(root) || fs.realpathSync(root) !== root)
      throw Error('Native source API requires its original canonical source');
    if (!require(path.join(root, 'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment())
      throw Error('Verified native source profile required');
    const moduleRoot = ${sourceModuleRootExpression('root')};
    process.env.AGLIT_DEV_SOURCE_API = '1';
    process.env.TSX_TSCONFIG_PATH = path.join(moduleRoot, 'packages/desktop-app/api/tsconfig.json');
    const nativeSourceResolve = require('node:module')._resolveFilename;
    require('node:module').createRequire(path.join(moduleRoot, 'package.json'))('tsx/cjs/api').register();
    require('node:module').createRequire(path.join(moduleRoot, 'package.json'))('tsx/esm/api').register({
      tsconfig: process.env.TSX_TSCONFIG_PATH
    });
    require(path.join(moduleRoot, 'scripts/dev/native-source-module-loader.cjs')).installNativeSourceModuleLoader(root, { nativeResolve: nativeSourceResolve, moduleRoot, outputDirectory: __dirname });
    for (const extension of ['.py', '.ps1', '.sh']) require.extensions[extension] = (module, file) => {
      module.exports = fs.readFileSync(file, 'utf8');
    };
  }`;
}
// External source modules execute through the native loader, so they do not
// appear in the sealed bundle's input list. Record their compiler graph too.
async function recordSourceApiInputs(esbuild, result, packageDir, external, outputDirectory) {
  if (!process.env.AGLIT_DEV_SOURCE_INPUTS_FILE) return;
  const sourceRoot = path.resolve(packageDir, '../..');
  const entries = [...new Set(Object.values(result.metafile.outputs).flatMap(output =>
    output.imports.filter(entry => entry.external && path.isAbsolute(entry.path) &&
      entry.path.startsWith(sourceRoot + path.sep) && !entry.path.split(path.sep).includes('node_modules'))
      .map(entry => entry.path)))];
  if (!entries.length) throw Error('Native source API input graph unavailable');
  // The watcher only needs the union of inputs. Emit one in-memory bundle
  // so shared dependencies are not printed separately for every entry.
  const graphEntry = {
    name: 'source-graph-roots',
    setup(build) {
      build.onResolve({filter: /^source-graph-roots$/}, () => ({
        path: 'roots', namespace: 'source-graph-roots',
      }));
      build.onLoad({filter: /^roots$/, namespace: 'source-graph-roots'}, () => ({
        contents: entries.map(entry => `import ${JSON.stringify(entry)};`).join('\n'),
        resolveDir: sourceRoot,
        loader: 'js',
      }));
    },
  };
  const options = {entryPoints: ['source-graph-roots'], absWorkingDir: sourceRoot, bundle: true,
    write: false, metafile: true, packages: 'external', platform: 'node', format: 'cjs',
    target: 'node20', outdir: path.join(sourceRoot, '.unused-source-graph'), outbase: sourceRoot,
    loader: {'.py': 'text', '.sh': 'text', '.ps1': 'text'}, external,
    plugins: [graphEntry], treeShaking: false, logLevel: 'silent'};
  const graph = await esbuild.build(options);
  require('../../../scripts/dev/development-source-inputs.cjs').recordDevelopmentInputs(graph, options);
  if (process.platform === 'win32' && outputDirectory) {
    try {
      const {prepareSourceTransforms} = require('../../../scripts/dev/native-source-module-loader.cjs');
      await prepareSourceTransforms(Object.keys(graph.metafile.inputs), sourceRoot, outputDirectory);
    } catch {
      console.warn('[native-source] Using on-demand transforms for this generation');
    }
  }
}
module.exports = {sourceApiPlugin, sourceApiBanner, sourceModuleRootExpression, recordSourceApiInputs};
