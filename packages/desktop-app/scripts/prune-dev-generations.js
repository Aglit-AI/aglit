const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hasRuntimeData(root) {
  const pending = [root];
  let count = 0;
  while (pending.length) {
    for (const entry of fs.readdirSync(pending.pop(), { withFileTypes: true })) {
      if (++count > 100000) return true;
      if (
        /^(\.codex.*|\.hermes.*|agents|sessions|history\.jsonl|state_\d+\.sqlite.*)$/.test(
          entry.name
        )
      )
        return true;
      if (entry.isDirectory()) pending.push(path.join(entry.parentPath || entry.path, entry.name));
    }
  }
  return false;
}

function runtimeReferences() {
  const options = { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 };
  // Fail closed if either inventory fails. Open mappings protect MCP children
  // and native hosts as well as the selected Electron generation.
  const inspect = (command, args) => {
    const result = spawnSync(command, args, options);
    if (result.error || result.status !== 0 || result.stderr.trim()) {
      throw new Error(`Incomplete runtime inventory from ${command}; cleanup deferred`);
    }
    return result.stdout;
  };
  return inspect('/bin/ps', ['-axo', 'args=']) + '\n' + inspect('/usr/sbin/lsof', ['-nP', '-Fpn']);
}

function launcherControllerReference() {
  const ownerPath = path.join(
    process.env.TMPDIR || '/tmp',
    'aglit-ai-dev-electron-launch.lock',
    'owner.json'
  );
  let owner;
  try {
    owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
  if (!Number.isInteger(owner.pid) || owner.pid <= 0 || !owner.controllerPath) return '';
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return '';
    throw error;
  }
  return owner.controllerPath;
}

function pruneDevGenerations(
  root,
  {
    apply = false,
    keep = 2,
    minAgeMs = 3600000,
    getReferences = runtimeReferences,
    getControllerReference = launcherControllerReference,
    now = Date.now(),
  } = {}
) {
  root = path.resolve(root);
  if (keep < 1 || minAgeMs < 60000)
    throw new Error('Retention must preserve a recent rollback build');
  if (fs.realpathSync(root) !== root) throw new Error('Generation root must not be symlinked');
  const candidates = fs
    .readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && UUID.test(entry.name))
    .map(entry => ({ name: entry.name, dir: path.join(root, entry.name) }))
    .sort((a, b) => fs.statSync(b.dir).mtimeMs - fs.statSync(a.dir).mtimeMs);
  let references = getReferences() + '\n' + getControllerReference();
  // Durable supervisor selections protect recovery candidates that are not running yet.
  for (const appName of ['Aglit AI', 'Aglit AI (Dev)']) {
    const state = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      appName,
      'deploy',
      'runtime-generations.json'
    );
    try {
      references += '\n' + fs.readFileSync(state, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const referenced = (refs, dir) =>
    refs.includes(dir + '/') || refs.includes(dir + path.sep) || refs.includes(dir + '"');
  const results = [];
  for (const [index, candidate] of candidates.entries()) {
    let reason =
      index < keep
        ? 'rollback-build'
        : now - fs.statSync(candidate.dir).mtimeMs < minAgeMs
          ? 'recent-build'
          : referenced(references, candidate.dir)
            ? 'runtime-reference'
            : null;
    // Only compiler output is disposable; never collect an unexpected runtime HOME.
    const entries = fs.readdirSync(candidate.dir);
    if (entries.some(name => !['desktop-app', 'runtime', 'types'].includes(name))) {
      reason = 'unexpected-content';
    }
    if (!reason && hasRuntimeData(candidate.dir)) reason = 'embedded-runtime-data';
    if (!reason && apply) {
      if (referenced(getReferences() + '\n' + getControllerReference(), candidate.dir))
        reason = 'runtime-reference-recheck';
      else fs.rmSync(candidate.dir, { recursive: true });
    }
    results.push({
      generation: candidate.name,
      action: reason ? 'keep' : apply ? 'removed' : 'would-remove',
      ...(reason ? { reason } : {}),
    });
  }
  return results;
}

module.exports = { pruneDevGenerations };
if (require.main === module) {
  const rootIndex = process.argv.indexOf('--root');
  const root =
    rootIndex >= 0
      ? process.argv[rootIndex + 1]
      : path.resolve(__dirname, '../dist-dev-electron/generations');
  const results = pruneDevGenerations(root, { apply: process.argv.includes('--apply') });
  console.log(
    JSON.stringify(
      process.argv.includes('--summary')
        ? {
            removed: results.filter(result => result.action === 'removed').length,
            retained: results.filter(result => result.action === 'keep').length,
          }
        : results,
      null,
      2
    )
  );
}
