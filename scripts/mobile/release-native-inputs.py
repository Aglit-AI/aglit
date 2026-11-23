#!/usr/bin/env python3
"""Build and admit device-only native inputs. stdout is one JSON manifest."""
import argparse
import atexit
import ctypes
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
OWNER = 'aglit-mobile-release-native-v1'


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def output(command, env=None):
    return subprocess.check_output(command, env=env, text=True, stderr=subprocess.STDOUT, timeout=30).strip()


def stop_signal(_number, _frame):
    raise SystemExit('Native input build cancelled')


def run_builder(command, log, env, timeout_seconds=10800):
    print('Building ' + log.stem, file=sys.stderr, flush=True)
    receipt = log.with_suffix('.process.json')
    observed_start = []
    def record(child, status=None):
        try:
            native = occurrence(child.pid)
        except RuntimeError:
            native = 'unknown'
        try:
            os.killpg(child.pid, 0)
            absent = False
        except ProcessLookupError:
            absent = True
        except PermissionError:
            absent = 'unknown'
        if not observed_start:
            observed_start.append(native)
        saved = {'owner': OWNER, 'pid': child.pid, 'pgid': child.pid,
                 'startedOccurrence': observed_start[0],
                 'observedOccurrence': native, 'returncode': status,
                 'observedGroupAbsent': absent,
                 'scope': 'builder process group only; separate descendant groups require native closure inventory'}
        temporary = receipt.with_suffix('.partial')
        temporary.write_text(json.dumps(saved) + '\n')
        temporary.replace(receipt)
    with log.open('w') as stream:
        child = subprocess.Popen(command, env=env, stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            record(child)
            status = child.wait(timeout=timeout_seconds)
        except BaseException:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
            record(child, child.returncode)
            raise
        record(child, status)
    if status:
        raise RuntimeError('Native builder failed; inspect ' + str(log))


def device_archive(path):
    """Inspect every archive member, including duplicate names, without extraction.

    Platform-less compiler helper objects are permitted; all declared platforms
    must be iOS device, and every Mach-O object must be ARM64.
    """
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 8 * 1024**3:
        raise RuntimeError('Owned bounded native archive required: ' + str(path))
    objects = platforms = 0
    with path.open('rb') as stream:
        if stream.read(8) != b'!<arch>\n':
            raise RuntimeError('Static archive required: ' + str(path))
        while True:
            header = stream.read(60)
            if not header:
                break
            if len(header) != 60 or header[58:] != b'`\n':
                raise RuntimeError('Invalid archive header')
            size = int(header[48:58].strip())
            begin = stream.tell()
            name = header[:16].decode('ascii').strip()
            name_size = int(name[3:]) if name.startswith('#1/') else 0
            if name_size > size:
                raise RuntimeError('Invalid archive member')
            if name_size:
                name = stream.read(name_size).rstrip(b'\0').decode('utf8')
            remaining = size - name_size
            if not name.startswith(('__.SYMDEF', '/', 'SYM64')) and remaining:
                mach = stream.read(min(32, remaining))
                if len(mach) != 32 or struct.unpack_from('<II', mach) != (0xfeedfacf, 0x100000c):
                    raise RuntimeError('Non-ARM64 Mach-O member: ' + name)
                objects += 1
                count, total = struct.unpack_from('<II', mach, 16)
                if total > remaining - 32 or total > 1024 * 1024 or count > total // 8:
                    raise RuntimeError('Invalid Mach-O load commands')
                commands = stream.read(total)
                offset = 0
                for _ in range(count):
                    command, length = struct.unpack_from('<II', commands, offset)
                    if length < 8 or offset + length > len(commands):
                        raise RuntimeError('Invalid Mach-O command')
                    if command == 0x32:
                        if length < 24 or struct.unpack_from('<I', commands, offset + 8)[0] != 2:
                            raise RuntimeError('Simulator or foreign platform archive rejected')
                        minimum = struct.unpack_from('<I', commands, offset + 12)[0]
                        if minimum > (15 << 16 | 1 << 8):
                            raise RuntimeError('Native archive requires newer than iOS15.1')
                        platforms += 1
                    elif command in (0x24, 0x25, 0x2f, 0x30):
                        if command != 0x25 or length < 16:
                            raise RuntimeError('Foreign legacy platform rejected')
                        if struct.unpack_from('<I', commands, offset + 8)[0] > (15 << 16 | 1 << 8):
                            raise RuntimeError('Legacy archive requires newer than iOS15.1')
                        platforms += 1
                    offset += length
            stream.seek(begin + size + size % 2)
    if not objects or not platforms:
        raise RuntimeError('Device platform evidence missing: ' + str(path))
    return {'path': str(path), 'sha256': digest(path), 'bytes': path.stat().st_size,
            'architecture': 'arm64', 'platform': 'iphoneos', 'objects': objects}


def complete_archive(path):
    if not path.exists():
        return False
    try:
        device_archive(path)
        return True
    except (RuntimeError, ValueError, OSError):
        return False


def owned_cohort(path):
    marker = path / 'owner.json'
    return path.is_dir() and not path.is_symlink() and re.fullmatch('[a-f0-9]{64}', path.name) and marker.is_file() and json.loads(marker.read_text()) == {'owner': OWNER, 'fingerprint': path.name}


class BSDInfo(ctypes.Structure):
    _fields_ = [('ids', ctypes.c_uint32 * 12), ('comm', ctypes.c_char * 16),
                ('name', ctypes.c_char * 32), ('state', ctypes.c_uint32 * 6),
                ('seconds', ctypes.c_uint64), ('microseconds', ctypes.c_uint64)]


def occurrence(pid):
    """Native process birth identity; unavailable is unknown, never absent."""
    library = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    library.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
    library.proc_pidinfo.restype = ctypes.c_int
    info = BSDInfo()
    ctypes.set_errno(0)
    count = library.proc_pidinfo(pid, 3, 0, ctypes.byref(info), ctypes.sizeof(info))
    if count == ctypes.sizeof(info) and info.seconds > 0:
        return {'pid': pid, 'seconds': info.seconds, 'microseconds': info.microseconds}
    if ctypes.get_errno() == errno.ESRCH:
        return None
    # Some macOS versions return no errno for an absent PID. Confirm absence
    # separately; permission/probe failures preserve the cohort.
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        pass
    raise RuntimeError('Native process occurrence unavailable; preserve consumer pin')


def pinned(path):
    directory = path / 'consumers'
    if directory.is_symlink():
        raise RuntimeError('Unknown native consumer pin directory preserved')
    if not directory.exists():
        return False
    if not directory.is_dir():
        raise RuntimeError('Unknown native consumer pin directory preserved')
    alive = False
    for pin in directory.iterdir():
        if pin.is_symlink() or not pin.is_file() or pin.stat().st_size > 2048:
            raise RuntimeError('Unknown native consumer pin preserved')
        saved = json.loads(pin.read_text())
        if set(saved) != {'owner', 'fingerprint', 'occurrence'} or saved['owner'] != OWNER or saved['fingerprint'] != path.name:
            raise RuntimeError('Native consumer pin identity changed; preserved')
        native = saved['occurrence']
        if not isinstance(native, dict) or set(native) != {'pid', 'seconds', 'microseconds'} or any(type(value) is not int or value < 0 for value in native.values()) or not 1 <= native['pid'] <= 2147483647 or native['seconds'] < 1 or native['microseconds'] >= 1000000:
            raise RuntimeError('Native consumer occurrence malformed; preserved')
        current = occurrence(native['pid'])
        if current == native:
            alive = True
        else:
            pin.unlink()  # original native PID occurrence exited; PID reuse is not a pin
    return alive


# One-time reuse of the reviewed pre-host-strip Codex compiler workspace.
REUSE_BASELINE_REF = "42d7d1500a39c0c35f90d1353a3951dde8ce7f05"
REUSE_BASELINE_INPUTS = {'packages/mobile-app/native/codex/Cargo.toml.in': '8516ce5a816ecbd6aecda7aae0d87befdb9ec0a2d8fced40a61a4810efe5e4c3', 'packages/mobile-app/native/codex/src/lib.rs': '39f10a0741901534fc831cca9ccd36409437d6ec4c30e9923cb22bcfe5669c2b', 'packages/mobile-app/native/vitre/src/iosMain/kotlin/app/aglit/mobile/AglitVitreHost.kt': '68bb26c095cf9527e9ef799e91690ecf50a7a68536585cee2b3a4bea12161bd6', 'scripts/mobile/build-codex-embed.py': 'b39a313a8258cf3387472f91bd74be041742e33264dbe3760e7c59c8ff420539', 'scripts/mobile/build-vitre-embed.py': 'bbe239e5ceefe8423f8fcb988a38c82261a7f51890d900f9bac62babd9807deb', 'scripts/mobile/cli-proxy-embed/build.py': 'a3c43df1f5c441dc1bb5ae3f467abf7b2fae74b43e73a2f51a14342a4c1930f5', 'scripts/mobile/cli-proxy-embed/main.go': 'd674ead6906aadd935427f5e5db2210168d2d24130da45cc7ced58b940ebba71', 'scripts/mobile/release-native-inputs.py': 'c7d43c52580c2990734d860520912e831cc93ba7fcd6bfa7c84672a047a31eb0'}
HOST_STRIP_SUFFIX = '\n# Rust\'s implicit debug-info stripping can misalign host proc-macro dylibs\n# on newer macOS. Keep host build tools loadable without changing device options.\n[profile.dev.build-override]\nstrip = "none"\n\n[profile.release.build-override]\nstrip = "none"\n'
REUSE_UPSTREAM_PATCHES = {'codex-rs/core/src/realtime_conversation.rs': '1da640880726a205b991ceab2a3ae60b8f8bee1175582d27c875af0f27710d42', 'codex-rs/core/src/tools/mod.rs': '2bb8f780768b8ddd63aebefe9d415d9050c7cb12157ceeac2e2e706bdb02f475', 'codex-rs/core/src/tools/spec_plan.rs': '1d002247237b635636188f8be0420c0a835c78f34a0752052bbb009e86f5d6c8'}
MXC_REUSE_REF = '83f047c1ee95601f8674aee1c16187eea014049d'
MXC_REUSE_INPUTS = {**REUSE_BASELINE_INPUTS,
    'packages/mobile-app/native/codex/Cargo.toml.in': 'c5442113cf90de5a92f575e9a5d0ffe4a24a0df36f93da9997878bd6cf2aaa57',
    'packages/mobile-app/native/codex/src/lib.rs': '3208b1f63a2856c3f29f1b9c12e4df408891a7763642ea0354f881462ea8298d',
    'scripts/mobile/build-codex-embed.py': '42183d9a5082d993cb6373bab70f212304ded2f0498e98d5f02c479b9adb8170',
    'scripts/mobile/release-native-inputs.py': '6c5a9258a15a068c58fe871051642cb6491e845b80536bc5c520cc13abaa4faf'}
MXC_REUSE_PATCHES = {
    'codex-rs/core/src/realtime_conversation.rs': '96b8371e88c5781594a1e0a5a4303f7835b0bff2370ad7db0078b99e390659c7',
    'codex-rs/core/src/tools/mod.rs': '69ed942cc44f94e330125b72bd97b9d6e83cb8faf9b5342d73377a460ab6af6a',
    'codex-rs/core/src/tools/spec_plan.rs': 'c947350699b33a7a3012be0da09a3fa981e5e1f0de50a888eea308df203b4ad6'}

# One-time recovery of the source-identical Dev43 compiler workspace whose
# outer one-hour wait expired. This does not admit another source or toolchain.
TIMEOUT_REUSE_COHORT = '5dc9f34545fed9a1c03d9c06567dc62b821e6e17d3edfa05d1a0335de9b2efb1'
TIMEOUT_REUSE_HELPER = 'e64fc157ae50791dd4b540f9e83ff130b30b4103ad05cb31b02f88a20eca9c2d'
TIMEOUT_REUSE_UPSTREAM = 'e82a89ba1d6a912ba1cc0c28ba67203a792b1f129b20e0b08e5fd53e8300f06b'


def closed_timeout_codex_reuse(previous, identity):
    baseline = {**identity, 'inputs': {**identity['inputs'],
        'scripts/mobile/release-native-inputs.py': TIMEOUT_REUSE_HELPER}}
    if hashlib.sha256(json.dumps(baseline, sort_keys=True).encode()).hexdigest() != previous.name:
        raise RuntimeError('Timed-out cache requires unchanged native source, SDK and toolchains')
    file = previous / 'codex-build.process.json'
    if file.is_symlink() or not file.is_file() or file.stat().st_uid != os.getuid() or not 0 < file.stat().st_size <= 8192:
        raise RuntimeError('Original bounded native builder receipt required')
    original_receipt = file.read_bytes()
    saved = json.loads(original_receipt)
    native, group = saved.get('startedOccurrence'), saved.get('pgid')
    if saved.get('owner') != OWNER or saved.get('returncode') != -15 or saved.get('observedGroupAbsent') is not True or not isinstance(native, dict) or set(native) != {'pid', 'seconds', 'microseconds'} or any(type(v) is not int or v < 0 for v in native.values()) or type(group) is not int or group < 1 or native['pid'] != group or saved.get('pid') != group:
        raise RuntimeError('Original terminated native occurrence required')
    if occurrence(native['pid']) == native:
        raise RuntimeError('Original timed-out builder is still live')
    try:
        os.killpg(group, 0)
    except ProcessLookupError:
        pass
    else:
        raise RuntimeError('Original timed-out native group is live or unknown')

    # Inspect current processes and handles as well as the historical receipt.
    # The admitted producer and its ancestors may name the selected cache in argv.
    ps = subprocess.run(['/bin/ps', '-ww', '-axo', 'pid=,ppid=,args='], capture_output=True, text=True, timeout=15)
    if ps.returncode or ps.stderr.strip() or len(ps.stdout) > 16 * 1024**2:
        raise RuntimeError('Native process inventory unavailable')
    rows = [row.strip().split(None, 2) for row in ps.stdout.splitlines()]
    rows = [row for row in rows if len(row) == 3]
    parents = {int(row[0]): int(row[1]) for row in rows}
    admitted, cursor = set(), os.getpid()
    for _ in range(64):
        if cursor <= 1:
            break
        if cursor in admitted or cursor not in parents:
            raise RuntimeError('Original producer ancestry unavailable')
        admitted.add(cursor)
        cursor = parents[cursor]
    else:
        raise RuntimeError('Native producer ancestry exceeded bound')
    matches = [int(row[0]) for row in rows if previous.name in row[2] and int(row[0]) not in admitted]
    opened = subprocess.run(['/usr/sbin/lsof', '-nP', '-Fpn'], capture_output=True, text=True, timeout=60)
    if opened.returncode or opened.stderr.strip() or len(opened.stdout) > 16 * 1024**2:
        raise RuntimeError('Native open-file inventory unavailable')
    handles = [line[1:] for line in opened.stdout.splitlines() if line.startswith('n') and previous.name in Path(line[1:]).parts]
    if matches or handles:
        raise RuntimeError('Timed-out native workspace still has a process or open handle')

    upstream = previous / 'codex/codex-upstream'
    git = lambda args: output(['git', '-C', str(upstream), *args])
    revision = git(['rev-parse', 'HEAD'])
    modified = sorted(git(['diff', '--no-ext-diff', '--name-only']).splitlines())
    untracked = sorted(git(['ls-files', '--others', '--exclude-standard']).splitlines())
    if revision != '6ff1e1ca3b30fc8b914720681fcf5fe62e95f856' or len(modified) + len(untracked) > 64:
        raise RuntimeError('Pinned timed-out upstream changed')
    hashes = {}
    for name in modified + untracked:
        source = upstream / name
        if source.is_symlink() or not source.is_file() or source.resolve() != source or source.stat().st_uid != os.getuid() or source.stat().st_size > 8 * 1024**2:
            raise RuntimeError('Original bounded upstream source required')
        hashes[name] = digest(source)
    snapshot = {'upstreamRevision': revision, 'modified': modified,
                'untracked': untracked, 'upstreamFileHashes': hashes}
    source_sha = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
    if source_sha != TIMEOUT_REUSE_UPSTREAM:
        raise RuntimeError('Reviewed timed-out upstream transforms changed')
    for name in ['codex', 'cargo-cache', 'rust-target']:
        directory = previous / name
        if directory.is_symlink() or not directory.is_dir() or directory.stat().st_uid != os.getuid():
            raise RuntimeError('Original owned compiler directories required')
    if file.is_symlink() or file.read_bytes() != original_receipt:
        raise RuntimeError('Original terminated receipt changed during admission')
    return {'cohort': str(previous), 'baselineRef': '7ada25d0c0d538c16819b93de19335f62f15c1b3',
            'originalFingerprint': previous.name, 'originalProcessReceiptSha256': hashlib.sha256(original_receipt).hexdigest(),
            'upstreamSnapshotSha256': source_sha,
            'closedNativeInventory': {'originalGroup': group,
                'cohortProcesses': matches, 'cohortOpenHandles': handles}}


def closed_codex_reuse(previous, cohorts, identity):
    previous = previous.absolute()
    if previous != previous.resolve() or previous.parent != cohorts or not owned_cohort(previous):
        raise RuntimeError('Exact owned sibling Codex cohort required')
    if previous.stat().st_uid != os.getuid() or (previous / 'manifest.json').exists() or pinned(previous):
        raise RuntimeError('Only an unpinned failed native cohort may supply a compiler cache')
    if previous.name == TIMEOUT_REUSE_COHORT:
        return closed_timeout_codex_reuse(previous, identity)
    mxc_recovery = previous.name == 'f9385e2252f323f133447ea41c8011dc06a62183205492d3fc338a6831770cfd'
    baseline_inputs = MXC_REUSE_INPUTS if mxc_recovery else REUSE_BASELINE_INPUTS
    baseline_ref = MXC_REUSE_REF if mxc_recovery else REUSE_BASELINE_REF
    upstream_patches = MXC_REUSE_PATCHES if mxc_recovery else REUSE_UPSTREAM_PATCHES
    baseline = {**identity, 'inputs': baseline_inputs}
    if hashlib.sha256(json.dumps(baseline, sort_keys=True).encode()).hexdigest() != previous.name:
        raise RuntimeError('Frozen baseline source/toolchain identity differs from previous cohort')
    changed = {name for name in set(identity['inputs']) | set(baseline_inputs)
               if identity['inputs'].get(name) != baseline_inputs.get(name)}
    if mxc_recovery:
        if changed != {'scripts/mobile/build-codex-embed.py', 'scripts/mobile/release-native-inputs.py'} or identity['inputs']['scripts/mobile/build-codex-embed.py'] != '7c6a97592cacb81772ce08d82e57d79c116599a135e13b4168bea5c8a092e26a':
            raise RuntimeError('Codex cache reuse permits only the reviewed MXC portability and admission changes')
    else:
        if changed != {'packages/mobile-app/native/codex/Cargo.toml.in', 'scripts/mobile/release-native-inputs.py'}:
            raise RuntimeError('Codex cache reuse permits only the reviewed host-strip and admission changes')
        template = (ROOT / 'packages/mobile-app/native/codex/Cargo.toml.in').read_text()
        if not template.endswith(HOST_STRIP_SUFFIX) or hashlib.sha256(template[:-len(HOST_STRIP_SUFFIX)].encode()).hexdigest() != REUSE_BASELINE_INPUTS['packages/mobile-app/native/codex/Cargo.toml.in']:
            raise RuntimeError('Unexpected Cargo source delta')
    def receipt(name):
        file = previous / name
        if file.is_symlink() or not file.is_file() or file.stat().st_uid != os.getuid() or file.stat().st_size > 8192:
            raise RuntimeError('Owned bounded Codex closure receipt required')
        return json.loads(file.read_text()), digest(file)
    original, original_sha = receipt('codex-build.process.json')
    proof, proof_sha = receipt('closed-codex-build-proof.json')
    if original.get('owner') != OWNER or original.get('returncode') in (None, 0) or original.get('observedGroupAbsent') is not True:
        raise RuntimeError('Original failed Codex builder has not closed')
    if set(proof) != {'version', 'baselineRef', 'groups'} or proof['version'] != 1 or proof['baselineRef'] != baseline_ref or not 1 <= len(proof['groups']) <= 4:
        raise RuntimeError('Explicit reviewed Codex proof closure required')
    groups = [{'pgid': original['pgid'], 'occurrence': original['startedOccurrence']}] + proof['groups']
    for group in groups:
        native = group.get('occurrence')
        if set(group) != {'pgid', 'occurrence'} or not isinstance(native, dict) or set(native) != {'pid', 'seconds', 'microseconds'} or any(type(v) is not int or v < 0 for v in native.values()) or type(group['pgid']) is not int or group['pgid'] < 1:
            raise RuntimeError('Malformed native group closure')
        if occurrence(native['pid']) == native:
            raise RuntimeError('Codex cache owner still live')
        try:
            os.killpg(group['pgid'], 0)
        except ProcessLookupError:
            pass
        else:
            raise RuntimeError('Codex native group still live or unknown')
    upstream = previous / 'codex/codex-upstream'
    revision = '6ff1e1ca3b30fc8b914720681fcf5fe62e95f856' if mxc_recovery else 'be2951ea34f0d295ed0becf97079f92fa5f6950e'
    if output(['git', '-C', str(upstream), 'rev-parse', 'HEAD']) != revision:
        raise RuntimeError('Pinned Codex upstream changed')
    if set(output(['git', '-C', str(upstream), 'diff', '--name-only']).splitlines()) != set(upstream_patches) or output(['git', '-C', str(upstream), 'ls-files', '--others', '--exclude-standard']):
        raise RuntimeError('Unreviewed Codex workspace changes preserved')
    if any(digest(upstream / name) != expected for name, expected in upstream_patches.items()):
        raise RuntimeError('Reviewed mobile upstream patches changed')
    for name in ['codex', 'cargo-cache', 'rust-target']:
        path = previous / name
        if path.is_symlink() or not path.is_dir() or path.stat().st_uid != os.getuid():
            raise RuntimeError('Owned original Codex compiler directories required')
    return {'cohort': str(previous), 'baselineRef': baseline_ref,
            'originalFingerprint': previous.name, 'originalProcessReceiptSha256': original_sha,
            'closedProofSha256': proof_sha, 'upstreamPatches': upstream_patches}

def consumer_pin(path, native):
    directory = path / 'consumers'
    directory.mkdir(exist_ok=True)
    if directory.is_symlink():
        raise RuntimeError('Unknown native consumer pin directory preserved')
    pin = directory / (str(native['pid']) + '-' + os.urandom(16).hex() + '.json')
    with pin.open('x') as stream:
        json.dump({'owner': OWNER, 'fingerprint': path.name, 'occurrence': native}, stream)
    return str(pin)


def remove_owned_cohort(path):
    # Go module caches deliberately use read-only directories. Normalize only
    # owner write permission before deletion, so rmtree cannot leave a cohort
    # without its manifest/owner marker after hitting those directories.
    if not owned_cohort(path):
        raise RuntimeError('Owned native cache cohort required')
    native = path.stat()
    directories = []
    def unreadable(error):
        raise RuntimeError('Unreadable native cache preserved') from error
    for directory, children, files in os.walk(path, followlinks=False, onerror=unreadable):
        for entry in [Path(directory)] + [Path(directory) / name for name in children + files]:
            value = entry.lstat()
            if value.st_uid != os.getuid() or value.st_dev != native.st_dev:
                raise RuntimeError('Unknown native cache ownership preserved')
        directories.append(Path(directory))
    for directory in directories:
        directory.chmod(directory.stat().st_mode | 0o200)
    shutil.rmtree(path)


def closed_incomplete_cohort(path):
    """True only when an incomplete owned cohort provably has no live writer.

    An interrupted build (disk reserve stop, cancellation, reboot) leaves a
    cohort without manifest.json. Every recorded builder must be gone (its
    original process occurrence absent and its process group absent), no
    consumer pin may be live, and no running process may reference the cohort
    path (detached Gradle/Kotlin/Cargo daemons run in other groups). Anything
    unknown keeps the cohort preserved.
    """
    if not owned_cohort(path) or (path / 'manifest.json').exists():
        return False
    try:
        if pinned(path):
            return False
        for receipt_path in sorted(path.glob('*.process.json')):
            if receipt_path.is_symlink() or not receipt_path.is_file() or receipt_path.stat().st_size > 8192 or receipt_path.stat().st_uid != os.getuid():
                return False
            receipt = json.loads(receipt_path.read_text())
            native, group = receipt.get('startedOccurrence'), receipt.get('pgid')
            if receipt.get('owner') != OWNER or not isinstance(native, dict) or type(native.get('pid')) is not int or type(group) is not int or group < 1:
                return False
            if occurrence(native['pid']) == native:
                return False
            try:
                os.killpg(group, 0)
                return False
            except ProcessLookupError:
                pass
        listing = subprocess.run(['/bin/ps', '-axww', '-o', 'pid=,command='], stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, text=True, timeout=30, check=True).stdout
        for line in listing.splitlines():
            pid, _, command = line.strip().partition(' ')
            if pid.isdigit() and int(pid) != os.getpid() and str(path) in command:
                return False
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        return False
    return True


def retire_closed_incomplete_cohort(path):
    print(json.dumps({'kind': 'aglit-native-cohort-retired-v1', 'cohort': path.name,
                      'reason': 'incomplete cohort with closed builders and no live references'}), file=sys.stderr, flush=True)
    remove_owned_cohort(path)


def prune(cohorts, current):
    completed, incomplete = [], []
    for path in cohorts.iterdir():
        if path == current:
            continue
        if not owned_cohort(path):
            raise RuntimeError('Unknown native cache cohort preserved: ' + str(path))
        if (path / 'manifest.json').is_file():
            completed.append(path)
        elif closed_incomplete_cohort(path):
            retire_closed_incomplete_cohort(path)  # proven closed failed build; never reusable as-is
        else:
            incomplete.append(path)  # never infer orphan compiler closure from helper exit
    completed.sort(key=lambda path: (path / 'manifest.json').stat().st_mtime, reverse=True)
    # Two completed cohorts plus at most one protected failed cohort fit the
    # normal budget. During recovery, two failed cohorts plus this attempt also
    # fit. Further failures require explicit owner/native-closure reconciliation.
    while len(completed) > 1 or len(completed) + len(incomplete) + 1 > 3:
        candidate = next((path for path in reversed(completed) if not pinned(path)), None)
        if candidate is None:
            raise RuntimeError('Native cohort capacity protected by consumers/incomplete builds; verify native closure before explicit retirement')
        remove_owned_cohort(candidate)
        completed.remove(candidate)


def native_source_inputs(root=ROOT, source_ref=None):
    """Read the same source closure used by native admission; never build or reserve caches."""
    fixed = ['packages/runtime-api/provider/codex-release.json',
             'packages/mobile-app/native/project-smb/go.mod', 'packages/mobile-app/native/project-smb/go.sum',
             'scripts/mobile/release-native-inputs.py', 'scripts/mobile/build-codex-embed.py',
             'scripts/mobile/build-vitre-embed.py']
    fixed += ['scripts/codex/' + name for name in ['patch-native-memories.py',
              'native-memory-backend.rs', 'native-memory-reader.rs',
              'native-memory-service.rs', 'native-memory-cli.rs', 'native-memory-idle.rs']]
    directories = ['scripts/mobile/cli-proxy-embed', 'packages/mobile-app/native/project-smb', 'packages/mobile-app/native/codex',
                   'packages/mobile-app/native/vitre']
    suffixes = ['.py', '.go', '.rs', '.kt', '.toml', '.in', '.lock']
    if source_ref is not None:
        if not re.fullmatch(r'[a-f0-9]{40}', source_ref):
            raise RuntimeError('Exact committed source revision required')
        actual = output(['git', '-C', str(root), 'rev-parse', '--verify', source_ref + '^{commit}'])
        if actual != source_ref:
            raise RuntimeError('Exact committed source revision required')
        names = subprocess.check_output(['git', '-C', str(root), 'ls-tree', '-r', '-z',
                 '--name-only', source_ref, '--', *fixed, *directories]).decode().split('\0')
        selected = set(fixed)
        for name in filter(None, names):
            for directory in directories:
                if name.startswith(directory + '/'):
                    relative = Path(name).relative_to(directory)
                    if relative.suffix in suffixes and not any(part in ['target', '__pycache__'] for part in relative.parts):
                        selected.add(name)
        return {name: hashlib.sha256(subprocess.check_output(['git', '-C', str(root), 'show', source_ref + ':' + name])).hexdigest()
                for name in sorted(selected)}
    sources = [root / name for name in fixed]
    for directory in directories:
        source = root / directory
        sources += [p for p in source.rglob('*') if p.is_file() and p.suffix in suffixes
                    and not any(part in ['target', '__pycache__'] for part in p.relative_to(source).parts)]
    return {str(path.relative_to(root)): digest(path) for path in sorted(set(sources))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache-root', type=Path, required=True)
    parser.add_argument('--reuse-completed-components', type=Path,
                        help='Reuse unchanged browser/OAuth device artifacts from an owned completed cohort')
    parser.add_argument('--proxy-source-archive', type=Path, default=Path.home() / '.aglit-ai/toolchains/cliproxyapi-ceb045a129d43f805e93a5e4aef3a59b108f34f7.tar.gz')
    parser.add_argument('--go', type=Path)
    parser.add_argument('--consumer-pid', type=int, default=os.getppid())
    parser.add_argument('--java-home', type=Path)
    parser.add_argument('--reuse-closed-codex-build', type=Path)
    parser.add_argument('--reuse-failed-cargo-cache', type=Path,
                        help='Move only Cargo downloads from an explicitly closed failed sibling cohort')
    args = parser.parse_args()
    cache = args.cache_root.absolute()
    if cache != cache.resolve() or cache == ROOT or ROOT in cache.parents:
        raise RuntimeError('Use an owned non-symlink cache outside the source checkout')
    cache.mkdir(parents=True, exist_ok=True)
    marker = cache / 'owner.json'
    if not marker.exists():
        if any(cache.iterdir()):
            raise RuntimeError('Empty or owner-marked native cache required')
        marker.write_text(json.dumps({'owner': OWNER}) + '\n')
    if marker.is_symlink() or json.loads(marker.read_text()) != {'owner': OWNER}:
        raise RuntimeError('Native cache owner changed')
    with (cache / 'build.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        signal.signal(signal.SIGTERM, stop_signal)
        if args.consumer_pid < 1:
            raise RuntimeError('Live native consumer PID required')
        consumer = occurrence(args.consumer_pid)
        if consumer is None:
            raise RuntimeError('Native consumer already exited')
        go = str(args.go or os.environ.get('AGLIT_MOBILE_GO') or Path.home() / '.aglit-ai/toolchains/go1.26.10/bin/go')
        os.environ['PATH'] = str(Path.home() / '.cargo/bin') + os.pathsep + os.environ['PATH']
        if not go or output([go, 'version']) != 'go version go1.26.10 darwin/arm64':
            raise RuntimeError('Provision official Go1.26.10 darwin-arm64; pass --go /owned/go/bin/go')
        java = str(args.java_home or os.environ.get('JAVA_HOME') or output(['/usr/libexec/java_home', '-v', '21']))
        java_version = output([str(Path(java) / 'bin/java'), '-version'])
        if not re.search(r'version "21(?:\.|\")', java_version):
            raise RuntimeError('Provision JDK21 and pass --java-home /owned/jdk/Contents/Home')
        rust_version = output(['rustup', 'run', '1.95.0', 'rustc', '--version'])
        if not rust_version.startswith('rustc 1.95.0 '):
            raise RuntimeError('Provision Rust1.95.0')
        if 'aarch64-apple-ios' not in output(['rustup', 'target', 'list', '--installed', '--toolchain', '1.95.0']).splitlines():
            raise RuntimeError('Provision Rust1.95.0 target aarch64-apple-ios')
        sdk = output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-version'])
        sdk_path = output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-path'])
        if not Path(sdk_path).is_absolute() or not (Path(sdk_path) / 'SDKSettings.plist').is_file():
            raise RuntimeError('Installed iPhone device SDK path required')
        sdk_build = output(['xcodebuild', '-version'])
        archive = args.proxy_source_archive.resolve(strict=True)
        if digest(archive) != 'f4d23cd79d113a7ecbfe6964c6d2712ae75f7997b998990168815f72beccfdb1':
            raise RuntimeError('Pinned CLIProxyAPI8.0.39 source archive required')
        inputs = native_source_inputs()
        identity = {'inputs': inputs, 'rust': rust_version, 'go': output([go, 'version']), 'java': java_version, 'sdk': sdk, 'sdkPath': sdk_path, 'xcode': sdk_build, 'target': 'iphoneos-arm64-15.1'}
        fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
        cohorts = cache / 'cohorts'; cohorts.mkdir(exist_ok=True)
        reuse = closed_codex_reuse(args.reuse_closed_codex_build, cohorts, identity) if args.reuse_closed_codex_build else None
        current = cohorts / fingerprint
        components = None
        if args.reuse_completed_components:
            prior_path = args.reuse_completed_components.absolute()
            prior = prior_path.parent
            if prior_path.name != 'manifest.json' or prior_path != prior_path.resolve() or prior.parent != cohorts or not owned_cohort(prior):
                raise RuntimeError('Exact owned completed sibling native manifest required')
            saved = json.loads(prior_path.read_text())
            original_identity = saved['inputs']
            if saved.get('owner') != OWNER or saved.get('fingerprint') != prior.name or hashlib.sha256(json.dumps(original_identity, sort_keys=True).encode()).hexdigest() != prior.name:
                raise RuntimeError('Completed native source identity changed')
            codex_only = {'scripts/mobile/build-codex-embed.py', 'scripts/mobile/release-native-inputs.py',
                          'scripts/codex/patch-native-memories.py', 'scripts/codex/native-memory-backend.rs',
                          'scripts/codex/native-memory-reader.rs', 'scripts/codex/native-memory-service.rs',
                          'scripts/codex/native-memory-cli.rs', 'scripts/codex/native-memory-idle.rs'}
            strip_codex = lambda value: {**value, 'inputs': {key: item for key, item in value['inputs'].items()
                if key not in codex_only and not key.startswith('packages/mobile-app/native/codex/')}}
            if strip_codex(original_identity) != strip_codex(identity):
                raise RuntimeError('Browser/OAuth source, toolchain or SDK changed')
            for key, relative in [('vitre', 'vitre/aglit-vitre-embed/build/bin/iosArm64/debugFramework/AglitVitre.framework/AglitVitre'), ('proxy', 'proxy/aglit-oauth-proxy-device-arm64.a')]:
                artifact = saved['artifacts'][key]
                if artifact['path'] != str(prior / relative) or device_archive(Path(artifact['path'])) != artifact:
                    raise RuntimeError('Completed native component custody changed')
            components = {'sourceManifest': str(prior_path), 'sourceManifestSha256': digest(prior_path),
                          'artifacts': {key: saved['artifacts'][key] for key in ['vitre', 'proxy']}}
            component_pin = Path(consumer_pin(prior, consumer))
            atexit.register(lambda: component_pin.unlink(missing_ok=True))
        if current.exists() and not owned_cohort(current):
            raise RuntimeError('Unknown native cohort preserved')
        if current.exists() and not (current / 'manifest.json').exists():
            # A proven-closed interrupted build is rebuilt from a fresh cohort;
            # one without closure proof stays preserved for explicit review.
            if not closed_incomplete_cohort(current):
                raise RuntimeError('Incomplete native cohort preserved; verify native child-group closure before explicit retirement: ' + str(current))
            retire_closed_incomplete_cohort(current)
        prune(cohorts, current)
        current.mkdir(exist_ok=True)
        (current / 'owner.json').write_text(json.dumps({'owner': OWNER, 'fingerprint': fingerprint}) + '\n')
        if components and not args.reuse_failed_cargo_cache and not (current / 'manifest.json').exists():
            # Reuse only public Cargo downloads from the admitted completed cohort.
            # APFS clones remain independent on write; no compiled object, patched
            # upstream checkout, root Cargo config, credential or cache DB is copied.
            downloads = prior / 'cargo-cache'
            seeded = []
            for relative in ['registry', 'git/db']:
                source = downloads / relative
                destination = current / 'cargo-cache' / relative
                if source.exists():
                    if downloads.is_symlink() or source.is_symlink() or source.resolve() != source or not source.is_dir() or source.stat().st_uid != os.getuid() or destination.exists():
                        raise RuntimeError('Owned independent Cargo download seed required')
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    subprocess.run(['/bin/cp', '-cRP', str(source), str(destination)], check=True)
                    seeded.append(relative)
            if seeded:
                (current / 'cargo-download-seed.json').write_text(json.dumps({
                    'sourceManifest': components['sourceManifest'],
                    'sourceManifestSha256': components['sourceManifestSha256'],
                    'directories': seeded, 'method': 'APFS copy-on-write clone',
                    'scope': 'Public registry and Git object downloads only; native code rebuilt and inspected'}) + '\n')
        if args.reuse_failed_cargo_cache:
            previous = args.reuse_failed_cargo_cache.absolute()
            if previous != previous.resolve() or previous.parent != cohorts or previous == current or not owned_cohort(previous) or (previous / 'manifest.json').exists() or pinned(previous):
                raise RuntimeError('Unpinned failed sibling cohort required for Cargo download recovery')
            receipt_path = previous / 'codex-build.process.json'
            if receipt_path.is_symlink() or not receipt_path.is_file() or receipt_path.stat().st_size > 8192 or receipt_path.stat().st_uid != os.getuid():
                raise RuntimeError('Owned failed builder receipt required')
            receipt = json.loads(receipt_path.read_text())
            native = receipt.get('startedOccurrence')
            group = receipt.get('pgid')
            if receipt.get('owner') != OWNER or type(receipt.get('returncode')) is not int or receipt['returncode'] == 0 or receipt.get('observedGroupAbsent') is not True or not isinstance(native, dict) or type(native.get('pid')) is not int or type(group) is not int or group < 1:
                raise RuntimeError('Failed Cargo builder closure required')
            if occurrence(native['pid']) == native:
                raise RuntimeError('Original Cargo builder still live')
            try:
                os.killpg(group, 0)
            except ProcessLookupError:
                pass
            else:
                raise RuntimeError('Original Cargo process group still live or unknown')
            downloads, destination = previous / 'cargo-cache', current / 'cargo-cache'
            if downloads.is_symlink() or not downloads.is_dir() or downloads.stat().st_uid != os.getuid() or destination.exists():
                raise RuntimeError('Owned unused Cargo download cache required')
            # Cargo validates registry checksums and pinned Git revisions again.
            # Never transfer compiled archives, source transforms or manifests.
            downloads.rename(destination)
            (current / 'cargo-download-recovery.json').write_text(json.dumps({
                'previousCohort': str(previous), 'builderReceiptSha256': digest(receipt_path),
                'scope': 'Cargo downloads only; native code rebuilt and inspected'}) + '\n')
        prune(cohorts, current)
        codex = current / 'rust-target/aarch64-apple-ios/release/libaglit_mobile_codex.a'
        framework = current / 'vitre/aglit-vitre-embed/build/bin/iosArm64/debugFramework/AglitVitre.framework'
        proxy = current / 'proxy/aglit-oauth-proxy-device-arm64.a'
        quoted = lambda path: '"' + str(path).replace('\\', '\\\\').replace('"', '\\"') + '"'
        settings = {
            'AGLIT_MOBILE_CODEX_LDFLAGS': quoted(codex) + ' -lresolv -liconv -framework Security -framework SystemConfiguration -framework CFNetwork',
            'AGLIT_MOBILE_CODEX_SWIFT_FLAGS': '-D AGLIT_CODEX_EMBEDDED',
            'AGLIT_MOBILE_VITRE_LDFLAGS': '-framework AglitVitre',
            'AGLIT_MOBILE_VITRE_SWIFT_FLAGS': '-D AGLIT_VITRE_EMBEDDED',
            'AGLIT_MOBILE_PROXY_LDFLAGS': quoted(proxy) + ' -framework Foundation -framework CoreFoundation -framework Security -lresolv',
            'AGLIT_MOBILE_PROXY_SWIFT_FLAGS': '-D AGLIT_PROXY_EMBEDDED',
            'FRAMEWORK_SEARCH_PATHS': '$(inherited) ' + quoted(framework.parent),
        }
        manifest_path = current / 'manifest.json'
        if manifest_path.exists():
            manifest = json.loads(manifest_path.read_text())
            if manifest['fingerprint'] != fingerprint or manifest.get('owner') != OWNER or manifest.get('xcodebuildArgs') != [key + '=' + value for key, value in settings.items()] or {key: value.get('path') for key, value in manifest.get('artifacts', {}).items()} != {'codex': str(codex), 'vitre': str(framework / 'AglitVitre'), 'proxy': str(proxy)}:
                raise RuntimeError('Native manifest identity changed')
            for saved in manifest['artifacts'].values():
                actual = device_archive(Path(saved['path']))
                if actual != saved:
                    raise RuntimeError('Cached native artifact changed; preserve and inspect cohort')
            if occurrence(args.consumer_pid) != consumer:
                raise RuntimeError('Native archive consumer changed')
            manifest['consumerPinPath'] = consumer_pin(current, consumer)
            print(json.dumps(manifest)); return
        device_sdk = output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-path'])
        device_clang = output(['xcrun', '--sdk', 'iphoneos', '--find', 'clang'])
        env = {**os.environ, 'JAVA_HOME': java, 'RUSTUP_TOOLCHAIN': '1.95.0', 'IPHONEOS_DEPLOYMENT_TARGET': '15.1',
               # An inherited macOS SDKROOT makes Rust C dependencies compile iOS
               # targets against desktop headers even with DEVELOPER_DIR set.
               'SDKROOT': sdk_path,
               'PATH': str(Path(java) / 'bin') + os.pathsep + os.environ['PATH'],
               'GRADLE_USER_HOME': str(current / 'gradle-cache'), 'KONAN_DATA_DIR': str(current / 'konan-cache'),
               'CARGO_HOME': str(current / 'cargo-cache'), 'CARGO_TARGET_DIR': str(current / 'rust-target'),
               # /usr/bin/python3 can supply a macOS SDKROOT. Pin the device
               # compiler explicitly rather than inheriting that host default.
               'SDKROOT': device_sdk, 'CC_aarch64_apple_ios': device_clang,
               'CXX_aarch64_apple_ios': output(['xcrun', '--sdk', 'iphoneos', '--find', 'clang++'])}
        # Cargo/rustup executables remain installed toolchain inputs; Cargo registry
        # and all native compiler outputs belong to this bounded cohort.
        if not complete_archive(codex):
            codex_build = Path(reuse['cohort']) if reuse else current
            codex_env = {**env, 'CARGO_HOME': str(codex_build / 'cargo-cache'), 'CARGO_TARGET_DIR': str(codex_build / 'rust-target')}
            # Invoke the actual reviewed builder/template again; a proof binary is not admission.
            run_builder([sys.executable, str(ROOT / 'scripts/mobile/build-codex-embed.py'), '--build-dir', str(codex_build / 'codex'), '--target', 'aarch64-apple-ios', '--release'], current / 'codex-build.log', codex_env)
            if reuse:
                built = codex_build / 'rust-target/aarch64-apple-ios/release/libaglit_mobile_codex.a'
                inspected = device_archive(built)
                codex.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(built, codex)
                if digest(codex) != inspected['sha256']:
                    raise RuntimeError('Rebuilt Codex archive changed during copy')
        if not complete_archive(framework / 'AglitVitre'):
            if components:
                framework.parent.mkdir(parents=True, exist_ok=True)
                shutil.copytree(Path(components['artifacts']['vitre']['path']).parent, framework, symlinks=True)
                if digest(framework / 'AglitVitre') != components['artifacts']['vitre']['sha256']:
                    raise RuntimeError('Copied browser device artifact changed')
            else:
                run_builder([sys.executable, str(ROOT / 'scripts/mobile/build-vitre-embed.py'), '--build-dir', str(current / 'vitre'), '--device'], current / 'vitre-build.log', env)
        if not complete_archive(proxy):
            if (current / 'proxy').exists():
                shutil.rmtree(current / 'proxy')  # Go's exact source expansion requires a fresh directory.
            if components:
                proxy.parent.mkdir(parents=True)
                shutil.copyfile(components['artifacts']['proxy']['path'], proxy)
                if digest(proxy) != components['artifacts']['proxy']['sha256']:
                    raise RuntimeError('Copied OAuth device artifact changed')
            else:
                run_builder([sys.executable, str(ROOT / 'scripts/mobile/cli-proxy-embed/build.py'), '--source-archive', str(archive), '--go', go, '--output', str(current / 'proxy'), '--cache-root', str(current / 'go-cache'), '--target', 'device'], current / 'proxy-build.log', env)
        artifacts = {'codex': device_archive(codex), 'vitre': device_archive(framework / 'AglitVitre'), 'proxy': device_archive(proxy)}
        manifest = {'version': 1, 'owner': OWNER, 'fingerprint': fingerprint, 'target': 'iphoneos', 'architecture': 'arm64', 'minimumIOS': '15.1',
                    'manifestPath': str(manifest_path), 'artifacts': artifacts, 'inputs': identity, **({'codexBuildReuse': reuse} if reuse else {}),
                    **({'completedComponentReuse': components} if components else {}),
                    'xcodebuildArgs': [key + '=' + value for key, value in settings.items()]}
        temporary = current / 'manifest.json.partial'
        temporary.write_text(json.dumps(manifest, indent=2) + '\n')
        temporary.replace(manifest_path)
        prune(cohorts, current)
        if occurrence(args.consumer_pid) != consumer:
            raise RuntimeError('Native archive consumer changed')
        manifest['consumerPinPath'] = consumer_pin(current, consumer)
        print(json.dumps(manifest))


if __name__ == '__main__':
    try:
        if sys.argv[1:2] == ['--source-inputs-only']:
            parser = argparse.ArgumentParser(description='Read-only native source inventory')
            parser.add_argument('--source-inputs-only', action='store_true', required=True)
            parser.add_argument('--source-ref')
            args = parser.parse_args()
            print(json.dumps({'version': 1, 'inputs': native_source_inputs(source_ref=args.source_ref)}, sort_keys=True))
        else:
            main()
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        print('Native release inputs unavailable: ' + str(error), file=sys.stderr)
        sys.exit(1)
