"""Import a verified R2 capture into private Tart storage before target promotion."""
import errno
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

FOLLOW_CAPTURE_CHUNK_SIZE = 64 * 1024 ** 2

class R2RequestError(RuntimeError):
    def __init__(self, status):
        self.status = status
        super().__init__('R2 GET returned HTTP {}'.format(status))


def validate_manifest(config, raw):
    manifest = json.loads(raw)
    prefix = manifest.get('partPrefix', '')
    if (manifest.get('format') != 'aglit-vm-chunks-v1' or manifest.get('artifactFormat') != 'tartExport'
            or manifest.get('objectKey') != config['objectKey'] or manifest.get('vmName') != config['vmName']
            or manifest.get('sourceHost') != config['sourceHost']
            or not re.fullmatch(re.escape(config['objectKey'] + '.parts/') + r'[0-9a-f-]{36}', prefix)):
        raise ValueError('Capture manifest does not match the selected source image')
    for key in ('size', 'partCount', 'chunkSize', 'sourceDiskBytes'):
        if type(manifest.get(key)) is not int or manifest[key] <= 0:
            raise ValueError('Complete capture metadata required: ' + key)
    for key in ('sha256', 'sourceConfigSha256'):
        if not re.fullmatch(r'[0-9a-f]{64}', manifest.get(key, '')):
            raise ValueError('Complete capture checksum required: ' + key)
    size, count, chunk_size = (manifest[key] for key in ('size', 'partCount', 'chunkSize'))
    if chunk_size > 256 * 1024 ** 2 or count != (size + chunk_size - 1) // chunk_size:
        raise ValueError('Invalid capture chunk geometry')
    specs = manifest.get('sourceSpecs')
    if (not isinstance(specs, dict) or set(specs) != {'CPU', 'Memory', 'Disk'}
            or any(type(value) is not int or value <= 0 for value in specs.values())
            or manifest['sourceDiskBytes'] != specs['Disk'] * 1000 ** 3):
        raise ValueError('Complete source VM specifications required')
    return manifest


class FollowingCapture:
    """Receive an exact live capture privately; only its complete manifest permits acceptance."""
    def __init__(self, config, request, timeout_seconds, poll_seconds):
        self.config, self.request = config, request
        self.prefix = config['followPartPrefix']
        if not re.fullmatch(re.escape(config['objectKey'] + '.parts/') + r'[0-9a-f-]{36}', self.prefix):
            raise ValueError('Follow prefix must belong to the selected image capture namespace')
        snapshot = config.get('sourceSnapshot')
        if (not isinstance(snapshot, dict) or set(snapshot) != {'sourceConfigSha256', 'sourceDiskBytes', 'sourceSpecs'}
                or not re.fullmatch(r'[0-9a-f]{64}', snapshot.get('sourceConfigSha256', ''))):
            raise ValueError('Following capture requires a verified stopped-source snapshot')
        specs = snapshot['sourceSpecs']
        if (not isinstance(specs, dict) or set(specs) != {'CPU', 'Memory', 'Disk'}
                or any(type(v) is not int or v <= 0 for v in specs.values())
                or type(snapshot['sourceDiskBytes']) is not int
                or snapshot['sourceDiskBytes'] != specs['Disk'] * 1000 ** 3):
            raise ValueError('Following capture requires complete source specifications')
        self.snapshot = snapshot
        self.chunk_size = FOLLOW_CAPTURE_CHUNK_SIZE
        self.deadline = time.monotonic() + timeout_seconds
        self.poll_seconds = poll_seconds
        self.cancelled = threading.Event()
        self.lock = threading.Lock()
        self.manifest = None

    def check_live(self):
        if self.cancelled.is_set(): raise RuntimeError('Following capture cancelled')
        if time.monotonic() > self.deadline: raise TimeoutError('Complete capture manifest deadline exceeded')

    def request_retry(self, key):
        for attempt in range(5):
            self.check_live()
            try:
                return self.request('GET', key)
            except R2RequestError as error:
                if error.status not in (408, 429) and error.status < 500: raise
                if attempt == 4: raise
            except (OSError, http.client.HTTPException):
                if attempt == 4: raise
            print('Retrying live capture download (attempt {}/5)'.format(attempt + 2), flush=True)
            self.cancelled.wait(min(self.poll_seconds, 2 * (attempt + 1)))

    def complete(self):
        with self.lock:
            self.check_live()
            if self.manifest is not None: return self.manifest
            try:
                raw = self.request_retry(self.prefix + '/manifest.json')
                pointer = self.request_retry(self.config['objectKey'] + '.manifest.json')
            except R2RequestError as error:
                if error.status == 404: return None
                raise
            manifest = validate_manifest(self.config, raw)
            if manifest['partPrefix'] != self.prefix or pointer != raw:
                raise ValueError('Complete capture differs from the selected live namespace or image pointer')
            if manifest['chunkSize'] != self.chunk_size:
                raise ValueError('Live capture chunk size changed')
            if any(manifest[k] != v for k, v in self.snapshot.items()):
                raise ValueError('Complete capture differs from the stopped-source snapshot')
            self.manifest = manifest
            return manifest

    def download(self, index):
        failures = 0
        while True:
            self.check_live()
            if self.manifest is not None and index >= self.manifest['partCount']: return None
            try:
                body = self.request_retry(self.prefix + '/' + str(index).zfill(6))
                if not body or len(body) > self.chunk_size: raise RuntimeError('Invalid live capture chunk length')
                return body
            except R2RequestError as error:
                if error.status != 404:
                    raise
                else:
                    manifest = self.complete()
                    if manifest is not None:
                        if index >= manifest['partCount']: return None
                        failures += 1
                        if failures >= 5: raise RuntimeError('Published complete capture is missing a chunk')
            self.cancelled.wait(self.poll_seconds)


def restore(config, request, *, tart=None, home=None, reserve_bytes=8 * 1024 ** 3,
            follow_timeout_seconds=36 * 3600, follow_poll_seconds=5):
    home = Path(home or Path.home())
    tart = tart or next((p for p in (shutil.which('tart'), str(home / '.local/bin/tart'), '/opt/homebrew/bin/tart', '/usr/local/bin/tart') if p and os.path.isfile(p)), None)
    if not tart:
        raise RuntimeError('Tart is not installed')
    vm = config['vmName']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+', vm) or vm in ('.', '..'):
        raise ValueError('Invalid target VM name')
    follower = None
    if config.get('followPartPrefix'):
        follower = FollowingCapture(config, request, follow_timeout_seconds, follow_poll_seconds)
        manifest = follower.snapshot
        chunk_size, count, size = follower.chunk_size, None, None
    else:
        raw = request('GET', config['objectKey'] + '.manifest.json')
        manifest = validate_manifest(config, raw)
        prefix = manifest['partPrefix']
        size, count, chunk_size = (manifest[key] for key in ('size', 'partCount', 'chunkSize'))
        if request('GET', prefix + '/manifest.json') != raw:
            raise ValueError('Immutable capture manifest differs from image pointer')
    path = Path(config['restorePath'])
    path = home / str(path)[2:] if str(path).startswith('~/') else path if path.is_absolute() else home / path
    path = Path(os.path.abspath(path))
    tart_home = Path(os.environ.get('TART_HOME', str(home / '.tart')))
    link = tart_home / 'vms' / vm
    if path == home or path == Path('/') or path == tart_home or path == link.parent:
        raise ValueError('Unsafe restore destination')
    def snapshot(p):
        if not os.path.lexists(p): return None
        stat = os.lstat(p)
        return (stat.st_dev, stat.st_ino, stat.st_mode, os.readlink(p) if p.is_symlink() else None)
    def state(name, env=None):
        return json.loads(subprocess.check_output([tart, 'get', name, '--format', 'json'], env=env, timeout=20))
    def require_stopped_target():
        listed = json.loads(subprocess.check_output([tart, 'list', '--format', 'json'], timeout=20))
        if any(row.get('Name') == vm for row in listed):
            info = state(vm)
            if info.get('Running') or info.get('State') != 'stopped':
                raise RuntimeError('Existing target VM must be stopped; restore does not stop it')
        return listed
    require_stopped_target()
    originals = {p: snapshot(p) for p in (path, link)}
    if any(originals.values()):
        raise RuntimeError('Streaming restore requires an empty destination; existing target preserved')
    path.parent.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(path.parent).free < manifest['sourceDiskBytes'] + reserve_bytes:
        raise RuntimeError('Insufficient target space for logical disk plus restore reserve')
    lock_path = path.parent / ('.' + vm + '.restore.lock')
    with open(lock_path, 'a') as lock:
        os.chmod(lock_path, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.TemporaryDirectory(prefix='.aglit-vm-restore-', dir=path.parent) as directory:
            stage = Path(directory)
            fifo = stage / 'capture.tvm'
            os.mkfifo(fifo, 0o600)
            private_home = stage / 'tart'
            private_home.mkdir()
            env = dict(os.environ, TART_HOME=str(private_home))
            candidate = 'restore-' + str(uuid.uuid4())
            with open(stage / 'import.log', 'w+b') as diagnostic:
                process = subprocess.Popen([tart, 'import', str(fifo), candidate], env=env, stdout=diagnostic, stderr=diagnostic)
                fd = None
                executor = ThreadPoolExecutor(max_workers=4)
                try:
                    deadline = time.monotonic() + 36 * 3600
                    connect_deadline = time.monotonic() + 60
                    while fd is None:
                        if process.poll() is not None or time.monotonic() > connect_deadline:
                            raise RuntimeError('Tart importer did not open the archive stream')
                        try: fd = os.open(fifo, os.O_WRONLY | os.O_NONBLOCK)
                        except OSError as error:
                            if error.errno != errno.ENXIO: raise
                            time.sleep(.05)
                    def download(index):
                        expected = min(chunk_size, size - index * chunk_size)
                        for attempt in range(5):
                            try:
                                body = request('GET', prefix + '/' + str(index).zfill(6))
                                if len(body) != expected: raise RuntimeError('Capture chunk length differs from manifest')
                                return body
                            except Exception:
                                if attempt == 4: raise
                                time.sleep(2 * (attempt + 1))
                    reader = follower.download if follower else download
                    pending = {i: executor.submit(reader, i) for i in range(4 if follower else min(4, count))}
                    digest, written = hashlib.sha256(), 0
                    index = 0
                    while count is None or index < count:
                        body = pending.pop(index).result()
                        if body is None:
                            manifest = follower.complete()
                            size, count = manifest['size'], manifest['partCount']
                            if index != count: raise RuntimeError('Live capture ended at the wrong chunk')
                            break
                        digest.update(body)
                        view = memoryview(body)
                        while view:
                            if process.poll() is not None or time.monotonic() > deadline:
                                raise RuntimeError('Tart import stopped or restore deadline exceeded')
                            try:
                                used = os.write(fd, view[:1024 * 1024])
                                view = view[used:]
                            except BlockingIOError:
                                select.select([], [fd], [], 1)
                        written += len(body)
                        if count is None or index + 4 < count: pending[index + 4] = executor.submit(reader, index + 4)
                        print('Restored stream chunk {}/{} ({} MiB)'.format(index + 1, count if count is not None else 'live', written // (1024 ** 2)), flush=True)
                        index += 1
                    os.close(fd)
                    fd = None
                    if written != size or digest.hexdigest() != manifest['sha256']:
                        raise RuntimeError('Complete archive size/SHA-256 verification failed; target preserved')
                    if process.wait(timeout=300) != 0:
                        raise RuntimeError('Tart rejected the verified archive; target preserved')
                    imported = private_home / 'vms' / candidate
                    if imported.is_symlink() or not imported.is_dir(): raise RuntimeError('Importer did not produce a private VM directory')
                    if hashlib.sha256((imported / 'config.json').read_bytes()).hexdigest() != manifest['sourceConfigSha256']:
                        raise RuntimeError('Imported hardware configuration differs from captured source')
                    info = state(candidate, env)
                    if info.get('Running') or info.get('State') != 'stopped': raise RuntimeError('Imported candidate must remain stopped')
                    if any(info.get(key) != value for key, value in manifest.get('sourceSpecs', {}).items()):
                        raise RuntimeError('Imported VM specifications differ from source')
                    source_mac = json.loads((imported / 'config.json').read_bytes()).get('macAddress')
                    if not isinstance(source_mac, str) or not re.fullmatch(r'(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}', source_mac):
                        raise RuntimeError('Captured VM MAC address is invalid')
                    for row in require_stopped_target():
                        name = row.get('Name')
                        if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9_.-]+', name):
                            raise RuntimeError('Cannot inspect registered VM identity')
                        other = json.loads((tart_home / 'vms' / name / 'config.json').read_bytes())
                        if str(other.get('macAddress', '')).lower() == source_mac.lower():
                            raise RuntimeError('Captured MAC address conflicts with a registered VM; target preserved')
                    if any(snapshot(p) != old for p, old in originals.items()): raise RuntimeError('Target changed during import; refusing promotion')
                    os.rename(imported, path)
                    # Once promoted, preserve this fully verified directory even if registration
                    # or inspection fails. A retry must inspect it rather than overwrite it.
                    print('Verified image directory preserved at ' + str(path), flush=True)
                    link.parent.mkdir(parents=True, exist_ok=True)
                    if path != link: os.symlink(str(path), link)
                    final = state(vm)
                    if final.get('Running') or final.get('State') != 'stopped': raise RuntimeError('Promoted target must remain stopped; verified image preserved')
                    print('Verified stopped VM restored to ' + str(path), flush=True)
                    return manifest
                finally:
                    if follower: follower.cancelled.set()
                    if fd is not None: os.close(fd)
                    if process.poll() is None:
                        process.terminate()
                        try: process.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            process.kill()
                            process.wait(timeout=10)
                    executor.shutdown(wait=True, cancel_futures=True)


def main(config):
    def request(method, key):
        connection = http.client.HTTPSConnection('api.cloudflare.com', timeout=120)
        path = '/client/v4/accounts/{}/r2/buckets/{}/objects/{}'.format(config['accountId'], config['bucket'], quote(key, safe='/'))
        try:
            connection.request(method, path, headers={'Authorization': 'Bearer ' + config['token']})
            response = connection.getresponse()
            if response.status >= 300: raise R2RequestError(response.status)
            return response.read()
        finally: connection.close()
    restore(config, request)
