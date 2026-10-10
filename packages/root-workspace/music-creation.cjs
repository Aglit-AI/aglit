const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'skills/music-creation/SKILL.md'), 'utf8');
exports.ROOT_MUSIC_CREATION_SKILL = {
  id: 'music_creation',
  name: 'Create, edit and play music',
  description: 'Create or revise songs and immediately play each result in the current browser/mobile chat.',
  kind: 'general',
  tags: ['music', 'song', 'lyrics', 'melody', 'audio', 'playback', 'generate', 'edit'],
  content: source.slice(source.indexOf('\n---\n') + 5).trim(),
  actions: [],
};
