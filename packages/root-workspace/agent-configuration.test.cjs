const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const shared = require('./index.cjs');
const { ROOT_AGENT_CONFIGURATION_SKILL: skill } = shared;
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');
const root = path.resolve(__dirname, '../..');

test('package file allowlist materializes the complete shared skill without checkout dependencies', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-config-package-'));
  try {
    const manifest = require('./package.json');
    for (const relative of manifest.files) {
      const destination = path.join(temporary, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(__dirname, relative), destination);
    }
    const output = execFileSync(process.execPath, ['-e',
      'process.stdout.write(JSON.stringify(require(process.argv[1]).ROOT_AGENT_CONFIGURATION_SKILL))',
      path.join(temporary, 'index.cjs')], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(output), skill);
    const source = fs.readFileSync(path.join(temporary, 'skills/agent-configuration/SKILL.md'), 'utf8');
    assert.equal(skill.content, source.split('\n---\n')[1].trim());
    assert.ok(skill.content.length > 0);
    assert.equal(skill.kind, 'general');
    assert.equal(skill.agentIds, undefined); // Existing workspace inheritance remains available.
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('repo discovery resolves canonical guidance and repeated sync preserves unrelated skills', () => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-config-discovery-')));
  try {
    fs.mkdirSync(path.join(temporary, 'custom'));
    fs.writeFileSync(path.join(temporary, 'custom/SKILL.md'), 'User-owned skill');
    const sync = path.join(root, 'scripts/codex/sync-repo-skills.mjs');
    for (let i = 0; i < 2; i++) execFileSync(process.execPath, [sync, '--target', temporary]);
    const discovered = path.join(temporary, 'agent-configuration/SKILL.md');
    assert.equal(fs.realpathSync(discovered), path.join(root, 'codex-skills/agent-configuration/SKILL.md'));
    const router = fs.readFileSync(discovered, 'utf8');
    const link = router.match(/\[agent-configuration guidance\]\(([^)]+)\)/)[1];
    assert.equal(fs.realpathSync(path.resolve(path.dirname(fs.realpathSync(discovered)), link)),
      path.join(__dirname, 'skills/agent-configuration/SKILL.md'));
    assert.equal(fs.readFileSync(path.join(temporary, 'custom/SKILL.md'), 'utf8'), 'User-owned skill');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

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
      if (!id.startsWith('.')) return createRequire(filename)(id);
      const target = path.normalize(path.join(path.dirname(relative), id)).replace(/\.js$/, '');
      return load(target.endsWith('.ts') ? target : `${target}.ts`);
    };
    vm.runInNewContext(compiled.outputText, { module, exports: module.exports, require: localRequire }, { filename });
    return module.exports;
  };
}
const json = value => JSON.parse(JSON.stringify(value));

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
    assert.deepEqual(read('skills/skills.json').filter(entry => entry.id === shared.ROOT_COMPLETION_PROOF_SKILL.id), [shared.ROOT_COMPLETION_PROOF_SKILL]);
    assert.deepEqual(read('agents/user-agents.json'), json(manifest.resources.agents));
    assert.deepEqual(read('tasks/tasks.json'), json(manifest.resources.tasks));
    assert.equal(read('metadata.json').counts.skills, manifest.resources.skills.length);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});


test('shared inventory includes configuration once and Aglit preserves the reviewed dependency layout', () => {
  assert.equal(shared.ROOT_GENERAL_SKILLS.filter(entry => entry.id === skill.id).length, 1);
  assert.equal(shared.ROOT_GENERAL_SKILLS.find(entry => entry.id === skill.id), skill);
  const demo = require('../demo-workspace');
  assert.deepEqual(demo.DEMO_WORKSPACE_BASE.resources.skills, shared.ROOT_GENERAL_SKILLS);
  const file = 'packages/aglit-workspace/src/manifest.ts';
  const previous = json(loader('fe8a5cd33777ad0f63ec993fba2b8ed24f95e78b')(file).AGLIT_AGLIT_PACKAGE);
  const current = json(loader()(file).AGLIT_AGLIT_PACKAGE);
  assert.deepEqual(current.resources.skills.filter(entry => entry.id === skill.id), [skill]);
  current.resources.skills = current.resources.skills.filter(entry => entry.id !== skill.id);
  assert.deepEqual(current, previous);
});
