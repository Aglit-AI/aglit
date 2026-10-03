const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const { ROOT_AGENT_CONFIGURATION_SKILL: skill } = require('./index.cjs');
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
