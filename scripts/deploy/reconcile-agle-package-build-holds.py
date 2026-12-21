#!/usr/bin/python3 -I
"""Inspect/reconcile only the three original Agle 77ae build-command holds.

No package command, publication, installation, process signal, gate, build
selection, failed-state rewrite or artifact collection is performed here.
"""
import sys
if not sys.flags.isolated or sys.flags.optimize:
    raise SystemExit('Use the original /usr/bin/python3 -I -B without optimization')
import base64
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import sqlite3
import stat
import subprocess
import time

DEVICE = '6274c588cc041450'
SOURCE = '77ae6bafebb82efbbe793e6bf634273d673b0f43'
STATE = '/Users/admin/.aglit-ai/package-cd/state'
DISPATCH = STATE + '/package-dispatch'
CONFIG = '/Users/admin/.aglit-ai/package-cd/config.json'


def tailnet_suffix():
    """Fleet Tailscale MagicDNS suffix: AGLIT_TAILNET_SUFFIX, else `tailscale status --json`."""
    value = os.environ.get('AGLIT_TAILNET_SUFFIX', '')
    for cli in ([] if value else ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']):
        try:
            value = json.loads(subprocess.run([cli, 'status', '--json'], capture_output=True, text=True,
                                              timeout=10, check=True).stdout).get('MagicDNSSuffix') or ''
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
        if value:
            break
    value = value.strip().strip('.').lower()
    if not re.fullmatch(r'[a-z0-9-]+\.ts\.net', value):
        raise SystemExit("Tailnet suffix unavailable: set AGLIT_TAILNET_SUFFIX (<tailnet>.ts.net) or make 'tailscale status --json' work")
    return value


HOST = 'allens-macbook-pro.' + tailnet_suffix()
HOST_PIN = 'SHA256:I7bbnyyhWvSrbge5M+vTQW8j0z+Y8AWthE3v60c1CDU'
RSA_PIN = 'f4dc9512bdf3073587e6a932e27072316910847aff34c672cd60f075add023e2'
OWNERS = ['desktop-app', 'host-app', 'mobile-app', 'model-proxy-service', 'public-api', 'web-app']
CASES = {
    'desktop-mac': ('desktop-app', '2beb7f25-19f6-4c98-985f-e1ffa5ae02ce', 51104,
                    'build-attempts/desktop-mac/62023726-dd36-4211-80e5-a8750848ed31/state.json',
                    'da1f8eaf703b73776c30c8d3ae6683fe8976c8d938157c66eafb5510879e1334'),
    'mobile-ios': ('mobile-app', 'cccc6e67-359a-49ad-80e0-c77354dde9b2', 51099,
                   'mobile-ios.json', 'd6429dceddf8fa3133005eebd8773d897d8ce61be49339df6e0c539a7c381d97'),
    'web-app': ('web-app', 'e66f3d45-040b-4a51-afae-69cbfec14adc', 51089,
                'build-attempts/web-app/c3211cb9-4d91-43dc-865b-0f8fbf50b5a2/state.json',
                'b832f437b5376f0cc71bcc197fd97a3cc426be2ef60f56434f7eadd82220283b'),
}
need = lambda condition, message: condition or fail(message)


def fail(message):
    raise RuntimeError(message)


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def sha(value):
    return hashlib.sha256(value).hexdigest()


def stamp(s):
    return (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink,
            s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def directory(path):
    s = os.lstat(path)
    need(stat.S_ISDIR(s.st_mode) and s.st_uid == 501 and not s.st_mode & 0o077
         and os.path.realpath(path) == path, 'Original private directory required')


def private(path, maximum=65536, mode_mask=0o077, owner=501):
    s = os.lstat(path)
    need(stat.S_ISREG(s.st_mode) and s.st_uid == owner and s.st_nlink == 1
         and not s.st_mode & mode_mask and 0 < s.st_size <= maximum
         and os.path.realpath(path) == path, 'Original private file required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        data = os.read(fd, s.st_size + 1)
        need(len(data) == s.st_size and stamp(os.fstat(fd)) == stamp(s)
             and stamp(os.lstat(path)) == stamp(s), 'Original file changed')
        return data
    finally:
        os.close(fd)


def locked_database(path, transaction):
    # Canonical package lane databases may be empty: they carry an OS-backed
    # SQLite lock, not a table. Inspect identity without reading the database.
    s = os.lstat(path)
    need(stat.S_ISREG(s.st_mode) and s.st_uid == 501 and s.st_nlink == 1
         and not s.st_mode & 0o077 and s.st_size <= 512 * 1024 * 1024
         and os.path.realpath(path) == path, 'Original native database required')
    connection = sqlite3.connect('file:' + path + '?mode=rw', uri=True, timeout=0)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute('PRAGMA synchronous=FULL')
        connection.execute(transaction)
        after = os.lstat(path)
        need((s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink)
             == (after.st_dev, after.st_ino, after.st_uid, after.st_mode, after.st_nlink),
             'Original native database identity changed')
        return connection
    except sqlite3.OperationalError as error:
        connection.close()
        fail('Original native database unavailable: ' + os.path.basename(path) + ': ' + str(error))
    except Exception:
        connection.close()
        raise


def run(arguments, timeout=6, maximum=2 * 1024 * 1024, data=None):
    result = subprocess.run(arguments, input=data, capture_output=True, timeout=timeout,
                            env=dict(os.environ, LC_ALL='C', GIT_OPTIONAL_LOCKS='0',
                                     GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0'))
    operation = os.path.basename(arguments[0])
    need(result.returncode == 0 and len(result.stdout) <= maximum,
         'Native observation unavailable: ' + operation)
    return result.stdout


def identity():
    need(sys.platform == 'darwin' and os.getuid() == 501
         and os.path.expanduser('~') == '/Users/admin', 'Original Agle native user required')
    key = private('/Users/admin/Library/Application Support/Aglit AI/app-rsa-key.pem')
    public = run(['/usr/bin/openssl', 'pkey', '-pubout', '-outform', 'DER'], data=key)
    del key
    need(sha(public) == RSA_PIN, 'Original enrolled Agle key required')
    for path in [STATE, DISPATCH]:
        directory(path)


def guest_closed():
    # The operator restarted this same enrolled guest while resizing its VM.
    # Kernel boot identity proves the old workers and their detached guest
    # descendants ended. Package leases still exclude new native commands.
    raw = run(['/usr/sbin/sysctl', '-n', 'kern.boottime'], maximum=4096)
    match = re.fullmatch(rb'\{ sec = (\d+), usec = (\d+) \}.*\n?', raw)
    need(match and int(match.group(1)) == 1792654511,
         'Exact original guest recovery boot required')
    need(1792654511 > datetime.datetime.fromisoformat('2026-10-22T05:16:22+00:00').timestamp(),
         'Recovery boot must follow all original command outcomes')
    return sha(raw)


def host_closed():
    config = json.loads(private('/Users/admin/.aglit-ai/pipeline/config.json'))
    device = config.get('devices', {}).get(DEVICE, {})
    need(device.get('physicalHost') == HOST and device.get('physicalHostSshUser') == 'allen'
         and device.get('vmName') == 'dev-base' and device.get('guestDns') == 'agle.' + tailnet_suffix(),
         'Original physical-host assignment required')
    pin = config['stateDirectory'] + '/physical-host-capacity-known-hosts'
    parts = private(pin, 4096).decode().strip().split()
    need(len(parts) == 3 and parts[:2] == [HOST, 'ssh-ed25519']
         and 'SHA256:' + base64.b64encode(hashlib.sha256(base64.b64decode(parts[2])).digest()).decode().rstrip('=') == HOST_PIN,
         'Original independently verified host pin required')
    route = run(['/sbin/route', '-n', 'get', 'default'], maximum=4096).decode()
    gateways = re.findall(r'^\s*gateway:\s+(\d+\.\d+\.\d+\.\d+)\s*$', route, re.M)
    need(len(gateways) == 1, 'Original host route unavailable')
    program = """import os,stat,subprocess,json,hashlib
def require(value):
 if not value:raise RuntimeError('Original host native closure unconfirmed')
require(os.getuid()==501)
require(subprocess.check_output(['/usr/sbin/scutil','--get','LocalHostName'],text=True).strip()=='Allens-MacBook-Pro-2')
p=os.path.expanduser('~/.tart/vms/dev-base/disk.img');s=os.lstat(p)
require(stat.S_ISREG(s.st_mode) and s.st_uid==501 and s.st_ino==794874584 and s.st_size==600000000000 and os.path.realpath(p)==p)
r=subprocess.run(['/bin/ps','-ww','-axo','pid=,ppid=,command='],capture_output=True,timeout=5,check=True)
require(len(r.stdout)<2097152 and 0<len(r.stdout.splitlines())<8192)
require(not any(b'aglit-original-host-capacity-v1' in line and b'6274c588cc041450' in line for line in r.stdout.splitlines()))
print(json.dumps({'deviceId':'6274c588cc041450','host':__HOST__,'diskInode':s.st_ino,'processSha256':hashlib.sha256(r.stdout).hexdigest()}))
""".replace('__HOST__', repr(HOST))
    command = '/usr/bin/python3 -I -B -c ' + shlex.quote('import base64;exec(base64.b64decode(' + repr(base64.b64encode(program.encode()).decode()) + '))')
    arguments = ['/usr/bin/ssh', '-F', '/dev/null', '-T']
    for option in ['BatchMode=yes', 'StrictHostKeyChecking=yes', 'ForwardAgent=no',
                   'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'ConnectTimeout=5',
                   'ConnectionAttempts=1', 'GlobalKnownHostsFile=/dev/null',
                   'UserKnownHostsFile=' + pin, 'HostKeyAlias=' + HOST,
                   'HostKeyAlgorithms=ssh-ed25519', 'UpdateHostKeys=no', 'ControlMaster=no',
                   'ControlPath=none']:
        arguments.extend(['-o', option])
    result = run(arguments + ['allen@' + gateways[0], command], timeout=15, maximum=4096)
    need(json.loads(result).get('host') == HOST, 'Original host inspection unavailable')
    return sha(result)


def original(database):
    config_bytes = private(CONFIG)
    config = json.loads(config_bytes)
    need(config.get('stateDirectory') == STATE and config.get('branch') == 'master'
         and config.get('report', {}).get('key') == 'package-cd:agle', 'Original configuration required')
    owners = [dict(row) for row in database.execute('SELECT * FROM owners ORDER BY owner')]
    records = {}
    for target, (owner, attempt_id, worker_pid, relative, state_sha) in CASES.items():
        pointer = next((r for r in owners if r['owner'] == owner), None)
        row = database.execute('SELECT * FROM attempts WHERE id=?', (attempt_id,)).fetchone()
        need(pointer and pointer['active_id'] == attempt_id and row is not None, 'Original held pointer changed')
        row = dict(row)
        need(row['owner'] == owner and row['status'] == 'held' and row['source_commit'] == SOURCE
             and row['requested_source'] == SOURCE and row['worker_pid'] == worker_pid
             and row['worker_birth'] == 'Wed Oct 21 22:11:52 2026' and row['exit_code'] == 1
             and row['exit_signal'] is None and row['coordinator_pid'] == 51025
             and row['coordinator_birth'] == 'Wed Oct 21 22:11:50 2026', 'Original worker outcome changed')
        state_file = STATE + '/' + relative
        state_bytes = private(state_file)
        need(sha(state_bytes) == state_sha, 'Original failed state changed')
        state = json.loads(state_bytes)
        need(state['sha'] == SOURCE and state['stage'] == 'build' and state['phase'] == 'attention'
             and state['failureCommandClosed'] is False and state['completedStages'] == []
             and state['id'] == target and state['package'] == 'packages/' + owner,
             'Original unclosed failed build required')
        events = [dict(r) for r in database.execute('SELECT * FROM events WHERE attempt_id=? ORDER BY id', (attempt_id,))]
        need(sum(e['kind'] == 'workflow-held' for e in events) == 1
             and not any(e['kind'].startswith('worker-native-reconciled:') for e in events),
             'Original held event sequence changed')
        records[target] = dict(owner=pointer, attempt=row, events=events, stateFile=state_file,
                               stateSha256=state_sha, stateBase64=base64.b64encode(state_bytes).decode())
    return dict(configSha256=sha(config_bytes), owners=owners, records=records)


def exclusive_or_same(path, data):
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    except FileExistsError:
        need(private(path) == data, 'An existing immutable recovery receipt differs')
        return
    try:
        offset = 0
        while offset < len(data):
            written = os.write(fd, data[offset:])
            need(written > 0, 'Recovery receipt write incomplete')
            offset += written
        os.fsync(fd)
    finally:
        os.close(fd)
    fd = os.open(os.path.dirname(path), os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def main():
    arguments = sys.argv[1:]
    need(arguments == ['--inspect'] or len(arguments) == 2 and arguments[0] == '--apply'
         and os.path.isabs(arguments[1]), 'Usage: reconcile-agle-package-build-holds.py --inspect | --apply <private-plan>')
    plan = None
    if arguments[0] == '--apply':
        plan = json.loads(private(arguments[1], 16384))
        need(isinstance(plan, dict) and set(plan) == {'kind', 'bindingSha256', 'inspectedAt'}
             and plan['kind'] == 'aglit-agle-held-build-plan-v1'
             and re.fullmatch(r'[a-f0-9]{64}', plan['bindingSha256'] or ''),
             'Unknown or invalid recovery plan input')
        inspected = datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z', '+00:00')).timestamp()
        need(0 <= time.time() - inspected <= 180, 'Fresh inspected recovery plan required')
        source = Path(__file__).resolve()
        root = str(source.parents[2])
        committed = run(['git', '--no-optional-locks', '-C', root, 'show', 'HEAD:scripts/deploy/' + source.name])
        need(committed == source.read_bytes(), 'Reviewed committed utility bytes required')
    identity()
    leases = []
    database = None
    try:
        for owner in OWNERS:
            path = DISPATCH + '/' + owner + '-lease.sqlite'
            connection = locked_database(path, 'BEGIN EXCLUSIVE')
            leases.append(connection)
        path = DISPATCH + '/journal.sqlite'
        database = locked_database(path, 'BEGIN IMMEDIATE')
        binding = original(database)
        guest, host = guest_closed(), host_closed()
        need(original(database) == binding, 'Original bindings changed during inspection')
        now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        current = dict(kind='aglit-agle-held-build-plan-v1', bindingSha256=sha(encoded(binding)), inspectedAt=now)
        if plan is None:
            print(json.dumps(current))
            return
        need(plan['bindingSha256'] == current['bindingSha256'] and time.time() - inspected <= 180,
             'Exact inspected original bindings required')
        receipts = DISPATCH + '/reconciliations'
        try:
            os.mkdir(receipts, 0o700)
        except FileExistsError:
            pass
        directory(receipts)
        fd = os.open(DISPATCH, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        receipt_hashes = {}
        for target, value in binding['records'].items():
            row = value['attempt']
            archive = dict(kind='aglit-agle-native-command-original-v1',
                           configSha256=binding['configSha256'], **value)
            archive_bytes = encoded(archive)
            exclusive_or_same(receipts + '/' + row['id'] + '-native-command-original-v1.json', archive_bytes)
            receipt = dict(kind='aglit-agle-native-command-closure-v1', deviceId=DEVICE,
                           targetId=target, owner=row['owner'], sourceCommit=SOURCE,
                           dispatchAttemptId=row['id'], workerPid=row['worker_pid'],
                           workerBirth=row['worker_birth'], workerExitCode=row['exit_code'],
                           workerExitSignal=row['exit_signal'], stateSha256=value['stateSha256'],
                           failedAt=json.loads(base64.b64decode(value['stateBase64']))['failedAt'],
                           originalArchiveSha256=sha(archive_bytes), configSha256=binding['configSha256'],
                           guestCensusSha256=guest, guestBootSeconds=1792654511, hostMonitorCensusSha256=host,
                           inspectedAt=now, toolSourceSha256=sha(Path(__file__).read_bytes()))
            receipt_path = receipts + '/' + row['id'] + '-native-command-closure-v1.json'
            if os.path.exists(receipt_path):
                # Retry an interrupted metadata transaction only with its exact
                # original receipt. Fresh native checks above and below remain
                # mandatory; a changed source/archive/config is never resumed.
                prior = json.loads(private(receipt_path))
                expected = dict(receipt)
                for key in ['guestCensusSha256', 'hostMonitorCensusSha256']:
                    need(re.fullmatch(r'[a-f0-9]{64}', prior.get(key, '')), 'Original native census receipt changed')
                    expected[key] = prior[key]
                expected['inspectedAt'] = prior.get('inspectedAt')
                old_time = datetime.datetime.fromisoformat(expected['inspectedAt'].replace('Z', '+00:00')).timestamp()
                need(datetime.datetime.fromisoformat(receipt['failedAt'].replace('Z', '+00:00')).timestamp()
                     <= old_time <= time.time() and prior == expected, 'Original native receipt changed')
                exclusive_or_same(receipt_path, encoded(prior))
                receipt_hashes[row['id']] = sha(encoded(prior))
            else:
                exclusive_or_same(receipt_path, encoded(receipt))
                receipt_hashes[row['id']] = sha(encoded(receipt))
        # Receipts are durable before custody can change. A failure before commit
        # leaves all original held pointers in force, and never rewrites a state.
        guest_closed()
        host_closed()
        need(original(database) == binding, 'Original bindings changed before reconciliation')
        for value in binding['records'].values():
            row = value['attempt']
            need(database.execute("UPDATE attempts SET status='closed' WHERE id=? AND status='held'",
                                  (row['id'],)).rowcount == 1, 'Original held attempt changed')
            need(database.execute('UPDATE owners SET active_id=NULL WHERE owner=? AND active_id=?',
                                  (row['owner'], row['id'])).rowcount == 1, 'Original held owner changed')
            database.execute('INSERT INTO events (owner,attempt_id,kind,source_commit,at) VALUES (?,?,?,?,?)',
                             (row['owner'], row['id'], 'worker-native-reconciled:' + receipt_hashes[row['id']], SOURCE, now))
        database.commit()
        print(json.dumps(dict(reconciled=True, originalFailedStatesPreserved=True,
                              commandsStarted=False, receiptDirectory=receipts)))
    finally:
        if database is not None:
            database.close()
        for connection in reversed(leases):
            connection.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps(dict(reconciled=False, error=str(error) if isinstance(error, RuntimeError)
                              else type(error).__name__)), file=sys.stderr)
        sys.exit(1)
