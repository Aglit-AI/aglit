'use strict';
// Use the same source selection for replication and health checks, including
// untracked source files that a diff against the normal index would miss.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const git = (args, options = {}) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28, ...options });

// Build output and machine-local state on the follower are never touched.
const local = /(^|\/)(node_modules|dist|dist-electron|dist-dev-electron|\.cache|generated|__pycache__|\.git)(\/|$)/;
// Untracked source additions travel too. Restrict them to ordinary project
// source paths and file types so private local files and editor backups stay put.
const newSource = /^(?:packages|scripts|docs)\/[^\0]+\.(?:[cm]?[jt]sx?|css|scss|html|md|json|ya?ml|toml|sh|ps1|py|go|swift|m|mm|h|kt|java|rs|png|jpe?g|svg|webp|woff2?)$/i;
const privatePart = /(^|\/)(\.[^/]+|[^/]*(?:credentials?|secrets?)[^/]*)(\/|$)/i;
const paths = bytes => bytes.toString().split('\0').filter(Boolean);
function workingTreeSnapshot(commit) {
  const tracked = paths(git(['diff', '--name-only', '-z', commit, '--']));
  const untracked = paths(git(['ls-files', '--others', '--exclude-standard', '-z', '--', 'packages', 'scripts', 'docs']))
    .filter(file => newSource.test(file) && !privatePart.test(file) &&
      fs.lstatSync(path.join(root, file), {throwIfNoEntry: false})?.isFile());
  const changes = [...new Set([...tracked, ...untracked])].filter(file => !local.test(file));
  if (!changes.length) return git(['rev-parse', commit + '^{tree}']).toString().trim();

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-dev-replica-'));
  const index = {env: {...process.env, GIT_INDEX_FILE: path.join(scratch, 'index')}};
  try {
    git(['read-tree', commit], index);
    git(['--literal-pathspecs', 'add', '--all', '--pathspec-from-file=-', '--pathspec-file-nul'],
      {...index, input: changes.join('\0') + '\0'});
    return git(['write-tree'], index).toString().trim();
  } finally {
    fs.rmSync(scratch, {recursive: true, force: true});
  }
}
module.exports = { local, workingTreeSnapshot };
