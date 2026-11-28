#!/usr/bin/env python3
"""Install the existing worktree cleaner from a sealed, checkout-independent bundle."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

LABEL = 'ai.aglit.prune-merged-worktrees'
FILES = ('scripts/deploy/prune-merged-worktrees.py',
         'scripts/deploy/install-worktree-retention.py',
         'scripts/deploy/with-heavy-deploy-lease.js',
         'scripts/dev/cpu-work-capacity.js',
         'scripts/deploy/heavy-deploy-lease-disk-admission.cjs')
SOURCE_ROLE_ROOTS = ('packages/pipeline-app/scripts/package-cd-dispatch-reservation.cjs',
                     'scripts/deploy/pipeline-output-volume.py',
                     'scripts/deploy/package-cd-capture-dependencies.cjs',
                     'scripts/deploy/package-cd-capture-dependencies.py',
                     'scripts/deploy/package-cd-capture-reader-policy.cjs',
                     'scripts/deploy/pipeline-failed-candidate-retention.py',
                     'scripts/deploy/package-cd-controller-source-lock.py',
                     'scripts/deploy/package-cd-controller-source-collect.cjs',
                     'scripts/deploy/package-cd-controller-source-retention.cjs',
                     'scripts/deploy/package-output-native-custody.py',
                     'scripts/deploy/package-output-native-occurrence.py')
# Bytes inspected as contracts, not imported/executed by the collector. Keep
# actual producer entrypoints for successor coordination and the closed reader
# inventory for the shared read-only reference projector.
SOURCE_ROLE_CONTROLS = ('packages/pipeline-app/scripts/package-cd.cjs',
                        'packages/pipeline-app/scripts/package-cd-controller.cjs',
                        'scripts/deploy/package-publication-stage.cjs',
                        'scripts/deploy/github-package-release.cjs',
                        'scripts/deploy/desktop-release-storage.cjs',
                        'scripts/deploy/verify-package-release-cohort.cjs',
                        'scripts/deploy/pipeline-release-archive-copy.cjs',
                        'scripts/deploy/pipeline-artifacts.cjs',
                        'scripts/deploy/pipeline-customer-download-release.cjs',
                        'scripts/deploy/pipeline-host-producer.cjs',
                        'scripts/deploy/pipeline-host-producer-admission.cjs',
                        'packages/desktop-app/scripts/cd-native-inputs.cjs',
                        'packages/desktop-app/scripts/cd-native-inputs.schema.json',
                        'packages/desktop-app/scripts/cd-native-inputs-v2.schema.json',
                        'packages/desktop-app/scripts/cd-native-inputs-mac-store.schema.json')


def bundle_source_names(root):
    """Finite original literal-import closure; no package install or fallback."""
    names = set(FILES) | set(SOURCE_ROLE_ROOTS) | set(SOURCE_ROLE_CONTROLS)
    pending = list(FILES + SOURCE_ROLE_ROOTS)
    seen = set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        if len(names) > 256:
            raise RuntimeError('Maintenance dependency closure exceeds original bound')
        file = root / name
        regular(file)
        if file.suffix not in ('.js', '.cjs'):
            continue
        text = file.read_text()
        for specifier in re.findall(r"\brequire\(\s*['\"]([^'\"]+)['\"]\s*\)", text):
            if not specifier.startswith('.'):
                if name == 'scripts/dev/cpu-work-capacity.js' and specifier == 'systeminformation':
                    # Existing optional CPU probe already falls back to serial
                    # capacity when unavailable. Do not install/copy a package.
                    continue
                if not specifier.startswith('node:') and specifier.split('/')[0] not in {
                        'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants',
                        'crypto', 'dgram', 'diagnostics_channel', 'dns', 'domain', 'events', 'fs', 'http',
                        'http2', 'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process',
                        'punycode', 'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'sys',
                        'timers', 'tls', 'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'wasi',
                        'worker_threads', 'zlib'}:
                    raise RuntimeError('Unsupported external maintenance dependency')
                continue
            relative = Path(os.path.normpath(str(Path(name).parent / specifier)))
            if relative.is_absolute() or '..' in relative.parts:
                raise RuntimeError('Maintenance dependency escapes original source')
            if not relative.suffix:
                # Match Node's regular-file resolution, never search arbitrary
                # node_modules/package main fields or install a dependency.
                resolved = next((candidate for candidate in (relative.with_suffix('.js'), relative.with_suffix('.json'))
                                 if (root / candidate).is_file()), None)
                if resolved is None:
                    raise RuntimeError('Original literal maintenance dependency unavailable')
                relative = resolved
            if relative.suffix not in ('.js', '.cjs', '.json'):
                raise RuntimeError('Exact maintenance dependency extension required')
            selected = str(relative)
            names.add(selected)
            pending.append(selected)
        # These schemas are read, not required, by the typed input projector.
        for relative in re.findall(r"\bschema\(\s*['\"]((?:scripts|packages)/[^'\"]+\.schema\.json)['\"]", text):
            names.add(relative)
    return tuple(sorted(names))


def interrupted(signum, _frame):
    raise SystemExit(128 + signum)


def run(argv, timeout=15):
    return subprocess.run([str(v) for v in argv], capture_output=True, timeout=timeout)


def checked(argv, timeout=15):
    result = run(argv, timeout)
    if result.returncode:
        raise RuntimeError('Native maintenance installation check failed: ' + str(argv[0]))
    return result.stdout


def native_service_paused(output, label):
    body = re.fullmatch(rb'\s*disabled services\s*=\s*\{([\s\S]*)\}\s*', output)
    if body is None:
        raise RuntimeError('Unknown native maintenance pause state')
    selected = None
    for line in body[1].splitlines():
        if not line.strip():
            continue
        row = re.fullmatch(rb'\s*"([^"\r\n]{1,512})"\s*=>\s*(true|false|enabled|disabled)\s*', line)
        if row is None:
            raise RuntimeError('Unknown native disabled-service state')
        if row[1] == label.encode():
            if selected is not None:
                raise RuntimeError('Ambiguous native maintenance pause state')
            selected = row[2] in (b'true', b'disabled')
    return selected is True


def regular(path, private=False):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or path.resolve() != path
            or info.st_uid != os.getuid() or info.st_mode & (0o077 if private else 0o022)
            or info.st_size > 1024 * 1024):
        raise RuntimeError('Original owned maintenance file required')


def directory(path):
    for parent in (path, *path.parents):
        if parent.exists() or parent.is_symlink():
            if parent.is_symlink() or not parent.is_dir():
                raise RuntimeError('Canonical maintenance directory required')
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    info = path.stat()
    if info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise RuntimeError('Owned maintenance directory required')


def write_new(path, data, mode=0o600):
    descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, mode)
    with os.fdopen(descriptor, 'wb') as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def original_sources(root):
    revision = checked(['git', '--no-optional-locks', '-C', root, 'rev-parse', 'HEAD']).decode().strip()
    if not re.fullmatch('[a-f0-9]{40}', revision):
        raise RuntimeError('Committed maintenance source required')
    files = {}
    for name in bundle_source_names(root):
        path = root / name
        regular(path)
        data = path.read_bytes()
        committed = checked(['git', '--no-optional-locks', '-C', root, 'show', revision + ':' + name])
        if data != committed:
            raise RuntimeError('Maintenance source differs from its original commit')
        files[name] = data
    if sum(map(len, files.values())) > 16 * 1024 * 1024:
        raise RuntimeError('Maintenance source closure exceeds original byte bound')
    # Reuse an identical helper bundle across unrelated repository revisions.
    manifest = {'version': 1,
                'files': {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}}
    sealed = json.dumps(manifest, sort_keys=True).encode() + b'\n'
    return files, manifest, sealed, hashlib.sha256(sealed).hexdigest(), revision


def validate_bundle(bundle, files, sealed):
    if bundle.is_symlink() or not bundle.is_dir() or bundle.resolve() != bundle:
        raise RuntimeError('Original sealed maintenance bundle required')
    info = bundle.stat()
    if info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError('Private maintenance bundle required')
    expected = set(files) | {'source-hashes.json'}
    for name in files:
        expected.update(str(parent) for parent in Path(name).parents if str(parent) != '.')
    actual = set()
    for parent, directories, names in os.walk(bundle, followlinks=False):
        for name in directories + names:
            entry = Path(parent) / name
            actual.add(str(entry.relative_to(bundle)))
            if entry.is_symlink() or len(actual) > len(expected):
                raise RuntimeError('Unknown maintenance bundle content is protected')
    if actual != expected:
        raise RuntimeError('Incomplete or changed maintenance bundle')
    for name, data in {**files, 'source-hashes.json': sealed}.items():
        regular(bundle / name, True)
        if (bundle / name).read_bytes() != data:
            raise RuntimeError('Existing maintenance bundle differs; preserve it')


def option(arguments, name, fallback):
    if name not in arguments:
        return fallback
    if arguments.count(name) != 1 or arguments.index(name) + 1 >= len(arguments):
        raise RuntimeError('Ambiguous existing maintenance arguments')
    return arguments[arguments.index(name) + 1]


def verified_legacy_selection(arguments, repo, maintenance):
    # Mike's original installer archived this exact reviewed collector outside
    # its checkout. A basename match alone cannot establish that provenance.
    script = maintenance / 'prune-merged-worktrees-a2e7b0823.py'
    expected = ['/Library/Developer/CommandLineTools/usr/bin/python3', str(script),
                '--repo', str(repo), '--allowed-root', str(repo.parent),
                '--allowed-root', '/private/tmp', '--apply', '--fetch',
                '--min-age-hours', '48', '--max-removals', '2']
    if arguments != expected:
        return False
    regular(script)
    return (script.stat().st_nlink == 1 and hashlib.sha256(script.read_bytes()).hexdigest()
            == '0d569944b2e192d6956b6f368f47dc068b5927c034729176c202ea7a3e180de2')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--allowed-root', type=Path, action='append', required=True)
    parser.add_argument('--preserve-existing-roots', action='store_true')
    parser.add_argument('--controller-node', type=Path,
                        help='Existing canonical Node used by the original PackageCD launcher')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--plan', action='store_true')
    mode.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    if sys.platform != 'darwin':
        raise RuntimeError('Native macOS installer required')
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    source = Path(__file__).resolve().parents[2]
    repo = args.repo.absolute()
    if repo.resolve() != repo or not repo.is_dir():
        raise RuntimeError('Original canonical repository required')
    top = checked(['git', '--no-optional-locks', '-C', repo, 'rev-parse', '--show-toplevel']).decode().strip()
    if top != str(repo):
        raise RuntimeError('Original repository root required')
    node = Path(checked(['node', '-p', 'process.execPath']).decode().strip())
    if not node.is_absolute() or not node.is_file():
        raise RuntimeError('Existing native Node executable required')
    controller_node = args.controller_node or node
    if (not controller_node.is_absolute() or controller_node.resolve() != controller_node
            or controller_node.is_symlink() or not controller_node.is_file()):
        raise RuntimeError('Original canonical controller Node required')
    active = Path(pwd.getpwuid(os.getuid()).pw_dir) / '.aglit-ai/package-cd/state/controllers/active.json'
    if active.exists() or active.is_symlink():
        regular(active, True)
        current = json.loads(active.read_bytes())
        if current.get('uid') != os.getuid() or current.get('node') != str(controller_node):
            raise RuntimeError('Controller Node differs; preserve selection and supply its original --controller-node')
    if args.apply and not os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID'):
        command = [node, source / FILES[2], '--disk-mode', 'maintenance', '--label', 'pipeline-merged-worktree-install',
                   '--wait-ms', '0', '--', sys.executable, Path(__file__).resolve(),
                   '--repo', repo, '--apply']
        for root in args.allowed_root:
            command.extend(['--allowed-root', root])
        if args.preserve_existing_roots:
            command.append('--preserve-existing-roots')
        if args.controller_node:
            command.extend(['--controller-node', args.controller_node])
        os.execv(str(node), [str(v) for v in command])
    if args.apply:
        owner_path = Path.home() / '.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'
        regular(owner_path)
        owner = json.loads(owner_path.read_bytes())
        command = checked(['/bin/ps', '-p', str(os.getppid()), '-o', 'args=']).decode()
        if (owner.get('pid') != os.getppid() or owner.get('family') != 'build'
                or int(os.environ.get('AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID', 0)) != os.getppid()
                or str(source / FILES[2]) not in command):
            raise RuntimeError('Original machine maintenance lease required')
    files, manifest, sealed, bundle_id, revision = original_sources(source)
    maintenance = Path.home() / '.aglit-ai/maintenance'
    storage = maintenance / 'prune-merged-worktrees'
    bundle = storage / bundle_id
    selector = Path.home() / 'Library/LaunchAgents' / (LABEL + '.plist')
    before = None
    previous = {}
    if selector.exists() or selector.is_symlink():
        regular(selector)
        before = selector.read_bytes()
        previous = plistlib.loads(before)
        old_args = previous.get('ProgramArguments', [])
        if (previous.get('Label') != LABEL or not isinstance(old_args, list)
                or not all(isinstance(v, str) for v in old_args)
                or not (any(Path(v).name == 'prune-merged-worktrees.py' for v in old_args)
                        or verified_legacy_selection(old_args, repo, maintenance))
                or option(old_args, '--repo', '') != str(repo)):
            raise RuntimeError('Unknown existing maintenance selection is protected')
    else:
        old_args = []
    roots = list(dict.fromkeys(str(v.absolute()) for v in args.allowed_root))
    # Preserve previously authorized scopes, the original cursor, customized
    # schedules and pauses. Upgrade only the old code-owned 2/30 scan limits.
    if args.preserve_existing_roots:
        roots.extend(v for index, v in enumerate(old_args) if index and old_args[index - 1] == '--allowed-root' and v not in roots)
    controller_root = str(Path(pwd.getpwuid(os.getuid()).pw_dir) / '.aglit-ai/package-cd/state/controllers/generations')
    if controller_root not in roots:
        roots.append(controller_root)
    maximum = option(old_args, '--max-removals', '8')
    budget = option(old_args, '--budget-seconds', '90')
    if (maximum, budget) == ('2', '30'):
        maximum, budget = '8', '90'
    cursor = option(old_args, '--state-file', str(maintenance / 'prune-merged-worktrees.cursor.json'))
    program = [str(node), str(bundle / FILES[2]), '--disk-mode', 'maintenance', '--label', 'pipeline-merged-worktree-retention',
               '--wait-ms', '0', '--', sys.executable, str(bundle / FILES[0]), '--repo', str(repo)]
    for root in roots:
        program.extend(['--allowed-root', root])
    program.extend(['--apply', '--fetch', '--capture-dependencies', '--max-removals', maximum, '--budget-seconds', budget,
                    '--state-file', cursor, '--controller-node', str(controller_node)])
    defaults = {'Label': LABEL, 'EnvironmentVariables': {'PATH': os.environ.get('PATH', '/usr/bin:/bin:/usr/sbin:/sbin')},
                'RunAtLoad': True, 'StartInterval': 300, 'ProcessType': 'Standard', 'Nice': 15,
                'LowPriorityIO': False,
                'KeepAlive': {'SuccessfulExit': False}, 'ThrottleInterval': 300,
                'StandardOutPath': str(maintenance / 'prune-merged-worktrees.log'),
                'StandardErrorPath': str(maintenance / 'prune-merged-worktrees.err')}
    config = {**defaults, **previous, 'ProgramArguments': program}
    # These are collector-owned scheduling settings. Retaining the legacy
    # Background/LowPriorityIO values can starve even bounded native inventory.
    for name in ('ProcessType', 'Nice', 'LowPriorityIO'):
        config[name] = defaults[name]
    if 'StartCalendarInterval' in previous and 'StartInterval' not in previous:
        config.pop('StartInterval', None)
    domain = 'gui/' + str(os.getuid())
    service = domain + '/' + LABEL
    native = run(['/bin/launchctl', 'print', service])
    loaded = native.returncode == 0
    if loaded and before is None:
        raise RuntimeError('Loaded maintenance has no original selector; preserve it')
    if loaded and re.search(rb'^\s*pid = [1-9]', native.stdout, re.M):
        raise RuntimeError('Existing cleanup is running; defer installation')
    disabled = checked(['/bin/launchctl', 'print-disabled', domain])
    native_paused = native_service_paused(disabled, LABEL)
    paused = config.get('Disabled') is True or native_paused
    # An existing unloaded service may be intentionally stopped. Updating its
    # files must not silently resume it.
    should_load = not paused and (loaded or before is None)
    summary = {'bundle': str(bundle), 'sourceRevision': revision, 'sourceHashes': manifest['files'],
               'launchAgent': str(selector), 'intervalSeconds': config.get('StartInterval'),
               'processType': config['ProcessType'], 'nice': config['Nice'],
               'lowPriorityIO': config['LowPriorityIO'],
               'retryFailedPasses': config.get('KeepAlive') == {'SuccessfulExit': False},
               'retryThrottleSeconds': config.get('ThrottleInterval'),
               'preservedPause': paused or before is not None and not loaded,
               'maxRemovals': maximum, 'budgetSeconds': budget, 'checkoutIndependent': True}
    summary['controllerNode'] = str(controller_node)
    if args.plan:
        print(json.dumps({'action': 'would-install-existing-cleaner', **summary}))
        return
    directory(storage)
    directory(selector.parent)
    if bundle.exists() or bundle.is_symlink():
        validate_bundle(bundle, files, sealed)
    else:
        temporary = Path(tempfile.mkdtemp(prefix='.install-', dir=storage))
        try:
            for name, data in {**files, 'source-hashes.json': sealed}.items():
                (temporary / name).parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                write_new(temporary / name, data)
            validate_bundle(temporary, files, sealed)
            for parent in sorted((p for p in temporary.rglob('*') if p.is_dir()), key=lambda p: len(p.parts), reverse=True) + [temporary]:
                sync_directory(parent)
            os.rename(temporary, bundle)
            sync_directory(storage)
        finally:
            if temporary.exists():
                shutil.rmtree(temporary)
    validate_bundle(bundle, files, sealed)
    for name in files:
        if name.endswith('.py'):
            checked([sys.executable, '-c', 'import ast,sys;ast.parse(open(sys.argv[1]).read())', bundle / name])
        elif name.endswith(('.js', '.cjs')):
            checked([node, '--check', bundle / name])
    current = selector.read_bytes() if selector.exists() else None
    if current != before:
        raise RuntimeError('Maintenance selection changed; preserve its owner')
    if before is not None:
        backup = maintenance / ('prune-merged-worktrees-before-' + hashlib.sha256(before).hexdigest() + '.plist')
        if backup.exists():
            regular(backup, True)
            if backup.read_bytes() != before:
                raise RuntimeError('Original maintenance backup changed')
        else:
            write_new(backup, before)
    temporary = selector.with_name('.' + selector.name + '.' + str(os.getpid()) + '.tmp')
    encoded = plistlib.dumps(config)
    try:
        if loaded:
            checked(['/bin/launchctl', 'bootout', service])
        write_new(temporary, encoded, 0o644)
        os.replace(temporary, selector)
        sync_directory(selector.parent)
        if should_load:
            checked(['/bin/launchctl', 'bootstrap', domain, selector])
            checked(['/bin/launchctl', 'print', service])
        if plistlib.loads(selector.read_bytes()) != config:
            raise RuntimeError('Installed maintenance selection differs')
        validate_bundle(bundle, files, sealed)
    except BaseException:
        current = selector.read_bytes() if selector.exists() else None
        if current not in (before, encoded):
            raise RuntimeError('Maintenance changed during installation; preserve the new owner')
        if should_load:
            run(['/bin/launchctl', 'bootout', service])
        if before is not None:
            rollback = selector.with_name('.' + selector.name + '.rollback.' + str(os.getpid()))
            write_new(rollback, before, 0o644)
            os.replace(rollback, selector)
        elif selector.exists():
            selector.unlink()
        if loaded and not paused:
            run(['/bin/launchctl', 'bootstrap', domain, selector])
        raise
    finally:
        if temporary.exists():
            temporary.unlink()
    receipt = {'action': 'installed-existing-cleaner', **summary, 'loaded': should_load, 'verified': True}
    destination = maintenance / ('prune-merged-worktrees-install-' + bundle_id + '.json')
    if destination.exists():
        regular(destination, True)
        prior = json.loads(destination.read_bytes())
        if any(prior.get(name) != receipt[name] for name in ('bundle', 'sourceHashes', 'launchAgent', 'verified')):
            raise RuntimeError('Original installation receipt differs; preserve it')
    else:
        temporary = destination.with_name('.' + destination.name + '.' + str(os.getpid()))
        try:
            write_new(temporary, json.dumps(receipt, sort_keys=True).encode() + b'\n')
            os.link(temporary, destination)
            sync_directory(maintenance)
        finally:
            if temporary.exists():
                temporary.unlink()
    print(json.dumps(receipt))


if __name__ == '__main__':
    main()
