const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BASELINE = '.aglit-content-baseline.json';
const REPORT = '.aglit-content-refresh.json';
const IGNORED = new Set([BASELINE, REPORT, '.aglit-sync-stamp.json']);
// Hash bytes, names, and permission bits, never mtimes. Reject links rather than
// following a custom tool outside its admitted directory.
function fingerprintActionToolsDirectory(root) {
  const hash = createHash('sha256');
  const visit = (target, relative) => {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
      throw new Error(`Unsupported action-tool filesystem entry: ${relative || '.'}`);
    }
    hash.update(JSON.stringify([relative, stat.isDirectory() ? 'directory' : 'file', stat.mode & 0o777, stat.isFile() ? stat.size : 0]));
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(target).sort()) {
        if (!relative && IGNORED.has(name)) continue;
        visit(path.join(target, name), relative ? `${relative}/${name}` : name);
      }
    } else {
      hash.update(fs.readFileSync(target));
    }
  };
  visit(root, '');
  return hash.digest('hex');
}

function entries(root) {
  const result = Object.create(null);
  if (!fs.existsSync(root)) return result;
  for (const name of fs.readdirSync(root).sort()) {
    if (IGNORED.has(name)) continue;
    result[name] = fingerprintActionToolsDirectory(path.join(root, name));
  }
  return result;
}

function assertRealAncestors(target) {
  let current = path.resolve(target);
  for (;;) {
    if (fs.existsSync(current) && !fs.lstatSync(current).isDirectory()) {
      throw new Error(`Action-tool path must use real directories: ${current}`);
    }
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw new Error(`Action-tool path must not traverse links: ${current}`);
    }
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

/** Internal filesystem operation only; this does not grant tool execution access.
 * Legacy content without a baseline requires a reviewed exact expectedTargetHash.
 * Unknown target-only entries and all security/identity stores outside targetRoot
 * are preserved. Backups live outside discovery roots and are never auto-pruned.
 */
function refreshActionToolsContent(options) {
  if (options.dryRun) return refreshContent(options);
  // POSIX mode fingerprints and cpSync do not establish Windows DACL or
  // held-handle custody. Preserve the installed package until native admission
  // and rollback are qualified; inspection must remain available.
  if (process.platform === 'win32') {
    throw Object.assign(new Error('Windows action-tool refresh requires qualified native ACL and held-handle custody; installed content was preserved'), {
      code: 'action_tools_windows_custody_unqualified',
    });
  }
  assertRealAncestors(path.dirname(options.targetRoot));
  fs.mkdirSync(path.dirname(options.targetRoot), { recursive: true });
  const lock = path.join(path.dirname(options.targetRoot), `.${path.basename(options.targetRoot)}.aglit-refresh.lock`);
  fs.mkdirSync(lock, { mode: 0o700 });
  try { return refreshContent(options); }
  finally { fs.rmdirSync(lock); }
}

function refreshContent(options) {
  const source = path.resolve(options.sourceRoot);
  const target = path.resolve(options.targetRoot);
  const backups = path.resolve(options.backupRoot);
  for (const root of [source, target, backups]) assertRealAncestors(root);
  // Native relative() respects Windows case aliases and filesystem roots, while
  // retaining POSIX case distinctions and sibling separator boundaries.
  const contains = (a, b) => {
    const relative = path.relative(a, b);
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  };
  const overlaps = (a, b) => contains(a, b) || contains(b, a);
  if (overlaps(source, target) || overlaps(target, backups) || overlaps(source, backups)) {
    throw new Error('Action-tool source, target and backup directories must be separate');
  }
  const sourceHash = fingerprintActionToolsDirectory(source);
  const existed = fs.existsSync(target);
  const installedHash = existed ? fingerprintActionToolsDirectory(target) : '';
  if (options.expectedTargetHash !== undefined && (!/^[a-f0-9]{64}$/.test(options.expectedTargetHash) || installedHash !== options.expectedTargetHash)) {
    throw new Error('Installed action-tool content changed; inspect and obtain its current fingerprint');
  }
  const incoming = entries(source);
  if (!Object.keys(incoming).length) throw new Error('Empty action-tool refresh source');
  const current = entries(target);
  let baseline = Object.create(null);
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(target, BASELINE), 'utf8'));
    if (parsed.schemaVersion === 1 && parsed.entries && !Array.isArray(parsed.entries) && typeof parsed.entries === 'object' &&
        Object.entries(parsed.entries).every(([name, value]) => name !== '.' && name !== '..' && !/[\\/]/.test(name) && !IGNORED.has(name) && typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) baseline = parsed.entries;
  } catch { /* Legacy or corrupt baseline: differences require explicit review. */ }
  const conflicts = Object.keys(incoming).filter(name => current[name] && current[name] !== incoming[name] &&
    (current[name] !== baseline[name] || !Object.hasOwn(baseline, name)) && options.expectedTargetHash === undefined);
  // Missing previously managed content is also a local customization.
  for (const name of Object.keys(incoming)) {
    if (!current[name] && Object.hasOwn(baseline, name) && options.expectedTargetHash === undefined) conflicts.push(name);
  }
  const removed = Object.keys(baseline).filter(name => !Object.hasOwn(incoming, name) && Object.hasOwn(current, name));
  for (const name of removed) {
    if (current[name] !== baseline[name] && options.expectedTargetHash === undefined) conflicts.push(name);
  }
  const changedEntries = [...Object.keys(incoming).filter(name => current[name] !== incoming[name]), ...removed];
  const result = { applied: false, changedEntries, sourceHash, installedHash, conflicts };
  if (options.dryRun) return result;
  const report = () => {
    fs.mkdirSync(target, { recursive: true });
    const temp = path.join(target, `${REPORT}.${randomUUID()}`);
    fs.writeFileSync(temp, `${JSON.stringify({ schemaVersion: 1, ...result, provenance: options.provenance, checkedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, path.join(target, REPORT));
  };
  if (conflicts.length) { report(); return result; }
  const baselineValue = `${JSON.stringify({ schemaVersion: 1, provenance: options.provenance, sourceHash, entries: incoming }, null, 2)}\n`;
  if (existed && !removed.length && Object.keys(incoming).every(name => current[name] === incoming[name])) {
    const temp = path.join(target, `${BASELINE}.${randomUUID()}`);
    fs.writeFileSync(temp, baselineValue, { mode: 0o600 });
    fs.renameSync(temp, path.join(target, BASELINE));
    report();
    return result;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const staging = `${target}.incoming-${randomUUID()}`;
  const backup = path.join(backups, `${path.basename(target)}-${Date.now()}-${randomUUID()}`);
  let moved = false;
  try {
    if (existed) fs.cpSync(target, staging, { recursive: true, preserveTimestamps: true });
    else fs.mkdirSync(staging, { mode: fs.statSync(source).mode & 0o777 });
    for (const name of removed) fs.rmSync(path.join(staging, name), { recursive: true, force: true });
    for (const name of Object.keys(incoming)) {
      // Unchanged entries retain installed permissions and timestamps.
      if (current[name] === incoming[name]) continue;
      fs.rmSync(path.join(staging, name), { recursive: true, force: true });
      fs.cpSync(path.join(source, name), path.join(staging, name), { recursive: true, preserveTimestamps: true });
    }
    fs.writeFileSync(path.join(staging, BASELINE), baselineValue, { mode: 0o600 });
    // Recheck both inputs immediately before activation; never overwrite a concurrent edit.
    if ((existed ? fingerprintActionToolsDirectory(target) : fs.existsSync(target) ? 'created' : '') !== installedHash || fingerprintActionToolsDirectory(source) !== sourceHash) {
      throw new Error('Action-tool content changed during refresh; retry after inspection');
    }
    fs.mkdirSync(backups, { recursive: true, mode: 0o700 });
    if (existed) {
      fs.renameSync(target, backup); moved = true;
      if (fingerprintActionToolsDirectory(backup) !== installedHash) {
        fs.renameSync(backup, target); moved = false;
        throw new Error('Concurrent action-tool edit detected at activation');
      }
    }
    try { fs.renameSync(staging, target); }
    catch (error) { if (moved) fs.renameSync(backup, target); throw error; }
    result.applied = true;
    result.installedHash = fingerprintActionToolsDirectory(target);
    if (moved) result.backupPath = backup;
    report();
    return result;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { fingerprintActionToolsDirectory, refreshActionToolsContent };
