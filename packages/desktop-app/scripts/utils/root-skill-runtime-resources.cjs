'use strict';

// Use the package's published resource manifest for staging, packaging and validation.
const fs = require('node:fs');
const path = require('node:path');
const packageRoot = path.resolve(__dirname, '../../../root-workspace');
function markdownResources(relative) {
  if (!relative.startsWith('skills/') || relative.split('/').some(part => part === '..')) return [];
  const file = path.join(packageRoot, relative), stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw Error('Root skill resources must be original regular files');
  if (stat.isDirectory()) return fs.readdirSync(file).sort().flatMap(name => markdownResources(relative + '/' + name));
  return stat.isFile() && relative.endsWith('.md') ? [relative] : [];
}
exports.rootSkillRuntimeResources = [...new Set(
  require('../../../root-workspace/package.json').files.flatMap(markdownResources)
)];

// Preserving adoption replaces only the service, while older sibling resources
// stay retained. Compile these reviewed, data-only instruction modules against
// their canonical resources instead of reading sibling Markdown at startup.
exports.rootSkillRuntimePlugin = packageDir => ({
  name: 'root-skill-runtime-content',
  setup(build) {
    const path = require('node:path');
    const root = path.resolve(packageDir, '../root-workspace');
    const modules = new Set(['agent-configuration.cjs', 'employee-email-setup.cjs',
      'completion-proof.cjs', 'music-creation.cjs', 'task-experiments.cjs', 'private-sites.cjs', 'device-control.cjs', 'storybook-avatar.cjs', 'public-skills.cjs']);
    build.onLoad({ filter: /\.cjs$/ }, args => {
      const file = path.resolve(args.path);
      if (path.dirname(file) !== root || !modules.has(path.basename(file))) return undefined;
      // Each selected module uses only fs/path to construct static public data.
      // Reload on watch rebuilds so edited canonical Markdown cannot stay cached.
      delete require.cache[require.resolve(file)];
      delete require.cache[require.resolve(path.join(root, 'public-skills.cjs'))];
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
