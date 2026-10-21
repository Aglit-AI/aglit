'use strict';
// Only snapshots registered by this lifecycle may retire. Historical snapshots
// without completion evidence remain protected, regardless of their age or size.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { pipelineRoot } = require('./pipeline-build-lane.cjs');
const git = (source, args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: source, encoding: 'utf8', timeout: 10000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function read(file) {
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink() || s.size > 32768 || (s.mode & 0o077) || process.getuid && s.uid !== process.getuid()) throw Error('Unsafe tooling lifecycle evidence');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function write(file, value) {
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file);
}
function snapshot(config, source) {
  const parent = path.dirname(source), name = path.basename(parent), root = path.join(pipelineRoot(config), 'release-tooling');
  if (path.basename(source) !== 'source' || path.dirname(parent) !== root || !/^runner-[a-f0-9]{40}$/.test(name) || fs.realpathSync(source) !== source) throw Error('Unknown runner tooling layout');
  const sha = name.slice(7), owner = read(path.join(parent, 'source-owner.json'));
  if (!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config, source, owner) || git(source, ['rev-parse', 'HEAD']) !== sha) throw Error('Unknown runner tooling owner');
  return { parent, source, sha, file: path.join(parent, 'lifecycle.json'), uses: path.join(parent, 'runtime-uses') };
}
function lifecycleLock(parent) {
  const lock = path.join(parent, '.lifecycle-lock');
  fs.mkdirSync(lock, { mode: 0o700 });
  return () => fs.rmdirSync(lock);
}
function registerTooling(config, source = path.resolve(__dirname, '../..'), jobId, options = {}) {
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!['donor','toolingProfile'].includes(k))||options.donor&&options.toolingProfile||options.donor&&(typeof options.donor.source!=='string'||!path.isAbsolute(options.donor.source)||typeof options.donor.assert!=='function'||!options.donor.audit))throw Error('Original tooling donor binding required');
  const explicitNewSource = arguments.length >= 2 && source !== undefined && source !== path.resolve(__dirname, '../..');
  if (!source.startsWith(path.join(pipelineRoot(config), 'release-tooling') + path.sep)) return () => {};
  const s = snapshot(config, source), unlock = lifecycleLock(s.parent);
  try {
  // Creation is exclusive; an existing completion receipt is never overwritten
  // by a process arriving during another runtime's shutdown.
  let created = false;
  try { fs.writeFileSync(s.file, JSON.stringify({ version: 1, source, sha: s.sha, createdAt: Date.now() }) + '\n', { flag: 'wx', mode: 0o600 }); created = true; }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const receipt = read(s.file);
  if (receipt.version !== 1 || receipt.source !== source || receipt.sha !== s.sha) throw Error('Tooling lifecycle identity mismatch');
  // Only original fresh successor preparation owns this unselected checkout.
  // Sharing reads the donor; an installed/retained source is never rewritten.
  if (created && explicitNewSource && jobId && process.platform === 'darwin') {
    if(options.toolingProfile){
      const profile=require('./pipeline-build-lane.cjs').assertToolingSourceProfile(source,options.toolingProfile);
      const file=path.join(s.parent,'fresh-input-sharing.json');
      fs.writeFileSync(file,JSON.stringify({version:1,state:'not-required',pid:process.pid,source,sha:s.sha,profile,summary:{state:'not-required',expectedFiles:0,inspectedFiles:0,sharedFiles:0,skippedFiles:0,failedFiles:0,uninspectedFiles:0},finishedAt:Date.now()})+'\n',{flag:'wx',mode:0o600});
    }else{
    const intent = path.join(s.parent, 'fresh-input-sharing.json');
    options.donor?.assert();
    if(options.donor){const proof=fs.openSync(path.join(s.parent,'fresh-input-sharing-donor.json'),'wx',0o600);try{fs.writeFileSync(proof,JSON.stringify(options.donor.audit)+'\n');fs.fsyncSync(proof);}finally{fs.closeSync(proof);}}
    const value = { version: 1, state: 'sharing', pid: process.pid, source, sha: s.sha,
      donor: fs.realpathSync(options.donor?.source||path.resolve(__dirname, '../..')), lifecycleSha256: crypto.createHash('sha256').update(fs.readFileSync(s.file)).digest('hex'),
      sourceInode: fs.statSync(source).ino };
    const fd = fs.openSync(intent, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    const result = spawnSync('python3', [path.join(__dirname, 'pipeline-fresh-tooling-inputs.py')], {
      input: intent + '\n', encoding: 'utf8', timeout: 20000, maxBuffer: 32768,
    });
    if (result.stdout) console.log(result.stdout.trim());
    options.donor?.assert();
    let summary;try{const v=JSON.parse(result.stdout).freshToolingInputs,keys=['expectedFiles','inspectedFiles','sharedFiles','skippedFiles','failedFiles','uninspectedFiles'];if(v&&Object.keys(v).sort().join(',')===[...keys,'state','sourceBytesPreserved','donorUnmodified'].sort().join(',')&&keys.every(k=>Number.isSafeInteger(v[k])&&v[k]>=0&&v[k]<=7)&&v.expectedFiles===7&&v.inspectedFiles===v.sharedFiles+v.skippedFiles+v.failedFiles&&v.expectedFiles===v.inspectedFiles+v.uninspectedFiles&&v.sourceBytesPreserved===true&&v.donorUnmodified===true&&v.state===(v.sharedFiles===7?'shared':v.sharedFiles?'partial':v.failedFiles||v.uninspectedFiles?'deferred':'skipped'))summary=Object.fromEntries(['state',...keys].map(k=>[k,v[k]]));}catch{}
    const successfulChild=result.status===0&&!result.error&&!result.signal;
    write(intent, { ...value, state: successfulChild&&summary?summary.state:'deferred', ...(summary?{summary}:{countsUnknown:true}), finishedAt: Date.now() });
    if (result.error || result.status !== 0 || !summary || summary.state!=='shared') console.error('Fresh tooling input sharing deferred; original source and registration preserved');
    }
    snapshot(config, source);
    if (git(source, ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all'])) throw Error('Fresh tooling source changed; preserve it before publication');
  }
  fs.mkdirSync(s.uses, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(s.uses);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077)) throw Error('Unsafe tooling use directory');
  const pin = path.join(s.uses, process.pid + '-' + crypto.randomUUID() + '.json');
  const bytes = JSON.stringify({ version: 1, pid: process.pid, source, startedAt: Date.now(), ...(jobId ? { jobId } : {}) });
  fs.writeFileSync(pin, bytes, { flag: 'wx', mode: 0o600 });
  let closed = false;
  const close = () => {
    if (closed) return;
    const unlock = lifecycleLock(s.parent);
    try {
    if (fs.readFileSync(pin, 'utf8') !== bytes) throw Error('Tooling runtime pin changed; preserved');
    // Persist completion before dropping this exact process pin. A crash at
    // either step conservatively protects the snapshot.
    write(s.file, { ...receipt, completedAt: Date.now() });
    fs.unlinkSync(pin);
    closed = true;
    process.removeListener('exit', onExit);
    } finally { unlock(); }
  };
  // Standalone source preparation also owns a use pin. Successful natural exit
  // closes that exact use; signals, crashes and failed exits remain protected.
  const onExit = code => {
    if (code === 0) try { close(); } catch (error) { console.error('Tooling normal-exit completion deferred: ' + error.message); }
  };
  process.once('exit', onExit);
  return close;
  } finally { unlock(); }
}
function linkedWorktreesPin(source) {
  // Git administration is live task state even when every checkout is clean,
  // merged, idle, or reported prunable. Never prune registrations here.
  const common = git(source, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common !== path.join(source, '.git')) return true;
  const directory = path.join(common, 'worktrees');
  if (fs.existsSync(directory)) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unknown linked worktree administration');
    if (fs.readdirSync(directory).length) return true;
  }
  const records = git(source, ['worktree', 'list', '--porcelain', '-z']).split('\0').filter(row => row.startsWith('worktree '));
  return records.length !== 1 || records[0] !== 'worktree ' + source;
}
function scopedNativeReference(parent) {
  const expression = parent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const processResult = spawnSync('/usr/bin/pgrep', ['-f', expression], { encoding: 'utf8', timeout: 5000, maxBuffer: 32768 });
  if (processResult.error || ![0, 1].includes(processResult.status) || processResult.stderr.trim()) throw Error('Scoped tooling process inventory unavailable');
  if (processResult.status === 0) return true;
  if (processResult.stdout.trim()) throw Error('Unknown scoped tooling process inventory');
  const files = spawnSync('/usr/sbin/lsof', ['-nP', '+D', parent, '-Fn'], { encoding: 'utf8', timeout: 60000, maxBuffer: 262144 });
  if (files.error || ![0, 1].includes(files.status) || files.stderr.trim()) throw Error('Scoped tooling open-file inventory unavailable');
  if (files.status === 0 && files.stdout.trim()) return true;
  if (files.status !== 1 || files.stdout.trim()) throw Error('Unknown scoped tooling open-file inventory');
  return false;
}
function nativeRecoveryPins(config) {
  const root = path.join(config.stateDirectory, 'native-recovery');
  try { fs.lstatSync(root); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const native = require('./pipeline-native-recovery-store.cjs');
  native.directory(config.stateDirectory); native.directory(root);
  const schema = require('../../packages/types/schema/pipeline-native-recovery-job.schema.json');
  const { validate } = require('./pipeline-native-recovery-contract.cjs');
  const names = fs.readdirSync(root).filter(name => name.endsWith('.json'));
  if (names.length > 100 || names.some(name => !/^[a-f0-9-]{36}\.json$/.test(name))) throw Error('Unknown native recovery history; tooling preserved');
  const tooling = path.join(pipelineRoot(config), 'release-tooling');
  if (fs.realpathSync(tooling) !== tooling) throw Error('Original native recovery tooling root required');
  // Closed and failed records still need their exact source for publication
  // proofs and continuation ancestry. A process exit does not retire that custody.
  return [...new Set(names.map(name => {
    const record = JSON.parse(native.read(path.join(root, name))); validate(record, schema);
    const source = path.join(tooling, 'runner-' + record.source, 'source');
    if (record.id !== name.slice(0, -5) || record.sourceRoot !== source) throw Error('Original native recovery source binding changed');
    return source;
  }))];
}
function retireTooling(config, options = {}) {
  if (Object.keys(options).some(key => !['sourceShas', 'assertIdle', 'onLedger'].includes(key))) throw Error('Unknown tooling retirement options');
  const selected = options.sourceShas;
  if (selected !== undefined && (!Array.isArray(selected) || selected.length < 1 || selected.length > 2 || new Set(selected).size !== selected.length || selected.some(sha => !/^[a-f0-9]{40}$/.test(sha)) || typeof options.assertIdle !== 'function' || typeof options.onLedger !== 'function')) throw Error('Exact guarded tooling source selection required');
  if (selected) options.assertIdle();
  if (process.platform !== 'darwin') return;
  const root = path.join(pipelineRoot(config), 'release-tooling');
  if (!fs.existsSync(root)) return;
  if (fs.realpathSync(root) !== root) throw Error('Unsafe tooling root');
  const entries = fs.readdirSync(root, { withFileTypes: true });
  // Retired source parents retain their small audit files permanently. Counting
  // them as live slots eventually disables retention even with few checkouts.
  if (entries.length > 4096) throw Error('Tooling audit catalog exceeded its bound');
  const ledger = [], candidates = [], names = [];
  let absentSourceParents = 0;
  const record = row => { ledger.push(row); if (selected) options.onLedger(ledger); };
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      throw Error('Unknown tooling catalog entry; original contents preserved');
    }
    try { fs.lstatSync(path.join(root, entry.name, 'source')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      // Absence is not ownership/completion evidence. Keep every audit byte;
      // there is simply no checkout or Git object store here to retire or pin.
      absentSourceParents++; continue;
    }
    names.push(entry.name);
  }
  if (names.length > 128) throw Error('Materialized tooling source inventory exceeded its bound');
  if (absentSourceParents) record({ disposition: 'audit-retained', reason: 'source absent', count: absentSourceParents });
  for (const name of names) {
    try {
      const s = snapshot(config, path.join(root, name, 'source')), receipt = read(s.file);
      if (receipt.version !== 1 || receipt.source !== s.source || receipt.sha !== s.sha || !Number.isSafeInteger(receipt.createdAt)) throw Error('Unknown lifecycle receipt');
      const useStat = fs.lstatSync(s.uses);
      if (!useStat.isDirectory() || useStat.isSymbolicLink() || (useStat.mode & 0o077) || process.getuid && useStat.uid !== process.getuid()) throw Error('Unknown runtime pin directory');
      candidates.push({ ...s, receipt });
    } catch { record({ name, disposition: 'protected', reason: 'unknown ownership or lifecycle' }); }
  }
  candidates.sort((a, b) => b.receipt.createdAt - a.receipt.createdAt);
  const pins = [config.repo, config.runnerDependencyRoot, config.modelProxyCompilerRoot, config.operatorConfigRoot, path.resolve(__dirname, '../..'), ...nativeRecoveryPins(config)].filter(Boolean);
  // Include installed service selectors, even when their process is stopped.
  const agents = path.join(require('node:os').homedir(), 'Library', 'LaunchAgents');
  const selectors = fs.existsSync(agents) ? fs.readdirSync(agents).filter(n => /^ai\.aglit\.pipeline.*\.plist$/.test(n)) : [];
  if (selectors.length > 32) throw Error('Pipeline selector inventory exceeded its bound');
  let references = selectors.map(n => execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', path.join(agents, n)], { encoding: 'utf8', timeout: 5000, maxBuffer: 128000 })).join('\n');
  // Legacy automatic mode retains its full inventory. Explicit recovery uses
  // only the selected source paths and never reads system-wide open files.
  if (!selected) {
  references += execFileSync('/bin/ps', ['-axo', 'pid=,args='], { encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  references += execFileSync('/usr/sbin/lsof', ['-n', '-P', '-Fn'], { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  // Historical snapshots may own Git objects needed by another snapshot,
  // including one whose lifecycle is unknown. Inspect their exact owner markers
  // and actual alternates before retiring any shared object repository.
  for (const name of names) {
    const parent = path.join(root, name), marker = path.join(parent, 'source-owner.json');
    if (fs.existsSync(marker)) references += JSON.stringify(read(marker));
    const alternate = path.join(parent, 'source', '.git', 'objects', 'info', 'alternates');
    if (fs.existsSync(alternate)) {
      const stat = fs.lstatSync(alternate);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768) throw Error('Unknown snapshot Git alternate');
      for (const line of fs.readFileSync(alternate, 'utf8').split('\n').filter(Boolean)) references += path.resolve(path.dirname(path.dirname(alternate)), line);
    }
  }
  // Source-owner records also pin Git alternates used by reusable build lanes.
  function owners(directory, depth = 0) {
    if (depth > 3) return;
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    if (entries.length > 256) throw Error('Lane owner inventory exceeded its bound');
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      if (entry.name === 'source-owner.json') references += JSON.stringify(read(file));
      else if (entry.isDirectory() && !['source', 'cache', 'shared', 'release-tooling', '.git'].includes(entry.name)) owners(file, depth + 1);
      else if (entry.isSymbolicLink()) throw Error('Unknown lane reference');
    }
  }
  owners(pipelineRoot(config));
  let retired = 0;
  for (const [index, s] of candidates.entries()) {
    let reason;
    if (selected && !selected.includes(s.sha)) reason = 'outside explicit source selection';
    else if (retired >= 4) reason = 'bounded retirement batch complete';
    else if (index < 2) reason = 'current and previous registered snapshot';
    else if (linkedWorktreesPin(s.source)) reason = 'linked task worktree administration';
    else if (!Number.isSafeInteger(s.receipt.completedAt) || fs.readdirSync(s.uses).length) reason = 'active, interrupted or incomplete runtime';
    else if (pins.some(p => p === s.source || p.startsWith(s.parent + path.sep)) || references.includes(s.parent) || selected && scopedNativeReference(s.parent)) reason = 'runtime, selector, open-file or Git-object pin';
    else {
      // Retain source with any edits, untracked files or unknown ignored data.
      const status = git(s.source, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching']);
      const safe = status.split('\n').filter(Boolean).every(row => row.startsWith('!! ') && /^(?:node_modules\/|packages\/[^/]+\/node_modules\/)$/.test(row.slice(3)));
      try { git(config.repo, ['merge-base', '--is-ancestor', s.sha, 'origin/master']); } catch { reason = 'commit lacks durable merged recovery'; }
      if (!safe) reason = 'dirty or unknown source content';
    }
    if (reason) { record({ name: path.basename(s.parent), disposition: 'protected', reason }); continue; }
    // Revalidate all mutable evidence before the exact deletion. Keep receipts,
    // credential-helper code and unknown siblings as the permanent audit trail.
    if (selected) options.assertIdle();
    const unlock = lifecycleLock(s.parent);
    try {
    snapshot(config, s.source);
    if (linkedWorktreesPin(s.source)) throw Error('Linked task worktree registered; retirement deferred');
    const status = git(s.source, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching']);
    if (!status.split('\n').filter(Boolean).every(row => row.startsWith('!! ') && /^(?:node_modules\/|packages\/[^/]+\/node_modules\/)$/.test(row.slice(3)))) throw Error('Tooling source changed; retirement deferred');
    const fresh = selected ? (scopedNativeReference(s.parent) ? s.parent : '') : execFileSync('/bin/ps', ['-axo', 'pid=,args='], { encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024 }) + execFileSync('/usr/sbin/lsof', ['-n', '-P', '-Fn'], { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (fresh.includes(s.parent)) throw Error('Fresh native tooling reference; retirement deferred');
    if (fs.readdirSync(s.uses).length || JSON.stringify(read(s.file)) !== JSON.stringify(s.receipt)) throw Error('Tooling owner changed; retirement deferred');
    if (selected) { options.assertIdle(); options.onLedger([...ledger, { name: path.basename(s.parent), disposition: 'retiring', source: s.source }]); }
    if (nativeRecoveryPins(config).includes(s.source)) throw Error('Native recovery source remains pinned; retirement deferred');
    fs.rmSync(s.source, { recursive: true });
    retired++;
    record({ name: path.basename(s.parent), disposition: 'retired' });
    } finally { unlock(); }
  }
  console.log(JSON.stringify({ pipelineToolingRetirement: ledger }));
  return ledger;
}
module.exports = { registerTooling, retireTooling, nativeRecoveryPins };
