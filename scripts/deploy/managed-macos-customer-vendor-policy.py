"""Restore identified-developer policy only inside an enrolled customer VM.

Uses Apple's versioned native UI control behavior, not a documented silent
configuration setter. Missing controls, native errors or failed readback deny
setup. This never creates app exceptions or changes assessment requirements.
"""
import ctypes
import json
import os
from pathlib import Path
import pwd
import stat
import subprocess
import sys

PHASE = 'preflight'
NATIVE_ERROR_CODE = None
PHASES = {'preflight', 'enrollment', 'sudo', 'native-read', 'native-set', 'readback'}


def customer_owner(expected):
    if sys.platform != 'darwin' or subprocess.check_output(
            ['/usr/sbin/sysctl', '-n', 'hw.model']).strip() != b'VirtualMac2,1':
        raise RuntimeError('Original customer VM required')
    account = pwd.getpwuid(501)
    if account.pw_name != 'admin' or account.pw_dir != '/Users/admin':
        raise RuntimeError('Original customer account required')
    root = Path(account.pw_dir) / 'Library/Application Support/Aglit Customer Guest'
    profile = root / 'profile'
    owner_file = profile / 'native-local-owner.json'
    for directory in (root, profile):
        info = directory.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 501 or
                info.st_mode & 0o077 or directory.resolve() != directory):
            raise RuntimeError('Private customer enrollment required')
    fd = os.open(owner_file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != 501 or before.st_nlink != 1 or
                stat.S_IMODE(before.st_mode) != 0o600 or not 0 < before.st_size <= 4096):
            raise RuntimeError('Private customer enrollment required')
        raw = os.read(fd, 4097)
        after, named = os.fstat(fd), owner_file.lstat()
        stamp = lambda item: (item.st_dev, item.st_ino, item.st_uid, item.st_gid, item.st_mode,
                              item.st_nlink, item.st_size, item.st_mtime_ns, item.st_ctime_ns)
        if stamp(after) != stamp(before) or stamp(named) != stamp(before):
            raise RuntimeError('Customer enrollment changed')
    finally:
        os.close(fd)
    owner = json.loads(raw)
    if (set(owner) != {'kind', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision', 'guestUid'} or
            owner['kind'] != 'customer-local-guest-owner-v1' or owner['guestUid'] != 501 or
            not isinstance(owner['vmId'], str) or not owner['vmId'].startswith('aglit-') or
            any(c not in 'aglit-0123456789abcdef' for c in owner['vmId']) or
            any(owner[key] != value for key, value in expected.items())):
        raise RuntimeError('Original customer enrollment required')
    return raw


def restore_identified_developers():
    global PHASE
    PHASE = 'native-read'
    security = ctypes.CDLL('/System/Library/Frameworks/Security.framework/Security')
    core = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    core.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
    core.CFStringCreateWithCString.restype = ctypes.c_void_p
    core.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
    core.CFBooleanGetValue.restype = ctypes.c_bool
    core.CFRelease.argtypes = [ctypes.c_void_p]
    core.CFErrorGetCode.argtypes = [ctypes.c_void_p]
    core.CFErrorGetCode.restype = ctypes.c_long
    security.SecAssessmentControl.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    security.SecAssessmentControl.restype = ctypes.c_bool

    def control(name, readback=False):
        global NATIVE_ERROR_CODE
        operation = core.CFStringCreateWithCString(None, name.encode('ascii'), 0x08000100)
        if not operation:
            raise RuntimeError('Native policy control unavailable')
        result, error = ctypes.c_void_p(), ctypes.c_void_p()
        try:
            ok = security.SecAssessmentControl(operation, ctypes.byref(result) if readback else None, ctypes.byref(error))
            if error.value:
                NATIVE_ERROR_CODE = core.CFErrorGetCode(error)
            if not ok or error.value or (readback and not result.value):
                raise RuntimeError('Native policy control failed')
            return core.CFBooleanGetValue(result) if readback else True
        finally:
            core.CFRelease(operation)
            if error.value:
                core.CFRelease(error)

    # Never enable identified developers while the assessment engine is off.
    if not control('ui-status', True):
        raise RuntimeError('Gatekeeper assessments must remain enabled')
    changed = not (control('ui-get-devid', True) and control('ui-get-notarized', True))
    if changed:
        PHASE = 'native-set'
        control('ui-enable-devid')
    PHASE = 'readback'
    if not all(control(name, True) for name in ('ui-status', 'ui-get-devid', 'ui-get-notarized')):
        raise RuntimeError('Native policy readback failed')
    return {'kind': 'aglit-customer-vendor-policy-v1', 'assessmentsEnabled': True,
            'identifiedDevelopersEnabled': True, 'notarizedDevelopersEnabled': True, 'changed': changed}


def main():
    global PHASE, NATIVE_ERROR_CODE
    request = sys.stdin.buffer.read(4097)
    expected = json.loads(request)
    if (len(request) > 4096 or not isinstance(expected, dict) or
            set(expected) != {'kind', 'installationId', 'hostBinding', 'vmId', 'enrollmentRevision'} or
            any(not isinstance(value, str) or not 0 < len(value) <= 256 for value in expected.values())):
        raise RuntimeError('Exact customer enrollment required')
    PHASE = 'enrollment'
    before = customer_owner(expected)
    if sys.argv[1:] == ['--root'] and os.getuid() == os.geteuid() == 0:
        result = restore_identified_developers()
        if customer_owner(expected) != before:
            raise RuntimeError('Customer enrollment changed')
        print(json.dumps(result))
    elif not sys.argv[1:] and os.getuid() == os.geteuid() == 501:
        source = Path(__file__).read_text()
        PHASE = 'sudo'
        completed = subprocess.run(['/usr/bin/sudo', '-n', '/usr/bin/python3', '-I', '-c', source, '--root'],
                                   input=request, capture_output=True)
        if completed.returncode:
            # Forward only the child's closed stage; native errors and owner
            # data never leave this helper through diagnostics.
            for line in completed.stderr[:4096].splitlines():
                try:
                    failure = json.loads(line)
                    if (set(failure) == {'kind', 'phase', 'nativeErrorCode'} and
                            failure['kind'] == 'aglit-customer-vendor-policy-failed-v1' and
                            failure['phase'] in PHASES and
                            (failure['nativeErrorCode'] is None or
                             type(failure['nativeErrorCode']) is int and abs(failure['nativeErrorCode']) < 2 ** 53)):
                        PHASE = failure['phase']
                        NATIVE_ERROR_CODE = failure['nativeErrorCode']
                except (ValueError, TypeError):
                    pass
            raise RuntimeError('Native policy bootstrap failed')
        PHASE = 'enrollment'
        if customer_owner(expected) != before:
            raise RuntimeError('Customer enrollment changed')
        sys.stdout.buffer.write(completed.stdout)
    else:
        raise RuntimeError('Original customer bootstrap required')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print(json.dumps({'kind': 'aglit-customer-vendor-policy-failed-v1', 'phase': PHASE,
                          'nativeErrorCode': NATIVE_ERROR_CODE}), file=sys.stderr)
        sys.exit(1)
