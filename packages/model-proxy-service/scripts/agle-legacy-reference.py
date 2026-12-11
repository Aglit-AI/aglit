"""Recognize Agle's original wrapper once, for migration to a native launch agent."""
import hashlib
import os
from pathlib import Path
import shlex
import stat
import subprocess


def agle_legacy_reference(candidate, plist, pid):
    root = Path('/Users/allen/aglit-model-proxy-service')
    wrapper = root / 'run.sh'
    if candidate.get('ProgramArguments') != [str(wrapper)]:
        return candidate
    if candidate.get('Label') != 'ai.aglit.model-proxy' or Path.home() != root.parent:
        raise RuntimeError('Unexpected Agle legacy launch agent')
    for file in [root, plist, wrapper]:
        info = os.lstat(file)
        if info.st_uid != os.getuid() or info.st_mode & 0o022 or stat.S_ISLNK(info.st_mode):
            raise RuntimeError('Agle reference custody changed')
    data = wrapper.read_bytes()
    if hashlib.sha256(data).hexdigest() != 'c979df0c88ffcc27a6ab22aefbde211a8a4e1fcc7f6bca83dc918968785ee382':
        raise RuntimeError('Agle legacy launcher changed')
    lines = data.decode().splitlines()
    argv = shlex.split(lines[-1])[1:]
    cmd = subprocess.check_output(['/bin/ps', '-ww', '-p', str(pid), '-o', 'command='], text=True).strip()
    if shlex.split(cmd) != argv or Path(argv[1]) != root / 'current/src/server.js':
        raise RuntimeError('Agle active process differs from its registered launcher')
    server = Path(argv[1]).resolve(strict=True)
    if (server.parent.parent.parent != root / 'releases' or
            hashlib.sha256(server.read_bytes()).hexdigest() !=
            '06817c6548b33c882514efc77589861c93f7b0a54a380ce4f3d20b408179944c'):
        raise RuntimeError('Agle legacy release bytes changed')
    env = {}
    for line in lines[1:-1]:
        if line.startswith('export MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY='):
            continue  # Signer identity is verified against the running service.
        for assignment in shlex.split(line)[1:]:
            key, value = assignment.split('=', 1)
            env[key] = value
    return {**candidate, 'WorkingDirectory': str(root / 'current'),
            'ProgramArguments': argv, 'EnvironmentVariables': env}
