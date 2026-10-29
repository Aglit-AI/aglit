#!/usr/bin/env python3
"""Capture original successful archive custody and retire one fixed failed log.

Signed archives have no retirement command. The separate failed-log policy never
adopts IPA/archive payloads. Native historical descendants remain unknown.
"""
import argparse,hashlib,importlib.abc,importlib.util,json,os,plistlib,re,signal,stat,sys,threading,time,uuid,zipfile
from pathlib import Path
sys.dont_write_bytecode=True
ABI='aglit-native-output-tree-custody-v1'
POLICY='superseded-original-ios-copied-archive-v1'
FAILED_POLICY='completed-failed-ios-log-retirement-v1'
UUID=re.compile(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}')
SHA=re.compile(r'[a-f0-9]{64}')

def need(ok,message):
    if not ok:raise RuntimeError(message)

def strict(raw):
    def pairs(items):
        value={}
        for key,item in items:
            need(key not in value,'Duplicate original mobile custody key');value[key]=item
        return value
    return json.loads(raw,object_pairs_hook=pairs)

def digest(raw):return hashlib.sha256(raw).hexdigest()

def held_source(path):
    need(path.is_absolute()and path.resolve()==path,'Canonical original native source required')
    s=path.lstat();need(stat.S_ISREG(s.st_mode)and s.st_uid==os.getuid()and s.st_nlink==1 and not s.st_flags and not s.st_mode&0o022 and 0<s.st_size<256*1024,'Original bounded native source required')
    f=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        raw=os.read(f,256*1024)
        stamp=lambda z:(z.st_dev,z.st_ino,z.st_mode,z.st_uid,z.st_gid,z.st_size,z.st_mtime_ns,z.st_ctime_ns,z.st_flags)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(f))==stamp(path.lstat()),'Native source changed while held')
        return raw,stamp(s)
    finally:os.close(f)

def load_core(root):
    path=root/'scripts/deploy/package-output-native-custody.py';raw,identity=held_source(path)
    class FrozenSource(importlib.abc.SourceLoader):
        def get_filename(self,fullname):return str(path)
        def get_data(self,name):
            if name!=str(path):raise FileNotFoundError(name)
            return raw
        def set_data(self,*_args,**_kwargs):raise RuntimeError('Native bytecode writes forbidden')
    spec=importlib.util.spec_from_loader('aglit_original_mobile_native_core',FrozenSource())
    core=importlib.util.module_from_spec(spec);spec.loader.exec_module(core)
    need(getattr(core,'NATIVE_TREE_CUSTODY_ABI',None)==ABI,'Qualified native tree ABI required')
    need(held_source(path)==(raw,identity),'Native core changed while importing')
    for name in ['capture_row','inspect_row','project_device','native_closed','Journal','drain_row','birth','metadata','volume','occurrence','validate_row']:
        need(callable(getattr(core,name,None)),'Complete qualified native core surface required')
    return core,{'path':str(path),'sha256':digest(raw),'abi':ABI}

def group_absent(pid):
    need(type(pid)is int and pid>1,'Original mobile native group required')
    try:os.killpg(pid,0)
    except ProcessLookupError:return True
    except PermissionError:return False
    return False

def original_owner_observation(core,op):
    # Only immutable native occurrence fields identify this original producer.
    # Reparenting or a process-group change cannot hide the same live process.
    expected=op.get('archiveNativeOwner');owner=op.get('owner')
    need(isinstance(expected,dict)and set(expected)=={'pid','ppid','pgid','uid','startSeconds','startMicroseconds'}and isinstance(owner,dict)and set(owner)=={'pid','parentPid','platform'},'Exact original native owner record required')
    need(all(type(expected[k])is int for k in ['pid','ppid','pgid','uid'])and 1<expected['pid']<=2147483647 and 0<expected['ppid']<=2147483647 and 0<expected['pgid']<=2147483647 and expected['uid']==os.getuid()and owner=={'pid':expected['pid'],'parentPid':expected['ppid'],'platform':'darwin'},'Original native owner identity changed')
    need(all(isinstance(expected[k],str)and expected[k].isdigit()and str(int(expected[k]))==expected[k]for k in ['startSeconds','startMicroseconds'])and int(expected['startSeconds'])>0 and 0<=int(expected['startMicroseconds'])<1000000,'Original native start occurrence required')
    immutable=lambda value:tuple(value[k]for k in ['pid','uid','startSeconds','startMicroseconds'])
    def observe():
        core.bound()
        try:return ('present',immutable(core.occurrence(expected['pid'])))
        except Exception:
            try:os.kill(expected['pid'],0)
            except ProcessLookupError:return ('absent',None)
            except Exception:return ('unknown',None)
            return ('unknown',None)
    first=observe();second=observe()
    if first!=second or first[0]=='unknown':return 'unknown'
    if first[0]=='absent':return 'absent'
    return 'same-occurrence'if first[1]==immutable(expected)else'different-occurrence'

def owner_bookkeeping(core,oid):
    capsule=Path.home()/'.aglit-ai/pipelines/release-artifacts/.package-operations'/oid
    try:
        core.canon(capsule.parent,True);core.canon(capsule,True);raw,op=core.held_record(capsule/'operation.json',16384)
        need(op.get('id')==oid and op.get('version')==2 and op.get('platform')=='ios'and op.get('copiedArchivePolicy')==POLICY,'Original mobile owner operation required')
        observed=original_owner_observation(core,op);fresh,_=core.held_record(capsule/'operation.json',16384)
        need(fresh==raw,'Original owner operation changed during observation')
        return {'operationId':oid,'operationSha256':digest(raw),'observation':observed}
    except Exception:return {'operationId':oid,'operationSha256':None,'observation':'unknown'}

def owner_projection(op):
    keys=['version','id','action','platform','sourceRoot','source','marketingVersion','outputDirectory','artifact','stateFile','createdAt','owner','previousReceiptSha256','nativeChildren','copiedArchivePolicy','archiveNativeOwner']
    return {key:op[key]for key in keys}

def original_build(core,root,capsule,historical=False):
    home=Path.home();release=home/'.aglit-ai/pipelines/release-artifacts'
    need(capsule.parent==release/'.package-operations'and UUID.fullmatch(capsule.name),'Original private mobile capsule required');core.canon(capsule.parent,True);core.canon(capsule,True)
    raw,op=core.held_record(capsule/'operation.json',16384);builtRaw,built=core.held_record(capsule/'built-package-receipt.json',16384)
    need(op.get('version')==2 and op.get('id')==capsule.name and op.get('action')=='build'and op.get('platform')=='ios'and op.get('state')=='built'and op.get('selectedReceiptPublished')is True and op.get('ownedNativeCommandGroupsClosed')is True,'Original successful v2 iOS producer required')
    need(isinstance(op.get('sourceRoot'),str)and Path(op['sourceRoot']).is_absolute()and str(Path(op['sourceRoot']))==op['sourceRoot'],'Exact original source-root provenance required')
    if not historical:need(op['sourceRoot']==str(root),'Only the original producer may create its witness')
    originalRoot=Path(op['sourceRoot'])
    need(op.get('copiedArchivePolicy')==POLICY and isinstance(op.get('archiveNativeOwner'),dict),'Original archive custody must have been admitted before this build')
    need(set(built)=={'source','version','platform','directory','artifact','sha256'}and built['platform']=='ios'and re.fullmatch('[a-f0-9]{40}',built['source'])and re.fullmatch(r'\d+\.\d+\.\d+',built['version'])and SHA.fullmatch(built['sha256'])and op.get('selectedReceiptSha256')==digest(builtRaw),'Exact original iOS built receipt required')
    output=Path(built['directory']);need(output.parent==release/'ios'and (output.name == 'current' or UUID.fullmatch(output.name))and built['artifact']==str(output/'AglitAI.ipa')and op['outputDirectory']==str(output)and op['artifact']==built['artifact']and op['source']==built['source']and op['marketingVersion']==built['version']and op['stateFile']==str(originalRoot/'.deploy-state/mobile-app-ios-package.json'),'Original copied output/receipt binding changed')
    children=op.get('nativeChildren');need(isinstance(children,list)and 0<len(children)<=4,'Original mobile command slots required')
    for child in children:
        need(type(child.get('pid'))is int and 1<child['pid']<=2147483647 and child.get('isolatedProcessGroup')is True and type(child.get('exitCode'))is int and child['exitCode']==0 and child.get('groupAbsent')is True and isinstance(child.get('exitedAt'),str)and(historical or group_absent(child['pid'])),'Original mobile build command remains unclosed')
    need(op.get('nativeDescendantClosureVerified')in[None,False],'Historic descendant closure must never be inferred')
    return {'capsule':capsule,'operationRaw':raw,'operation':op,'builtRaw':builtRaw,'built':built,'output':output,'archive':output/'AglitAI.xcarchive','groups':children}

def native_file(core,path,maximum):
    named=path.lstat();need(path.resolve()==path and stat.S_ISREG(named.st_mode)and named.st_uid==os.getuid()and named.st_nlink==1 and not named.st_flags and not named.st_mode&0o022 and 0<named.st_size<=maximum,'Original bounded plain native file required')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        witness=core.capture_node(fd,'files')
        # capture_node hashes from the same held descriptor and leaves it at EOF.
        os.lseek(fd,0,os.SEEK_SET);raw=os.read(fd,maximum+1)
        need(len(raw)==named.st_size and core.stamp(named)==core.stamp(os.fstat(fd))==core.stamp(path.lstat())and hashlib.sha512(raw).hexdigest()==witness['sha512'],'Original native file changed while held')
        core.node_guard(fd,witness,'files');return raw,witness
    finally:os.close(fd)

def bundle_tuple(info):
    need(isinstance(info,dict),'Original bundle plist required')
    value={k:info.get(k)for k in['CFBundleIdentifier','CFBundleShortVersionString','CFBundleVersion']}
    need(value['CFBundleIdentifier']=='ai.aglit.mobile'and isinstance(value['CFBundleShortVersionString'],str)and re.fullmatch(r'\d+\.\d+\.\d+',value['CFBundleShortVersionString'])and isinstance(value['CFBundleVersion'],str)and re.fullmatch(r'\d+',value['CFBundleVersion']),'Exact original native mobile bundle tuple required')
    return value

def ipa_binding(core,context):
    path=Path(context['built']['artifact']);s=path.lstat();need(path.resolve()==path and stat.S_ISREG(s.st_mode)and s.st_uid==os.getuid()and s.st_nlink==1 and not s.st_flags and not s.st_mode&0o022 and 0<s.st_size<=8*1024**3,'Original held IPA required')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        witness=core.capture_node(fd,'files');h=hashlib.sha256();os.lseek(fd,0,os.SEEK_SET)
        for block in iter(lambda:os.read(fd,1024*1024),b''):core.bound();h.update(block)
        need(h.hexdigest()==context['built']['sha256'],'Original receipt IPA full hash changed');core.node_guard(fd,witness,'files')
        with os.fdopen(os.dup(fd),'rb')as stream:
            with zipfile.ZipFile(stream)as archive:
                members=archive.infolist();need(0<len(members)<=16384 and len({v.filename for v in members})==len(members),'Complete unique IPA ZIP member set required')
                infos=[v for v in members if re.fullmatch(r'Payload/[^/]+\.app/Info\.plist',v.filename)];need(len(infos)==1 and 0<infos[0].file_size<=256*1024,'Exact original IPA Info.plist required')
                value=bundle_tuple(plistlib.loads(archive.read(infos[0])))
        need(core.same_named(fd,path.lstat()),'Original IPA path changed after bundle read');core.node_guard(fd,witness,'files')
        need(value['CFBundleShortVersionString']==context['built']['version'],'Original IPA marketing version differs from receipt')
        return {'sha256':h.hexdigest(),'native':witness,'bundle':value}
    finally:os.close(fd)

def native_device(core,output):
    f=core.open_dir(output)
    try:volume=core.volume(f);device=str(os.fstat(f).st_dev)
    finally:os.close(f)
    h=core.capture(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],10,1048576);m=core.capture(['/sbin/ifconfig','en0'],10,1048576)
    need(h.returncode==m.returncode==0 and not h.stderr and not m.stderr,'Original native mobile device required')
    hw=re.search(rb'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"',h.stdout);mac=re.search(rb'\bether\s+([a-f0-9:]{17})\b',m.stdout)
    need(hw is not None and mac is not None,'Complete original hardware/MAC binding required')
    return {'hardwareUuid':hw[1].decode().upper(),'en0Mac':mac[1].decode(),'uid':os.getuid(),'volumeUuid':volume},device

def current_parent(core,expected):
    need(os.getppid()==expected['pid'],'Original mobile parent changed')
    actual=core.occurrence(expected['pid'])
    need(actual==expected,'Original native mobile parent occurrence changed')

def heavy_guard(core,parent,initial=None):
    current_parent(core,parent);home=Path.home()
    # Ordinary builds own separate invocation roots; maintenance keeps the
    # global root. Match the inherited CJS lease selector without trusting it
    # as authority: native directory custody, owner, ancestry and wrapper follow.
    selected=os.environ.get('AGLIT_HEAVY_DEPLOY_LOCK_ROOT')or str(home/'.aglit-ai/deploy/aglit-ai/.deploy-locks')
    leaseRoot=Path(selected);need(leaseRoot.is_absolute()and str(leaseRoot)==selected,'Canonical inherited mobile lease root required')
    core.canon(leaseRoot);core.canon(leaseRoot/'build.lease')
    lock=leaseRoot/'build.lease/owner.json';_,v=core.lease_record(lock)
    need(set(v)=={'pid','label','family','hostname','cwd','startedAt','heartbeatAt'}and v['family']=='build'and v['pid']==int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','0')),'Original inherited machine-heavy lease required')
    pid,seen=parent['pid'],set()
    while pid!=v['pid']:
        need(pid>1 and pid not in seen,'Original heavy owner is not native ancestor');seen.add(pid);pid=core.occurrence(pid)['ppid']
    args,native=core.original_argv(v['pid']);need(len(args)>=3 and Path(args[0]).is_absolute()and Path(args[1]).is_absolute()and Path(args[1]).name=='with-heavy-deploy-lease.js'and Path(args[1]).parts[-3:]==('scripts','deploy','with-heavy-deploy-lease.js'),'Original native machine-heavy wrapper required')
    wrapperRaw,wrapperIdentity=held_source(Path(args[1]));started=int(native['startSeconds'])*1000000000+int(native['startMicroseconds'])*1000
    need(wrapperIdentity[6]<=started and wrapperIdentity[7]<=started,'Heavy wrapper source changed after native owner start')
    result={'leaseRoot':str(leaseRoot),'owner':{k:x for k,x in v.items()if k!='heartbeatAt'},'nativeOwner':native,'argvSha256':digest(core.encode(args)),'wrapperSha256':digest(wrapperRaw),'wrapperIdentity':wrapperIdentity}
    need(initial is None or result==initial,'Immutable original heavy lease changed')
    return result

def capture_original_archive(core,root,capsule,creator):
    context=original_build(core,root,capsule);op=context['operation'];parent=core.occurrence(os.getppid())
    need(op['owner']=={'pid':parent['pid'],'parentPid':parent['ppid'],'platform':'darwin'},'Witness may be created only by its actual original producer')
    need(op['archiveNativeOwner']==parent,'Original pre-build native producer occurrence changed')
    created=time.strptime(op['createdAt'][:19],'%Y-%m-%dT%H:%M:%S')
    import calendar
    need(calendar.timegm(created)>=int(parent['startSeconds'])-1,'Original build owner PID was reused')
    device,runDevice=native_device(core,context['output']);core.VOLUME=device['volumeUuid'];core.CONTEXT={'runDevice':runDevice};core.CURRENT_PLAN={'rows':[]};core.EXTRA_HELD=[];lease=heavy_guard(core,parent)
    # The original archive itself is immutable build output. Its complete row,
    # original receipt bytes, source and closed build slots establish custody.
    row=core.capture_row(context['archive'],'artifacts/AglitAI.xcarchive');core.CURRENT_PLAN={'rows':[row]};core.inspect_row(row);core.native_closed(context['archive']);ipa=ipa_binding(core,context)
    plistRelative='Products/Applications/AglitAI.app/Info.plist';raw,plistNative=native_file(core,context['archive']/plistRelative,256*1024)
    need(plistNative==row['tree']['files'].get(plistRelative)and bundle_tuple(plistlib.loads(raw))==ipa['bundle'],'Copied archive and original IPA full native bundle tuple differ')
    heavy_guard(core,parent,lease);fresh=original_build(core,root,capsule)
    need(fresh['operationRaw']==context['operationRaw']and fresh['builtRaw']==context['builtRaw'],'Original build/receipt changed during archive witness')
    snapshot=capsule/'archive-original-operation.json';witness=capsule/'copied-ios-archive-witness.json';seal=capsule/'copied-ios-archive-seal.json'
    need(not os.path.lexists(snapshot)and not os.path.lexists(witness)and not os.path.lexists(seal),'Existing archive witness custody must be preserved')
    originalSha=core.write_new(snapshot,context['operationRaw'],True)
    value={'kind':POLICY,'version':1,'createdAt':time.time(),'operationId':capsule.name,'sourceRoot':str(root),'source':op['source'],'outputDirectory':str(context['output']),'archive':str(context['archive']),'builtReceiptSha256':digest(context['builtRaw']),'ipaSha256':context['built']['sha256'],'originalOperationSha256':originalSha,'originalOwnerProjection':owner_projection(op),'captureNativeParent':parent,'device':device,'bootLocalDeviceObservation':runDevice,'nativeTreeSchema':ABI,'creator':creator,'ipa':ipa,'row':row,'historicalDescendantClosureVerified':False,'originalRecordedBuildGroupsClosed':True,'currentArchiveReferenceClosureAtCapture':True,'privateAllocationIsNotIdentity':True}
    sha=core.write_new(witness,value);summary={'state':'captured','version':1,'operationId':capsule.name,'witness':str(witness),'sha256':sha,'policy':POLICY,'nativeTreeSchema':ABI,'originalOperationSha256':originalSha,'builtReceiptSha256':digest(context['builtRaw']),'outputDirectory':str(context['output']),'bundle':ipa['bundle'],'historicalDescendantClosureVerified':False};sealSha=core.write_new(seal,summary)
    return {**summary,'seal':str(seal),'sealSha256':sealSha}

def completed_bookkeeping(core,capsule,wanted,context):
    retired=capsule/'archive-retirement'
    if not os.path.lexists(retired):return None
    core.canon(retired,True)
    need(set(os.listdir(retired))=={'intent.json','complete.json','journal.jsonl','claim-1-directories.json'},'Unknown or incomplete native custody remains live')
    witnessRaw,w=core.held_record(capsule/'copied-ios-archive-witness.json');need(digest(witnessRaw)==wanted and w.get('kind')==POLICY and w.get('nativeTreeSchema')==ABI and w.get('historicalDescendantClosureVerified')is False and w.get('operationId')==capsule.name,'Original native witness changed')
    row=w['row'];need(row['path']==str(context['archive'])and row['role']=='artifacts/AglitAI.xcarchive'and row['id']==digest(row['role'].encode())and row['kind']=='directory'and set(row['tree'])=={'files','directories','symlinks'}and sum(len(x)for x in row['tree'].values())<=50000,'Exact bounded copied archive witness required')
    intentRaw,intent=core.held_record(retired/'intent.json',16384);completeRaw,complete=core.held_record(retired/'complete.json',16384)
    need(set(intent)=={'kind','version','witnessSha256','originalOperationSha256','originalRowSha256','volumeUuid','createdAt','historicalDescendantClosureVerified'}and intent.get('kind')==POLICY and intent.get('version')==1 and intent.get('witnessSha256')==wanted and intent.get('originalOperationSha256')==digest(context['operationRaw'])and intent.get('originalRowSha256')==digest(core.encode(row))and intent.get('volumeUuid')==w['device']['volumeUuid']and intent.get('historicalDescendantClosureVerified')is False,'Original completed intent changed')
    need(set(complete)=={'state','witnessSha256','intentSha256','result','completedAt','freeBeforeBytes','freeAfterBytes','journalEvents','journalSha256','lastJournalLineSha256','historicalDescendantClosureVerified'}and complete.get('state')=='archive-retired'and complete.get('witnessSha256')==wanted and complete.get('intentSha256')==digest(intentRaw)and complete.get('historicalDescendantClosureVerified')is False and complete.get('result')in[{'path':row['path'],'state':'exact-original-tree-retired'},{'path':row['path'],'state':'original-custody-already-retired'}],'Original native completion changed')
    raw=core.private_bytes(retired/'journal.jsonl',96*1024**2);previous='0'*64;events={}
    for sequence,line in enumerate(raw.splitlines(keepends=True),1):
        core.bound();event=core.strict(line);need(sequence<=100004 and core.encode(event)==line and event['sequence']==sequence and event['previousSha256']==previous and event['index']==1 and event['event']in['claim-intent','claim-complete','remove-intent','remove-complete'],'Original native journal schema/chain changed');key=(event['event'],event.get('relative'));need(key not in events,'Duplicate native completion transition');events[key]=event;previous=digest(line)
        base={'sequence','previousSha256','event','index'}
        if event['event']=='claim-intent':need(set(event)==base|{'claim'},'Unknown claim intent field')
        elif event['event']=='claim-complete':need(set(event)==base|{'directoryIdentitiesSha256'},'Unknown claim completion field')
        elif event['event']=='remove-intent':need(set(event)==base|{'relative','original'},'Unknown member intent field')
        else:need(set(event)in[base|{'relative','settledAbsentAfterOriginalIntent'},base|{'relative','heldDevice','heldInode','heldBirth','heldNlink'},base|{'relative','heldDevice','heldInode','heldBirth','heldNlink','removedDirectoryEntry'}],'Unknown member completion field')
    need(digest(raw)==complete.get('journalSha256')and len(events)==complete.get('journalEvents')and previous==complete.get('lastJournalLineSha256'),'Native completion hash chain changed')
    claim=events[('claim-intent',None)]['claim'];original=row['tree']['directories']['.'];device=claim['original']['device'];need(isinstance(device,str)and device.isdigit()and claim=={'source':row['path'],'claimed':str(retired/'payload-1'),'original':{**original,'device':device},'kind':'directory','volumeUUID':intent['volumeUuid']},'Original claimed component changed')
    need(digest(core.private_bytes(retired/'claim-1-directories.json'))==events[('claim-complete',None)]['directoryIdentitiesSha256'],'Original completed claim record changed')
    need(events[('claim-complete',None)]['sequence']>events[('claim-intent',None)]['sequence'],'Original claim order changed')
    members=0
    for kind,entries in row['tree'].items():
        for relative,member in entries.items():
            core.relative(relative);members+=1;before=events[('remove-intent',relative)];after=events[('remove-complete',relative)]
            need(before['original']==core.event_value(kind,member)and before['sequence']>events[('claim-complete',None)]['sequence']and after['sequence']>before['sequence'],'Original full native member intent/order differs')
            if kind=='directories':need(all(events[('remove-complete',child)]['sequence']<before['sequence']for entries in row['tree'].values()for child in entries if child!=relative and(relative=='.'or child.startswith(relative+'/'))),'Original directory completion preceded its children')
            if 'settledAbsentAfterOriginalIntent'in after:need(after['settledAbsentAfterOriginalIntent']is True,'Original absent-member settlement differs')
            else:
                need(after.get('heldInode')==member['identity'][0]and after.get('heldBirth')==member['birth'],'Original member completion differs')
                need(('removedDirectoryEntry'in after)==(kind=='directories'),'Original native completion category changed')
                need(after.get('removedDirectoryEntry')is True if kind=='directories'else after.get('heldNlink')==0,'Original native member unlink incomplete')
    need(len(events)==2+2*members,'Unknown extra native completion transitions')
    # Only private original custody is read. The retired source path, including
    # any newly recreated name, is never looked up by this reconciliation.
    return digest(completeRaw)

def failed_context(core,capsule,historical=False):
    release=Path.home()/'.aglit-ai/pipelines/release-artifacts';core.canon(capsule.parent,True);core.canon(capsule,True)
    need(capsule.parent==release/'.package-operations'and UUID.fullmatch(capsule.name),'Original failed operation capsule required')
    raw,op=core.held_record(capsule/'operation.json',16384)
    keys={'version','retentionPolicy','nativeChildren','copiedArchivePolicy','archiveNativeOwner','id','action','platform','sourceRoot','source','marketingVersion','outputDirectory','artifact','stateFile','createdAt','owner','previousReceiptSha256','state','selectedReceiptPublished','finishedAt','nativeDescendantClosureVerified','ownedNativeCommandGroupsClosed'}
    need(set(op)==keys and op['version']==2 and op['id']==capsule.name and op['action']=='build'and op['platform']=='ios'and op['state']=='build-attention'and op['selectedReceiptPublished']is False and op['nativeDescendantClosureVerified']is False and op['ownedNativeCommandGroupsClosed']is False and op['retentionPolicy']=='superseded-internal-ipa-v1'and op['copiedArchivePolicy']==POLICY,'Only original completed unpublished failed builds qualify')
    need(SHA.fullmatch(op['previousReceiptSha256']or'')and re.fullmatch('[a-f0-9]{40}',op['source'])and re.fullmatch(r'\d+\.\d+\.\d+',op['marketingVersion']),'Original failed release provenance required')
    source=Path(op['sourceRoot']);output=Path(op['outputDirectory'])
    need(source.is_absolute()and str(source)==op['sourceRoot']and output.parent==release/'ios'and (output.name == 'current' or UUID.fullmatch(output.name))and op['artifact']==str(output/'AglitAI.ipa')and op['stateFile']==str(source/'.deploy-state/mobile-app-ios-package.json'),'Original failed output binding changed')
    need(original_owner_observation(core,op)in['absent','different-occurrence'],'Original failed producer remains live or unknown')
    children=op['nativeChildren'];need(isinstance(children,list)and 0<len(children)<=4,'Original failed native commands required')
    for child in children:
        need(set(child)=={'pid','isolatedProcessGroup','startedAt','exitCode','exitedAt','groupAbsent'}and type(child['pid'])is int and 1<child['pid']<=2147483647 and child['isolatedProcessGroup']is True and type(child['exitCode'])is int and child['exitCode']!=0 and child['groupAbsent']is True and (historical or group_absent(child['pid'])),'Original failed native group is live, reused or unclosed')
    # These are outcome timestamps, never age-based deletion authority.
    dates=[op['createdAt'],op['finishedAt']]+[v[k]for v in children for k in ['startedAt','exitedAt']]
    need(all(isinstance(v,str)and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z',v)for v in dates)and op['finishedAt']>=op['createdAt']and all(op['createdAt']<=v['startedAt']<=v['exitedAt']<=op['finishedAt']for v in children),'Original failed completion chronology changed')
    previous=core.private_bytes(capsule/'previous-package-receipt.json',16384);need(digest(previous)==op['previousReceiptSha256'],'Original previous selected receipt changed')
    core.canon(output);reservationRaw,reservationNative=native_file(core,output/'.aglit-release-output.json',16384);reservation=strict(reservationRaw)
    need(set(reservation)=={'version','build','createdAt','status'}and reservation['status']=='reserved'and reservation['version']==op['marketingVersion']and type(reservation['build'])is int and 1<=reservation['build']<=9999 and isinstance(reservation['createdAt'],str)and op['createdAt']<=reservation['createdAt']<=op['finishedAt'],'Original failed output reservation changed')
    return {'capsule':capsule,'raw':raw,'op':op,'output':output,'reservationRaw':reservationRaw,'reservationNative':reservationNative}

def failed_log_proof(core,capsule):
    context=failed_context(core,capsule,True);output=context['output'];retirement=capsule/'failed-log-retirement';core.canon(retirement,True)
    need(set(os.listdir(capsule))=={'operation.json','previous-package-receipt.json','failed-log-retirement'}and set(os.listdir(retirement))=={'intent.json','complete.json'},'Unknown or interrupted failed log custody protected')
    intentRaw,intent=core.held_record(retirement/'intent.json',65536);_,complete=core.held_record(retirement/'complete.json',16384)
    need(set(intent)=={'kind','version','operationSha256','reservationSha256','device','row','historicalDescendantClosureVerified'}and intent['kind']==FAILED_POLICY and intent['version']==1 and intent['historicalDescendantClosureVerified']is False and intent['operationSha256']==digest(context['raw'])and intent['reservationSha256']==digest(context['reservationRaw']),'Original failed log intent changed')
    row=intent['row'];log=output/'logs/archive-device-build.log'
    need(row['path']==str(log)and row['role']=='artifacts/archive-device-build.log'and row['id']==digest(row['role'].encode())and row['kind']=='file'and set(row['tree'])=={'files','directories','symlinks'}and set(row['tree']['files'])=={'.'}and not row['tree']['directories']and not row['tree']['symlinks']and 0<row['logicalBytes']<=8*1024**2,'Exact failed log witness required')
    need(set(complete)=={'kind','version','intentSha256','operationSha256','heldNlink','sha512','logicalBytes','freeBytesBefore','freeBytesAfter','historicalDescendantClosureVerified'}and complete['kind']==FAILED_POLICY and complete['version']==1 and complete['intentSha256']==digest(intentRaw)and complete['operationSha256']==digest(context['raw'])and complete['heldNlink']==0 and complete['sha512']==row['tree']['files']['.']['sha512']and complete['logicalBytes']==str(row['logicalBytes'])and complete['historicalDescendantClosureVerified']is False and all(isinstance(complete[k],str)and complete[k].isdigit()for k in ['freeBytesBefore','freeBytesAfter']),'Original failed log completion changed')
    need(set(os.listdir(output))=={'.aglit-release-output.json','logs'},'Failed output gained unknown payload');core.canon(output/'logs');need(not os.listdir(output/'logs'),'Failed log path reappeared or unknown output protected')
    device,_=native_device(core,output);need(intent['device']==device,'Original failed log device/volume changed')
    need(core.private_bytes(capsule/'operation.json',16384)==context['raw'],'Failed operation changed during proof')
    return {'operationId':capsule.name,'operationSha256':digest(context['raw']),'outputDirectory':str(output),'completionSha256':digest(core.private_bytes(retirement/'complete.json',16384))}

def two_newer_failed(core,context):
    capsules=context['capsule'].parent;names=sorted(os.listdir(capsules));need(len(names)<=4096 and all(UUID.fullmatch(name)for name in names),'Bounded original operation inventory required');newer=[]
    for name in names:
        core.bound();capsule=capsules/name;_,op=core.held_record(capsule/'operation.json',16384)
        if op.get('platform')=='ios'and op.get('action')=='build'and op.get('state')=='build-attention'and op.get('sourceRoot')==context['op']['sourceRoot']and isinstance(op.get('finishedAt'),str)and op['finishedAt']>context['op']['finishedAt']:
            try:
                candidate=failed_context(core,capsule,True)
                if candidate['op']['finishedAt']>context['op']['finishedAt']:newer.append(name)
            except Exception:pass
    need(len(newer)>=2,'Keep two newer original completed failed attempts')

def failed_local_pins(core,root,output):
    # Reuse the canonical reader, including authored nested mobile allocations;
    # do not fork version policy or silently skip unfamiliar selection state.
    reader=Path(__file__).with_name('package-output-retention.cjs');before=held_source(reader)
    program="const r=require(process.argv[1]);process.stdout.write(JSON.stringify(r.localPins({directory:process.argv[3],artifact:process.argv[3]+'/AglitAI.ipa'},process.argv[2])))"
    result=core.capture(['node','-e',program,str(reader),str(root),str(output)],30,2*1024**2)
    need(result.returncode==0 and not result.stderr and held_source(reader)==before,'Canonical complete mobile release pins unavailable')
    rows=strict(result.stdout);need(isinstance(rows,list)and 0<len(rows)<=4096,'Bounded complete local release pins required')
    seen=set()
    for row in rows:
        need(isinstance(row,dict)and set(row)=={'file','stableIdentity','sha256'}and isinstance(row['file'],str)and row['file']not in seen and isinstance(row['stableIdentity'],str)and SHA.fullmatch(row['sha256'])and Path(row['file']).is_relative_to(root/'.deploy-state'),'Exact canonical local release pin observation required');seen.add(row['file'])
    return rows

def failed_source(core,root):
    def git(*args):
        value=core.capture(['git','-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false','-C',str(root),*args],15,1024*1024)
        need(value.returncode==0 and not value.stderr,'Original failed log source unavailable');return value.stdout.decode().strip()
    need(git('rev-parse','--show-toplevel')==str(root)and not git('status','--porcelain','--untracked-files=no'),'Committed unchanged original failed log source required')
    return git('rev-parse','HEAD')

def retire_failed_log(core,root,capsule,apply):
    core.DEADLINE=min(core.DEADLINE,time.monotonic()+110)
    context=failed_context(core,capsule);output=context['output'];retirement=capsule/'failed-log-retirement'
    need(context['op']['sourceRoot']==str(root),'Original source checkout required for failed log retirement')
    need(set(os.listdir(capsule))=={'operation.json','previous-package-receipt.json'}and set(os.listdir(output))=={'.aglit-release-output.json','logs'},'Unknown, uploaded, archived or interrupted failed output protected')
    logs=output/'logs';core.canon(logs);need(set(os.listdir(logs))=={'archive-device-build.log'},'Only the original archive build log qualifies')
    device,runDevice=native_device(core,output);core.VOLUME=device['volumeUuid'];core.CONTEXT={'runDevice':runDevice};core.EXTRA_HELD=[];core.CURRENT_PLAN={'rows':[]}
    log=logs/'archive-device-build.log';row=core.capture_row(log,'artifacts/archive-device-build.log');need(row['kind']=='file'and 0<row['logicalBytes']<=8*1024**2,'Bounded plain failed log required')
    core.CURRENT_PLAN={'rows':[row]};two_newer_failed(core,context);core.inspect_row(row);core.native_closed([output,retirement/'payload-1'])
    result={'state':'preview','policy':FAILED_POLICY,'operationId':capsule.name,'outputDirectory':str(output),'artifact':str(log),'logicalBytes':str(row['logicalBytes']),'historicalDescendantClosureVerified':False}
    pins=failed_local_pins(core,root,output);source=failed_source(core,root)
    if not apply:return result
    parent=core.occurrence(os.getppid());lease=heavy_guard(core,parent)
    def guard():
        core.bound();heavy_guard(core,parent,lease);fresh=failed_context(core,capsule)
        need(fresh['raw']==context['raw']and fresh['reservationRaw']==context['reservationRaw']and fresh['reservationNative']==context['reservationNative'],'Original failed output custody changed')
        need(failed_local_pins(core,root,output)==pins and failed_source(core,root)==source,'Original release pins or source changed');two_newer_failed(core,context)
    guard();retirement.mkdir(mode=0o700);core.sync(capsule)
    intent={'kind':FAILED_POLICY,'version':1,'operationSha256':digest(context['raw']),'reservationSha256':digest(context['reservationRaw']),'device':device,'row':row,'historicalDescendantClosureVerified':False}
    intentSha=core.write_new(retirement/'intent.json',intent);guard();core.inspect_row(row);core.native_closed([output,retirement/'payload-1'])
    sourceFd=core.open_dir(logs);targetFd=core.open_dir(retirement,True);held=os.open(log,os.O_RDONLY|os.O_NOFOLLOW);witness=row['tree']['files']['.'];before=os.statvfs(output)
    try:
        core.node_guard(held,witness,'files');core.native_closed([output,retirement/'payload-1'],[sourceFd,targetFd,held]);guard()
        core.native_rename(sourceFd,log.name,targetFd,'payload-1')
        core.inspect_row(row,retirement/'payload-1',claimed=True);guard()
        need(core.same_named(held,os.stat('payload-1',dir_fd=targetFd,follow_symlinks=False)),'Exact failed log claim changed')
        core.native_closed([output,retirement/'payload-1'],[sourceFd,targetFd,held]);guard()
        # Only this held, exclusively claimed original file is unlinked. No tree removal.
        core.inspect_row(row,retirement/'payload-1',claimed=True)
        need(core.same_named(held,os.stat('payload-1',dir_fd=targetFd,follow_symlinks=False)),'Claimed failed log changed before unlink')
        os.unlink('payload-1',dir_fd=targetFd);os.fsync(targetFd);need(os.fstat(held).st_nlink==0,'Held failed log unlink unconfirmed')
        after=os.statvfs(output)
        complete={'kind':FAILED_POLICY,'version':1,'intentSha256':intentSha,'operationSha256':digest(context['raw']),'heldNlink':0,'sha512':witness['sha512'],'logicalBytes':str(row['logicalBytes']),'freeBytesBefore':str(before.f_bavail*before.f_frsize),'freeBytesAfter':str(after.f_bavail*after.f_frsize),'historicalDescendantClosureVerified':False}
        core.write_new(retirement/'complete.json',complete)
    finally:os.close(held);os.close(sourceFd);os.close(targetFd)
    proof=failed_log_proof(core,capsule)
    return {**result,'state':'completed','completionSha256':proof['completionSha256'],'freeBytesBefore':complete['freeBytesBefore'],'freeBytesAfter':complete['freeBytesAfter']}

def account(core,root):
    core.DEADLINE=min(core.DEADLINE,time.monotonic()+25);pending=bytearray();selector=core.selectors.DefaultSelector();end=min(core.DEADLINE,time.monotonic()+5)
    try:
        selector.register(sys.stdin.buffer,core.selectors.EVENT_READ)
        while True:
            core.bound();need(time.monotonic()<end,'Bookkeeping request close timed out')
            if not selector.select(.1):continue
            part=os.read(sys.stdin.fileno(),16384)
            if not part:break
            pending.extend(part);need(len(pending)<=512*1024,'Bounded bookkeeping request required')
    finally:selector.close()
    raw=bytes(pending);need(raw.endswith(b'\n')and raw.count(b'\n')==1,'One closed bookkeeping request required');request=core.strict(raw)
    need(isinstance(request,dict)and set(request)=={'version','operationIds','ownerOperationIds'}and request['version']==1,'Exact original bookkeeping request required')
    for key in ['operationIds','ownerOperationIds']:
        values=request[key];need(isinstance(values,list)and len(values)<=4096 and all(isinstance(x,str)and UUID.fullmatch(x)for x in values)and len(set(values))==len(values),'Exact bounded original operation IDs required')
    need(set(request['operationIds'])<=set(request['ownerOperationIds']),'Every original producer needs an owner observation')
    owners=[owner_bookkeeping(core,oid)for oid in request['ownerOperationIds']];ownerMap={row['operationId']:row for row in owners}
    result=[];deferred=[];failed=[];total=0
    for oid in request['operationIds']:
        core.bound();capsule=Path.home()/'.aglit-ai/pipelines/release-artifacts/.package-operations'/oid
        try:
            context=original_build(core,root,capsule,True);op=context['operation'];observed=ownerMap[oid]
            need(observed['operationSha256']==digest(context['operationRaw'])and observed['observation']in['absent','different-occurrence'],'Original producer remains live or its occurrence is unknown')
            sealRaw,seal=core.held_record(capsule/'copied-ios-archive-seal.json',16384)
            need(set(seal)=={'state','version','operationId','witness','sha256','policy','nativeTreeSchema','originalOperationSha256','builtReceiptSha256','outputDirectory','bundle','historicalDescendantClosureVerified'}and seal.get('state')=='captured'and seal.get('version')==1 and seal.get('policy')==POLICY and seal.get('operationId')==oid and seal.get('nativeTreeSchema')==ABI and seal.get('outputDirectory')==str(context['output'])and seal.get('witness')==str(capsule/'copied-ios-archive-witness.json')and SHA.fullmatch(seal.get('sha256',''))and seal.get('originalOperationSha256')==digest(context['operationRaw'])and seal.get('builtReceiptSha256')==digest(context['builtRaw'])and seal.get('historicalDescendantClosureVerified')is False,'Original compact seal changed')
            original=core.private_bytes(capsule/'archive-original-operation.json',16384);need(original==context['operationRaw'],'Original producer snapshot changed')
            # Aggregate metadata bounds are checked before large ledger reads.
            for file in [capsule/'copied-ios-archive-witness.json',capsule/'archive-retirement/journal.jsonl']:
                try:size=file.lstat().st_size
                except FileNotFoundError:continue
                need(0<size<=96*1024**2,'Bounded original bookkeeping control required');total+=size;need(total<=256*1024**2,'Bookkeeping byte budget reached')
            need(digest(core.private_bytes(capsule/'copied-ios-archive-witness.json'))==seal['sha256'],'Original native witness bytes changed')
            completed=completed_bookkeeping(core,capsule,seal['sha256'],context)
            fresh=original_build(core,root,capsule,True);need(fresh['operationRaw']==original and fresh['builtRaw']==context['builtRaw']and core.private_bytes(capsule/'copied-ios-archive-seal.json',16384)==sealRaw,'Original bookkeeping controls changed')
            result.append({'operationId':oid,'originalOperationSha256':digest(original),'builtReceiptSha256':digest(context['builtRaw']),'sealSha256':digest(sealRaw),'witnessSha256':seal['sha256'],'completedRetirementSha256':completed})
        except Exception:
            deferred.append(oid)
            try:failed.append(failed_log_proof(core,capsule))
            except Exception:pass
    print(json.dumps({'kind':'mobile-copied-archive-bookkeeping-v1','version':1,'bookkeepingOnly':True,'historicalDescendantClosureVerified':False,'producers':result,'deferred':deferred,'owners':owners,'failedOutputs':failed}))

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--operation');parser.add_argument('--source-root');parser.add_argument('action',choices=['owner','seal','account','failed-preview','failed-retire']);args=parser.parse_args();need(sys.platform=='darwin'and not sys.flags.optimize and os.getuid()==os.geteuid(),'Native unoptimized Mac mobile custody required')
    root=Path(__file__).resolve().parents[3];core,source=load_core(root)
    need(args.source_root is None or args.action in ['failed-preview','failed-retire'],'Source root override is limited to original failed log recovery')
    if args.action=='owner':need(args.operation is None,'Owner probe accepts no operation');print(json.dumps({'policy':POLICY,'owner':core.occurrence(os.getppid())}));return
    if args.action=='account':need(args.operation is None,'Bookkeeping accepts only original producer IDs');account(core,root);return
    signal.signal(signal.SIGTERM,lambda *_:setattr(core,'STOP',True));signal.signal(signal.SIGINT,lambda *_:setattr(core,'STOP',True))
    need(args.operation is not None,'Original operation required')
    if args.action in ['failed-preview','failed-retire']:
        originalRoot=Path(args.source_root)if args.source_root is not None else root
        need(originalRoot.is_absolute()and str(originalRoot)==(args.source_root if args.source_root is not None else str(root))and originalRoot.resolve()==originalRoot,'Canonical original failed source root required');core.canon(originalRoot)
        print(json.dumps(retire_failed_log(core,originalRoot,Path(args.operation),args.action=='failed-retire')));return
    result=capture_original_archive(core,root,Path(args.operation),source);result['nativeCore']=source;print(json.dumps(result))

if __name__=='__main__':main()
