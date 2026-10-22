#!/usr/bin/python3 -I
"""Rebind the three original retained input snapshots to their same APFS UUID.

No command, state, request, status, gate, queue or artifact is replaced. The
original rows remain in the immutable audit and the build journal event stream.
"""
import sys
if not sys.flags.isolated or sys.flags.optimize:
    raise SystemExit('Use /usr/bin/python3 -I -B without optimization')
import datetime
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import time

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('original_build_recovery', HERE / 'reconcile-agle-package-build-holds.py')
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)
need, private, sha, encoded = common.need, common.private, common.sha, common.encoded
STATE, DISPATCH, CONFIG = common.STATE, common.DISPATCH, common.CONFIG
REQUESTS = {
    'public-api': 'b42e8684-67e0-44b1-83c5-28da0a11ba77',
    'desktop-mac': '62023726-dd36-4211-80e5-a8750848ed31',
    'web-app': 'c3211cb9-4d91-43dc-865b-0f8fbf50b5a2',
}
CAPSULE = '/Users/admin/.aglit-ai/release-artifacts/.package-operations-desktop-app/1181acc7-3122-4d41-9ed7-f93f14228960'
PAYLOAD = '/Users/admin/.aglit-ai/purgeable-artifacts/native-packages/github-build-1181acc7-3122-4d41-9ed7-f93f14228960'
VOLUME = '66eb31c4-197c-43a2-b833-c52052884e9c'
HARDWARE = '189CC2C9-A6A2-5CFA-9C9F-BE253C611F74'
NODE = '/Users/admin/.hermes/node/bin/node'
ROOT = HERE.parents[1]


def lock_runner():
    # The original coordinator creates this empty OS lock with mode 0644.
    # It contains no records; do not chmod it or relax private journal custody.
    file = STATE + '/runner-lock.sqlite'
    before = os.lstat(file)
    need(stat.S_ISREG(before.st_mode) and before.st_uid == 501 and before.st_nlink == 1
         and stat.S_IMODE(before.st_mode) == 0o644 and before.st_size == 0
         and os.path.realpath(file) == file, 'Original empty runner lock required')
    connection = sqlite3.connect('file:' + file + '?mode=rw', uri=True, timeout=0)
    try:
        connection.execute('BEGIN EXCLUSIVE')
        need(common.stamp(before) == common.stamp(os.lstat(file)), 'Original runner lock changed')
        return connection
    except Exception:
        connection.close()
        raise


def reviewed():
    files = ['scripts/deploy/' + Path(__file__).name,
             'scripts/deploy/reconcile-agle-package-build-holds.py',
             'scripts/deploy/agle-retained-volume-rebind.schema.json',
             'scripts/deploy/pipeline-output-volume.py',
             'packages/pipeline-app/scripts/package-cd-build-current.cjs']
    for name in files:
        expected = common.run(['git', '-C', str(ROOT), 'show', 'HEAD:' + name])
        need(expected == (ROOT / name).read_bytes(), 'Reviewed committed recovery source required')
    need(not common.run(['git', '-C', str(ROOT), 'status', '--porcelain', '--untracked-files=normal',
                         '--', 'packages/pipeline-app/scripts', 'packages/pipeline-app/src', 'scripts/deploy']).strip(),
         'Clean committed recovery closure required')


def snapshot(database):
    config_bytes = private(CONFIG, 1024 * 1024)
    config = json.loads(config_bytes)
    need(config['stateDirectory'] == STATE and config['branch'] == 'master', 'Original configuration required')
    allocation_bytes = private(CAPSULE + '/allocation.json')
    owner = json.loads(private(PAYLOAD + '/allocation-owner.json'))
    allocation = json.loads(allocation_bytes)
    need(owner['capsule'] == CAPSULE and owner['allocationSha256'] == sha(allocation_bytes)
         and allocation['id'] == '1181acc7-3122-4d41-9ed7-f93f14228960'
         and allocation['device'] == dict(volumeUuid=VOLUME, hardwareUuid=HARDWARE, uid=501),
         'Original admitted allocation volume proof required')
    volume = json.loads(common.run(['/usr/bin/python3', '-I', '-B', str(HERE / 'pipeline-output-volume.py'), STATE]))
    hardware = common.run(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice']).decode()
    need(volume == dict(version=1, volumeUuid=VOLUME)
         and ('"IOPlatformUUID" = "' + HARDWARE + '"') in hardware, 'Original native volume/hardware required')
    common.host_closed()  # Existing independent host-key pin and original VM disk inode.
    rows = [dict(row) for row in database.execute('SELECT * FROM attempts ORDER BY target_id')]
    need({row['target_id']: row['request_id'] for row in rows} == REQUESTS, 'Original three build selections required')
    targets = {target['id']: target for target in config['targets']}
    result = []
    for row in rows:
        target = targets[row['target_id']]
        original = private(STATE + '/' + target['id'] + '.json', 1024 * 1024)
        need(sha(original) == row['original_digest'], 'Original failed occurrence changed')
        previous = json.loads(row['retained_files'])
        need(isinstance(previous, list) and 1 <= len(previous) <= 8, 'Bounded retained inputs required')
        code = "const fs=require('fs'),m=require(process.argv[1]);process.stdout.write(m.retainedFiles(JSON.parse(fs.readFileSync(0,'utf8'))));"
        current_bytes = common.run([NODE, '-e', code, str(ROOT / 'packages/pipeline-app/scripts/package-cd-build-current.cjs')],
                                   timeout=20, maximum=16384, data=json.dumps(target).encode())
        current = json.loads(current_bytes)
        need(len(previous) == len(current), 'Retained input membership changed')
        for old, new in zip(previous, current):
            if old.get('absent') is True:
                need(old == new, 'Original absent input changed')
                continue
            need(old.get('dev') == 16777227 and new.get('volumeUuid') == VOLUME
                 and set(new) == (set(old) - {'dev'}) | {'volumeUuid'}
                 and {k: v for k, v in old.items() if k != 'dev'} == {k: v for k, v in new.items() if k != 'volumeUuid'},
                 'Retained input changed beyond the original device number')
        result.append(dict(original=row, retainedFiles=current_bytes.decode()))
    return dict(configSha256=sha(config_bytes), allocationSha256=sha(allocation_bytes),
                volumeUuid=VOLUME, hardwareUuid=HARDWARE, currentDevice=os.stat(STATE).st_dev, rows=result)


def main():
    args = sys.argv[1:]
    need(args == ['--inspect'] or len(args) == 2 and args[0] == '--apply' and os.path.isabs(args[1]),
         'Use --inspect or --apply <private fresh plan>')
    schema = json.loads((HERE / 'agle-retained-volume-rebind.schema.json').read_bytes())
    plan = None
    if args[0] == '--apply':
        plan = json.loads(private(args[1], 16384))
        need(isinstance(plan, dict) and set(plan) == set(schema['required'])
             and plan['kind'] == schema['properties']['kind']['const']
             and re.fullmatch(schema['properties']['bindingSha256']['pattern'], plan['bindingSha256'] or ''),
             'Closed recovery plan required')
        inspected = datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z', '+00:00')).timestamp()
        need(0 <= time.time() - inspected <= 180, 'Fresh inspected plan required')
    common.identity()
    reviewed()
    held = []
    database = None
    try:
        held.append(lock_runner())
        for owner in common.OWNERS:
            held.append(common.locked_database(DISPATCH + '/' + owner + '-lease.sqlite', 'BEGIN EXCLUSIVE'))
        dispatch = common.locked_database(DISPATCH + '/journal.sqlite', 'BEGIN EXCLUSIVE')
        held.append(dispatch)
        need(all(row['active_id'] is None for row in dispatch.execute('SELECT active_id FROM owners')),
             'Preserve current package admissions')
        database = common.locked_database(STATE + '/build-current.sqlite', 'BEGIN IMMEDIATE')
        binding = snapshot(database)
        now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        observed = dict(kind=schema['properties']['kind']['const'], bindingSha256=sha(encoded(binding)), inspectedAt=now)
        if plan is None:
            print(json.dumps(observed))
            return
        need(plan['bindingSha256'] == observed['bindingSha256'], 'Original inspected binding changed')
        audit_root = STATE + '/retained-volume-rebindings'
        if not os.path.exists(audit_root):
            os.mkdir(audit_root, 0o700)
        common.directory(audit_root)
        audit = audit_root + '/' + plan['bindingSha256'] + '.json'
        need(not os.path.lexists(audit), 'Existing recovery intent requires observation; do not replay')
        need(snapshot(database) == binding, 'Retained inputs changed before commit')
        common.exclusive_or_same(audit, encoded(dict(kind='aglit-agle-retained-volume-rebinding-v1',
                                                   inspectedAt=now, binding=binding)))
        for item in binding['rows']:
            row = item['original']
            changed = database.execute('UPDATE attempts SET retained_files=? WHERE target_id=? AND request_id=? AND retained_files=?',
                                       (item['retainedFiles'], row['target_id'], row['request_id'], row['retained_files']))
            need(changed.rowcount == 1, 'Original retained row changed')
            event = dict(version=1, kind='retained-volume-rebound-v1', record=row,
                         volumeUuid=VOLUME, auditPath=audit, retainedFilesSha256=sha(item['retainedFiles'].encode()))
            database.execute('INSERT INTO attempt_events (target_id,occurred_at,kind,record_bytes) VALUES (?,?,?,?)',
                             (row['target_id'], now, event['kind'], json.dumps(event, separators=(',', ':'))))
        actual = [dict(row) for row in database.execute('SELECT * FROM attempts ORDER BY target_id')]
        need(actual == [dict(item['original'], retained_files=item['retainedFiles']) for item in binding['rows']],
             'Only retained volume identities may change')
        database.commit()
        common.exclusive_or_same(audit + '.completed', encoded(dict(completedAt=now, rowsSha256=sha(encoded(actual)))))
        print(json.dumps(dict(reconciled=True, auditPath=audit, originalRowsPreserved=True,
                              statusesRequestsGatesAndFailedStatesUnchanged=True)))
    finally:
        if database is not None:
            database.close()
        for connection in reversed(held):
            connection.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps(dict(reconciled=False, error=str(error) if isinstance(error, RuntimeError)
                              else type(error).__name__)), file=sys.stderr)
        sys.exit(1)
