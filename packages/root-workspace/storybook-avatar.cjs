'use strict';
const fs = require('node:fs');
const path = require('node:path');
exports.ROOT_STORYBOOK_AVATAR_SKILL = { id: 'storybook_avatar', name: 'Customize a live storybook avatar', description: 'Set GIF, image or VRM avatars, voice, backgrounds and actions; create and download storybook assets.', kind: 'general', tags: ['avatar', 'GIF', 'VRM', 'voice', 'storybook'], content: fs.readFileSync(path.join(__dirname, 'skills/storybook-avatar/SKILL.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim() + '\n\n' + fs.readFileSync(path.join(__dirname, 'skills/storybook-avatar/references/gif-mouth-authoring.md'), 'utf8').trim(), actions: [] };
