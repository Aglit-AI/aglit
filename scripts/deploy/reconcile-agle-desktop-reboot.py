#!/usr/bin/python3 -I
"""Settle one original guest build interrupted by reboot; never replay it."""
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
import subprocess
import time

ROOT = Path(__file__).resolve().parents[2]
SPEC = json.loads(Path(__file__).with_name('agle-desktop-reboot-case.json').read_bytes())
module = importlib.util.spec_from_file_location('original_agle', Path(__file__).with_name('reconcile-agle-package-build-holds.py'))
common = importlib.util.module_from_spec(module)
module.loader.exec_module(common)
need, sha, encoded = common.need, common.sha, common.encoded
STATE_FILE = common.STATE + '/build-attempts/desktop-mac/' + SPEC['requestId'] + '/state.json'
AUDIT = common.DISPATCH + '/reconciliations/' + SPEC['attemptId'] + '-reboot-v1'


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def git(root, *args):
    return common.run(['/usr/bin/git', '--no-optional-locks', '-C', str(root), *args]).decode().strip()


def source():
    need(git(ROOT, 'status', '--porcelain', '--untracked-files=normal') == '', 'Reviewed clean tool source required')
    head = git(ROOT, 'rev-parse', 'HEAD')
    need(re.fullmatch('[a-f0-9]{40}', head), 'Reviewed tool source required')
    need(git(SPEC['sourceRoot'], 'rev-parse', 'HEAD') == SPEC['source'] and
         git(SPEC['sourceRoot'], 'status', '--porcelain', '--untracked-files=normal') == '' and
         git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir') ==
         git(SPEC['sourceRoot'], 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'Original build source changed')
    return head


def census():
    raw = common.run(['/usr/sbin/sysctl', '-n', 'kern.boottime'], maximum=4096)
    match = re.fullmatch(rb'\{ sec = (\d+), usec = (\d+) \}.*\n?', raw)
    need(match and int(match[1]) == SPEC['boot'], 'Exact original recovery boot required')
    for pid in SPEC['processIds']:
        result = subprocess.run(['/bin/ps', '-p', str(pid), '-o', 'lstart='], capture_output=True, timeout=5)
        need(result.returncode == 1 and not result.stdout and not result.stderr, 'Recorded original guest PID remains live or unknown')
    return dict(bootSeconds=SPEC['boot'], bootSha256=sha(raw), originalProcessesAbsent=True,
                processIds=SPEC['processIds'], guestExecutionOnly=True, hostProcessClosureClaim=False)


def assignment():
    raw = common.private('/Users/admin/.aglit-ai/pipeline/config.json')
    config = json.loads(raw)
    need(sha(raw) == SPEC['pipelineConfigSha256'] and set(config) ==
         {'repo', 'operatorConfigRoot', 'stateDirectory', 'artifactDirectory'} and
         config['repo'] == config['operatorConfigRoot'] == '/Users/admin/Projects/aglit-ai' and
         config['stateDirectory'] == '/Users/admin/.aglit-ai/pipeline', 'Original guest pipeline binding required')
    registry_raw = git(ROOT, 'show', 'HEAD:packages/pipeline-app/data/managed-device-registry.json').encode()
    entries = [row for row in json.loads(registry_raw) if row.get('deviceId') == common.DEVICE]
    need(len(entries) == 1 and entries[0].get('rolloutHostDns') == common.HOST and
         entries[0].get('vmName') == 'dev-base' and entries[0].get('dns') == 'agle.tailnet.ts.net' and
         entries[0].get('deviceIdentity', {}).get('publicKeyFingerprint') == common.RSA_PIN,
         'Authored original physical-host assignment required')
    return dict(kind='aglit-original-guest-assignment-v1', deviceId=common.DEVICE,
                physicalHost=common.HOST, vmName='dev-base', guestDns='agle.tailnet.ts.net',
                enrollmentFingerprint=common.RSA_PIN, registrySha256=sha(registry_raw),
                pipelineConfigSha256=sha(raw), guestExecutionOnly=True, hostProcessClosureClaim=False)


def native_controls():
    capsule = Path(SPEC['capsule'])
    common.directory(str(capsule))
    need(sorted(p.name for p in capsule.iterdir()) ==
         ['allocated.json', 'allocation.json', 'build-logs', 'native-execution', 'operation.json',
          'original-operation.json', 'previous-package-receipt.json'], 'Original operation inventory changed')
    groups = capsule / 'native-execution/groups'
    common.directory(str(groups))
    expected_groups = sorted({Path(name).parts[2] for name in SPEC['controls'] if name.startswith('native-execution/groups/')})
    need(sorted(p.name for p in groups.iterdir()) == expected_groups, 'Recorded native group inventory changed')
    for group in expected_groups:
        common.directory(str(groups / group))
        need(sorted(p.name for p in (groups / group).iterdir()) == ['admission.json', 'group.json'], 'Native group gained an outcome')
    result = {}
    for name, digest in SPEC['controls'].items():
        raw = common.private(str(capsule / name), 131072)
        need(sha(raw) == digest, 'Original native operation control changed')
        result[name] = digest
    selector = common.private(SPEC['sourceRoot'] + '/.deploy-state/desktop-app-package.json', 131072)
    need(sha(selector) == SPEC['selectorSha256'], 'Previous package selector changed')
    operation = json.loads(common.private(str(capsule / 'operation.json')))
    need(operation['resourceJobId'] is None and operation['sourceRoot'] == SPEC['sourceRoot'] and
         operation['state'] == 'building' and operation['previousReceiptSha256'] == SPEC['selectorSha256'],
         'Original local-only unfinished build required')
    return dict(controls=result, selectorSha256=sha(selector), packageSelectionUnchanged=True,
                signingOutcomeKnown=False, publicationSucceeded=False, artifactCollectionAuthorized=False)


def projection(raw):
    value = json.loads(raw)
    need(value.get('id') == SPEC['target'] and value.get('package') == 'packages/desktop-app' and
         value.get('sha') == SPEC['source'] and value.get('phase') == 'building' and
         value.get('stage') == 'build' and value.get('completedStages') == [] and
         value.get('failureCommandClosed') is False and not value.get('failedAt') and
         value['execution']['run']['id'] == SPEC['runId'] and
         len(value['execution']['attempts']) == 1 and
         value['execution']['attempts'][0]['id'] == SPEC['buildAttemptId'] and
         value['execution']['attempts'][0]['exitCode'] is None and
         value['execution']['attempts'][0]['signal'] is None, 'Original interrupted build state differs')
    value.update(phase='attention', error=SPEC['error'], failedAt=SPEC['boundary'])
    return encoded(value)


def load_intent():
    try:
        raw = common.private(AUDIT + '/intent.json', 131072)
    except FileNotFoundError:
        return None
    value = json.loads(raw)
    need(set(value) == {'kind', 'binding', 'originalStateBase64', 'projectedStateBase64'} and
         value['kind'] == 'aglit-original-desktop-reboot-intent-v1', 'Original reboot intent changed')
    original = base64.b64decode(value['originalStateBase64'], validate=True)
    projected = base64.b64decode(value['projectedStateBase64'], validate=True)
    need(sha(original) == SPEC['stateSha256'] and projection(original) == projected, 'Original archived state changed')
    return value


def binding(db):
    config = common.private(common.CONFIG)
    need(sha(config) == SPEC['configSha256'], 'Original package configuration changed')
    row = db.execute('SELECT * FROM attempts WHERE id=?', (SPEC['attemptId'],)).fetchone()
    owner = db.execute('SELECT * FROM owners WHERE owner=?', (SPEC['owner'],)).fetchone()
    need(row is not None and owner is not None, 'Original dispatch unavailable')
    row, owner = dict(row), dict(owner)
    events = [dict(r) for r in db.execute('SELECT * FROM events WHERE attempt_id=? ORDER BY id', (SPEC['attemptId'],))]
    need(row['owner'] == SPEC['owner'] and row['observation_id'] == SPEC['observation'] and
         row['requested_source'] == row['source_commit'] == SPEC['source'] and
         row['created_at'] == SPEC['createdAt'] and row['coordinator_pid'] == SPEC['coordinator'] and
         row['worker_pid'] == SPEC['worker'] and row['coordinator_birth'] == SPEC['coordinatorBirth'] and
         row['worker_birth'] == SPEC['workerBirth'] and row['exit_code'] is None and row['exit_signal'] is None,
         'Original dispatch binding changed')
    intent = load_intent()
    saved = common.private(STATE_FILE)
    original = base64.b64decode(intent['originalStateBase64'], validate=True) if intent else saved
    need(sha(original) == SPEC['stateSha256'], 'Original state bytes changed')
    projected = projection(original)
    need(saved == original or intent is not None and saved == projected, 'Original state projection changed')
    expected = [(66535, 'worker-scheduled', SPEC['createdAt']),
                (66541, 'worker-admitted', '2026-10-26T04:53:12.659Z'),
                (66546, 'target-source-admitted:desktop-mac', '2026-10-26T04:53:17.891Z'),
                (66547, 'source-admitted', '2026-10-26T04:53:17.893Z')]
    need(len(events) in [4, 5], 'Original event inventory changed')
    for i, (identifier, kind, at) in enumerate(expected):
        need(events[i] == dict(id=identifier, owner=SPEC['owner'], attempt_id=SPEC['attemptId'],
                               kind=kind, source_commit=SPEC['source'], at=at), 'Original event sequence changed')
    if row['status'] == 'closed':
        need(intent is not None and saved == projected and row['finished_at'] == SPEC['boundary'] and
             owner['active_id'] is None and len(events) == 5, 'Original closure incomplete')
        receipt = common.private(AUDIT + '/receipt.json', 131072)
        need(events[-1]['kind'] == 'worker-native-reconciled:' + sha(receipt) and
             events[-1]['owner'] == SPEC['owner'] and events[-1]['source_commit'] == SPEC['source'] and
             events[-1]['attempt_id'] == SPEC['attemptId'], 'Original closure event changed')
        need(row == dict(intent['binding']['attempt'], status='closed', finished_at=SPEC['boundary']) and
             owner == dict(intent['binding']['owner'], active_id=None), 'Original journal projection changed')
        return intent['binding'], original, projected, True
    need(row['status'] == 'running' and row['finished_at'] is None and len(events) == 4 and
         owner['active_id'] == SPEC['attemptId'] and owner['observed_id'] == SPEC['observation'] and
         owner['pending_id'] is None, 'Original package owner changed')
    value = dict(attempt=row, owner=owner, events=events, configSha256=sha(config),
                 stateSha256=sha(original), projectedStateSha256=sha(projected),
                 nativeControls=native_controls(), toolSource=source(), assignment=assignment())
    if intent:
        need(value == intent['binding'], 'Original intent binding changed')
    return value, original, projected, False


def main():
    need(len(sys.argv) in [2, 3] and sys.argv[1] in ['--inspect', '--apply'] and
         (len(sys.argv) == 2) == (sys.argv[1] == '--inspect'), 'Use --inspect or --apply /private/plan.json')
    plan = json.loads(common.private(sys.argv[2], 4096)) if len(sys.argv) == 3 else None
    if plan:
        need(set(plan) == {'kind', 'bindingSha256', 'inspectedAt'} and
             plan['kind'] == 'aglit-original-desktop-reboot-plan-v1' and
             0 <= time.time() - datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z', '+00:00')).timestamp() <= 180,
             'Fresh exact inspection plan required')
    common.identity()
    tool, guest, assigned, controls = source(), census(), assignment(), native_controls()
    if plan:
        git(ROOT, 'merge-base', '--is-ancestor', tool, 'origin/master')
    leases, db = [], None
    try:
        for file in [common.STATE + '/controllers/launcher.sqlite', common.STATE + '/runner-lock.sqlite',
                     common.STATE + '/runner-desktop-app-coordinator.sqlite', common.DISPATCH + '/desktop-app-lease.sqlite']:
            leases.append(common.locked_database(file, 'BEGIN EXCLUSIVE'))
        db = common.locked_database(common.DISPATCH + '/journal.sqlite', 'BEGIN IMMEDIATE')
        value, original, projected, closed = binding(db)
        need(value['nativeControls'] == controls, 'Original control snapshot changed')
        need(census() == guest and assignment() == assigned and source() == tool, 'Native inspection changed')
        now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        current = dict(kind='aglit-original-desktop-reboot-plan-v1', bindingSha256=sha(encoded(value)), inspectedAt=now)
        if plan is None:
            print(json.dumps(current))
            return
        need(plan['bindingSha256'] == current['bindingSha256'], 'Original inspection binding changed')
        if not closed:
            common.directory(str(Path(AUDIT).parent))
            try:
                os.mkdir(AUDIT, 0o700)
                sync_directory(str(Path(AUDIT).parent))
            except FileExistsError:
                pass
            common.directory(AUDIT)
            intent = dict(kind='aglit-original-desktop-reboot-intent-v1', binding=value,
                          originalStateBase64=base64.b64encode(original).decode(),
                          projectedStateBase64=base64.b64encode(projected).decode())
            common.exclusive_or_same(AUDIT + '/intent.json', encoded(intent))
            receipt = dict(kind='aglit-original-desktop-reboot-closure-v1', attemptId=SPEC['attemptId'],
                           source=SPEC['source'], owner=SPEC['owner'], target=SPEC['target'], boot=SPEC['boot'],
                           stateSha256=SPEC['stateSha256'], projectedStateSha256=sha(projected),
                           intentSha256=sha(encoded(intent)), workerExitCode=None, workerExitSignal=None,
                           guest=guest, assignment=assigned, inspectedAt=now)
            try:
                previous = common.private(AUDIT + '/receipt.json', 131072)
                need({k:v for k,v in json.loads(previous).items() if k != 'inspectedAt'} ==
                     {k:v for k,v in receipt.items() if k != 'inspectedAt'}, 'Original receipt changed')
                receipt_bytes = previous
            except FileNotFoundError:
                receipt_bytes = encoded(receipt)
                common.exclusive_or_same(AUDIT + '/receipt.json', receipt_bytes)
            need(binding(db)[0] == value and census() == guest and assignment() == assigned and
                 native_controls() == value['nativeControls'], 'Original native binding changed before commit')
            if common.private(STATE_FILE) == original:
                temporary = STATE_FILE + '.' + SPEC['attemptId'] + '.reboot-tmp'
                common.exclusive_or_same(temporary, projected)
                os.replace(temporary, STATE_FILE)
                sync_directory(str(Path(STATE_FILE).parent))
            need(common.private(STATE_FILE) == projected, 'Attention projection unavailable')
            need(db.execute("UPDATE attempts SET status='closed',finished_at=? WHERE id=? AND status='running' AND exit_code IS NULL AND exit_signal IS NULL AND finished_at IS NULL",
                            (SPEC['boundary'], SPEC['attemptId'])).rowcount == 1, 'Original attempt changed')
            need(db.execute('UPDATE owners SET active_id=NULL WHERE owner=? AND active_id=?',
                            (SPEC['owner'], SPEC['attemptId'])).rowcount == 1, 'Original owner changed')
            db.execute('INSERT INTO events(owner,attempt_id,kind,source_commit,at) VALUES(?,?,?,?,?)',
                       (SPEC['owner'], SPEC['attemptId'], 'worker-native-reconciled:' + sha(receipt_bytes), SPEC['source'], now))
            db.commit()
        common.exclusive_or_same(AUDIT + '/complete.json', encoded(dict(kind='aglit-original-desktop-reboot-complete-v1',
                                 receiptSha256=sha(common.private(AUDIT + '/receipt.json', 131072)), projectedStateSha256=sha(projected))))
        print(json.dumps(dict(reconciled=True, workerExitCode=None, workerExitSignal=None,
                              commandsStarted=False, publicationSucceeded=False, artifactCollectionAuthorized=False)))
    finally:
        if db is not None:
            db.close()
        for lease in reversed(leases):
            lease.close()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Original desktop reboot reconciliation unavailable; custody preserved', file=sys.stderr)
        sys.exit(1)
