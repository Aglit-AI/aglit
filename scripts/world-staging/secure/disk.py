"""Offline only. Use the same exclusive image lock as the VM launcher."""
import fcntl, hashlib, os, pathlib, shutil, stat, subprocess, sys
from pathlib import Path

os.umask(0o077)
size = 128 * 1024 * 1024
image = Path('journeys.img')
backup = Path('daily.img')

def check(path):
    s = path.lstat()
    if not (stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_size == size
            and s.st_uid == (Path('vm.lock').stat().st_uid if path==image else os.getuid()) and not s.st_mode & 0o077):
        raise ValueError('Unsafe disk')
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

def copy(source, target, expected):
    tmp = Path('pending.img')
    with source.open('rb') as inp, tmp.open('xb') as out:
        shutil.copyfileobj(inp, out, 1024 * 1024)
        out.flush()
        os.fsync(out.fileno())
    if check(tmp) != expected:
        raise ValueError('Copy mismatch')
    if target==image:
        os.chown(tmp,Path('vm.lock').stat().st_uid,Path('vm.lock').stat().st_gid)
    tmp.replace(target)

with open('vm.lock','a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    action, = sys.argv[1:]
    if action == 'create':
        with image.open('xb') as file:
            for i in range(128):
                file.write(bytes(1024 * 1024))
        subprocess.run(['/sbin/newfs_msdos','-F','16','-S','512','-s',str(size//512),
                        '-u','32','-h','64','-o','0','-v','JOURNEYS',str(image.absolute())],check=True)
        print(check(image))
    elif action == 'backup':
        digest = check(image)
        copy(image, backup, digest)
        Path('daily.tmp').write_text(digest)
        Path('daily.tmp').replace('daily.sha256')
        print('verified backup',digest)
    elif action == 'restore':
        digest = check(backup)
        if digest != Path('daily.sha256').read_text():
            raise ValueError('Bad backup')
        if image.exists():
            check(image)
            if Path('before-restore.img').exists():
                raise ValueError('Archive the last restore first')
            copy(image, Path('before-restore.img'), check(image))
        copy(backup, image, digest)
        print('verified restore',check(image))
    else:
        raise ValueError('Unknown disk action')
