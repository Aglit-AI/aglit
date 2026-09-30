const fs = require('node:fs');
const path = require('node:path');
const { createRequire, isBuiltin } = require('node:module');
const { buildSync } = require('esbuild');

// Tool exports must load outside the repository. Bundle declared npm dependencies
// into local ESM/CommonJS modules, retaining Node builtin imports and package licenses.
function copyRuntimeDependencies(sourceDir, targetDir) {
  const manifest = path.join(sourceDir, 'runtime-dependencies.json');
  if (!fs.existsSync(manifest)) return;
  const names = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' ||
      !/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) || name.startsWith('.'))) {
    throw new Error(`Invalid tool runtime dependency manifest: ${manifest}`);
  }
  // Validate emitted imports before writing any vendor bundle. An undeclared npm
  // import may work beside repository node_modules but cannot run on a device.
  const ts = require('typescript');
  const inspect = dir => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      if (item.isDirectory()) { if (!['vendor', 'node_modules'].includes(item.name)) inspect(file); continue; }
      if (!item.isFile() || (!/\.(m?js|cjs)$/.test(item.name) || /\.(test|spec)\.(m?js|cjs)$/.test(item.name))) continue;
      const ast = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      const check = specifier => {
        if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || isBuiltin(specifier)) return;
        if (!names.includes(specifier)) throw new Error(
          `Undeclared tool runtime dependency ${JSON.stringify(specifier)} in ${file}; add the exact import to ${manifest}`);
      };
      const visit = node => {
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
          check(node.moduleSpecifier.text);
        if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]) &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')))
          check(node.arguments[0].text);
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
  };
  inspect(targetDir);
  const resolve = createRequire(path.join(sourceDir, '__tool_dependencies.cjs'));
  for (const name of names) {
    const entry = resolve.resolve(name);
    const outfile = path.join(targetDir, 'vendor', `${name.replace('/', '-')}.cjs`);
    buildSync({ entryPoints: [entry], outfile, bundle: true, platform: 'node',
      format: 'cjs', target: 'node22', legalComments: 'inline' });
    // Resolve ESM through the package's import condition, not require.resolve's
    // CommonJS condition. A CJS entry rebundled as ESM can lose named exports.
    buildSync({ stdin: { contents: `import * as dependency from ${JSON.stringify(name)};
      export * from ${JSON.stringify(name)};
      export default 'default' in dependency ? Reflect.get(dependency, 'default') : dependency;`,
      resolveDir: sourceDir, sourcefile: '__tool_dependency_import.mjs', loader: 'js' },
      outfile: outfile.replace(/\.cjs$/, '.mjs'), bundle: true, platform: 'node',
      format: 'esm', target: 'node22', legalComments: 'inline',
      banner: { js: "import { createRequire as __toolCreateRequire } from 'node:module'; const require = __toolCreateRequire(import.meta.url);" } });
    let root = path.dirname(entry);
    while (!fs.existsSync(path.join(root, 'package.json'))) root = path.dirname(root);
    for (const file of fs.readdirSync(root).filter(file => /^(license|notice)(\.|$)/i.test(file))) {
      fs.copyFileSync(path.join(root, file), `${outfile}.${file}`);
    }
    const walk = dir => {
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, item.name);
        if (item.isDirectory()) { if (!['vendor', 'node_modules'].includes(item.name)) walk(file); continue; }
        if (!item.isFile() || (!/\.(m?js|cjs)$/.test(item.name) || /\.(test|spec)\.(m?js|cjs)$/.test(item.name))) continue;
        const source = fs.readFileSync(file, 'utf8');
        const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        const replacements = [];
        const replace = (literal, format) => {
          if (!literal || !ts.isStringLiteral(literal) || literal.text !== name) return;
          const output = format === 'cjs' ? outfile : outfile.replace(/\.cjs$/, '.mjs');
          let relative = path.relative(path.dirname(file), output).split(path.sep).join('/');
          if (!relative.startsWith('.')) relative = './' + relative;
          replacements.push({ start: literal.getStart(ast), end: literal.end, text: JSON.stringify(relative) });
        };
        const visit = node => {
          if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) replace(node.moduleSpecifier, 'esm');
          if (ts.isCallExpression(node) && node.arguments.length === 1) {
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword) replace(node.arguments[0], 'esm');
            else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') replace(node.arguments[0], 'cjs');
          }
          ts.forEachChild(node, visit);
        };
        visit(ast);
        let rewritten = source;
        for (const replacement of replacements.sort((a, b) => b.start - a.start))
          rewritten = rewritten.slice(0, replacement.start) + replacement.text + rewritten.slice(replacement.end);
        if (rewritten !== source) fs.writeFileSync(file, rewritten);
      }
    };
    walk(targetDir);
  }
}
module.exports = { copyRuntimeDependencies };
