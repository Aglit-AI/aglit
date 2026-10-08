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
from urllib.parse import quote


def transfer(config, request, *, tart=None, chunk_size=None):
    tart = tart or next((p for p in (shutil.which('tart'), os.path.expanduser('~/.local/bin/tart'), '/opt/homebrew/bin/tart', '/usr/local/bin/tart') if p and os.path.isfile(p)), None)
    if not tart:
        raise RuntimeError('Tart is not installed')
    def stopped():
        state = json.loads(subprocess.check_output([tart, 'get', config['vmName'], '--format', 'json'], timeout=20))
        if state.get('Running') or str(state.get('State', '')).lower() != 'stopped':
            raise RuntimeError('Source VM must be stopped before archival')
    stopped()
    prefix = config['objectKey'] + '.parts/' + str(uuid.uuid4())
    print('Archive capture namespace ' + prefix, flush=True)
    chunk_size = chunk_size or 64 * 1024 * 1024
    digest = hashlib.sha256()
    size = 0
    parts = 0
    deadline = time.monotonic() + 12 * 3600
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
                    key = prefix + '/' + str(parts).zfill(6)
                    expected = hashlib.sha256(body).digest()
                    for attempt in range(5):
                        try:
                            request('PUT', key, body)
                            if hashlib.sha256(request('GET', key)).digest() != expected:
                                raise RuntimeError('Archived chunk failed read-back verification')
                            break
                        except Exception:
                            if attempt == 4:
                                raise
                            time.sleep(2 * (attempt + 1))
                    digest.update(body)
                    size += len(body)
                    parts += 1
                    pending.clear()
                    print('Verified archive chunk {} ({} MiB)'.format(parts, size // (1024 * 1024)), flush=True)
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
            stopped()
            manifest = dict(format='aglit-vm-chunks-v1', artifactFormat='tartExport', objectKey=config['objectKey'], partPrefix=prefix, partCount=parts, chunkSize=chunk_size, size=size, sha256=digest.hexdigest(), vmName=config['vmName'], sourceHost=config['sourceHost'])
            payload = json.dumps(manifest, sort_keys=True).encode()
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


def main(config):
    def request(method, key, body=None):
        connection = http.client.HTTPSConnection('api.cloudflare.com', timeout=120)
        path = '/client/v4/accounts/{}/r2/buckets/{}/objects/{}'.format(config['accountId'], config['bucket'], quote(key, safe='/'))
        try:
            connection.request(method, path, body=body, headers={'Authorization': 'Bearer ' + config['token'], 'Content-Type': 'application/octet-stream'})
            response = connection.getresponse()
            if response.status >= 300:
                raise RuntimeError('R2 {} returned HTTP {}'.format(method, response.status))
            return response.read()
        finally:
            connection.close()
    transfer(config, request)
