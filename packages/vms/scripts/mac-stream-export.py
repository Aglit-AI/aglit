"""Archive a stopped Tart VM to verified R2 chunks without a full local export."""
import hashlib
import http.client
import json
import os
import select
import shutil
import subprocess
import tempfile
import time
import uuid
import re
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote


class R2RequestError(RuntimeError):
    def __init__(self, method, status):
        self.status = status
        super().__init__('R2 {} returned HTTP {}'.format(method, status))


class ResumeMismatch(RuntimeError):
    pass


def transfer(config, request, *, tart=None, chunk_size=None):
    tart = tart or next((p for p in (shutil.which('tart'), os.path.expanduser('~/.local/bin/tart'), '/opt/homebrew/bin/tart', '/usr/local/bin/tart') if p and os.path.isfile(p)), None)
    if not tart:
        raise RuntimeError('Tart is not installed')
    def stopped():
        state = json.loads(subprocess.check_output([tart, 'get', config['vmName'], '--format', 'json'], timeout=20))
        if state.get('Running') or str(state.get('State', '')).lower() != 'stopped':
            raise RuntimeError('Source VM must be stopped before archival')
        return state
    source_info = stopped()
    config_path = os.path.join(os.environ.get('TART_HOME', os.path.expanduser('~/.tart')), 'vms', config['vmName'], 'config.json')
    config_digest = None
    if os.path.isfile(config_path):
        with open(config_path, 'rb') as handle:
            config_digest = hashlib.sha256(handle.read()).hexdigest()
    prefix = config.get('resumePartPrefix') or config['objectKey'] + '.parts/' + str(uuid.uuid4())
    if not re.fullmatch(re.escape(config['objectKey'] + '.parts/') + r'[0-9a-f-]{36}', prefix):
        raise ValueError('Resume prefix must belong to this image capture namespace')
    if config.get('resumePartPrefix'):
        for key in [prefix + '/manifest.json', config['objectKey'] + '.manifest.json']:
            try:
                published = json.loads(request('GET', key))
            except R2RequestError as error:
                if error.status != 404:
                    raise
            else:
                if published.get('partPrefix') == prefix:
                    raise ResumeMismatch('Published capture is immutable; refusing resume')
    print('Archive capture namespace ' + prefix, flush=True)
    chunk_size = chunk_size or 64 * 1024 * 1024
    digest = hashlib.sha256()
    size = 0
    parts = 0
    deadline = time.monotonic() + 36 * 3600
    def upload(index, body):
        key = prefix + '/' + str(index).zfill(6)
        expected = hashlib.sha256(body).digest()
        for attempt in range(5):
            try:
                reused = False
                if config.get('resumePartPrefix'):
                    try:
                        existing = request('GET', key)
                    except R2RequestError as error:
                        if error.status != 404:
                            raise
                    else:
                        if existing == body:
                            reused = True
                        elif not existing or len(existing) >= len(body) or body[:len(existing)] != existing:
                            raise ResumeMismatch('Resumed archive differs at chunk {}'.format(index + 1))
                if not reused:
                    request('PUT', key, body)
                    if hashlib.sha256(request('GET', key)).digest() != expected:
                        raise RuntimeError('Archived chunk failed read-back verification')
                return len(body)
            except ResumeMismatch:
                raise
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(2 * (attempt + 1))
    verified = 0
    jobs = deque()
    workers = 4
    executor = ThreadPoolExecutor(max_workers=workers)
    def finish_next():
        nonlocal verified
        index, future = jobs.popleft()
        verified += future.result()
        print('Verified archive chunk {} ({} MiB)'.format(index + 1, verified // (1024 * 1024)), flush=True)
    with tempfile.TemporaryDirectory(prefix='aglit-tart-stream-') as directory:
        fifo = os.path.join(directory, 'export.tvm')
        os.mkfifo(fifo, 0o600)
        fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)
        process = subprocess.Popen([tart, 'export', config['vmName'], fifo], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            pending = bytearray()
            while True:
                if time.monotonic() > deadline:
                    raise TimeoutError('VM archive deadline exceeded')
                try:
                    data = os.read(fd, min(1024 * 1024, chunk_size - len(pending)))
                except BlockingIOError:
                    data = None
                if data:
                    pending.extend(data)
                finished = data == b'' and process.poll() is not None
                if len(pending) == chunk_size or (finished and pending):
                    body = bytes(pending)
                    jobs.append((parts, executor.submit(upload, parts, body)))
                    digest.update(body)
                    size += len(body)
                    parts += 1
                    pending.clear()
                    if len(jobs) >= workers:
                        finish_next()
                if finished:
                    error = process.stderr.read(4096).decode('utf-8', errors='replace')
                    if process.returncode:
                        raise RuntimeError('Tart export failed: ' + error)
                    break
                if data is None:
                    select.select([fd], [], [], 1)
                elif data == b'':
                    time.sleep(0.002)
            if not size:
                raise RuntimeError('Tart produced an empty archive')
            while jobs:
                finish_next()
            stopped()
            manifest = dict(format='aglit-vm-chunks-v1', artifactFormat='tartExport', objectKey=config['objectKey'], partPrefix=prefix, partCount=parts, chunkSize=chunk_size, size=size, sha256=digest.hexdigest(), vmName=config['vmName'], sourceHost=config['sourceHost'])
            if config_digest:
                with open(config_path, 'rb') as handle:
                    if hashlib.sha256(handle.read()).hexdigest() != config_digest:
                        raise RuntimeError('Source VM configuration changed during capture')
                manifest['sourceConfigSha256'] = config_digest
                manifest['sourceDiskBytes'] = int(source_info['Disk']) * 1000 ** 3
                manifest['sourceSpecs'] = {key: source_info[key] for key in ('CPU', 'Memory', 'Disk') if key in source_info}
            payload = json.dumps(manifest, sort_keys=True).encode()
            request('PUT', prefix + '/manifest.json', payload)
            if request('GET', prefix + '/manifest.json') != payload:
                raise RuntimeError('Immutable capture manifest failed read-back verification')
            key = config['objectKey'] + '.manifest.json'
            request('PUT', key, payload)
            if request('GET', key) != payload:
                raise RuntimeError('Archive manifest failed read-back verification')
            print('Verified archive manifest ' + key, flush=True)
            return manifest
        finally:
            os.close(fd)
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            process.stderr.close()
            executor.shutdown(wait=True, cancel_futures=True)


def main(config):
    def request(method, key, body=None):
        connection = http.client.HTTPSConnection('api.cloudflare.com', timeout=120)
        path = '/client/v4/accounts/{}/r2/buckets/{}/objects/{}'.format(config['accountId'], config['bucket'], quote(key, safe='/'))
        try:
            connection.request(method, path, body=body, headers={'Authorization': 'Bearer ' + config['token'], 'Content-Type': 'application/octet-stream'})
            response = connection.getresponse()
            if response.status >= 300:
                raise R2RequestError(method, response.status)
            return response.read()
        finally:
            connection.close()
    transfer(config, request)
