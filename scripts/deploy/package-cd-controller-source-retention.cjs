'use strict';
// Optional original source-role bookkeeping. This module never unlocks or removes.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const helperRelative = 'scripts/deploy/package-cd-controller-source-retention.cjs';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value) + '\n');
const deferred = () => console.error('Optional controller source retention deferred; original lock preserved.');
const noop = () => ({ admitted: false, close() {} });
const need = (value, message) => { if (!value) throw Error(message); };
const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' });
function gitRaw(root, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false', '-C', root, ...args],
    { env: gitEnv(), timeout: 10000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
function git(root, ...args) { return gitRaw(root, ...args).toString('utf8').trim(); }
function directory(file) {
  const s = fs.lstatSync(file);
  need(s.isDirectory() && !s.isSymbolicLink() && fs.realpathSync(file) === file && s.uid === process.getuid() && !(s.mode & 0o077), 'Original private source-role directory required');
}
function mkdir(file) { try { fs.mkdirSync(file, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; } directory(file); }
function exclusive(file, value) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, encode(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const parent = fs.openSync(path.dirname(file), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
}
function statKey(s) { return ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeNs', 'ctimeNs', 'birthtimeNs'].map(k => String(s[k])); }
function named(row) {
  need(fs.realpathSync(row.path) === row.path && JSON.stringify(statKey(fs.fstatSync(row.fd, { bigint: true }))) === JSON.stringify(statKey(fs.lstatSync(row.path, { bigint: true }))), 'Original source-role control changed');
}
function hold(file, rows, kind = 'file', maximum = 1024 * 1024) {
  need(path.isAbsolute(file) && fs.realpathSync(file) === file, 'Canonical source-role control required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | (kind === 'directory' ? fs.constants.O_DIRECTORY : 0));
  try {
    const s = fs.fstatSync(fd, { bigint: true });
    need(s.uid === BigInt(process.getuid()) && !(s.mode & 0o022n) && (kind === 'directory' ? s.isDirectory() : s.isFile() && s.nlink === 1n && s.size > 0n && s.size <= BigInt(maximum)), 'Owned bounded source-role control required');
    const row = { path: file, kind, maximum, fd }; named(row); rows.push(row); return row;
  } catch (error) { fs.closeSync(fd); throw error; }
}
// The qualified native helper is imported without main; only FD observation and
// native process occurrences are called. No native retirement function is used.
const probe = String.raw`import sys,json,runpy,os,stat,hashlib,re,subprocess
r=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='readonly_controller_source_role_observation');out=[]
for i,row in enumerate(r['rows']):
 fd=i+3;s=os.fstat(fd);assert s.st_uid==os.getuid()and not s.st_mode&0o022 and not s.st_flags
 assert (stat.S_ISDIR(s.st_mode) if row['kind']=='directory' else stat.S_ISREG(s.st_mode) and s.st_nlink==1 and 0<s.st_size<=row['maximum'])
 before={'volume':n['volume'](fd),'identity':[str(v)for v in n['stamp'](s)],'birth':n['birth'](fd),'metadata':n['metadata'](fd)}
 digest=None
 if row['kind']=='file':
  h=hashlib.sha256();os.lseek(fd,0,os.SEEK_SET);count=0
  while True:
   b=os.read(fd,1024*1024)
   if not b:break
   count+=len(b);assert count<=row['maximum'];h.update(b)
  digest=h.hexdigest()
 assert before=={'volume':n['volume'](fd),'identity':[str(v)for v in n['stamp'](os.fstat(fd))],'birth':n['birth'](fd),'metadata':n['metadata'](fd)}
 if row['kind']=='directory':before['identity']=[str(v)for v in n['invariant'](s)]
 out.append({**before,'sha256':digest})
occurrences=[n['occurrence'](pid)for pid in r['pids']]
assert occurrences==[n['occurrence'](pid)for pid in r['pids']]
argv,identity=n['original_argv'](r['pids'][0]);assert argv==r['expectedArgv']and identity==occurrences[0]
parent_argv,parent_identity=n['original_argv'](r['pids'][1]);assert parent_argv==r['expectedParentArgv']and parent_identity==occurrences[1]
hw=subprocess.run(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],capture_output=True,timeout=5);assert hw.returncode==0 and not hw.stderr and len(hw.stdout)<=1048576
m=re.search(rb'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"',hw.stdout);assert m
print(json.dumps({'controls':out,'occurrences':occurrences,'argvSha256':hashlib.sha256(json.dumps(argv,separators=(',',':')).encode()).hexdigest(),'parentArgvSha256':hashlib.sha256(json.dumps(parent_argv,separators=(',',':')).encode()).hexdigest(),'hardwareUuid':m[1].decode().upper()}))`;
function observe(root, rows, record, launcher) {
  rows.forEach(named);for(const relative of launcher.absent)need(!fs.existsSync(path.join(launcher.root,relative)),'Original absent launcher source changed');
  const value = JSON.parse(execFileSync('/usr/bin/python3', ['-c', probe, path.join(root, 'scripts/deploy/package-output-native-custody.py')],
    { input: JSON.stringify({ rows: rows.map(({ kind, maximum }) => ({ kind, maximum })), pids: [process.pid, process.ppid], expectedArgv: [process.execPath, path.join(root, 'packages/pipeline-app/scripts/package-cd.cjs'), '--config', record.configPath, '--controller-generation', record.id], expectedParentArgv: launcher.argv }),
      timeout: 10000, maxBuffer: 1024 * 1024, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' }, stdio: ['pipe', 'pipe', 'pipe', ...rows.map(row => row.fd)] }));
  rows.forEach(named);for(const relative of launcher.absent)need(!fs.existsSync(path.join(launcher.root,relative)),'Original absent launcher source changed'); need(value.controls?.length === rows.length && value.occurrences?.length === 2, 'Complete source-role observation required'); return value;
}

function heldHash(row) {
  named(row);const s=fs.fstatSync(row.fd),bytes=Buffer.alloc(s.size);let at=0;
  while(at<bytes.length){const n=fs.readSync(row.fd,bytes,at,bytes.length-at,at);need(n>0,'Complete held source read required');at+=n;}
  named(row);return sha256(bytes);
}
// This is an exact reviewed immutable launcher profile, not self-declared
// source compatibility. Unknown parent/source versions keep their Git lock.
function launcherContract(root, record, rows) {
  const native = path.join(root, 'scripts/deploy/package-output-native-custody.py');
  const script = String.raw`import sys,json,runpy
n=runpy.run_path(sys.argv[1],run_name='readonly_controller_parent');a,o=n['original_argv'](int(sys.argv[2]));assert len(a)==4 and a[2]=='--config' and a[3]==sys.argv[3]
assert a[1].endswith('/packages/pipeline-app/scripts/package-cd.cjs')
print(json.dumps({'argv':a,'owner':o}))`;
  const observed=JSON.parse(execFileSync('/usr/bin/python3',['-c',script,native,String(record.launcherPid),record.configPath],{encoding:'utf8',timeout:10000,maxBuffer:16384,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}));
  need(observed.argv[0]===process.execPath&&observed.owner.pid===process.ppid&&observed.owner.uid===process.getuid(),'Original native launcher invocation required');
  const relative='packages/pipeline-app/scripts/package-cd.cjs',parentRoot=observed.argv[1].slice(0,-('/'+relative).length);
  need(fs.realpathSync(parentRoot)===parentRoot,'Original immutable launcher root required');
  const entry=hold(observed.argv[1],rows);entry.name='launcher:'+relative;
  const profile=require('./package-output-reader-policy.cjs').bootstrap.find(p=>{
    if(p.files[relative]!==heldHash(entry))return false;
    const candidates=[];
    try{return Object.entries(p.files).every(([name,digest])=>heldHash(name===relative?entry:hold(path.join(parentRoot,name),candidates))===digest);}
    finally{for(const row of candidates)fs.closeSync(row.fd);}
  });
  need(profile,'Unreviewed immutable launcher source contract');
  for(const [name,digest]of Object.entries(profile.files)){
    let row=name===relative?entry:hold(path.join(parentRoot,name),rows);row.name='launcher:'+name;
    need(heldHash(row)===digest,'Immutable launcher transitive source changed');
  }
  for(const name of profile.absent||[])need(!fs.existsSync(path.join(parentRoot,name)),'Reviewed absent launcher source changed');
  return {...observed,root:parentRoot,profileSha256:sha256(encode(profile)),files:profile.files,absent:profile.absent||[]};
}

function admit(options) {
  const rows = []; let capsule, original, receipt;
  try {
    const { sourceRoot: root, record, pool, configPath, assertOriginal, isQuiescent } = options;
    need(process.platform === 'darwin' && typeof assertOriginal === 'function' && typeof isQuiescent === 'function', 'Original Mac source role required');
    assertOriginal();
    need(record.directory === root && record.configPath === configPath && record.hostname === os.hostname() && record.uid === process.getuid()
      && /^[a-f0-9]{40}$/.test(record.sourceCommit) && /^[a-f0-9-]{36}$/.test(record.id)
      && root === path.join(pool, 'generations', record.id, 'source'), 'Exact original source role required');
    need(sha256(fs.readFileSync(__filename)) === sha256(gitRaw(root, 'show', record.sourceCommit + ':' + helperRelative)), 'Committed source-role contract required');
    need(git(root, 'rev-parse', 'HEAD') === record.sourceCommit && !git(root, 'status', '--porcelain=v1', '--untracked-files=normal'), 'Clean original source required');
    const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir'), registration = git(root, 'rev-parse', '--absolute-git-dir');
    need(common === record.common && path.dirname(registration) === path.join(common, 'worktrees'), 'Original linked source registration required');
    const home = path.dirname(root); directory(home);
    const definitions = [
      ['active', path.join(pool, 'active.json')], ['prepare', path.join(home, 'prepare.json')], ['ready', path.join(home, 'ready.json')], ['config', configPath],
      ['gitLink', path.join(root, '.git')], ['gitLocked', path.join(registration, 'locked')], ['gitHead', path.join(registration, 'HEAD')],
      ['gitIndex', path.join(registration, 'index'), 16 * 1024 * 1024], ['gitBackLink', path.join(registration, 'gitdir')], ['gitCommon', path.join(registration, 'commondir')],
      ['contract', path.join(root, helperRelative)], ['controller', path.join(root, 'packages/pipeline-app/scripts/package-cd-controller.cjs')],
      ['entry', path.join(root, 'packages/pipeline-app/scripts/package-cd.cjs')], ['nativeObserver', path.join(root, 'scripts/deploy/package-output-native-custody.py')],
    ];
    for (const [name, file, maximum] of definitions) { const row = hold(file, rows, 'file', maximum); row.name = name; }
    for (const [name, file] of [['sourceDirectory', root], ['registrationDirectory', registration], ['generationDirectory', home]]) { const row = hold(file, rows, 'directory'); row.name = name; }
    const launcherContractRecord=launcherContract(root,record,rows);
    original = observe(root, rows, record,launcherContractRecord);
    const byName = Object.fromEntries(rows.map((row, index) => [row.name, { ...original.controls[index], path: row.path }]));
    need(byName.active.sha256 === sha256(encode(record)) && byName.config.sha256 === record.configSha256
      && fs.readFileSync(path.join(registration, 'locked'), 'utf8') === 'Persistent Package CD controller generation\n', 'Original source lock binding required');
    const prepared = JSON.parse(fs.readFileSync(path.join(home, 'prepare.json'))), ready = JSON.parse(fs.readFileSync(path.join(home, 'ready.json')));
    const [child, launcher] = original.occurrences;
    need(JSON.stringify(launcher)===JSON.stringify(launcherContractRecord.owner),'Original launcher occurrence changed');
    need(child.pid === process.pid && child.ppid === launcher.pid && launcher.pid === record.launcherPid && launcher.uid === process.getuid()
      && prepared.launcherPid === launcher.pid && prepared.id === record.id && ready.id === record.id
      && prepared.sourceCommit === record.sourceCommit && ready.sourceCommit === record.sourceCommit
      && ready.directory === root && ready.closureSha256 === record.closureSha256
      && prepared.common === common && ready.common === common && prepared.repository === record.repository && ready.repository === record.repository
      && prepared.configPath === configPath && ready.configPath === configPath && prepared.configSha256 === record.configSha256 && ready.configSha256 === record.configSha256, 'Original creating launcher and child required');
    const startNs = BigInt(child.startSeconds) * 1000000000n + BigInt(child.startMicroseconds) * 1000n;
    const launcherStartNs = BigInt(launcher.startSeconds) * 1000000000n + BigInt(launcher.startMicroseconds) * 1000n;
    const born = name => BigInt(byName[name].birth[0]) * 1000000000n + BigInt(byName[name].birth[1]);
    need(launcherStartNs <= born('prepare') && born('prepare') <= born('ready') && born('ready') <= born('active')
      && born('active') <= startNs && born('gitLink') <= born('gitLocked') && born('gitLocked') <= born('ready'), 'Original source creation ordering changed');
    for(const row of rows.filter(row=>row.name.startsWith('launcher:'))){const v=byName[row.name];need(BigInt(v.identity[6])<=launcherStartNs&&BigInt(v.identity[7])<=launcherStartNs&&BigInt(v.birth[0])*1000000000n+BigInt(v.birth[1])<=launcherStartNs,'Launcher source changed after original occurrence');}
    for (const name of ['contract', 'controller', 'entry', 'nativeObserver']) need(BigInt(byName[name].identity[7]) <= startNs, 'Source contract changed after child start');
    assertOriginal(); need(JSON.stringify(observe(root, rows, record,launcherContractRecord)) === JSON.stringify(original), 'Source role changed during admission');
    const evidence = path.join(home, 'source-retention'); mkdir(evidence); const invocations = path.join(evidence, 'invocations'); mkdir(invocations);
    need(fs.readdirSync(invocations).length < 65536, 'Bounded source-role metadata required');
    const id = randomUUID(); capsule = path.join(invocations, id); fs.mkdirSync(capsule, { mode: 0o700 }); directory(capsule);
    receipt = { kind: 'aglit-controller-source-invocation-v1', version: 1, id, generationId: record.id, sourceRoot: root, sourceCommit: record.sourceCommit,
      repository: record.repository, common, registration, configPath, configSha256: record.configSha256, hostname: os.hostname(), uid: process.getuid(),
      device:{uid:process.getuid(),hostname:os.hostname(),hardwareUuid:original.hardwareUuid},launcherContract:{root:launcherContractRecord.root,argv:launcherContractRecord.argv,argvSha256:original.parentArgvSha256,profileSha256:launcherContractRecord.profileSha256,files:launcherContractRecord.files,absent:launcherContractRecord.absent},sourceRole: 'controller-generation', state: 'admitted', controls: byName, child, launcher, childArgvSha256: original.argvSha256, observedAt: new Date().toISOString(), nativeClosureVerified: false };
    exclusive(path.join(capsule, 'admission.json'), receipt);
    let finished = false;
    return { admitted: true, async beforeAdmission() {
      return collectBeforeAdmission({ root, record, pool, configPath, capsule, receipt, assertOriginal, isQuiescent, rows, original, launcherContractRecord });
    }, close(outcome) {
      if (finished) return; finished = true;
      try {
        need(outcome?.returned === true && Number.isInteger(outcome.exitCode) && outcome.exitCode >= 0 && outcome.exitCode <= 255, 'Explicit returned source-role outcome required');
        assertOriginal(); need(isQuiescent() === true, 'Original package owners remain unresolved');
        need(git(root, 'rev-parse', 'HEAD') === record.sourceCommit && !git(root, 'status', '--porcelain=v1', '--untracked-files=normal'), 'Original source changed');
        need(JSON.stringify(observe(root, rows, record,launcherContractRecord)) === JSON.stringify(original), 'Original source role controls or process changed');
        exclusive(path.join(capsule, 'closing.json'), { kind: 'aglit-controller-source-closing-v1', version: 1, id: receipt.id, generationId: record.id,
          admissionSha256: sha256(encode(receipt)), state: 'closing', child: receipt.child, returned: true, exitCode: outcome.exitCode,
          packageOwnersEmpty: true, nativeClosureVerified: false, observedAt: new Date().toISOString() });
      } catch { deferred(); }
      finally { for (const row of rows) fs.closeSync(row.fd); }
    } };
  } catch {
    for (const row of rows) fs.closeSync(row.fd);
    deferred(); return noop();
  }
}
const collectorFiles=['scripts/deploy/prune-merged-worktrees.py','scripts/deploy/package-cd-controller-source-collect.cjs','scripts/deploy/package-cd-controller-source-retention.cjs'];
const collectorProbe=String.raw`import sys,json,os,stat,fcntl,runpy,hashlib
r=json.load(sys.stdin);n=runpy.run_path(sys.argv[1],run_name='readonly_original_collector_lease');fd=3
def stamp(s):return(s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
s=os.fstat(fd);assert stat.S_ISREG(s.st_mode)and s.st_uid==os.getuid()and s.st_nlink==1 and not s.st_mode&0o077 and 0<s.st_size<=16384
assert stamp(s)==stamp(os.lstat(r['lock']))
raw=os.pread(fd,16385,0);assert len(raw)==s.st_size and stamp(s)==stamp(os.fstat(fd))and stamp(s)==stamp(os.lstat(r['lock']))
v=json.loads(raw);assert raw==(json.dumps(v,separators=(',',':'))+'\n').encode();assert set(v)=={'kind','version','owner','collector','sourceRoot','sourceHashes'}and v['kind']=='aglit-controller-source-collector-lease-v1'and v['version']==1
assert v['sourceRoot'].startswith(r['pool']+'/')and os.path.dirname(v['sourceRoot'])==r['pool']and len(os.path.basename(v['sourceRoot']))==64 and all(x in'0123456789abcdef'for x in os.path.basename(v['sourceRoot']))and os.path.realpath(v['sourceRoot'])==v['sourceRoot']
assert v['sourceHashes']==r['sourceHashes']
try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError:pass
else:fcntl.flock(fd,fcntl.LOCK_UN);raise ValueError('No original collector holds the runner gap')
owner_argv,owner=n['original_argv'](v['owner']['pid']);argv,collector=n['original_argv'](v['collector']['pid'])
assert owner==v['owner']and collector==v['collector']and collector['ppid']==owner['pid']and owner['uid']==collector['uid']==os.getuid()
assert len(owner_argv)>=2 and owner_argv[1]==v['sourceRoot']+'/scripts/deploy/prune-merged-worktrees.py'
assert argv==[r['node'],v['sourceRoot']+'/scripts/deploy/package-cd-controller-source-collect.cjs']
for relative,expected in r['sourceHashes'].items():
 p=v['sourceRoot']+'/'+relative;assert os.path.realpath(p)==p
 f=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  before=os.fstat(f);assert stat.S_ISREG(before.st_mode)and before.st_uid==os.getuid()and before.st_nlink==1 and not before.st_mode&0o022 and 0<before.st_size<=1048576
  b=os.pread(f,1048577,0);assert len(b)==before.st_size and hashlib.sha256(b).hexdigest()==expected and stamp(before)==stamp(os.fstat(f))and stamp(before)==stamp(os.lstat(p))
  start=v['owner']if relative.endswith('prune-merged-worktrees.py')else v['collector'];ns=int(start['startSeconds'])*1000000000+int(start['startMicroseconds'])*1000
  assert before.st_mtime_ns<=ns and before.st_ctime_ns<=ns and int(n['birth'](f)[0])*1000000000+int(n['birth'](f)[1])<=ns
 finally:os.close(f)
assert n['occurrence'](owner['pid'])==owner and n['occurrence'](collector['pid'])==collector and stamp(s)==stamp(os.fstat(fd))and stamp(s)==stamp(os.lstat(r['lock']))
print(json.dumps({'held':True,'owner':owner,'collector':collector}))`;
async function waitForCollector(stateDirectory){
 // Called ONLY after validateInvocation's original secret/native parent check,
 // before package/dispatch admission. No shared/read SQLite transaction is kept
 // while waiting, and an unknown holder retains the original busy failure.
 need(process.platform==='darwin'&&stateDirectory===path.join(fs.realpathSync(os.userInfo().homedir),'.aglit-ai/package-cd/state'),'Original controller coordination scope required');
 const file=path.join(stateDirectory,'runner-lock.sqlite'),{DatabaseSync}=require('node:sqlite');
 const sourceRows=[];let expected;
 try{expected=Object.fromEntries(collectorFiles.map(relative=>[relative,heldHash(hold(path.resolve(__dirname,'../..',relative),sourceRows))]));}
 finally{sourceRows.forEach(row=>fs.closeSync(row.fd));}
 const deadline=Date.now()+650000;
 let initialRunnerIdentity;
 const runnerBusy=()=>{
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let db,busy=false;
  try{const s=fs.fstatSync(fd,{bigint:true});need(s.isFile()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o022n)&&fs.realpathSync(file)===file,'Original existing runner SQLite required');const original=statKey(s);if(initialRunnerIdentity)need(JSON.stringify(original)===JSON.stringify(initialRunnerIdentity),'Original runner SQLite replaced while waiting');else initialRunnerIdentity=original;db=new DatabaseSync(file);try{db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}catch(error){if(Number.isInteger(error.errcode)&&[5,6].includes(error.errcode&255)||/^(?:SQLITE_BUSY|SQLITE_LOCKED)$/.test(error.code||''))busy=true;else throw error;}need(JSON.stringify(original)===JSON.stringify(statKey(fs.fstatSync(fd,{bigint:true})))&&JSON.stringify(original)===JSON.stringify(statKey(fs.lstatSync(file,{bigint:true}))),'Original runner SQLite changed during coordination');}
  finally{db?.close();fs.closeSync(fd);}
  return busy;
 };
 for(;;){
  if(!runnerBusy())return;
  const lock=path.join(stateDirectory,'controllers/source-collection.lock'),held=fs.openSync(lock,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const r=execFileSync('/usr/bin/python3',['-c',collectorProbe,path.join(__dirname,'package-output-native-custody.py')],{input:JSON.stringify({lock,pool:path.join(fs.realpathSync(os.userInfo().homedir),'.aglit-ai/maintenance/prune-merged-worktrees'),node:process.execPath,sourceHashes:expected}),timeout:10000,maxBuffer:16384,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe',held]});need(JSON.parse(r).held===true,'Original native collector lease required');}
  catch(error){if(!runnerBusy())return;throw error;}
  finally{fs.closeSync(held);}
  need(Date.now()<deadline,'Original collector coordination window exhausted');
  await new Promise(resolve=>setTimeout(resolve,25));
 }
}

// Only a newly authenticated selected child can create this waiting authority.
// It is awaited before reserveOrReportCapacity or runner/package admission.
const waitingRelative='source-retention/pre-admission.json';
const waitingCompleteRelative='source-retention/pre-admission-complete.json';
const coordinationFiles=['packages/pipeline-app/scripts/package-cd.cjs','packages/pipeline-app/scripts/package-cd-controller.cjs','scripts/deploy/package-cd-controller-source-retention.cjs','scripts/deploy/package-cd-controller-source-collect.cjs','scripts/deploy/prune-merged-worktrees.py'];

function assertMaintenanceEnabled(selector){
 const label='ai.aglit.prune-merged-worktrees',domain='gui/'+process.getuid();
 const run=args=>{const r=spawnSync('/bin/launchctl',args,{encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});need(!r.error&&!r.signal&&r.status===0&&!r.stderr&&Buffer.byteLength(r.stdout)<=1024*1024,'Original cleanup native service unavailable');return r.stdout;};
 const disabled=run(['print-disabled',domain]),body=disabled.match(/^\s*disabled services\s*=\s*\{([\s\S]*)\}\s*$/);need(body,'Unknown native maintenance pause state');let seen=false;
 for(const line of body[1].split(/\r?\n/)){if(!line.trim())continue;const row=line.match(/^\s*"([^"\r\n]{1,512})"\s*=>\s*(true|false|enabled|disabled)\s*$/);need(row,'Unknown native disabled-service state');if(row[1]===label){need(!seen&&['false','enabled'].includes(row[2]),'Original cleanup service is paused');seen=true;}}
 const loaded=run(['print',domain+'/'+label]);need(loaded.startsWith(domain+'/'+label+' = {'),'Unknown loaded maintenance service');const selected=loaded.match(/^\s*path = (.+)$/m);need(selected&&selected[1]===selector,'Original cleanup service is intentionally unloaded or selected elsewhere');
 return true;
}

function originalMaintenanceSelection({root,record}) {
  const rows=[];
  try {
    const home=fs.realpathSync(os.userInfo().homedir),selector=path.join(home,'Library/LaunchAgents/ai.aglit.prune-merged-worktrees.plist');
    assertMaintenanceEnabled(selector);const selected=hold(selector,rows),before=heldHash(selected);
    const value=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',selector],{encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']}));
    need(heldHash(selected)===before&&value.Label==='ai.aglit.prune-merged-worktrees'&&value.Disabled!==true,'Original unpaused cleanup selector required');
    const argv=value.ProgramArguments;need(Array.isArray(argv)&&argv.length>=20&&argv.length<=64&&argv.every(v=>typeof v==='string'&&v.length>0&&v.length<4096),'Original bounded cleanup argv required');
    const split=argv.indexOf('--');need(split===8&&argv.lastIndexOf('--')===split&&JSON.stringify(argv.slice(2,split))===JSON.stringify(['--disk-mode','maintenance','--label','pipeline-merged-worktree-retention','--wait-ms','0']),'Original nonallocating canonical wrapper required');
    const wrapper=argv[1],bundle=path.resolve(path.dirname(wrapper),'../..'),bundles=path.join(home,'.aglit-ai/maintenance/prune-merged-worktrees');
    need(path.dirname(bundle)===bundles&&/^[a-f0-9]{64}$/.test(path.basename(bundle))&&wrapper===path.join(bundle,'scripts/deploy/with-heavy-deploy-lease.js')&&argv[split+2]===path.join(bundle,'scripts/deploy/prune-merged-worktrees.py'),'Original sealed cleanup bundle required');
    const manifestRow=hold(path.join(bundle,'source-hashes.json'),rows),manifestBytes=fs.readFileSync(manifestRow.fd);named(manifestRow);
    need(sha256(manifestBytes)===path.basename(bundle),'Original cleanup bundle digest differs');const manifest=JSON.parse(manifestBytes);
    need(manifest.version===1&&Object.keys(manifest).sort().join(',')==='files,version'&&manifest.files&&Object.keys(manifest.files).length<=256,'Original cleanup manifest required');
    let total=0;for(const [relative,digest]of Object.entries(manifest.files)){
      need(/^(?:scripts|packages)\/[A-Za-z0-9._/-]+$/.test(relative)&&!relative.split('/').includes('..')&&/^[a-f0-9]{64}$/.test(digest),'Unknown sealed cleanup source');
      const pair=[];try{const bundled=hold(path.join(bundle,relative),pair);total+=fs.fstatSync(bundled.fd).size;
      need(total<=16*1024*1024&&heldHash(bundled)===digest,'Sealed cleanup source changed');}
      finally{for(const row of pair)fs.closeSync(row.fd);}
    }
    // The immutable parent materializes the controller coordination subset,
    // while the installed collector owns its independently sealed full closure.
    // Require identical child protocols and native observer, not unrelated
    // product helpers which that creator never includes in controller sources.
    for(const relative of [...coordinationFiles,'scripts/deploy/package-output-native-custody.py']){
      need(manifest.files[relative],'Cleanup coordination source missing');
      const pair=[];try{const current=hold(path.join(root,relative),pair);need(heldHash(current)===manifest.files[relative],'Selected child has not adopted the sealed cleanup coordination');}
      finally{for(const row of pair)fs.closeSync(row.fd);}
    }
    const flags=argv.slice(split+3),options=new Map();for(let i=0;i<flags.length;i++){
      const k=flags[i];need(['--repo','--allowed-root','--apply','--fetch','--max-removals','--budget-seconds','--state-file','--controller-node','--capture-dependencies'].includes(k),'Unknown original cleanup option');
      const v=['--apply','--fetch','--capture-dependencies'].includes(k)?true:flags[++i];need(v!==undefined&&(k==='--allowed-root'||!options.has(k)),'Ambiguous cleanup option');options.set(k,k==='--allowed-root'?[...(options.get(k)||[]),v]:v);
    }
    need(options.get('--repo')===record.repository&&options.get('--controller-node')===process.execPath&&options.get('--apply')===true&&options.get('--fetch')===true&&options.get('--allowed-root')?.includes(path.join(home,'.aglit-ai/package-cd/state/controllers/generations')),'Original source-only cleanup owner differs');
    need(Number.isInteger(Number(options.get('--max-removals')))&&Number(options.get('--max-removals'))>=1&&Number(options.get('--max-removals'))<=8&&Number(options.get('--budget-seconds'))>0&&Number(options.get('--budget-seconds'))<=120,'Bounded original cleanup limits required');
    // A separate cursor prevents this event from advancing/skipping the hourly
    // general worktree pass. The pruner restricts this mode to the exact pool.
    const command=[...argv],cursor=command.indexOf('--state-file');need(cursor>split,'Original fair cursor required');command[cursor+1]=path.join(home,'.aglit-ai/maintenance/prune-controller-sources.cursor.json');command.push('--controller-sources-only');
    need(heldHash(selected)===before,'Original cleanup selection changed');assertMaintenanceEnabled(selector);
    return {command,bundle,bundleId:path.basename(bundle),selectorSha256:before,selectorNative:['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(fs.fstatSync(selected.fd,{bigint:true})[k]))};
  }finally{for(const row of rows)fs.closeSync(row.fd);}
}
function runSourceMaintenance(command){
  return new Promise((resolve,reject)=>{
    let child,requestedSignal,spawnError;const handlers=new Map();
    const done=(code,signal)=>{clearTimeout(timer);for(const [name,fn]of handlers)process.off(name,fn);if(requestedSignal){const e=Error('Controller source cleanup cancelled before package admission');e.code='CONTROLLER_SOURCE_CLEANUP_CANCELLED';reject(e);}else if(spawnError&&child.pid===undefined)resolve({code:null,signal:null,notStarted:true});else if(spawnError)reject(spawnError);else resolve({code,signal});};
    try{child=spawn(command[0],command.slice(1),{cwd:path.dirname(command[1]),stdio:'inherit',shell:false});}catch(error){resolve({code:null,signal:null,notStarted:true});return;}
    for(const name of ['SIGTERM','SIGINT','SIGHUP']){const fn=()=>{requestedSignal=name;child.kill(name);};handlers.set(name,fn);process.on(name,fn);}
    // The canonical wrapper already owns a1,200s native maintenance window.
    // Stop only our child if that window fails to settle, then await its close.
    const timer=setTimeout(()=>{requestedSignal='SIGTERM';child.kill('SIGTERM');},1230000);timer.unref();
    child.once('error',error=>{spawnError=error;});child.once('close',done);
  });
}
async function collectBeforeAdmission(c){
  let selection,waiting,waitingFile,launched=false;
  try{
    c.assertOriginal();need(c.isQuiescent()===true,'Prior package owners remain active');
    need(JSON.stringify(observe(c.root,c.rows,c.record,c.launcherContractRecord))===JSON.stringify(c.original),'Original pre-admission custody changed');
    selection=originalMaintenanceSelection(c);
    waitingFile=path.join(path.dirname(c.root),waitingRelative);
    waiting={kind:'aglit-controller-source-pre-admission-v1',version:1,id:c.receipt.id,generationId:c.record.id,sourceRoot:c.root,configPath:c.configPath,admissionSha256:sha256(encode(c.receipt)),child:c.receipt.child,launcher:c.receipt.launcher,state:'waiting',packageCommandStarted:false,nativeClosureVerified:false,collector:{bundle:selection.bundle,bundleId:selection.bundleId,selectorSha256:selection.selectorSha256,selectorNative:selection.selectorNative},observedAt:new Date().toISOString()};
    exclusive(waitingFile,waiting);c.assertOriginal();need(c.isQuiescent()===true,'Package ownership changed before source cleanup');
    launched=true;const outcome=await runSourceMaintenance(selection.command);
    // This is only a returned invocation marker, never a descendant-closure
    // claim. Complete it BEFORE any product admission; late collectors refuse.
    exclusive(path.join(path.dirname(c.root),waitingCompleteRelative),{kind:'aglit-controller-source-pre-admission-complete-v1',version:1,id:c.receipt.id,generationId:c.record.id,waitingSha256:sha256(encode(waiting)),state:'returned',code:outcome.code,signal:outcome.signal,nativeClosureVerified:false,observedAt:new Date().toISOString()});
  }catch(error){
    deferred();if(error.code==='CONTROLLER_SOURCE_CLEANUP_CANCELLED'||launched)throw error;
    // No cleanup child was started. Disable a partially recorded waiting scope
    // before valid normal work continues; unknown records remain protected.
    if(waiting&&waitingFile)try{exclusive(path.join(path.dirname(c.root),waitingCompleteRelative),{kind:'aglit-controller-source-pre-admission-complete-v1',version:1,id:c.receipt.id,generationId:c.record.id,waitingSha256:sha256(encode(waiting)),state:'deferred-before-spawn',nativeClosureVerified:false,observedAt:new Date().toISOString()});}catch{throw Error('Original pre-admission scope remains unresolved');}
  }
}

module.exports = { admit, waitForCollector, originalMaintenanceSelection, runSourceMaintenance, assertMaintenanceEnabled };
