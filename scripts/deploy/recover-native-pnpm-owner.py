#!/usr/bin/env python3
"""Inspect or release one retained native pnpm namespace after positive closure.

This never accepts the old install, removes store bytes, or authorizes source
retirement. Original records and the two renamed owner directories are retained.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

sys.dont_write_bytecode = True
UUID = re.compile(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}')
ROOT = Path(__file__).resolve().parents[2]


def need(value, message):
    if not value:
        raise RuntimeError(message)


def load_module(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('attempt_id')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    need(sys.platform == 'darwin' and os.getuid() == os.geteuid()
         and UUID.fullmatch(args.attempt_id), 'Original native user and attempt required')
    home = Path.home().resolve()
    attempt = home / '.aglit-ai/native-pnpm-store' / args.attempt_id
    core_file = ROOT / 'scripts/deploy/package-output-native-custody.py'
    native_file = ROOT / 'scripts/deploy/native-pnpm-store.py'
    core = load_module('retained_pnpm_native_core', core_file)
    native = load_module('retained_pnpm_original_protocol', native_file)
    native.core = core
    core.DEADLINE = time.monotonic() + 120
    for parent in [home / '.aglit-ai', attempt.parent, attempt]:
        native.directory(parent)
        need(not parent.stat().st_mode & 0o077, 'Private original native namespace required')
    request_raw = native.raw(attempt / 'request.json')
    request = core.strict(request_raw)
    need(set(request) == {'version', 'id', 'root', 'source', 'cwd', 'operation',
         'args', 'pm', 'node', 'inputs', 'projection', 'configPath', 'writerRoots'}
         and request.get('version') == 1 and request.get('id') == args.attempt_id
         and request.get('operation') == 'install'
         and re.fullmatch(r'[a-f0-9]{40}', request.get('source', '')),
         'Original retained install required')
    # Reuse the exact original custody implementation, not a newer interpretation.
    need(isinstance(request['inputs'], list) and 3 <= len(request['inputs']) <= 512
         and all(set(row) == {'path', 'sha256'} for row in request['inputs']),
         'Original frozen input membership required')
    inputs = {row['path']: row['sha256'] for row in request['inputs']}
    need(len(inputs) == len(request['inputs']), 'Unique original frozen inputs required')
    digest = lambda value: hashlib.sha256(value).hexdigest()
    for file in [core_file, native_file]:
        need(inputs.get(str(Path(request['root']) / file.relative_to(ROOT)))
             == digest(native.raw(file)), 'Original native protocol bytes required')
    owner_raw = native.raw(attempt / 'owner.json')
    owner = core.strict(owner_raw)
    need(set(owner) == {'kind', 'version', 'id', 'pid', 'parent', 'source',
                       'operation', 'requestSha256'}
         and owner['kind'] == 'aglit-native-pnpm-store-owner-v1'
         and owner['version'] == 1 and owner['id'] == args.attempt_id
         and owner['operation'] == 'install' and owner['source'] == request['source']
         and owner['requestSha256'] == digest(request_raw),
         'Original retained owner binding required')
    expected_args = [
        ['--version'], ['store', 'path'], ['config', 'list', '--json'], request['args'],
    ]
    need(request['args'] == ['install', '--filter', '@aglit-ai/desktop-app...',
         '--filter', '@aglit-ai/model-proxy-service...', '--frozen-lockfile',
         '--ignore-scripts', '--package-import-method=clone'],
         'Original Desktop install grammar required')
    original_names = {'request.json', 'owner.json'}
    for index in range(1, 5):
        original_names.update(str(index) + '.' + kind + '.json'
                              for kind in ['intent', 'child', 'closed'])
    intent_file = attempt / 'namespace-recovery-intent.json'
    complete_file = attempt / 'namespace-recovery-complete.json'
    need(set(os.listdir(attempt)) <= original_names | {intent_file.name, complete_file.name}
         and original_names <= set(os.listdir(attempt)), 'Exact retained command membership required')
    held = {}
    try:
        for name in sorted(original_names):
            file = attempt / name
            fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW)
            held[name] = (fd, native.member_snapshot(file, fd))
        guardian = None
        occurrences = [owner['parent']]
        for index, command_args in enumerate(expected_args, 1):
            intent = core.strict(native.raw(attempt / (str(index) + '.intent.json')))
            child = core.strict(native.raw(attempt / (str(index) + '.child.json')))
            closed = core.strict(native.raw(attempt / (str(index) + '.closed.json')))
            need(set(intent) == {'kind', 'program', 'args', 'parent', 'guardian'}
                 and intent['kind'] == 'aglit-native-pnpm-command-v1'
                 and intent['program'] == request['pm'] and intent['args'] == command_args
                 and intent['parent'] == owner['parent']
                 and set(child) == {'child', 'guardian'}
                 and set(closed) == {'child', 'exitCode', 'ownedNativeGroupClosed',
                                     'nativeDescendantClosureVerified'}
                 and closed['child'] == child['child']
                 and type(closed['exitCode']) is int and closed['exitCode'] == 0
                 and closed['ownedNativeGroupClosed'] is True
                 and closed['nativeDescendantClosureVerified'] is False
                 and child['guardian'] == intent['guardian'],
                 'Four original successful joined commands required')
            guardian = guardian or intent['guardian']
            need(intent['guardian'] == guardian and guardian['pid'] == owner['pid']
                 and guardian['ppid'] == owner['parent']['pid']
                 and child['child']['ppid'] == guardian['pid'],
                 'Original native command ancestry required')
            occurrences.append(child['child'])
        occurrences.append(guardian)
        need(all(core.valid_occurrence(row) for row in occurrences),
             'Original native occurrences required')
        store_parent = home / 'Library/pnpm/store'
        locks = [
            (store_parent, '.aglit-native-sharing-lock'),
            (attempt.parent, '.metadata-lock'),
        ]
        snapshots = {name: value for name, (_, value) in held.items()}
        old_intent = core.strict(native.raw(intent_file)) if intent_file.exists() else None
        if old_intent:
            need(set(old_intent) == {'kind', 'version', 'id', 'requestSha256',
                 'members', 'locks', 'sourceRetirementAuthorized'}
                 and old_intent['kind'] == 'aglit-native-pnpm-namespace-recovery-v1'
                 and old_intent['version'] == 1 and old_intent['id'] == args.attempt_id
                 and old_intent['requestSha256'] == digest(request_raw)
                 and old_intent['members'] == snapshots
                 and old_intent['sourceRetirementAuthorized'] is False,
                 'Exact original recovery intent required')
        lock_rows = []
        for parent, name in locks:
            original = parent / name
            claimed = parent / ('.retained-closed-' + args.attempt_id + '-' + name.lstrip('.'))
            current = claimed if claimed.exists() else original
            identity = native.directory(current)
            need(not identity['mode'] & 0o077, 'Private retained namespace required')
            need(sorted(os.listdir(current)) == ['owner.json']
                 and native.raw(current / 'owner.json') == owner_raw,
                 'Original retained namespace owner required')
            row = {'parent': str(parent), 'name': name, 'claimed': str(claimed),
                   'identity': identity}
            lock_rows.append(row)
        if old_intent:
            need(old_intent['locks'] == lock_rows, 'Original recovery namespace changed')

        def unchanged():
            need(set(os.listdir(attempt)) == original_names
                 | ({intent_file.name} if intent_file.exists() else set())
                 | ({complete_file.name} if complete_file.exists() else set()),
                 'Retained evidence membership changed')
            for name, (fd, expected) in held.items():
                need(native.member_snapshot(attempt / name, fd) == expected,
                     'Retained command evidence changed')
            for row in occurrences:
                try:
                    os.kill(row['pid'], 0)
                except ProcessLookupError:
                    continue
                raise RuntimeError('Original or reused process is still present')

        def idle():
            unchanged()
            census = core.capture(['/bin/ps', '-axo', 'pid=,pgid=,command=', '-ww'],
                                  10, 8 * 1024**2)
            need(census.returncode == 0 and not census.stderr,
                 'Complete package-manager census required')
            for line in census.stdout.decode('utf8', 'strict').splitlines():
                parts = line.strip().split(None, 2)
                need(len(parts) == 3, 'Complete native process inventory required')
                need(not re.search(r'(?:^|/)(?:pnpm(?:\.cjs|\.mjs)?|npm-cli\.js|'
                     r'npx-cli\.js|corepack(?:\.cjs)?)(?:\s|$)', parts[2]),
                     'Package-manager writer is still present')
            core.native_closed([store_parent, home / 'Library/Caches/pnpm', attempt],
                               held=tuple(fd for fd, _ in held.values()),
                               command_pids=(os.getpid(),))
            unchanged()

        unchanged()
        both_claimed = all(Path(row['claimed']).exists() for row in lock_rows)
        if not both_claimed:
            idle()
        proof = {'kind': 'aglit-native-pnpm-namespace-recovery-v1', 'version': 1,
                 'id': args.attempt_id, 'requestSha256': digest(request_raw),
                 'members': snapshots, 'locks': lock_rows,
                 'sourceRetirementAuthorized': False}
        if not args.apply:
            print(json.dumps({'eligible': True, 'alreadyReleased': both_claimed,
                              'sourceRetirementAuthorized': False}))
            return
        if not old_intent:
            native.write(intent_file, proof)
        for row in lock_rows:
            original, claimed = Path(row['parent']) / row['name'], Path(row['claimed'])
            if claimed.exists():
                continue
            # Keep the original metadata lock through release of the store lock.
            # A new cooperative writer cannot enter until the final rename.
            idle()
            need(native.directory(original) == row['identity']
                 and sorted(os.listdir(original)) == ['owner.json']
                 and native.raw(original / 'owner.json') == owner_raw,
                 'Original namespace changed before release')
            native.rename_exclusive(Path(row['parent']), row['name'], claimed.name)
            need(native.directory(claimed) == row['identity']
                 and native.raw(claimed / 'owner.json') == owner_raw,
                 'Retained namespace claim changed')
        result = {'kind': 'aglit-native-pnpm-namespace-recovery-complete-v1',
                  'version': 1, 'id': args.attempt_id,
                  'intentSha256': digest(native.raw(intent_file)),
                  'namespaceLeasesReleased': True, 'originalInstallAccepted': False,
                  'sourceRetirementAuthorized': False}
        if complete_file.exists():
            need(core.strict(native.raw(complete_file)) == result,
                 'Original recovery completion changed')
        else:
            native.write(complete_file, result)
        print(json.dumps(result))
    finally:
        for fd, _ in held.values():
            os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.stderr.write('Retained pnpm namespace recovery deferred; preserve owners and evidence.\n')
        sys.exit(75)
