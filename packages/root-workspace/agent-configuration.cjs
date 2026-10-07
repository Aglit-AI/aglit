const fs = require('node:fs');
const path = require('node:path');

// One maintained instruction body for runtime exports and repo skill discovery.
const source = fs.readFileSync(path.join(__dirname, 'skills/agent-configuration/SKILL.md'), 'utf8');
const body = source.slice(source.indexOf('\n---\n') + 5).trim();
exports.ROOT_AGENT_CONFIGURATION_SKILL = {
  id: 'agent_configuration',
  name: 'Improve agent configuration with task evidence',
  description: 'Create or improve agent prompts, skills, and configuration using comparable task runs and inspected generated outputs.',
  kind: 'general',
  tags: ['agents', 'configuration', 'prompts', 'skills', 'testing'],
  content: body,
  actions: [],
};
