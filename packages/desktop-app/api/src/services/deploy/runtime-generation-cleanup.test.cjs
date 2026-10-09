const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

// Exercise the production cleanup without starting the deployment supervisor.
const sourcePath = path.join(__dirname, 'runtime-generation-supervisor.ts');
const source = process.env.AGLIT_CLEANUP_SOURCE
  ? fs.readFileSync(process.env.AGLIT_CLEANUP_SOURCE, 'utf8')
  : fs.readFileSync(sourcePath, 'utf8');
const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
let declaration;
for (const statement of ast.statements) {
  if (!ts.isVariableStatement(statement)) continue;
  for (const item of statement.declarationList.declarations) {
    if (ts.isIdentifier(item.name) && item.name.text === 'removePathRecursive') {
      declaration = statement.getText(ast);
    }
  }
}
assert.ok(declaration, 'production cleanup declaration exists');
const compiled = ts.transpileModule(declaration + '\nmodule.exports = removePathRecursive;', {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
}).outputText;

function loadCleanup({ electron = true, patchedFs = fs, originalFs = fs } = {}) {
  const calls = { originalLoads: 0, sleeps: [], shell: 0 };
  const context = {
    module: { exports: {} }, fs: patchedFs, Error,
    process: { versions: electron ? { electron: 'test' } : {}, platform: 'win32' },
    require(name) {
      assert.equal(name, 'original-fs');
      calls.originalLoads++;
      return originalFs;
    },
    sleep: async ms => { calls.sleeps.push(ms); },
    runProcess: async () => { calls.shell++; throw new Error('unexpected shell fallback'); },
  };
  vm.runInNewContext(compiled, context);
  return { cleanup: context.module.exports, calls };
}

test('Electron retirement removes the physical archive instead of virtual ASAR traversal', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-asar-'));
  const bundle = path.join(root, 'resources.managed-failed');
  fs.mkdirSync(bundle);
  fs.writeFileSync(path.join(bundle, 'app.asar'), 'physical archive');
  let patchedCalls = 0;
  const patchedFs = { promises: { rm: async () => {
    patchedCalls++;
    throw Object.assign(new Error('ENOTEMPTY: virtual app.asar traversal'), { code: 'ENOTEMPTY' });
  } } };
  const { cleanup, calls } = loadCleanup({ patchedFs });
  try {
    await cleanup(bundle);
    assert.equal(fs.existsSync(bundle), false);
    assert.equal(patchedCalls, 0);
    assert.equal(calls.originalLoads, 1);
    assert.equal(calls.shell, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Node retirement uses the normal physical filesystem without Electron dependencies', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generation-node-'));
  const { cleanup, calls } = loadCleanup({ electron: false });
  try {
    fs.writeFileSync(path.join(root, 'app.asar'), 'archive');
    await cleanup(root);
    assert.equal(fs.existsSync(root), false);
    assert.equal(calls.originalLoads, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Windows physical deletion failures remain failures after bounded retries', async () => {
  const failure = new Error('EACCES: archive is locked');
  let attempts = 0;
  const originalFs = { promises: { rm: async () => { attempts++; throw failure; } } };
  const { cleanup, calls } = loadCleanup({ originalFs });
  await assert.rejects(cleanup('locked-generation'), error => error === failure);
  assert.equal(attempts, 3);
  assert.deepEqual(calls.sleeps, [250, 500, 750]);
  assert.equal(calls.shell, 0);
});

test('Windows retirement succeeds when a transient physical file lock clears', async () => {
  let attempts = 0;
  const originalFs = { promises: { rm: async () => {
    if (++attempts < 2) throw new Error('EBUSY: transient lock');
  } } };
  const { cleanup, calls } = loadCleanup({ originalFs });
  await cleanup('retiring-generation');
  assert.equal(attempts, 2);
  assert.deepEqual(calls.sleeps, [250]);
});
