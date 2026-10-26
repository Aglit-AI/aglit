'use strict';
// Reconcile only the original closed Package CD controller marker. This neither
// adopts legacy pipelines nor certifies unrelated guest/host work idle.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto'), {execFileSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const schema = require('./reconcile-closed-package-cd-controller.schema.json');
const root = path.resolve(__dirname, '../..');
const configPath = path.join(os.homedir(), '.aglit-ai/package-cd/config.json');
const state = path.join(os.homedir(), '.aglit-ai/package-cd/state');
const pool = path.join(state, 'controllers');
const owners = ['desktop-app', 'host-app', 'mobile-app', 'model-proxy-service', 'public-api', 'web-app'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(JSON.stringify(value) + '\n');
const need = (value, code) => { if (!value) throw Error(code); };
const stamp = s => [s.dev, s.ino, s.uid, s.mode, s.nlink, s.size, s.mtimeNs, s.ctimeNs].join(':');
function directory(file, privateMode = true) {
  const s = fs.lstatSync(file);
  need(s.isDirectory() && !s.isSymbolicLink() && fs.realpathSync(file) === file &&
    s.uid === process.getuid() && !(s.mode & (privateMode ? 0o077 : 0o022)), 'private-controller-directory-required');
}
function held(file, maximum = 16384, privateMode = true, read = true) {
  const s = fs.lstatSync(file, {bigint:true});
  need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && s.uid === BigInt(process.getuid()) &&
    !(s.mode & BigInt(privateMode ? 0o077 : 0o022)) && s.size >= 0n && s.size <= BigInt(maximum) &&
    fs.realpathSync(file) === file, 'original-controller-file-custody-required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const bytes = read ? fs.readFileSync(fd) : null;
    need(stamp(fs.fstatSync(fd, {bigint:true})) === stamp(s) &&
      stamp(fs.lstatSync(file, {bigint:true})) === stamp(s), 'controller-file-changed');
    return {bytes, stamp:stamp(s), dev:s.dev, ino:s.ino};
  } finally { fs.closeSync(fd); }
}
function unchanged(file, original) {
  const next = held(file, original.bytes.length, false);
  need(next.stamp === original.stamp && next.bytes.equals(original.bytes), 'controller-file-changed');
}
function parsePlan(value) {
  need(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === schema.required.slice().sort().join(','), 'invalid-controller-reconciliation-plan');
  for (const [key, rule] of Object.entries(schema.properties)) {
    need(typeof value[key] === 'string' && (!rule.const || value[key] === rule.const) &&
      (!rule.pattern || new RegExp(rule.pattern).test(value[key])), 'invalid-controller-reconciliation-plan');
  }
  need(value.configPath === configPath && Number.isFinite(Date.parse(value.observedAt)) &&
    new Date(value.observedAt).toISOString() === value.observedAt, 'invalid-controller-reconciliation-plan');
  return value;
}
function originalProcessClosed(pid, birth) {
  need(Number.isSafeInteger(pid) && pid > 1 && typeof birth === 'string' &&
    /^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(birth), 'recorded-controller-process-required');
  let actual;
  try { actual = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart='], {encoding:'utf8', timeout:5000, maxBuffer:1024, stdio:['ignore','pipe','pipe']}).trim(); }
  catch (error) {
    need(error.status === 1 && !error.stdout?.length && !error.stderr?.length, 'controller-process-observation-unavailable');
    return;
  }
  need(/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(actual), 'controller-process-observation-unavailable');
  need(actual !== birth, 'original-controller-process-live');
}
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks', '-C', directory, ...args], {
    encoding:'utf8', timeout:15000, maxBuffer:1048576, stdio:['ignore','pipe','pipe'],
    env:{...process.env, GIT_TERMINAL_PROMPT:'0', GIT_NO_LAZY_FETCH:'1', GIT_NO_REPLACE_OBJECTS:'1'}
  }).trim();
}
function observe(action) {
  require('../../packages/pipeline-app/src/original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity();
  directory(state); directory(pool);
  const config = held(configPath, 1048576, false), value = JSON.parse(config.bytes);
  need(value.branch === 'master' && value.report?.key === 'package-cd:agle' && value.stateDirectory === state &&
    Array.isArray(value.targets) && value.targets.length <= 32 &&
    JSON.stringify([...new Set(value.targets.map(t => t.package?.replace(/^packages\//, '')))].sort()) === JSON.stringify(owners), 'original-controller-configuration-required');
  const leases = [];
  function lock(file, transaction = 'BEGIN EXCLUSIVE') {
    const before = held(file, 512 * 1024**2, false, false);
    const db = new DatabaseSync(file);
    try {
      const after = held(file, 512 * 1024**2, false, false);
      need(after.dev === before.dev && after.ino === before.ino, 'controller-lease-file-changed');
      db.exec('PRAGMA busy_timeout=0; ' + transaction);
      leases.push(db); return db;
    } catch (error) { db.close(); throw error; }
  }
  try {
    lock(path.join(pool, 'launcher.sqlite'));
    lock(path.join(state, 'runner-lock.sqlite'));
    directory(path.join(state, 'package-dispatch'));
    for (const owner of owners) lock(path.join(state, 'package-dispatch', owner + '-lease.sqlite'));
    const journal = lock(path.join(state, 'package-dispatch/journal.sqlite'), 'BEGIN IMMEDIATE');
    const activeFile = path.join(pool, 'active.json'), selectedFile = path.join(pool, 'selected.json');
    const active = held(activeFile), selected = held(selectedFile);
    const record = JSON.parse(active.bytes), selection = JSON.parse(selected.bytes);
    need(record.version === 1 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.id || '') &&
      record.hostname === os.hostname() && record.uid === process.getuid() && record.configPath === configPath &&
      record.configSha256 === hash(config.bytes) && record.directory === path.join(pool, 'generations', record.id, 'source') &&
      /^[a-f0-9]{40}$/.test(record.sourceCommit || '') && /^[a-f0-9]{64}$/.test(record.secretSha256 || '') &&
      record.node === process.execPath && Object.keys(selection).every(key => JSON.stringify(selection[key]) === JSON.stringify(record[key])) &&
      selection.id === record.id && selection.sourceCommit === record.sourceCommit, 'original-controller-selection-required');
    originalProcessClosed(record.launcherPid, record.launcherBirth);
    directory(path.dirname(record.directory)); directory(record.directory, false);
    const publicApi = value.targets.find(t => t.package === 'packages/public-api' && (!t.platform || t.platform === 'darwin'));
    need(publicApi && path.isAbsolute(publicApi.directory || ''), 'original-controller-repository-required');
    const common = git(publicApi.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    need(path.basename(common) === '.git' && record.common === common && record.repository === path.dirname(common),
      'original-controller-repository-required');
    directory(record.repository, false); directory(common, false);
    need(git(record.repository, ['rev-parse', '--show-toplevel']) === record.repository &&
      ['https://github.com/Aglit-AI/monorepo.git', 'git@github.com:Aglit-AI/monorepo.git', 'ssh://git@github.com/Aglit-AI/monorepo.git']
        .includes(git(record.repository, ['remote', 'get-url', 'origin'])), 'original-controller-repository-required');
    need(git(record.directory, ['rev-parse', 'HEAD']) === record.sourceCommit &&
      !git(record.directory, ['status', '--porcelain', '--untracked-files=normal']) &&
      git(record.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']) === common,
      'retained-controller-source-changed');
    const processes = execFileSync('/bin/ps', ['-axo', 'command='], {encoding:'utf8', timeout:5000, maxBuffer:4 * 1024**2, stdio:['ignore','pipe','pipe']});
    need(!processes.split('\n').some(line => line.includes(path.join(record.directory, 'packages/pipeline-app/scripts/package-cd.cjs'))), 'selected-controller-process-live');
    const rows = journal.prepare('SELECT * FROM owners ORDER BY owner').all();
    need(JSON.stringify(rows.map(row => row.owner)) === JSON.stringify(owners) && rows.every(row => row.active_id === null), 'package-dispatch-custody-unresolved');
    need(!journal.prepare("SELECT id FROM attempts WHERE status NOT IN ('closed','busy') OR finished_at IS NULL OR julianday(finished_at) IS NULL OR julianday(created_at) IS NULL OR created_at>finished_at OR finished_at>? OR status='busy' AND (source_commit IS NOT NULL OR exit_code IS NOT 75 OR exit_signal IS NOT NULL) LIMIT 1").get(new Date().toISOString()), 'package-command-closure-unresolved');
    const rebootWitnesses=[];
    for(const attempt of journal.prepare('SELECT * FROM attempts WHERE exit_code IS NULL AND exit_signal IS NULL ORDER BY rowid LIMIT 3').all()){
      const events=journal.prepare('SELECT * FROM events WHERE attempt_id=? ORDER BY id').all(attempt.id);
      const proof=require('../../packages/pipeline-app/scripts/package-cd-android-reboot-closure.cjs').inspectClosedAndroidRebootAttempt(value,attempt,events)??
        require('../../packages/pipeline-app/scripts/package-cd-desktop-reboot-closure.cjs').inspectClosedDesktopRebootAttempt(value,attempt,events);
      need(proof,'package-command-closure-unresolved');
      rebootWitnesses.push({attemptId:attempt.id,receiptSha256:proof.receiptSha256,assertUnchanged:proof.assertUnchanged});
    }
    const latest = owners.map(owner => journal.prepare('SELECT * FROM attempts WHERE owner=? ORDER BY rowid DESC LIMIT 1').get(owner) ?? null);
    for (const attempt of latest.filter(Boolean)) {
      originalProcessClosed(attempt.coordinator_pid, attempt.coordinator_birth);
      if (attempt.worker_pid !== null) originalProcessClosed(attempt.worker_pid, attempt.worker_birth);
    }
    const journalProof = {owners:rows, latest, event:journal.prepare('SELECT max(id) AS id FROM events').get(),
      rebootWitnesses:rebootWitnesses.map(({attemptId,receiptSha256})=>({attemptId,receiptSha256}))};
    const plan = parsePlan({kind:schema.properties.kind.const, configPath, configSha256:hash(config.bytes),
      activeSha256:hash(active.bytes), selectedSha256:hash(selected.bytes), journalSha256:hash(json(journalProof)),
      generationId:record.id, sourceCommit:record.sourceCommit, observedAt:new Date().toISOString()});
    return action({plan, active, selected, config, activeFile, selectedFile,
      assertWitnessesUnchanged:()=>{for(const proof of rebootWitnesses)proof.assertUnchanged();}});
  } finally { for (const db of leases.reverse()) db.close(); }
}
function inspect() { return observe(({plan}) => plan); }
function apply(plan) {
  parsePlan(plan);
  need(Date.now() - Date.parse(plan.observedAt) >= 0 && Date.now() - Date.parse(plan.observedAt) <= 180000, 'controller-reconciliation-plan-expired');
  return observe(current => {
    need(schema.required.filter(key => key !== 'observedAt').every(key => plan[key] === current.plan[key]), 'controller-reconciliation-plan-changed');
    const audits = path.join(pool, 'reconciliations');
    if (!fs.existsSync(audits)) fs.mkdirSync(audits, {mode:0o700});
    directory(audits);
    const audit = path.join(audits, crypto.randomUUID()); fs.mkdirSync(audit, {mode:0o700}); directory(audit);
    function exclusive(name, value) {
      const fd = fs.openSync(path.join(audit, name), 'wx', 0o600);
      try { fs.writeFileSync(fd, json(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    }
    function sync(directory) { const fd = fs.openSync(directory, fs.constants.O_RDONLY); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
    exclusive('intent.json', plan); sync(audit); sync(audits);
    unchanged(configPath, current.config); unchanged(current.selectedFile, current.selected);
    unchanged(current.activeFile, current.active);
    current.assertWitnessesUnchanged();
    const archived = path.join(audit, 'active.json');
    fs.linkSync(current.activeFile, archived);
    const a = fs.lstatSync(archived, {bigint:true}), b = fs.lstatSync(current.activeFile, {bigint:true});
    need(a.dev === current.active.dev && a.ino === current.active.ino && a.nlink === 2n &&
      b.dev === a.dev && b.ino === a.ino && b.nlink === 2n && fs.readFileSync(archived).equals(current.active.bytes), 'retained-controller-marker-changed');
    sync(audit);
    fs.unlinkSync(current.activeFile); sync(pool); sync(audit);
    exclusive('completion.json', {kind:'aglit-closed-package-cd-controller-completed-v1', planSha256:hash(json(plan)),
      activeSha256:plan.activeSha256, completedAt:new Date().toISOString(), releaseWorkStarted:false}); sync(audit);
    return {reconciled:true, generationId:plan.generationId, activeSha256:plan.activeSha256, auditDirectory:audit, releaseWorkStarted:false};
  });
}
function main(args) {
  need(args.length === 2 && ['--inspect', '--apply'].includes(args[0]) && path.isAbsolute(args[1]), 'invalid-controller-reconciliation-arguments');
  const source = git(root, ['rev-parse', 'HEAD']);
  need(/^[a-f0-9]{40}$/.test(source), 'reviewed-controller-reconciliation-source-required');
  git(root, ['merge-base', '--is-ancestor', source, 'origin/master']);
  for (const relative of ['scripts/deploy/reconcile-closed-package-cd-controller.cjs',
    'scripts/deploy/reconcile-closed-package-cd-controller.schema.json',
    'packages/pipeline-app/src/original-agle-pipeline-identity.cjs',
    'packages/pipeline-app/data/managed-device-registry.json', 'scripts/deploy/package-receipt-files.cjs',
    'packages/pipeline-app/scripts/package-cd-android-reboot-closure.cjs',
    'packages/pipeline-app/scripts/package-cd-desktop-reboot-closure.cjs',
    'scripts/deploy/agle-android-reboot-case.json', 'scripts/deploy/agle-desktop-reboot-case.json']) {
    need(fs.readFileSync(path.join(root, relative)).equals(execFileSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', root, 'show', source + ':' + relative],
      {timeout:15000, maxBuffer:1048576, stdio:['ignore','pipe','pipe'],
        env:{...process.env, GIT_TERMINAL_PROMPT:'0', GIT_NO_LAZY_FETCH:'1', GIT_NO_REPLACE_OBJECTS:'1'}})), 'reviewed-controller-reconciliation-source-required');
  }
  if (args[0] === '--inspect') { need(args[1] === configPath, 'original-controller-configuration-required'); return inspect(); }
  const request = held(args[1], 16384), plan = JSON.parse(request.bytes);
  need(request.bytes.equals(json(plan)), 'canonical-controller-reconciliation-plan-required');
  parsePlan(plan); return apply(plan);
}
if (require.main === module) {
  try { process.stdout.write(json(main(process.argv.slice(2)))); }
  catch (error) { console.error(/^[a-z][a-z0-9-]{1,80}$/.test(error.message || '') ? error.message : 'controller-reconciliation-unavailable'); process.exitCode = 1; }
}
module.exports = {inspect, apply};
