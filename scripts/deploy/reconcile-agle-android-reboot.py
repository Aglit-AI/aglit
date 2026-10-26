#!/usr/bin/python3 -I
"""One original Android reboot incident; no build, upload, signal or retry."""
import sys
if not sys.flags.isolated or sys.flags.optimize:
    raise SystemExit('Use /usr/bin/python3 -I -B without optimization')
import base64
import datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import subprocess
import time

ROOT = Path(__file__).resolve().parents[2]
SPEC = json.loads((Path(__file__).with_name('agle-android-reboot-case.json')).read_bytes())
module = importlib.util.spec_from_file_location('original_agle', Path(__file__).with_name('reconcile-agle-package-build-holds.py'))
common = importlib.util.module_from_spec(module)
module.loader.exec_module(common)
need, sha, encoded = common.need, common.sha, common.encoded
STATE_FILE = common.STATE + '/mobile-android.json'
AUDIT = common.DISPATCH + '/reconciliations/' + SPEC['attemptId'] + '-reboot-v1'
SOURCE = '/Users/admin/Projects/aglit-cd/mobile-android'


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def git(root, *args):
    return common.run(['/usr/bin/git', '--no-optional-locks', '-C', str(root), *args]).decode().strip()


def source():
    need(git(ROOT, 'status', '--porcelain', '--untracked-files=normal') == '', 'Reviewed clean recovery tool required')
    head = git(ROOT, 'rev-parse', 'HEAD')
    need(re.fullmatch('[a-f0-9]{40}', head), 'Reviewed recovery source required')
    need(git(SOURCE, 'rev-parse', 'HEAD') == SPEC['source'] and
         git(SOURCE, 'status', '--porcelain', '--untracked-files=normal') == '' and
         git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir') ==
         git(SOURCE, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'Original source repository changed')
    return head


def census():
    raw = common.run(['/usr/sbin/sysctl', '-n', 'kern.boottime'], maximum=4096)
    match = re.fullmatch(rb'\{ sec = (\d+), usec = (\d+) \}.*\n?', raw)
    need(match and int(match[1]) == SPEC['boot'] and SPEC['boot'] >
         datetime.datetime.fromisoformat(SPEC['createdAt'].replace('Z', '+00:00')).timestamp(), 'Exact original recovery boot required')
    for pid in [SPEC['coordinator'], SPEC['worker']]:
        result = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'lstart='], capture_output=True, timeout=5)
        need(result.returncode == 1 and not result.stdout and not result.stderr, 'Original process PID remains live or unknown')
    return dict(bootSeconds=SPEC['boot'], bootSha256=sha(raw), originalProcessesAbsent=True)


def host_closed():
    # This incident belongs to the same original VM after its authorized disk
    # maintenance. Historical600GB/inode witnesses do not describe this disk.
    config = json.loads(common.private('/Users/admin/.aglit-ai/pipeline/config.json'))
    device = config.get('devices', {}).get(common.DEVICE, {})
    need(device.get('physicalHost') == common.HOST and device.get('physicalHostSshUser') == 'allen'
         and device.get('vmName') == 'dev-base' and device.get('guestDns') == 'agle.tailnet.ts.net',
         'Original physical-host assignment required')
    pin = config['stateDirectory'] + '/physical-host-capacity-known-hosts'
    parts = common.private(pin, 4096).decode().strip().split()
    need(len(parts) == 3 and parts[:2] == [common.HOST, 'ssh-ed25519'] and
         'SHA256:' + base64.b64encode(hashlib.sha256(base64.b64decode(parts[2])).digest()).decode().rstrip('=') == common.HOST_PIN,
         'Original independently verified host pin required')
    route = common.run(['/sbin/route', '-n', 'get', 'default'], maximum=4096).decode()
    gateways = re.findall(r'^\s*gateway:\s+(\d+\.\d+\.\d+\.\d+)\s*$', route, re.M)
    need(len(gateways) == 1, 'Original host route unavailable')
    program = """import os,stat,subprocess,json,hashlib
if os.getuid()!=501:raise RuntimeError('Original host user required')
if subprocess.check_output(['/usr/sbin/scutil','--get','LocalHostName'],text=True).strip()!='Allens-MacBook-Pro-2':raise RuntimeError('Original host required')
p=os.path.expanduser('~/.tart/vms/dev-base/disk.img');s=os.lstat(p)
if not(stat.S_ISREG(s.st_mode) and s.st_uid==501 and s.st_ino==885831972 and s.st_size==200000000000 and os.path.realpath(p)==p):raise RuntimeError('Exact original incident disk required')
r=subprocess.run(['/bin/ps','-ww','-axo','pid=,ppid=,command='],capture_output=True,timeout=5,check=True)
if not(0<len(r.stdout)<2097152 and len(r.stdout.splitlines())<8192):raise RuntimeError('Native host census unavailable')
if any(b'aglit-original-host-capacity-v1' in x and b'6274c588cc041450' in x for x in r.stdout.splitlines()):raise RuntimeError('Original host monitor remains live')
print(json.dumps({'deviceId':'6274c588cc041450','host':'allens-macbook-pro.tailnet.ts.net','diskInode':s.st_ino,'diskBytes':s.st_size,'processSha256':hashlib.sha256(r.stdout).hexdigest()}))
"""
    command = '/usr/bin/python3 -I -B -c ' + shlex.quote(program)
    arguments = ['/usr/bin/ssh', '-F', '/dev/null', '-T']
    for option in ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes',
                   'PermitLocalCommand=no', 'ConnectTimeout=5', 'ConnectionAttempts=1',
                   'GlobalKnownHostsFile=/dev/null', 'UserKnownHostsFile=' + pin, 'HostKeyAlias=' + common.HOST,
                   'HostKeyAlgorithms=ssh-ed25519', 'UpdateHostKeys=no', 'ControlMaster=no', 'ControlPath=none']:
        arguments.extend(['-o', option])
    raw = common.run(arguments + ['allen@' + gateways[0], command], timeout=15, maximum=4096)
    value = json.loads(raw)
    need(value.get('host') == common.HOST and value.get('diskInode') == 885831972 and
         value.get('diskBytes') == 200000000000, 'Original host incident witness differs')
    return sha(raw)


def artifact():
    # Fixed existing signed payload: observe, never copy, move or remove it.
    path = SPEC['artifact']
    before = os.lstat(path)
    need(0 < before.st_size <= 128 * 1024**2, 'Original bounded Android payload required')
    raw = common.private(path, 128 * 1024**2, mode_mask=0o022)
    need(sha(raw) == SPEC['artifactSha256'], 'Original Android payload changed')
    return dict(path=path, sha256=SPEC['artifactSha256'], bytes=len(raw),
                device=before.st_dev, inode=before.st_ino, mtimeNs=before.st_mtime_ns)


def projection(raw):
    value = json.loads(raw)
    need(value.get('id') == SPEC['target'] and value.get('package') == 'packages/mobile-app' and
         value.get('sha') == SPEC['source'] and value.get('phase') == 'deploying' and
         value.get('stage') == 'internal' and value.get('completedStages') == [] and
         value.get('failureCommandClosed') is False and not value.get('failedAt'), 'Original interrupted command state differs')
    value.update(phase='attention', error=SPEC['error'], failedAt=SPEC['boundary'])
    return encoded(value)


def load_intent():
    try:
        raw = common.private(AUDIT + '/intent.json', 131072)
    except FileNotFoundError:
        return None
    value = json.loads(raw)
    need(set(value) == {'kind', 'binding', 'originalStateBase64', 'projectedStateBase64'} and
         value['kind'] == 'aglit-original-android-reboot-intent-v1', 'Original reboot intent differs')
    original = base64.b64decode(value['originalStateBase64'], validate=True)
    projected = base64.b64decode(value['projectedStateBase64'], validate=True)
    need(sha(original) == SPEC['stateSha256'] and projection(original) == projected, 'Original reboot state archive differs')
    return value


def binding(db):
    config = common.private(common.CONFIG)
    need(sha(config) == SPEC['configSha256'], 'Original package configuration changed')
    row = db.execute('SELECT * FROM attempts WHERE id=?', (SPEC['attemptId'],)).fetchone()
    owner = db.execute('SELECT * FROM owners WHERE owner=?', (SPEC['owner'],)).fetchone()
    need(row is not None and owner is not None, 'Original dispatch record unavailable')
    row, owner = dict(row), dict(owner)
    events = [dict(r) for r in db.execute('SELECT * FROM events WHERE attempt_id=? ORDER BY id', (SPEC['attemptId'],))]
    need(row['owner'] == SPEC['owner'] and row['observation_id'] == SPEC['observation'] and
         row['requested_source'] == row['source_commit'] == SPEC['source'] and
         row['created_at'] == SPEC['createdAt'] and row['coordinator_pid'] == SPEC['coordinator'] and
         row['worker_pid'] == SPEC['worker'] and row['coordinator_birth'] == row['worker_birth'] == SPEC['birth'] and
         row['exit_code'] is None and row['exit_signal'] is None, 'Original worker binding changed')
    intent = load_intent()
    saved = common.private(STATE_FILE)
    original = base64.b64decode(intent['originalStateBase64'], validate=True) if intent else saved
    need(sha(original) == SPEC['stateSha256'], 'Original state bytes changed')
    projected = projection(original)
    need(saved in [original, projected] and (saved == original or intent is not None), 'Interrupted state projection changed')
    expected = [
        ('worker-scheduled', SPEC['createdAt']),
        ('worker-admitted', '2026-10-26T08:24:04.094Z'),
        ('target-source-admitted:mobile-android', '2026-10-26T08:24:09.809Z'),
        ('source-admitted', '2026-10-26T08:24:09.812Z')]
    need(len(events) in [4, 5], 'Original event inventory changed')
    for i, (kind, at) in enumerate(expected):
        need(events[i] == dict(id=66583+i, owner=SPEC['owner'], attempt_id=SPEC['attemptId'],
                               kind=kind, source_commit=SPEC['source'], at=at), 'Original event sequence changed')
    closed = row['status'] == 'closed'
    if closed:
        need(intent is not None and saved == projected and row['finished_at'] == SPEC['boundary'] and
             owner['active_id'] is None and len(events) == 5, 'Original reboot closure incomplete')
        receipt = common.private(AUDIT + '/receipt.json', 131072)
        need(events[-1]['kind'] == 'worker-native-reconciled:' + sha(receipt) and
             events[-1]['owner'] == SPEC['owner'] and events[-1]['source_commit'] == SPEC['source'] and
             events[-1]['attempt_id'] == SPEC['attemptId'], 'Original reboot closure event changed')
        need(row == dict(intent['binding']['attempt'], status='closed', finished_at=SPEC['boundary']) and
             owner == dict(intent['binding']['owner'], active_id=None), 'Original closed journal projection changed')
        # Bind the pre-mutation originals, not the changed journal projection.
        return intent['binding'], original, projected, True
    need(row['status'] == 'running' and row['finished_at'] is None and len(events) == 4 and
         owner['active_id'] == SPEC['attemptId'] and owner['observed_id'] == SPEC['observation'] and
         owner['pending_id'] is None, 'Original active package owner changed')
    value = dict(attempt=row, owner=owner, events=events, configSha256=sha(config),
                 stateSha256=sha(original), projectedStateSha256=sha(projected), artifact=artifact(), toolSource=source())
    if intent:
        need(value == intent['binding'], 'Original recovery intent binding changed')
    return value, original, projected, False


def provider_proof():
    # Execute reviewed source with the original configured operator files; no
    # token, key or full provider response crosses this private child boundary.
    program = r"""
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=process.argv[1],files=require(path.join(root,'scripts/deploy/package-receipt-files.cjs'));
const configFile='/Users/admin/.aglit-ai/pipeline/config.json',saved=files.read(configFile);
if(!saved)throw Error('Original operator binding missing');
const config=JSON.parse(saved.bytes),operator=fs.realpathSync(config.operatorConfigRoot??config.repo);
files.directory(operator);
const common=p=>cp.execFileSync('/usr/bin/git',['--no-optional-locks','-C',p,'rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8',timeout:5000}).trim();
if(common(root)!==common(operator))throw Error('Original operator repository differs');
process.env.AGLIT_DEPLOY_CONFIG_ROOT=operator;process.env.AGLIT_ENV_PRESET='production';
delete process.env.AGLIT_PIPELINE_SOURCE_COMMIT;delete process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
files.unchanged(configFile,saved);
require(path.join(root,'packages/mobile-app/scripts/deploy-android.js')).inspectOriginalAndroidRebootPublication().then(v=>{
files.unchanged(configFile,saved);console.log(JSON.stringify(v));
}).catch(()=>{console.error('Original Android publication proof unavailable');process.exitCode=1;});
"""
    raw = common.run(['/opt/homebrew/opt/node@24/bin/node', '-e', program, str(ROOT)], timeout=110, maximum=16384)
    value = json.loads(raw)
    need(value.get('kind') == 'aglit-original-android-reboot-publication-v1' and
         value.get('source') == SPEC['source'] and value.get('edit') == SPEC['edit'] and
         value.get('artifactSha256') == SPEC['artifactSha256'] and value.get('versionCode') == 133 and
         value.get('originalEditExpired') is True and value.get('artifactNotCommitted') is True and
         value.get('inspectionEditDeleted') is True, 'Original Android provider proof differs')
    return value


def replace_state(data):
    file = STATE_FILE + '.' + SPEC['attemptId'] + '.reboot-tmp'
    common.exclusive_or_same(file, data)
    os.replace(file, STATE_FILE)
    sync_directory(common.STATE)


def main():
    need(len(sys.argv) in [2, 3] and sys.argv[1] in ['--inspect', '--apply'] and
         (len(sys.argv) == 2) == (sys.argv[1] == '--inspect'), 'Use --inspect or --apply /private/plan.json')
    plan = json.loads(common.private(sys.argv[2], 4096)) if len(sys.argv) == 3 else None
    if plan:
        need(set(plan) == {'kind', 'bindingSha256', 'inspectedAt'} and
             plan['kind'] == 'aglit-original-android-reboot-plan-v1' and
             0 <= time.time() - datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z', '+00:00')).timestamp() <= 180,
             'Fresh exact reboot inspection plan required')
    common.identity()
    tool = source()
    guest, host = census(), host_closed()
    proof = provider_proof()  # No global or package locks held across network.
    need(time.time() - datetime.datetime.fromisoformat(proof['checkedAt'].replace('Z', '+00:00')).timestamp() <= 30,
         'Fresh native provider proof required')
    leases, db = [], None
    try:
        # Exclude only the original coordinator and package, never other owners.
        for file in [common.STATE + '/controllers/launcher.sqlite', common.STATE + '/runner-lock.sqlite',
                     common.STATE + '/runner-mobile-app-coordinator.sqlite',
                     common.DISPATCH + '/mobile-app-lease.sqlite']:
            leases.append(common.locked_database(file, 'BEGIN EXCLUSIVE'))
        db = common.locked_database(common.DISPATCH + '/journal.sqlite', 'BEGIN IMMEDIATE')
        value, original, projected, closed = binding(db)
        need(census() == guest and source() == tool, 'Original native inspection changed')
        now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        current = dict(kind='aglit-original-android-reboot-plan-v1', bindingSha256=sha(encoded(value)), inspectedAt=now)
        if plan is None:
            print(json.dumps(current))
            return
        need(plan['bindingSha256'] == current['bindingSha256'], 'Original inspection binding changed')
        if not closed:
            need(time.time() - datetime.datetime.fromisoformat(proof['checkedAt'].replace('Z', '+00:00')).timestamp() <= 30,
                 'Native provider proof expired before metadata admission')
            common.directory(str(Path(AUDIT).parent))
            try:
                os.mkdir(AUDIT, 0o700)
                sync_directory(str(Path(AUDIT).parent))
            except FileExistsError:
                pass
            common.directory(AUDIT)
            intent = dict(kind='aglit-original-android-reboot-intent-v1', binding=value,
                          originalStateBase64=base64.b64encode(original).decode(),
                          projectedStateBase64=base64.b64encode(projected).decode())
            common.exclusive_or_same(AUDIT + '/intent.json', encoded(intent))
            receipt = dict(kind='aglit-original-android-reboot-closure-v1', attemptId=SPEC['attemptId'],
                           source=SPEC['source'], owner=SPEC['owner'], target=SPEC['target'], boot=SPEC['boot'],
                           stateSha256=SPEC['stateSha256'], projectedStateSha256=sha(projected),
                           intentSha256=sha(encoded(intent)), workerExitCode=None, workerExitSignal=None,
                           publicationProof=proof, guest=guest, hostSha256=host, inspectedAt=now)
            try:
                previous = common.private(AUDIT + '/receipt.json', 131072)
                prior = json.loads(previous)
                need({k:v for k,v in prior.items() if k not in ['publicationProof', 'inspectedAt', 'hostSha256']} ==
                     {k:v for k,v in receipt.items() if k not in ['publicationProof', 'inspectedAt', 'hostSha256']},
                     'Original reboot receipt changed')
                receipt_bytes = previous
            except FileNotFoundError:
                receipt_bytes = encoded(receipt)
                common.exclusive_or_same(AUDIT + '/receipt.json', receipt_bytes)
            need(binding(db)[0] == value and census() == guest, 'Original native binding changed before commit')
            need(time.time() - datetime.datetime.fromisoformat(proof['checkedAt'].replace('Z', '+00:00')).timestamp() <= 30,
                 'Native publication proof expired at commit boundary')
            if common.private(STATE_FILE) == original:
                replace_state(projected)
            need(common.private(STATE_FILE) == projected, 'Reboot attention projection unavailable')
            need(db.execute("UPDATE attempts SET status='closed',finished_at=? WHERE id=? AND status='running' AND exit_code IS NULL AND exit_signal IS NULL AND finished_at IS NULL",
                            (SPEC['boundary'], SPEC['attemptId'])).rowcount == 1, 'Original attempt changed')
            need(db.execute('UPDATE owners SET active_id=NULL WHERE owner=? AND active_id=?',
                            (SPEC['owner'], SPEC['attemptId'])).rowcount == 1, 'Original owner changed')
            db.execute('INSERT INTO events(owner,attempt_id,kind,source_commit,at) VALUES(?,?,?,?,?)',
                       (SPEC['owner'], SPEC['attemptId'], 'worker-native-reconciled:' + sha(receipt_bytes), SPEC['source'], now))
            db.commit()
        common.exclusive_or_same(AUDIT + '/complete.json', encoded(dict(kind='aglit-original-android-reboot-complete-v1',
                                 receiptSha256=sha(common.private(AUDIT + '/receipt.json', 131072)), projectedStateSha256=sha(projected))))
        print(json.dumps(dict(reconciled=True, workerExitCode=None, commandsStarted=False, publicationSucceeded=False)))
    finally:
        if db is not None:
            db.close()
        for lease in reversed(leases):
            lease.close()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Original Android reboot reconciliation unavailable; custody preserved', file=sys.stderr)
        sys.exit(1)
