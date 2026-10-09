const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const shared = require('./index.cjs');
const skill = shared.ROOT_COMPLETION_PROOF_SKILL;

test('isolated shipped package exports completion proof and every version without checkout dependencies', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-proof-package-'));
  try {
    for (const relative of require('./package.json').files) {
      const destination = path.join(temporary, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(__dirname, relative), destination);
    }
    const output = execFileSync(process.execPath, ['-e',
      'process.stdout.write(JSON.stringify(require(process.argv[1]).ROOT_COMPLETION_PROOF_SKILL))',
      path.join(temporary, 'index.cjs')], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(output), skill);
    assert.equal(shared.ROOT_GENERAL_SKILLS.filter(entry => entry.id === skill.id).length, 1);
    assert.equal(skill.agentIds, undefined);
    const staged = require('../desktop-app/scripts/utils/root-skill-runtime-resources.cjs').rootSkillRuntimeResources;
    for (const relative of require('./package.json').files.filter(file => file.startsWith('skills/completion-proof/'))) {
      assert.ok(staged.includes(relative), `Electron staging omits ${relative}`);
    }
    assert.deepEqual(require('../demo-workspace').DEMO_WORKSPACE_BASE.resources.skills, shared.ROOT_GENERAL_SKILLS);
    // Check the actual native layout: SKILL.md plus actions/<index>.md.
    const files = new Map([['SKILL.md', skill.content], ...skill.actions.map((action, index) => [`actions/${index}.md`, action.content])]);
    for (const [file, content] of files) {
      for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
        if (/^https?:/.test(match[1])) continue;
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
        assert.ok(files.has(target), `${file}: missing native skill link ${target}`);
      }
    }
    assert.ok(skill.actions.find(action => action.id === 'minimal_v1').content.includes('> Complete the task, mark its todo done, and attach matching evidence.'));
    assert.ok(skill.actions.find(action => action.id === 'phone_v2').content.includes('For reading use the inspected original file.'));
    assert.ok(skill.actions.find(action => action.id === 'evolve_skills').content.includes('Do not silently rewrite a version already used in trials'));
    assert.ok(shared.ROOT_MANAGER_SKILL.content.includes('use the Completion proof skill'));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('tested prompts remain byte-identical to their merged real-chat versions', () => {
  for (const file of ['proof-guidance-v1-minimal.md', 'proof-guidance-v2-phone.md']) {
    const original = execFileSync('git', ['show', `06c23693f10484f4524b365e2b557fb3b6e4917f:codex-skills/aglit-visual-proof/references/${file}`], { cwd: __dirname, encoding: 'utf8' });
    assert.equal(fs.readFileSync(path.join(__dirname, 'skills/completion-proof/references', file), 'utf8'), original);
  }
});
