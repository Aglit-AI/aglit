const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { buildSync } = require('esbuild');

// Tool exports must load outside the repository. Bundle declared npm dependencies
// into local CommonJS modules, retaining Node builtin imports and package licenses.
function copyRuntimeDependencies(sourceDir, targetDir) {
  const manifest = path.join(sourceDir, 'runtime-dependencies.json');
  if (!fs.existsSync(manifest)) return;
  const names = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' ||
      !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) || name.startsWith('.'))) {
    throw new Error(`Invalid tool runtime dependency manifest: ${manifest}`);
  }
  const resolve = createRequire(path.join(sourceDir, '__tool_dependencies.cjs'));
  for (const name of names) {
    const entry = resolve.resolve(name);
    const outfile = path.join(targetDir, 'vendor', `${name.replace('/', '-')}.cjs`);
    buildSync({ entryPoints: [entry], outfile, bundle: true, platform: 'node',
      format: 'cjs', target: 'node22', legalComments: 'inline' });
    let root = path.dirname(entry);
    while (!fs.existsSync(path.join(root, 'package.json'))) root = path.dirname(root);
    for (const file of fs.readdirSync(root).filter(file => /^(license|notice)(\.|$)/i.test(file))) {
      fs.copyFileSync(path.join(root, file), `${outfile}.${file}`);
    }
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`(['"])${escaped}\\1`, 'g');
    const walk = dir => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        if (item.isDirectory()) { if (item.name !== 'vendor') walk(file); continue; }
        if (!item.isFile() || !/\.(m?js|cjs)$/.test(item.name)) continue;
        let relative = path.relative(path.dirname(file), outfile).split(path.sep).join('/');
        if (!relative.startsWith('.')) relative = './' + relative;
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(pattern, JSON.stringify(relative)));
      }
    };
    walk(targetDir);
  }
}
module.exports = { copyRuntimeDependencies };
