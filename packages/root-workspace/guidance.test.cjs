const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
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
    const compiled = ts.transpileModule(source, { fileName: filename, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
    assert.deepEqual(compiled.diagnostics.filter(d => d.category === ts.DiagnosticCategory.Error), []);
    const module = { exports: {} }; cache.set(relative, module);
    const localRequire = id => {
      if (id === '@aglit-ai/root-workspace') return shared;
      if (!id.startsWith('.')) return createRequire(filename)(id);
      const target = path.normalize(path.join(path.dirname(relative), id)).replace(/\.js$/, '');
      return load(target.endsWith('.ts') ? target : `${target}.ts`);
    };
    vm.runInNewContext(compiled.outputText, { module, exports: module.exports, require: localRequire }, { filename });
    return module.exports;
  };
}
const json = value => JSON.parse(JSON.stringify(value));

test('Aglit and Demo compose root roles and shared skills while preserving team settings', () => {
  const file = 'packages/aglit-workspace/src/manifest.ts';
  const previous = loader('a53147af1e10152e13374383d284c6074db8a71b')(file).AGLIT_AGLIT_PACKAGE;
  const composed = loader()(file).AGLIT_AGLIT_PACKAGE;
  assert.equal(composed.workspaceId, previous.workspaceId);
  assert.deepEqual(json(composed.resources.deviceAssignments), json(previous.resources.deviceAssignments));
  for (const old of previous.resources.agents) {
    const current = composed.resources.agents.find(agent => agent.id === old.id); assert.ok(current, old.id);
    const omitPrompt = agent => { const clone = json(agent); delete clone.extendedSystemPrompt; return clone; };
    assert.deepEqual(omitPrompt(current), omitPrompt(old), `${old.id}: identity, settings and tool boundaries`);
  }
  const demo = require('../demo-workspace');
  assert.deepEqual(json(demo.DEMO_WORKSPACE_BASE.resources.skills), json(shared.ROOT_GENERAL_SKILLS));
  for (const name of ['aglit-mike-agent', 'aglit-milly-agent', 'aglit-miki-agent', 'aglit-brian-agent']) {
    const agent = composed.resources.agents.find(entry => entry.id === name);
    const base = agent.orgRole === 'manager' ? shared.ROOT_MANAGER_ROLE : shared.ROOT_IC_ROLE;
    assert.equal(agent.extendedSystemPrompt.split(base.extendedSystemPrompt).length - 1, 1, `${name}: base included once`);
  }
  assert.ok(composed.resources.agents.find(agent => agent.id === 'aglit-milly-agent').extendedSystemPrompt.includes(demo.MILLY_DEMO_GUIDANCE));
  for (const skill of shared.ROOT_GENERAL_SKILLS) assert.equal(composed.resources.skills.filter(entry => entry.id === skill.id).length, 1);
  assert.ok(composed.resources.skills.find(skill => skill.id === shared.ROOT_CODING_SKILL.id).content.endsWith(shared.ROOT_COMMIT_GUIDANCE));
  assert.ok(shared.ROOT_CODING_SKILL.actions.find(action => action.id === 'review_pr').content.endsWith(shared.ROOT_COMMIT_GUIDANCE));
});

test('role augmentation preserves explicit saved overrides and is idempotent', () => {
  for (const base of [shared.ROOT_IC_ROLE, shared.ROOT_MANAGER_ROLE]) {
    const override = { id: 'saved-custom-agent', systemPrompt: 'Keep the explicit user prompt.',
      providerSettings: { chatModel: 'explicit-model' }, securityConfig: { requireApproval: true }, extendedSystemPrompt: 'Team specialization.' };
    const composed = shared.extendRootRole(base, override);
    assert.equal(composed.systemPrompt, override.systemPrompt);
    assert.deepEqual(composed.providerSettings, override.providerSettings);
    assert.deepEqual(composed.securityConfig, override.securityConfig);
    assert.deepEqual(shared.extendRootRole(base, composed), composed);
  }
});

test('manager composition preserves custom objectives, role boundaries and idempotency', () => {
  const file = 'packages/desktop-app/api/src/services/agent/manager-role-prompt.ts';
  const old = loader(baseline)(file); const current = loader()(file);
  const assignments = [{ employeeId: 'lead', agentId: 'manager' }, { employeeId: 'worker', agentId: 'worker', managerEmployeeId: 'lead' }];
  for (const prompt of [undefined, '', 'Deliver the user-defined objective.']) {
    for (const agent of ['worker', 'unassigned']) assert.equal(current.withManagerRolePrompt(prompt, agent, assignments), old.withManagerRolePrompt(prompt, agent, assignments));
    const objective = typeof prompt === 'string' ? prompt.trim() : '';
    assert.equal(current.withManagerRolePrompt(prompt, 'manager', assignments), [objective, shared.ROOT_MANAGER_ROLE_PROMPT].filter(Boolean).join('\n\n'));
  }
  const objective = 'Deliver the user-defined objective.';
  const composed = current.withManagerRolePrompt(objective, 'manager', assignments);
  assert.equal(composed, `${objective}\n\n${shared.ROOT_MANAGER_ROLE_PROMPT}`);
  assert.equal(current.withManagerRolePrompt(composed, 'manager', assignments), composed);
  assert.equal(current.withManagerRolePrompt(objective, 'manager', [...assignments, assignments[0]]), objective);
});

test('shared package supports native ESM/CommonJS with declared workspace links', async () => {
  const imported = await import(pathToFileURL(path.join(__dirname, 'index.cjs')).href);
  for (const key of Object.keys(shared)) assert.equal(imported[key], shared[key]);
  const lock = require('yaml').parse(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'));
  for (const consumer of ['aglit-workspace', 'desktop-app', 'demo-workspace']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, `packages/${consumer}/package.json`), 'utf8'));
    assert.equal(manifest.dependencies['@aglit-ai/root-workspace'], 'workspace:*');
    assert.deepEqual(lock.importers[`packages/${consumer}`].dependencies['@aglit-ai/root-workspace'], { specifier: 'workspace:*', version: 'link:../root-workspace' });
  }
  assert.deepEqual(lock.importers['packages/root-workspace'], {});
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'packages/default-workspace/package.json'), 'utf8')).dependencies['@aglit-ai/root-workspace'], 'workspace:*');
  assert.deepEqual(lock.importers['.'].dependencies['@aglit-ai/root-workspace'], { specifier: 'workspace:*', version: 'link:packages/root-workspace' });
});

test('shared manager skill includes the concise quality follow-up once', () => {
  const instruction = 'Read recent task sessions; follow up directly when feature quality is lacking.';
  assert.equal(shared.ROOT_MANAGER_SKILL.content.split(instruction).length - 1, 1);
});
