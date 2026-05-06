'use strict';

const fs = require('fs');
const path = require('path');

const candidates = [
  path.join(
    __dirname,
    '..',
    'app.asar.unpacked',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  ),
  path.join(__dirname, 'dist-electron', 'desktop-app', 'electron', 'main.js'),
];

const target = candidates.find(candidate => fs.existsSync(candidate));

if (!target) {
  throw new Error(
    `Unable to locate Electron runtime entrypoint. Checked: ${candidates.join(', ')}`
  );
}

require(target);
