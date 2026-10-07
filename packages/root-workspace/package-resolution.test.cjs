const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const shared = require('./index.cjs');

test('consumer packages resolve their declared root dependency normally', () => {
  for (const name of ['aglit-workspace', 'desktop-app', 'default-workspace', 'demo-workspace']) {
    const requireConsumer = createRequire(path.join(root, 'packages', name, 'package.json'));
    assert.equal(requireConsumer.resolve('@aglit-ai/root-workspace'), path.join(__dirname, 'index.cjs'));
    assert.equal(requireConsumer('@aglit-ai/root-workspace').ROOT_IC_ROLE.orgRole, 'ic');
  }
});

test('default root manifest exports the complete shared inventory through its writer', async () => {
  const filename = path.join(root, 'packages/default-workspace/src/manifest.ts');
  const source = fs.readFileSync(filename, 'utf8');
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  let expression;
  function visit(node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'skills') expression = node.initializer.getText(ast);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  assert.equal(expression, 'ROOT_GENERAL_SKILLS');
  const skills = vm.runInNewContext(expression, createRequire(filename)('@aglit-ai/root-workspace'));
  const exporter = path.join(root, 'packages/default-workspace/scripts/export-defaults.ts');
  const exportSource = fs.readFileSync(exporter, 'utf8');
  const exportAst = ts.createSourceFile(exporter, exportSource, ts.ScriptTarget.Latest, true);
  const writer = exportAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name.text === 'writeJson');
  const javascript = ts.transpileModule(writer.getText(exportAst), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { fs: fs.promises, path };
  vm.runInNewContext(javascript, context);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'root-skills-export-'));
  try {
    const target = path.join(fixture, 'skills/skills.json');
    await context.writeJson(target, skills);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), JSON.parse(JSON.stringify(shared.ROOT_GENERAL_SKILLS)));
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});

test('packed packages and compiled runtime use native ESM and CommonJS resolution', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'root-package-runtime-'));
  try {
    for (const name of ['root-workspace', 'demo-workspace']) {
      const packed = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', fixture], {
        cwd: path.join(root, 'packages', name), encoding: 'utf8', env: { ...process.env, NPM_CONFIG_CACHE: path.join(fixture, 'npm-cache') }
      }));
      const destination = path.join(fixture, 'node_modules/@aglit-ai', name);
      fs.mkdirSync(destination, { recursive: true });
      execFileSync('tar', ['-xzf', path.join(fixture, packed[0].filename), '-C', destination, '--strip-components=1']);
    }
    const runtime = path.join(root, 'packages/desktop-app/api/src/services/agent/manager-role-prompt.ts');
    fs.writeFileSync(path.join(fixture, 'manager-role.cjs'), ts.transpileModule(fs.readFileSync(runtime, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText);
    fs.writeFileSync(path.join(fixture, 'consumer.mjs'), "import assert from 'node:assert/strict'; import {ROOT_GENERAL_SKILLS,ROOT_IC_ROLE} from '@aglit-ai/root-workspace'; import {DEMO_WORKSPACE_BASE} from '@aglit-ai/demo-workspace'; assert.equal(ROOT_IC_ROLE.orgRole,'ic'); assert.deepEqual(DEMO_WORKSPACE_BASE.resources.skills,ROOT_GENERAL_SKILLS);");
    fs.writeFileSync(path.join(fixture, 'consumer.cjs'), "const assert=require('node:assert/strict');const root=require('@aglit-ai/root-workspace'); const runtime=require('./manager-role.cjs'); assert.equal(runtime.MANAGER_ROLE_PROMPT,root.ROOT_MANAGER_ROLE_PROMPT); assert.ok(require.resolve('@aglit-ai/root-workspace').startsWith(__dirname));");
    for (const file of ['consumer.mjs', 'consumer.cjs']) execFileSync(process.execPath, [path.join(fixture, file)]);
    fs.rmSync(path.join(fixture, 'node_modules/@aglit-ai/root-workspace'), { recursive: true });
    assert.throws(() => execFileSync(process.execPath, [path.join(fixture, 'consumer.cjs')], { stdio: 'pipe', env: { ...process.env, NODE_PATH: '' } }), /MODULE_NOT_FOUND/);
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});
