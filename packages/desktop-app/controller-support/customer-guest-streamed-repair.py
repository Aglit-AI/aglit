"""Private guest-side APFS clone staging for the admitted initial app repair."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import stat
import subprocess
import sys

BLOCK = 4096
MAX_MANIFEST = 32 * 1024**2
uid = os.getuid()
root = Path.home() / 'Library/Application Support/Aglit Customer Guest'
app = root / 'Aglit AI.app'
stage = None
stage_stamp = None
complete = False


def directory(p, private=False):
    s = p.lstat()
    if not stat.S_ISDIR(s.st_mode) or p.is_symlink() or s.st_uid != uid or s.st_mode & (0o077 if private else 0o022) or p.resolve() != p:
        raise RuntimeError('Original private repair directory required')


def file_digest(p):
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_uid != uid or before.st_nlink != 1:
            raise RuntimeError('Original app file required')
        h = hashlib.sha256()
        while True:
            b = os.read(fd, 1024**2)
            if not b:
                break
            h.update(b)
        after = os.fstat(fd)
        named = p.lstat()
        fields = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        if fields(before) != fields(after) or fields(after) != fields(named):
            raise RuntimeError('Original app file changed')
        return h.hexdigest()
    finally:
        os.close(fd)


def exact(n):
    b = bytearray()
    while len(b) < n:
        chunk = sys.stdin.buffer.read(n - len(b))
        if not chunk:
            raise RuntimeError('Admitted repair stream interrupted')
        b.extend(chunk)
    return bytes(b)


def interrupted(_signal, _frame):
    raise RuntimeError('Admitted repair stream cancelled')


for sig in [signal.SIGHUP, signal.SIGTERM, signal.SIGINT]:
    signal.signal(sig, interrupted)
try:
    directory(root, True)
    directory(app)
    line = sys.stdin.buffer.readline(MAX_MANIFEST + 1)
    if not line.endswith(b'\n') or len(line) > MAX_MANIFEST:
        raise RuntimeError('Bounded repair manifest required')
    manifest = json.loads(line)
    if set(manifest) != {'kind', 'archiveSha256', 'owner', 'entries'} or manifest['kind'] != 'aglit-customer-guest-streamed-repair-v1':
        raise RuntimeError('Closed repair manifest required')
    archive = manifest['archiveSha256']
    if not isinstance(archive, str) or len(archive) != 64 or any(c not in '0123456789abcdef' for c in archive):
        raise RuntimeError('Admitted repair archive required')
    owner = manifest['owner']
    owner_path = root / 'profile/native-local-owner.json'
    owner_fd = os.open(owner_path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(owner_fd)
        if not stat.S_ISREG(before.st_mode) or before.st_uid != uid or before.st_nlink != 1 or before.st_mode & 0o077 or not 0 < before.st_size <= 4096:
            raise RuntimeError('Original repair owner required')
        owner_bytes = os.read(owner_fd, 4097)
        after = os.fstat(owner_fd)
        stamp = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
        if len(owner_bytes) != before.st_size or stamp(before) != stamp(after) or stamp(after) != stamp(owner_path.lstat()) or json.loads(owner_bytes) != {'kind': 'customer-local-guest-owner-v1', **owner, 'guestUid': uid}:
            raise RuntimeError('Original repair owner required')
    finally:
        os.close(owner_fd)
    rows = manifest['entries']
    if not isinstance(rows, list) or not 1 <= len(rows) <= 150000:
        raise RuntimeError('Bounded repair inventory required')
    names = {}
    total = 0
    write_bytes = 0
    for row in rows:
        if not isinstance(row, dict) or set(row) != {'path', 'kind', 'mode', 'bytes', 'sha256', 'blocks', 'target'}:
            raise RuntimeError('Closed repair entry required')
        name = row['path']
        if not isinstance(name, str) or not name or len(name) > 2048 or name.startswith('/') or any(c in name for c in ['\\', ':', '\x00', '\n', '\r']) or any(p in ['', '.', '..'] for p in name.split('/')) or name.lower() in names:
            raise RuntimeError('Closed app repair path required')
        names[name.lower()] = row
        if row['kind'] not in ['directory', 'file', 'link'] or type(row['mode']) is not int or not 0 <= row['mode'] <= 0o777 or type(row['bytes']) is not int or not 0 <= row['bytes'] <= 2 * 1024**3:
            raise RuntimeError('Closed app repair attributes required')
        total += row['bytes']
        if total > 16 * 1024**3:
            raise RuntimeError('Bounded app repair required')
        p = app / name
        if row['kind'] == 'directory':
            if row['bytes'] or row['sha256'] is not None or row['blocks'] is not None or row['target'] is not None:
                raise RuntimeError('Closed app directory required')
            continue
        sha = row['sha256']
        if not isinstance(sha, str) or len(sha) != 64 or any(c not in '0123456789abcdef' for c in sha):
            raise RuntimeError('Admitted entry digest required')
        if row['kind'] == 'link':
            target = row['target']
            if row['blocks'] is not None or not isinstance(target, str) or not target or target.startswith('/') or '\x00' in target or len(target.encode()) != row['bytes'] or hashlib.sha256(target.encode()).hexdigest() != sha:
                raise RuntimeError('Admitted internal app link required')
            resolved = os.path.normpath(os.path.join(os.path.dirname(str(p)), target))
            if not resolved.startswith(str(app) + '/'):
                raise RuntimeError('Internal app link required')
            continue
        if row['target'] is not None:
            raise RuntimeError('Closed regular app entry required')
        blocks = row['blocks']
        if blocks is None:
            if p.is_symlink() or not str(p.resolve()).startswith(str(app) + '/') or file_digest(p) != sha:
                raise RuntimeError('Reusable original app file changed')
            continue
        if not isinstance(blocks, list) or len(blocks) != (row['bytes'] + BLOCK - 1) // BLOCK or any(not isinstance(h, str) or len(h) != 64 or any(c not in '0123456789abcdef' for c in h) for h in blocks):
            raise RuntimeError('Closed app block inventory required')
        old = p.open('rb') if p.is_file() and not p.is_symlink() and str(p.resolve()).startswith(str(app) + '/') else None
        try:
            for i, h in enumerate(blocks):
                b = old.read(BLOCK) if old else b''
                if len(b) != min(BLOCK, row['bytes'] - i * BLOCK) or hashlib.sha256(b).hexdigest() != h:
                    write_bytes += BLOCK
        finally:
            if old:
                old.close()
    for row in rows:
        parent = os.path.dirname(row['path'])
        while parent:
            if names.get(parent.lower(), {}).get('kind') != 'directory':
                raise RuntimeError('Explicit app directory inventory required')
            parent = os.path.dirname(parent)
    stage = root / ('initial-desktop-repair-' + archive)
    receipt = {'kind': 'aglit-initial-desktop-repair-stream-v1', 'owner': owner, 'targetSha256': archive}
    if stage.exists() or stage.is_symlink():
        directory(stage, True)
        # A cancelled stream can leave only its own clone and stream receipt.
        # Transaction backups/receipts belong to custody recovery, not staging.
        if any(p.name not in ['Aglit AI.app', 'stream-receipt.json'] for p in stage.iterdir()):
            raise RuntimeError('Original repair transaction requires recovery')
        receipt_path = stage / 'stream-receipt.json'
        fd = os.open(receipt_path, os.O_RDONLY | os.O_NOFOLLOW)
        try:
            s = os.fstat(fd)
            if not stat.S_ISREG(s.st_mode) or s.st_uid != uid or s.st_nlink != 1 or s.st_mode & 0o777 != 0o600 or not 0 < s.st_size <= 4096 or json.loads(os.read(fd, 4097)) != receipt:
                raise RuntimeError('Original stream receipt required')
        finally:
            os.close(fd)
        shutil.rmtree(stage)
        stage = None
    metadata = max(16 * 1024**2, len(rows) * 8192)
    if shutil.disk_usage(root).free < write_bytes + metadata + 256 * 1024**2:
        raise RuntimeError('Mini computer disk space is insufficient for incremental repair')
    stage = root / ('initial-desktop-repair-' + archive)
    stage.mkdir(mode=0o700)
    stage_stamp = stage.stat()
    receipt_path = stage / 'stream-receipt.json'
    fd = os.open(receipt_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(receipt, f)
    bundle = stage / 'Aglit AI.app'
    subprocess.run(['/bin/cp', '-c', '-R', '-p', str(app), str(bundle)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
    directory(bundle)
    if shutil.disk_usage(root).free < write_bytes + 256 * 1024**2:
        raise RuntimeError('Mini computer disk space is insufficient for incremental repair')
    # Remove only obsolete clone entries; the installed app is untouched.
    for base, dirs, files in os.walk(bundle, topdown=False, followlinks=False):
        for name in files + dirs:
            p = Path(base) / name
            rel = str(p.relative_to(bundle))
            row = names.get(rel.lower())
            matching = row and ((row['kind'] == 'directory' and p.is_dir() and not p.is_symlink()) or (row['kind'] == 'link' and p.is_symlink()) or (row['kind'] == 'file' and p.is_file() and not p.is_symlink()))
            if not matching:
                if p.is_dir() and not p.is_symlink():
                    p.rmdir()
                else:
                    p.unlink()
    for row in sorted(rows, key=lambda x: len(x['path'].split('/'))):
        if row['kind'] == 'directory':
            p = bundle / row['path']
            p.mkdir(exist_ok=True, mode=0o700)
            directory(p)
    print('{"state":"ready"}', flush=True)
    for row in rows:
        if row['kind'] != 'file':
            continue
        p = bundle / row['path']
        directory(p.parent)
        blocks = row['blocks']
        if blocks is not None:
            fd = os.open(p, os.O_RDWR | os.O_NOFOLLOW | os.O_CREAT, 0o600)
            try:
                s = os.fstat(fd)
                if not stat.S_ISREG(s.st_mode) or s.st_uid != uid or s.st_nlink != 1:
                    raise RuntimeError('Private cloned app file required')
                digest = hashlib.sha256()
                for i, h in enumerate(blocks):
                    b = exact(min(BLOCK, row['bytes'] - i * BLOCK))
                    if hashlib.sha256(b).hexdigest() != h:
                        raise RuntimeError('Admitted app block changed')
                    digest.update(b)
                    if os.pread(fd, len(b), i * BLOCK) != b:
                        offset = 0
                        while offset < len(b):
                            n = os.pwrite(fd, b[offset:], i * BLOCK + offset)
                            if n < 1:
                                raise RuntimeError('App block write did not complete')
                            offset += n
                if digest.hexdigest() != row['sha256']:
                    raise RuntimeError('Admitted app entry changed')
                os.ftruncate(fd, row['bytes'])
                os.fchmod(fd, row['mode'] & ~0o022)
                os.fsync(fd)
            finally:
                os.close(fd)
        os.chmod(p, row['mode'] & ~0o022)
        if file_digest(p) != row['sha256']:
            raise RuntimeError('Cloned app entry changed')
    if sys.stdin.buffer.read(1):
        raise RuntimeError('Unexpected repair stream data')
    for row in rows:
        p = bundle / row['path']
        if row['kind'] == 'link':
            directory(p.parent)
            if p.is_symlink():
                p.unlink()
            os.symlink(row['target'], p)
    for row in rows:
        p = bundle / row['path']
        if row['kind'] == 'link' and (not str(p.resolve()).startswith(str(bundle) + '/') or not p.exists()):
            raise RuntimeError('Admitted internal app link unavailable')
    complete = True
    print('{"state":"staged"}', flush=True)
except BaseException as error:
    phase = 'storage' if str(error) == 'Mini computer disk space is insufficient for incremental repair' else 'staging'
    print(json.dumps({'state': 'unavailable', 'phase': phase}, separators=(',', ':')), flush=True)
    raise SystemExit(1)
finally:
    if not complete and stage is not None and stage_stamp is not None:
        current = stage.lstat()
        if current.st_uid == uid and current.st_dev == stage_stamp.st_dev and current.st_ino == stage_stamp.st_ino and not stage.is_symlink() and stage.resolve() == stage:
            shutil.rmtree(stage)
