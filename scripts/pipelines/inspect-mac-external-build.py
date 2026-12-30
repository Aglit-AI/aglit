#!/usr/bin/python3 -I
"""One approved Staging Mac build. Inspect by default. Never retry or publish."""
import argparse, datetime, fcntl, hashlib, json, os, re, stat, subprocess, sys, time, uuid
from pathlib import Path

def need(ok, message):
    if not ok:
        raise RuntimeError(message)

def sha(b):
    return hashlib.sha256(b).hexdigest()

def encoded(obj):
    return json.dumps(obj, separators=(',', ':')).encode()

def private(p):
    need(p.resolve(strict=True) == p, 'Unexpected alias')
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'rb') as f:
        s = os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == os.getuid() and s.st_nlink == 1 and not s.st_mode & 0o077 and s.st_size < 2**23, 'Private control required')
        return f.read()

def save(p, data):
    with os.fdopen(os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), 'wb') as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())

def run():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('attempt', type=uuid.UUID)
    cli.add_argument('operation', type=uuid.UUID)
    cli.add_argument('--apply', action='store_true')
    cli.add_argument('--terminal-inspection', action='store_true', help='Use macOS sudo in this terminal for the read-only lsof census')
    args = cli.parse_args()
    need(sys.platform == 'darwin' and os.getuid() == os.geteuid() != 0, 'Run as the enrolled Mac user')
    home = Path.home()
    app = home / 'Library/Application Support/Aglit Computer Use (Staging)'
    state = app / 'Aglit AI (Staging)/pipelines'
    ext = state / 'external'
    attempt = str(args.attempt)
    op = str(args.operation)
    captured = {}
    def read(p, digest=None):
        b = private(p)
        need(not digest or sha(b) == digest, 'Original control hash changed: ' + p.name)
        captured[p] = b
        return json.loads(b)
    row = read(ext/'receipts'/(attempt+'.json'))
    need(row['targetDeviceId'] == json.loads(private(app/'last-runtime-status.json'))['deviceId'], 'Wrong Staging device')
    need(row['id']==attempt and row['kind']=='command' and row['nodeKey']=='mac/desktop-cli-build'
         and row['command']=='build' and row['packagePath']=='packages/desktop-app'
         and row['status']=='interrupted' and row['executionStarted'] is True and row['closureConfirmed'] is False
         and not any(row.get(k) for k in ('task','repair','repairNativeReceipt','result','hostExecution','custodyReleasePending')), 'Only the interrupted external build is eligible')
    need(all(row[k]==row['request'][k] for k in ('runId','pipelineId','sourceAttemptId','authorizationId','nodeKey','sourceCommit','configRevision','command','kind')), 'Request changed')
    directory = Path(row['attemptDirectory'])
    need(directory.parent == ext/'commands'/attempt and str(uuid.UUID(directory.name)) == directory.name, 'Attempt path changed')
    lock = os.open(directory,os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
    launch = read(directory/'launch.json','742e95e5fb9bfd5f9b067531d395f9e3c14eba3069a865afc1099fb9305c7fea')
    receipt = directory/'receipt.json'
    old = read(receipt,'290e0717d5b93299a54a24185d5c5bf616d85f5fa40c32373a4c71e156fb4e97')
    need(launch['token']==row['token']==old['token'] and launch['script']=='build'
         and launch['receiptPath']==str(receipt) and launch['stateDirectory']==str(state)
         and all(launch[k]==row[k] for k in ('sourceCommit','configRevision','runId'))
         and old['completedAt']==row['completedAt'] and old['status']=='interrupted'
         and old['closureConfirmed'] is False and old['executionStarted'] is True
         and old['exitSignal']=='SIGKILL' and old['capacityReason']=='guest-reserve', 'Not the authorized failure')
    capsule = home/'.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app'/op
    original = read(capsule/'original-operation.json','a4b27f7d00b69c1a1545f1223acb41fdf24f1b1f37f2b53d0897a63185a5a7ca')
    allocation = read(capsule/'allocation.json',original['allocationSha256'])
    operation = read(capsule/'operation.json')
    native = capsule/'native-execution'
    root = read(native/'root.json','02d7c575755b09da880292b6f5275a87feb2c130a8dd201162871021a2914776')
    need(original['id']==op==operation['id']==root['operationId'] and root['reservationSha256']==sha(captured[capsule/'original-operation.json'])
         and root['source']==original['source']==operation['source']==launch['sourceCommit']
         and launch['buildDirectory']==original['sourceRoot']==operation['sourceRoot']
         and operation['state']=='build-attention' and operation['selectedReceiptPublished'] is False
         and root['state']=='closed' and root['nativeRecordedProcessGroupsClosedVerified'] is True
         and root['recordedGroups'] and sha(encoded(root['recordedGroups']))==root['recordedGroupsSha256'], 'Incomplete operation')
    pids = {old['supervisorPid']}
    groups = set()
    def remember(proc):
        pids.add(proc['pid'])
        groups.add(proc['pgid'])
    remember(root['owner'])
    remember(root['child'])
    for rec in root['recordedGroups']:
        folder = native/'groups'/str(uuid.UUID(rec['id']))
        group = read(folder/'group.json',rec['groupSha256'])
        terminal = read(folder/'terminal.json',rec['terminalSha256'])
        admission = read(folder/'admission.json',group['admissionSha256'])
        need(rec['closed'] and terminal['nativeGroupOtherMembersAbsent'] is True and terminal['groupSha256']==rec['groupSha256']
             and all(x['executionNonce']==root['nonce'] and x['operationId']==op and x['id']==rec['id'] for x in (admission,group,terminal)), 'Group evidence incomplete')
        remember(admission['parent'])
        remember(group['guardian'])
        pids.add(terminal['childClose']['pid'])
    def census():
        data = subprocess.check_output(['/bin/ps','-axo','pid=,ppid=,pgid='], timeout=10)
        table = [tuple(map(int,line.split())) for line in data.splitlines()]
        need(table and not any(p in pids or parent in pids or g in groups for p,parent,g in table), 'Original process or group still present or ID reused')
        return sha(data)
    def bound():
        need(attempt in json.loads(private(ext/'index.json'))['active'], 'Runner no longer holds this build')
        need(all(private(p)==b for p,b in captured.items()), 'Original evidence changed')
    bound()
    before = census()
    print('Verified original build and %d terminal group receipts; no matching processes.'%len(root['recordedGroups']),flush=True)
    boot = subprocess.check_output(['/usr/sbin/sysctl','-n','kern.boottime'],text=True,timeout=5)
    sec = int(re.match(r'^\{ sec = (\d+),',boot).group(1))
    ended = datetime.datetime.fromisoformat(old['completedAt'].replace('Z','+00:00')).timestamp()
    if ended+120 < sec < time.time():
        method = 'later-kernel-boot'
    else:
        helper = Path(__file__).resolve().parents[1]/'deploy/package-output-native-custody.py'
        source = helper.read_bytes()
        need(sha(source)=='f8c787f15f90bd6b65e9710149c504a89d7860023da5b6c63044b08fccf9bc8b','Unexpected census implementation')
        scope = {'__file__':str(helper),'__name__':'closure_inspection'}
        exec(compile(source,str(helper),'exec'),scope)
        scope['DEADLINE']=time.monotonic()+80
        if args.terminal_inspection:
            # Keep the terminal solely for the OS-owned sudo prompt. The tool never
            # handles a password, runs as root or receives a privileged shell.
            need(sys.stdin.isatty() and sys.stderr.isatty(), 'Interactive terminal required')
            default_capture = scope['N']['capture']
            def terminal_capture(argv, timeout, maximum):
                if argv[0] != '/usr/bin/sudo':
                    return default_capture(argv,timeout,maximum)
                need(argv == ['/usr/bin/sudo','-n','/usr/sbin/lsof','-nP','-FpfnDi'], 'Unexpected native command')
                print('Authenticate for the read-only all-user file inventory on this Mac.',flush=True)
                result = subprocess.run(['/usr/bin/sudo','/usr/sbin/lsof','-nP','-FpfnDi'],
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
                need(0<len(result.stdout)<maximum and result.stdout.startswith(b'p'), 'Incomplete file inventory')
                return result
            scope['N']['capture'] = terminal_capture
        # The locked directory is itself in the protected set. The native census
        # checks the exact PID, descriptor, device and inode for our own lock.
        need(os.path.samestat(os.fstat(lock),directory.lstat()), 'Inspection lock changed')
        scope['native_closed']([original['sourceRoot'],allocation['payloadRoot'],str(capsule),str(directory)], held=(lock,))
        need(os.path.samestat(os.fstat(lock),directory.lstat()), 'Inspection lock changed')
        method = 'all-user-native-inspection'
    after = census()
    bound()
    print('Confirmed closure via '+method,flush=True)
    if not args.apply:
        return
    proof = dict(kind='external-mac-build-closure-v1',method=method,attempt=attempt,operation=op,
                 source=launch['sourceCommit'],boot=sec,observedAt=time.time(),before=before,after=after,
                 controls={str(k):sha(v) for k,v in captured.items()})
    evidence = directory/('inspection-'+str(uuid.uuid4()))
    evidence.mkdir(mode=0o700)
    save(evidence/'original-receipt.json',captured[receipt])
    save(evidence/'proof.json',encoded(proof))
    need(private(evidence/'original-receipt.json')==captured[receipt] and private(evidence/'proof.json')==encoded(proof),'Evidence not durable')
    failed = dict(old,status='failed',closureConfirmed=True,
        error='Build stopped by disk reserve; inspected and closed. No artifact accepted.',
        closureEvidence={'method':method,'evidence':evidence.name,'sha256':sha(encoded(proof))})
    pending = evidence/'closed-failure.json'
    save(pending,encoded(failed))
    census()
    bound()
    os.replace(pending,receipt)
    print('Recorded closed failure only. Original retained in '+evidence.name)

if __name__=='__main__':
    try:
        run()
    except Exception as error:
        print('No recovery authorization from inspection:',str(error) if isinstance(error,RuntimeError) else type(error).__name__,file=sys.stderr)
        sys.exit(1)

