#!/usr/bin/python3 -I
"""Inspect/apply closure of a failed original-Agle Mac package command.

Never rewrites target state, retries, publishes, collects payloads or signals work.
Only an exited held worker with complete recorded native groups is eligible.
"""
import argparse,datetime,hashlib,importlib.util,json,os,re,signal,sqlite3,sys,time
from pathlib import Path
HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[1]
def load(name,leaf):
    spec=importlib.util.spec_from_file_location(name,HERE/leaf)
    value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
common=load('closure_private','reconcile-agle-package-build-holds.py')
native=load('closure_census','package-output-native-custody.py')
need,private,sha=common.need,common.private,common.sha
STATE=common.STATE
UUID=re.compile(r'^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
SOURCE_FILES=['scripts/deploy/reconcile-package-cd-native-command.py','scripts/deploy/reconcile-agle-package-build-holds.py','scripts/deploy/package-output-native-custody.py','scripts/deploy/package-cd-inspected-command-plan.schema.json','scripts/deploy/package-cd-inspected-command-closure.schema.json','packages/pipeline-app/scripts/package-cd-inspected-command-closure.cjs','packages/pipeline-app/scripts/package-cd-native-command-closure.cjs']
def encode(value):return (json.dumps(value,separators=(',',':'),ensure_ascii=False)+'\n').encode()
def read_json(file):return native.strict(private(str(file)))
def validate(value,leaf):
    schema=json.loads((HERE/leaf).read_bytes());props=schema['properties']
    need(isinstance(value,dict)and set(value)==set(schema['required']),'Closed native inspection contract required')
    for key,rule in props.items():
        v=value[key]
        if 'const'in rule:need(type(v)is type(rule['const'])and v==rule['const'],'Native inspection constant differs')
        if rule.get('type')=='string':need(isinstance(v,str),'Native inspection string required')
        if 'pattern'in rule:need(re.fullmatch(rule['pattern'],v)is not None,'Native inspection field invalid')
        if rule.get('format')=='date-time':
            t=datetime.datetime.fromisoformat(v.replace('Z','+00:00'));need(t.tzinfo is not None and t.isoformat(timespec='milliseconds').replace('+00:00','Z')==v,'Canonical inspection timestamp required')
    return value

def source():
    head=common.run(['/usr/bin/git','--no-optional-locks','-C',str(ROOT),'rev-parse','HEAD']).decode().strip()
    need(re.fullmatch('[a-f0-9]{40}',head),'Committed inspection tooling required')
    for rel in SOURCE_FILES:
        blob=common.run(['/usr/bin/git','--no-optional-locks','-C',str(ROOT),'show',head+':'+rel])
        need((ROOT/rel).read_bytes()==blob,'Inspection implementation differs from committed tooling')
    return head

def identity():
    common.identity()
    raw=common.run(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],maximum=65536)
    need(re.findall(rb'"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"',raw)==[b'A3563E4D-769F-501D-AE02-EB1E49615E00'],'Original Agle guest required')

def current(config_file,target_id,capsule,database):
    need(str(config_file)==common.CONFIG,'Canonical package configuration required')
    config_bytes=private(str(config_file));config=native.strict(config_bytes)
    need(config.get('stateDirectory')==STATE and config.get('branch')=='master' and config.get('report',{}).get('key')=='package-cd:agle','Original package configuration required')
    targets=[t for t in config.get('targets',[])if t.get('id')==target_id]
    need(len(targets)==1 and targets[0].get('package')=='packages/desktop-app' and targets[0].get('platform')=='darwin','Original Mac Desktop target required')
    selected_db=sqlite3.connect('file:'+STATE+'/build-current.sqlite?mode=ro',uri=True,timeout=0);selected_db.row_factory=sqlite3.Row
    try:
        selected=selected_db.execute('SELECT * FROM attempts WHERE target_id=?',(target_id,)).fetchone();need(selected is not None,'Original selected capture required');selected=dict(selected)
        request=native.strict(selected['request_bytes']);request_id=request.get('requestId');need(UUID.fullmatch(request_id or '')and selected['request_id']==request_id and request.get('targetId')==target_id and selected['status']in('active','completed','superseded'),'Original retained capture required')
    finally:selected_db.close()
    state_file=Path(STATE)/'build-attempts'/target_id/request_id/'state.json';state_bytes=private(str(state_file));state=native.strict(state_bytes);source_root=str(state_file.parent/'source')
    need(state.get('id')==target_id and state.get('package')=='packages/desktop-app' and state.get('phase')=='attention' and state.get('stage')=='build' and state.get('failureCommandClosed')is False and state.get('nativeClosureUnconfirmed')is not True and state.get('completedStages')==[] and re.fullmatch('[a-f0-9]{40}',state.get('sha',''))and isinstance(state.get('signature'),str)and isinstance(state.get('error'),str)and state['error'],'Original unconfirmed failed command required')
    owner=database.execute("SELECT * FROM owners WHERE owner='desktop-app'").fetchone();need(owner is not None,'Original package owner required');owner=dict(owner)
    attempt=database.execute('SELECT * FROM attempts WHERE id=?',(owner['active_id'],)).fetchone();need(attempt is not None,'Original held attempt required');attempt=dict(attempt)
    need(attempt['owner']=='desktop-app' and attempt['status']=='held' and attempt['source_commit']==state['sha'] and attempt['exit_code']==1 and attempt['exit_signal']is None and isinstance(attempt['worker_birth'],str)and attempt['worker_birth'] and isinstance(attempt['worker_pid'],int),'Original exited held worker required')
    events=[dict(r)for r in database.execute('SELECT * FROM events WHERE owner=? AND attempt_id=? ORDER BY id',('desktop-app',attempt['id']))]
    need(sum(e['kind']=='workflow-held'for e in events)==1 and any(e['kind']=='target-source-admitted:'+target_id and e['source_commit']==state['sha']for e in events)and not any(e['kind'].startswith('worker-native-reconciled:')for e in events),'Original held target events required')
    failed=datetime.datetime.fromisoformat(state['failedAt'].replace('Z','+00:00'));created=datetime.datetime.fromisoformat(attempt['created_at'].replace('Z','+00:00'));finished=datetime.datetime.fromisoformat(attempt['finished_at'].replace('Z','+00:00'));need(created<=failed<=finished,'Original failure chronology required')
    expected=Path(STATE).parents[1]/'release-artifacts/.package-operations-desktop-app'
    need(capsule.parent==expected and UUID.fullmatch(capsule.name)and os.path.realpath(capsule)==str(capsule),'Original package capsule required')
    original_bytes=private(str(capsule/'original-operation.json'));original=native.strict(original_bytes);operation_bytes=private(str(capsule/'operation.json'));operation=native.strict(operation_bytes)
    need(original.get('id')==capsule.name and original.get('packageName')=='desktop-app'and original.get('platform')=='mac'and original.get('sourceRoot')==source_root and original.get('source')==state['sha']and original.get('outputLifecycleVersion')==1 and operation.get('state')=='build-attention'and operation.get('id')==original['id']and operation.get('sourceRoot')==source_root and operation.get('source')==state['sha']and operation.get('selectedReceiptPublished')is False and operation.get('allocationSha256')==original['allocationSha256'],'Original failed package allocation required')
    allocation_bytes=private(str(capsule/'allocation.json'));allocation=native.strict(allocation_bytes);need(sha(allocation_bytes)==original['allocationSha256']and allocation.get('sourceRoot')==source_root and allocation.get('id')==capsule.name,'Original allocation changed')
    root_bytes=private(str(capsule/'native-execution/root.json'));root=native.strict(root_bytes)
    need(root.get('operationId')==capsule.name and root.get('source')==state['sha']and root.get('reservationSha256')==sha(original_bytes)and root.get('state')=='closed'and root.get('nativeRecordedProcessGroupsClosedVerified')is True and root.get('nativeDescendantClosureVerified')is False,'Recorded package groups must already be closed')
    groups=root.get('recordedGroups');need(isinstance(groups,list)and 0<len(groups)<=1024 and all(g.get('closed')is True for g in groups),'Complete recorded package group closure required')
    group_hash=sha(json.dumps(groups,separators=(',',':'),ensure_ascii=False).encode());need(group_hash==root.get('recordedGroupsSha256'),'Original group inventory changed')
    pids={attempt['worker_pid'],root['owner']['pid'],root['child']['pid']};pgids={root['owner']['pgid'],root['child']['pgid']};controls={'original-operation.json':sha(original_bytes),'operation.json':sha(operation_bytes),'allocation.json':sha(allocation_bytes),'native-execution/root.json':sha(root_bytes)}
    group_dir=capsule/'native-execution/groups';need(sorted(os.listdir(group_dir))==sorted(g['id']for g in groups),'Recorded group set changed')
    for group in groups:
        need(UUID.fullmatch(group['id']),'Original group ID required');base='native-execution/groups/'+group['id']+'/'
        raw={leaf:private(str(capsule/(base+leaf)))for leaf in('admission.json','group.json','terminal.json')};a,g,t=(native.strict(raw[k])for k in('admission.json','group.json','terminal.json'))
        need(g.get('operationId')==capsule.name and g.get('executionNonce')==root['nonce']and g.get('id')==group['id']and g.get('admissionSha256')==sha(raw['admission.json'])and sha(raw['group.json'])==group['groupSha256']and sha(raw['terminal.json'])==group['terminalSha256']and t.get('groupSha256')==group['groupSha256']and t.get('nativeGroupOtherMembersAbsent')is True and t.get('guardian')==g.get('guardian')and a.get('executionNonce')==root['nonce'],'Recorded group terminal changed')
        for v in(a['parent'],g['guardian']):pids.add(v['pid']);pgids.add(v['pgid'])
        pids.add(t['childClose']['pid']);controls.update({base+k:sha(v)for k,v in raw.items()})
    paths=[source_root,allocation['payloadRoot']]
    need(all(isinstance(p,str)and p.startswith(str(Path(STATE).parents[2])+'/')and os.path.normpath(p)==p for p in paths),'Original native inspection paths required')
    binding={'kind':'aglit-package-cd-inspected-command-binding-v1','targetId':target_id,'stateFile':str(state_file),'sourceRoot':source_root,'capsule':str(capsule),'sourceCommit':state['sha'],'stateSha256':sha(state_bytes),'configSha256':sha(config_bytes),'attempt':attempt,'owner':owner,'events':events,'capture':selected,'controls':controls,'pids':sorted(pids),'pgids':sorted(pgids),'paths':paths}
    need(len(encode(binding))<=65536,'Bounded original inspection binding required')
    return binding,state_bytes,config_bytes

def inspect_native(binding):
    identity();native.DEADLINE=time.monotonic()+90
    raw=native.capture(['/bin/ps','-axo','pid=,ppid=,pgid='],10,8*1024**2);need(raw.returncode==0 and not raw.stderr,'Complete native process inventory required')
    rows=[list(map(int,line.split()))for line in raw.stdout.decode().splitlines()];need(rows and all(len(r)==3 for r in rows),'Complete native process/group rows required')
    need(not any(pid in binding['pids']or pgid in binding['pgids']or ppid in binding['pids']for pid,ppid,pgid in rows),'Original native package occurrence remains')
    native.native_closed(binding['paths'])
    return {'kind':'aglit-package-cd-native-inspection-v1','processSha256':sha(raw.stdout),'pathsSha256':sha(encode(binding['paths'])),'recordedGroupsClosed':True,'nativeArgumentsCwdOpenMappedReferencesAbsent':True,'guestUuid':'A3563E4D-769F-501D-AE02-EB1E49615E00'}

def settle(config_file,target_id,capsule,plan_file,apply):
    tooling=source();identity();native.bound();lane=common.locked_database(STATE+'/package-dispatch/desktop-app-lease.sqlite','BEGIN EXCLUSIVE');db=sqlite3.connect('file:'+STATE+'/package-dispatch/journal.sqlite?mode=rw',uri=True,timeout=0);db.row_factory=sqlite3.Row;db.execute('PRAGMA synchronous=FULL')
    try:
        binding,state_bytes,config_bytes=current(config_file,target_id,capsule,db);digest=sha(encode(binding));observed=inspect_native(binding)
        now=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
        if not apply:
            plan=validate({'kind':'aglit-package-cd-inspected-command-plan-v1','bindingSha256':digest,'inspectedAt':now},'package-cd-inspected-command-plan.schema.json');common.exclusive_or_same(str(plan_file),encode(plan));return {'inspected':True,'bindingSha256':digest,'plan':str(plan_file),'stateUnchanged':True,'commandsStarted':False}
        plan=validate(read_json(plan_file),'package-cd-inspected-command-plan.schema.json');age=time.time()-datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z','+00:00')).timestamp();need(0<=age<=180 and plan['bindingSha256']==digest,'Fresh exact inspection plan required')
        native.bound();db.execute('BEGIN IMMEDIATE')
        try:
            fresh,st,cf=current(config_file,target_id,capsule,db);need(encode(fresh)==encode(binding)and st==state_bytes and cf==config_bytes,'Original held binding changed before settlement')
            root=Path(STATE)/'package-dispatch/reconciliations';root.mkdir(mode=0o700,exist_ok=True);common.directory(str(root));evidence=root/(binding['attempt']['id']+'-inspected-v1');evidence.mkdir(mode=0o700,exist_ok=True);common.directory(str(evidence))
            receipt=validate({'kind':'aglit-package-cd-inspected-command-closure-v1','targetId':target_id,'sourceCommit':binding['sourceCommit'],'dispatchAttemptId':binding['attempt']['id'],'stateSha256':binding['stateSha256'],'configSha256':binding['configSha256'],'bindingSha256':digest,'nativeInspectionSha256':sha(encode(observed)),'toolingSourceCommit':tooling,'inspectedAt':now,'workerExitCode':1,'publicationSucceeded':False,'sameSourceRetryAuthorized':False},'package-cd-inspected-command-closure.schema.json')
            for name,data in [('original-state.json',state_bytes),('original-config.json',config_bytes),('binding.json',encode(binding)),('native-inspection.json',encode(observed)),('receipt.json',encode(receipt))]:common.exclusive_or_same(str(evidence/name),data)
            need(current(config_file,target_id,capsule,db)[0]==binding and source()==tooling,'Original inspection custody changed before commit')
            native.bound();attempt=binding['attempt'];need(db.execute("UPDATE attempts SET status='closed' WHERE id=? AND status='held'",(attempt['id'],)).rowcount==1,'Original held attempt changed');need(db.execute("UPDATE owners SET active_id=NULL WHERE owner='desktop-app' AND active_id=?",(attempt['id'],)).rowcount==1,'Original active owner changed')
            db.execute('INSERT INTO events(owner,attempt_id,kind,source_commit,at)VALUES(?,?,?,?,?)',('desktop-app',attempt['id'],'worker-native-reconciled:'+sha(encode(receipt)),binding['sourceCommit'],now));db.commit()
            return {'reconciled':True,'receipt':str(evidence/'receipt.json'),'receiptSha256':sha(encode(receipt)),'originalFailedStatePreserved':True,'publicationSucceeded':False,'commandsStarted':False}
        except BaseException:db.rollback();raise
    finally:db.close();lane.close()

def main():
    need(sys.flags.isolated and not sys.flags.optimize,'Use /usr/bin/python3 -I -B')
    signal.signal(signal.SIGTERM,native.stop);signal.signal(signal.SIGINT,native.stop)
    p=argparse.ArgumentParser(allow_abbrev=False);p.add_argument('--config',required=True);p.add_argument('--target',required=True);p.add_argument('--capsule',required=True);mode=p.add_mutually_exclusive_group(required=True);mode.add_argument('--inspect');mode.add_argument('--apply');a=p.parse_args()
    need(re.fullmatch('[a-z0-9][a-z0-9-]{0,63}',a.target),'Exact configured target required')
    for value in(a.config,a.capsule,a.inspect or a.apply):need(os.path.isabs(value)and os.path.normpath(value)==value and os.path.realpath(value)==value,'Canonical inspection paths required')
    print(json.dumps(settle(Path(a.config),a.target,Path(a.capsule),Path(a.inspect or a.apply),bool(a.apply))))
if __name__=='__main__':
    try:main()
    except Exception:print(json.dumps({'reconciled':False,'reason':'original-inspection-or-custody-unavailable','commandsStarted':False}),file=sys.stderr);sys.exit(1)
