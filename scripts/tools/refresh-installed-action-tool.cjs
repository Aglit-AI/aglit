#!/usr/bin/env node
// Run with Node 24: node scripts/tools/refresh-installed-action-tool.cjs ...
const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const { parse } = require('acorn');
const { refreshActionToolsContent } = require('../../packages/desktop-app/api/src/services/tool/action-tools-content-refresh.cjs');
const values = new Map();
let apply = false;
for (const arg of process.argv.slice(2)) {
  if (arg === '--apply' && !apply) { apply = true; continue; }
  const match = arg.match(/^--(source-tool|user-data|package|tool|expected-target-sha256|provenance)=(.+)$/);
  if (!match || values.has(match[1])) throw new Error(`Unknown or duplicate argument: ${arg}`);
  values.set(match[1], match[2]);
}
for (const key of ['source-tool', 'user-data', 'package', 'tool', 'provenance']) {
  if (!values.get(key)) throw new Error(`Required: --${key}=...`);
}
const packageId = values.get('package');
const toolId = values.get('tool');
if (!['tools', 'app-tools', 'device-tools'].includes(packageId) || !/^custom_[a-zA-Z0-9_-]+$/.test(toolId)) {
  throw new Error('Select one custom tool in tools, app-tools or device-tools');
}
if (apply && !values.has('expected-target-sha256')) throw new Error('--apply requires the inspected --expected-target-sha256');
const sourceRoot = path.resolve(values.get('source-tool'));
const sourceRealRoot = fs.realpathSync(sourceRoot);
const userData = path.resolve(values.get('user-data'));
const targetRoot = path.join(userData, 'action-tools', packageId, toolId);
const metadata = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'metadata.json'), 'utf8'));
if (metadata.storagePath !== `${packageId}/${toolId}` || metadata.entryPoint !== 'main.js') {
  throw new Error('Source metadata must match the selected installed tool and executable main.js');
}
// A scoped refresh cannot change parent bridges. Require a self-contained reviewed
// artifact, including every relative JS import, before touching installed bytes.
// Fold only literal string concatenation; never execute artifact code to resolve it.
const staticString = (node) => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticString(node.left);
    const right = staticString(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
};
const validateImports = (file, code) => {
  const nodes = [parse(code, { ecmaVersion: 'latest', sourceType: 'module', allowReturnOutsideFunction: true })];
  while (nodes.length) {
    const node = nodes.pop();
    const requireMember = node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
      node.callee.object.type === 'Identifier' && node.callee.object.name === 'require';
    const memberName = requireMember && (node.callee.computed ? staticString(node.callee.property) : node.callee.property.name);
    if (requireMember && node.callee.computed && memberName !== 'resolve') {
      throw new Error(`Scoped artifact has an unsupported computed require member call: ${path.relative(sourceRoot, file)}`);
    }
    let specifier;
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)) {
      specifier = node.source;
    } else if (node.type === 'CallExpression' &&
        (node.callee.type === 'Identifier' && node.callee.name === 'require' ||
         requireMember && memberName === 'resolve')) {
      if (node.arguments.length !== 1) throw new Error(`Scoped artifact has an unresolved dynamic import: ${path.relative(sourceRoot, file)}`);
      specifier = node.arguments[0];
    }
    if (specifier) {
      const value = staticString(specifier);
      if (value === undefined) throw new Error(`Scoped artifact has an unresolved dynamic import: ${path.relative(sourceRoot, file)}`);
      if (!isBuiltin(value)) {
        const resolved = path.resolve(path.dirname(file), value);
        if (!value.startsWith('.') || !resolved.startsWith(`${sourceRoot}${path.sep}`) ||
            ![resolved, `${resolved}.js`, `${resolved}.json`, path.join(resolved, 'index.js')].some(candidate =>
              fs.existsSync(candidate) && fs.statSync(candidate).isFile() &&
              fs.realpathSync(candidate).startsWith(`${sourceRealRoot}${path.sep}`))) {
          throw new Error(`Scoped artifact has an external or missing relative import: ${path.relative(sourceRoot, file)} -> ${value}`);
        }
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) nodes.push(...child.filter(value => value?.type));
      else if (child?.type) nodes.push(child);
    }
  }
};
const visit = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Scoped artifacts must not contain symlinks');
    if (entry.isDirectory()) { visit(file); continue; }
    if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
    const code = fs.readFileSync(file, 'utf8');
    validateImports(file, code);
  }
};
visit(sourceRoot);
if (!fs.statSync(path.join(sourceRoot, 'main.js')).isFile()) throw new Error('Missing compiled main.js');
const result = refreshActionToolsContent({
  sourceRoot,
  targetRoot,
  backupRoot: path.join(userData, 'action-tools', '.remote-update', 'backups'),
  expectedTargetHash: values.get('expected-target-sha256'),
  provenance: values.get('provenance'),
  dryRun: !apply,
});
console.log(JSON.stringify({ toolId, packageId, targetRoot, ...result }, null, 2));
if (apply && result.conflicts.length) process.exitCode = 2;
