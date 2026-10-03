const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.resolve(__dirname, '../../..');
function source(relative) {
  const file = path.join(root, relative);
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8')
    : execFileSync('git', ['-C', root, 'show', `HEAD:${relative}`], { encoding: 'utf8' });
}
function compile(text, filename) {
  const result = ts.transpileModule(text, {
    fileName: filename,
    reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  assert.deepEqual(result.diagnostics.filter(item => item.category === ts.DiagnosticCategory.Error), []);
  return result.outputText;
}
function loadManifest() {
  const cache = new Map();
  function load(relative) {
    if (cache.has(relative)) return cache.get(relative).exports;
    const module = { exports: {} };
    cache.set(relative, module);
    const localRequire = id => {
      if (id === '@aglit-ai/root-workspace') return require(path.join(root, 'packages/root-workspace'));
      if (!id.startsWith('.')) return require(id);
      const target = path.normalize(path.join(path.dirname(relative), id));
      return load(target.endsWith('.ts') ? target : `${target.replace(/\.js$/, '')}.ts`);
    };
    vm.runInNewContext(compile(source(relative), relative), {
      module, exports: module.exports, require: localRequire,
    }, { filename: relative });
    return module.exports;
  }
  return load('packages/aglit-workspace/src/manifest.ts').AGLIT_AGLIT_PACKAGE;
}
function canonicalBody(name) {
  const markdown = source(`codex-skills/${name}/SKILL.md`);
  const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(markdown);
  assert.ok(frontmatter, `${name}: frontmatter boundary`);
  return markdown.slice(frontmatter[0].length).trim();
}

test('manifest skill bodies match canonical procedures after actual exporter JSON materialization', async () => {
  const manifest = loadManifest();
  const exporterPath = 'packages/aglit-workspace/scripts/export-defaults.ts';
  const exporter = ts.createSourceFile(exporterPath, source(exporterPath), ts.ScriptTarget.Latest, true);
  // Exercise the production clone/write functions without invoking run(), which copies unrelated assets.
  const selected = exporter.statements.filter(node =>
    ts.isFunctionDeclaration(node) && ['buildExportResources', 'writeJson'].includes(node.name?.text)
  );
  assert.equal(selected.length, 2);
  const context = {
    fs: fs.promises, path, AGLIT_AGLIT_PACKAGE: manifest,
  };
  vm.createContext(context);
  vm.runInContext(compile(selected.map(node => node.getText(exporter)).join('\n'), exporterPath), context);
  const resources = await context.buildExportResources();
  assert.notEqual(resources, manifest.resources);
  const output = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'aglit-skill-export-'));
  try {
    const file = path.join(output, 'skills/skills.json');
    await context.writeJson(file, resources.skills);
    const exported = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    const recovery = exported.find(skill => skill.id === 'employee_device_recovery');
    const resourceProcedure = recovery?.actions?.find(action => action.id === 'resource-pressure');
    const originalProcedure = manifest.resources.skills
      .find(skill => skill.id === 'employee_device_recovery')
      ?.actions?.find(action => action.id === 'resource-pressure');
    assert.ok(resourceProcedure, 'resource-pressure procedure is available in materialized skills');
    assert.deepEqual(resourceProcedure, JSON.parse(JSON.stringify(originalProcedure)),
      'device resource procedure survives export without truncation or scope changes');
    const standup = exported.find(skill => skill.name === 'aglit-team-standup');
    assert.ok(standup, 'standup remains available');
    assert.match(standup.content, /employee_device_recovery/,
      'manager reference resolves to the existing exported device skill');
    assert.doesNotMatch(standup.content, /timestamped per-device resource checkpoint|Admit no new heavy job/,
      'standup export does not retain the rejected resource policy');
    assert.doesNotMatch(resourceProcedure.content, /timestamped per-device resource checkpoint/,
      'device procedure does not require the rejected checkpoint');
    for (const name of ['aglit-pr-template', 'aglit-pr-delivery', 'aglit-team-standup']) {
      const matches = exported.filter(skill => skill.name === name);
      assert.equal(matches.length, 1, `${name}: exactly one exported definition`);
      assert.equal(matches[0].content, canonicalBody(name), `${name}: canonical/export parity`);
      const original = manifest.resources.skills.find(skill => skill.name === name);
      assert.equal(matches[0].id, original.id);
      assert.deepEqual(matches[0].agentIds, JSON.parse(JSON.stringify(original.agentIds ?? null)) ?? undefined);
    }
  } finally {
    await fs.promises.rm(output, { recursive: true, force: true });
  }
});
