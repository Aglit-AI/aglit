'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn, execFileSync } = require('node:child_process');
const test = require('node:test');
const ts = require(process.env.AGLIT_TEST_TYPESCRIPT_PATH || 'typescript');
const sourcePath = path.join(__dirname, '../../packages/desktop-app/api/src/services/core/browser/chrome-extension-service.ts');
const sourceText = fs.readFileSync(sourcePath, 'utf8');
const source = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);
const declarations = new Map();
let spawnMethod;
function visit(node) {
  if (ts.isVariableStatement(node)) {
    for (const declaration of node.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) declarations.set(declaration.name.text, node);
    }
  }
  if (ts.isMethodDeclaration(node) && node.name.getText(source) === 'spawnOwnedChrome') spawnMethod = node;
  ts.forEachChild(node, visit);
}
visit(source);
function compile(text) {
  const result = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  return result.outputText;
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-retention-cwd-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const oldGeneration = path.join(root, 'old-generation');
  const durable = path.join(root, "durable user data's profile");
  fs.mkdirSync(oldGeneration);
  fs.mkdirSync(durable);
  return { root, oldGeneration, durable };
}

test('actual owned-launch boundary gives a child a durable cwd and preserves launch options', async t => {
  const { oldGeneration, durable } = fixture(t);
  let captured;
  const scope = vm.createContext({ durable, spawn: (command, args, options) => {
    captured = options;
    return spawn(command, args, options);
  } });
  vm.runInContext(compile(`class LaunchProbe {
    resolveOwnedChromeProfilePath() { return durable; }
    ${spawnMethod.getText(source)}
  }
  globalThis.probe = new LaunchProbe();`), scope);
  const child = scope.probe.spawnOwnedChrome(process.execPath, ['-e', 'process.stdout.write(process.cwd())'], {
    cwd: oldGeneration, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CWD_FIXTURE: 'preserved' },
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  const exitCode = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
  assert.equal(exitCode, 0);
  assert.equal(output, fs.realpathSync(durable));
  assert.equal(captured.env.CWD_FIXTURE, 'preserved');
  assert.deepEqual(captured.stdio, ['ignore', 'pipe', 'pipe']);
  assert.ok(fs.existsSync(oldGeneration));
});

test('actual macOS native-host wrapper drops inherited generation cwd without deleting it', t => {
  const { root, oldGeneration, durable } = fixture(t);
  const scope = vm.createContext({ path, exports: {} });
  const functions = ['shellSingleQuote', 'buildDarwinNativeHostWrapper'].map(name => declarations.get(name).getText(source)).join('\n');
  vm.runInContext(compile(functions), scope);
  const hostScript = path.join(root, 'host.js');
  fs.writeFileSync(hostScript, 'process.stdout.write(process.cwd());');
  const wrapper = scope.exports.buildDarwinNativeHostWrapper({
    fallbackNodePath: process.execPath, hostScriptPath: hostScript, userDataPath: durable, mode: 'dev',
  });
  const wrapperPath = path.join(root, 'native-host.sh');
  fs.writeFileSync(wrapperPath, wrapper);
  const output = execFileSync('/bin/bash', [wrapperPath], { cwd: oldGeneration, encoding: 'utf8', timeout: 5000 });
  assert.equal(output, fs.realpathSync(durable));
  assert.ok(fs.existsSync(oldGeneration));
});
