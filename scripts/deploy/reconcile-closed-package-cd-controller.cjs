'use strict';
// Reconcile only the original closed Package CD controller marker. This neither
// adopts legacy pipelines nor certifies unrelated guest/host work idle.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto'), {execFileSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const schema = require('./reconcile-closed-package-cd-controller.schema.json');
const watcherSchema = require('./reconcile-closed-package-cd-watcher.schema.json');
const planSchema = value => value?.kind === watcherSchema.properties.kind.const ? watcherSchema : schema;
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
  const schema = planSchema(value);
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
// This exact historical native inspection already settled the lost Mac Store
// exit without inventing an exit code. Preserve that distinction on readback.
function inspectedMacStoreClosure(config, attempt, events) {
  if (attempt.id !== '45bbdd1b-abd2-42c9-bcf3-f777710696bc') return undefined;
  const directory = path.join(state,'package-dispatch/reconciliations',attempt.id+'-store-enospc-v1');
  const snapshots = ['inspection.json','complete.json','native-inspection.json','binding.json','original-state.json','original-config.json','planned-state.json']
    .map(name => [path.join(directory,name),held(path.join(directory,name),1048576)]);
  const values = Object.fromEntries(snapshots.map(([file,s]) => [path.basename(file),JSON.parse(s.bytes)]));
  const r=values['inspection.json'],done=values['complete.json'],native=values['native-inspection.json'],binding=values['binding.json'];
  const receiptSha256=hash(snapshots[0][1].bytes);
  need(receiptSha256==='818b3d039bf88e6b14663675cb2c927f634eb44b3d06dbb73a46f55efaf4651a' &&
    r.kind==='aglit-mac-store-enospc-inspected-closure-v1' && r.dispatchAttemptId===attempt.id &&
    attempt.owner==='host-app' && attempt.status==='closed' && attempt.source_commit===r.sourceCommit &&
    attempt.finished_at===r.inspectedAt && attempt.exit_code===null && attempt.exit_signal===null &&
    r.historicalExitCode===null && r.historicalExitSignal===null && r.publicationSucceeded===false && r.commandsStarted===false,
    'original-mac-store-inspection-required');
  const sorted = value => Array.isArray(value) ? value.map(sorted) : value&&typeof value==='object' ?
    Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])) : value;
  need(hash(json(sorted({toolingSourceCommit:r.toolingSourceCommit,binding})))===r.bindingSha256 &&
    hash(snapshots[2][1].bytes)===r.nativeInspectionSha256 &&
    native.sourceAndOutputReferencesAbsent===true && native.historicalExitKnown===false && native.publicationSucceeded===false &&
    /^[a-f0-9]{64}$/.test(native.processSha256||'') &&
    binding.attempt?.id===attempt.id && binding.attempt.status==='interrupted' &&
    binding.owner?.owner==='host-app' && binding.owner.active_id===attempt.id &&
    hash(snapshots[4][1].bytes)===binding.controls?.stateSha256 &&
    hash(snapshots[5][1].bytes)===binding.controls?.configSha256 &&
    done.kind==='aglit-mac-store-enospc-closure-complete-v1' && done.inspectionSha256===receiptSha256 &&
    done.stateSha256===hash(snapshots[6][1].bytes),
    'original-mac-store-inspection-custody-required');
  need(Object.entries(binding.attempt).every(([key,value]) => JSON.stringify(attempt[key])===JSON.stringify(key==='status'?'closed':key==='finished_at'?r.inspectedAt:value)) &&
    events.filter(e=>e.kind==='worker-native-reconciled:'+receiptSha256&&e.at===r.inspectedAt).length===1 &&
    events.filter(e=>e.kind.startsWith('worker-native-reconciled:')).length===1 &&
    JSON.stringify(sorted(events.filter(e=>!e.kind.startsWith('worker-native-reconciled:'))))===JSON.stringify(sorted(binding.events)),
    'original-mac-store-journal-closure-required');
  const oldConfig=values['original-config.json'],planned=values['planned-state.json'];
  need(oldConfig.stateDirectory===config.stateDirectory && oldConfig.branch===config.branch &&
    oldConfig.targets?.some(t=>t.id==='host-mac-store'&&t.package==='packages/host-app'&&
      config.targets.some(current=>current.id===t.id&&current.directory===t.directory&&current.package===t.package)) &&
    planned.id==='host-mac-store' && planned.sha===r.sourceCommit && planned.failureCommandClosed===true &&
    planned.phase==='attention' && planned.execution?.attempts?.at(-1)?.status==='unknown' &&
    planned.execution.attempts.at(-1).exitCode===null && planned.execution.attempts.at(-1).signal===null,
    'original-mac-store-unknown-outcome-required');
  git(root,['merge-base','--is-ancestor',r.toolingSourceCommit,'HEAD']);
  need(execFileSync('/usr/bin/git',['--no-optional-locks','-C',root,'show',r.toolingSourceCommit+':scripts/deploy/reconcile-agle-mac-store-enospc.py'],
    {timeout:15000,maxBuffer:1048576,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'}})
    .equals(fs.readFileSync(path.join(root,'scripts/deploy/reconcile-agle-mac-store-enospc.py'))),
    'original-mac-store-inspection-source-required');
  return {receiptSha256,assertUnchanged(){for(const [file,s]of snapshots)unchanged(file,s);}};
}
function observe(action, {watcher = false} = {}) {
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
    const activeFile = path.join(pool, watcher ? 'watcher-active.json' : 'active.json'), selectedFile = path.join(pool, 'selected.json');
    const active = held(activeFile), selected = held(selectedFile);
    const record = JSON.parse(active.bytes), selection = JSON.parse(selected.bytes);
    let entryFile, entry, currentSourceCommit;
    if (watcher) {
      need(Object.keys(record).sort().join(',') === 'configPath,configSha256,createdAt,directory,hostname,id,kind,launcherBirth,launcherNative,launcherPid,node,secretSha256,sourceCommit,uid,version' &&
        record.kind === 'aglit-package-cd-installed-watcher-v2' && record.version === 2 &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.id || '') &&
        record.hostname === os.hostname() && record.uid === process.getuid() && record.configPath === configPath &&
        record.configSha256 === hash(config.bytes) && record.node === process.execPath &&
        /^[a-f0-9]{40}$/.test(record.sourceCommit || '') && /^[a-f0-9]{64}$/.test(record.secretSha256 || '') &&
        Number.isSafeInteger(record.createdAt) && record.createdAt > 0 && record.createdAt < Date.now() &&
        record.launcherNative?.pid === record.launcherPid && record.launcherNative.uid === process.getuid(),
        'original-installed-watcher-required');
      // Installed sources are mutable across admitted releases; the creation
      // marker binds the old loaded revision. Do not equate current bytes with it.
      entryFile = path.join(os.homedir(), 'Library/LaunchAgents/ai.aglit.package-cd.plist');
      entry = held(entryFile, 1048576, false);
      const args = JSON.parse(execFileSync('/usr/bin/plutil', ['-extract','ProgramArguments','json','-o','-',entryFile],
        {encoding:'utf8',timeout:5000,maxBuffer:16384,stdio:['ignore','pipe','pipe']}));
      need(JSON.stringify(args) === JSON.stringify([record.node,path.join(record.directory,'packages/pipeline-app/scripts/package-cd.cjs'),'--config',configPath]),
        'original-installed-entry-required');
      for (const leaf of ['active.json','watcher-terminal.json']) {
        try { fs.lstatSync(path.join(pool,leaf)); throw Error('original-installed-watcher-custody-conflict'); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      currentSourceCommit = git(record.directory, ['rev-parse','HEAD']);
      need(/^[a-f0-9]{40}$/.test(currentSourceCommit), 'original-installed-source-required');
      git(record.directory, ['merge-base','--is-ancestor',record.sourceCommit,currentSourceCommit]);
      git(record.directory, ['merge-base','--is-ancestor',currentSourceCommit,'origin/master']);
      const loaded = git(record.directory, ['show',record.sourceCommit+':packages/pipeline-app/scripts/package-cd-controller.cjs']);
      need(loaded.includes("kind: 'aglit-package-cd-installed-watcher-v2'") &&
        loaded.includes('validateInstalledWatcher') && loaded.includes('watcher-active.json'),
        'original-installed-watcher-protocol-required');
    } else {
    need(record.version === 1 && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.id || '') &&
      record.hostname === os.hostname() && record.uid === process.getuid() && record.configPath === configPath &&
      record.configSha256 === hash(config.bytes) && record.directory === path.join(pool, 'generations', record.id, 'source') &&
      /^[a-f0-9]{40}$/.test(record.sourceCommit || '') && /^[a-f0-9]{64}$/.test(record.secretSha256 || '') &&
      record.node === process.execPath && Object.keys(selection).every(key => JSON.stringify(selection[key]) === JSON.stringify(record[key])) &&
      selection.id === record.id && selection.sourceCommit === record.sourceCommit, 'original-controller-selection-required');
    }
    originalProcessClosed(record.launcherPid, record.launcherBirth);
    directory(path.dirname(record.directory), !watcher); directory(record.directory, false);
    const publicApi = value.targets.find(t => t.package === 'packages/public-api' && (!t.platform || t.platform === 'darwin'));
    need(publicApi && path.isAbsolute(publicApi.directory || ''), 'original-controller-repository-required');
    const common = git(publicApi.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
    const repository = path.dirname(common);
    need(path.basename(common) === '.git' && (watcher || record.common === common && record.repository === repository),
      'original-controller-repository-required');
    directory(repository, false); directory(common, false);
    need(git(repository, ['rev-parse', '--show-toplevel']) === repository &&
      ['https://github.com/Aglit-AI/monorepo.git', 'git@github.com:Aglit-AI/monorepo.git', 'ssh://git@github.com/Aglit-AI/monorepo.git']
        .includes(git(repository, ['remote', 'get-url', 'origin'])), 'original-controller-repository-required');
    need(git(record.directory, ['rev-parse', 'HEAD']) === (watcher ? currentSourceCommit : record.sourceCommit) &&
      !git(record.directory, ['status', '--porcelain', '--untracked-files=normal']) &&
      git(record.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir']) === common,
      'retained-controller-source-changed');
    const processes = execFileSync('/bin/ps', ['-axo', 'command='], {encoding:'utf8', timeout:5000, maxBuffer:4 * 1024**2, stdio:['ignore','pipe','pipe']});
    need(!processes.split('\n').some(line => line.includes(path.join(record.directory, 'packages/pipeline-app/scripts/package-cd.cjs'))), 'selected-controller-process-live');
    const rows = journal.prepare('SELECT * FROM owners ORDER BY owner').all();
    need(JSON.stringify(rows.map(row => row.owner)) === JSON.stringify(owners) && rows.every(row => row.active_id === null), 'package-dispatch-custody-unresolved');
    need(!journal.prepare("SELECT id FROM attempts WHERE status NOT IN ('closed','busy') OR finished_at IS NULL OR julianday(finished_at) IS NULL OR julianday(created_at) IS NULL OR created_at>finished_at OR finished_at>? OR status='busy' AND (source_commit IS NOT NULL OR exit_code IS NOT 75 OR exit_signal IS NOT NULL) LIMIT 1").get(new Date().toISOString()), 'package-command-closure-unresolved');
    need(journal.prepare('SELECT count(*) AS n FROM attempts WHERE exit_code IS NULL AND exit_signal IS NULL').get().n<=3,'package-command-closure-unresolved');
    const rebootWitnesses=[];
    for(const attempt of journal.prepare('SELECT * FROM attempts WHERE exit_code IS NULL AND exit_signal IS NULL ORDER BY rowid LIMIT 3').all()){
      const events=journal.prepare('SELECT * FROM events WHERE attempt_id=? ORDER BY id').all(attempt.id);
      const proof=require('../../packages/pipeline-app/scripts/package-cd-android-reboot-closure.cjs').inspectClosedAndroidRebootAttempt(value,attempt,events)??
        require('../../packages/pipeline-app/scripts/package-cd-desktop-reboot-closure.cjs').inspectClosedDesktopRebootAttempt(value,attempt,events)??
        inspectedMacStoreClosure(value,attempt,events);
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
    const plan = parsePlan({kind:(watcher ? watcherSchema : schema).properties.kind.const, configPath, configSha256:hash(config.bytes),
      activeSha256:hash(active.bytes), selectedSha256:hash(selected.bytes), journalSha256:hash(json(journalProof)),
      generationId:record.id, sourceCommit:record.sourceCommit, observedAt:new Date().toISOString(),
      ...(watcher ? {entrySha256:hash(entry.bytes),currentSourceCommit} : {})});
    return action({plan, active, selected, config, activeFile, selectedFile, entry, entryFile,
      assertWitnessesUnchanged:()=>{for(const proof of rebootWitnesses)proof.assertUnchanged();}});
  } finally { for (const db of leases.reverse()) db.close(); }
}
function inspect(options) { return observe(({plan}) => plan, options); }
function apply(plan) {
  parsePlan(plan);
  need(Date.now() - Date.parse(plan.observedAt) >= 0 && Date.now() - Date.parse(plan.observedAt) <= 180000, 'controller-reconciliation-plan-expired');
  return observe(current => {
    need(planSchema(plan).required.filter(key => key !== 'observedAt').every(key => plan[key] === current.plan[key]), 'controller-reconciliation-plan-changed');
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
    if (current.entry) unchanged(current.entryFile,current.entry);
    unchanged(current.activeFile, current.active);
    current.assertWitnessesUnchanged();
    const archived = path.join(audit, path.basename(current.activeFile));
    fs.linkSync(current.activeFile, archived);
    const a = fs.lstatSync(archived, {bigint:true}), b = fs.lstatSync(current.activeFile, {bigint:true});
    need(a.dev === current.active.dev && a.ino === current.active.ino && a.nlink === 2n &&
      b.dev === a.dev && b.ino === a.ino && b.nlink === 2n && fs.readFileSync(archived).equals(current.active.bytes), 'retained-controller-marker-changed');
    sync(audit);
    fs.unlinkSync(current.activeFile); sync(pool); sync(audit);
    exclusive('completion.json', {kind:'aglit-closed-package-cd-controller-completed-v1', planSha256:hash(json(plan)),
      activeSha256:plan.activeSha256, completedAt:new Date().toISOString(), releaseWorkStarted:false}); sync(audit);
    return {reconciled:true, generationId:plan.generationId, activeSha256:plan.activeSha256, auditDirectory:audit, releaseWorkStarted:false};
  }, {watcher:plan.kind === watcherSchema.properties.kind.const});
}
function main(args) {
  need(args.length === 2 && ['--inspect', '--inspect-watcher', '--apply'].includes(args[0]) && path.isAbsolute(args[1]), 'invalid-controller-reconciliation-arguments');
  const source = git(root, ['rev-parse', 'HEAD']);
  need(/^[a-f0-9]{40}$/.test(source), 'reviewed-controller-reconciliation-source-required');
  git(root, ['merge-base', '--is-ancestor', source, 'origin/master']);
  for (const relative of ['scripts/deploy/reconcile-closed-package-cd-controller.cjs',
    'scripts/deploy/reconcile-closed-package-cd-controller.schema.json',
    'scripts/deploy/reconcile-closed-package-cd-watcher.schema.json',
    'packages/pipeline-app/src/original-agle-pipeline-identity.cjs',
    'packages/pipeline-app/data/managed-device-registry.json', 'scripts/deploy/package-receipt-files.cjs',
    'packages/pipeline-app/scripts/package-cd-android-reboot-closure.cjs',
    'packages/pipeline-app/scripts/package-cd-desktop-reboot-closure.cjs',
    'scripts/deploy/agle-android-reboot-case.json', 'scripts/deploy/agle-desktop-reboot-case.json',
    'scripts/deploy/reconcile-agle-mac-store-enospc.py']) {
    need(fs.readFileSync(path.join(root, relative)).equals(execFileSync('git', ['--no-replace-objects', '--no-optional-locks', '-C', root, 'show', source + ':' + relative],
      {timeout:15000, maxBuffer:1048576, stdio:['ignore','pipe','pipe'],
        env:{...process.env, GIT_TERMINAL_PROMPT:'0', GIT_NO_LAZY_FETCH:'1', GIT_NO_REPLACE_OBJECTS:'1'}})), 'reviewed-controller-reconciliation-source-required');
  }
  if (['--inspect','--inspect-watcher'].includes(args[0])) { need(args[1] === configPath, 'original-controller-configuration-required'); return inspect({watcher:args[0] === '--inspect-watcher'}); }
  const request = held(args[1], 16384), plan = JSON.parse(request.bytes);
  need(request.bytes.equals(json(plan)), 'canonical-controller-reconciliation-plan-required');
  parsePlan(plan); return apply(plan);
}
if (require.main === module) {
  try { process.stdout.write(json(main(process.argv.slice(2)))); }
  catch (error) { console.error(/^[a-z][a-z0-9-]{1,80}$/.test(error.message || '') ? error.message : 'controller-reconciliation-unavailable'); process.exitCode = 1; }
}
module.exports = {inspect, apply};
