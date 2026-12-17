'use strict';
// Setup (`aglit`) puts the Aglit skill (agent-skill.md) where coding agents load
// skills, so Claude Code, Codex and others on this computer know how to drive
// the CLI. Only agents already on this computer get it, and a file Aglit did not
// write is never replaced.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARKER = 'Installed by Aglit setup';

function targets(home = os.homedir(), env = process.env) {
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  const shared = path.join(home, '.agents');
  return [
    { agent: 'Claude Code', skills: path.join(claude, 'skills'), detected: fs.existsSync(claude) },
    // Codex and other agents that follow the shared Agent Skills layout read ~/.agents/skills.
    { agent: 'Codex', skills: path.join(shared, 'skills'),
      detected: [shared, codex, path.join(home, '.gemini')].some(dir => fs.existsSync(dir)) },
    // Older Codex releases read only $CODEX_HOME/skills; write there only if it is already in use.
    { agent: 'Codex', skills: path.join(codex, 'skills'), detected: fs.existsSync(path.join(codex, 'skills')) },
  ].map(target => ({ agent: target.agent, detected: target.detected, file: path.join(target.skills, 'aglit', 'SKILL.md') }));
}

function installAgentSkill() {
  const skill = fs.readFileSync(path.join(__dirname, 'agent-skill.md'), 'utf8');
  const installed = [];
  for (const target of targets()) {
    if (!target.detected) continue;
    try {
      if (fs.existsSync(target.file)) {
        const current = fs.readFileSync(target.file, 'utf8');
        if (!current.includes(MARKER)) continue;
        if (current === skill) { installed.push(target); continue; }
      }
      fs.mkdirSync(path.dirname(target.file), { recursive: true });
      const temporary = target.file + '.' + process.pid + '.tmp';
      fs.writeFileSync(temporary, skill, { mode: 0o644 });
      fs.renameSync(temporary, target.file);
      installed.push(target);
    } catch (error) {
      process.stderr.write('Could not add the Aglit skill for ' + target.agent + ' (' + target.file + '): ' + error.message + '\n');
    }
  }
  return { agents: [...new Set(installed.map(target => target.agent))], files: installed.map(target => target.file) };
}

module.exports = { installAgentSkill, targets };
