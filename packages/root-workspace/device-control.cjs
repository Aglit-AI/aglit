'use strict';
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'skills/device-control/SKILL.md'), 'utf8');
exports.ROOT_DEVICE_CONTROL_SKILL = {
  id: 'device_control',
  name: 'Discover and control employee devices',
  description: 'Register and control physical phones, simulators and emulators using existing device trust and the shared viewer; prepare and verify simulator keyboard input.',
  kind: 'general',
  tags: ['device', 'discovery', 'simulator', 'emulator', 'keyboard', 'iPhone', 'Android'],
  content: source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(),
  actions: [],
};
