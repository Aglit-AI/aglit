#!/usr/bin/env python3
"""Native-channel-only container broker. Never expose this protocol over HTTP.

The app supplies opaque scopes on its private virtio connection. Each worker runs
inside a separate systemd-nspawn mount/PID/user/network namespace. No employee
command runs in this root broker or receives the native preview secret.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import socket
import socketserver
import subprocess
import sys
import threading
import time

ROOT = Path('/var/lib/aglit/computers')
BASE = Path('/usr/local/share/aglit/container-root')
SCRIPT = '/usr/local/lib/aglit/containers.py'
MAX_LINE = 8 * 1024 * 1024
WORKERS = {}
DELETED = set()


def private_directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if path.is_symlink() or not path.is_dir() or info.st_uid != 0 or info.st_mode & 0o077:
        raise ValueError('Private container directory required')


def run(arguments, timeout=30):
    return subprocess.run(arguments, check=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)


def relay():
    """Invoked only by the broker after nsenter into the owned network namespace."""
    connection = socket.create_connection(('127.0.0.1', 8000), timeout=30)
    selector = selectors.DefaultSelector()
    selector.register(sys.stdin.buffer, selectors.EVENT_READ, connection)
    selector.register(connection, selectors.EVENT_READ, sys.stdout.buffer)
    try:
        while True:
            events = selector.select(30)
            if not events:
                return
            for key, _ in events:
                chunk = os.read(key.fileobj.fileno(), 65536)
                if not chunk:
                    return
                destination = key.data
                if isinstance(destination, socket.socket):
                    destination.sendall(chunk)
                else:
                    destination.write(chunk)
                    destination.flush()
    finally:
        selector.close()
        connection.close()


class Preview(socketserver.StreamRequestHandler):
    rbufsize = 0
    def handle(self):
        self.connection.settimeout(30)
        worker = self.server.worker
        helper = None
        try:
            head = self.rfile.readline(8193)
            if len(head) > 8192 or not head.endswith(b'\r\n'):
                return
            headers = []
            authorized = False
            size = len(head)
            while True:
                line = self.rfile.readline(8193)
                size += len(line)
                if size > 65536 or not line.endswith(b'\r\n'):
                    return
                if line == b'\r\n':
                    break
                if line.lower().startswith(b'cookie:'):
                    cookies = line.split(b':', 1)[1].strip().split(b';')
                    wanted = ('aglit_container_%d=%s' % (worker.slot, worker.secret)).encode()
                    authorized |= any(cookie.strip() == wanted for cookie in cookies)
                    # The employee's web server must never receive the native secret.
                    retained = [cookie.strip() for cookie in cookies if not cookie.strip().startswith(b'aglit_container_')]
                    if retained:
                        headers.append(b'Cookie: ' + b'; '.join(retained) + b'\r\n')
                else:
                    headers.append(line)
            if not authorized or worker.closed or worker.process.poll() is not None:
                self.wfile.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
                return
            helper = subprocess.Popen(['/usr/bin/nsenter', '--target', str(worker.leader), '--net', '--',
                                       '/usr/bin/python3', SCRIPT, '--relay'],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            helper.stdin.write(head + b''.join(headers) + b'\r\n')
            helper.stdin.flush()
            selector = selectors.DefaultSelector()
            selector.register(self.connection, selectors.EVENT_READ, helper.stdin)
            selector.register(helper.stdout, selectors.EVENT_READ, self.connection)
            try:
                while not worker.closed:
                    events = selector.select(30)
                    if not events:
                        return
                    for key, _ in events:
                        chunk = os.read(key.fileobj.fileno(), 65536)
                        if not chunk:
                            return
                        if isinstance(key.data, socket.socket):
                            key.data.sendall(chunk)
                        else:
                            key.data.write(chunk)
                            key.data.flush()
            finally:
                selector.close()
        except (OSError, ValueError, subprocess.SubprocessError):
            return
        finally:
            if helper:
                helper.terminate()
                try:
                    helper.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    helper.kill()
                    helper.wait()


class PreviewServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class Worker:
    def __init__(self, key, slot, secret):
        self.slot, self.secret, self.closed = slot, secret, False
        self.directory = ROOT / key
        self.process = self.network = self.preview = None
        self.leader = None
        self.namespace = None
        self.machine = 'aglit-' + key[:24]
        private_directory(self.directory)
        rootfs = self.directory / 'rootfs'
        if not rootfs.exists():
            # Never turn a partial copy into an admitted container on retry.
            pending = self.directory / 'rootfs.pending'
            if pending.exists():
                raise ValueError('Interrupted container preparation requires recovery')
            pending.mkdir(mode=0o700)
            run(['/bin/cp', '-a', '--reflink=auto', str(BASE) + '/.', str(pending)], 180)
            pending.rename(rootfs)
        if rootfs.is_symlink() or not rootfs.is_dir():
            raise ValueError('Original container root required')
        try:
            self.process = subprocess.Popen([
                '/usr/bin/systemd-nspawn', '--quiet', '--console=pipe', '--settings=no', '--link-journal=no',
                '--machine=' + self.machine, '--directory=' + str(rootfs),
                '--private-users=pick', '--private-users-ownership=auto', '--private-network', '--resolv-conf=off',
                '--property=MemoryMax=128M', '--property=MemorySwapMax=0', '--property=TasksMax=64', '--property=CPUQuota=100%',
                '--user=mobile', '/usr/bin/python3', '/usr/local/lib/aglit/container-entry.py'],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                start_new_session=True)
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if self.process.poll() is not None:
                    raise ValueError('The Linux image cannot start an isolated container')
                try:
                    value = run(['/usr/bin/machinectl', 'show', self.machine, '--property=Leader', '--value'], 5).stdout
                    self.leader = int(value)
                    if self.leader > 1:
                        break
                except (ValueError, subprocess.SubprocessError):
                    pass
                time.sleep(0.1)
            if not self.leader:
                raise ValueError('Container namespace did not become ready')
            self.namespace = os.stat('/proc/%d/ns/pid' % self.leader).st_ino
            (self.directory / 'runtime-owner.json').write_text(json.dumps({'leader': self.leader, 'namespace': self.namespace, 'boot_id': Path('/proc/sys/kernel/random/boot_id').read_text().strip()}))
            # Separate user-mode NAT; host-loopback access is explicitly denied.
            self.network = subprocess.Popen([
                # Make every inherited mount private before slirp builds its
                # own sandbox; a separately shared /tmp must not propagate.
                '/usr/bin/unshare', '--mount', '--propagation', 'private',
                '/usr/bin/slirp4netns', '--configure', '--disable-host-loopback',
                '--enable-sandbox', '--enable-seccomp', str(self.leader), 'tap0'],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(0.1)
            if self.network.poll() is not None:
                raise ValueError('Isolated container networking is unavailable')
            self.preview = PreviewServer(('0.0.0.0', 8000 + slot), Preview)
            self.preview.worker = self
            threading.Thread(target=self.preview.serve_forever, daemon=True).start()
        except BaseException:
            self.close()
            raise

    def exchange(self, request):
        if self.closed or self.process.poll() is not None or self.network.poll() is not None:
            raise ValueError('Container stopped; reopen this employee')
        self.process.stdin.write((json.dumps(request) + '\n').encode())
        self.process.stdin.flush()
        selector = selectors.DefaultSelector()
        selector.register(self.process.stdout, selectors.EVENT_READ)
        try:
            if not selector.select(180):
                self.close()
                raise ValueError('Container command channel timed out')
            line = self.process.stdout.readline(MAX_LINE + 1)
            if len(line) > MAX_LINE or not line.endswith(b'\n'):
                self.close()
                raise ValueError('Container command channel closed')
            return json.loads(line)
        finally:
            selector.close()

    def close(self):
        self.closed = True
        if self.preview:
            self.preview.shutdown()
            self.preview.server_close()
        if self.network:
            self.network.terminate()
            try:
                self.network.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.network.kill()
                self.network.wait()
        if self.process:
            if self.process.poll() is None:
                os.killpg(self.process.pid, signal.SIGTERM)
                try:
                    self.process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(self.process.pid, signal.SIGKILL)
                    self.process.wait()
            self.process.stdin.close()
            self.process.stdout.close()
        if self.leader and self.namespace:
            deadline = time.monotonic() + 5
            while True:
                try:
                    alive = os.stat('/proc/%d/ns/pid' % self.leader).st_ino == self.namespace
                except FileNotFoundError:
                    alive = False
                if not alive:
                    break
                if time.monotonic() >= deadline:
                    raise ValueError('Container shutdown has not settled; data was preserved')
                time.sleep(0.05)
            (self.directory / 'runtime-owner.json').unlink(missing_ok=True)


def handle(frame):
    if not isinstance(frame, dict) or set(frame) != {'version', 'id', 'scope', 'slot', 'secret', 'request'} or frame['version'] != 2:
        raise ValueError('Native container envelope required')
    scope, slot, secret, request = frame['scope'], frame['slot'], frame['secret'], frame['request']
    if not isinstance(scope, str) or not re.fullmatch('[a-f0-9]{64}/mobile-[a-f0-9-]{36}', scope):
        raise ValueError('Native computer scope required')
    if type(slot) is not int or not 0 <= slot < 32 or not isinstance(secret, str) or not re.fullmatch('[a-f0-9]{64}', secret):
        raise ValueError('Native preview capability required')
    if not isinstance(request, dict) or request.get('id') != frame['id']:
        raise ValueError('Original request correlation required')
    key = hashlib.sha256(scope.encode()).hexdigest()
    tombstone = ROOT / (key + '.deleted')
    if request == {'version': 1, 'id': frame['id'], 'action': 'delete'}:
        worker = WORKERS.get(key)
        if worker:
            worker.close()
            WORKERS.pop(key, None)
        directory = ROOT / key
        if directory.exists():
            private_directory(directory)
            owner_file = directory / 'runtime-owner.json'
            if owner_file.exists():
                owner = json.loads(owner_file.read_text())
                try:
                    if owner.get('boot_id') == Path('/proc/sys/kernel/random/boot_id').read_text().strip() and os.stat('/proc/%d/ns/pid' % int(owner['leader'])).st_ino == owner['namespace']:
                        raise ValueError('The original container is still running; data was preserved')
                except FileNotFoundError:
                    pass
            if Path('/run/systemd/machines/aglit-' + key[:24]).exists():
                raise ValueError('The original container has not stopped; data was preserved')
            shutil.rmtree(directory)
        tombstone.touch(mode=0o600, exist_ok=True)
        DELETED.add(key)
        return {'deleted': True}
    if key in DELETED or tombstone.exists():
        raise ValueError('This employee was permanently deleted')
    import agent
    agent.validate(request)  # Reject unknown tool inputs before allocating anything.
    worker = WORKERS.get(key)
    if worker and (worker.slot != slot or worker.secret != secret):
        raise ValueError('Native container capability changed')
    if not worker:
        if any(item.slot == slot for item in WORKERS.values()):
            raise ValueError('Native preview slot is already owned')
        if len(WORKERS) >= 32:
            raise ValueError('Employee limit reached')
        worker = Worker(key, slot, secret)
        WORKERS[key] = worker
    response = worker.exchange(request)
    if response.get('version') != 1 or response.get('id') != frame['id']:
        raise ValueError('Foreign container response')
    if 'error' in response:
        raise ValueError(response['error'])
    return response['result']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--relay', action='store_true')
    args = parser.parse_args()
    if args.relay:
        relay()
        return
    if os.geteuid() != 0 or not (BASE / 'usr/local/lib/aglit/agent.py').is_file():
        raise RuntimeError('An admitted container-enabled image is required')
    private_directory(ROOT)
    channel = open('/dev/virtio-ports/ai.aglit.control', 'r+b', buffering=0)
    try:
        while True:
            line = channel.readline(MAX_LINE + 1)
            if not line or len(line) > MAX_LINE or not line.endswith(b'\n'):
                break
            frame = None
            try:
                import agent
                frame = json.loads(line, object_pairs_hook=agent.unique_object)
                result = handle(frame)
                reply = {'version': 1, 'id': frame['id'], 'result': result}
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                reply = {'version': 1, 'id': frame.get('id') if isinstance(frame, dict) else None, 'error': str(error)[:1024]}
            channel.write((json.dumps(reply) + '\n').encode())
    finally:
        for worker in WORKERS.values():
            worker.close()
        channel.close()


if __name__ == '__main__':
    main()
