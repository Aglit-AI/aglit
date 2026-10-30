#!/usr/bin/env python3
"""Seal one AAB only from its actual successful original Darwin producer.

No retirement, restoration, upload or legacy-adoption command is provided.
"""
import argparse
import calendar
import ctypes
import hashlib
import importlib.abc
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import stat
import sys
import time

sys.dont_write_bytecode = True
POLICY = 'original-android-copied-bundle-custody-v1'
ABI = 'aglit-native-output-tree-custody-v1'
SHA = re.compile(r'[a-f0-9]{64}')
UUID = re.compile(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}')


def need(ok, message):
    if not ok:
        raise RuntimeError(message)


def source_bytes(path):
    value = path.lstat()
    need(path.resolve() == path and stat.S_ISREG(value.st_mode)
         and value.st_uid == os.getuid() and value.st_nlink == 1
         and not value.st_flags and not value.st_mode & 0o022
         and 0 < value.st_size < 256 * 1024, 'Original native helper required')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    stamp = lambda s: (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_gid,
                       s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_flags)
    try:
        raw = os.read(fd, 256 * 1024)
        need(len(raw) == value.st_size and stamp(value) == stamp(os.fstat(fd))
             == stamp(path.lstat()), 'Original native helper changed')
        return raw, stamp(value)
    finally:
        os.close(fd)


def load_mobile(root):
    path = root / 'packages/mobile-app/scripts/ios-copied-archive-custody.py'
    raw, original = source_bytes(path)

    class FrozenSource(importlib.abc.SourceLoader):
        def get_filename(self, fullname):
            return str(path)

        def get_data(self, name):
            need(name == str(path), 'Unknown native source read')
            return raw

        def set_data(self, *_args, **_kwargs):
            raise RuntimeError('Native bytecode writes forbidden')

    spec = importlib.util.spec_from_loader('aglit_original_mobile_custody', FrozenSource())
    mobile = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mobile)
    core, creator = mobile.load_core(root)
    need(source_bytes(path) == (raw, original), 'Original mobile custody changed')
    return mobile, core, {'mobileHelperSha256': hashlib.sha256(raw).hexdigest(),
                          'nativeCore': creator}


def original_build(mobile, core, root, capsule):
    release = Path.home() / '.aglit-ai/pipelines/release-artifacts'
    need(capsule.parent == release / '.package-operations'
         and UUID.fullmatch(capsule.name), 'Original mobile allocation required')
    core.canon(capsule.parent, True)
    core.canon(capsule, True)
    raw, op = core.held_record(capsule / 'operation.json', 16384)
    built_raw, built = core.held_record(capsule / 'built-package-receipt.json', 16384)
    known = {'version', 'retentionPolicy', 'nativeChildren', 'copiedBundlePolicy', 'bundleNativeOwner',
             'id', 'action', 'platform', 'sourceRoot', 'source', 'marketingVersion', 'outputDirectory',
             'artifact', 'stateFile', 'createdAt', 'owner', 'previousReceiptSha256', 'state',
             'selectedReceiptSha256', 'selectedReceiptPublished', 'finishedAt',
             'nativeDescendantClosureVerified', 'ownedNativeCommandGroupsClosed'}
    need(set(op) == known and op.get('version') == 2 and op.get('id') == capsule.name
         and op.get('action') == 'build' and op.get('platform') == 'android'
         and op.get('retentionPolicy') is None
         and op.get('state') == 'built' and op.get('selectedReceiptPublished') is True
         and op.get('ownedNativeCommandGroupsClosed') is True
         and op.get('nativeDescendantClosureVerified') is False
         and op.get('copiedBundlePolicy') == POLICY
         and op.get('sourceRoot') == str(root), 'Actual successful Android producer required')
    need(set(built) == {'source', 'version', 'platform', 'directory', 'artifact', 'sha256'}
         and built['platform'] == 'android' and re.fullmatch(r'[a-f0-9]{40}', built['source'])
         and re.fullmatch(r'\d+\.\d+\.\d+', built['version'])
         and SHA.fullmatch(built['sha256'])
         and op.get('selectedReceiptSha256') == mobile.digest(built_raw),
         'Original Android receipt required')
    output = Path(built['directory'])
    need(output.parent == release / 'android' and (output.name == 'current' or UUID.fullmatch(output.name))
         and built['artifact'] == str(output / 'app-release.aab')
         and op.get('outputDirectory') == str(output) and op.get('artifact') == built['artifact']
         and op.get('source') == built['source'] and op.get('marketingVersion') == built['version']
         and op.get('stateFile') == str(root / '.deploy-state/mobile-app-android-package.json'),
         'Exact original Android output required')
    children = op.get('nativeChildren')
    need(isinstance(children, list) and 0 < len(children) <= 4,
         'Original Android native command slots required')
    for child in children:
        need(type(child.get('pid')) is int and 1 < child['pid'] <= 2147483647
             and child.get('isolatedProcessGroup') is True and child.get('exitCode') == 0
             and child.get('groupAbsent') is True and mobile.group_absent(child['pid']),
             'Original Android command group remains unclosed')
    return {'raw': raw, 'op': op, 'builtRaw': built_raw, 'built': built,
            'output': output, 'artifact': output / 'app-release.aab'}


def original_node(core, parent):
    # argv[0] may only be "node" when pnpm starts a script. Resolve the actual
    # original process image through the kernel rather than PATH or caller input.
    native = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True).proc_pidpath
    native.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    native.restype = ctypes.c_int
    buffer = ctypes.create_string_buffer(4096)
    need(native(parent['pid'], buffer, len(buffer)) > 0
         and core.occurrence(parent['pid']) == parent, 'Original Node process image unavailable')
    result = Path(buffer.value.decode('utf8', 'strict'))
    value = result.lstat()
    started = int(parent['startSeconds']) * 1000000000 + int(parent['startMicroseconds']) * 1000
    need(result.is_absolute() and result.resolve() == result and stat.S_ISREG(value.st_mode)
         and value.st_uid in (0, os.getuid()) and not value.st_mode & 0o022
         and value.st_mtime_ns <= started and value.st_ctime_ns <= started,
         'Original native Node executable changed')
    return str(result)


def seal(mobile, core, root, capsule, creator):
    context = original_build(mobile, core, root, capsule)
    op = context['op']
    parent = core.occurrence(os.getppid())
    need(op.get('owner') == {'pid': parent['pid'], 'parentPid': parent['ppid'], 'platform': 'darwin'}
         and op.get('bundleNativeOwner') == parent, 'Only the actual original Android producer may seal')
    need(isinstance(op['createdAt'], str) and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', op['createdAt'])
         and calendar.timegm(time.strptime(op['createdAt'][:19], '%Y-%m-%dT%H:%M:%S')) >= int(parent['startSeconds']) - 1,
         'Original Android build owner occurrence differs')
    git = lambda args: core.capture(['/usr/bin/git', '--no-optional-locks', '-c', 'core.fsmonitor=false',
                                      '-C', str(root)] + args, 15, 1048576)
    def source_guard():
        head = git(['rev-parse', 'HEAD'])
        top = git(['rev-parse', '--show-toplevel'])
        dirty = git(['status', '--porcelain', '--untracked-files=no'])
        need(head.returncode == top.returncode == dirty.returncode == 0 and not head.stderr and not top.stderr and not dirty.stderr
             and head.stdout.decode().strip() == op['source'] and top.stdout.decode().strip() == str(root) and not dirty.stdout,
             'Original committed Android source changed')
    source_guard()
    device, run_device = mobile.native_device(core, context['output'])
    core.VOLUME = device['volumeUuid']
    core.CONTEXT = {'runDevice': run_device}
    core.CURRENT_PLAN = {'rows': []}
    core.EXTRA_HELD = []
    lease = mobile.heavy_guard(core, parent)
    row = core.capture_row(context['artifact'], 'artifacts/app-release.aab')
    core.CURRENT_PLAN = {'rows': [row]}
    core.inspect_row(row)
    fd = os.open(context['artifact'], os.O_RDONLY | os.O_NOFOLLOW)
    try:
        native = row['tree']['files']['.']
        core.node_guard(fd, native, 'files')
        core.native_closed(context['artifact'], [fd])
        os.lseek(fd, 0, os.SEEK_SET)
        digest = hashlib.sha256()
        for block in iter(lambda: os.read(fd, 1024 * 1024), b''):
            core.bound()
            digest.update(block)
        need(digest.hexdigest() == context['built']['sha256'], 'Held AAB differs from original receipt')
        identity_helper = root / 'packages/mobile-app/scripts/android-package-identity.cjs'
        helper_raw, helper_stamp = source_bytes(identity_helper)
        node = original_node(core, parent)
        # Both unzip reads inherit this exact held descriptor. A pathname swap
        # cannot supply a different manifest while the original bytes are sealed.
        script = 'console.log(JSON.stringify(require(process.argv[1]).readAndroidIdentity("",{heldFd:Number(process.argv[2])})))'
        result = core.capture([node, '-e', script, str(identity_helper), str(fd)],
                              30, 4096, pass_fds=(fd,))
        need(result.returncode == 0 and not result.stderr and 0 < len(result.stdout) < 4096,
             'Actual held Android manifest unavailable')
        identity = mobile.strict(result.stdout)
        need(set(identity) == {'version', 'build'} and identity['version'] == context['built']['version']
             and re.fullmatch(r'[1-9][0-9]{0,9}', identity['build'])
             and int(identity['build']) <= 2100000000, 'Actual AAB version differs from receipt')
        need(source_bytes(identity_helper) == (helper_raw, helper_stamp), 'Android identity helper changed')
        need(original_node(core, parent) == node, 'Original native Node image changed during capture')
        core.node_guard(fd, native, 'files')
        need(core.same_named(fd, context['artifact'].lstat()), 'Original Android artifact path changed')
        core.native_closed(context['artifact'], [fd])
    finally:
        os.close(fd)
    core.inspect_row(row)
    mobile.heavy_guard(core, parent, lease)
    source_guard()
    fresh = original_build(mobile, core, root, capsule)
    need(fresh['raw'] == context['raw'] and fresh['builtRaw'] == context['builtRaw'],
         'Original Android operation changed during capture')
    snapshot = capsule / 'android-original-operation.json'
    witness = capsule / 'copied-android-bundle-witness.json'
    summary = capsule / 'copied-android-bundle-seal.json'
    need(not any(os.path.lexists(p) for p in [snapshot, witness, summary]),
         'Existing Android custody stays preserved')
    original_sha = core.write_new(snapshot, context['raw'], True)
    value = {'kind': POLICY, 'version': 1, 'operationId': capsule.name,
             'sourceRoot': str(root), 'source': op['source'], 'artifact': str(context['artifact']),
             'originalOperationSha256': original_sha,
             'builtReceiptSha256': mobile.digest(context['builtRaw']),
             'artifactSha256': context['built']['sha256'], 'identity': identity,
             'identityHelperSha256': hashlib.sha256(helper_raw).hexdigest(),
             'nativeTreeSchema': ABI, 'device': device, 'row': row, 'creator': creator,
             'originalNativeOwner': parent, 'createdAt': time.time(),
             'nativeDescendantClosureVerified': False, 'sourceRetirementAuthorized': False}
    witness_sha = core.write_new(witness, value)
    result = {'state': 'captured', 'version': 1, 'policy': POLICY, 'operationId': capsule.name,
              'witness': str(witness), 'witnessSha256': witness_sha,
              'nativeTreeSchema': ABI, 'sourceRetirementAuthorized': False,
              'nativeDescendantClosureVerified': False}
    seal_sha = core.write_new(summary, result)
    return {**result, 'sealSha256': seal_sha}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--operation')
    parser.add_argument('action', choices=['owner', 'seal'])
    args = parser.parse_args()
    need(sys.platform == 'darwin' and not sys.flags.optimize and os.getuid() == os.geteuid(),
         'Original unoptimized Darwin native context required')
    root = Path(__file__).resolve().parents[3]
    mobile, core, creator = load_mobile(root)
    creator['androidHelperSha256'] = hashlib.sha256(source_bytes(Path(__file__).resolve())[0]).hexdigest()
    if args.action == 'owner':
        need(args.operation is None, 'Owner observation accepts no operation')
        print(json.dumps({'policy': POLICY, 'owner': core.occurrence(os.getppid())}))
        return
    signal.signal(signal.SIGTERM, lambda *_: setattr(core, 'STOP', True))
    signal.signal(signal.SIGINT, lambda *_: setattr(core, 'STOP', True))
    need(args.operation is not None, 'Original Android operation required')
    print(json.dumps(seal(mobile, core, root, Path(args.operation), creator)))


if __name__ == '__main__':
    main()
