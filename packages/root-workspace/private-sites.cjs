const fs = require('node:fs');
const path = require('node:path');

// Ship the same maintained instructions to the runtime and repository agents.
const source = fs.readFileSync(path.join(__dirname, 'skills/private-sites/SKILL.md'), 'utf8');
const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
exports.ROOT_PRIVATE_SITES_SKILL = {
  id: 'private_sites',
  name: 'Create and run team-private sites',
  description: 'Host internal websites and playable apps on the original employee device with team login, the Aglit SDK, and authorized app or desktop streams.',
  kind: 'general',
  tags: ['sites', 'website', 'dashboard', 'game', 'hosting', 'SDK', 'stream'],
  content: body,
  actions: [],
};
