'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');

// Return false only off macOS. A native clone failure must never become a copy.
function copyNativeBuildInput(source, destination, profile) {
  if (process.platform !== 'darwin') return false;
  if (!['package', 'recursive', 'python'].includes(profile)) throw Error('Unknown build input copy profile');
  const from = fs.realpathSync(source), to = path.resolve(destination);
  if (from === to || to.startsWith(from + path.sep) || from.startsWith(to + path.sep)) {
    throw Error('Separate build input paths required');
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const parent = fs.realpathSync(path.dirname(to));
  const output = path.join(parent, path.basename(to));
  if (from === output || output.startsWith(from + path.sep) || from.startsWith(output + path.sep)) {
    throw Error('Separate canonical build input paths required');
  }
  // An interrupted build must not leave an unknown staging directory inside a
  // dependency graph and prevent its existing retention collector from running.
  // Use native /private/tmp rather than an inherited TMPDIR inside a build or
  // dependency tree. Its wheel group also permits preserving wheel inputs
  // without requiring a chgrp privilege absent from per-user temporary roots.
  const temporary = fs.realpathSync('/private/tmp');
  if (fs.statSync(from).dev !== fs.statSync(parent).dev || fs.statSync(from).dev !== fs.statSync(temporary).dev) {
    throw Error('Same-volume build input, temporary storage and output required');
  }
  const stage = fs.mkdtempSync(path.join(temporary, `aglit-native-build-input-${process.pid}-`));
  const staged = path.join(stage, 'payload');
  try {
    const result = JSON.parse(execFileSync(process.env.AGLIT_RELEASE_PYTHON || 'python3',
      [path.join(__dirname, 'native-build-input-copy.py'), from, staged, profile],
      { encoding: 'utf8', timeout: 150000, maxBuffer: 32768, stdio: ['ignore', 'pipe', 'pipe'] }));
    if (result.version !== 1 || result.method !== 'native-copyfile-clone-force') throw Error('Native build input result invalid');
    const existing = filename => {
      try { return fs.lstatSync(filename); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    };
    // Recursive package refreshes merge selected files, retaining unselected
    // destination entries. Publish by rename so merging never copies data again.
    function publish(current, target) {
      const made = fs.lstatSync(current), old = existing(target);
      if (old?.isSymbolicLink() || old && made.isDirectory() !== old.isDirectory()) {
        throw Error('Conflicting build input destination preserved');
      }
      if (old?.isDirectory()) {
        if (!(made.mode & 0o200)) fs.chmodSync(current, made.mode | 0o200);
        for (const name of fs.readdirSync(current)) publish(path.join(current, name), path.join(target, name));
        fs.rmdirSync(current);
      } else fs.renameSync(current, target);
    }
    publish(staged, output);
    return true;
  } finally {
    // Cloned input directories can be read-only. Make only this private stage
    // removable; never follow its preserved Python links into the input tree.
    function removable(directory) {
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
      fs.chmodSync(directory, stat.mode | 0o700);
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) removable(path.join(directory, entry.name));
      }
    }
    removable(stage);
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { copyNativeBuildInput };
