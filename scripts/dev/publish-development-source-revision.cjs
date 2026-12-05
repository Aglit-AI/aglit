'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const developmentSourceRevisionFile = '.aglit-dev-follow.json';

function publishDevelopmentSourceRevision(source) {
  const gitDirectory = fs.lstatSync(path.join(source, '.git'), { throwIfNoEntry: false });
  if (!gitDirectory?.isDirectory() || gitDirectory.isSymbolicLink()) return;
  const git = args => execFileSync('git', args, {
    cwd: source, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (fs.realpathSync(git(['rev-parse', '--show-toplevel'])) !== source)
    throw Error('Original Git checkout required for shared Dev source revision');
  const commit = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Source checkout did not report a Git commit');

  const file = path.join(source, developmentSourceRevisionFile);
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1 || existing.size > 16384))
    throw Error('Expected a regular Dev source revision marker');
  const metadata = JSON.stringify({ kind: 'aglit-dev-follow-v1', commit }) + '\n';
  if (existing && fs.readFileSync(file, 'utf8') === metadata) return;
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, metadata, { flag: 'wx', mode: 0o644 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

module.exports = { developmentSourceRevisionFile, publishDevelopmentSourceRevision };
if (require.main === module) publishDevelopmentSourceRevision(fs.realpathSync(path.join(__dirname, '../..')));
