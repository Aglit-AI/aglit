#!/usr/bin/env python3
"""Serialize original Darwin pnpm writers and its supported idle store prune.

Never selects a different dependency/store graph or removes cache payloads itself.
Unconfirmed children/owners retain their original locks and evidence.
"""
import base64, ctypes, hashlib, importlib.util, json, os, pwd, re, signal, socket, stat, subprocess, sys, threading, time, uuid
from pathlib import Path
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[2]
DIAGNOSTIC_PHASE='request'
REFUSAL_CODES={
    'Original frozen producer arguments required':'producer-arguments',
    'Original native helper inputs required':'helper-inputs',
    'Original native pnpm image required':'package-manager-image',
    'Owned bounded native pnpm image required':'package-manager-ownership',
    'Original sparse input closure required':'input-projection',
    'Original heavy ancestry unavailable':'heavy-ancestry',
    'Original waiting Node image required':'waiting-node-image',
    'Original native heavy wrapper required':'heavy-wrapper',
    'Original heavy lease differs':'heavy-lease',
    'lease-owned-namespace':'lease-owned-namespace',
    'lease-owned-volume':'lease-owned-volume',
    'lease-owned-parent':'lease-owned-parent',
    'lease-owned-file':'lease-owned-file',
    'lease-owned-mode':'lease-owned-mode',
    'lease-owned-open':'lease-owned-open',
    'lease-owned-bytes':'lease-owned-bytes',
    'lease-owned-schema':'lease-owned-schema',
    'Original native namespace required':'namespace-identity',
    'Original pnpm source input changed':'source-input-changed',
    'Original configured writer identity changed':'writer-root-changed',
    'Unknown package-manager writer protects store':'native-writer-present',
    'Native pnpm pin differs':'package-manager-version',
    'Original native store path differs':'store-path',
    'Unreviewed cache/hooks/global store protected':'cache-or-hook-config',
    'Original pnpm command stopped':'command-stopped',
    'Native pnpm closure uncertain; original locks/evidence preserved':'native-closure-unconfirmed',
    'Native pnpm child unconfirmed; original locks/evidence preserved':'native-child-unconfirmed',
}

def need(value,message):
    if not value:raise RuntimeError(message)
def encode(v):return (json.dumps(v,sort_keys=True,separators=(',',':'))+'\n').encode()
def sha(v):return hashlib.sha256(v).hexdigest()
def raw(path,maximum=8*1024**2):
    p=Path(path);s=p.lstat();need(p.resolve()==p and stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid in (0,os.getuid()) and not s.st_mode&0o022 and 0<=s.st_size<=maximum,'Original owned bounded input required')
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        before=(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_flags)
        chunks=[];length=0
        while length<=maximum:
            block=os.read(fd,min(1024**2,maximum+1-length))
            if not block:break
            chunks.append(block);length+=len(block)
        value=b''.join(chunks)
        stamp=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns,s.st_flags)
        need(len(value)==s.st_size and stamp(os.fstat(fd))==before==stamp(p.lstat()),'Original input changed')
        return value
    finally:os.close(fd)
def directory(p,create=False):
    p=Path(p)
    if create:
        try:p.mkdir(mode=0o700)
        except FileExistsError:pass
    s=p.lstat();need(p.resolve()==p and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and not s.st_mode&0o022,'Original native namespace required')
    fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:return {'device':s.st_dev,'inode':s.st_ino,'mode':s.st_mode,'uid':s.st_uid,'gid':s.st_gid,'flags':s.st_flags,'birth':core.birth(fd),'metadata':core.metadata(fd),'volume':core.volume(fd)}
    finally:os.close(fd)
def write(p,value,raw_bytes=False):
    p=Path(p);b=value if raw_bytes else encode(value);need(isinstance(b,bytes),'Exact retained diagnostic bytes required');need(len(b)<=1024**2,'Bounded private owner evidence required')
    fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    try:
        view=memoryview(b)
        while view:view=view[os.write(fd,view):]
        os.fsync(fd)
    finally:os.close(fd)
    fd=os.open(p.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def rename_exclusive(parent,old,new):
    fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        fn=ctypes.CDLL(None,use_errno=True).renameatx_np;fn.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint];fn.restype=ctypes.c_int
        if fn(fd,os.fsencode(old),fd,os.fsencode(new),4):raise OSError(ctypes.get_errno(),'Native namespace occupied')
        os.fsync(fd)
    finally:os.close(fd)
def lock(parent,name,owner):
    staging='.native-pnpm-owner-'+str(uuid.uuid4());path=parent/staging;path.mkdir(mode=0o700);identity=directory(path);write(path/'owner.json',owner)
    try:rename_exclusive(parent,staging,name)
    except Exception:
        # Only the exact newly created, unclaimed two-entry namespace can close.
        need(directory(path)==identity and sorted(os.listdir(path))==['owner.json'] and raw(path/'owner.json')==encode(owner),'Unclaimed owner changed')
        (path/'owner.json').unlink();path.rmdir();raise
    target=parent/name
    def check():need(directory(target)==identity and sorted(os.listdir(target))==['owner.json'] and raw(target/'owner.json')==encode(owner),'Original pnpm lock changed')
    def close():
        check();closed='.native-pnpm-closed-'+str(uuid.uuid4());rename_exclusive(parent,name,closed);p=parent/closed
        need(directory(p)==identity and raw(p/'owner.json')==encode(owner),'Original closed owner differs');(p/'owner.json').unlink();p.rmdir()
    return check,close


def member_snapshot(p,fd=None):
    own=fd is None
    if own:fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        s=os.fstat(fd);need(stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and not s.st_mode&0o077 and s.st_nlink==1 and not s.st_flags and 0<s.st_size<=1024**2,'Private terminal diagnostic member required')
        need(core.same_named(fd,p.lstat()),'Terminal diagnostic name changed')
        before=[core.stamp(s),core.birth(fd),core.metadata(fd),core.volume(fd)];os.lseek(fd,0,os.SEEK_SET);chunks=[];total=0
        while total<=1024**2:
            block=os.read(fd,min(65536,1024**2+1-total))
            if not block:break
            chunks.append(block);total+=len(block)
        value=b''.join(chunks);need(total==s.st_size,'Full held diagnostic bytes required')
        need(core.same_named(fd,p.lstat()) and before==[core.stamp(os.fstat(fd)),core.birth(fd),core.metadata(fd),core.volume(fd)],'Terminal diagnostic changed')
        return {'native':before,'sha256':sha(value)}
    finally:
        if own:os.close(fd)
def terminal_members(attempt):
    names=sorted(os.listdir(attempt));need(4<=len(names)<=64 and all(name in ('request.json','owner.json','result.json','closure.json') or re.fullmatch('[1-9][0-9]?\.(?:intent|child|closed)\.json',name) for name in names),'Closed bounded terminal members required')
    return {'kind':'aglit-native-pnpm-terminal-members-v1','version':1,'directory':directory(attempt),'members':{name:member_snapshot(attempt/name) for name in names}}
def compact_records(records):
    # Only this protocol's positively joined, successful and parent-acknowledged
    # diagnostic envelope is eligible. No graph/store/build payload is a member.
    names=os.listdir(records);need(len(names)<=4096,'Unresolved native pnpm diagnostic inventory protected')
    latest=records/'retention-latest.json';pinned=json.loads(raw(latest)).get('attemptId') if latest.exists() else None
    candidates=[]
    for name in names:
        if not re.fullmatch('[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',name):continue
        p=records/name
        try:
            envelope=json.loads(raw(p/'terminal-members.json'));ack=json.loads(raw(p/'acknowledged.json'));result=json.loads(raw(p/'result.json'));closure=json.loads(raw(p/'closure.json'))
            need(set(envelope)=={'kind','version','directory','members'} and envelope['kind']=='aglit-native-pnpm-terminal-members-v1' and envelope['version']==1 and directory(p)==envelope['directory'],'Original closed diagnostic directory required')
            need(set(ack)=={'kind','version','id','requestSha256','resultSha256','closureSha256','exitCode'} and ack['kind']=='aglit-native-pnpm-store-acknowledged-v1' and ack['version']==1 and ack['id']==name and ack['exitCode']==0 and ack['resultSha256']==sha(raw(p/'result.json')) and ack['closureSha256']==sha(raw(p/'closure.json')) and ack['requestSha256']==sha(raw(p/'request.json')),'Original parent acknowledgement required')
            need(set(result)=={'kind','version','operation','exitCode','store','metadataCache','configSha256','nativeGroupsClosed','nativeDescendantClosureVerified','sourceRetirementAuthorized','stdoutSha256','stderrSha256'} and result['kind']=='aglit-native-pnpm-store-result-v1' and result['version']==1 and result['operation'] in ('install','mobile','prune') and result['nativeDescendantClosureVerified'] is False and result['sourceRetirementAuthorized'] is False and set(closure)=={'kind','version','id','requestSha256','commandStarted','nativeGroupsClosed','nativeDescendantClosureVerified','sourceRetirementAuthorized'} and closure['kind']=='aglit-native-pnpm-store-closure-v1' and closure['version']==1 and closure['commandStarted'] is True and closure['nativeDescendantClosureVerified'] is False and closure['sourceRetirementAuthorized'] is False,'Known terminal diagnostic schemas required')
            need(result.get('exitCode')==0 and result.get('nativeGroupsClosed') is True and closure.get('nativeGroupsClosed') is True and closure.get('id')==name and closure.get('requestSha256')==ack['requestSha256'],'Original positive command closure required')
            expected=set(envelope['members'])|{'terminal-members.json','acknowledged.json'}
            need(4<=len(envelope['members'])<=64 and all(n in ('request.json','owner.json','result.json','closure.json') or re.fullmatch('[1-9][0-9]?\.(?:intent|child|closed)\.json',n) for n in envelope['members']) and set(os.listdir(p))==expected and all(member_snapshot(p/n)==row for n,row in envelope['members'].items()),'Original terminal membership changed')
            candidates.append((p.stat().st_mtime_ns,name,envelope,expected))
        except Exception:continue
    # Retain current plus the newest 64 acknowledged successes; do at most eight
    # exact retired diagnostic directories in one normal writer/idle visit.
    candidates.sort(reverse=True,key=lambda row:row[0])
    for _,name,envelope,expected in candidates[64:72]:
        if name==pinned:continue
        p=records/name;held={}
        try:
            for n in sorted(expected):
                fd=os.open(p/n,os.O_RDONLY|os.O_NOFOLLOW);held[n]=(fd,member_snapshot(p/n,fd))
            core.native_closed([p],held=tuple(v[0] for v in held.values()))
            need(directory(p)==envelope['directory'] and set(os.listdir(p))==expected and all(member_snapshot(p/n,fd)==row for n,(fd,row) in held.items()),'Diagnostic admission changed')
            claimed='.terminal-diagnostic-'+name;rename_exclusive(records,name,claimed);q=records/claimed
            need(directory(q)==envelope['directory'] and set(os.listdir(q))==expected,'Exact terminal diagnostic claim changed')
            core.native_closed([p,q],held=tuple(v[0] for v in held.values()))
            for n,(fd,row) in held.items():
                core.bound();need(member_snapshot(q/n,fd)==row,'Claimed diagnostic member changed');(q/n).unlink()
            need(not os.listdir(q) and directory(q)==envelope['directory'],'Claimed diagnostic directory changed');q.rmdir()
            parent=os.open(records,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(parent)
            finally:os.close(parent)
        finally:
            for fd,_ in held.values():os.close(fd)

def main():
    global core,DIAGNOSTIC_PHASE
    need(sys.platform=='darwin' and os.getuid()==os.geteuid() and os.getpgrp()==os.getpid(),'Original Darwin guardian required')
    core_path=ROOT/'scripts/deploy/package-output-native-custody.py';core_raw=raw(core_path)
    request_raw=sys.stdin.buffer.read(1024**2+1);need(len(request_raw)<=1024**2,'Bounded original request required');r=json.loads(request_raw)
    need(set(r)=={'version','id','root','source','cwd','operation','args','pm','node','inputs','projection','configPath','writerRoots'} and r['version']==1 and r['root']==str(ROOT) and r['operation'] in ('install','mobile','prune') and re.fullmatch('[a-f0-9]{40}',r['source']) and isinstance(r['inputs'],list) and 3<=len(r['inputs'])<=512,'Closed original pnpm operation required')
    need(Path(r['cwd']).resolve()==Path(r['cwd']) and (r['cwd']==str(ROOT) or r['cwd'].startswith(str(ROOT)+'/packages/')),'Original package cwd required')
    need(isinstance(r['id'],str) and re.fullmatch('[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',r['id']),'Original request ID required')
    # Closed producer grammar precedes every request/argument evidence write.
    # Credentials, registry/config overrides and arbitrary package names cannot
    # enter even through a direct invocation of this public helper.
    if r['operation']=='install':
        common=['--frozen-lockfile','--ignore-scripts','--package-import-method=clone']
        ordinary=[['install','--filter','@aglit-ai/'+name+'...',*common] for name in ('public-api','web-app')]
        ordinary.append(['install','--filter','@aglit-ai/desktop-app...','--filter','@aglit-ai/model-proxy-service...',*common])
        model=['install','--workspace-packages','packages/host-setup-shared','--workspace-packages','packages/model-proxy-service','--filter','@aglit-ai/model-proxy-service...','--node-linker=isolated',*common]
        need(r['args'] in ordinary and r['cwd']==str(ROOT) or r['args']==model and r['cwd']==str(ROOT/'packages/model-proxy-service'),'Original frozen producer arguments required')
    elif r['operation']=='mobile':need(r['args']==[] and r['cwd']==str(ROOT/'packages/mobile-app'),'Original mobile scope only')
    else:need(r['args']==[] and r['configPath']==str(Path(pwd.getpwuid(os.getuid()).pw_dir)/'.aglit-ai/package-cd/config.json'),'Canonical idle prune only')
    need(len(r['args'])<=64 and all(isinstance(v,str) and len(v)<=4096 and not any(c in v for c in '\0\r\n') for v in r['args']),'Bounded package-manager arguments required')
    DIAGNOSTIC_PHASE='helper-inputs'
    inputs={Path(x['path']):x['sha256'] for x in r['inputs']};need(len(inputs)==len(r['inputs']) and inputs.get(core_path)==sha(core_raw) and inputs.get(Path(__file__).resolve())==sha(raw(Path(__file__).resolve())),'Original native helper inputs required')
    # Compile the exact held/hashed core bytes rather than importing by pathname
    # before admission or reopening it between verification and execution.
    spec=importlib.util.spec_from_file_location('pnpm_native_custody',core_path);core=importlib.util.module_from_spec(spec);exec(compile(core_raw,str(core_path),'exec'),core.__dict__)
    core.DEADLINE=time.monotonic()+1100
    native_capture=core.capture;unconfirmed=set()
    def observed_capture(args,timeout,maximum,env=None,pass_fds=(),on_started=None,on_closed=None):
        token=str(uuid.uuid4())
        def started(pid):
            unconfirmed.add(token)
            if on_started:on_started(pid)
        def closed(pid,status):
            if on_closed:on_closed(pid,status)
            unconfirmed.discard(token)
        return native_capture(args,timeout,maximum,env=env,pass_fds=pass_fds,on_started=started,on_closed=closed)
    # Inventory/Git children count too: a read-only exception is not evidence
    # that an original spawned child/group was positively joined.
    core.capture=observed_capture;core.N['capture']=observed_capture
    DIAGNOSTIC_PHASE='package-manager-image'
    pm=Path(r['pm']);need(pm.is_absolute() and pm.resolve()==pm and pm.name=='pnpm','Original native pnpm image required')
    pm_fd=os.open(pm,os.O_RDONLY|os.O_NOFOLLOW);pm_stat=os.fstat(pm_fd)
    need(stat.S_ISREG(pm_stat.st_mode) and pm_stat.st_uid in (0,os.getuid()) and not pm_stat.st_mode&0o022
         and pm_stat.st_nlink==1 and 0<pm_stat.st_size<=256*1024**2,'Owned bounded native pnpm image required')
    pm_native=(core.stamp(pm_stat),core.birth(pm_fd),core.metadata(pm_fd));pm_digest=hashlib.sha256()
    for block in iter(lambda:os.read(pm_fd,1024**2),b''):pm_digest.update(block)
    pm_hash=pm_digest.hexdigest()
    def image_check():
        need(core.same_named(pm_fd,pm.lstat()) and (core.stamp(os.fstat(pm_fd)),core.birth(pm_fd),core.metadata(pm_fd))==pm_native,'Original pnpm image changed')
        os.lseek(pm_fd,0,os.SEEK_SET);h=hashlib.sha256()
        for block in iter(lambda:os.read(pm_fd,1024**2),b''):h.update(block)
        need(h.hexdigest()==pm_hash,'Original pnpm image bytes changed')
    DIAGNOSTIC_PHASE='input-projection'
    projection=r['projection'];need(isinstance(projection,dict) and set(projection)=={'listingSha256','selectors','absent','controls'} and re.fullmatch('[a-f0-9]{64}',projection['listingSha256']) and isinstance(projection['selectors'],list) and 10<=len(projection['selectors'])<=64 and all(isinstance(v,str) and 0<len(v)<=256 and not any(c in v for c in '\0\r\n') for v in projection['selectors']) and isinstance(projection['absent'],list) and len(projection['absent'])<=512 and isinstance(projection['controls'],list) and len(projection['controls']) in (0,2),'Original sparse input closure required')
    def source_check():
        for p,h in inputs.items():need(p.is_relative_to(ROOT) and sha(raw(p))==h,'Original pnpm source input changed')
        for row in projection['absent']:
            p=Path(row['path']);need(set(row)=={'path','treeSha256'} and p.is_relative_to(ROOT) and not os.path.lexists(p),'Original projected absence changed')
            tree=core.capture(['/usr/bin/git','--no-optional-locks','-C',str(ROOT),'ls-tree',r['source'],'--',str(p.relative_to(ROOT))],10,16384)
            need(tree.returncode==0 and not tree.stderr and sha(tree.stdout)==row['treeSha256'],'Original absent Git member changed')
        unknown=core.capture(['/usr/bin/git','--no-optional-locks','-c','core.fsmonitor=false','-C',str(ROOT),'ls-files','--others','-z','--',*projection['selectors']],10,1024**2)
        need(unknown.returncode==0 and not unknown.stderr and not unknown.stdout,'Untracked pnpm source input appeared')
        listing=core.capture(['/usr/bin/git','--no-optional-locks','-c','core.fsmonitor=false','-C',str(ROOT),'ls-files','-v','-z','--',*projection['selectors']],10,1024**2)
        need(listing.returncode==0 and not listing.stderr and sha(listing.stdout)==projection['listingSha256'],'Original sparse membership changed')
        for row,name in zip(projection['controls'],['index','info/sparse-checkout']):
            path=core.capture(['/usr/bin/git','--no-optional-locks','-C',str(ROOT),'rev-parse','--git-path',name],10,16384)
            need(path.returncode==0 and not path.stderr and set(row)=={'path','sha256'} and str((ROOT/path.stdout.decode().strip()).resolve())==row['path'] and sha(raw(row['path']))==row['sha256'],'Original sparse Git control changed')
        q=core.capture(['/usr/bin/git','--no-optional-locks','-c','core.fsmonitor=false','-C',str(ROOT),'rev-parse','HEAD'],10,4096)
        need(q.returncode==0 and not q.stderr and q.stdout.decode().strip()==r['source'],'Original source advanced')
    DIAGNOSTIC_PHASE='heavy-ancestry'
    parent=core.occurrence(os.getppid());ancestors=[];pid=os.getppid();owner_pid=int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','0'))
    for _ in range(24):
        argv,current=core.original_argv(pid);ancestors.append((current,argv))
        if pid==owner_pid:break
        pid=current['ppid']
    else:raise RuntimeError('Original heavy ancestry unavailable')
    need(Path(r['node']).resolve()==Path(r['node']) and r['node']==str(Path(ancestors[0][1][0]).resolve()),'Original waiting Node image required')
    node_hash=sha(raw(r['node'],256*1024**2))
    heavy_path=Path(ancestors[-1][1][1])
    need(ancestors[-1][0]['uid']==os.getuid() and heavy_path.name=='with-heavy-deploy-lease.js'
         and sha(raw(heavy_path))==inputs[ROOT/'scripts/deploy/with-heavy-deploy-lease.js'],'Original native heavy wrapper required')
    DIAGNOSTIC_PHASE='heavy-lease'
    lease_root=Path(os.environ['AGLIT_HEAVY_DEPLOY_LOCK_ROOT']);lease_path=lease_root/'build.lease/owner.json'
    ns={};exec(compile(raw(ROOT/'scripts/deploy/package-dependency-heavy-lease.py'),str(ROOT/'scripts/deploy/package-dependency-heavy-lease.py'),'exec'),ns)
    lease_reader=ns['OwnedHeavyLease'](vars(core),ROOT,lease_path,need);_,lease=lease_reader.read();stable_lease={k:v for k,v in lease.items() if k!='heartbeatAt'}
    need(lease['pid']==owner_pid and lease['family']=='build' and lease['hostname']==socket.gethostname(),'Original heavy lease differs')
    # The lower walk intentionally ends at the held heavy owner. Normal idle
    # maintenance's PackageCD caller is ABOVE that wrapper, not its descendant.
    # Prove that separate native chain only for prune; never drop the caller
    # check or reinterpret the already admitted heavy boundary.
    prune_ancestors=[]
    if r['operation']=='prune':
        pid=ancestors[-1][0]['ppid'];seen={row['pid'] for row,_ in ancestors};deadline=time.monotonic()+5
        for _ in range(24):
            need(time.monotonic()<deadline and isinstance(pid,int) and pid>1 and pid not in seen,'Bounded original idle ancestry required')
            seen.add(pid);argv,current=core.original_argv(pid)
            need(current['uid']==os.getuid(),'Original idle ancestor owner differs')
            prune_ancestors.append((current,argv))
            if len(argv)>=2 and Path(argv[1]).is_absolute() and Path(argv[1]).resolve()==ROOT/'packages/pipeline-app/scripts/package-cd.cjs':break
            pid=current['ppid']
        else:raise RuntimeError('Original normal PackageCD idle ancestry unavailable')
    writer_bindings=[]
    def writer_check():
        for p,fd,identity in writer_bindings:
            need(p.resolve()==p and core.same_named(fd,p.lstat()) and
                 [os.fstat(fd).st_dev,core.stamp(os.fstat(fd)),core.birth(fd),core.metadata(fd),core.volume(fd)]==identity,
                 'Original configured writer identity changed')
    def owner_check():
        writer_check()
        need(core.occurrence(parent['pid'])==parent and os.getppid()==parent['pid'],'Original pnpm producer closed')
        for old,argv in [*ancestors,*prune_ancestors]:
            a,n=core.original_argv(old['pid']);need(n==old and a==argv,'Original waiting ancestor changed')
        _,v=lease_reader.read();need({k:x for k,x in v.items() if k!='heartbeatAt'}==stable_lease,'Original heavy owner changed')
    DIAGNOSTIC_PHASE='native-namespaces'
    home=Path(pwd.getpwuid(os.getuid()).pw_dir).resolve();authority=home/'.aglit-ai';directory(authority,True);pipeline=authority/'pipelines';directory(pipeline,True);directory(pipeline/'cache',True);cache=pipeline/'cache/pnpm';directory(cache,True);store_parent=cache/'store';directory(store_parent,True)
    records=pipeline/'native-pnpm-store';directory(records,True)
    # Closed successes compact under their original private native evidence.
    # Failure, unknown and unacknowledged records are never treated as stale.
    ident=r['id'];attempt=records/ident
    owner={'kind':'aglit-native-pnpm-store-owner-v1','version':1,'id':ident,'pid':os.getpid(),'parent':parent,'source':r['source'],'operation':r['operation'],'requestSha256':sha(request_raw)}
    locks=[];all_closed=True;command_index=0;complete=False;stopped=threading.Event();failure=[];mutating=False;active_child={};pruning=threading.Event()
    def watch():
        while not stopped.wait(.2):
            try:
                owner_check()
                if pruning.is_set():process_census()
            except Exception:failure.append('original-owner-closed');core.STOP=True;return
    thread=threading.Thread(target=watch,daemon=True);thread.start()
    signal.signal(signal.SIGTERM,lambda *_:setattr(core,'STOP',True));signal.signal(signal.SIGINT,lambda *_:setattr(core,'STOP',True))
    def command(args,maximum=8*1024**2,program=None):
        nonlocal command_index,all_closed,mutating
        owner_check();source_check();image_check();command_index+=1;joined={};child={};n=command_index
        program=program or r['pm'];need(program==r['pm'] or program==r['node'] and sha(raw(program,256*1024**2))==node_hash,'Original command image differs')
        if program==r['pm']:args=['--store-dir',str(store_parent),'--state-dir',str(cache/'metadata'),*args]
        write(attempt/(str(n)+'.intent.json'),{'kind':'aglit-native-pnpm-command-v1','program':program,'args':args,'parent':parent,'guardian':core.occurrence(os.getpid())})
        def start(pid):
            child['occurrence']=core.occurrence(pid);active_child['occurrence']=child['occurrence'];write(attempt/(str(n)+'.child.json'),{'child':child['occurrence'],'guardian':core.occurrence(os.getpid())})
        def close(pid,status):
            need(child.get('occurrence',{}).get('pid')==pid,'Original native child differs');write(attempt/(str(n)+'.closed.json'),{'child':child['occurrence'],'exitCode':status,'ownedNativeGroupClosed':True,'nativeDescendantClosureVerified':False});joined['yes']=True;active_child.clear()
        all_closed=False;mutating=True
        try:
            result=core.capture([program,*args],900,maximum,env=dict(os.environ),on_started=start,on_closed=close)
            image_check();return result
        finally:all_closed=joined.get('yes') is True
    def process_census():
        # Existing ownership excludes cooperative writers. A fresh complete
        # all-user native census also watches for unadopted package managers;
        # observing one cancels only this guardian's own pruning child.
        result=subprocess.run(['/bin/ps','-axo','pid=,pgid=,command=','-ww'],capture_output=True,timeout=5)
        need(len(result.stdout)<=8*1024**2,'Bounded native process inventory required')
        need(result.returncode==0 and not result.stderr,'Complete package-manager census required')
        allowed={os.getpid()}
        for occurrence,_ in ancestors:
            try:
                if core.occurrence(occurrence['pid'])==occurrence:allowed.add(occurrence['pid'])
            except Exception:pass
        for line in result.stdout.decode('utf8','strict').splitlines():
            parts=line.strip().split(None,2);need(len(parts)==3,'Complete native process inventory required')
            if re.search(r'(?:^|/)(?:pnpm(?:\.cjs|\.mjs)?|npm-cli\.js|npx-cli\.js|corepack(?:\.cjs)?)(?:\s|$)',parts[2]):
                child=active_child.get('occurrence');owned=False
                if child and int(parts[1])==child['pid']:
                    # The original unreaped child reserves the process-group ID.
                    owned=core.occurrence(child['pid'])==child
                need(int(parts[0]) in allowed or owned,'Unknown package-manager writer protects store')
    def native_idle(paths):
        writer_check()
        roots=[str(p) for p in paths if p.exists()]+[str(p) for p,_,_ in writer_bindings]
        core.native_closed(roots,held=tuple(fd for _,fd,_ in writer_bindings),command_pids=(os.getpid(),))
        writer_check();process_census()
    try:
        DIAGNOSTIC_PHASE='namespace-claims'
        locks.append(lock(records,'.metadata-lock',owner));locks.append(lock(store_parent,'.aglit-native-sharing-lock',owner))
        compact_records(records)
        attempt.mkdir(mode=0o700);write(attempt/'request.json',request_raw,raw_bytes=True);write(attempt/'owner.json',owner)
        DIAGNOSTIC_PHASE='source-and-owner'
        source_check();owner_check()
        native_idle([store_parent/'v11',cache/'metadata'])
        # All discovery commands may bootstrap the pinned manager, so even
        # --version runs inside both original CAS and metadata leases.
        DIAGNOSTIC_PHASE='package-manager-qualification'
        version=command(['--version']);need(version.returncode==0 and not version.stderr and version.stdout.decode().strip()=='12.6.0','Native pnpm pin differs')
        selected=command(['store','path']);need(selected.returncode==0 and not selected.stderr and selected.stdout.decode().strip()==str(store_parent/'v11'),'Original native store path differs')
        response=command(['config','list','--json']);need(response.returncode==0 and not response.stderr,'Original pnpm configuration unavailable');config=json.loads(response.stdout)
        normalized={k.replace('-','').replace('_','').lower():v for k,v in config.items()}
        need(normalized.get('statedir')==str(cache/'metadata') and not os.environ.get('XDG_CACHE_HOME') and not any(normalized.get(k) for k in ['cachedir','globalpnpmfile','pnpmfile','configdependencies','packageconfigs','enableglobalvirtualstore']),'Unreviewed cache/hooks/global store protected')
        metadata=cache/'metadata'
        # Never infer another producer's namespace from a cache directory name.
        store=store_parent/'v11';store_identity=directory(store) if store.exists() else None;metadata_identity=directory(metadata) if metadata.exists() else None
        DIAGNOSTIC_PHASE='native-idle'
        before_config=sha(encode(config));native_idle([store,metadata])
        DIAGNOSTIC_PHASE='operation'
        if r['operation']=='prune':
            cfg_raw=raw(r['configPath']);cfg=json.loads(cfg_raw);need(cfg.get('report',{}).get('key')=='package-cd:agle' and cfg.get('branch')=='master','Original idle controller config required')
            need(lease_root==home/'.aglit-ai/deploy/aglit-ai/.deploy-locks' and lease['label']=='pipeline-retention-native-pnpm','Original global maintenance owner required')
            need(isinstance(r['writerRoots'],list) and 0<len(r['writerRoots'])<=64 and len(set(r['writerRoots']))==len(r['writerRoots']),'Complete configured writer scope required')
            need(any(len(argv)>=2 and Path(argv[1]).is_absolute() and Path(argv[1]).resolve()==ROOT/'packages/pipeline-app/scripts/package-cd.cjs' for _,argv in prune_ancestors),'Original normal PackageCD idle ancestry required')
            # The original idle caller retains runner + every configured package
            # lane. Resolve current journal targets independently, not merely
            # the static config directory or a supplied source label.
            query=command(['-e',"process.stdout.write(JSON.stringify(require(process.argv[1]).writerRoots(process.argv[2])))",str(ROOT/'scripts/deploy/native-pnpm-store.cjs'),r['configPath']],1024**2,program=r['node'])
            need(query.returncode==0 and json.loads(query.stdout)==r['writerRoots'],'Current configured writer scope changed')
            # Configured sources may be immutable retained predecessors. Inspect
            # every original/current root with this frozen controller's native
            # auditor; never execute or upgrade a retained source's old helpers.
            for root in r['writerRoots']:
                p=Path(root);directory(p)
                fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                try:
                    need(core.same_named(fd,p.lstat()),'Original configured writer changed')
                    identity=[os.fstat(fd).st_dev,core.stamp(os.fstat(fd)),core.birth(fd),core.metadata(fd),core.volume(fd)]
                    writer_bindings.append((p,fd,identity))
                except Exception:os.close(fd);raise
            native_idle([store,metadata])
            pruning.set()
            try:output=command(['store','prune','--store-dir',str(store_parent)],32*1024**2)
            finally:pruning.clear()
            need(raw(r['configPath'])==cfg_raw,'Original configured writer scope changed')
            query=command(['-e',"process.stdout.write(JSON.stringify(require(process.argv[1]).writerRoots(process.argv[2])))",str(ROOT/'scripts/deploy/native-pnpm-store.cjs'),r['configPath']],1024**2,program=r['node'])
            need(query.returncode==0 and json.loads(query.stdout)==r['writerRoots'],'Current configured writer scope changed')
        elif r['operation']=='mobile':output=command([str(ROOT/'scripts/deploy/mobile-dependency-scope.cjs')],32*1024**2,program=r['node'])
        else:output=command(r['args'],32*1024**2)
        source_check();owner_check();native_idle([store,metadata])
        need(not store_identity or directory(store)==store_identity,'Original CAS namespace changed')
        need(not metadata_identity or directory(metadata)==metadata_identity,'Original metadata cache namespace changed')
        response=command(['config','list','--json']);need(response.returncode==0 and not response.stderr and sha(encode(json.loads(response.stdout)))==before_config,'Original pnpm config changed')
        need(all_closed and not failure and not core.STOP,'Original pnpm command stopped')
        result={'kind':'aglit-native-pnpm-store-result-v1','version':1,'operation':r['operation'],'exitCode':output.returncode,'store':str(store),'metadataCache':str(metadata),'configSha256':before_config,'nativeGroupsClosed':True,'nativeDescendantClosureVerified':False,'sourceRetirementAuthorized':False,'stdoutSha256':sha(output.stdout),'stderrSha256':sha(output.stderr)}
        write(attempt/'result.json',result);complete=True
        print(json.dumps({**result,'receipt':str(attempt/'result.json'),'stdout':base64.b64encode(output.stdout).decode(),'stderr':base64.b64encode(output.stderr).decode()},separators=(',',':')))
    finally:
        try:
            stopped.set();thread.join(timeout=6);need(not thread.is_alive(),'Native owner monitor closure uncertain')
            # Cancellation is not success. Only positive native group cleanup plus
            # a fresh complete store/cache census can close this exact owner's locks.
            if not mutating:
                need(not unconfirmed,'Original preclaim child closure unavailable')
                for check,_ in locks:check()
                if attempt.exists():write(attempt/'preclaim-closed.json',{'kind':'aglit-native-pnpm-preclaim-closed-v1','commandStarted':False,'sourceRetirementAuthorized':False})
                for _,close in reversed(locks):close()
            elif all_closed and not unconfirmed:
                core.STOP=False;core.DEADLINE=time.monotonic()+90
                try:
                    native_idle([store_parent/'v11',cache/'metadata'])
                    for check,_ in locks:check()
                    if not complete:write(attempt/'failed-closed.json',{'kind':'aglit-native-pnpm-failed-closed-v1','nativeGroupsClosed':True,'nativeDescendantClosureVerified':False,'sourceRetirementAuthorized':False})
                    for _,close in reversed(locks):close()
                except Exception:raise RuntimeError('Native pnpm closure uncertain; original locks/evidence preserved')
            else:raise RuntimeError('Native pnpm child unconfirmed; original locks/evidence preserved')
            if not attempt.exists():print(json.dumps({'kind':'aglit-native-pnpm-preclaim-result-v1','version':1,'id':ident,'requestSha256':sha(request_raw),'commandStarted':False,'originalNamespaceLeasesClosed':True},separators=(',',':')))
            if attempt.exists():write(attempt/'closure.json',{'kind':'aglit-native-pnpm-store-closure-v1','version':1,'id':ident,'requestSha256':sha(request_raw),'commandStarted':mutating,'nativeGroupsClosed':all_closed,'nativeDescendantClosureVerified':False,'sourceRetirementAuthorized':False})
            if complete:write(attempt/'terminal-members.json',terminal_members(attempt))
        finally:
            errors=[]
            for fd in [*(fd for _,fd,_ in writer_bindings),pm_fd]:
                try:os.close(fd)
                except OSError as error:errors.append(error)
            if errors:raise RuntimeError('Original native descriptor closure failed') from errors[0]

if __name__=='__main__':
    try:main()
    except Exception as error:
        sys.stderr.write(json.dumps({'kind':'aglit-native-pnpm-refusal-v1','phase':DIAGNOSTIC_PHASE,'code':REFUSAL_CODES.get(str(error),'observation-unavailable')},separators=(',',':'))+'\n')
        sys.stderr.write('Original pnpm store custody deferred; preserve graph, locks and evidence.\n');sys.exit(75)
