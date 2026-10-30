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
         and request.get('operation') in ('install', 'prune')
         and re.fullmatch(r'[a-f0-9]{40}', request.get('source', '')),
         'Original retained install required')
    # Reuse the exact original custody implementation, not a newer interpretation.
    need(isinstance(request['inputs'], list) and 3 <= len(request['inputs']) <= 512
         and all(set(row) == {'path', 'sha256'} for row in request['inputs']),
         'Original frozen input membership required')
    inputs = {row['path']: row['sha256'] for row in request['inputs']}
    need(len(inputs) == len(request['inputs']), 'Unique original frozen inputs required')
    digest = lambda value: hashlib.sha256(value).hexdigest()
    need(inputs.get(str(Path(request['root']) / core_file.relative_to(ROOT)))
         == digest(native.raw(core_file)), 'Original native custody bytes required')
    expected_native = inputs.get(str(Path(request['root']) / native_file.relative_to(ROOT)))
    native_bytes = native.raw(native_file)
    if digest(native_bytes) != expected_native:
        # The controller may advance while a retained predecessor stays frozen.
        # Load that request's exact committed protocol, never reinterpret its
        # records using a newer native helper or alter the retained source.
        historical = core.capture(['/usr/bin/git', '--no-optional-locks', '-C',
            str(ROOT), 'show', request['source'] + ':scripts/deploy/native-pnpm-store.py'],
            10, 1024**2, env={**os.environ, 'GIT_NO_LAZY_FETCH': '1',
                             'GIT_OPTIONAL_LOCKS': '0'})
        need(historical.returncode == 0 and not historical.stderr
             and digest(historical.stdout) == expected_native,
             'Exact committed original native protocol required')
        spec = importlib.util.spec_from_file_location('retained_pnpm_frozen_protocol', native_file)
        native = importlib.util.module_from_spec(spec)
        exec(compile(historical.stdout, str(native_file), 'exec'), native.__dict__)
        native.core = core
    owner_raw = native.raw(attempt / 'owner.json')
    owner = core.strict(owner_raw)
    need(set(owner) == {'kind', 'version', 'id', 'pid', 'parent', 'source',
                       'operation', 'requestSha256'}
         and owner['kind'] == 'aglit-native-pnpm-store-owner-v1'
         and owner['version'] == 1 and owner['id'] == args.attempt_id
         and owner['operation'] == request['operation'] and owner['source'] == request['source']
         and owner['requestSha256'] == digest(request_raw),
         'Original retained owner binding required')
    if request['operation'] == 'install':
        common = ['--frozen-lockfile', '--ignore-scripts', '--package-import-method=clone']
        ordinary = [['install', '--filter', '@aglit-ai/' + name + '...', *common]
                    for name in ('public-api', 'web-app')]
        desktop = ['install', '--filter', '@aglit-ai/desktop-app...', '--filter',
                   '@aglit-ai/model-proxy-service...', *common]
        model = ['install', '--workspace-packages', 'packages/host-setup-shared',
                 '--workspace-packages', 'packages/model-proxy-service', '--filter',
                 '@aglit-ai/model-proxy-service...', '--node-linker=isolated', *common]
        need((request['args'] in [*ordinary, desktop] and request['cwd'] == request['root'])
             or (request['args'] == model and request['cwd'] ==
                 str(Path(request['root']) / 'packages/model-proxy-service')),
             'Original frozen install grammar required')
        expected_args = [['--version'], ['store', 'path'], ['config', 'list', '--json']]
        if (attempt / '4.intent.json').exists():
            # These exact producers can retain their namespace after all four
            # joined commands succeed. Other install grammars remain protected.
            need(request['args'] in (desktop, model),
                 'Original Desktop or Model install recovery only')
            expected_args.append(request['args'])
    else:
        # Discovery may also include the exact read-only writer-root query.
        # A fifth command, prune result or other member remains protected.
        need(request['args'] == [] and request['configPath'] ==
             str(home / '.aglit-ai/package-cd/config.json'),
             'Original idle prune selector required')
        expected_args = [['--version'], ['store', 'path'], ['config', 'list', '--json']]
        writer_query = ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1]).writerRoots(process.argv[2])))',
                        str(Path(request['root']) / 'scripts/deploy/native-pnpm-store.cjs'),
                        request['configPath']]
        if (attempt / '4.intent.json').exists():
            expected_args.append(writer_query)
    original_names = {'request.json', 'owner.json'}
    for index in range(1, len(expected_args) + 1):
        original_names.update(str(index) + '.' + kind + '.json'
                              for kind in ['intent', 'child', 'closed'])
    intent_file = attempt / 'namespace-recovery-intent.json'
    complete_file = attempt / 'namespace-recovery-complete.json'
    need(set(os.listdir(attempt)) <= original_names | {intent_file.name, complete_file.name}
         and original_names <= set(os.listdir(attempt)), 'Exact retained command membership required')
    held = {}
    writer_bindings = []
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
                 and intent['program'] == (request['node'] if request['operation'] == 'prune'
                                          and index == 4 else request['pm'])
                 and intent['args'] == command_args
                 and intent['parent'] == owner['parent']
                 and set(child) == {'child', 'guardian'}
                 and set(closed) == {'child', 'exitCode', 'ownedNativeGroupClosed',
                                     'nativeDescendantClosureVerified'}
                 and closed['child'] == child['child']
                 and type(closed['exitCode']) is int and closed['exitCode'] == 0
                 and closed['ownedNativeGroupClosed'] is True
                 and closed['nativeDescendantClosureVerified'] is False
                 and child['guardian'] == intent['guardian'],
                 'Original successful joined commands required')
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
        lock_bytes = {}
        if request['operation'] == 'prune':
            source_root = Path(request['root'])
            need(source_root.is_absolute() and source_root.resolve() == source_root,
                 'Original configured writer source required')
            writer_helper = source_root / 'scripts/deploy/native-pnpm-store.cjs'
            helper_sha = inputs.get(str(writer_helper))
            need(helper_sha and digest(native.raw(writer_helper)) == helper_sha,
                 'Original frozen writer inventory helper required')
            writer_config = native.raw(request['configPath'])

            def writer_scope():
                need(native.raw(request['configPath']) == writer_config
                     and digest(native.raw(writer_helper)) == helper_sha,
                     'Original writer inventory controls changed')
                query = core.capture([request['node'], *writer_query], 15, 1024**2,
                                     env={**os.environ, 'GIT_NO_LAZY_FETCH': '1',
                                          'GIT_OPTIONAL_LOCKS': '0', 'GIT_NO_REPLACE_OBJECTS': '1',
                                          'GIT_TERMINAL_PROMPT': '0'})
                need(query.returncode == 0 and not query.stderr
                     and core.strict(query.stdout) == request['writerRoots'],
                     'Original configured writer inventory changed')
                need(native.raw(request['configPath']) == writer_config
                     and digest(native.raw(writer_helper)) == helper_sha,
                     'Original writer inventory controls changed during query')
                roots = request['writerRoots']
                need(isinstance(roots, list) and 0 < len(roots) <= 64
                     and all(isinstance(p, str) and Path(p).is_absolute()
                             and str(Path(p)) == p and Path(p).resolve() == Path(p) for p in roots)
                     and len(set(roots)) == len(roots), 'Complete original writer roots required')

            writer_scope()
            for root in request['writerRoots']:
                path = Path(root)
                native.directory(path)
                fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    identity = [os.fstat(fd).st_dev, core.stamp(os.fstat(fd)), core.birth(fd),
                                core.metadata(fd), core.volume(fd)]
                    need(core.same_named(fd, path.lstat()), 'Original writer root changed opening')
                    writer_bindings.append((path, fd, identity))
                except Exception:
                    os.close(fd)
                    raise
            config_raw = native.raw(home / '.aglit-ai/pipeline/config.json')
            config = core.strict(config_raw)
            pipeline = Path(config.get('releasePipelineDirectory',
                                       str(home / 'Projects/aglit-ai-release-pipeline')))
            need(pipeline.is_absolute() and pipeline.resolve() == pipeline
                 and pipeline != home and pipeline != Path(request['root']),
                 'Original legacy store root required')
            legacy_parent, legacy_name = pipeline / 'shared', '.package-store-lock'
            legacy_claim = legacy_parent / ('.retained-closed-' + args.attempt_id
                                            + '-package-store-lock')
            legacy_path = legacy_claim if legacy_claim.exists() else legacy_parent / legacy_name
            legacy_raw = native.raw(legacy_path / 'owner.json')
            legacy = core.strict(legacy_raw)
            need(set(legacy) == {'version', 'jobId', 'pid', 'nonce', 'startedAt'}
                 and legacy['version'] == 1
                 and legacy['jobId'] == 'package-cd-native-pnpm-retention'
                 and legacy['pid'] == owner['parent']['pid']
                 and UUID.fullmatch(legacy['nonce'])
                 and type(legacy['startedAt']) is int and legacy['startedAt'] > 0,
                 'Exact abandoned outer retention owner required')
            locks.insert(1, (legacy_parent, legacy_name))
            lock_bytes[(str(legacy_parent), legacy_name)] = legacy_raw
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
            expected_owner = lock_bytes.get((str(parent), name), owner_raw)
            current = claimed if claimed.exists() else original
            identity = native.directory(current)
            need(not identity['mode'] & 0o077, 'Private retained namespace required')
            need(sorted(os.listdir(current)) == ['owner.json']
                 and native.raw(current / 'owner.json') == expected_owner,
                 'Original retained namespace owner required')
            row = {'parent': str(parent), 'name': name, 'claimed': str(claimed),
                   'identity': identity}
            if name == '.package-store-lock':
                row['ownerSha256'] = digest(expected_owner)
            lock_rows.append(row)
        if old_intent:
            need(old_intent['locks'] == lock_rows, 'Original recovery namespace changed')

        def unchanged():
            need(set(os.listdir(attempt)) == original_names
                 | ({intent_file.name} if intent_file.exists() else set())
                 | ({complete_file.name} if complete_file.exists() else set()),
                 'Retained evidence membership changed')
            if request['operation'] == 'prune':
                need(native.raw(home / '.aglit-ai/pipeline/config.json') == config_raw,
                     'Original legacy selector changed')
                for path, fd, identity in writer_bindings:
                    need(path.resolve() == path and core.same_named(fd, path.lstat())
                         and [os.fstat(fd).st_dev, core.stamp(os.fstat(fd)), core.birth(fd),
                              core.metadata(fd), core.volume(fd)] == identity,
                         'Original configured writer identity changed')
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
            if request['operation'] == 'prune':
                writer_scope()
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
            core.native_closed([store_parent, home / 'Library/Caches/pnpm', attempt,
                                *[Path(row['parent']) / row['name'] for row in lock_rows],
                                *[Path(row['claimed']) for row in lock_rows],
                                *[path for path, _, _ in writer_bindings]],
                               held=tuple(fd for fd, _ in held.values())
                                    + tuple(fd for _, fd, _ in writer_bindings),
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
            expected_owner = lock_bytes.get((row['parent'], row['name']), owner_raw)
            if claimed.exists():
                continue
            # Keep the original metadata lock through release of the store lock.
            # A new cooperative writer cannot enter until the final rename.
            idle()
            need(native.directory(original) == row['identity']
                 and sorted(os.listdir(original)) == ['owner.json']
                 and native.raw(original / 'owner.json') == expected_owner,
                 'Original namespace changed before release')
            native.rename_exclusive(Path(row['parent']), row['name'], claimed.name)
            need(native.directory(claimed) == row['identity']
                 and native.raw(claimed / 'owner.json') == expected_owner,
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
        for _, fd, _ in writer_bindings:
            os.close(fd)
        for fd, _ in held.values():
            os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        sys.stderr.write('Retained pnpm namespace recovery deferred; preserve owners and evidence.\n')
        sys.exit(75)
