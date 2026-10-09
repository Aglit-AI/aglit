const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const sourcePath = path.join(__dirname, 'runtime-generation-supervisor.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
const ast = ts.createSourceFile(sourcePath, source, ts.ScriptTarget.Latest, true);
const methods = [];
for (const statement of ast.statements) {
  if (!ts.isClassDeclaration(statement)) continue;
  for (const member of statement.members) {
    if (
      ['reapUntrackedAglitAppRoots', 'retireSupersededBootstrapCandidates'].includes(
        member.name?.getText(ast)
      )
    )
      methods.push(member);
  }
  if (methods.length) break;
}
assert.equal(methods.length, 2, 'production orphan and bootstrap retirement methods exist');
const compiled = ts.transpileModule(
  `class Harness { ${methods.map(method => method.getText(ast)).join('\n')} }\nmodule.exports = Harness;`,
  {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }
).outputText;

function harness(inventory) {
  const calls = { inventories: 0, terminated: [] };
  const context = {
    module: { exports: {} },
    process: { platform: 'darwin' },
    isManagedRuntimeSupervisor: () => true,
    console: { warn() {} },
    listAglitAppRootPids: async () => {
      calls.inventories++;
      return inventory();
    },
    now: () => 12345,
    terminateProcessTree: async pid => {
      calls.terminated.push(pid);
      if (calls.onTerminate) await calls.onTerminate(pid);
    },
  };
  vm.runInNewContext(compiled, context);
  const supervisor = new context.module.exports();
  supervisor.options = {};
  supervisor.children = new Map();
  supervisor.persistState = () => {
    calls.persisted = (calls.persisted || 0) + 1;
  };
  supervisor.getTrackedAppRootPids = () => new Set([100]);
  return { supervisor, calls };
}

test('an adopted recovery candidate survives startup orphan cleanup before promotion', async () => {
  const { supervisor, calls } = harness(async () => [100, 200]);
  supervisor.activeRecoveryPromise = Promise.resolve();
  assert.equal(await supervisor.reapUntrackedAglitAppRoots('startup'), 0);
  assert.equal(calls.inventories, 0);
  assert.deepEqual(calls.terminated, []);
});

test('recovery that begins during process inventory prevents subsequent signals', async () => {
  const { supervisor, calls } = harness(async () => {
    supervisor.activeRecoveryPromise = Promise.resolve();
    return [100, 200];
  });
  await supervisor.reapUntrackedAglitAppRoots('startup');
  assert.deepEqual(calls.terminated, []);
});

test('ordinary untracked roots are still cleaned when recovery and promotion are idle', async () => {
  const { supervisor, calls } = harness(async () => [100, 200]);
  assert.equal(await supervisor.reapUntrackedAglitAppRoots('startup'), 1);
  assert.deepEqual(calls.terminated, [200]);
});

test('unknown process ownership remains fail closed', async () => {
  const { supervisor, calls } = harness(async () => {
    throw new Error('ownership unavailable');
  });
  await assert.rejects(supervisor.reapUntrackedAglitAppRoots('startup'), /ownership unavailable/);
  assert.deepEqual(calls.terminated, []);
});

function bootstrapState(supervisor) {
  const active = { id: 'active', pid: 100, status: 'ready', promotedAt: 1000 };
  const stale = { id: 'stale', pid: 200, status: 'starting' };
  const candidate = { id: 'candidate', pid: 300, status: 'starting' };
  supervisor.state = { generations: { active, stale, candidate } };
  return { active, stale, candidate };
}

test('automatic recovery retires stale bootstrap roots but preserves the explicit promotion candidate', async () => {
  const { supervisor, calls } = harness(async () => []);
  const { candidate, stale } = bootstrapState(supervisor);
  supervisor.promotionInFlightGenerationId = candidate.id;
  await supervisor.retireSupersededBootstrapCandidates('active');
  assert.deepEqual(calls.terminated, [200]);
  assert.equal(candidate.status, 'starting');
  assert.equal(candidate.stoppedAt, undefined);
  assert.equal(stale.status, 'failed');
});

test('promotion ownership acquired during an earlier retirement preserves the remaining candidate', async () => {
  const { supervisor, calls } = harness(async () => []);
  const { candidate } = bootstrapState(supervisor);
  calls.onTerminate = async pid => {
    if (pid === 200) supervisor.promotionInFlightGenerationId = candidate.id;
  };
  await supervisor.retireSupersededBootstrapCandidates('active');
  assert.deepEqual(calls.terminated, [200]);
  assert.equal(candidate.status, 'starting');
  assert.equal(candidate.lastError, undefined);
});

test('ordinary superseded bootstrap candidates are still retired when explicit promotion is idle', async () => {
  const { supervisor, calls } = harness(async () => []);
  const { active, candidate, stale } = bootstrapState(supervisor);
  await supervisor.retireSupersededBootstrapCandidates('active');
  assert.deepEqual(calls.terminated, [200, 300]);
  assert.equal(candidate.status, 'failed');
  assert.equal(stale.status, 'failed');
  assert.equal(active.status, 'ready');
});
