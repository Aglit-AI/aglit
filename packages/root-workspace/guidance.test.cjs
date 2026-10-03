const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');
const shared = require('./index.cjs');
const baseline = '681c58afe592b78db239a7f73f6fde1957b31a37';
function loader(revision) {
  const cache = new Map();
  return function load(relative) {
    if (cache.has(relative)) return cache.get(relative).exports;
    const filename = path.join(root, relative);
    const source = revision || !fs.existsSync(filename)
      ? execFileSync('git', ['-C', root, 'show', `${revision || 'HEAD'}:${relative}`], { encoding: 'utf8' })
      : fs.readFileSync(filename, 'utf8');
    const compiled = ts.transpileModule(source, {
      fileName: filename, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    assert.deepEqual(compiled.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), []);
    const module = { exports: {} };
    cache.set(relative, module);
    const localRequire = id => {
      if (id === '@aglit-ai/root-workspace') return shared;
      if (!id.startsWith('.')) return require(id);
      const target = path.normalize(path.join(path.dirname(relative), id)).replace(/\.js$/, '');
      return load(target.endsWith('.ts') ? target : `${target}.ts`);
    };
    vm.runInNewContext(compiled.outputText, { module, exports: module.exports, require: localRequire }, { filename });
    return module.exports;
  };
}
const json = value => JSON.parse(JSON.stringify(value));

test('Aglit manifest composition and exported resources preserve merged PR103 behavior and identities', () => {
  const file = 'packages/aglit-workspace/src/manifest.ts';
  const previous = loader(baseline)(file).AGLIT_AGLIT_PACKAGE;
  const composed = loader()(file).AGLIT_AGLIT_PACKAGE;
  const added = composed.resources.skills.filter(skill => skill.id === shared.ROOT_AGENT_CONFIGURATION_SKILL.id);
  assert.deepEqual(json(added), [json(shared.ROOT_AGENT_CONFIGURATION_SKILL)]);
  const existing = json(composed);
  existing.resources.skills = existing.resources.skills.filter(skill => skill.id !== shared.ROOT_AGENT_CONFIGURATION_SKILL.id);
  assert.deepEqual(existing, json(previous));
  const resource = composed.resources.skills.find(skill => skill.id === 'employee_device_recovery');
  const procedure = resource.actions.find(action => action.id === 'resource-pressure');
  assert.equal(procedure.content.split('\n\n')[0], shared.ROOT_DEVICE_RESOURCE_GUIDANCE);
});

test('manager composition preserves custom objectives, role boundaries and idempotency', () => {
  const file = 'packages/desktop-app/api/src/services/agent/manager-role-prompt.ts';
  const old = loader(baseline)(file);
  const current = loader()(file);
  const assignments = [
    { employeeId: 'lead', agentId: 'manager' },
    { employeeId: 'worker', agentId: 'worker', managerEmployeeId: 'lead' },
  ];
  for (const prompt of [undefined, '', 'Deliver the user-defined objective.']) {
    for (const agent of ['manager', 'worker', 'unassigned']) {
      assert.equal(current.withManagerRolePrompt(prompt, agent, assignments),
        old.withManagerRolePrompt(prompt, agent, assignments));
    }
  }
  const objective = 'Deliver the user-defined objective.';
  const composed = current.withManagerRolePrompt(objective, 'manager', assignments);
  assert.equal(composed, `${objective}\n\n${shared.ROOT_MANAGER_ROLE_PROMPT}`);
  assert.equal(current.withManagerRolePrompt(composed, 'manager', assignments), composed);
  assert.equal(current.withManagerRolePrompt(objective, 'manager', [...assignments, assignments[0]]), objective);
});

test('shared package supports native ESM and CommonJS consumers with declared workspace links', async () => {
  const imported = await import(pathToFileURL(path.join(__dirname, 'index.cjs')).href);
  for (const key of Object.keys(shared)) assert.equal(imported[key], shared[key]);
  const lock = require('yaml').parse(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'));
  for (const consumer of ['aglit-workspace', 'desktop-app']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, `packages/${consumer}/package.json`), 'utf8'));
    assert.equal(manifest.dependencies['@aglit-ai/root-workspace'], 'workspace:*');
    assert.deepEqual(lock.importers[`packages/${consumer}`].dependencies['@aglit-ai/root-workspace'],
      { specifier: 'workspace:*', version: 'link:../root-workspace' });
  }
  assert.deepEqual(lock.importers['packages/root-workspace'], {});
});


test('actual workspace exporter writes the new skill and retains existing task/agent evidence', async () => {
  const os = require('node:os');
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-config-export-'));
  try {
    const filename = path.join(root, 'packages/aglit-workspace/scripts/export-defaults.ts');
    const source = fs.readFileSync(filename, 'utf8')
      .replace('import.meta.url', JSON.stringify(pathToFileURL(filename).href))
      .replace('void run();', 'module.exports = run();');
    const compiled = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    });
    const manifest = loader()('packages/aglit-workspace/src/manifest.ts').AGLIT_AGLIT_PACKAGE;
    const module = { exports: {} };
    const localRequire = id => id === '@aglit-ai/aglit-workspace'
      ? { AGLIT_AGLIT_PACKAGE: manifest }
      : id.startsWith('.') ? require(path.resolve(path.dirname(filename), id)) : require(id);
    vm.runInNewContext(compiled.outputText, {
      module, exports: module.exports, require: localRequire,
      process: { argv: ['node', filename, output], cwd: () => root }, console,
    }, { filename });
    await module.exports;
    const read = relative => JSON.parse(fs.readFileSync(path.join(output, relative), 'utf8'));
    assert.deepEqual(read('skills/skills.json'), json(manifest.resources.skills));
    assert.deepEqual(read('agents/user-agents.json'), json(manifest.resources.agents));
    assert.deepEqual(read('tasks/tasks.json'), json(manifest.resources.tasks));
    assert.equal(read('metadata.json').counts.skills, manifest.resources.skills.length);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});
