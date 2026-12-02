'use strict';
const fs = require('node:fs'), path = require('node:path');
const need = (value, message) => { if (!value) throw Error(message); };
function canonical(file) {
  need(typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file, 'Canonical package evidence path required');
  let current = file;
  while (!fs.existsSync(current)) {
    try { fs.lstatSync(current); throw Error('Package evidence link is unavailable'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    need(current !== path.dirname(current), 'Package evidence ancestor unavailable'); current = path.dirname(current);
  }
  need(fs.realpathSync(current) === current, 'Package evidence symlink protected');
}
module.exports = { need, canonical };
