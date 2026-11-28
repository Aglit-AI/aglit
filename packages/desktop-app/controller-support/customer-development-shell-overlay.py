"""Apply an admitted shell archive to an unpublished APFS clone only."""
import os
from pathlib import Path
import stat
import sys
import zipfile


def overlay(archive, candidate):
    uid = os.getuid()
    root = candidate.lstat()
    if (candidate.name != 'Aglit AI (Dev).app' or candidate.resolve() != candidate
            or not stat.S_ISDIR(root.st_mode) or root.st_uid != uid
            or candidate.parent.name != 'expanded'
            or not candidate.parent.parent.name.startswith('.incoming-')):
        raise ValueError('Private unpublished development shell required')
    # The caller has verified the complete archive hash and closed ZIP inventory.
    # Keeping the same paths makes this a narrow metadata/signature migration,
    # never an update to the original installed Desktop or its linked resources.
    paths = set()
    def inventory(directory):
        for entry in directory.iterdir():
            value = entry.lstat()
            if value.st_uid != uid:
                raise ValueError('Original development shell owner required')
            paths.add(entry.relative_to(candidate).as_posix())
            if stat.S_ISDIR(value.st_mode):
                inventory(entry)
    inventory(candidate)
    with zipfile.ZipFile(archive) as source:
        rows = {row.filename.rstrip('/').removeprefix(candidate.name + '/'): row
                for row in source.infolist() if row.filename.rstrip('/') != candidate.name}
        if paths != set(rows):
            raise ValueError('Existing signed shell layout changed')
        for name, row in rows.items():
            target = candidate / name
            before = target.lstat()
            mode = row.external_attr >> 16
            if stat.S_ISLNK(mode):
                if not stat.S_ISLNK(before.st_mode) or os.readlink(target) != source.read(row).decode('utf-8'):
                    raise ValueError('Original signed shell link changed')
            elif row.is_dir():
                if not stat.S_ISDIR(before.st_mode):
                    raise ValueError('Original signed shell directory changed')
            else:
                if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or row.file_size > 256 * 1024**2:
                    raise ValueError('Bounded signed shell file required')
                fd = os.open(target, os.O_RDWR | os.O_NOFOLLOW)
                try:
                    if (os.fstat(fd).st_dev, os.fstat(fd).st_ino) != (before.st_dev, before.st_ino):
                        raise ValueError('Private shell file changed')
                    # APFS keeps unchanged blocks shared. Never rewrite a whole
                    # Electron framework just because its signature differs.
                    offset = 0
                    with source.open(row) as data:
                        while True:
                            chunk = data.read(65536)
                            if not chunk:
                                break
                            if os.pread(fd, len(chunk), offset) != chunk:
                                if os.pwrite(fd, chunk, offset) != len(chunk):
                                    raise OSError('Incomplete private shell write')
                            offset += len(chunk)
                    if offset != row.file_size:
                        raise ValueError('Complete signed shell file required')
                    if before.st_size != offset:
                        os.ftruncate(fd, offset)
                    os.fsync(fd)
                finally:
                    os.close(fd)
            os.chmod(target, stat.S_IMODE(mode), follow_symlinks=False)


if __name__ == '__main__':
    overlay(Path(sys.argv[1]), Path(sys.argv[2]))
    print('verified')
