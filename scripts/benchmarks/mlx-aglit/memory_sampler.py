"""Bounded own-process and macOS device-memory observations; no model operations."""
import datetime
import json
import math
import os
import pathlib
import re
import resource
import subprocess
import threading
import time


def _read(command):
    return subprocess.check_output(command, text=True, timeout=1.5, stderr=subprocess.DEVNULL)


def _swap_bytes(text):
    factors = {'B': 1, 'K': 1024, 'M': 1024**2, 'G': 1024**3, 'T': 1024**4}
    values = {}
    for key, number, unit in re.findall(r'(total|used|free)\s*=\s*([0-9.]+)([BKMGT])', text):
        values[key + '_bytes'] = round(float(number) * factors[unit])
    if len(values) != 3:
        raise ValueError('Unrecognized vm.swapusage output')
    return values


def _vm_pages(text):
    match = re.search(r'page size of (\d+) bytes', text)
    if not match:
        raise ValueError('Missing native VM page size')
    names = {
        'Pages free': 'free', 'Pages active': 'active', 'Pages inactive': 'inactive',
        'Pages speculative': 'speculative', 'Pages wired down': 'wired',
        'Pages occupied by compressor': 'compressor_occupied',
        'Pages stored in compressor': 'compressor_stored',
    }
    pages = {}
    cumulative_page_io = {}
    io_names = {'Swapins': 'swapins', 'Swapouts': 'swapouts',
                'Pageins': 'pageins', 'Pageouts': 'pageouts'}
    for line in text.splitlines():
        key, _, value = line.partition(':')
        if key in names:
            pages[names[key]] = int(value.strip().rstrip('.'))
        elif key in io_names:
            cumulative_page_io[io_names[key]] = int(value.strip().rstrip('.'))
    required = {'free', 'active', 'inactive', 'wired', 'compressor_occupied'}
    if not required.issubset(pages):
        raise ValueError('Missing required native VM page counts')
    return {'page_size_bytes': int(match.group(1)), 'pages': pages,
            'cumulative_page_io': cumulative_page_io}


class MemorySampler:
    """Sample this PID only, reserving the final bounded record for stop/limit."""
    def __init__(self, output_path, interval_seconds=5, max_samples=362):
        if os.uname().sysname != 'Darwin':
            raise RuntimeError('This sampler requires native macOS memory counters')
        if not math.isfinite(interval_seconds) or interval_seconds <= 0:
            raise ValueError('A positive finite interval is required')
        if type(max_samples) is not int or not 2 <= max_samples <= 100000:
            raise ValueError('max_samples must be an integer between 2 and 100000')
        self.path = pathlib.Path(output_path)
        self.interval = interval_seconds
        self.max_samples = max_samples
        self.pid = os.getpid()
        self.stop_event = threading.Event()
        self._thread = None
        self._count = 0
        self._fd = None
        self._physical_bytes = None
        self._physical_error = None
        self.error = None

    def _sample(self, phase):
        result = {
            'timestamp_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'monotonic_seconds': time.monotonic(), 'phase': phase,
            'sample_index': self._count, 'pid': self.pid,
            'physical_memory_bytes': self._physical_bytes,
            'process_max_rss_bytes': int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss),
        }
        errors = {}
        if self._physical_error:
            errors['physical_memory'] = self._physical_error
        for label, command, parser in [
            ('process_rss_bytes', ['/bin/ps', '-p', str(self.pid), '-o', 'rss='], lambda text: int(text.strip()) * 1024),
            ('vm_stat', ['/usr/bin/vm_stat'], _vm_pages),
            ('swap', ['/usr/sbin/sysctl', 'vm.swapusage'], _swap_bytes),
        ]:
            try:
                result[label] = parser(_read(command))
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                errors[label] = type(error).__name__
        if errors:
            result['errors'] = errors
        payload = (json.dumps(result, separators=(',', ':')) + '\n').encode()
        while payload:
            written = os.write(self._fd, payload)
            if not written:
                raise OSError('Memory log write made no progress')
            payload = payload[written:]
        self._count += 1

    def start(self):
        if self._thread is not None or self._fd is not None:
            raise RuntimeError('Memory sampler cannot be started twice')
        self._fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            try:
                self._physical_bytes = int(_read(['/usr/sbin/sysctl', '-n', 'hw.memsize']).strip())
            except (OSError, ValueError, subprocess.SubprocessError) as error:
                self._physical_error = type(error).__name__
            self._sample('start')
            self._thread = threading.Thread(target=self._run, name='task-memory-sampler', daemon=True)
            self._thread.start()
            return self
        except BaseException:
            os.close(self._fd)
            self._fd = None
            raise

    def _run(self):
        try:
            while not self.stop_event.wait(self.interval):
                if self._count >= self.max_samples - 1:
                    break
                self._sample('periodic')
            self._sample('end')
        except Exception as error:
            self.error = type(error).__name__
        finally:
            os.close(self._fd)
            self._fd = None

    def stop(self):
        self.stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=8)
            if self._thread.is_alive():
                raise RuntimeError('Memory sampler did not stop within its bounded join')
        return self.error

    def __enter__(self):
        return self.start()

    def __exit__(self, *_):
        self.stop()
