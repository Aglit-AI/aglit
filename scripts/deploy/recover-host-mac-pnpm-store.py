#!/usr/bin/env python3
"""Release one abandoned Host Mac Store pnpm lock after native closure proof."""
import argparse
import datetime
import hashlib
import importlib.util
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys
import uuid

sys.dont_write_bytecode = True


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def absent(pid):
    check(type(pid) is int and pid > 1, 'Invalid original owner PID')
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return
    raise RuntimeError('Original or reused owner PID remains live')


def milliseconds(instant):
    if type(instant) is int:
        return instant
    check(isinstance(instant, str), 'Original timestamp required')
    return datetime.datetime.fromisoformat(instant.replace('Z', '+00:00')).timestamp() * 1000


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('receipt_id', type=uuid.UUID)
    parser.add_argument('build', help='Exact held marketing version and build number')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    check(sys.platform == 'darwin' and platform.machine() == 'arm64' and
          os.getuid() == os.geteuid() != 0, 'Original native runner account required')
    check(re.fullmatch(r'\d+\.\d+\.\d+-[1-9]\d*', args.build), 'Exact held Store build required')
    home = Path.home().resolve()
    pipelines = home / '.aglit-ai/pipelines'
    state = home / 'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines'
    external = state / 'external'
    receipt_id = str(args.receipt_id)
    receipt_file = external / 'receipts' / (receipt_id + '.json')
    # Select only the fixed, source-owned Host lane before importing reviewed tooling.
    import json
    receipt = json.loads(receipt_file.read_bytes())
    attempt = Path(receipt['attemptDirectory'])
    check(attempt.parent == external / 'commands' / receipt_id and str(uuid.UUID(attempt.name)) == attempt.name,
          'Original external attempt directory required')
    launch_file = attempt / 'launch.json'
    launch = json.loads(launch_file.read_bytes())
    root = Path(launch['buildDirectory'])
    check(root.is_relative_to(pipelines / 'host-app') and root.resolve() == root and
          root.parent.name == 'reusable-v1' and root.parents[3].name == 'mac-store' and
          root.name == 'source' and Path(launch['cwd']) == root / 'packages/host-app',
          'Exact registered Mac Store source lane required')
    source = launch['sourceCommit']
    check(re.fullmatch(r'[a-f0-9]{40}', source), 'Original source commit required')
    relative = 'scripts/deploy/package-output-native-custody.py'
    helper = root / relative
    git = ['/usr/bin/git', '--no-optional-locks', '-C', str(root), 'show', source + ':' + relative]
    frozen = subprocess.check_output(git, timeout=10, env={**os.environ, 'GIT_NO_LAZY_FETCH': '1',
                                                         'GIT_NO_REPLACE_OBJECTS': '1'})
    check(helper.resolve() == helper and helper.read_bytes() == frozen,
          'Reviewed original native custody helper changed')
    spec = importlib.util.spec_from_file_location('host_mac_store_custody', helper)
    core = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(core)

    def record(file):
        return core.held_record(file, 4 * 1024**2)

    terminal_file = attempt / 'receipt.json'
    build_dir = root / '.deploy-state/mac-app-store' / args.build
    build_file = build_dir / 'build-intent.json'
    evidence = {p: record(p)[0] for p in (receipt_file, launch_file, terminal_file, build_file)}
    receipt, launch, terminal, build = (core.strict(evidence[p]) for p in evidence)
    check(receipt['id'] == receipt_id and receipt['packagePath'] == 'packages/host-app' and
          receipt['nodeKey'] == 'mac-store/build' and launch['script'] == 'build:mac-app-store' and
          launch['runId'] == receipt['runId'] and launch['sourceCommit'] == receipt['sourceCommit'] == build['source'] == source and
          launch['token'] == terminal['token'] == receipt['token'] and
          all(value['status'] == 'failed' and value['closureConfirmed'] is True and
              value['executionStarted'] is True for value in (receipt, terminal)) and
          terminal['capacityReason'] == 'guest-reserve' and terminal['completedAt'] == receipt['completedAt'],
          'Closed original Host reserve-stop receipt required')
    check(Path(receipt['attemptDirectory']) == attempt and Path(launch['buildDirectory']) == root,
          'Original attempt or source directory changed')
    config_file = pipelines / 'execution.json'
    config_bytes, config = record(config_file)
    check(Path(config['stateDirectory']) == state and
          Path(launch['nativeEnvironment']['AGLIT_PACKAGE_CD_STATE_DIRECTORY']) == state,
          'Original Host native state binding changed')
    node = Path(config['nodeExecutable'])
    check(node.resolve() == node and node.is_file(), 'Canonical original Node required')
    abi = subprocess.check_output([str(node), '-p', 'process.versions.modules'], timeout=10).decode().strip()
    check(re.fullmatch(r'\d{1,6}', abi), 'Original Node ABI unavailable')
    lane = hashlib.sha256(f'host-mac-tools-v2:host-mac:darwin-arm64-node{abi}'.encode()).hexdigest()
    shared = state / 'host-mac-tools' / lane / 'shared'
    lock = shared / '.package-store-lock'
    retained = shared / ('.retained-closed-' + receipt_id + '-package-store-lock')
    lock_file = lock / 'owner.json'
    owner_bytes, owner = record(lock_file)
    check(set(owner) == {'version', 'jobId', 'pid', 'nonce', 'startedAt'} and
          owner['version'] == 1 and owner['jobId'] == 'host-mac:' + source and
          str(uuid.UUID(owner['nonce'])) == owner['nonce'] and
          milliseconds(terminal['startedAt']) <= owner['startedAt'] <= milliseconds(build['createdAt']) <=
          milliseconds(terminal['completedAt']), 'Lock does not match the original held build')

    def idle():
        for file, raw in evidence.items():
            check(record(file)[0] == raw, 'Original receipt or build intent changed')
        check(record(config_file)[0] == config_bytes, 'Native execution configuration changed')
        for file in ('build-complete.json', 'upload-intent.json'):
            check(not (build_dir / file).exists(), 'Held build has advanced')
        absent(owner['pid'])
        absent(terminal['supervisorPid'])
        for ident in record(external / 'index.json')[1]['active']:
            row = record(external / 'receipts' / (ident + '.json'))[1]
            check(row['packagePath'] != 'packages/host-app' and row['nodeKey'] != 'android/build',
                  'Host or Android still owns active work')
        check(sorted(p.name for p in lock.iterdir()) == ['owner.json'] and record(lock_file)[0] == owner_bytes,
              'Original store lock changed')

    idle()
    handles = []
    try:
        for directory in (shared, lock):
            fd = core.open_dir(directory)
            handles.append(fd)
            check(os.fstat(fd).st_uid == os.getuid() and not os.fstat(fd).st_mode & 0o077,
                  'Original owner-private store path required')
        lock_fd = handles[-1]
        owner_fd = os.open(lock_file, os.O_RDONLY | os.O_NOFOLLOW)
        handles.append(owner_fd)
        original = [(os.fstat(fd).st_dev, os.fstat(fd).st_ino) for fd in handles]

        def unchanged():
            for file, fd in zip((shared, lock, lock_file), handles):
                check(core.same_named(fd, file.lstat()), 'Original held store inode changed')
            idle()

        unchanged()
        # Match exact identities as well as canonical paths. The shared custody
        # census requires all-user native lsof, and refuses an incomplete scan.
        core.CURRENT_PLAN = {'rows': [{'tree': {'members': {
            str(index): {'device': dev, 'identity': [ino]} for index, (dev, ino) in enumerate(original[1:])
        }}}]}
        core.native_closed([lock, shared / 'package-store'], held=handles, command_pids=(os.getpid(),))
        unchanged()
        check(not retained.exists() and not retained.is_symlink(), 'Prior retained lock already exists')
        if not args.apply:
            print('Original lock closure verified. No changes made.')
            return
        core.native_rename(handles[0], lock.name, handles[0], retained.name)
        try:
            archived = (core.same_named(lock_fd, retained.lstat()) and
                        core.same_named(owner_fd, (retained / 'owner.json').lstat()) and
                        record(retained / 'owner.json')[0] == owner_bytes)
        except (OSError, ValueError, RuntimeError):
            archived = False
        if not archived:
            if not lock.exists() and not lock.is_symlink():
                core.native_rename(handles[0], retained.name, handles[0], lock.name)
            raise RuntimeError('Raced lock was preserved; inspect exact native custody')
        print('Released the original pnpm lock and retained its exact directory and owner record.')
    finally:
        for fd in reversed(handles):
            os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, KeyError, subprocess.SubprocessError) as error:
        sys.stderr.write(f'Host Mac store recovery deferred: {error}\n')
        sys.exit(75)
