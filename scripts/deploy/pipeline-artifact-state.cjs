'use strict';
const fs = require('node:fs'), path = require('node:path');
const { artifactRoot, buildWorkspace } = require('./pipeline-build-workspace.cjs');
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function live(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
function privateDirectory(root, target) {
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Artifact path escaped root');
  for (let current = target; ; current = path.dirname(current)) {
    if (fs.existsSync(current)) {
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe artifact directory');
    }
    if (current === root) break;
  }
}
function saveManifest(workspace, value) {
  const temporary = workspace.manifest + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, workspace.manifest);
}
function acquire(root) {
  const lock = path.join(root, '.retention-lock');
  if (fs.existsSync(lock)) {
    privateDirectory(root, lock);
    const file = path.join(lock, 'owner.json');
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size < 4096) {
        const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!live(owner.pid) && fs.readdirSync(lock).length === 1) { fs.unlinkSync(file); fs.rmdirSync(lock); }
      }
    }
  }
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600, flag: 'wx' });
  return () => { fs.unlinkSync(path.join(lock, 'owner.json')); fs.rmdirSync(lock); };
}
function pinRelease(config, releaseId, jobId, pid) {
  if (!ID.test(releaseId) || !ID.test(jobId) || !Number.isSafeInteger(pid) || pid < 1) throw Error('Invalid artifact pin');
  const root = artifactRoot(config); privateDirectory(root, root);
  const unlock = acquire(root);
  try {
    const uses = path.join(root, 'uses'); privateDirectory(root, uses);
    fs.mkdirSync(uses, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(uses, jobId + '.json'), JSON.stringify({ releaseId, pid }), { flag: 'wx', mode: 0o600 });
  } finally { unlock(); }
}
module.exports = { saveManifest, pinRelease };
