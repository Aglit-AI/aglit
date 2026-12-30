"""Offline only. Use the same exclusive image lock as the VM launcher."""
import fcntl, hashlib, os, pathlib, shutil, stat, subprocess, sys
from pathlib import Path

os.umask(0o077)
size = 1024 * 1024 * 1024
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

with open('vm.lock','a+') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    action, = sys.argv[1:]
    if action == 'create':
        with image.open('xb') as file:
            for i in range(1024):
                file.write(bytes(1024 * 1024))
        print('Blank image created. Boot the separately approved initialization image once.')
    elif action in ('backup','restore'):
        import time
        root=Path('snapshots')
        root.mkdir(mode=0o700,exist_ok=True)
        if root.is_symlink() or root.stat().st_uid!=os.getuid() or root.stat().st_mode&0o077: raise ValueError('ownership')
        def snapshots():
            return sorted(p for p in root.iterdir() if p.name.isdecimal() and p.is_dir() and not p.is_symlink())
        if action=='backup':
            lock.seek(0)
            if lock.read(7)!='clean\n': raise ValueError('unclean disk')
            digest=check(image)
            generation=root/str(time.time_ns())
            tmp=root/'.writing'
            tmp.mkdir()
            copy(image,tmp/'disk.img',digest)
            with (tmp/'sha256').open('x') as f:
                f.write(digest)
                f.flush()
                os.fsync(f.fileno())
            tmp.rename(generation)
            fd=os.open(root,os.O_RDONLY)
            os.fsync(fd)
            os.close(fd)
            for old in snapshots()[:-7]:
                (old/'disk.img').unlink()
                (old/'sha256').unlink()
                old.rmdir()
            print('backup',generation,digest)
        else:
            source=snapshots()[-1]
            backup=source/'disk.img'
            digest=check(backup)
            if digest!=(source/'sha256').read_text(): raise ValueError('backup mismatch')
            if image.exists():
                copy(image,Path('before-restore-'+str(time.time_ns())+'.img'),check(image))
            copy(backup,image,digest)
            print('restored',source,check(image))
    else: raise ValueError('action')
