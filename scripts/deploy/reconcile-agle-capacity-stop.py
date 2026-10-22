#!/usr/bin/python3 -I
"""Inspect/reconcile the one original Agle a1d Desktop capacity-stop hold.

Never starts a command, signals a process, retries, installs or collects output.
"""
import sys
if not sys.flags.isolated or sys.flags.optimize:
    raise SystemExit('Use /usr/bin/python3 -I -B without optimization')
import base64
import datetime
import importlib.util
import json
import os
from pathlib import Path
import re
import time

HERE = Path(__file__).resolve().parent
def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

common = load('original_recovery', 'reconcile-agle-package-build-holds.py')
need, private, sha, encoded = common.need, common.private, common.sha, common.encoded
STATE, DISPATCH = common.STATE, common.DISPATCH
SOURCE = 'a1d01d4b4ed9bdb3d8ae71ccb4e8b9fdca77d1f1'
ATTEMPT = 'd494af4a-89e9-4f00-ad35-ef3e3f73d11b'
STATE_FILE = STATE + '/build-attempts/desktop-mac/12eb78bd-f8b1-4827-a8bf-18a1a85b2352/state.json'
STATE_SHA = 'dd15dfefdd08819311effe43e5ab5f1faf952f0e07ecb2517801a6884208a7aa'
BOOT = 1792668933
DEADLINE = time.monotonic() + 75

def census():
    raw = common.run(['/usr/sbin/sysctl', '-n', 'kern.boottime'], maximum=4096)
    match = re.fullmatch(rb'\{ sec = (\d+), usec = (\d+) \}.*\n?', raw)
    need(match and int(match[1]) == BOOT, 'Exact original guest recovery boot required')
    failed = datetime.datetime.fromisoformat('2026-10-22T10:59:23.770+00:00').timestamp()
    need(BOOT > failed, 'Recovery boot must follow the original command outcome')
    return dict(bootSeconds=BOOT, kernelObservationSha256=sha(raw))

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
        for name in [Path(__file__).name, 'reconcile-agle-package-build-holds.py']:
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
