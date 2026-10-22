#!/usr/bin/python3 -I
"""Inspect/reconcile the one original Agle a1d Desktop capacity-stop hold.

Never starts a command, signals a process, retries, installs or collects output.
"""
import sys
if not sys.flags.isolated or sys.flags.optimize:
    raise SystemExit('Use /usr/bin/python3 -I -B without optimization')
import base64
import ctypes
import datetime
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import time

HERE = Path(__file__).resolve().parent
def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

common = load('original_recovery', 'reconcile-agle-package-build-holds.py')
native = load('native_occurrence', 'package-output-native-occurrence.py')
need, private, sha, encoded = common.need, common.private, common.sha, common.encoded
STATE, DISPATCH = common.STATE, common.DISPATCH
SOURCE = 'a1d01d4b4ed9bdb3d8ae71ccb4e8b9fdca77d1f1'
ATTEMPT = 'd494af4a-89e9-4f00-ad35-ef3e3f73d11b'
STATE_FILE = STATE + '/build-attempts/desktop-mac/12eb78bd-f8b1-4827-a8bf-18a1a85b2352/state.json'
STATE_SHA = 'dd15dfefdd08819311effe43e5ab5f1faf952f0e07ecb2517801a6884208a7aa'
BOOT = 1792657421
CUTOFF = int(datetime.datetime.fromisoformat('2026-10-22T10:49:00+00:00').timestamp())
DEADLINE = time.monotonic() + 75
# These are native platform services, never shells, interpreters or build tools.
# Their kernel executable must reside on the original read-only system volume.
PLATFORM = frozenset([
 '/System/Library/ExtensionKit/Extensions/SiriSuggestionsLightHousePlugin.appex/Contents/MacOS/SiriSuggestionsLightHousePlugin',
 '/System/Library/PrivateFrameworks/RemoteManagement.framework/XPCServices/AccountSubscriber.xpc/Contents/MacOS/AccountSubscriber',
 '/usr/libexec/neagent',
 '/System/Applications/Weather.app/Contents/PlugIns/WeatherWidget.appex/Contents/MacOS/WeatherWidget',
 '/System/Library/PrivateFrameworks/DeviceCheckInternal.framework/devicecheckd',
 '/System/Library/PrivateFrameworks/AppleVirtualPlatform.framework/Versions/A/XPCServices/AppleVirtualPlatformIdentityService.xpc/Contents/MacOS/com.apple.Virtualization.AppleVirtualPlatformIdentity',
 '/usr/libexec/spindump_agent',
 '/System/Library/PrivateFrameworks/AssistantServices.framework/Versions/A/Support/assistantd',
 '/System/Library/PrivateFrameworks/RemoteManagement.framework/XPCServices/LegacyProfilesSubscriber.xpc/Contents/MacOS/LegacyProfilesSubscriber',
 '/System/Library/PrivateFrameworks/ScreenTimeCore.framework/Versions/A/ScreenTimeAgent',
 '/System/Library/Frameworks/Accounts.framework/Versions/A/Support/accountsd',
 '/System/Library/PrivateFrameworks/PhotoLibraryServices.framework/Versions/A/Support/photolibraryd',
 '/System/Library/Frameworks/LocalAuthentication.framework/Support/coreauthd',
 '/usr/libexec/linkd', '/usr/libexec/secinitd',
 '/System/Library/PrivateFrameworks/GeoServices.framework/Versions/A/XPCServices/com.apple.geod.xpc/Contents/MacOS/com.apple.geod',
 '/System/Library/PrivateFrameworks/JetCore.framework/Support/jetpackassetd',
 '/System/Library/CoreServices/ReportCrash',
 '/System/Library/PrivateFrameworks/CloudTelemetry.framework/Versions/A/XPCServices/CloudTelemetryService.xpc/Contents/MacOS/CloudTelemetryService',
 '/System/Library/Frameworks/ExtensionFoundation.framework/Versions/A/XPCServices/extensionkitservice.xpc/Contents/MacOS/extensionkitservice',
 '/System/Library/PrivateFrameworks/CalendarDaemon.framework/Support/calaccessd',
 '/System/Library/Frameworks/CoreSpotlight.framework/spotlightknowledged',
 '/System/Library/PrivateFrameworks/CoreCDP.framework/Versions/A/Resources/cdpd',
 '/System/Library/PrivateFrameworks/iCloudDriveCore.framework/Versions/A/Support/bird',
 '/System/Library/Frameworks/CryptoTokenKit.framework/ctkd',
 '/System/Library/PrivateFrameworks/TCC.framework/Support/tccd',
 '/System/Library/CoreServices/audioaccessoryd',
 '/System/Library/Frameworks/CoreTelephony.framework/Support/CommCenter',
 '/System/Library/PrivateFrameworks/BusinessChatService.framework/businessservicesd',
 '/System/Library/CoreServices/CoreLocationAgent.app/Contents/MacOS/CoreLocationAgent',
 '/System/Library/PrivateFrameworks/MessagesBlastDoorSupport.framework/Versions/A/XPCServices/MessagesBlastDoorService.xpc/Contents/MacOS/MessagesBlastDoorService',
 '/System/Library/PrivateFrameworks/SyncedDefaults.framework/Support/syncdefaultsd',
 '/System/Library/PrivateFrameworks/AppSSO.framework/Support/AppSSOAgent.app/Contents/MacOS/AppSSOAgent',
 '/System/Library/Frameworks/ApplicationServices.framework/Versions/A/Frameworks/HIServices.framework/Versions/A/XPCServices/com.apple.hiservices-xpcservice.xpc/Contents/MacOS/com.apple.hiservices-xpcservice',
 '/usr/sbin/cfprefsd', '/usr/libexec/containermanagerd', '/usr/libexec/mdmclient',
 '/usr/libexec/feedbackd', '/usr/libexec/assessmentagent', '/usr/libexec/secd',
 '/usr/libexec/pkd', '/usr/libexec/knowledge-agent',
])

def platform_jobs():
    jobs = {}
    for domain in ['gui/501', 'user/501']:
        raw = common.run(['/bin/launchctl', 'print', domain])
        for line in raw.decode().splitlines():
            match = re.fullmatch(r'\s*(\d+)\s+(?:\([^\r\n]+\)|-?\d+|-)\s+(com\.apple\.[A-Za-z0-9_.-]+)\s*', line)
            if match:
                jobs.setdefault(int(match[1]), []).append((domain, match[2]))
    return jobs

def platform_job(pid, executable, jobs):
    # A label alone grants nothing: require the live native PID, its root-owned
    # read-only Apple LaunchAgent file and that file's exact executable.
    for domain, label in jobs.get(pid, []):
        need(time.monotonic() < DEADLINE, 'Bounded native inspection expired')
        raw = common.run(['/bin/launchctl', 'print', domain + '/' + label])
        fields = lambda key: re.findall(r'^\t' + key + r' = ([^\r\n]+)$', raw.decode(), re.M)
        paths, programs, pids = fields('path'), fields('program'), fields('pid')
        if len(paths) != 1 or len(programs) != 1 or pids != [str(pid)]:
            continue
        file = paths[0]
        if not re.fullmatch(r'/System/Library/LaunchAgents/com\.apple\.[A-Za-z0-9_.-]+\.plist', file):
            continue
        need(os.statvfs(file).f_flag & os.ST_RDONLY, 'Read-only platform job required')
        saved = common.private(file, 65536, mode_mask=0o022, owner=0)
        value = plistlib.loads(saved)
        arguments = value.get('ProgramArguments')
        program = value.get('Program') or (arguments[0] if isinstance(arguments, list) and arguments else None)
        if value.get('Label') != label or not isinstance(program, str) or os.path.realpath(program) != executable or os.path.realpath(programs[0]) != executable:
            continue
        return dict(domain=domain, label=label, jobFile=file, jobSha256=sha(saved))
    return None

def platform_bundle(executable):
    match = re.fullmatch(r'(/System/(?:Library|Applications)/[^\r\n]+\.(xpc|appex))/Contents/MacOS/([^/]+)', executable)
    if not match:
        return None
    file = match[1] + '/Contents/Info.plist'
    need(os.statvfs(file).f_flag & os.ST_RDONLY, 'Read-only native service bundle required')
    saved = common.private(file, 65536, mode_mask=0o022, owner=0)
    value = plistlib.loads(saved)
    identifier = value.get('CFBundleIdentifier')
    if value.get('CFBundleExecutable') != match[3] or value.get('CFBundlePackageType') != 'XPC!' or not isinstance(identifier, str) or not identifier.startswith('com.apple.'):
        return None
    if not isinstance(value.get('XPCService'), dict) and not isinstance(value.get('NSExtension'), dict):
        return None
    return dict(bundleFile=file, bundleSha256=sha(saved), executable=executable)

def census(attempt=0):
    boot = common.run(['/usr/sbin/sysctl', '-n', 'kern.boottime'], maximum=4096)
    need(re.match(rb'\{ sec = ' + str(BOOT).encode() + rb', usec = \d+ \}', boot), 'Original guest boot changed')
    raw = common.run(['/bin/ps', '-axo', 'pid=,ppid=,pgid=,uid='])
    rows = {}
    for line in raw.decode().splitlines():
        parts = line.split()
        need(len(parts) == 4 and all(re.fullmatch(r'-?\d+', p) for p in parts), 'Complete native process inventory required')
        pid, parent, group, uid = map(int, parts)
        need(pid > 0 and pid not in rows, 'Unambiguous native process inventory required')
        rows[pid] = dict(pid=pid, ppid=parent, pgid=group, uid=uid)
    need(0 < len(rows) < 8192 and not any(r['pgid'] == 34737 or r['pid'] == 31289 for r in rows.values()), 'Original failed process group still present')
    lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    lib.proc_pidpath.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    lib.proc_pidpath.restype = ctypes.c_int
    occurrences = {}
    for pid, row in rows.items():
        need(time.monotonic() < DEADLINE, 'Bounded native inspection expired')
        if row['uid'] != 501:
            continue
        try:
            value = native.occurrence(pid)
        except ValueError:
            # A vanished sampled process is closed; permission/ambiguous reads
            # are not an absence proof.
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                continue
            need(False, 'Native occurrence unavailable')
        need(all(value[k] == row[k] for k in ['pid', 'ppid', 'pgid', 'uid']), 'Native occurrence changed')
        occurrences[pid] = value
    need(os.getpid() in occurrences, 'Original native inspector required')
    need(len(occurrences) <= 512, 'Bounded original-user inventory required')
    inspection_ancestors = set()
    current = os.getpid()
    while current in occurrences:
        need(current not in inspection_ancestors, 'Native inspector ancestry cycle')
        inspection_ancestors.add(current)
        current = occurrences[current]['ppid']
    jobs = platform_jobs()
    qualified, unknown = {}, []
    for pid, value in occurrences.items():
        need(time.monotonic() < DEADLINE, 'Bounded native inspection expired')
        current, visited = pid, set()
        while current in occurrences:
            need(current not in visited, 'Native process ancestry cycle')
            visited.add(current)
            item = occurrences[current]
            if int(item['startSeconds']) < CUTOFF or current in inspection_ancestors:
                qualified[pid] = dict(role='prior-native-ancestor' if current not in inspection_ancestors else 'exact-inspector', anchor=item)
                break
            if item['ppid'] == 1:
                path = ctypes.create_string_buffer(4096)
                count = lib.proc_pidpath(current, path, len(path))
                need(0 < count < len(path), 'Native orphan executable unavailable')
                executable = os.fsdecode(path.value)
                proof = None if executable in PLATFORM else platform_job(current, executable, jobs) or platform_bundle(executable)
                if executable not in PLATFORM and proof is None:
                    diagnostic = __import__('subprocess').run(['/bin/ps', '-p', str(current), '-o', 'command='], capture_output=True, timeout=3)
                    need(len(diagnostic.stdout) <= 65536, 'Bounded unknown process metadata required')
                    paths = re.findall(rb'/Users/admin/[^\s]*(?:\.cjs|\.js|\.py|/source)', diagnostic.stdout)
                    unknown.append(dict(pid=current, executable=executable, sourcePaths=[os.fsdecode(p) for p in paths[:5]]))
                    qualified[pid] = dict(role='unqualified')
                    break
                s = os.stat(executable)
                need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022
                     and os.statvfs(executable).f_flag & os.ST_RDONLY, 'Read-only platform executable required')
                need(native.occurrence(current) == item, 'Platform process occurrence changed')
                qualified[pid] = dict(role='read-only-platform-service', anchor=item, executable=executable, job=proof)
                break
            current = item['ppid']
        need(pid in qualified, 'Post-command native ancestry remains unknown')
    if unknown and attempt == 0:
        vanished = set()
        for entry in unknown:
            try:
                os.kill(entry['pid'], 0)
            except ProcessLookupError:
                vanished.add(entry['pid'])
        if vanished == {entry['pid'] for entry in unknown}:
            # Reinspect the entire current inventory, including possible new
            # children. A vanished root alone never qualifies its descendants.
            return census(1)
    need(not unknown, 'Unqualified post-command orphans preserved: ' + json.dumps(unknown[:16]))
    scope = str(Path(STATE_FILE).parent / 'source')
    check = __import__('subprocess').run(['/usr/bin/pgrep', '-f', scope], capture_output=True, timeout=6)
    need(check.returncode == 1 and not check.stdout and not check.stderr, 'Failed source still has a native process reference')
    return dict(bootSeconds=BOOT, snapshotSha256=sha(raw), processes=occurrences, qualifications=qualified)

def binding(database):
    row = database.execute('SELECT * FROM attempts WHERE id=?', (ATTEMPT,)).fetchone()
    need(row is not None, 'Original held attempt missing')
    row = dict(row)
    owner = database.execute("SELECT * FROM owners WHERE owner='desktop-app'").fetchone()
    need(owner is not None and owner['active_id'] == ATTEMPT, 'Original held owner changed')
    need(row['owner'] == 'desktop-app' and row['status'] == 'held' and row['source_commit'] == SOURCE
         and row['requested_source'] == SOURCE and row['worker_pid'] == 31289
         and row['worker_birth'] == 'Thu Oct 22 03:49:06 2026' and row['exit_code'] == 1
         and row['exit_signal'] is None and row['coordinator_pid'] == 31191
         and row['coordinator_birth'] == 'Thu Oct 22 03:49:02 2026', 'Original capacity-stop outcome changed')
    state_bytes = private(STATE_FILE)
    need(sha(state_bytes) == STATE_SHA, 'Exact original failed state changed')
    state = json.loads(state_bytes)
    need(state['sha'] == SOURCE and state['phase'] == 'attention' and state['stage'] == 'build'
         and state['failureCommandClosed'] is False and state['completedStages'] == []
         and state['failedAt'] == '2026-10-22T10:59:23.770Z'
         and state['error'] == 'Forced package group 34737 shutdown requires detached-descendant inspection before retry', 'Original capacity stop required')
    config_bytes = private(common.CONFIG)
    config = json.loads(config_bytes)
    need(config.get('stateDirectory') == STATE and config.get('branch') == 'master'
         and config.get('report', {}).get('key') == 'package-cd:agle', 'Original configuration required')
    events = [dict(r) for r in database.execute('SELECT * FROM events WHERE attempt_id=? ORDER BY id', (ATTEMPT,))]
    need(sum(r['kind'] == 'workflow-held' for r in events) == 1
         and not any(r['kind'].startswith('worker-native-reconciled:') for r in events), 'Original held events changed')
    return dict(attempt=row, owner=dict(owner), events=events, configSha256=sha(config_bytes), stateSha256=STATE_SHA, stateBase64=base64.b64encode(state_bytes).decode())

def main():
    args = sys.argv[1:]
    need(args == ['--inspect'] or len(args) == 2 and args[0] == '--apply' and os.path.isabs(args[1]), 'Use --inspect | --apply <private-plan>')
    plan = json.loads(private(args[1], 16384)) if args[0] == '--apply' else None
    if plan is not None:
        need(set(plan) == {'kind', 'bindingSha256', 'inspectedAt'} and plan['kind'] == 'aglit-agle-capacity-stop-plan-v1', 'Exact inspected plan required')
        inspected = datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z', '+00:00')).timestamp()
        need(0 <= time.time() - inspected <= 180, 'Fresh inspected plan required')
        for name in [Path(__file__).name, 'reconcile-agle-package-build-holds.py', 'package-output-native-occurrence.py']:
            committed = common.run(['git', '--no-optional-locks', '-C', str(HERE.parents[1]), 'show', 'HEAD:scripts/deploy/' + name])
            need(committed == (HERE / name).read_bytes(), 'Committed recovery implementation required')
    common.identity()
    leases, database = [], None
    try:
        for owner in common.OWNERS:
            leases.append(common.locked_database(DISPATCH + '/' + owner + '-lease.sqlite', 'BEGIN EXCLUSIVE'))
        database = common.locked_database(DISPATCH + '/journal.sqlite', 'BEGIN IMMEDIATE')
        original = binding(database)
        guest, host = census(), common.host_closed()
        need(binding(database) == original, 'Original bindings changed during native inspection')
        now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        current = dict(kind='aglit-agle-capacity-stop-plan-v1', bindingSha256=sha(encoded(original)), inspectedAt=now)
        if plan is None:
            print(json.dumps(current))
            return
        need(plan['bindingSha256'] == current['bindingSha256'] and time.time() - inspected <= 180, 'Exact fresh inspection required')
        root = DISPATCH + '/reconciliations'
        common.directory(root)
        archive = dict(kind='aglit-agle-native-command-original-v1', **original, nativeCensus=guest)
        archived = encoded(archive)
        common.exclusive_or_same(root + '/' + ATTEMPT + '-native-command-original-v1.json', archived)
        receipt = dict(kind='aglit-agle-native-command-closure-v1', deviceId=common.DEVICE,
                       targetId='desktop-mac', owner='desktop-app', sourceCommit=SOURCE,
                       dispatchAttemptId=ATTEMPT, workerPid=31289, workerBirth='Thu Oct 22 03:49:06 2026',
                       workerExitCode=1, workerExitSignal=None, stateSha256=STATE_SHA,
                       failedAt='2026-10-22T10:59:23.770Z', originalArchiveSha256=sha(archived),
                       configSha256=original['configSha256'], guestCensusSha256=sha(encoded(guest)),
                       guestBootSeconds=BOOT, hostMonitorCensusSha256=host, inspectedAt=now,
                       toolSourceSha256=sha(Path(__file__).read_bytes()))
        receipt_bytes = encoded(receipt)
        common.exclusive_or_same(root + '/' + ATTEMPT + '-native-command-closure-v1.json', receipt_bytes)
        census()
        common.host_closed()
        need(binding(database) == original and time.monotonic() < DEADLINE, 'Original bindings changed or inspection expired before commit')
        need(database.execute("UPDATE attempts SET status='closed' WHERE id=? AND status='held'", (ATTEMPT,)).rowcount == 1, 'Held attempt changed')
        need(database.execute("UPDATE owners SET active_id=NULL WHERE owner='desktop-app' AND active_id=?", (ATTEMPT,)).rowcount == 1, 'Held owner changed')
        database.execute('INSERT INTO events (owner,attempt_id,kind,source_commit,at) VALUES (?,?,?,?,?)', ('desktop-app', ATTEMPT, 'worker-native-reconciled:' + sha(receipt_bytes), SOURCE, now))
        database.commit()
        print(json.dumps(dict(reconciled=True, originalFailedStatePreserved=True, commandsStarted=False)))
    finally:
        if database is not None:
            database.close()
        for lease in reversed(leases):
            lease.close()

if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps(dict(reconciled=False, error=str(error) if isinstance(error, RuntimeError) else type(error).__name__)), file=sys.stderr)
        sys.exit(1)
