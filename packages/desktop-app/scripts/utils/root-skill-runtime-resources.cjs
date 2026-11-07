'use strict';

// Use the package's published resource manifest for staging, packaging and validation.
exports.rootSkillRuntimeResources = require('../../../root-workspace/package.json').files.filter(
  file => /^skills\/[^/]+\/(?:[^/]+\/)*[^/]+\.md$/.test(file)
);

// Preserving adoption replaces only the service, while older sibling resources
// stay retained. Compile these reviewed, data-only instruction modules against
// their canonical resources instead of reading sibling Markdown at startup.
exports.rootSkillRuntimePlugin = packageDir => ({
  name: 'root-skill-runtime-content',
  setup(build) {
    const path = require('node:path');
    const root = path.resolve(packageDir, '../root-workspace');
    const modules = new Set(['agent-configuration.cjs', 'employee-email-setup.cjs',
      'completion-proof.cjs', 'music-creation.cjs', 'task-experiments.cjs', 'private-sites.cjs', 'device-control.cjs', 'storybook-avatar.cjs']);
    build.onLoad({ filter: /\.cjs$/ }, args => {
      const file = path.resolve(args.path);
      if (path.dirname(file) !== root || !modules.has(path.basename(file))) return undefined;
      // Each selected module uses only fs/path to construct static public data.
      // Reload on watch rebuilds so edited canonical Markdown cannot stay cached.
      delete require.cache[require.resolve(file)];
      const data = require(file);
      const contents = JSON.stringify(data, (_key, value) => {
        if (value === undefined || ['function', 'symbol', 'bigint'].includes(typeof value)) {
          throw Error('Root instruction module must export JSON data only');
        }
        return value;
      });
      return { contents: 'module.exports = ' + contents + ';', loader: 'js', resolveDir: root,
        watchFiles: [file, ...exports.rootSkillRuntimeResources.map(relative => path.join(root, relative))] };
    });
  },
});
