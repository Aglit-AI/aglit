#!/usr/bin/python3 -I
"""Inspect/settle only the October 28 original Agle Mac Store lost-exit hold.

No build, retry, upload, cleanup, process signal or invented exit status.
The original unknown outcome and partial build remain archived and retained.
"""
import argparse
import datetime
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import sys
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def load(name, leaf):
    spec = importlib.util.spec_from_file_location(name, HERE / leaf)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


common = load('store_recovery_private', 'reconcile-agle-package-build-holds.py')
native = load('store_recovery_native', 'package-output-native-custody.py')
need, private, sha = common.need, common.private, common.sha
STATE = Path(common.STATE)
TARGET = STATE / 'host-mac-store.json'
SOURCE = 'ba6474bbf3decda77243c7d5d74c6d54e02e6c3b'
ATTEMPT = '45bbdd1b-abd2-42c9-bcf3-f777710696bc'
RUN = 'c2430cf6-687e-461a-b396-74f27a0384c7'
COMMAND = 'b4273da8-7cdf-413e-a367-629ea4e552e1'
SOURCE_ROOT = Path('/Users/admin/Projects/aglit-task-worktrees/agle-final-c40-output-retention-20261026')
WORK = SOURCE_ROOT / '.deploy-state/mac-app-store/5.0.84-4'
STATE_SHA = '8f69d88f7c542681f79ffe664daca1e8ee9aeb0fd84a0cc36ceadd1a17979fcc'
CONFIG_SHA = 'e7b814a08870c2554f54d32dda3c348fe62fc0f070e9177f5bca2605cadaba79'
INPUT_SHA = '13bc25a5f2741eef8fc86232d5ae6c3f04ab01ce795448c57062b6a199953edb'
TOOLING = [Path(__file__).name, 'agle-mac-store-enospc-plan.schema.json',
           'reconcile-agle-package-build-holds.py', 'package-output-native-custody.py']


def encoded(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def source(repository=ROOT, revision='HEAD'):
    commit = common.run(['/usr/bin/git', '-C', str(repository), 'rev-parse', revision]).decode().strip()
    need(re.fullmatch('[a-f0-9]{40}', commit), 'Committed recovery tooling required')
    for leaf in TOOLING:
        blob = common.run(['/usr/bin/git', '-C', str(repository), 'show', commit + ':scripts/deploy/' + leaf])
        need(blob == (HERE / leaf).read_bytes(), 'Recovery tooling differs from committed source')
    return commit


def identity():
    common.identity()
    raw = common.run(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], maximum=65536)
    need(re.findall(rb'"IOPlatformUUID"\s*=\s*"([A-F0-9-]+)"', raw) ==
         [b'A3563E4D-769F-501D-AE02-EB1E49615E00'], 'Original Agle guest required')


def binding(db):
    state_raw, config_raw = private(str(TARGET)), private(common.CONFIG)
    need(sha(state_raw) == STATE_SHA and sha(config_raw) == CONFIG_SHA, 'Original lost-write controls changed')
    state, config = json.loads(state_raw), json.loads(config_raw)
    need(config['stateDirectory'] == str(STATE) and config['branch'] == 'master' and
         config['report']['key'] == 'package-cd:agle', 'Original package configuration required')
    targets = [t for t in config['targets'] if t['id'] == 'host-mac-store']
    need(len(targets) == 1 and targets[0]['directory'] == str(SOURCE_ROOT) and
         targets[0]['package'] == 'packages/host-app' and targets[0]['platform'] == 'darwin',
         'Original Store target required')
    owner = dict(db.execute("SELECT * FROM owners WHERE owner='host-app'").fetchone())
    attempt = dict(db.execute('SELECT * FROM attempts WHERE id=?', (ATTEMPT,)).fetchone())
    need(owner['active_id'] == ATTEMPT and attempt['owner'] == 'host-app' and
         attempt['status'] == 'interrupted' and attempt['source_commit'] == SOURCE and
         attempt['requested_source'] == SOURCE and attempt['worker_pid'] == 1487 and
         attempt['worker_birth'] == 'Wed Oct 28 08:01:38 2026' and
         attempt['coordinator_pid'] == 1401 and
         attempt['coordinator_birth'] == 'Wed Oct 28 08:01:37 2026' and
         attempt['exit_code'] is None and attempt['exit_signal'] is None,
         'Exact interrupted unknown-exit dispatch required')
    events = [dict(r) for r in db.execute('SELECT * FROM events WHERE attempt_id=? ORDER BY id', (ATTEMPT,))]
    need(sum(e['kind'] == 'worker-interrupted' for e in events) == 1 and
         any(e['kind'] == 'target-source-admitted:host-mac-store' and e['source_commit'] == SOURCE for e in events) and
         not any(e['kind'].startswith('worker-native-reconciled:') for e in events), 'Original interruption events changed')
    execution = state['execution']
    command = execution['attempts'][-1]
    need(state['id'] == 'host-mac-store' and state['sha'] == SOURCE and state['phase'] == 'building' and
         state['stage'] == 'build' and state['failureCommandClosed'] is False and state['completedStages'] == [] and
         execution['run']['id'] == RUN and execution['run']['status'] == 'running' and
         command['id'] == COMMAND and command['stepId'] == 'build' and command['status'] == 'running' and
         command['exitCode'] is None and command['signal'] is None and command['completedAt'] is None,
         'Exact lost command completion required')
    need(common.run(['/usr/bin/git', '-C', str(SOURCE_ROOT), 'rev-parse', 'HEAD']).decode().strip() == SOURCE and
         not common.run(['/usr/bin/git', '-C', str(SOURCE_ROOT), 'status', '--porcelain', '--untracked-files=no']).strip(),
         'Original source changed')
    inputs_raw = private(targets[0]['nativeBuildInput'])
    need(sha(inputs_raw) == INPUT_SHA, 'Original build-four input selector changed')
    inputs = json.loads(inputs_raw)
    descriptor_raw = private(inputs['macAppStore']['path'])
    need(sha(descriptor_raw) == inputs['macAppStore']['sha256'], 'Original build-four descriptor changed')
    descriptor = json.loads(descriptor_raw)
    need(descriptor['marketingVersion'] == '5.0.84' and descriptor['buildNumber'] == '4', 'Original build-four identity changed')
    common.directory(str(WORK))
    need(sorted(os.listdir(WORK)) == ['build-intent.json', 'native-build.log', 'runtime'] and
         sorted(os.listdir(WORK / 'runtime')) == ['vendor-image-catalog.swift'],
         'Unknown native output or possible publication protected')
    intent_raw = private(str(WORK / 'build-intent.json'))
    intent = json.loads(intent_raw)
    need(intent['source'] == SOURCE and intent['descriptorSha256'] == sha(descriptor_raw) and
         intent['nativeBuildInputSha256'] == INPUT_SHA and (WORK / 'native-build.log').stat().st_size == 0,
         'Original pre-package failure changed')
    controls = {'stateSha256': STATE_SHA, 'configSha256': CONFIG_SHA, 'inputSha256': INPUT_SHA,
                'descriptorSha256': sha(descriptor_raw), 'intentSha256': sha(intent_raw),
                'catalogSha256': sha(private(str(WORK / 'runtime/vendor-image-catalog.swift')))}
    return {'controls': controls, 'owner': owner, 'attempt': attempt, 'events': events}, state_raw, config_raw


def inspect_native():
    identity()
    native.DEADLINE = time.monotonic() + 90
    raw = common.run(['/bin/ps', '-axo', 'pid=,ppid=,pgid='], maximum=8 * 1024 ** 2)
    rows = [list(map(int, line.split())) for line in raw.decode().splitlines()]
    need(rows and all(len(r) == 3 for r in rows) and
         not any(pid in (1401, 1487) or ppid in (1401, 1487) for pid, ppid, pgid in rows),
         'Original coordinator/worker or direct descendants remain')
    # The imported collector checks all-user arguments, cwd, open and mapped files.
    # No inspector/ancestor exception is needed: tooling lives outside this source.
    native.native_closed([str(SOURCE_ROOT), str(WORK)])
    return {'processSha256': sha(raw), 'sourceAndOutputReferencesAbsent': True,
            'historicalExitKnown': False, 'publicationSucceeded': False}


def validate_plan(value):
    schema = json.loads((HERE / 'agle-mac-store-enospc-plan.schema.json').read_bytes())
    need(isinstance(value, dict) and set(value) == set(schema['required']) and
         value['kind'] == schema['properties']['kind']['const'] and
         re.fullmatch(schema['properties']['bindingSha256']['pattern'], value['bindingSha256']), 'Closed inspection plan required')
    at = datetime.datetime.fromisoformat(value['inspectedAt'].replace('Z', '+00:00'))
    need(at.tzinfo is not None and at.isoformat(timespec='milliseconds').replace('+00:00', 'Z') == value['inspectedAt'],
         'Canonical inspection time required')
    return value


def main():
    need(sys.flags.isolated and not sys.flags.optimize, 'Use isolated native Python')
    p = argparse.ArgumentParser(allow_abbrev=False)
    mode = p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--inspect'); mode.add_argument('--apply')
    p.add_argument('--tooling-repository'); p.add_argument('--tooling-revision')
    a = p.parse_args()
    file = a.inspect or a.apply
    need(os.path.isabs(file) and os.path.realpath(file) == file, 'Canonical private plan path required')
    repository, revision = ROOT, 'HEAD'
    if a.tooling_repository is not None or a.tooling_revision is not None:
        need(a.tooling_repository == '/Users/admin/Projects/aglit-ai' and
             os.path.realpath(a.tooling_repository) == a.tooling_repository and
             re.fullmatch('[a-f0-9]{40}', a.tooling_revision or ''), 'Original Git-bound tooling export required')
        repository, revision = Path(a.tooling_repository), a.tooling_revision
    tooling = source(repository, revision); identity()
    lane = common.locked_database(str(STATE / 'package-dispatch/host-app-lease.sqlite'), 'BEGIN EXCLUSIVE')
    db = None
    try:
        db = common.locked_database(str(STATE / 'package-dispatch/journal.sqlite'), 'BEGIN IMMEDIATE')
        original, state_raw, config_raw = binding(db)
        inspected = inspect_native(); at = now()
        digest = sha(encoded({'toolingSourceCommit': tooling, 'binding': original}))
        need(binding(db)[0] == original and source(repository, revision) == tooling, 'Inspection controls changed')
        if a.inspect:
            plan = validate_plan({'kind': 'aglit-agle-mac-store-enospc-plan-v1', 'bindingSha256': digest, 'inspectedAt': at})
            common.exclusive_or_same(file, encoded(plan))
            print(json.dumps({'inspected': True, 'plan': file, 'bindingSha256': digest, 'commandsStarted': False}))
            return
        plan = validate_plan(json.loads(private(file)))
        age = time.time() - datetime.datetime.fromisoformat(plan['inspectedAt'].replace('Z', '+00:00')).timestamp()
        need(0 <= age <= 180 and plan['bindingSha256'] == digest, 'Fresh unchanged native inspection required')
        evidence = STATE / 'package-dispatch/reconciliations' / (ATTEMPT + '-store-enospc-v1')
        evidence.mkdir(mode=0o700, exist_ok=True); common.directory(str(evidence))
        receipt = {'kind': 'aglit-mac-store-enospc-inspected-closure-v1', 'dispatchAttemptId': ATTEMPT,
                   'sourceCommit': SOURCE, 'bindingSha256': digest, 'nativeInspectionSha256': sha(encoded(inspected)),
                   'toolingSourceCommit': tooling, 'inspectedAt': at, 'historicalExitCode': None,
                   'historicalExitSignal': None, 'publicationSucceeded': False, 'commandsStarted': False}
        state = json.loads(state_raw)
        state.update(phase='attention', failureCommandClosed=True, failedAt=at,
                     error='Mac App Store build interrupted by ENOSPC; native custody inspected')
        state['execution']['attempts'][-1].update(status='unknown', completedAt=at)
        state['execution']['run'].update(status='blocked', completedAt=at)
        replacement = encoded(state)
        for name, data in [('original-state.json', state_raw), ('original-config.json', config_raw),
                           ('binding.json', encoded(original)), ('native-inspection.json', encoded(inspected)),
                           ('inspection.json', encoded(receipt)), ('planned-state.json', replacement)]:
            common.exclusive_or_same(str(evidence / name), data)
        # Intent precedes both mutations. Any partial failure remains held, with
        # original/planned bytes retained; this utility refuses an automatic replay.
        need(binding(db)[0] == original, 'Original controls changed before settlement')
        temporary = TARGET.with_name(TARGET.name + '.' + ATTEMPT + '.tmp')
        common.exclusive_or_same(str(temporary), replacement)
        need(private(str(TARGET)) == state_raw, 'Original state changed before replacement')
        os.replace(temporary, TARGET)
        fd = os.open(TARGET.parent, os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)
        need(db.execute("UPDATE attempts SET status='closed',finished_at=? WHERE id=? AND status='interrupted' AND exit_code IS NULL AND exit_signal IS NULL", (at, ATTEMPT)).rowcount == 1, 'Interrupted dispatch changed')
        need(db.execute("UPDATE owners SET active_id=NULL WHERE owner='host-app' AND active_id=?", (ATTEMPT,)).rowcount == 1, 'Original active owner changed')
        db.execute('INSERT INTO events(owner,attempt_id,kind,source_commit,at)VALUES(?,?,?,?,?)',
                   ('host-app', ATTEMPT, 'worker-native-reconciled:' + sha(encoded(receipt)), SOURCE, at))
        db.commit()
        need(private(str(TARGET)) == replacement, 'Native closure state readback failed')
        common.exclusive_or_same(str(evidence / 'complete.json'), encoded({'kind': 'aglit-mac-store-enospc-closure-complete-v1',
                                 'inspectionSha256': sha(encoded(receipt)), 'stateSha256': sha(replacement), 'completedAt': now()}))
        print(json.dumps({'reconciled': True, 'evidence': str(evidence), 'historicalExitCode': None,
                          'publicationSucceeded': False, 'commandsStarted': False, 'partialBuildPreserved': True}))
    finally:
        if db is not None: db.close()
        lane.close()


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, native.stop); signal.signal(signal.SIGINT, native.stop)
    try: main()
    except Exception:
        print(json.dumps({'reconciled': False, 'reason': 'original-store-enospc-binding-or-native-custody-unavailable',
                          'commandsStarted': False}), file=sys.stderr)
        sys.exit(1)
