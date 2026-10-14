#!/usr/bin/python3
"""Read-only native receipt admission; this entry does not install a helper."""
import hashlib
import json
import os
from pathlib import Path
import resource
import signal
import stat
import sys

HERE = Path(__file__).resolve().parent
PRODUCER = HERE / "sign-customer-desktop.py"
PRODUCER_SHA = "ec8e9391cf65733dd66041509b775f5ed93ff28588955038144971b05405f86b"
api = None
aborted = False


def stamp(row):
    return (row.st_dev, row.st_ino, row.st_uid, row.st_gid, row.st_mode,
            row.st_nlink, row.st_size, row.st_mtime_ns, row.st_ctime_ns)


def held_public(file, expected=None):
    info = os.lstat(file)
    if not (stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid()) and info.st_nlink == 1 and
            not info.st_mode & 0o022 and 0 < info.st_size <= 1024 * 1024 and os.path.realpath(file) == str(file)):
        raise ValueError("source")
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        if stamp(os.fstat(fd)) != stamp(info):
            raise ValueError("source")
        blocks, size = [], 0
        while size <= 1024 * 1024:
            block = os.read(fd, min(1048576, 1048577 - size))
            if not block:
                break
            blocks.append(block)
            size += len(block)
        raw = b"".join(blocks)
        stable((file, fd, stamp(info)))
        if len(raw) != info.st_size or (expected is not None and hashlib.sha256(raw).hexdigest() != expected):
            raise ValueError("source")
        return (file, fd, stamp(info)), raw
    except BaseException:
        os.close(fd)
        raise


def stable(row):
    file, fd, before = row
    if stamp(os.fstat(fd)) != before or stamp(os.lstat(file)) != before or os.path.realpath(file) != str(file):
        raise ValueError("source")


def interrupt(number, frame):
    global aborted
    aborted = True
    if api is not None:
        api["interrupt"](number, frame)


def main(argv):
    global api
    rows = []
    try:
        own, _ = held_public(Path(__file__).resolve())
        rows.append(own)
        producer, raw = held_public(PRODUCER, PRODUCER_SHA)
        rows.append(producer)
        text = raw.decode("utf-8")
        marker = '\nif __name__ == "__main__":'
        if text.count(marker) != 1:
            raise ValueError("source")
        api = {"__name__": "reviewed_customer_desktop_receipt_consumer", "__file__": str(PRODUCER)}
        exec(compile(text[:text.index(marker)], str(PRODUCER), "exec"), api)
        if aborted:
            api["interrupt"](signal.SIGTERM, None)
        result = api["main"](argv, consumer=True)
        for row in rows:
            stable(row)
        api["close"]()
        if aborted:
            raise ValueError("interrupted")
        if result is not None:
            print(json.dumps(result, sort_keys=True))
    finally:
        if api is not None:
            api["close"]()
        for _, fd, _ in rows:
            os.close(fd)


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(number, interrupt)
    try:
        main(sys.argv[1:])
    except BaseException:
        try:
            if api is not None:
                api["failed"]()
        except BaseException:
            pass
        sys.exit(2)
