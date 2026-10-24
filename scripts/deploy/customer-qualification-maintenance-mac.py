#!/usr/bin/python3
"""Fixed-path administrative maintenance, never a customer acceptance producer.

Requires an explicitly OS-authorized root invocation. No sudo, password reader,
VM command, credential copy, profile traversal, install or launch exists here.
Interrupted phases are recovered by original inode, never by a ready flag.
"""
import ctypes
import fcntl
import hashlib
import json
import os
import pathlib
import pwd
import re
import socket
import stat
import subprocess
import sys
import time
import uuid

ROOT = pathlib.Path('/Library/Application Support/Aglit AI/customer-qualification-maintenance')
ENROLLMENT = pathlib.Path('/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json')
REQ_KIND = 'aglit-customer-qualification-maintenance-request-v1'
RECEIPT_KIND = 'aglit-customer-qualification-maintenance-receipt-v1'
PUBLISHER = '=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"'
VZ_BUNDLE = pathlib.Path('/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc')
VZ_EXECUTABLE = VZ_BUNDLE / 'Contents/MacOS/com.apple.Virtualization.VirtualMachine'
VZ_PUBLISHER = '=anchor apple and identifier "com.apple.Virtualization.VirtualMachine"'
TART_PUBLISHER = '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"'
HEX = re.compile(r'^[a-f0-9]{64}$')
COMMIT = re.compile(r'^[a-f0-9]{40}$')
UUID = re.compile(r'^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$')
ENV = {'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'LC_ALL': 'C'}


def need(condition):
    if not condition:
        raise RuntimeError('Administrative qualification custody unavailable')


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def closed(value, keys):
    need(isinstance(value, dict) and set(value) == set(keys))


def load(raw):
    def pairs(items):
        value = {}
        for key, item in items:
            need(key not in value)
            value[key] = item
        return value
    return json.loads(raw, object_pairs_hook=pairs)


def run(argv, data=None, maximum=1048576):
    result = subprocess.run(argv, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            env=ENV, timeout=30, check=False)
    need(result.returncode == 0 and len(result.stdout) <= maximum)
    return result.stdout


def identity(path, uid, directory=False, private=True):
    before = os.lstat(path)
    need(not stat.S_ISLNK(before.st_mode) and before.st_uid == uid
         and (stat.S_ISDIR(before.st_mode) if directory else stat.S_ISREG(before.st_mode))
         and (directory or before.st_nlink == 1)
         and not before.st_mode & (0o077 if private else 0o022)
         and pathlib.Path(path).resolve() == pathlib.Path(path))
    return {'dev': before.st_dev, 'ino': before.st_ino, 'uid': before.st_uid,
            'mode': stat.S_IMODE(before.st_mode)}


def parents(path):
    for parent in reversed(pathlib.Path(path).parents):
        entry = os.lstat(parent)
        need(stat.S_ISDIR(entry.st_mode) and not stat.S_ISLNK(entry.st_mode)
             and entry.st_uid == 0 and not entry.st_mode & 0o022)


def file_bytes(path, uid=0, maximum=32768, private=False):
    identity(path, uid, private=private)
    flags = os.O_RDONLY | os.O_NOFOLLOW
    fd = os.open(path, flags)
    try:
        before = os.fstat(fd)
        need(0 < before.st_size <= maximum)
        raw = os.read(fd, maximum + 1)
        after = os.fstat(fd)
        current = os.lstat(path)
        stamp = lambda s: (s.st_dev, s.st_ino, s.st_uid, s.st_mode, s.st_nlink,
                           s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        need(len(raw) == before.st_size and stamp(before) == stamp(after) == stamp(current))
        return raw
    finally:
        os.close(fd)


def digest_file(path, maximum=268435456):
    before = os.lstat(path)
    need(stat.S_ISREG(before.st_mode) and not stat.S_ISLNK(before.st_mode)
         and before.st_nlink == 1 and 0 < before.st_size <= maximum
         and pathlib.Path(path).resolve() == pathlib.Path(path))
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        digest = hashlib.sha256()
        while True:
            part = os.read(fd, 1048576)
            if not part:
                break
            digest.update(part)
        after = os.fstat(fd)
        current = os.lstat(path)
        stamp = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        need(stamp(before) == stamp(after) == stamp(current))
        return digest.hexdigest()
    finally:
        os.close(fd)


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write(path, value, exclusive=False, mode=0o600):
    raw = encode(value)
    need(len(raw) <= 65536)
    temporary = path if exclusive else path.with_name(path.name + '.' + str(uuid.uuid4()) + '.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        os.write(fd, raw)
        os.fsync(fd)
    finally:
        os.close(fd)
    if not exclusive:
        os.replace(temporary, path)
    sync_directory(path.parent)
    need(file_bytes(path, maximum=65536, private=mode == 0o600) == raw)
    return sha(raw)


def native_host():
    model = run(['/usr/sbin/sysctl', '-n', 'hw.model']).decode().strip()
    need(not model.startswith('VirtualMac'))
    text = run(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice']).decode()
    values = re.findall(r'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"', text)
    need(len(values) == 1)
    return values[0].upper()


def occurrence(pid, uid):
    need(type(pid) is int and pid > 1)
    fields = run(['/bin/ps', '-p', str(pid), '-o', 'uid=', '-o', 'lstart='], maximum=8192).decode().strip()
    match = re.fullmatch(r'(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})', fields)
    need(match and int(match[1]) == uid)
    executable = pathlib.Path(kernel_executable(pid))
    proof = {'pid': pid, 'birthDigest': sha(match[2].encode()), 'executableSha256': digest_file(executable)}
    birth = run(['/bin/ps', '-p', str(pid), '-o', 'lstart='], maximum=256).decode().strip()
    need(sha(birth.encode()) == proof['birthDigest'] and kernel_executable(pid) == str(executable))
    return proof, str(executable)


def kernel_executable(pid):
    library = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    query = library.proc_pidpath
    query.argtypes = [ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32]
    query.restype = ctypes.c_int
    buffer = ctypes.create_string_buffer(4096)
    ctypes.set_errno(0)
    size = query(pid, buffer, len(buffer))
    need(0 < size < len(buffer) and ctypes.get_errno() == 0)
    executable = pathlib.Path(os.fsdecode(buffer.value))
    need(executable.is_absolute() and executable.resolve() == executable)
    return str(executable)


def process_rows(uid):
    raw = run(['/bin/ps', '-axo', 'uid=,pid=,ppid=,comm='], maximum=4 * 1024 * 1024).decode()
    lines = raw.splitlines()
    need(len(lines) <= 8192)
    rows = []
    for line in lines:
        owner = re.match(r'\s*(-?\d+)\s+', line)
        need(owner is not None)
        # Unrelated owners may have exiting/kernel rows without a comm value.
        # Only this exact native UID contributes custody/consumer candidates.
        if int(owner[1]) != uid:
            continue
        match = re.fullmatch(r'\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)', line)
        need(match is not None)
        rows.append({'pid': int(match[2]), 'parent': int(match[3]), 'executable': match[4]})
    return rows


def assert_consumers_closed(paths, uid, original_tart=None, original_virtualization=None):
    # This does not read process environments or emit command lines. All Tart
    # occurrences other than the still-identical enrolled VM block restoration.
    for row in process_rows(uid):
        try:
            executable = kernel_executable(row['pid'])
        except RuntimeError:
            # A completed unrelated row is no consumer. Unknown live kernel
            # metadata still refuses; an argv/comm alias is never authority.
            try:
                os.kill(row['pid'], 0)
            except ProcessLookupError:
                continue
            raise
        need(not any(executable == str(p) or executable.startswith(str(p) + '/') for p in paths))
        if pathlib.Path(executable).name.lower() == 'tart':
            need(original_tart is not None and occurrence(row['pid'], uid)[0] == original_tart)
        if 'virtualization' in pathlib.Path(executable).name.lower():
            # Only the independently admitted original native service can stay
            # alive. A name or original disk path alone never identifies its client.
            need(original_virtualization is not None and original_tart is not None
                 and row['pid'] == original_virtualization['process']['pid']
                 and executable == str(VZ_EXECUTABLE))
            before, _ = occurrence(row['pid'], uid)
            need(before == original_virtualization['process']
                 and responsible_pid(row['pid']) == original_tart['pid'])
            opened = run(['/usr/sbin/lsof', '-a', '-p', str(row['pid']), '-Fn'], maximum=1048576).decode().splitlines()
            need(('p' + str(row['pid'])) in opened)
            for line in opened:
                if line.startswith('n'):
                    need(not any(line[1:] == str(p) or line[1:].startswith(str(p) + '/') for p in paths))
            need(occurrence(row['pid'], uid)[0] == before)


def request(raw):
    value = load(raw)
    closed(value, ['version', 'kind', 'action', 'scopeId', 'platform', 'owner', 'candidate', 'original', 'coordinator'])
    need(value['version'] == 1 and value['kind'] == REQ_KIND and value['platform'] == 'mac'
         and value['action'] in ('checkpoint', 'status', 'restore') and UUID.fullmatch(value['scopeId']))
    owner = value['owner']
    closed(owner, ['uid', 'hostBinding'])
    need(type(owner['uid']) is int and 501 <= owner['uid'] <= 2147483647
         and isinstance(owner['hostBinding'], str) and native_host() == owner['hostBinding'].upper())
    c = value['candidate']
    closed(c, ['jobId', 'resourceId', 'sourceCommit', 'sourceTree', 'versionString', 'inputSha256',
               'installerSha256', 'executableSha256', 'asarSha256', 'entrySha256'])
    need(UUID.fullmatch(c['jobId']) and c['resourceId'] == 'customer-download-mac'
         and COMMIT.fullmatch(c['sourceCommit']) and COMMIT.fullmatch(c['sourceTree'])
         and re.fullmatch(r'\d+\.\d+\.\d+', c['versionString'])
         and all(HEX.fullmatch(c[k]) for k in ['inputSha256', 'installerSha256', 'executableSha256', 'asarSha256', 'entrySha256']))
    original = value['original']
    closed(original, ['deviceId', 'deviceFingerprint', 'vmId', 'installedSourceCommit'])
    need(re.fullmatch(r'[a-f0-9]{16}', original['deviceId']) and HEX.fullmatch(original['deviceFingerprint'])
         and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}', original['vmId']) and COMMIT.fullmatch(original['installedSourceCommit']))
    closed(value['coordinator'], ['pid', 'birthDigest', 'executableSha256'])
    need(type(value['coordinator']['pid']) is int and value['coordinator']['pid'] > 1
         and HEX.fullmatch(value['coordinator']['birthDigest']) and HEX.fullmatch(value['coordinator']['executableSha256']))
    return value


def paths_for(value):
    account = pwd.getpwuid(value['owner']['uid'])
    home = pathlib.Path(account.pw_dir)
    need(str(home) == '/Users/' + account.pw_name and home.resolve() == home)
    need(os.lstat(home).st_uid == value['owner']['uid'])
    appdata, applications = home / 'Library/Application Support', home / 'Applications'
    for parent in [home, home / 'Library', appdata, applications]:
        identity(parent, value['owner']['uid'], directory=True, private=False)
    scope = value['scopeId']
    return {'home': home, 'profile': appdata / 'Aglit Customer Host',
            'profileBackup': appdata / ('.Aglit Customer Host.' + scope + '.original'),
            'freshProfile': appdata / ('.Aglit Customer Host.' + scope + '.qualified'),
            'app': applications / 'Aglit AI.app',
            'appBackup': applications / ('.Aglit AI.' + scope + '.original.app'),
            'freshApp': applications / ('.Aglit AI.' + scope + '.qualified.app'),
            'enrollmentBackup': ENROLLMENT.with_name('.host-vm-enrollment.' + scope + '.checkpoint.json')}


def app_admission(app, source, candidate=None):
    run(['/usr/bin/codesign', '--verify', '--deep', '--strict', '--all-architectures', '-R', PUBLISHER, str(app)])
    info = load(run(['/usr/bin/plutil', '-convert', 'json', '-o', '-', str(app / 'Contents/Info.plist')]))
    name = info.get('CFBundleExecutable')
    need(isinstance(name, str) and re.fullmatch(r'[A-Za-z0-9 ._-]{1,80}', name))
    executable = app / 'Contents/MacOS' / name
    entry_path = app / 'Contents/Resources/customer-host-entry.json'
    entry_raw = file_bytes(entry_path, uid=os.lstat(entry_path).st_uid, private=False)
    entry = load(entry_raw)
    if entry.get('kind') == 'aglit-customer-controller-entry-v2':
        expected = {'kind': 'aglit-customer-controller-entry-v2',
                    'runtimeMode': 'production', 'managedIdentity': False,
                    'anywhereAccessDefault': False, 'guestActivationDefault': False,
                    'modelExecution': 'guest', 'setupAuthentication': 'native-local-os-owner',
                    'hostTaskRuntime': False, 'setupSource': 'official-vendor-image',
                    'hostUpdateProtocol': 'warm-generation-v2'}
        closed(entry, set(expected) | {'sourceCommit', 'version'})
        need(all(type(entry[key]) is type(value) and entry[key] == value
                 for key, value in expected.items()) and
             isinstance(entry.get('version'), str) and
             re.fullmatch(r'\d+\.\d+\.\d+', entry['version']))
    else:
        need(entry.get('kind') == 'aglit-customer-controller-entry-v1')
    need(entry.get('sourceCommit') == source)
    result = {'executable': str(executable), 'executableSha256': digest_file(executable),
              'entrySha256': sha(entry_raw), 'asarSha256': digest_file(app / 'Contents/Resources/app.asar', 1024 ** 3)}
    if candidate:
        need('buildFlavor' not in entry and entry.get('version') == candidate['versionString']
             and info.get('CFBundleShortVersionString') == candidate['versionString']
             and all(result[k] == candidate[k] for k in ['executableSha256', 'entrySha256', 'asarSha256']))
    return result


def vm_admission(value, p, enrollment_path=ENROLLMENT):
    parents(enrollment_path)
    raw = file_bytes(enrollment_path)
    record = load(raw)
    need(isinstance(record, dict) and set(record) - {'vmConfigCanonicalSha256'} == {
        'kind', 'uid', 'physicalHostUuid', 'vmDirectory', 'vmConfigSha256', 'deviceId', 'devicePublicKey', 'options'})
    need(record['kind'] == 'aglit-managed-mac-host-enrollment-v1' and record['uid'] == value['owner']['uid']
         and record['physicalHostUuid'].upper() == native_host() and record['deviceId'] == value['original']['deviceId']
         and record['options']['vmId'] == value['original']['vmId'])
    der = run(['/usr/bin/openssl', 'pkey', '-pubin', '-outform', 'DER'], record['devicePublicKey'].encode(), 8192)
    need(sha(der) == value['original']['deviceFingerprint'])
    directory = pathlib.Path(record['vmDirectory'])
    need(directory.is_absolute() and directory.resolve() == directory)
    identity(directory, value['owner']['uid'], directory=True, private=False)
    alias = p['home'] / '.tart/vms' / record['options']['vmId']
    need(alias.resolve() == directory and os.lstat(alias).st_uid == value['owner']['uid'])
    config = directory / 'config.json'
    config_raw = file_bytes(config, uid=value['owner']['uid'], maximum=65536, private=False)
    canonical = run(['/usr/bin/plutil', '-convert', 'xml1', '-o', '-', '-'], config_raw, 262144)
    expected = record.get('vmConfigCanonicalSha256')
    need(sha(canonical) == expected if expected else sha(config_raw) == record['vmConfigSha256'])
    return {'enrollment': identity(enrollment_path, 0, private=False), 'enrollmentSha256': sha(raw),
            'vmDirectory': str(directory), 'vmAlias': str(alias), 'vmConfigCanonicalSha256': sha(canonical),
            'vmDisk': identity(directory / 'disk.img', value['owner']['uid'], private=False)}


def responsible_pid(pid):
    # Existing macOS process metadata SPI, also used by Chromium's native process
    # implementation. No setter, XPC message, task port or privilege bypass runs.
    # Its actual read was verified on the original Tart/VZ pair before this guard.
    library = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
    query = library.responsibility_get_pid_responsible_for_pid
    query.argtypes = [ctypes.c_int]
    query.restype = ctypes.c_int
    ctypes.set_errno(0)
    result = query(pid)
    need(result > 1 and ctypes.get_errno() == 0)
    return result


def virtualization_disk_handle(pid, uid, vm):
    disk = pathlib.Path(vm['vmDirectory']) / 'disk.img'
    need(identity(disk, uid, private=False) == vm['vmDisk'])
    fd = os.open(disk, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        def held_identity():
            record = os.fstat(fd)
            need(stat.S_ISREG(record.st_mode) and record.st_nlink == 1)
            return {'dev': record.st_dev, 'ino': record.st_ino, 'uid': record.st_uid,
                    'mode': stat.S_IMODE(record.st_mode)}
        need(held_identity() == vm['vmDisk'])
        # Point-read only this exact native PID and original enrolled disk. Keep
        # a separate read-only native handle while matching the service's FD.
        opened = run(['/usr/sbin/lsof', '-nP', '-a', '-p', str(pid), '-FpfDint', '--', str(disk)], maximum=8192).decode().splitlines()
        fields = {}
        for line in opened:
            need(line and line[0] not in fields)
            fields[line[0]] = line[1:]
        closed(fields, ['p', 'f', 't', 'D', 'i', 'n'])
        need(fields['p'] == str(pid) and re.fullmatch(r'[0-9]+', fields['f'])
             and fields['t'] == 'REG' and re.fullmatch(r'0x[0-9a-fA-F]+', fields['D'])
             and re.fullmatch(r'[1-9][0-9]*', fields['i']) and fields['n'] == str(disk))
        result = {'fd': int(fields['f']), 'dev': int(fields['D'], 16), 'ino': int(fields['i'])}
        need(result['dev'] == vm['vmDisk']['dev'] and result['ino'] == vm['vmDisk']['ino']
             and held_identity() == vm['vmDisk'] and identity(disk, uid, private=False) == vm['vmDisk'])
        return result
    finally:
        os.close(fd)


def original_vm_processes(value, vm, expected=None):
    uid = value['owner']['uid']
    rows = process_rows(uid)
    if expected is None:
        matches = [row for row in rows if pathlib.Path(row['executable']).name.lower() == 'tart']
    else:
        closed(expected, ['tart', 'virtualization'])
        matches = [row for row in rows if row['pid'] == expected['tart']['pid']]
    need(len(matches) == 1)
    row = matches[0]
    tart, actual_executable = occurrence(row['pid'], uid)
    invocation = pathlib.Path(row['executable'])
    executable = pathlib.Path(actual_executable)
    need(invocation.is_absolute() and invocation.resolve() == executable
         and str(executable).endswith('/tart.app/Contents/MacOS/tart'))
    run(['/usr/bin/codesign', '--verify', '--strict', '--deep', '-R', TART_PUBLISHER, str(executable.parents[2])])
    command = run(['/bin/ps', '-p', str(row['pid']), '-o', 'command='], maximum=8192).decode().strip()
    prefix = next((str(p) for p in [invocation, executable] if command.startswith(str(p) + ' ')), None)
    need(prefix is not None)
    arguments = command[len(prefix):].split()
    vm_id = value['original']['vmId']
    need(arguments in [['run', vm_id], ['run', '--no-graphics', vm_id],
                       ['run', vm_id, '--no-graphics'], ['run', '--net-softnet', vm_id],
                       ['run', '--no-graphics', '--suspendable', vm_id]])
    if expected is None:
        services = [item for item in rows if item['executable'] == str(VZ_EXECUTABLE)]
    else:
        services = [item for item in rows if item['pid'] == expected['virtualization']['process']['pid']]
    need(len(services) == 1)
    service = services[0]
    virtualization, service_executable = occurrence(service['pid'], uid)
    need(service_executable == str(VZ_EXECUTABLE) and service['executable'] == service_executable)
    run(['/usr/bin/codesign', '--verify', '--strict', '-R', VZ_PUBLISHER, str(VZ_BUNDLE)])
    need(responsible_pid(tart['pid']) == tart['pid'] and responsible_pid(service['pid']) == tart['pid'])
    disk_handle = virtualization_disk_handle(service['pid'], uid, vm)
    need(occurrence(tart['pid'], uid)[0] == tart and occurrence(service['pid'], uid)[0] == virtualization)
    need(invocation.resolve() == executable)
    need(responsible_pid(tart['pid']) == tart['pid'] and responsible_pid(service['pid']) == tart['pid'])
    need(virtualization_disk_handle(service['pid'], uid, vm) == disk_handle)
    need(occurrence(tart['pid'], uid)[0] == tart and occurrence(service['pid'], uid)[0] == virtualization)
    result = {'tart': tart, 'virtualization': {'process': virtualization, 'responsiblePid': tart['pid'], 'diskHandle': disk_handle}}
    need(expected is None or result == expected)
    return result


def quiesce(value, p, app):
    owner_file = p['profile'] / 'managed-update-owner.json'
    raw = file_bytes(owner_file, value['owner']['uid'], 4096, True)
    owner = load(raw)
    # Current native producer emits no top-level uid; old installers accepted
    # that extra key but it is not an authorization substitute here.
    closed(owner, ['kind', 'endpoint', 'capability', 'pid', 'owner', 'installedSource', 'executable', 'instanceId'])
    need(owner['kind'] == 'aglit-host-update-owner-v1' and owner['owner'] == {'uid': value['owner']['uid']}
         and owner['installedSource'] == value['original']['installedSourceCommit']
         and owner['executable'] == app['executable'] and HEX.fullmatch(owner['capability']) and UUID.fullmatch(owner['instanceId']))
    native, executable = occurrence(owner['pid'], value['owner']['uid'])
    need(executable == app['executable'] and native['executableSha256'] == app['executableSha256'])
    endpoint = owner['endpoint']
    need(isinstance(endpoint, str) and re.fullmatch(r'/private/tmp/aglit-host-update-[A-Za-z0-9_-]{6,64}/owner\.sock', endpoint))
    parent = pathlib.Path(endpoint).parent
    identity(parent, value['owner']['uid'], directory=True)
    sock_stat = os.lstat(endpoint)
    need(stat.S_ISSOCK(sock_stat.st_mode) and sock_stat.st_uid == value['owner']['uid'] and stat.S_IMODE(sock_stat.st_mode) == 0o600)
    need(file_bytes(owner_file, value['owner']['uid'], 4096, True) == raw)
    request_id = str(uuid.uuid4())
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.settimeout(25)
        channel.connect(endpoint)
        channel.sendall(encode({'action': 'prepare-update', 'capability': owner['capability'],
                               'installedSource': owner['installedSource'], 'instanceId': owner['instanceId'], 'requestId': request_id}))
        channel.shutdown(socket.SHUT_WR)
        response = bytearray()
        while True:
            part = channel.recv(4097)
            if not part:
                break
            response.extend(part)
            need(len(response) <= 4096)
    ack = load(response)
    need(ack == {'kind': 'aglit-host-update-ack-v1', 'status': 'quiescent', 'installedSource': owner['installedSource'],
                 'instanceId': owner['instanceId'], 'requestId': request_id, 'pid': owner['pid']})
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        try:
            os.kill(owner['pid'], 0)
        except ProcessLookupError:
            break
        time.sleep(0.2)
    else:
        raise RuntimeError('Original native viewer did not close')
    return {'pid': native['pid'], 'birthDigest': native['birthDigest'], 'executableSha256': native['executableSha256']}


def same_request(a, b):
    return {k: v for k, v in a.items() if k != 'action'} == {k: v for k, v in b.items() if k != 'action'}


class HeldRenameParents:
    """Only fixed same-parent leaves; root never resolves user ancestors to rename."""
    def __init__(self, p, uid):
        self.handles = {}
        self.paths = {'app': p['app'].parent, 'profile': p['profile'].parent,
                      'enrollment': ENROLLMENT.parent}
        self.leaves = {}
        self.edges = set()
        try:
            for kind, keys in [('app', ['app', 'appBackup', 'freshApp']),
                               ('profile', ['profile', 'profileBackup', 'freshProfile'])]:
                for key in keys:
                    need(p[key].parent == self.paths[kind])
                    self.leaves[p[key]] = (kind, p[key].name)
                for source, destination in [(keys[0], keys[1]), (keys[1], keys[0]), (keys[0], keys[2])]:
                    self.edges.add((p[source], p[destination]))
            self.leaves[ENROLLMENT] = ('enrollment', ENROLLMENT.name)
            self.leaves[p['enrollmentBackup']] = ('enrollment', p['enrollmentBackup'].name)
            need(p['enrollmentBackup'].parent == ENROLLMENT.parent)
            self.edges.update([(ENROLLMENT, p['enrollmentBackup']), (p['enrollmentBackup'], ENROLLMENT)])
            for kind, parent in self.paths.items():
                # Open each component relative to an already held directory. A
                # symlink in any mutable ancestor rejects before its traversal.
                fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    self.directory_identity(fd, 0)
                    logical = pathlib.Path('/')
                    for leaf in parent.parts[1:]:
                        logical = logical / leaf
                        expected_uid = uid if logical == p['home'] or p['home'] in logical.parents else 0
                        child = os.open(leaf, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                        try:
                            observed = self.directory_identity(child, expected_uid)
                            linked = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
                            need(stat.S_ISDIR(linked.st_mode) and self.stamp(linked) == observed)
                        except BaseException:
                            os.close(child)
                            raise
                        os.close(fd)
                        fd = child
                    self.handles[kind] = fd
                    fd = None
                finally:
                    if fd is not None:
                        os.close(fd)
            self.identities = {kind: self.directory_identity(fd, 0 if kind == 'enrollment' else uid)
                               for kind, fd in self.handles.items()}
            self.admit(self.identities)
        except BaseException:
            self.close()
            raise

    @staticmethod
    def stamp(record):
        return {'dev': record.st_dev, 'ino': record.st_ino, 'uid': record.st_uid,
                'mode': stat.S_IMODE(record.st_mode)}

    @classmethod
    def directory_identity(cls, fd, uid):
        record = os.fstat(fd)
        need(stat.S_ISDIR(record.st_mode) and record.st_uid == uid and not record.st_mode & 0o022)
        return cls.stamp(record)

    def admit(self, expected):
        closed(expected, ['app', 'profile', 'enrollment'])
        for kind, fd in self.handles.items():
            bound = self.directory_identity(fd, expected[kind]['uid'])
            need(bound == self.identities[kind] == expected[kind])
            # Additional path visibility check fails if custody moved. The actual
            # rename uses only the held FD even if an ancestor races this read.
            need(identity(self.paths[kind], bound['uid'], directory=True, private=False) == bound)

    def location(self, path):
        need(path in self.leaves)
        kind, leaf = self.leaves[path]
        need(leaf not in ('', '.', '..') and '/' not in leaf)
        return self.handles[kind], leaf

    def exists(self, path):
        fd, leaf = self.location(path)
        try:
            os.stat(leaf, dir_fd=fd, follow_symlinks=False)
            return True
        except FileNotFoundError:
            return False

    def entry_identity(self, path, uid, directory):
        fd, leaf = self.location(path)
        record = os.stat(leaf, dir_fd=fd, follow_symlinks=False)
        need(record.st_uid == uid and not record.st_mode & 0o022
             and (stat.S_ISDIR(record.st_mode) if directory else stat.S_ISREG(record.st_mode))
             and (directory or record.st_nlink == 1))
        return self.stamp(record)

    def move(self, source, destination, expected, directory=True):
        need((source, destination) in self.edges)
        self.admit(self.identities)
        fd, source_leaf = self.location(source)
        destination_fd, destination_leaf = self.location(destination)
        need(fd == destination_fd)
        exists_source, exists_destination = self.exists(source), self.exists(destination)
        need(exists_source != exists_destination)
        selected = source if exists_source else destination
        need(self.entry_identity(selected, expected['uid'], directory) == expected)
        if exists_source:
            # Darwin SDK sys/stdio.h: two directory FDs + leafnames, EXCL=0x4.
            # Never pass an absolute user path to a privileged rename primitive.
            native = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
            operation = native.renameatx_np
            operation.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
            operation.restype = ctypes.c_int
            need(operation(fd, os.fsencode(source_leaf), fd, os.fsencode(destination_leaf), 0x00000004) == 0)
        # A recovered rename may have completed before its earlier fsync.
        os.fsync(fd)
        need(self.entry_identity(destination, expected['uid'], directory) == expected)
        self.admit(self.identities)

    def close(self):
        for fd in self.handles.values():
            os.close(fd)
        self.handles.clear()


def publish(checkpoint, checkpoint_sha, phase, fresh=False, event_digest=None):
    request_value = checkpoint['request']
    value = {'version': 1, 'kind': RECEIPT_KIND, 'scopeId': request_value['scopeId'], 'platform': 'mac',
             'phase': phase, 'owner': request_value['owner'], 'candidate': request_value['candidate'],
             'coordinator': request_value['coordinator'], 'profilePath': checkpoint['paths']['profile'],
             'appPath': checkpoint['paths']['app'], 'checkpointSha256': checkpoint_sha,
             'helperSourceSha256': checkpoint['helperSourceSha256'], 'createdAt': checkpoint['createdAt'],
             'updatedAt': int(time.time() * 1000), 'originalRestored': phase == 'restored', 'freshProfilePreserved': fresh}
    if phase == 'restored' and event_digest is not None:
        need(HEX.fullmatch(event_digest))
        value['nativeEventJournalSha256'] = event_digest
    file = ROOT / 'active.json' if phase == 'active' else ROOT / 'receipts' / (request_value['scopeId'] + '.json')
    write(file, value, exclusive=True, mode=0o644)
    return value


def main(raw):
    need(sys.platform == 'darwin' and os.geteuid() == 0)
    value = request(raw)
    p = paths_for(value)
    # This file must be staged from reviewed bytes under the explicit OS admin
    # authorization. User-writable checkout scripts are never privileged helpers.
    actual_source = pathlib.Path(__file__).resolve()
    source_hash = digest_file(actual_source, 262144)
    need(actual_source == ROOT / 'helpers' / (source_hash + '.py'))
    parents(actual_source)
    identity(actual_source, 0, private=False)
    parents(ROOT)
    identity(ROOT, 0, directory=True, private=False)
    for name, mode in [('scopes', 0o700), ('receipts', 0o755)]:
        directory = ROOT / name
        if not directory.exists():
            os.mkdir(directory, mode)
            sync_directory(ROOT)
        identity(directory, 0, directory=True, private=name == 'scopes')
    lock = os.open(ROOT / 'maintenance.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    rename_parents = None
    try:
        need(os.fstat(lock).st_uid == 0 and os.fstat(lock).st_nlink == 1 and not os.fstat(lock).st_mode & 0o077)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        rename_parents = HeldRenameParents(p, value['owner']['uid'])
        directory = ROOT / 'scopes' / value['scopeId']
        checkpoint_file, journal_file = directory / 'checkpoint.json', directory / 'journal.json'
        if value['action'] == 'checkpoint':
            need(not os.path.lexists(ROOT / 'active.json') and not os.path.lexists(directory))
            need(occurrence(value['coordinator']['pid'], value['owner']['uid'])[0] == value['coordinator'])
            for key in ['profileBackup', 'freshProfile', 'appBackup', 'freshApp', 'enrollmentBackup']:
                need(not os.path.lexists(p[key]))
            app = app_admission(p['app'], value['original']['installedSourceCommit'])
            profile = identity(p['profile'], value['owner']['uid'], directory=True)
            vm = vm_admission(value, p)
            pair = original_vm_processes(value, vm)
            tart, virtualization = pair['tart'], pair['virtualization']
            # Only the actual existing native owner may stop its viewer. It never
            # stops the employee VM, provider work, native service or guest task.
            host = quiesce(value, p, app)
            assert_consumers_closed([p['profile'], p['app']], value['owner']['uid'], tart, virtualization)
            need(vm_admission(value, p) == vm)
            need(identity(p['profile'], value['owner']['uid'], directory=True) == profile)
            need(app_admission(p['app'], value['original']['installedSourceCommit']) == app)
            need(occurrence(value['coordinator']['pid'], value['owner']['uid'])[0] == value['coordinator'])
            assert_consumers_closed([p['profile'], p['app']], value['owner']['uid'], tart, virtualization)
            original_vm_processes(value, vm, pair)
            os.mkdir(directory, 0o700)
            sync_directory(directory.parent)
            checkpoint = {'version': 1, 'kind': 'aglit-customer-qualification-maintenance-checkpoint-v1',
                          'request': value, 'helperSourceSha256': source_hash, 'createdAt': int(time.time() * 1000),
                          'paths': {k: str(v) for k, v in p.items()}, 'renameParents': rename_parents.identities, 'profile': profile,
                          'app': identity(p['app'], value['owner']['uid'], directory=True, private=False),
                          'appAdmission': app, 'vm': vm, 'originalTart': tart, 'originalVirtualization': virtualization, 'closedHost': host}
            checkpoint_sha = write(checkpoint_file, checkpoint, exclusive=True)
            journal = {'version': 1, 'checkpointSha256': checkpoint_sha, 'phase': 'prepared', 'freshProfile': None, 'freshApp': None, 'nativeEventJournalSha256': None}
            write(journal_file, journal, exclusive=True)
            for key, backup in [('app', 'appBackup'), ('profile', 'profileBackup')]:
                journal['phase'] = key + '-checkpoint-pending'
                write(journal_file, journal)
                rename_parents.move(p[key], p[backup], checkpoint[key])
            journal['phase'] = 'enrollment-checkpoint-pending'
            write(journal_file, journal)
            need(file_bytes(ENROLLMENT) and sha(file_bytes(ENROLLMENT)) == vm['enrollmentSha256'])
            rename_parents.move(ENROLLMENT, p['enrollmentBackup'], vm['enrollment'], directory=False)
            need(identity(p['enrollmentBackup'], 0, private=False) == vm['enrollment'])
            journal['phase'] = 'active'
            write(journal_file, journal)
            need(not any(os.path.lexists(p[k]) for k in ['app', 'profile']) and not os.path.lexists(ENROLLMENT))
            need(vm_admission(value, p, p['enrollmentBackup']) == vm)
            original_vm_processes(value, vm, pair)
            return publish(checkpoint, checkpoint_sha, 'active')
        identity(directory, 0, directory=True)
        checkpoint_raw = file_bytes(checkpoint_file, maximum=65536, private=True)
        checkpoint = load(checkpoint_raw)
        closed(checkpoint, ['version', 'kind', 'request', 'helperSourceSha256', 'createdAt', 'paths', 'renameParents', 'profile', 'app', 'appAdmission', 'vm', 'originalTart', 'originalVirtualization', 'closedHost'])
        need(checkpoint['version'] == 1 and checkpoint['kind'] == 'aglit-customer-qualification-maintenance-checkpoint-v1'
             and same_request(value, checkpoint['request']) and checkpoint['helperSourceSha256'] == source_hash
             and checkpoint['paths'] == {k: str(v) for k, v in p.items()})
        rename_parents.admit(checkpoint['renameParents'])
        pair = {'tart': checkpoint['originalTart'], 'virtualization': checkpoint['originalVirtualization']}
        checkpoint_sha = sha(checkpoint_raw)
        journal = load(file_bytes(journal_file, maximum=65536, private=True))
        closed(journal, ['version', 'checkpointSha256', 'phase', 'freshProfile', 'freshApp', 'nativeEventJournalSha256'])
        phases = ['prepared', 'app-checkpoint-pending', 'profile-checkpoint-pending', 'enrollment-checkpoint-pending', 'active', 'app-preserve-pending', 'profile-preserve-pending', 'enrollment-restore-pending', 'profile-restore-pending', 'app-restore-pending', 'restored-pending', 'restored']
        need(journal['version'] == 1 and journal['checkpointSha256'] == checkpoint_sha and journal['phase'] in phases)
        terminal = ROOT / 'receipts' / (value['scopeId'] + '.json')
        if journal['phase'] == 'restored':
            receipt = load(file_bytes(terminal, maximum=65536))
            need(receipt['phase'] == 'restored' and receipt['checkpointSha256'] == checkpoint_sha)
            return receipt
        if value['action'] == 'status':
            need(journal['phase'] == 'active' and occurrence(value['coordinator']['pid'], value['owner']['uid'])[0] == value['coordinator'])
            need(not os.path.lexists(ENROLLMENT) and sha(file_bytes(p['enrollmentBackup'])) == checkpoint['vm']['enrollmentSha256'])
            receipt = load(file_bytes(ROOT / 'active.json', maximum=65536))
            need(receipt['phase'] == 'active' and receipt['checkpointSha256'] == checkpoint_sha and receipt['candidate'] == value['candidate'])
            need(vm_admission(value, p, p['enrollmentBackup']) == checkpoint['vm'])
            original_vm_processes(value, checkpoint['vm'], pair)
            return receipt
        need(value['action'] == 'restore')
        existing_enrollment = p['enrollmentBackup'] if os.path.lexists(p['enrollmentBackup']) else ENROLLMENT
        need(vm_admission(value, p, existing_enrollment) == checkpoint['vm'])
        original_app = p['appBackup'] if os.path.lexists(p['appBackup']) else p['app']
        original_admission = app_admission(original_app, value['original']['installedSourceCommit'])
        need(all(original_admission[k] == checkpoint['appAdmission'][k] for k in ['executableSha256', 'entrySha256', 'asarSha256']))
        # Expired/dead coordinators may be restored by a new explicit root OS
        # authorization. They never remain eligible to collect fresh evidence.
        assert_consumers_closed([p[k] for k in ['profile', 'app', 'freshProfile', 'freshApp', 'profileBackup', 'appBackup']], value['owner']['uid'], checkpoint['originalTart'], checkpoint['originalVirtualization'])
        original_vm_processes(value, checkpoint['vm'], pair)
        if os.path.lexists(ROOT / 'active.json'):
            active = load(file_bytes(ROOT / 'active.json', maximum=65536))
            need(active['scopeId'] == value['scopeId'] and active['checkpointSha256'] == checkpoint_sha)
            os.unlink(ROOT / 'active.json')
            sync_directory(ROOT)
        # Preserve the actual candidate/profile as opaque renamed directories;
        # never delete, merge, copy into the original or follow an unknown path.
        for key, archive in [('app', 'freshApp'), ('profile', 'freshProfile')]:
            original = checkpoint[key]
            if os.path.lexists(p[key]):
                found = identity(p[key], value['owner']['uid'], directory=True, private=False)
                if found != original:
                    if key == 'app':
                        app_admission(p[key], value['candidate']['sourceCommit'], value['candidate'])
                    else:
                        identity(p[key], value['owner']['uid'], directory=True)
                        event_directory = p[key] / 'customer-download-native-observation'
                        event_file = event_directory / 'events.jsonl'
                        if os.path.lexists(event_directory):
                            identity(event_directory, value['owner']['uid'], directory=True)
                            if os.path.lexists(event_file):
                                identity(event_file, value['owner']['uid'])
                                if os.lstat(event_file).st_size > 0:
                                    observed_digest = sha(file_bytes(event_file, value['owner']['uid'], 1048576, True))
                                    need(journal['nativeEventJournalSha256'] is None or journal['nativeEventJournalSha256'] == observed_digest)
                                    journal['nativeEventJournalSha256'] = observed_digest
                    saved = journal['freshApp' if key == 'app' else 'freshProfile']
                    need(saved is None or saved == found)
                    journal['freshApp' if key == 'app' else 'freshProfile'] = found
                    journal['phase'] = key + '-preserve-pending'
                    write(journal_file, journal)
                    rename_parents.move(p[key], p[archive], found)
                else:
                    need(not os.path.lexists(p[key + 'Backup']))
            elif os.path.lexists(p[archive]):
                saved = journal['freshApp' if key == 'app' else 'freshProfile']
                need(saved is not None and identity(p[archive], value['owner']['uid'], directory=True, private=False) == saved)
        for key, archive in [('freshApp', 'freshApp'), ('freshProfile', 'freshProfile')]:
            saved = journal[key]
            need((not os.path.lexists(p[archive])) if saved is None else identity(p[archive], value['owner']['uid'], directory=True, private=False) == saved)
        if journal['nativeEventJournalSha256'] is not None:
            event = p['freshProfile'] / 'customer-download-native-observation/events.jsonl'
            identity(event.parent, value['owner']['uid'], directory=True)
            need(sha(file_bytes(event, value['owner']['uid'], 1048576, True)) == journal['nativeEventJournalSha256'])
        journal['phase'] = 'enrollment-restore-pending'
        write(journal_file, journal)
        exists_original, exists_backup = os.path.lexists(ENROLLMENT), os.path.lexists(p['enrollmentBackup'])
        need(exists_original != exists_backup)
        selected = ENROLLMENT if exists_original else p['enrollmentBackup']
        need(identity(selected, 0, private=False) == checkpoint['vm']['enrollment']
             and sha(file_bytes(selected)) == checkpoint['vm']['enrollmentSha256'])
        if exists_backup:
            rename_parents.move(p['enrollmentBackup'], ENROLLMENT, checkpoint['vm']['enrollment'], directory=False)
        for key, backup in [('profile', 'profileBackup'), ('app', 'appBackup')]:
            journal['phase'] = key + '-restore-pending'
            write(journal_file, journal)
            rename_parents.move(p[backup], p[key], checkpoint[key])
        need(vm_admission(value, p) == checkpoint['vm']
             and app_admission(p['app'], value['original']['installedSourceCommit']) == checkpoint['appAdmission'])
        assert_consumers_closed([p[k] for k in ['profile', 'app', 'freshProfile', 'freshApp']], value['owner']['uid'], checkpoint['originalTart'], checkpoint['originalVirtualization'])
        original_vm_processes(value, checkpoint['vm'], pair)
        journal['phase'] = 'restored-pending'
        write(journal_file, journal)
        if os.path.lexists(terminal):
            receipt = load(file_bytes(terminal, maximum=65536))
            need(receipt['phase'] == 'restored' and receipt['checkpointSha256'] == checkpoint_sha
                 and receipt['candidate'] == value['candidate'] and receipt['owner'] == value['owner']
                 and receipt['originalRestored'] is True
                 and receipt['freshProfilePreserved'] == (journal['freshProfile'] is not None)
                 and receipt.get('nativeEventJournalSha256') == journal['nativeEventJournalSha256'])
        else:
            receipt = publish(checkpoint, checkpoint_sha, 'restored', journal['freshProfile'] is not None, journal['nativeEventJournalSha256'])
        journal['phase'] = 'restored'
        write(journal_file, journal)
        return receipt
    finally:
        if rename_parents is not None:
            rename_parents.close()
        os.close(lock)


if __name__ == '__main__':
    try:
        data = sys.stdin.buffer.read(16385)
        need(len(data) <= 16384)
        result = main(data)
        sys.stdout.buffer.write(encode(result))
    except Exception:
        # Fixed diagnostic only: root enrollment, profile contents, capabilities,
        # native argv, tokens and arbitrary exception text never reach stdout.
        sys.stderr.write('Administrative customer qualification scope is unavailable; original checkpoints preserved.\n')
        sys.exit(1)
