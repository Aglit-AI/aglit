#!/usr/bin/env python3
"""Fixed read-only original physical-Mac Host observer. Never sends a capability."""
import base64
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import selectors
import stat
import subprocess
import sys
import time


def need(value):
    if not value:
        raise ValueError('Original Mac Host release proof unavailable')


def digest(body):
    return hashlib.sha256(body).hexdigest()


def stamp(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_uid, s.st_nlink,
            s.st_size, s.st_mtime_ns, s.st_ctime_ns)


# Every child is a fixed, read-only system query. Bounded pipes and actual close
# are joined; an error never starts an app, sends a socket request or touches a VM.
def native(argv, body=None, maximum=262144, timeout=15):
    child = subprocess.Popen(argv, stdin=subprocess.PIPE if body is not None else subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             env={'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'LC_ALL': 'C'})
    selector, chunks, errors, total = selectors.DefaultSelector(), [], [], 0
    try:
        if body is not None:
            need(len(body) <= 65536)
            child.stdin.write(body)
            child.stdin.close()
        for stream in (child.stdout, child.stderr):
            os.set_blocking(stream.fileno(), False)
            selector.register(stream, selectors.EVENT_READ)
        deadline = time.monotonic() + timeout
        while selector.get_map():
            need(time.monotonic() < deadline)
            for key, _ in selector.select(min(.2, max(0, deadline-time.monotonic()))):
                block = os.read(key.fileobj.fileno(), 16384)
                if not block:
                    selector.unregister(key.fileobj)
                    continue
                total += len(block)
                need(total <= maximum)
                (chunks if key.fileobj is child.stdout else errors).append(block)
        need(child.wait(timeout=max(.1, deadline-time.monotonic())) == 0)
        return b''.join(chunks)
    finally:
        selector.close()
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait(timeout=2)
        child.stdout.close()
        child.stderr.close()


class Custody:
    def __init__(self, uid):
        self.uid, self.files, self.parents = uid, [], {}

    def directory(self, path, owner=None, private=False):
        path = Path(path)
        current = path
        while current != current.parent:
            s = current.lstat()
            system_temporary = current == Path('/private/tmp') and s.st_uid == 0 and s.st_mode & stat.S_ISVTX
            system_applications = current == Path('/Applications') and s.st_uid == 0 and s.st_gid in (0, 80)
            need(stat.S_ISDIR(s.st_mode) and not stat.S_ISLNK(s.st_mode) and current.resolve() == current and
                 (not s.st_mode & 0o022 or system_temporary or system_applications and not s.st_mode & 0o002))
            if current == path:
                need(s.st_uid == owner if owner is not None else s.st_uid in (0, self.uid))
                need(not private or not s.st_mode & 0o077)
            if current not in self.parents:
                self.parents[current] = (s.st_dev, s.st_ino, s.st_uid, s.st_mode)
            current = current.parent

    def held(self, path, maximum, owner=None, private=False):
        path = Path(path)
        self.directory(path.parent)
        before = path.lstat()
        need(stat.S_ISREG(before.st_mode) and not stat.S_ISLNK(before.st_mode) and
             before.st_nlink == 1 and 0 < before.st_size <= maximum and
             path.resolve() == path and not before.st_mode & 0o022 and
             (before.st_uid == owner if owner is not None else before.st_uid in (0, self.uid)) and
             (not private or not before.st_mode & 0o077))
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            need(stamp(os.fstat(fd)) == stamp(before))
            self.files.append((path, fd, before))
            return fd, before
        except Exception:
            os.close(fd)
            raise

    def read(self, path, maximum, owner=None, private=False):
        fd, before = self.held(path, maximum, owner, private)
        body = os.pread(fd, before.st_size + 1, 0)
        need(len(body) == before.st_size)
        self.check()
        return body

    def hash(self, path, maximum):
        fd, before = self.held(path, maximum)
        sha, offset = hashlib.sha256(), 0
        while chunk := os.pread(fd, 131072, offset):
            offset += len(chunk)
            need(offset <= before.st_size)
            sha.update(chunk)
        need(offset == before.st_size)
        self.check()
        return sha.hexdigest(), before

    def check(self):
        for path, expected in self.parents.items():
            s = path.lstat()
            need(not stat.S_ISLNK(s.st_mode) and path.resolve() == path and
                 (s.st_dev, s.st_ino, s.st_uid, s.st_mode) == expected)
        for path, fd, before in self.files:
            need(stamp(path.lstat()) == stamp(before) == stamp(os.fstat(fd)))

    def close(self):
        for _, fd, _ in self.files:
            os.close(fd)


def lsof_files(pid):
    raw = native(['/usr/sbin/lsof', '-n', '-P', '-a', '-p', str(pid), '-F0pufnDi'])
    records, current, process = [], None, {}
    for field in raw.split(b'\0'):
        field = field.lstrip(b'\n')
        if not field:
            continue
        kind, value = chr(field[0]), field[1:].decode('utf-8', 'strict')
        if kind == 'f':
            if current is not None:
                records.append(current)
            current = {'f': value}
        elif current is None:
            process[kind] = value
        else:
            current[kind] = value
    if current is not None:
        records.append(current)
    need(process.get('p') == str(pid) and process.get('u') == str(os.getuid()))
    return records


def canonical(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()


def native_app_process(apps, uid):
    # Only fixed code-owned app locations are candidates. Process discovery is
    # followed by signature, loaded-file, original-enrollment and guest checks.
    images = {str(app/'Contents/MacOS/Aglit AI'): app for app in apps}
    matches = []
    for line in native(['/bin/ps', '-U', str(uid), '-ww', '-o', 'pid=,comm=']).decode().splitlines():
        match = re.fullmatch(r'\s*([0-9]+)\s+(.+)', line)
        if match and match[2] in images:
            matches.append((images[match[2]], int(match[1])))
    need(len(matches) == 1 and matches[0][1] > 1)
    return matches[0]


def warm_generation(custody, profile, public, uid):
    current_bytes = custody.read(profile/'host-generation-current.json', 16384, uid, True)
    current = json.loads(current_bytes)
    common = {'requestId', 'sourceCommit', 'receiptSha256', 'resourcesSha256',
              'identitySha256', 'accountSha256', 'accountState', 'pid', 'birth'}
    need(isinstance(current, dict) and set(current) == common | {'kind', 'version', 'previousSource'} and
         current['kind'] == 'aglit-host-generation-current-v1' and
         current['sourceCommit'] == public['sourceCommit'] and current['version'] == public['version'] and
         re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}', current['requestId']) and
         all(re.fullmatch('[a-f0-9]{64}', current[key]) for key in
             ('receiptSha256', 'resourcesSha256', 'identitySha256', 'accountSha256')) and
         re.fullmatch('[a-f0-9]{40}', current['previousSource']) and
         current['accountState'] in ('signed-in', 'signed-out') and type(current['pid']) is int and
         current['pid'] > 1 and isinstance(current['birth'], str) and 0 < len(current['birth']) <= 128)
    version = current['kind'][-2:]
    directory = profile/'host-generations'/public['sourceCommit']
    custody.directory(directory, uid, True)
    active_bytes = custody.read(directory/('active-'+current['requestId']+'.json'), 16384, uid, True)
    active = json.loads(active_bytes)
    need(isinstance(active, dict) and set(active) == common | {'kind', 'capability', 'phase'} and
         active['kind'] == 'aglit-host-generation-ready-'+version and active['phase'] == 'active' and
         all(active[key] == current[key] for key in common))
    pending = profile/'host-generation-pending.json'
    completed = directory/('completed-'+current['requestId']+'.json')
    ticket_file = pending if os.path.lexists(pending) else completed
    ticket_bytes = custody.read(ticket_file, 16384, uid, True)
    ticket = json.loads(ticket_bytes)
    ticket_keys = {'kind', 'mode', 'requestId', 'capability', 'sourceCommit', 'version', 'receiptSha256',
                   'resourcesSha256', 'previousSource', 'previousPid', 'previousBirth', 'identitySha256',
                   'accountSha256', 'accountState'}
    need(isinstance(ticket, dict) and set(ticket) == ticket_keys and
         ticket['kind'] == 'aglit-host-generation-ticket-'+version and ticket['mode'] == 'adopted' and
         all(ticket[key] == current[key] for key in (ticket_keys & set(current)) - {'kind'}) and
         re.fullmatch('[a-f0-9]{64}', ticket['capability']) and ticket['capability'] == active['capability'] and
         type(ticket['previousPid']) is int and ticket['previousPid'] > 1 and
         isinstance(ticket['previousBirth'], str) and 0 < len(ticket['previousBirth']) <= 128)
    resources_bytes = custody.read(directory/'resources.json', 16384, uid)
    resources = json.loads(resources_bytes)
    need(digest(resources_bytes) == current['resourcesSha256'] and isinstance(resources, dict) and
         set(resources) == {'kind', 'entrySha256', 'appAsarSha256'} and
         resources['kind'] == 'aglit-host-generation-resources-v1')
    files = {row['path']: row['sha256'] for row in public['files']}
    need(resources['entrySha256'] == files.get('Contents/Resources/customer-host-entry.json') and
         resources['appAsarSha256'] == files.get('Contents/Resources/app.asar'))
    receipt = json.loads(custody.read(directory/'receipt.json', 65536, uid))
    need(isinstance(receipt, dict) and
         set(receipt) == {'kind', 'package', 'platform', 'version', 'sourceCommit', 'assets', 'hostUpdateProtocol'} and
         receipt['kind'] == 'aglit-github-release-v1' and receipt['package'] == 'host-app' and
         receipt['platform'] == 'mac' and receipt['version'] == public['version'] and
         receipt['sourceCommit'] == public['sourceCommit'] and
         receipt['hostUpdateProtocol'] in ('warm-generation-v1', 'warm-generation-v2') and
         digest(canonical(receipt)) == current['receiptSha256'] and isinstance(receipt['assets'], list) and
         len(receipt['assets']) == 3)
    zip_rows = [row for row in receipt['assets'] if isinstance(row, dict) and row.get('name') == public['zipName']]
    need(len(zip_rows) == 1 and zip_rows[0].get('size') == public['zipBytes'] and
         zip_rows[0].get('sha256') == public['zipSha256'])
    # Current/active/ticket describe historical activation. Cold reopening uses
    # a new native occurrence without rewriting that completed transfer proof.
    app, pid = native_app_process([directory/'Aglit AI.app'], uid)
    witness = {'ownershipKind': 'active-host-generation', 'ownerRecordSha256': digest(current_bytes),
               'activationSha256': digest(active_bytes), 'ticketSha256': digest(ticket_bytes)}
    return app, pid, witness, [] if ticket_file == pending else [pending], receipt['hostUpdateProtocol']


def legacy_owner(custody, profile, home, public, uid):
    descriptor = custody.read(profile/'managed-update-owner.json', 4096, uid, True)
    owner = json.loads(descriptor)
    need(set(owner) == {'kind', 'endpoint', 'capability', 'pid', 'owner', 'installedSource', 'executable', 'instanceId'} and
         owner['kind'] == 'aglit-host-update-owner-v1' and owner['owner'] == {'uid': uid} and
         owner['installedSource'] == public['sourceCommit'] and type(owner['pid']) is int and owner['pid'] > 1 and
         re.fullmatch('[a-f0-9]{64}', owner['capability']) and re.fullmatch('[a-f0-9-]{36}', owner['instanceId']))
    # Capability stays only in this private local read; it is never used,
    # copied, logged, put in argv, or included in the returned proof.
    endpoint, pid = Path(owner['endpoint']), owner['pid']
    need(re.fullmatch(r'/private/tmp/aglit-host-update-[A-Za-z0-9_-]{6,64}/owner\.sock', str(endpoint)))
    custody.directory(endpoint.parent, uid, True)
    socket_stat = endpoint.lstat()
    need(stat.S_ISSOCK(socket_stat.st_mode) and socket_stat.st_uid == uid and
         not socket_stat.st_mode & 0o077 and endpoint.resolve() == endpoint)
    app_candidates = (home/'Applications/Aglit AI.app', Path('/Applications/Aglit AI.app'))
    apps = [app for app in app_candidates if owner['executable'] == str(app/'Contents/MacOS/Aglit AI')]
    need(len(apps) == 1)
    ownership = {'instanceId': owner['instanceId'], 'ownerRecordSha256': digest(descriptor),
                 'socketIdentity': [socket_stat.st_dev, socket_stat.st_ino]}
    return apps[0], pid, ownership, endpoint, socket_stat


def main():
    need(sys.platform == 'darwin' and os.getuid() > 0 and len(sys.argv) == 2 and len(sys.argv[1]) <= 32768)
    data = json.loads(base64.b64decode(sys.argv[1], validate=True))
    need(set(data) == {'deviceId', 'fingerprint', 'vmName', 'publicHost'})
    need(re.fullmatch('[a-f0-9]{16}', data['deviceId']) and re.fullmatch('[a-f0-9]{64}', data['fingerprint']) and
         isinstance(data['vmName'], str) and re.fullmatch('[A-Za-z0-9._-]{1,128}', data['vmName']) and data['vmName'] not in ('.', '..'))
    public = data['publicHost']
    need(set(public) == {'kind', 'sourceCommit', 'version', 'bundleId', 'files', 'zipName', 'zipBytes', 'zipSha256'} and
         public['kind'] == 'aglit-public-mac-host-build-v1' and re.fullmatch('[a-f0-9]{40}', public['sourceCommit']) and
         re.fullmatch(r'\d+\.\d+\.\d+', public['version']) and public['bundleId'] in ('ai.aglit.desktop', 'ai.aglit.customer-host'))
    uid, home = os.getuid(), Path.home()
    custody = Custody(uid)
    try:
        profile = home / 'Library/Application Support/Aglit Customer Host'
        custody.directory(profile, uid, True)
        current_file, pending_file = profile/'host-generation-current.json', profile/'host-generation-pending.json'
        legacy_file = profile/'managed-update-owner.json'
        endpoint = socket_stat = None
        expected_protocol = None
        absent = []
        if os.path.lexists(current_file):
            app, pid, ownership, absent, expected_protocol = warm_generation(custody, profile, public, uid)
        elif not os.path.lexists(legacy_file):
            need(not os.path.lexists(pending_file))
            app, pid = native_app_process((home/'Applications/Aglit AI.app', Path('/Applications/Aglit AI.app')), uid)
            ownership = {'ownershipKind': 'direct-vendor-controller'}
            absent = [current_file, pending_file, legacy_file]
        else:
            app, pid, ownership, endpoint, socket_stat = legacy_owner(custody, profile, home, public, uid)
            absent = [current_file, pending_file]
        custody.directory(app)
        need(all(not os.path.lexists(file) for file in absent))
        expected_paths = {'Contents/MacOS/Aglit AI', 'Contents/Resources/app.asar', 'Contents/Resources/customer-host-entry.json',
                          'Contents/Info.plist', 'Contents/_CodeSignature/CodeResources'}
        need(isinstance(public['files'], list) and len(public['files']) == 5 and
             {row['path'] for row in public['files']} == expected_paths)
        files, stats = {}, {}
        for row in public['files']:
            need(set(row) == {'path', 'bytes', 'sha256'} and type(row['bytes']) is int and
                 0 < row['bytes'] <= 1024**3 and re.fullmatch('[a-f0-9]{64}', row['sha256']))
            actual_hash, s = custody.hash(app/row['path'], 1024**3)
            need(actual_hash == row['sha256'] and s.st_size == row['bytes'])
            files[row['path']], stats[row['path']] = actual_hash, s
        info = plistlib.loads(custody.read(app/'Contents/Info.plist', 1024**2))
        entry = json.loads(custody.read(app/'Contents/Resources/customer-host-entry.json', 16384))
        need(info.get('CFBundleIdentifier') == public['bundleId'] and info.get('CFBundleExecutable') == 'Aglit AI' and
             info.get('CFBundleShortVersionString') == public['version'] and
             entry.get('kind') in ('aglit-customer-controller-entry-v1', 'aglit-customer-controller-entry-v2') and entry.get('sourceCommit') == public['sourceCommit'] and
             entry.get('version') == public['version'])
        if expected_protocol is not None:
            need(entry.get('hostUpdateProtocol') == expected_protocol)
        if ownership.get('ownershipKind') == 'direct-vendor-controller':
            need(entry['kind'] == 'aglit-customer-controller-entry-v2' and
                 entry.get('setupSource') == 'official-vendor-image' and entry.get('hostUpdateProtocol') == 'warm-generation-v2')
        requirement = '=identifier "'+public['bundleId']+'" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"'
        native(['/usr/bin/codesign', '--verify', '--deep', '--strict', '--all-architectures', '-R', requirement, str(app)], timeout=30)
        enrollment_file = Path('/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json')
        for parent in (enrollment_file.parent, *enrollment_file.parent.parents):
            if parent == Path('/'):
                break
            custody.directory(parent, 0)
        enrollment_bytes = custody.read(enrollment_file, 32768, 0)
        enrollment = json.loads(enrollment_bytes)
        need(set(enrollment) - {'vmConfigCanonicalSha256'} == {'kind', 'uid', 'physicalHostUuid', 'vmDirectory',
             'vmConfigSha256', 'deviceId', 'devicePublicKey', 'options'} and
             enrollment['kind'] == 'aglit-managed-mac-host-enrollment-v1' and enrollment['uid'] == uid and
             enrollment['deviceId'] == data['deviceId'] and enrollment['options']['vmId'] == data['vmName'])
        ioreg = native(['/usr/sbin/ioreg', '-rd1', '-c', 'IOPlatformExpertDevice'], maximum=65536)
        machines = re.findall(rb'"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"', ioreg)
        need(len(machines) == 1 and machines[0].decode().upper() == enrollment['physicalHostUuid'].upper())
        key = native(['/usr/bin/openssl', 'pkey', '-pubin', '-outform', 'DER'], enrollment['devicePublicKey'].encode(), maximum=16384)
        need(digest(key) == data['fingerprint'])
        directory = Path(enrollment['vmDirectory'])
        custody.directory(directory, uid)
        alias = home/'.tart/vms'/data['vmName']
        alias_stat = alias.lstat()
        need(alias_stat.st_uid == uid and (stat.S_ISLNK(alias_stat.st_mode) or stat.S_ISDIR(alias_stat.st_mode)) and
             alias.resolve() == directory)
        config = custody.read(directory/'config.json', 65536, uid)
        config_sha = digest(config)
        if 'vmConfigCanonicalSha256' in enrollment:
            need(digest(native(['/usr/bin/plutil', '-convert', 'xml1', '-o', '-', '-'], config)) == enrollment['vmConfigCanonicalSha256'])
        else:
            need(config_sha == enrollment['vmConfigSha256'])
        executable = str(app/'Contents/MacOS/Aglit AI')
        def occurrence():
            need(native(['/bin/ps', '-p', str(pid), '-o', 'uid=']).strip() == str(uid).encode() and
                 native(['/bin/ps', '-p', str(pid), '-o', 'comm=']).strip().decode() == executable)
            birth = native(['/bin/ps', '-p', str(pid), '-o', 'lstart=']).strip()
            need(bool(birth))
            records = lsof_files(pid)
            for name, descriptor_kind in (('Contents/MacOS/Aglit AI', 'txt'), ('Contents/Resources/app.asar', None)):
                s = stats[name]
                matches = [r for r in records if r.get('n') == str(app/name) and
                           (r.get('f') == 'txt' if descriptor_kind else re.fullmatch(r'\d+[ruw]?', r.get('f', ''))) and
                           r.get('i') == str(s.st_ino) and r.get('D', '').lower() == hex(s.st_dev)]
                need(len(matches) >= 1)
            if endpoint is not None:
                need(any(r.get('n', '').split(' type=')[0] == str(endpoint) for r in records))
            return digest(birth)
        birth = occurrence()
        custody.check()
        need((endpoint is None or stamp(endpoint.lstat()) == stamp(socket_stat)) and
             all(not os.path.lexists(file) for file in absent) and alias.resolve() == directory and
             (alias.lstat().st_dev, alias.lstat().st_ino) == (alias_stat.st_dev, alias_stat.st_ino) and occurrence() == birth)
        if endpoint is None:
            need(native_app_process([app], uid) == (app, pid))
        identity = {'kind': 'aglit-original-mac-host-release-v1', 'uid': uid, 'pid': pid, 'birthDigest': birth,
                    'sourceCommit': public['sourceCommit'], 'version': public['version'],
                    'deviceId': data['deviceId'], 'deviceFingerprint': data['fingerprint'],
                    'physicalHostSha256': digest(machines[0].upper()), 'enrollmentSha256': digest(enrollment_bytes),
                    'vmConfigSha256': config_sha, **ownership,
                    'loadedFileIdentities': {name: [stats[name].st_dev, stats[name].st_ino] for name in
                                             ('Contents/MacOS/Aglit AI', 'Contents/Resources/app.asar')}, 'files': files}
        custody.check()
        print(json.dumps({'identity': identity, 'observedAt': int(time.time()*1000)}, separators=(',', ':')))
    finally:
        custody.close()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Original physical Mac Host proof unavailable; preserve its native owner and work', file=sys.stderr)
        sys.exit(1)
