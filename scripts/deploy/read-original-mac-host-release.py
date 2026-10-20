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
        app = apps[0]
        custody.directory(app)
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
             entry.get('kind') == 'aglit-customer-controller-entry-v1' and entry.get('sourceCommit') == public['sourceCommit'] and
             entry.get('version') == public['version'])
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
            need(any(r.get('n', '').split(' type=')[0] == str(endpoint) for r in records))
            return digest(birth)
        birth = occurrence()
        custody.check()
        need(stamp(endpoint.lstat()) == stamp(socket_stat) and alias.resolve() == directory and
             (alias.lstat().st_dev, alias.lstat().st_ino) == (alias_stat.st_dev, alias_stat.st_ino) and occurrence() == birth)
        identity = {'kind': 'aglit-original-mac-host-release-v1', 'uid': uid, 'pid': pid, 'birthDigest': birth,
                    'instanceId': owner['instanceId'], 'sourceCommit': public['sourceCommit'], 'version': public['version'],
                    'deviceId': data['deviceId'], 'deviceFingerprint': data['fingerprint'],
                    'physicalHostSha256': digest(machines[0].upper()), 'enrollmentSha256': digest(enrollment_bytes),
                    'vmConfigSha256': config_sha, 'ownerRecordSha256': digest(descriptor),
                    'socketIdentity': [socket_stat.st_dev, socket_stat.st_ino],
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
