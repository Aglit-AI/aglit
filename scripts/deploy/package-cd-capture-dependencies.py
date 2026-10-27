#!/usr/bin/env python3
"""Dependency-only custody for an original closed PackageCD capture.

The calling collector holds the original package SQLite lane and original
heavy/store leases. Source, Git lock, receipts, outputs and shared stores stay.
A named replacement is never unlinked: an unexpected claim remains private
and durably recorded for explicit reconciliation.
"""
import ctypes, hashlib, importlib.util, json, os, select, shutil, re, sqlite3, stat, subprocess, sys, time, uuid
from pathlib import Path
sys.dont_write_bytecode = True

def load(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module

core = load('capture_dependency_pnpm_core', Path(__file__).with_name('pipeline-failed-candidate-retention.py'))
native = load('capture_dependency_native_identity', Path(__file__).with_name('package-output-native-custody.py'))
need = core.require

def stamp(s):
    return [str(x) for x in (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid,
                            s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)]

def record(file, maximum=4*1024**2):
    file = Path(file); fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
             and before.st_nlink == 1 and not before.st_mode & 0o022
             and 0 < before.st_size <= maximum and file.resolve() == file,
             'capture-original-owned-control-required')
        raw = os.read(fd, maximum + 1)
        need(len(raw) == before.st_size and stamp(before) == stamp(os.fstat(fd))
             == stamp(file.lstat()), 'capture-control-changed')
        return json.loads(raw), {'path': str(file), 'native': stamp(before),
                                 'sha256': hashlib.sha256(raw).hexdigest()}
    finally:
        os.close(fd)

def stable(file, expected):
    _, current = record(file)
    need(current == expected, 'capture-original-control-changed')

def full_write(fd, raw):
    at = 0
    while at < len(raw):
        try: written = os.write(fd, memoryview(raw)[at:])
        except InterruptedError: continue
        need(type(written) is int and 0 < written <= len(raw) - at,
             'capture-incomplete-durable-record-write')
        at += written

def save(file, value):
    raw = (json.dumps(value, sort_keys=True, separators=(',', ':'))+'\n').encode()
    fd = os.open(file, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        full_write(fd, raw); os.fsync(fd)
    finally:
        os.close(fd)
    sync(file.parent)
    return hashlib.sha256(raw).hexdigest()

def sync(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try: os.fsync(fd)
    finally: os.close(fd)

def retirement_order(selection, source):
    # Keep install provenance until every package has finished. Backups can
    # depend on a different package's hoisted manifest, so consumers go first.
    targets = {t['path']: t for t in selection['targets']}
    root = str(source/'node_modules')
    need(root in targets, 'capture-original-root-provenance-required')
    edges = {p: set() for p in targets}
    for p in targets:
        if p != root: edges[p].add(root)
    for item in selection.get('closedCapturePnpm', {}).get('ignoredWorkspacePackages', []):
        consumers = [p for p in targets if Path(p) in Path(item['path']).parents]
        need(len(consumers) == 1, 'capture-backup-consumer-root-required')
        for key in ('logicalDirectory', 'resolvedDirectory'):
            producer = Path(item['producer'][key])
            for p in targets:
                if p != consumers[0] and (producer == Path(p) or Path(p) in producer.parents):
                    edges[consumers[0]].add(p)
    ordered = []
    while edges:
        incoming = set().union(*edges.values())
        ready = sorted(set(edges)-incoming)
        need(ready, 'capture-cyclic-producer-controls-protected')
        p = ready[0]; ordered.append(targets[p]); del edges[p]
        for outgoing in edges.values(): outgoing.discard(p)
    return ordered


class Capture:
    def __init__(self, authority_file):
        self.authority_file = Path(authority_file)
        self.value, self.control = record(self.authority_file)
        a = self.value
        need(a['kind'] == 'aglit-package-cd-capture-dependency-authority-v1' and a['version'] == 1,
             'capture-original-authority-required')
        self.source = Path(a['sourceRoot']); self.repo = Path(a['repository'])
        self.state = Path(a['stateDirectory']); self.pipeline_state = Path(a['pipelineStateDirectory'])
        need(self.source == self.state/'build-attempts'/a['targetId']/a['requestId']/'source'
             and self.authority_file.parent.parent == self.state/'capture-dependency-retention'
             and str(uuid.UUID(a['requestId'])) == a['requestId'], 'capture-original-namespace-required')
        for file in (self.source, self.source.parent, self.authority_file.parent): core.directory(file)
        self.git_controls = None
        self.lease_binding = self.lease_occurrence = self.store_binding = None
        self.guard()

    def guard(self):
        a = self.value
        stable(self.authority_file, self.control)
        # Existing global/store protocol. Only the explicit new collector path
        # is added; the original manual/failed-job guards remain unchanged.
        owner, _ = record(Path.home()/'.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json')
        need(owner.get('pid') == int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', '0'))
             and owner.get('family') == 'build', 'capture-original-heavy-owner-required')
        lease_binding={k:v for k,v in owner.items()if k!='heartbeatAt'}
        lease_occurrence=native.occurrence(owner['pid'])
        if self.lease_binding is None:self.lease_binding,self.lease_occurrence=lease_binding,lease_occurrence
        need(self.lease_binding==lease_binding and self.lease_occurrence==lease_occurrence,'capture-original-global-owner-changed')
        parent_argv, parent = native.original_argv(os.getppid())
        expected_argv = [str(Path(__file__).with_suffix('.cjs')), '--inside', a['configurationPath']]
        need(parent == a['collector'] and parent_argv[1:] in (expected_argv, expected_argv + ['--target', a['targetId'], '--request', a['requestId']]),
             'capture-original-collector-required')
        current = parent;maintenance=False
        for _ in range(12):
            argv, current = native.original_argv(current['pid'])
            split = argv.index('--') if '--' in argv else -1
            if len(argv)>1 and argv[1]==str(Path(__file__).with_name('with-heavy-deploy-lease.js')) and split>1 and any(argv[i:i+2]==['--disk-mode','maintenance']for i in range(2,split-1)):maintenance=True
            if current['pid'] == owner['pid']:
                need(maintenance,'capture-native-maintenance-ancestor-required')
                break
            current = native.occurrence(current['ppid'])
        else: raise ValueError('capture-original-heavy-ancestry-required')
        config, config_control = record(Path(a['configurationPath']))
        need(config_control['sha256'] == a['configurationSha256'] and config['stateDirectory'] == str(self.state),
             'capture-configuration-changed')
        hardware=subprocess.run(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],capture_output=True,timeout=5)
        match=re.search(rb'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"',hardware.stdout)
        need(hardware.returncode==0 and not hardware.stderr and match and a['device']['uid']==os.getuid() and a['device']['hardwareUuid']==match[1].decode().upper(),'capture-original-device-owner-changed')
        held_state=os.open(self.state,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:need(native.volume(held_state)==a['device']['volumeUuid'],'capture-original-state-volume-changed')
        finally:os.close(held_state)
        pipeline_file=Path(a['pipelineConfigurationPath']);need(pipeline_file==Path.home()/'.aglit-ai/pipeline/config.json' and os.environ['AGLIT_PIPELINE_RUNNER_CONFIG']==str(pipeline_file),'capture-original-pipeline-selector-required')
        pipeline_config,pipeline_control=record(pipeline_file);need(pipeline_control['sha256']==a['pipelineConfigurationSha256'],'capture-original-pipeline-configuration-changed')
        need(pipeline_config['stateDirectory'] == str(self.pipeline_state), 'capture-original-pipeline-state-required')
        pool = Path(pipeline_config.get('releasePipelineDirectory',str(Path.home()/'Projects/aglit-ai-release-pipeline')))
        store, _ = record(pool/'shared/.package-store-lock/owner.json')
        need(store.get('pid') == os.getppid() and store.get('jobId') == 'idle-package-cd-capture-dependency-retention',
             'capture-original-store-lease-required')
        if self.store_binding is None:self.store_binding=store
        need(self.store_binding==store,'capture-original-store-owner-changed')
        database = self.state/'build-current.sqlite'
        fd = os.open(database, os.O_RDONLY|os.O_NOFOLLOW)
        try:
            before = os.fstat(fd)
            need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid() and before.st_nlink == 1
                 and not before.st_mode & 0o077 and database.resolve() == database,
                 'capture-private-original-journal-required')
            identity = lambda s: [s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink]
            with sqlite3.connect(database.as_uri()+'?mode=ro', uri=True, timeout=1) as db:
                db.execute('PRAGMA query_only=ON'); db.execute('BEGIN')
                current = db.execute('SELECT request_id FROM attempts WHERE target_id=?', (a['targetId'],)).fetchone()
                event = db.execute('SELECT record_bytes FROM attempt_events WHERE target_id=? AND kind=? AND sequence=?',
                                   (a['targetId'],'closed-command-successor',a['sequence'])).fetchone()
                need(current and current[0] == a['currentRequestId'] and current[0] != a['requestId']
                     and event and hashlib.sha256(event[0].encode()).hexdigest() == a['eventSha256'],
                     'capture-original-current-or-event-changed')
                e = json.loads(event[0]); f = e['failedOccurrence']
                need(e['record']['request_id'] == a['requestId'] and f['sourceCommit'] == a['sourceCommit'],
                     'capture-original-closed-source-changed')
                for key, expected in [('archiveFile','archiveSha256'),('admissionFile','admissionSha256')]:
                    _, c = record(Path(f[key])); need(c['sha256'] == f[expected], 'capture-original-closure-archive-changed')
                need(identity(before) == identity(os.fstat(fd)) == identity(database.lstat()),
                     'capture-original-named-and-held-journal-changed')
        finally: os.close(fd)
        self.source_identity(self.repo, self.source, a['sourceCommit'])

    def source_identity(self, repo, source, sha):
        a = self.value; g = core.guards.git
        common = g(repo,'rev-parse','--path-format=absolute','--git-common-dir').stdout.strip()
        registration = g(source,'rev-parse','--absolute-git-dir').stdout.strip()
        branch = 'refs/heads/codex/package-cd-'+a['targetId']+'-'+a['requestId']
        need(source == self.source and sha == a['sourceCommit'] and common == str(repo/'.git')
             and g(source,'rev-parse','--path-format=absolute','--git-common-dir').stdout.strip() == common
             and Path(registration).parent == repo/'.git/worktrees'
             and g(source,'rev-parse','HEAD').stdout.strip() == sha
             and g(repo,'rev-parse','--verify',branch).stdout.strip() == sha
             and core.guards.merged(repo,sha) == 'origin/master', 'capture-original-linked-source-changed')
        g(repo,'merge-base','--is-ancestor',a['generationSourceCommit'],sha)
        entries = [e for e in core.guards.worktrees(repo) if e['worktree'] == str(source)]
        need(len(entries) == 1 and entries[0].get('HEAD') == sha and entries[0].get('branch') == branch
             and entries[0].get('locked') == 'Persistent package CD source and build cache'
             and 'prunable' not in entries[0], 'capture-original-persistent-git-lock-required')
        controls = []
        for f in (source/'.git',Path(registration)/'HEAD',Path(registration)/'index',Path(registration)/'gitdir',Path(registration)/'commondir',Path(registration)/'locked'):
            # Index is binary; all controls are held/hash-bound without output.
            fd = os.open(f,os.O_RDONLY|os.O_NOFOLLOW)
            try:
                before = os.fstat(fd); need(stat.S_ISREG(before.st_mode) and before.st_uid == os.getuid()
                    and before.st_nlink == 1 and not before.st_mode & 0o022 and before.st_size <= 16*1024**2,
                    'capture-original-git-control-required')
                raw = os.read(fd,16*1024**2+1)
                need(len(raw) == before.st_size and stamp(before) == stamp(os.fstat(fd)) == stamp(f.lstat()),
                     'capture-original-git-control-changed')
                controls.append({'path':str(f),'native':stamp(before),'sha256':hashlib.sha256(raw).hexdigest()})
            finally: os.close(fd)
        if self.git_controls is None: self.git_controls = controls
        need(self.git_controls == controls, 'capture-preserved-git-lock-or-index-changed')
        return branch

    def inspect(self):
        self.guard();core.scoped_manual_references(self.source)
        return core.manual_inspect(self.repo,self.pipeline_state,self.source,self.value['sourceCommit'], self.source_identity, self.value['closedAt'], closed_capture=self.value)

    def run(self, apply=False, hook=None):
        selection = self.inspect(); capsule = self.authority_file.parent
        plan = {'kind':'aglit-package-cd-capture-dependency-plan-v1','version':1,'authority':self.control,'selection':selection}
        plan_file = capsule/'plan.json'; plan_sha = save(plan_file,plan)
        if not apply: return {'state':'planned','plan':str(plan_file),'planSha256':plan_sha,'selection':selection}
        need(shutil.rmtree.avoids_symlink_attacks, 'capture-fd-safe-removal-required')
        journal = capsule/'journal.jsonl'
        def event(kind, **fields):
            fd = os.open(journal,os.O_WRONLY|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW,0o600)
            try:
                full_write(fd,(json.dumps({'kind':kind,'at':time.time_ns(),**fields},sort_keys=True)+'\n').encode());os.fsync(fd)
            finally: os.close(fd)
            sync(capsule)
        retired=[];retired_parent_controls=[]
        ordered = retirement_order(selection, self.source)
        for index,target in enumerate(ordered):
            source = Path(target['path']); claim = capsule/('dependency-'+str(index)); token = str(uuid.uuid4())
            need(not os.path.lexists(claim),'capture-unknown-claim-protected')
            print(json.dumps({'state':'ready','index':index,'path':str(source),'planSha256':plan_sha,'token':token}),flush=True)
            need(select.select([sys.stdin],[],[],105)[0], 'capture-input-recheck-timeout')
            line = sys.stdin.buffer.readline(4097);need(len(line) <= 4096 and line.endswith(b'\n'), 'capture-bounded-commit-required')
            command = json.loads(line)
            if isinstance(command, dict) and command.get('stop') is True and command == {'index':index,'planSha256':plan_sha,'token':token,'stop':True}:
                break
            need(command == {'index':index,'planSha256':plan_sha,'token':token}, 'capture-original-one-use-commit-required')
            self.guard();core.scoped_manual_references(self.source);core.recheck_manual_native_sharing_target(selection,self.source,self.value['sourceCommit'],target)
            for planned in (selection['targets'] if index == 0 else [target]):
                core.recheck_capture_pnpm_entries(selection,self.source,planned,retired,retired_parent_controls)
            parent = os.open(source.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            dest = os.open(capsule,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            held = os.open(source.name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent)
            try:
                original_parent = core.sharing_stamp(os.fstat(parent))
                before = os.fstat(held)
                need(before.st_dev == os.fstat(dest).st_dev and before.st_dev == target['dev']
                     and before.st_ino == target['ino'] and before.st_mtime_ns == target['mtimeNs']
                     and before.st_ctime_ns == target['ctimeNs'] and stamp(before) == stamp(os.stat(source.name,dir_fd=parent,follow_symlinks=False)),
                     'capture-original-dependency-root-changed')
                event('claim-intent',index=index,path=str(source),claim=str(claim),native=stamp(before),birth=native.birth(held))
                if hook: hook('before-claim',index,source,claim)
                native.native_rename(parent,source.name,dest,claim.name);os.fsync(parent);os.fsync(dest)
                after = os.stat(claim.name,dir_fd=dest,follow_symlinks=False)
                # rename is not inode-CAS. Never remove a raced replacement.
                need((after.st_dev,after.st_ino) == (before.st_dev,before.st_ino)
                     and (os.fstat(held).st_dev,os.fstat(held).st_ino) == (before.st_dev,before.st_ino),
                     'capture-replaced-claim-preserved-for-reconciliation')
                event('claim-complete',index=index,claim=str(claim),native=stamp(after),birth=native.birth(held))
                if hook: hook('after-claim',index,source,claim)
                self.guard();native.native_closed(claim,[held])
                event('remove-intent',index=index,claim=str(claim),native=stamp(after))
                # Private exclusive claim: no original path is consulted/deleted.
                need(stamp(claim.lstat()) == stamp(after), 'capture-private-claim-changed')
                shutil.rmtree(claim)
                os.fsync(dest);need(not os.path.lexists(claim) and os.listdir(held) == []
                                     and (os.fstat(held).st_dev,os.fstat(held).st_ino) == (before.st_dev,before.st_ino),
                                     'capture-held-original-root-entry-retirement-unconfirmed')
                # This own child removal changes its preserved package parent's
                # directory times. Bind only that exact held original parent,
                # never a general permission to accept changed producer routes.
                self.source_identity(self.repo,self.source,self.value['sourceCommit'])
                core.manual_source_unchanged(self.source,selection)
                fresh_parent = os.fstat(parent)
                need(source.parent.resolve() == source.parent
                     and stamp(fresh_parent) == stamp(source.parent.lstat())
                     and (fresh_parent.st_dev,fresh_parent.st_ino) == (original_parent['dev'],original_parent['ino']),
                     'capture-original-held-parent-route-changed')
                parent_control = {'root':str(source),'path':str(source.parent),
                                  'original':original_parent,'native':core.sharing_stamp(fresh_parent)}
                event('remove-complete',index=index,heldInode=str(before.st_ino),heldNlink=os.fstat(held).st_nlink,
                      parentControl=parent_control)
                retired.append(str(source));retired_parent_controls.append(parent_control)
            finally:
                os.close(held);os.close(dest);os.close(parent)
        self.guard();core.manual_source_unchanged(self.source,selection)
        remaining = len(ordered)-len(retired)
        state = 'retired' if remaining == 0 else 'partially-retired' if retired else 'deferred'
        result={'state':state,'planSha256':plan_sha,'retired':retired,
                'remaining':remaining,'sourceAndGitLockPreserved':True}
        save(capsule/'complete.json',result);return result

def main():
    need(sys.platform == 'darwin' and len(sys.argv) == 3 and sys.argv[1] in ('--plan','--apply'),
         'capture-exact-native-selection-required')
    print(json.dumps(Capture(sys.argv[2]).run(sys.argv[1]=='--apply')),flush=True)

if __name__ == '__main__':
    try: main()
    except Exception as error:
        print(json.dumps({'state':'preserved','reason':str(error)[:240],'errorCategory':type(error).__name__}),flush=True)
        sys.exit(1)
