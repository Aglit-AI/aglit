"""Bounded stdin-only MLX vision worker; one pinned model, sequential requests.

No listener, credentials, arbitrary commands or browser authority. Requests name
existing observation/image files inside one task directory. Results remain in
new per-request files. Stop/time/memory failures release the resident model.
"""
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading

import native_tax_actor as actor


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--model', type=Path, required=True)
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--seconds', type=int, default=600)
    a = p.parse_args()
    if not 1 <= a.seconds <= 1800:
        p.error('Worker lifetime must be bounded to 1..1800 seconds')
    root = a.root.resolve(strict=True); model = a.model.resolve(strict=True)
    stopping = threading.Event()
    def terminate():
        stopping.set(); os.kill(os.getpid(), signal.SIGTERM)
    timer = threading.Timer(a.seconds, terminate); timer.daemon = True; timer.start()
    def monitor():
        while not stopping.wait(1):
            try:
                pressure = subprocess.check_output(['/usr/sbin/sysctl','-n','kern.memorystatus_vm_pressure_level'],text=True).strip()
                commands = subprocess.check_output(['/bin/ps','-axo','comm='],text=True).splitlines()
                build = any(Path(s.strip()).name in {'xcodebuild','clang','swift-frontend','gradle','ninja'} for s in commands)
                if pressure != '1' or build:
                    terminate(); return
            except (OSError, subprocess.SubprocessError):
                terminate(); return
    threading.Thread(target=monitor,daemon=True).start()
    print(json.dumps({'status': 'ready', 'pid': os.getpid(), 'model': str(model), 'root': str(root)}), flush=True)
    def scoped(value, exists=False):
        if not isinstance(value, str):raise ValueError('Expected scoped file path')
        path = Path(value).resolve(strict=exists)
        if not path.is_relative_to(root) or path == root:
            raise ValueError('Path outside owned task directory')
        return str(path)
    try:
        for line in sys.stdin:
            if stopping.is_set():break
            request = json.loads(line)
            if request == {'op': 'stop'}:break
            if set(request) - {'input', 'image', 'output', 'memory', 'compact', 'vision'} or not {'input', 'image', 'output', 'memory'} <= request.keys():
                raise ValueError('Unexpected worker request fields')
            if 'compact' in request and type(request['compact']) is not bool:
                raise ValueError('Compact must be boolean')
            if 'vision' in request and type(request['vision']) is not bool:
                raise ValueError('Vision must be boolean')
            if subprocess.check_output(['/usr/sbin/sysctl','-n','kern.memorystatus_vm_pressure_level'],text=True).strip() != '1':
                raise MemoryError('Host memory pressure not normal')
            busy = subprocess.check_output(['/bin/ps','-axo','comm='],text=True).splitlines()
            if any(Path(s.strip()).name in {'xcodebuild','clang','swift-frontend','gradle','ninja'} for s in busy):
                raise RuntimeError('Build owner active')
            paths = {k: scoped(request[k], k in ('input', 'image')) for k in ('input', 'image', 'output', 'memory')}
            sys.argv = [actor.__file__, '--model', str(model), '--readable-actions', '--request-value-actions', '--prefill-step-size', '256']
            for key, value in paths.items():
                if key != 'image' or request.get('vision', True):sys.argv += ['--' + key, value]
            if not request.get('vision', True):sys.argv += ['--vlm-text-only']
            if request.get('compact'):sys.argv += ['--compact-observation']
            code = actor.main()
            result = json.loads(Path(paths['output']).read_text())
            print(json.dumps({'status': 'completed', 'exit': code, 'output': paths['output'],
                              'parse_valid': result['parse_valid'], 'seconds': result['seconds'],
                              'resident_model_reused': result.get('resident_model_reused')}), flush=True)
            if stopping.is_set() or result.get('error','').startswith(('TimeoutError:', 'MemoryError:')):break
    finally:
        stopping.set()
        timer.cancel()
        print(json.dumps({'status': 'stopped', 'pid': os.getpid()}), flush=True)


if __name__ == '__main__':
    main()
