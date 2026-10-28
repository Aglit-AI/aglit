#!/usr/bin/env python3
"""Private Linux guest agent. Run INSIDE the guest as the unprivileged mobile user.

Production transport: /dev/virtio-ports/ai.aglit.control. --stdio is for an
explicit development shell. No network listener or provider credentials.
"""
import argparse
import json
import os
from pathlib import Path
import pwd
import re
import selectors
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid

MAX_LINE = 8 * 1024 * 1024  # Two 256K text fields, including escaped Unicode.
MAX_OUTPUT = 32768
MAX_FILE = 262144
FIELDS = {
    'execute': {'command', 'cwd'}, 'poll': {'job'}, 'cancel': {'job'},
    'read': {'path'}, 'list': {'path'}, 'write': {'path', 'content'},
    'mkdir': {'path'}, 'remove': {'path'},
}
JOBS = {}
SELECTOR = selectors.DefaultSelector()


def validate(message):
    if not isinstance(message, dict):
        raise ValueError('Expected a request object')
    action = message.get('action')
    if not isinstance(action, str) or action not in FIELDS:
        raise ValueError('Unknown guest action')
    allowed = {'version', 'id', 'action'} | FIELDS[action]
    if action == 'write':
        allowed.add('expected_content')
    if set(message) - allowed or not ({'version', 'id', 'action'} | FIELDS[action]) <= set(message):
        raise ValueError('Unknown or missing guest fields')
    if type(message['version']) is not int or message['version'] != 1:
        raise ValueError('Unsupported guest protocol')
    if not isinstance(message['id'], str) or not re.fullmatch(r'[a-zA-Z0-9-]{1,64}', message['id']):
        raise ValueError('Invalid correlation id')
    for key in FIELDS[action] | ({'expected_content'} if 'expected_content' in message else set()):
        value = message[key]
        limit = MAX_FILE if key in ('content', 'expected_content') else 16000 if key == 'command' else 512
        if not isinstance(value, str) or len(value) > limit or (key not in ('content', 'expected_content') and '\0' in value):
            raise ValueError('Invalid guest field: ' + key)
        if key not in ('content', 'expected_content') and not value:
            raise ValueError('Empty guest field: ' + key)
    if 'job' in message and not re.fullmatch('[a-f0-9]{32}', message['job']):
        raise ValueError('Invalid job')
    return action


def path(value, workspace=True):
    # These are guest paths only. Never mount the app sandbox/provider home here.
    if not value.startswith('/') or any(ord(c) < 32 for c in value):
        raise ValueError('Use an absolute guest workspace path')
    resolved = Path(value).resolve()
    if workspace and not any(resolved.is_relative_to(root) for root in (Path('/home/mobile'), Path('/tmp'))):
        raise ValueError('Use /home/mobile or /tmp')
    return resolved


def read_file(target):
    fd = os.open(target, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, 'r', encoding='utf-8') as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            raise ValueError('Open a regular text file')
        content = source.read(MAX_FILE + 1)
    if len(content) > MAX_FILE:
        raise ValueError('Open a file of at most 256K characters in the editor')
    return content


def drain():
    for key, _ in SELECTOR.select(0):
        job = key.data
        try:
            chunk = os.read(key.fd, 8192)
        except BlockingIOError:
            continue
        if not chunk:
            SELECTOR.unregister(key.fileobj)
            key.fileobj.close()
        else:
            job['truncated'] |= len(job['output']) + len(chunk) > MAX_OUTPUT
            job['output'] = (job['output'] + chunk)[-MAX_OUTPUT:]


def kill(job):
    # Always address the originally created process group; never a caller PID.
    try:
        if job['process'].poll() is None:
            os.killpg(job['process'].pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def handle(message):
    action = validate(message)  # Validate before any subprocess or filesystem write.
    if action == 'execute':
        if len(JOBS) >= 8:
            raise ValueError('Finish or cancel an existing command first')
        cwd = path(message['cwd'], workspace=False)
        if not cwd.is_dir():
            raise ValueError('Working directory not found')
        read_fd, write_fd = os.pipe()
        os.set_blocking(read_fd, False)
        env = {'HOME': '/home/mobile', 'USER': 'mobile', 'LOGNAME': 'mobile',
               'PATH': '/usr/local/bin:/usr/bin:/bin', 'LANG': 'C.UTF-8', 'TERM': 'dumb'}
        # Pass the authored command as an argument, never interpolate it into the
        # wrapper. FD contents affect guest cwd only, never native authorization.
        wrapper = f"trap 'pwd -P >&{write_fd}' EXIT\neval -- \"$1\""
        try:
            process = subprocess.Popen(['/bin/bash', '-c', wrapper, 'aglit', message['command']],
                                       cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       start_new_session=True, pass_fds=(write_fd,))
        except BaseException:
            os.close(read_fd)
            raise
        finally:
            os.close(write_fd)
        os.set_blocking(process.stdout.fileno(), False)
        job = {'process': process, 'output': b'', 'truncated': False, 'cwd_fd': read_fd,
               'cwd': str(cwd), 'started': time.monotonic()}
        job_id = uuid.uuid4().hex
        JOBS[job_id] = job
        SELECTOR.register(process.stdout, selectors.EVENT_READ, job)
        return {'job': job_id}
    if action in ('poll', 'cancel'):
        job = JOBS.get(message['job'])
        if job is None:
            raise ValueError('Command expired or belongs to another guest channel')
        if action == 'cancel' or time.monotonic() - job['started'] > 600:
            kill(job)
            job['process'].wait(timeout=5)
        # Drain available data even if a large producer outpaces one read.
        for _ in range(16):
            drain()
        code = job['process'].poll()
        if code is not None:
            for _ in range(16):
                drain()
        result = {'text': job['output'].decode('utf-8', errors='replace'), 'exit_code': code,
                  'cwd': job['cwd'], 'truncated': job['truncated']}
        job['output'] = b''
        job['truncated'] = False
        if code is not None:
            try:
                result['cwd'] = str(path(os.read(job['cwd_fd'], 1024).decode().strip(), workspace=False))
            except (OSError, ValueError, UnicodeError):
                pass
            os.close(job['cwd_fd'])
            if not job['process'].stdout.closed:
                SELECTOR.unregister(job['process'].stdout)
                job['process'].stdout.close()
            del JOBS[message['job']]
        return result
    target = path(message['path'])
    if action == 'read':
        return {'text': read_file(target)}
    if action == 'list':
        entries = []
        with os.scandir(target) as listing:
            for entry in listing:
                if len(entries) >= 1000:
                    raise ValueError('Directory has more than 1000 entries')
                entries.append({'name': entry.name, 'path': str(target / entry.name),
                                'kind': 'directory' if entry.is_dir() else 'file'})
        return {'entries': sorted(entries, key=lambda entry: (entry['kind'] != 'directory', entry['name']))}
    if action == 'write':
        if 'expected_content' in message and read_file(target) != message['expected_content']:
            raise ValueError('This file changed. Reopen it before saving.')
        # Atomic file replacement within the guest filesystem, not JSON snapshots.
        fd, temporary = tempfile.mkstemp(prefix='.aglit-', dir=target.parent)
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as output:
                output.write(message['content'])
                output.flush()
                os.fsync(output.fileno())
            if target.exists():
                os.chmod(temporary, target.stat().st_mode & 0o777)
            os.replace(temporary, target)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
    elif action == 'mkdir':
        target.mkdir()
    elif action == 'remove':
        if target in (Path('/home/mobile'), Path('/tmp')):
            raise ValueError('Cannot remove a workspace root')
        target.rmdir() if target.is_dir() else target.unlink()
    return {}


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate guest field')
        result[key] = value
    return result


def serve(channel_in, channel_out):
    try:
        while True:
            drain()
            line = channel_in.readline(MAX_LINE + 1)
            if not line:
                break
            if len(line) > MAX_LINE or not line.endswith(b'\n'):
                break  # Close a malformed channel; never parse a partial request.
            request = None
            try:
                request = json.loads(line, object_pairs_hook=unique_object)
                response = {'version': 1, 'id': request.get('id') if isinstance(request, dict) else None,
                            'result': handle(request)}
            except (ValueError, OSError, subprocess.SubprocessError) as error:
                response = {'version': 1, 'id': request.get('id') if isinstance(request, dict) else None,
                            'error': str(error)[:1024]}
            channel_out.write((json.dumps(response, ensure_ascii=True) + '\n').encode())
            channel_out.flush()
    finally:
        for job in JOBS.values():
            kill(job)
            job['process'].wait(timeout=5)
            os.close(job['cwd_fd'])
            job['process'].stdout.close()
        JOBS.clear()
        SELECTOR.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stdio', action='store_true')
    args = parser.parse_args()
    channel = None if args.stdio else open('/dev/virtio-ports/ai.aglit.control', 'r+b', buffering=0)
    account = pwd.getpwnam('mobile')
    if os.geteuid() == 0:
        os.initgroups(account.pw_name, account.pw_gid)
        os.setgid(account.pw_gid)
        os.setuid(account.pw_uid)
    if os.geteuid() != account.pw_uid or os.geteuid() == 0:
        raise RuntimeError('Guest agent requires the unprivileged mobile account')
    os.umask(0o077)
    os.chdir('/home/mobile')
    try:
        serve(sys.stdin.buffer if channel is None else channel, sys.stdout.buffer if channel is None else channel)
    finally:
        if channel is not None:
            channel.close()


if __name__ == '__main__':
    main()
