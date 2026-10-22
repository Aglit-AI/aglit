'use strict';
const path = require('node:path');

function geminiWorkerCompatibilityPlugin() {
  return {
    name: 'gemini-worker-dependency-compat',
    setup(build) {
      // Keep the legacy internal-to-public entry rewrite within its importer's
      // installed gaxios version, rather than rebasing it to the Desktop root.
      build.onResolve({ filter: /^gaxios\/build\/src\/common$/ }, args =>
        build.resolve('gaxios', { resolveDir: args.resolveDir, importer: args.importer,
          namespace: args.namespace, kind: args.kind }));
      // Each proper-lockfile instance retains its own signal-exit dependency.
      // Its v3 export is callable; v4 exposes the same operation as onExit.
      build.onResolve({ filter: /^signal-exit$/ }, args =>
        /[\\/]proper-lockfile[\\/]lib[\\/]lockfile\.js$/.test(args.importer)
          ? { path: args.importer + '.signal-exit-compat', namespace: 'aglit-compat' } : undefined);
      build.onLoad({ filter: /\.signal-exit-compat$/, namespace: 'aglit-compat' }, args => ({
        contents: "const signalExit = require('signal-exit'); module.exports = typeof signalExit === 'function' ? signalExit : signalExit.onExit;",
        loader: 'js', resolveDir: path.dirname(args.path),
      }));
    },
  };
}

module.exports = { geminiWorkerCompatibilityPlugin };
