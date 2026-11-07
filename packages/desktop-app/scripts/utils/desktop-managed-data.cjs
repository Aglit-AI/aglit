'use strict';

const path = require('node:path');
const fs = require('node:fs');

function assertWindowsReleaseInputCoverage(packageDir, files) {
  if (process.platform !== 'win32' || process.env.NODE_ENV !== 'production' ||
      process.env.AGLIT_GITHUB_RELEASE !== '1' || process.env.AGLIT_GITHUB_RELEASE_PACKAGE !== 'desktop-app') return;
  const root = path.resolve(packageDir, '../..');
  const { releaseInputs, assertReleaseInputCoverage } = require('../../../../scripts/deploy/package-release-inputs.cjs');
  const inputs = releaseInputs('desktop-app', 'win', relative => JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8')));
  const authored = files.map(file => {
    const relative = path.relative(root, path.resolve(file)).split(path.sep).join('/');
    if (relative.split('/').includes('node_modules')) return null;
    return relative;
  }).filter(file => file !== null);
  if (authored.length) assertReleaseInputCoverage(inputs, authored);
}

// Enforce the shared Desktop compiler boundary: private deployment inventory
// must never become application configuration or an authorization fallback.
function desktopManagedDataPlugin(packageDir) {
  return { name: 'desktop-private-input-guard', setup(build) {
    build.onEnd(result => {
      if (result.errors.length) return;
      const inputs = result.metafile && Object.keys(result.metafile.inputs);
      if (!inputs) {
        if (process.platform === 'win32' && process.env.NODE_ENV === 'production' &&
            process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app') {
          throw new Error('Windows release compiler input metadata required');
        }
        return;
      }
      const directory = build.initialOptions.absWorkingDir || process.cwd();
      assertWindowsReleaseInputCoverage(packageDir, inputs.map(file => path.resolve(directory, file)));
    });
    const publicPipeline = require('./desktop-public-pipeline.cjs').publicPipelineModules(packageDir);
    build.onLoad({ filter: /(?:legacy-pipeline-custody|legacy-pipeline-remote-evidence|original-agle-launch-context|original-windows-launch-context)\.cjs$/ }, args => {
      const contents = publicPipeline.get(path.resolve(args.path));
      return contents === undefined ? undefined : { contents, loader: 'js', resolveDir: path.dirname(args.path) };
    });
    const privateDataRoot = path.resolve(packageDir, '../pipeline-app/data');
    build.onResolve({ filter: /\.json$/ }, args => {
      const resolved = path.resolve(args.resolveDir, args.path);
      if (resolved.startsWith(privateDataRoot + path.sep)) throw new Error('Private deployment inventory cannot be compiled into Desktop');
      return undefined;
    });
  } };
}

function assertNoPrivateManagedData(metafile) {
  for (const file of Object.keys(metafile.inputs)) {
    const normalized = file.split(path.sep).join('/');
    if (normalized.includes('/pipeline-app/workspaces/') ||
        normalized.includes('/pipeline-app/data/')) {
      throw new Error('Private workspace data entered the desktop runtime closure');
    }
  }
}

module.exports = { desktopManagedDataPlugin, assertNoPrivateManagedData, assertWindowsReleaseInputCoverage };
