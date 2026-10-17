"""Unlock existing managed keychains in the runtime GUI session; secrets use stdin/FIFO."""
import fcntl
import json
import os
from pathlib import Path
import plistlib
import pty
import select
import shutil
import stat
import subprocess
import sys
import tempfile
import termios
import time


def unlock(keychain, password):
    master, slave = pty.openpty()
    def session():
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    process = subprocess.Popen(['/usr/bin/security', 'unlock-keychain', keychain],
                               stdin=slave, stdout=slave, stderr=slave, preexec_fn=session)
    os.close(slave)
    deadline = time.monotonic() + 20
    sent = False
    prompt = b''
    try:
        while process.poll() is None and time.monotonic() < deadline:
            if not select.select([master], [], [], 0.2)[0]:
                continue
            try:
                prompt = (prompt + os.read(master, 4096))[-8192:]
            except OSError:
                break
            if b'password to unlock' in prompt.lower() and not sent:
                # Inspect the actual native prompt terminal immediately before
                # writing. Never assume security disabled echo after its prompt.
                if not os.isatty(master):
                    raise RuntimeError('Native keychain prompt is not a terminal')
                flags = termios.tcgetattr(master)
                if flags[3] & (termios.ECHO | termios.ECHONL):
                    raise RuntimeError('Native keychain prompt echo is not disabled')
                os.write(master, password.encode() + b'\n')
                sent = True
                prompt = b''
        if process.poll() is None:
            process.terminate()
        return process.wait(timeout=5) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        os.close(master)


def worker(root):
    fifo = root / 'credential.fifo'
    metadata = fifo.lstat()
    if not stat.S_ISFIFO(metadata.st_mode) or metadata.st_uid != os.getuid():
        raise RuntimeError('Invalid private credential channel')
    with fifo.open('r') as stream:
        payload = json.loads(stream.readline(65537))
    allowed = Path.home() / 'Library/Keychains'
    results = []
    for item in payload:
        keychain = Path(item['path'])
        if keychain.parent != allowed or keychain.is_symlink() or not keychain.is_file():
            raise RuntimeError('Invalid existing keychain path')
        password = item['password']
        if not isinstance(password, str) or not password or '\n' in password or '\r' in password:
            raise RuntimeError('Invalid keychain credential')
        results.append({'keychain': keychain.name, 'unlocked': unlock(str(keychain), password)})
    (root / 'result.json').write_text(json.dumps(results))


def main():
    if len(sys.argv) == 3 and sys.argv[1] == '--worker':
        worker(Path(sys.argv[2]))
        return
    payload = sys.stdin.buffer.read(65537)
    if len(payload) > 65536:
        raise RuntimeError('Oversized credential input')
    items = json.loads(payload)
    allowed = Path.home() / 'Library/Keychains'
    if not isinstance(items, list) or not 1 <= len(items) <= 2:
        raise RuntimeError('Invalid keychain request')
    for item in items:
        keychain = Path(item['path'])
        password = item['password']
        if keychain.parent != allowed or keychain.is_symlink() or not keychain.is_file():
            raise RuntimeError('Invalid existing keychain path')
        if not isinstance(password, str) or not 0 < len(password.encode()) <= 255 or '\n' in password or '\r' in password:
            raise RuntimeError('Invalid keychain credential')
    root = Path(tempfile.mkdtemp(prefix='aglit-keychain-unlock-'))
    label = 'ai.aglit.keychain-unlock.' + root.name
    domain = 'gui/' + str(os.getuid())
    loaded = False
    try:
        os.mkfifo(root / 'credential.fifo', 0o600)
        helper = root / 'unlock.py'
        shutil.copyfile(__file__, helper)
        helper.chmod(0o600)
        plist = root / 'job.plist'
        plist.write_bytes(plistlib.dumps({'Label': label, 'RunAtLoad': True,
            'ProgramArguments': ['/usr/bin/python3', str(helper), '--worker', str(root)]}))
        plist.chmod(0o600)
        result = subprocess.run(['/bin/launchctl', 'bootstrap', domain, str(plist)],
                                capture_output=True, timeout=10)
        if result.returncode:
            result = subprocess.run(['/usr/bin/sudo', '-n', '/bin/launchctl', 'bootstrap', domain, str(plist)],
                                    capture_output=True, timeout=10)
        if result.returncode:
            raise RuntimeError('Runtime GUI session unavailable')
        loaded = True
        deadline = time.monotonic() + 55
        fd = None
        while time.monotonic() < deadline:
            try:
                fd = os.open(root / 'credential.fifo', os.O_WRONLY | os.O_NONBLOCK)
                break
            except OSError:
                time.sleep(0.1)
        if fd is None:
            raise RuntimeError('Private credential reader unavailable')
        try:
            os.set_blocking(fd, True)
            with os.fdopen(fd, 'wb', closefd=False) as stream:
                stream.write(payload + b'\n')
                stream.flush()
        finally:
            os.close(fd)
        while not (root / 'result.json').exists() and time.monotonic() < deadline:
            time.sleep(0.1)
        results = json.loads((root / 'result.json').read_text())
        print(json.dumps(results))
        if not all(item['unlocked'] for item in results):
            raise RuntimeError('Existing keychain unlock failed')
    finally:
        if loaded:
            stopped = subprocess.run(['/bin/launchctl', 'bootout', domain + '/' + label],
                                     capture_output=True, timeout=10)
            if stopped.returncode:
                stopped = subprocess.run(['/usr/bin/sudo', '-n', '/bin/launchctl', 'bootout', domain + '/' + label],
                                         capture_output=True, timeout=10)
            if stopped.returncode:
                raise RuntimeError('Temporary unlock job cleanup failed')
        shutil.rmtree(root)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('Managed keychain unlock failed; credentials and keychain access controls preserved.', file=sys.stderr)
        sys.exit(1)
