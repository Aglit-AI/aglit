#!/usr/bin/env node
'use strict';
// Replicate this checkout's source to another Dev computer's build folder.
//
// The canonical checkout (Agle) is the only Git checkout. A second Dev computer
// (Mike) holds a plain folder that its own Dev watcher compiles. Nothing used to
// update that folder, so its Dev ran code that was days old. This pushes the
// committed tree at --ref to the follower over SSH: only files that changed
// between the follower's recorded commit and the ref, removals included, then a
// dependency install when pnpm-lock.yaml changed. The follower's watcher sees
// ordinary file changes and reloads its Dev app the same way Agle's does.
// --working-tree takes an immutable tree snapshot without making a commit or
// changing the shared Git index. Explicit ref mode remains available for replay.
//
//   node scripts/dev/push-dev-source.cjs --host allen@aglit.ai \
//     --dest /Users/aglit/aglit-ai-dev/monorepo [--ref refs/remotes/origin/dev-swarm]
//     [--working-tree] [--watch SECONDS] [--full] [--dry-run]
const { execFileSync, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { values } = parseArgs({ options: {
  host: { type: 'string' }, dest: { type: 'string' }, ref: { type: 'string', default: 'refs/remotes/origin/dev-swarm' },
  watch: { type: 'string' }, full: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  'working-tree': { type: 'boolean' },
} });
if (!values.host || !/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(values.host)) throw Error('Use --host USER@HOST');
if (!values.dest || !path.isAbsolute(values.dest) || /['\n]/.test(values.dest)) throw Error('Use --dest ABSOLUTE_FOLDER');
const root = path.resolve(__dirname, '../..');
const stateName = '.aglit-dev-follow.json';
const log = message => console.log('[dev-follow] ' + new Date().toISOString() + ' ' + message);
const git = (args, options = {}) => execFileSync('git', args, { cwd: root, maxBuffer: 1 << 28, ...options });
const quote = value => "'" + value + "'";
const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', values.host];
function remote(script, options = {}) {
  const result = spawnSync('ssh', [...sshArgs, 'bash -s'], { input: script, encoding: 'utf8', maxBuffer: 1 << 28, timeout: options.timeout ?? 120000 });
  if (result.status !== 0 && !options.allowFailure)
    throw Error('Follower command failed (' + result.status + '): ' + (result.stderr || result.stdout || '').trim().slice(-600));
  return result;
}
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
function sync() {
  const commit = git(['rev-parse', '--verify', (values['working-tree'] ? 'HEAD' : values.ref) + '^{commit}']).toString().trim();
  const target = values['working-tree'] ? workingTreeSnapshot(commit) : commit;
  const dest = quote(values.dest);
  const state = (() => {
    const result = remote('cat ' + dest + '/' + stateName + ' 2>/dev/null || true');
    try { return JSON.parse(result.stdout); } catch { return null; }
  })();
  const previous = state?.tree ?? state?.commit;
  if (!values.full && previous === target && state?.commit === commit)
    return { target, changed: 0, unchanged: true };
  const known = !values.full && typeof previous === 'string' && /^[a-f0-9]{40}$/.test(previous) &&
    spawnSync('git', ['cat-file', '-e', previous + '^{tree}'], {cwd: root}).status === 0;
  let send = null, remove = [];
  if (known) {
    const rows = git(['diff', '--name-status', '--no-renames', '-z', previous, target]).toString().split('\0');
    send = [];
    for (let index = 0; index + 1 < rows.length; index += 2) (rows[index] === 'D' ? remove : send).push(rows[index + 1]);
    if (send.length > 1500) send = null;
  } else {
    // First sync: files the follower still holds that the commit no longer has would
    // keep compiling into its Dev. Compare its source folders with the tree; what is
    // neither tracked nor ignored here is moved aside, not deleted.
    const tree = new Set(git(['ls-tree', '-r', '--name-only', '-z', target]).toString().split('\0').filter(Boolean));
    const listed = remote('cd ' + dest + ' && find packages scripts -type f ' +
      '-not -path "*/node_modules/*" -not -path "*/dist/*" -not -path "*/dist-electron/*" -not -path "*/dist-dev-electron/*" ' +
      '-not -path "*/.cache/*" -not -path "*/generated/*" -not -path "*/__pycache__/*" -print0', { timeout: 300000 })
      .stdout.split('\0').filter(Boolean);
    const extra = listed.filter(file => !tree.has(file) && !local.test(file));
    if (extra.length) {
      const ignored = new Set(spawnSync('git', ['check-ignore', '-z', '--stdin', '--no-index'], { cwd: root, input: extra.join('\0'), maxBuffer: 1 << 28 })
        .stdout.toString().split('\0').filter(Boolean));
      remove = extra.filter(file => !ignored.has(file));
    }
  }
  const total = send ? send.length : 'all';
  log('Follower at ' + (previous?.slice(0, 10) ?? 'unknown') + '; target ' + target.slice(0, 10) + '; sending ' + total + ' file(s), setting aside ' + remove.length);
  if (values['dry-run']) { for (const file of remove.slice(0, 40)) log('  aside ' + file); return { target, changed: send?.length ?? -1, dryRun: true }; }
  const previousLock = state?.lock ?? remote('shasum -a 256 ' + dest + '/pnpm-lock.yaml 2>/dev/null | cut -d" " -f1 || true').stdout.trim();
  if (!send || send.length) {
    // Changed paths travel as arguments, never through a shell string.
    const archive = spawnSync('bash', ['-c', 'set -o pipefail; git archive --format=tar "$0" ' + (send ? '-- "$@"' : '') +
      ' | ssh ' + sshArgs.map(quote).join(' ') + ' ' + quote('mkdir -p ' + dest + ' && tar -xf - -C ' + dest), target, ...(send ?? [])],
      { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 1800000 });
    if (archive.status !== 0) throw Error('Sending source failed: ' + (archive.stderr || '').trim().slice(-600));
  }
  if (remove.length) {
    const aside = values.dest.replace(/\/+$/, '') + '.removed/' + target.slice(0, 10);
    remote('cd ' + dest + ' && while IFS= read -r -d "" file; do [ -e "$file" ] || continue; mkdir -p ' + quote(aside) +
      '/"$(dirname "$file")" && mv "$file" ' + quote(aside) + '/"$file"; done < <(printf %s ' +
      quote(Buffer.from(remove.join('\0') + '\0').toString('base64')) + ' | base64 -d)', { timeout: 300000 });
  }
  const lock = crypto.createHash('sha256').update(git(['show', target + ':pnpm-lock.yaml'])).digest('hex');
  let installed = null;
  if (lock !== previousLock) {
    log('pnpm-lock.yaml changed; installing dependencies on the follower');
    const install = remote('export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; cd ' + dest +
      ' && pnpm install --frozen-lockfile --prefer-offline 2>&1 | tail -n 15', { timeout: 1800000, allowFailure: true });
    installed = install.status === 0;
    log('Dependency install ' + (installed ? 'finished' : 'FAILED') + ': ' + (install.stdout || install.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 400));
  }
  // A failed install keeps the old lock recorded, so the next pass tries again.
  const next = { kind: 'aglit-dev-follow-v1', commit, ...(values['working-tree'] ? {tree: target} : {}),
    lock: installed === false ? previousLock : lock, ref: values['working-tree'] ? 'working-tree' : values.ref, at: new Date().toISOString(),
    from: os.hostname(), subject: git(['log', '-1', '--format=%s', commit]).toString().trim().slice(0, 200) };
  remote('cat > ' + dest + '/' + stateName + '.tmp <<\'AGLIT_DEV_FOLLOW\'\n' + JSON.stringify(next) + '\nAGLIT_DEV_FOLLOW\nmv ' + dest + '/' + stateName + '.tmp ' + dest + '/' + stateName);
  log('Follower now at ' + target.slice(0, 10) + (installed === false ? ' (dependency install failed; will retry)' : ''));
  return { target, changed: send?.length ?? -1, removed: remove.length, installed };
}
if (values.watch === undefined) {
  const result = sync();
  if (result.unchanged) log('Follower already at ' + result.target.slice(0, 10));
} else {
  const seconds = Math.max(10, Number(values.watch) || 30);
  let failures = 0;
  const pass = () => {
    try { sync(); failures = 0; }
    catch (error) { failures += 1; if (failures === 1 || failures % 20 === 0) log('Sync failed (' + failures + '): ' + error.message.slice(0, 500)); }
    setTimeout(pass, seconds * 1000);
  };
  log('Following ' + (values['working-tree'] ? 'the working tree' : values.ref) + ' to ' + values.host + ':' + values.dest + ' every ' + seconds + ' s');
  pass();
}
